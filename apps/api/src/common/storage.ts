import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AppConfig } from './config.js';
import { DbService } from './db.js';
import { sha256Hex } from './crypto.js';

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

/**
 * Controlled staging & asset storage with orphan-file cleanup (F04).
 * Ensures no permanent orphan files remain on DB rollback, timeout, or cancellation.
 */
@Injectable()
export class StagingStorageService implements OnModuleInit, OnModuleDestroy {
  private sweepTimer: NodeJS.Timeout | null = null;
  readonly storageRoot: string;
  readonly stagingRoot: string;

  constructor(
    private readonly config: AppConfig,
    private readonly db: DbService,
  ) {
    this.storageRoot = resolve(config.storageDir);
    this.stagingRoot = resolve(config.stagingDir);
  }

  async onModuleInit() {
    await mkdir(this.storageRoot, { recursive: true });
    await mkdir(this.stagingRoot, { recursive: true });
    this.sweepTimer = setInterval(() => {
      void this.sweepOrphans().catch(() => undefined);
    }, 15 * 60 * 1000);
  }

  async onModuleDestroy() {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  safePath(root: string, key: string): string {
    if (!/^[a-zA-Z0-9._-]+$/.test(key)) throw Error('INVALID_STORAGE_KEY');
    const target = resolve(root, key);
    if (!target.startsWith(root + sep)) throw Error('PATH_TRAVERSAL_BLOCKED');
    return target;
  }

  mimeForFormat(format: string): string {
    return MIME_BY_EXT[format.toLowerCase()] ?? 'application/octet-stream';
  }

  async writeStagingFile(data: Buffer): Promise<{ storageKey: string; sha256: string; path: string }> {
    const storageKey = `stg-${randomUUID()}`;
    const target = this.safePath(this.stagingRoot, storageKey);
    await writeFile(target, data, { flag: 'wx', mode: 0o600 });
    return { storageKey, sha256: sha256Hex(data), path: target };
  }

  async readStagingFile(storageKey: string): Promise<Buffer> {
    return readFile(this.safePath(this.stagingRoot, storageKey));
  }

  async deleteStagingFile(storageKey: string): Promise<void> {
    await unlink(this.safePath(this.stagingRoot, storageKey)).catch(() => undefined);
  }

  async promoteStagingToAsset(storageKey: string, assetKey: string = randomUUID()): Promise<string> {
    const src = this.safePath(this.stagingRoot, storageKey);
    const dst = this.safePath(this.storageRoot, assetKey);
    try {
      await rename(src, dst);
    } catch {
      const data = await readFile(src);
      await writeFile(dst, data, { flag: 'wx', mode: 0o600 });
      await unlink(src).catch(() => undefined);
    }
    return assetKey;
  }

  async writeAssetDirect(data: Buffer, assetKey: string = randomUUID()): Promise<string> {
    const dst = this.safePath(this.storageRoot, assetKey);
    await writeFile(dst, data, { flag: 'wx', mode: 0o600 });
    return assetKey;
  }

  async readAssetFile(storageKey: string): Promise<Buffer> {
    return readFile(this.safePath(this.storageRoot, storageKey));
  }

  async deleteAssetFile(storageKey: string): Promise<void> {
    await unlink(this.safePath(this.storageRoot, storageKey)).catch(() => undefined);
  }

  assetExists(storageKey: string): boolean {
    try {
      return existsSync(this.safePath(this.storageRoot, storageKey));
    } catch {
      return false;
    }
  }

  /**
   * Serve a stored file with strict MIME, safe Content-Disposition, and HTTP Range support (F03).
   */
  async streamAssetWithRange(
    storageKey: string,
    mimeType: string,
    filename: string,
    rangeHeader: string | undefined,
    res: {
      status: (code: number) => unknown;
      setHeader: (name: string, val: string | number) => void;
      end: (chunk?: unknown) => void;
    } & NodeJS.WritableStream,
  ) {
    const filePath = this.safePath(this.storageRoot, storageKey);
    const info = await stat(filePath);
    const safeName = encodeURIComponent(filename.replace(/[\r\n"]/g, '_'));
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${safeName}`);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
      const [startStr, endStr] = rangeHeader.replace('bytes=', '').split('-');
      const start = startStr ? Number(startStr) : 0;
      const end = endStr ? Math.min(Number(endStr), info.size - 1) : info.size - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= info.size) {
        res.status(416);
        res.setHeader('Content-Range', `bytes */${info.size}`);
        res.end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${info.size}`);
      res.setHeader('Content-Length', end - start + 1);
      createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.status(200);
    res.setHeader('Content-Length', info.size);
    createReadStream(filePath).pipe(res);
  }

  /**
   * Periodically removes expired staging assets and orphaned files on disk
   * that are not referenced by `staging_assets` or `assets`.
   */
  async sweepOrphans(): Promise<{ expiredMarked: number; filesRemoved: number }> {
    const expired = await this.db.pool.query<{ storage_key: string }>(
      `UPDATE staging_assets
       SET status = 'expired'
       WHERE status = 'staged' AND expires_at < now()
       RETURNING storage_key`,
    );
    let filesRemoved = 0;
    for (const row of expired.rows) {
      await this.deleteStagingFile(row.storage_key);
      filesRemoved++;
    }
    // Check staging directory for untracked orphan files older than 30 minutes
    const cutoff = Date.now() - 30 * 60 * 1000;
    const files = await readdir(this.stagingRoot).catch(() => [] as string[]);
    for (const f of files) {
      const p = join(this.stagingRoot, f);
      const info = await stat(p).catch(() => null);
      if (!info || info.mtimeMs > cutoff) continue;
      const ref = await this.db.pool.query(
        "SELECT 1 FROM staging_assets WHERE storage_key = $1 AND status = 'staged'",
        [f],
      );
      if (!ref.rowCount) {
        await unlink(p).catch(() => undefined);
        filesRemoved++;
      }
    }
    return { expiredMarked: expired.rowCount ?? 0, filesRemoved };
  }
}
