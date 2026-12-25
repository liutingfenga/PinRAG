import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import type { HttpRequest as Request, HttpResponse as Response } from '../common/http-types.js';
import { extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  decodeMultipartFilename,
  MAX_UPLOAD_BYTES,
  metadataFilterNodeSchema,
  MULTIMODAL_UPLOAD_FORMATS,
  MULTIPART_FIELD_SIZE_BYTES,
  MULTIPART_MAX_FIELDS,
  sanitizeDisplayName,
  uploadV2Options,
} from '@pinrag/shared';
import { diffChunks, parseV2 } from '@pinrag/doc-parser';
import { AuthService } from '../common/auth-context.js';
import type { AppConfig } from '../common/config.js';
import { sha256Hex } from '../common/crypto.js';
import { DbService } from '../common/db.js';
import { AppError } from '../common/errors.js';
import { StagingStorageService } from '../common/storage.js';
import { streamSseChannel } from '../common/sse.js';
import { QUEUE_IMPORT_V2 } from './ingest-worker.service.js';
import { compileMetadataFilter, RetrievalEngineService } from './retrieval-engine.service.js';

@Controller('v2')
export class DocumentsImportsController {
  constructor(
    private readonly config: AppConfig,
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly storage: StagingStorageService,
    private readonly retrieval: RetrievalEngineService,
  ) {}

  @Get('knowledge-bases/:id/documents')
  async listDocuments(
    @Param('id', ParseUUIDPipe) kbId: string,
    @Query('search') search?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @Query('metadata') metadataRaw?: string,
    @Req() req?: Request,
  ) {
    const identity = await this.auth.requireIdentity(req!);
    await this.auth.requireKbAccess(identity, kbId, 'viewer');
    const limit = Math.min(Math.max(Number(limitRaw ?? 50), 1), 200);
    const offset = Math.max(Number(offsetRaw ?? 0), 0);
    const params: unknown[] = [kbId];
    let where = 'd.knowledge_base_id = $1 AND NOT d.archived';
    if (search?.trim()) {
      params.push(`%${search.trim()}%`);
      where += ` AND (d.display_name ILIKE $${params.length} OR COALESCE(d.original_filename, '') ILIKE $${params.length})`;
    }
    if (metadataRaw) {
      try {
        const parsedFilter = metadataFilterNodeSchema.parse(JSON.parse(metadataRaw));
        where += ` AND ${compileMetadataFilter(parsedFilter, params, 'd.metadata')}`;
      } catch {
        throw new AppError('VALIDATION_ERROR', 'Invalid metadata filter JSON', HttpStatus.BAD_REQUEST);
      }
    }
    const countRes = await this.db.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM documents d WHERE ${where}`,
      params,
    );
    params.push(limit, offset);
    const rowsRes = await this.db.pool.query(
      `SELECT d.id, d.knowledge_base_id AS "knowledgeBaseId", d.display_name AS "displayName",
              d.original_filename AS "originalFilename", d.enabled, d.metadata, d.revision::text AS revision,
              d.created_at AS "createdAt", d.updated_at AS "updatedAt",
              av.id AS "activeVersionId", av.format, av.status AS "activeStatus",
              av.graph_build_status AS "graphBuildStatus",
              (SELECT count(*)::int FROM versions v WHERE v.document_id = d.id) AS "versionCount",
              (SELECT count(*)::int FROM chunks c WHERE c.version_id = av.id) AS "chunkCount",
              (SELECT v2.status FROM versions v2 WHERE v2.document_id = d.id ORDER BY v2.seq DESC LIMIT 1) AS "latestVersionStatus"
       FROM documents d
       LEFT JOIN versions av ON av.document_id = d.id AND av.status = 'active'
       WHERE ${where}
       ORDER BY d.updated_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    const total = Number(countRes.rows[0]?.total ?? 0);
    return {
      items: rowsRes.rows.map((r) => ({ ...r, revision: Number(r.revision) })),
      total,
      nextCursor: offset + limit < total ? String(offset + limit) : null,
    };
  }

  /**
   * Direct single-file document upload (F01 UTF-8 displayName & raised Multer limits + F04 staging/orphan safety).
   */
  @Post('knowledge-bases/:id/documents')
  @HttpCode(202)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: MAX_UPLOAD_BYTES,
        files: 1,
        fields: MULTIPART_MAX_FIELDS,
        fieldSize: MULTIPART_FIELD_SIZE_BYTES,
      },
    }),
  )
  async uploadDocument(
    @Param('id', ParseUUIDPipe) kbId: string,
    @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined,
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    const identity = await this.auth.requireIdentity(req);
    const { workspaceId } = await this.auth.requireKbAccess(identity, kbId, 'editor');
    if (!file?.buffer.length) {
      throw new AppError('VALIDATION_ERROR', 'File is required', HttpStatus.BAD_REQUEST);
    }
    const decodedFilename = decodeMultipartFilename(file.originalname);
    const format = extname(decodedFilename).slice(1).toLowerCase();
    if (!MULTIMODAL_UPLOAD_FORMATS.includes(format as typeof MULTIMODAL_UPLOAD_FORMATS[number])) {
      throw new AppError('VALIDATION_ERROR', `Unsupported format: ${format}`, HttpStatus.BAD_REQUEST);
    }
    const parsed = uploadV2Options.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    }
    const displayName = parsed.data.displayName ?? sanitizeDisplayName(decodedFilename);
    const staged = await this.storage.writeStagingFile(file.buffer);
    const gateway = await this.retrieval.resolveWorkspaceGateway(workspaceId);
    const versionId = randomUUID();
    const assetKey = `asset-${versionId}`;

    let promoted = false;
    try {
      const result = await this.db.withAdvisoryLock(
        `kb-doc:${parsed.data.documentId ?? displayName}`,
        async (client) => {
          let documentId = parsed.data.documentId;
          if (documentId) {
            const check = await client.query<{ knowledge_base_id: string }>(
              'SELECT knowledge_base_id FROM documents WHERE id = $1 AND NOT archived',
              [documentId],
            );
            if (!check.rowCount || check.rows[0].knowledge_base_id !== kbId) {
              throw new AppError('NOT_FOUND', 'Target document not found in knowledge base', HttpStatus.NOT_FOUND);
            }
          } else {
            const docRes = await client.query<{ id: string }>(
              `INSERT INTO documents (workspace_id, knowledge_base_id, display_name, original_filename, created_by)
               VALUES ($1, $2, $3, $4, $5) RETURNING id`,
              [workspaceId, kbId, displayName, decodedFilename, identity.userId],
            );
            documentId = docRes.rows[0].id;
          }

          await this.storage.promoteStagingToAsset(staged.storageKey, assetKey);
          promoted = true;

          const assetRes = await client.query<{ id: string }>(
            `INSERT INTO assets (workspace_id, storage_key, original_filename, mime_type, byte_size, sha256, kind)
             VALUES ($1, $2, $3, $4, $5, $6, 'original') RETURNING id`,
            [
              workspaceId,
              assetKey,
              decodedFilename,
              this.storage.mimeForFormat(format),
              file.buffer.length,
              staged.sha256,
            ],
          );

          await client.query(
            `INSERT INTO versions (
               id, key, digest, format, headers, profile, status,
               workspace_id, knowledge_base_id, document_id, asset_id,
               display_name, original_filename, chunk_strategy, chunk_size, chunk_overlap,
               parse_config, uploaded_by
             ) VALUES (
               $1, $2, $3, $4, $5, $6, 'queued',
               $7, $8, $9, $10,
               $11, $12, $13, $14, $15,
               $16::jsonb, $17
             )`,
            [
              versionId,
              documentId,
              staged.sha256,
              format,
              parsed.data.headerRows,
              gateway.profile,
              workspaceId,
              kbId,
              documentId,
              assetRes.rows[0].id,
              displayName,
              decodedFilename,
              parsed.data.chunkStrategy,
              parsed.data.chunkSize,
              parsed.data.chunkOverlap,
              JSON.stringify({
                enableOcr: parsed.data.enableOcr,
                enableVision: parsed.data.enableVision,
                autoPublish: parsed.data.autoPublish,
              }),
              identity.userId,
            ],
          );

          const jobRes = await client.query<{ id: string }>(
            `INSERT INTO jobs (workspace_id, knowledge_base_id, type, target_id, status, stage, created_by, payload)
             VALUES ($1, $2, 'document_import', $3, 'queued', 'queued', $4, $5::jsonb)
             RETURNING id`,
            [workspaceId, kbId, versionId, identity.userId, JSON.stringify({ displayName, format })],
          );
          const jobId = jobRes.rows[0].id;
          await this.db.boss.send(
            QUEUE_IMPORT_V2,
            { versionId, jobId },
            {
              db: { executeSql: (sql, vals) => client.query(sql, vals) },
              retryLimit: 1,
              retryDelay: 1,
            },
          );
          return {
            documentId,
            versionId,
            jobId,
            displayName,
            originalFilename: decodedFilename,
            format,
            status: 'queued',
          };
        },
      );
      return result;
    } catch (e) {
      // Orphan file compensation cleanup (F04!)
      if (promoted) await this.storage.deleteAssetFile(assetKey);
      else await this.storage.deleteStagingFile(staged.storageKey);
      throw e;
    }
  }

  @Get('documents/:id')
  async getDocument(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const dRes = await this.db.pool.query(
      `SELECT d.id, d.workspace_id AS "workspaceId", d.knowledge_base_id AS "knowledgeBaseId",
              d.display_name AS "displayName", d.original_filename AS "originalFilename",
              d.enabled, d.archived, d.metadata, d.revision::text AS revision,
              d.created_at AS "createdAt", d.updated_at AS "updatedAt"
       FROM documents d WHERE d.id = $1 AND NOT d.archived`,
      [id],
    );
    if (!dRes.rowCount) throw new AppError('NOT_FOUND', 'Document not found', HttpStatus.NOT_FOUND);
    const doc = dRes.rows[0];
    await this.auth.requireKbAccess(identity, doc.knowledgeBaseId, 'viewer');
    return { ...doc, revision: Number(doc.revision) };
  }

  @Patch('documents/:id')
  async updateDocument(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const existing = await this.db.pool.query<{ knowledge_base_id: string; revision: string }>(
      'SELECT knowledge_base_id, revision::text FROM documents WHERE id = $1 AND NOT archived',
      [id],
    );
    if (!existing.rowCount) throw new AppError('NOT_FOUND', 'Document not found', HttpStatus.NOT_FOUND);
    await this.auth.requireKbAccess(identity, existing.rows[0].knowledge_base_id, 'editor');
    const schema = z.object({
      displayName: z.string().min(1).max(200).optional(),
      enabled: z.boolean().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
      expectedRevision: z.coerce.number().int().optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    if (
      parsed.data.expectedRevision !== undefined &&
      parsed.data.expectedRevision !== Number(existing.rows[0].revision)
    ) {
      throw new AppError('REVISION_CONFLICT', 'Document revision conflict', HttpStatus.CONFLICT);
    }
    const res = await this.db.pool.query(
      `UPDATE documents
       SET display_name = COALESCE($2, display_name),
           enabled = COALESCE($3, enabled),
           metadata = COALESCE($4::jsonb, metadata),
           revision = revision + 1,
           updated_at = now()
       WHERE id = $1
       RETURNING id, display_name AS "displayName", enabled, metadata, revision::text AS revision`,
      [
        id,
        parsed.data.displayName ? sanitizeDisplayName(parsed.data.displayName) : null,
        parsed.data.enabled ?? null,
        parsed.data.metadata ? JSON.stringify(parsed.data.metadata) : null,
      ],
    );
    if (parsed.data.metadata) {
      await this.db.pool.query(
        'UPDATE knowledge_bases SET metadata_revision = metadata_revision + 1 WHERE id = $1',
        [existing.rows[0].knowledge_base_id],
      );
    }
    return { ...res.rows[0], revision: Number(res.rows[0].revision) };
  }

  @Patch('documents/:id/metadata')
  async updateMetadata(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    return this.updateDocument(id, { metadata: (body as { metadata?: unknown })?.metadata ?? body }, req);
  }

  @Post('documents/batch-metadata')
  async batchMetadata(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        documentIds: z.array(z.string().uuid()).min(1).max(200),
        metadata: z.record(z.string(), z.unknown()),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    let updated = 0;
    const kbIds = new Set<string>();
    for (const docId of parsed.data.documentIds) {
      const d = await this.db.pool.query<{ knowledge_base_id: string }>(
        'SELECT knowledge_base_id FROM documents WHERE id = $1 AND NOT archived',
        [docId],
      );
      if (!d.rowCount) continue;
      await this.auth.requireKbAccess(identity, d.rows[0].knowledge_base_id, 'editor');
      await this.db.pool.query(
        'UPDATE documents SET metadata = metadata || $2::jsonb, revision = revision + 1, updated_at = now() WHERE id = $1',
        [docId, JSON.stringify(parsed.data.metadata)],
      );
      kbIds.add(d.rows[0].knowledge_base_id);
      updated++;
    }
    for (const kbId of kbIds) {
      await this.db.pool.query(
        'UPDATE knowledge_bases SET metadata_revision = metadata_revision + 1 WHERE id = $1',
        [kbId],
      );
    }
    return { updated };
  }

  @Delete('documents/:id')
  async deleteDocument(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const d = await this.db.pool.query<{ knowledge_base_id: string; workspace_id: string }>(
      'SELECT knowledge_base_id, workspace_id FROM documents WHERE id = $1',
      [id],
    );
    if (!d.rowCount) throw new AppError('NOT_FOUND', 'Document not found', HttpStatus.NOT_FOUND);
    await this.auth.requireKbAccess(identity, d.rows[0].knowledge_base_id, 'admin');
    await this.db.pool.query(
      "UPDATE versions SET status = 'archived' WHERE document_id = $1 AND status = 'active'",
      [id],
    );
    await this.db.pool.query('UPDATE documents SET archived = true, enabled = false, updated_at = now() WHERE id = $1', [id]);
    await this.db.audit(d.rows[0].workspace_id, identity.userId, 'document_archive', 'document', id);
    return { ok: true };
  }

  @Get('documents/:id/versions')
  async listVersions(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const d = await this.db.pool.query<{ knowledge_base_id: string }>(
      'SELECT knowledge_base_id FROM documents WHERE id = $1',
      [id],
    );
    if (!d.rowCount) throw new AppError('NOT_FOUND', 'Document not found', HttpStatus.NOT_FOUND);
    await this.auth.requireKbAccess(identity, d.rows[0].knowledge_base_id, 'viewer');
    const res = await this.db.pool.query(
      `SELECT id, seq::text AS seq, display_name AS "displayName", original_filename AS "originalFilename",
              digest, format, headers, profile, status, error,
              chunk_strategy AS "chunkStrategy", chunk_size AS "chunkSize", chunk_overlap AS "chunkOverlap",
              graph_build_status AS "graphBuildStatus", index_revision_id AS "indexRevisionId",
              published_at AS "publishedAt", created_at AS "createdAt",
              (SELECT count(*)::int FROM chunks c WHERE c.version_id = versions.id) AS "chunkCount"
       FROM versions WHERE document_id = $1 ORDER BY seq DESC`,
      [id],
    );
    return { items: res.rows.map((r) => ({ ...r, seq: Number(r.seq) })) };
  }

  @Post('documents/:id/versions')
  @HttpCode(202)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: MULTIPART_MAX_FIELDS, fieldSize: MULTIPART_FIELD_SIZE_BYTES },
    }),
  )
  async uploadNewVersion(
    @Param('id', ParseUUIDPipe) documentId: string,
    @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined,
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    const d = await this.db.pool.query<{ knowledge_base_id: string }>(
      'SELECT knowledge_base_id FROM documents WHERE id = $1 AND NOT archived',
      [documentId],
    );
    if (!d.rowCount) throw new AppError('NOT_FOUND', 'Document not found', HttpStatus.NOT_FOUND);
    return this.uploadDocument(
      d.rows[0].knowledge_base_id,
      file,
      { ...(typeof body === 'object' && body ? body : {}), documentId },
      req,
    );
  }

  @Get('versions/:id')
  async getVersion(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT id, document_id AS "documentId", knowledge_base_id AS "knowledgeBaseId",
              display_name AS "displayName", original_filename AS "originalFilename",
              digest, format, headers, profile, status, error,
              graph_build_status AS "graphBuildStatus", parse_config AS "parseConfig",
              published_at AS "publishedAt", created_at AS "createdAt"
       FROM versions WHERE id = $1`,
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Version not found', HttpStatus.NOT_FOUND);
    await this.auth.requireKbAccess(identity, res.rows[0].knowledgeBaseId, 'viewer');
    return res.rows[0];
  }

  @Get('versions/:id/diff')
  async diffVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('against') againstId?: string,
    @Req() req?: Request,
  ) {
    const identity = await this.auth.requireIdentity(req!);
    const vRes = await this.db.pool.query<{ document_id: string; knowledge_base_id: string; seq: string }>(
      'SELECT document_id, knowledge_base_id, seq::text FROM versions WHERE id = $1',
      [id],
    );
    if (!vRes.rowCount) throw new AppError('NOT_FOUND', 'Version not found', HttpStatus.NOT_FOUND);
    await this.auth.requireKbAccess(identity, vRes.rows[0].knowledge_base_id, 'viewer');

    const baseId =
      againstId ||
      (
        await this.db.pool.query<{ id: string }>(
          'SELECT id FROM versions WHERE document_id = $1 AND seq < $2 ORDER BY seq DESC LIMIT 1',
          [vRes.rows[0].document_id, vRes.rows[0].seq],
        )
      ).rows[0]?.id;

    const [oldChunks, newChunks] = await Promise.all([
      baseId
        ? this.db.pool.query('SELECT text, location FROM chunks WHERE version_id = $1', [baseId])
        : Promise.resolve({ rows: [] }),
      this.db.pool.query('SELECT text, location FROM chunks WHERE version_id = $1', [id]),
    ]);
    return {
      versionId: id,
      againstVersionId: baseId ?? null,
      changes: diffChunks(oldChunks.rows, newChunks.rows),
    };
  }

  @Post('versions/:id/publish')
  async publishVersion(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const vRes = await this.db.pool.query<{
      document_id: string;
      knowledge_base_id: string;
      workspace_id: string;
      status: string;
    }>('SELECT document_id, knowledge_base_id, workspace_id, status FROM versions WHERE id = $1', [id]);
    if (!vRes.rowCount) throw new AppError('NOT_FOUND', 'Version not found', HttpStatus.NOT_FOUND);
    const ver = vRes.rows[0];
    await this.auth.requireKbAccess(identity, ver.knowledge_base_id, 'editor');
    if (ver.status !== 'ready' && ver.status !== 'active') {
      throw new AppError('REVISION_CONFLICT', `Cannot publish version in status ${ver.status}`, HttpStatus.CONFLICT);
    }
    await this.db.withAdvisoryLock(`doc:${ver.document_id}`, async (client) => {
      await client.query(
        "UPDATE versions SET status = 'archived' WHERE document_id = $1 AND status = 'active' AND id <> $2",
        [ver.document_id, id],
      );
      await client.query(
        "UPDATE versions SET status = 'active', published_at = now() WHERE id = $1",
        [id],
      );
      await this.db.audit(ver.workspace_id, identity.userId, 'version_publish', 'version', id, {}, client);
    });
    return { ok: true, versionId: id, status: 'active' };
  }

  @Post('versions/:id/rollback')
  @HttpCode(202)
  async rollbackVersion(@Param('id', ParseUUIDPipe) sourceVersionId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const srcRes = await this.db.pool.query<{
      workspace_id: string;
      knowledge_base_id: string;
      document_id: string;
      asset_id: string | null;
      display_name: string | null;
      original_filename: string | null;
      format: string;
      headers: number;
      digest: string;
      chunk_strategy: string;
      chunk_size: number;
      chunk_overlap: number;
    }>(
      `SELECT workspace_id, knowledge_base_id, document_id, asset_id, display_name, original_filename,
              format, headers, digest, chunk_strategy, chunk_size, chunk_overlap
       FROM versions WHERE id = $1`,
      [sourceVersionId],
    );
    if (!srcRes.rowCount) throw new AppError('NOT_FOUND', 'Source version not found', HttpStatus.NOT_FOUND);
    const src = srcRes.rows[0];
    await this.auth.requireKbAccess(identity, src.knowledge_base_id, 'editor');
    const gateway = await this.retrieval.resolveWorkspaceGateway(src.workspace_id);
    const newVersionId = randomUUID();

    // Rollback ALWAYS creates a brand-new version record so historical citations remain immutable (F06!)
    const jobRes = await this.db.withAdvisoryLock(`doc:${src.document_id}`, async (client) => {
      await client.query(
        `INSERT INTO versions (
           id, key, digest, format, headers, profile, status,
           workspace_id, knowledge_base_id, document_id, asset_id,
           display_name, original_filename, chunk_strategy, chunk_size, chunk_overlap,
           source_version_id, uploaded_by
         ) VALUES (
           $1, $2, $3, $4, $5, $6, 'queued',
           $7, $8, $9, $10,
           $11, $12, $13, $14, $15,
           $16, $17
         )`,
        [
          newVersionId,
          src.document_id,
          src.digest,
          src.format,
          src.headers,
          gateway.profile,
          src.workspace_id,
          src.knowledge_base_id,
          src.document_id,
          src.asset_id,
          src.display_name,
          src.original_filename,
          src.chunk_strategy,
          src.chunk_size,
          src.chunk_overlap,
          sourceVersionId,
          identity.userId,
        ],
      );
      const j = await client.query<{ id: string }>(
        `INSERT INTO jobs (workspace_id, knowledge_base_id, type, target_id, status, stage, created_by, payload)
         VALUES ($1, $2, 'version_rollback', $3, 'queued', 'queued', $4, $5::jsonb) RETURNING id`,
        [src.workspace_id, src.knowledge_base_id, newVersionId, identity.userId, JSON.stringify({ sourceVersionId })],
      );
      await this.db.boss.send(
        QUEUE_IMPORT_V2,
        { versionId: newVersionId, jobId: j.rows[0].id },
        { db: { executeSql: (sql, vals) => client.query(sql, vals) } },
      );
      return j.rows[0];
    });
    return { newVersionId, sourceVersionId, jobId: jobRes.id, status: 'queued' };
  }

  @Get('versions/:id/original')
  async downloadOriginal(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const identity = await this.auth.requireIdentity(req);
    const vRes = await this.db.pool.query<{
      knowledge_base_id: string;
      storage_key: string | null;
      mime_type: string | null;
      original_filename: string | null;
      display_name: string | null;
      format: string;
    }>(
      `SELECT v.knowledge_base_id, a.storage_key, a.mime_type, v.original_filename, v.display_name, v.format
       FROM versions v LEFT JOIN assets a ON a.id = v.asset_id WHERE v.id = $1`,
      [id],
    );
    if (!vRes.rowCount) throw new AppError('NOT_FOUND', 'Version not found', HttpStatus.NOT_FOUND);
    const row = vRes.rows[0];
    await this.auth.requireKbAccess(identity, row.knowledge_base_id, 'viewer');
    const storageKey = row.storage_key ?? id;
    if (!this.storage.assetExists(storageKey)) {
      throw new AppError('NOT_FOUND', 'Original file unavailable', HttpStatus.NOT_FOUND);
    }
    await this.storage.streamAssetWithRange(
      storageKey,
      row.mime_type ?? this.storage.mimeForFormat(row.format),
      row.original_filename ?? `${row.display_name ?? 'document'}.${row.format}`,
      req.headers.range,
      res,
    );
  }

  @Get('versions/:id/preview')
  async previewVersion(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const vRes = await this.db.pool.query<{ knowledge_base_id: string; format: string; display_name: string }>(
      'SELECT knowledge_base_id, format, display_name FROM versions WHERE id = $1',
      [id],
    );
    if (!vRes.rowCount) throw new AppError('NOT_FOUND', 'Version not found', HttpStatus.NOT_FOUND);
    await this.auth.requireKbAccess(identity, vRes.rows[0].knowledge_base_id, 'viewer');
    const blocksRes = await this.db.pool.query(
      `SELECT pb.id, pb.block_id AS "blockId", pb.kind, pb.text, pb.location,
              pb.evidence_origin AS "evidenceOrigin", pb.review_status AS "reviewStatus",
              pb.ocr_confidence AS "ocrConfidence"
       FROM parse_blocks pb
       JOIN parse_revisions pr ON pr.id = pb.parse_revision_id
       WHERE pr.version_id = $1
       ORDER BY pr.created_at DESC, pb.reading_order ASC
       LIMIT 500`,
      [id],
    );
    const format = vRes.rows[0].format;
    return {
      versionId: id,
      format,
      displayName: vRes.rows[0].display_name,
      previewMode: format === 'pdf' ? 'pdf_viewer' : format === 'xlsx' ? 'structured_table' : 'structured_blocks',
      fallbackNotice:
        format === 'docx' || format === 'xlsx'
          ? 'DOCX/XLSX 使用结构化预览适配器以确保原文位置映射精确（非像素级 Office 还原）。'
          : null,
      blocks: blocksRes.rows,
    };
  }

  @Get('versions/:id/blocks')
  async listBlocks(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const data = await this.previewVersion(id, req);
    return { items: data.blocks };
  }

  @Get('versions/:id/chunks')
  async listChunks(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('search') search?: string,
    @Query('enabled') enabledRaw?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @Req() req?: Request,
  ) {
    const identity = await this.auth.requireIdentity(req!);
    const vRes = await this.db.pool.query<{ knowledge_base_id: string }>(
      'SELECT knowledge_base_id FROM versions WHERE id = $1',
      [id],
    );
    if (!vRes.rowCount) throw new AppError('NOT_FOUND', 'Version not found', HttpStatus.NOT_FOUND);
    await this.auth.requireKbAccess(identity, vRes.rows[0].knowledge_base_id, 'viewer');

    const limit = Math.min(Math.max(Number(limitRaw ?? 50), 1), 200);
    const offset = Math.max(Number(offsetRaw ?? 0), 0);
    const params: unknown[] = [id];
    let where = 'c.version_id = $1';
    if (search?.trim()) {
      params.push(`%${search.trim()}%`);
      where += ` AND c.text ILIKE $${params.length}`;
    }
    if (enabledRaw === 'true' || enabledRaw === 'false') {
      params.push(enabledRaw === 'true');
      where += ` AND c.enabled = $${params.length}`;
    }
    const count = await this.db.pool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM chunks c WHERE ${where}`,
      params,
    );
    params.push(limit, offset);
    const rows = await this.db.pool.query(
      `SELECT c.id, c.version_id AS "versionId", c.block_id AS "blockId", c.text, c.location,
              c.enabled, c.evidence_origin AS "evidenceOrigin", c.review_status AS "reviewStatus",
              c.engine, c.engine_version AS "engineVersion", c.ocr_confidence AS "ocrConfidence",
              c.extra_keywords AS "extraKeywords", c.verified_at AS "verifiedAt"
       FROM chunks c WHERE ${where} ORDER BY c.id ASC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return { items: rows.rows, total: Number(count.rows[0]?.total ?? 0) };
  }

  @Patch('parse-blocks/:id/review')
  async reviewParseBlock(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z.object({ reviewStatus: z.enum(['approved', 'rejected']), correctedText: z.string().optional() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const bRes = await this.db.pool.query<{ version_id: string; knowledge_base_id: string; block_id: string }>(
      `SELECT pr.version_id, v.knowledge_base_id, pb.block_id
       FROM parse_blocks pb JOIN parse_revisions pr ON pr.id = pb.parse_revision_id
       JOIN versions v ON v.id = pr.version_id WHERE pb.id = $1`,
      [id],
    );
    if (!bRes.rowCount) throw new AppError('NOT_FOUND', 'Parse block not found', HttpStatus.NOT_FOUND);
    const blk = bRes.rows[0];
    await this.auth.requireKbAccess(identity, blk.knowledge_base_id, 'editor');
    await this.db.pool.query(
      `UPDATE parse_blocks SET review_status = $2, text = COALESCE($3, text), reviewed_by = $4, reviewed_at = now() WHERE id = $1`,
      [id, parsed.data.reviewStatus, parsed.data.correctedText ?? null, identity.userId],
    );
    await this.db.pool.query(
      `UPDATE chunks SET review_status = $3, verifier = $4, verified_at = now()
       WHERE version_id = $1 AND block_id = $2`,
      [blk.version_id, blk.block_id, parsed.data.reviewStatus, identity.email ?? identity.userId],
    );
    await this.db.pool.query(
      'UPDATE knowledge_bases SET annotation_revision = annotation_revision + 1 WHERE id = $1',
      [blk.knowledge_base_id],
    );
    return { ok: true, reviewStatus: parsed.data.reviewStatus };
  }

  @Get('chunks/:id')
  async getChunk(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT c.id, c.version_id AS "versionId", c.document_id AS "documentId",
              c.knowledge_base_id AS "knowledgeBaseId", c.text, c.location, c.enabled,
              c.evidence_origin AS "evidenceOrigin", c.review_status AS "reviewStatus",
              c.engine, c.engine_version AS "engineVersion", c.extra_keywords AS "extraKeywords"
       FROM chunks c WHERE c.id = $1`,
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Chunk not found', HttpStatus.NOT_FOUND);
    await this.auth.requireKbAccess(identity, res.rows[0].knowledgeBaseId, 'viewer');
    return res.rows[0];
  }

  @Patch('chunks/:id/annotations')
  async annotateChunk(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        enabled: z.boolean().optional(),
        extraKeywords: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
        note: z.string().max(500).optional(),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const cRes = await this.db.pool.query<{ knowledge_base_id: string }>(
      'SELECT knowledge_base_id FROM chunks WHERE id = $1',
      [id],
    );
    if (!cRes.rowCount) throw new AppError('NOT_FOUND', 'Chunk not found', HttpStatus.NOT_FOUND);
    const kbId = cRes.rows[0].knowledge_base_id;
    await this.auth.requireKbAccess(identity, kbId, 'editor');
    await this.db.pool.query(
      `UPDATE chunks
       SET enabled = COALESCE($2, enabled),
           extra_keywords = COALESCE($3::text[], extra_keywords)
       WHERE id = $1`,
      [id, parsed.data.enabled ?? null, parsed.data.extraKeywords ?? null],
    );
    const kbRev = await this.db.pool.query<{ annotation_revision: string }>(
      'UPDATE knowledge_bases SET annotation_revision = annotation_revision + 1 WHERE id = $1 RETURNING annotation_revision::text',
      [kbId],
    );
    const rev = Number(kbRev.rows[0].annotation_revision);
    await this.db.pool.query(
      `INSERT INTO chunk_annotations (chunk_id, enabled, extra_keywords, note, revision, updated_by)
       VALUES ($1, COALESCE($2, true), COALESCE($3::text[], ARRAY[]::text[]), $4, $5, $6)
       ON CONFLICT (chunk_id) DO UPDATE
       SET enabled = COALESCE($2, chunk_annotations.enabled),
           extra_keywords = COALESCE($3::text[], chunk_annotations.extra_keywords),
           note = COALESCE($4, chunk_annotations.note),
           revision = $5, updated_by = $6, updated_at = now()`,
      [id, parsed.data.enabled ?? null, parsed.data.extraKeywords ?? null, parsed.data.note ?? null, rev, identity.userId],
    );
    await this.db.pool.query(
      'INSERT INTO annotation_revisions (knowledge_base_id, chunk_id, revision, actor_id, diff) VALUES ($1, $2, $3, $4, $5::jsonb)',
      [kbId, id, rev, identity.userId, JSON.stringify(parsed.data)],
    );
    return { ok: true, annotationRevision: rev };
  }

  /**
   * v2 citation endpoint: returns 404 when unauthorized/missing, and STRICTLY 410 SOURCE_SUPERSEDED
   * when authorized but superseded/archived (§8.1).
   */
  @Get('citations/:id')
  async getCitation(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT c.id, c.version_id AS "versionId", c.document_id AS "documentId",
              c.knowledge_base_id AS "knowledgeBaseId", d.display_name AS "displayName",
              v.key, v.status AS "versionStatus", d.enabled AS "docEnabled",
              c.text, c.location, c.evidence_origin AS "evidenceOrigin", c.review_status AS "reviewStatus",
              c.engine, c.engine_version AS "engineVersion", c.ocr_confidence AS "ocrConfidence",
              c.crop_asset_id AS "cropAssetId", c.verifier, c.verified_at AS "verifiedAt"
       FROM chunks c
       JOIN versions v ON v.id = c.version_id
       JOIN documents d ON d.id = v.document_id
       WHERE c.id = $1`,
      [id],
    );
    if (!res.rowCount) {
      throw new AppError('NOT_FOUND', 'Citation not found', HttpStatus.NOT_FOUND);
    }
    const row = res.rows[0];
    // Authorize BEFORE revealing superseded status (no cross-tenant leakage!)
    await this.auth.requireKbAccess(identity, row.knowledgeBaseId, 'viewer');
    if (row.versionStatus !== 'active' || !row.docEnabled) {
      throw new AppError('SOURCE_SUPERSEDED', 'Citation source has been superseded or disabled', HttpStatus.GONE, false, {
        versionId: row.versionId,
        documentId: row.documentId,
        versionStatus: row.versionStatus,
      });
    }
    return { ...row, active: true };
  }

  // --- Batch Import Wizard with staging_assets & preview (F04) ---
  @Post('imports')
  async createImportBatch(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        knowledgeBaseId: z.string().uuid(),
        options: z.record(z.string(), z.unknown()).default({}),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const { workspaceId } = await this.auth.requireKbAccess(identity, parsed.data.knowledgeBaseId, 'editor');
    const res = await this.db.pool.query(
      `INSERT INTO import_batches (workspace_id, knowledge_base_id, status, options, created_by)
       VALUES ($1, $2, 'draft', $3::jsonb, $4)
       RETURNING id, workspace_id AS "workspaceId", knowledge_base_id AS "knowledgeBaseId", status, options`,
      [workspaceId, parsed.data.knowledgeBaseId, JSON.stringify(parsed.data.options), identity.userId],
    );
    return res.rows[0];
  }

  @Post('imports/:id/files')
  @UseInterceptors(
    FilesInterceptor('files', 20, {
      limits: { fileSize: MAX_UPLOAD_BYTES, fields: 20, fieldSize: MULTIPART_FIELD_SIZE_BYTES },
    }),
  )
  async stageImportFiles(
    @Param('id', ParseUUIDPipe) batchId: string,
    @UploadedFiles() files: Array<{ buffer: Buffer; originalname: string }>,
    @Req() req: Request,
  ) {
    const identity = await this.auth.requireIdentity(req);
    const bRes = await this.db.pool.query<{ workspace_id: string; knowledge_base_id: string }>(
      'SELECT workspace_id, knowledge_base_id FROM import_batches WHERE id = $1',
      [batchId],
    );
    if (!bRes.rowCount) throw new AppError('NOT_FOUND', 'Import batch not found', HttpStatus.NOT_FOUND);
    const batch = bRes.rows[0];
    await this.auth.requireKbAccess(identity, batch.knowledge_base_id, 'editor');
    const stagedItems = [];
    for (const file of files ?? []) {
      const decodedName = decodeMultipartFilename(file.originalname);
      const format = extname(decodedName).slice(1).toLowerCase();
      if (!MULTIMODAL_UPLOAD_FORMATS.includes(format as typeof MULTIMODAL_UPLOAD_FORMATS[number])) {
        stagedItems.push({ filename: decodedName, ok: false, error: `UNSUPPORTED_FORMAT:${format}` });
        continue;
      }
      const stg = await this.storage.writeStagingFile(file.buffer);
      const expiresAt = new Date(Date.now() + 2 * 3600 * 1000);
      const ins = await this.db.pool.query<{ id: string }>(
        `INSERT INTO staging_assets (workspace_id, knowledge_base_id, batch_id, storage_key, original_filename, display_name, format, mime_type, byte_size, sha256, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [
          batch.workspace_id,
          batch.knowledge_base_id,
          batchId,
          stg.storageKey,
          decodedName,
          sanitizeDisplayName(decodedName),
          format,
          this.storage.mimeForFormat(format),
          file.buffer.length,
          stg.sha256,
          expiresAt,
          identity.userId,
        ],
      );
      stagedItems.push({ id: ins.rows[0].id, filename: decodedName, format, byteSize: file.buffer.length, ok: true });
    }
    return { batchId, items: stagedItems };
  }

  @Post('imports/:id/preview')
  async previewImportBatch(@Param('id', ParseUUIDPipe) batchId: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const bRes = await this.db.pool.query<{ knowledge_base_id: string }>(
      'SELECT knowledge_base_id FROM import_batches WHERE id = $1',
      [batchId],
    );
    if (!bRes.rowCount) throw new AppError('NOT_FOUND', 'Import batch not found', HttpStatus.NOT_FOUND);
    await this.auth.requireKbAccess(identity, bRes.rows[0].knowledge_base_id, 'editor');
    const opts = uploadV2Options.parse(body ?? {});
    const stgRes = await this.db.pool.query<{
      id: string;
      storage_key: string;
      display_name: string;
      format: string;
    }>(
      "SELECT id, storage_key, display_name, format FROM staging_assets WHERE batch_id = $1 AND status = 'staged'",
      [batchId],
    );
    const previews = [];
    for (const s of stgRes.rows) {
      try {
        const bytes = await this.storage.readStagingFile(s.storage_key);
        const parsed = await parseV2(bytes, {
          format: s.format,
          headerRows: opts.headerRows,
          chunkStrategy: opts.chunkStrategy,
          chunkSize: opts.chunkSize,
          chunkOverlap: opts.chunkOverlap,
          enableOcr: opts.enableOcr,
          enableVision: opts.enableVision,
        });
        previews.push({
          stagingAssetId: s.id,
          displayName: s.display_name,
          format: s.format,
          complete: parsed.complete,
          chunkCount: parsed.chunks.length,
          warnings: parsed.warnings,
          missingPages: parsed.missingPages,
          excelDiagnostics: parsed.excelDiagnostics,
          sampleChunks: parsed.chunks.slice(0, 8),
        });
      } catch (e) {
        previews.push({
          stagingAssetId: s.id,
          displayName: s.display_name,
          format: s.format,
          complete: false,
          error: e instanceof Error ? e.message : 'PREVIEW_FAILED',
        });
      }
    }
    await this.db.pool.query("UPDATE import_batches SET status = 'previewed', updated_at = now() WHERE id = $1", [batchId]);
    return { batchId, previews };
  }

  @Post('imports/:id/commit')
  @HttpCode(202)
  async commitImportBatch(@Param('id', ParseUUIDPipe) batchId: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const bRes = await this.db.pool.query<{ workspace_id: string; knowledge_base_id: string }>(
      'SELECT workspace_id, knowledge_base_id FROM import_batches WHERE id = $1',
      [batchId],
    );
    if (!bRes.rowCount) throw new AppError('NOT_FOUND', 'Import batch not found', HttpStatus.NOT_FOUND);
    const batch = bRes.rows[0];
    await this.auth.requireKbAccess(identity, batch.knowledge_base_id, 'editor');
    const opts = uploadV2Options.parse(body ?? {});
    const gateway = await this.retrieval.resolveWorkspaceGateway(batch.workspace_id);

    const stgRes = await this.db.pool.query<{
      id: string;
      storage_key: string;
      original_filename: string;
      display_name: string;
      format: string;
      mime_type: string;
      byte_size: string;
      sha256: string;
    }>(
      "SELECT id, storage_key, original_filename, display_name, format, mime_type, byte_size::text, sha256 FROM staging_assets WHERE batch_id = $1 AND status = 'staged'",
      [batchId],
    );
    const committed = [];
    for (const s of stgRes.rows) {
      const versionId = randomUUID();
      const assetKey = `asset-${versionId}`;
      const docRes = await this.db.pool.query<{ id: string }>(
        `INSERT INTO documents (workspace_id, knowledge_base_id, display_name, original_filename, created_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [batch.workspace_id, batch.knowledge_base_id, s.display_name, s.original_filename, identity.userId],
      );
      await this.storage.promoteStagingToAsset(s.storage_key, assetKey);
      const assetRes = await this.db.pool.query<{ id: string }>(
        `INSERT INTO assets (workspace_id, storage_key, original_filename, mime_type, byte_size, sha256, kind)
         VALUES ($1, $2, $3, $4, $5, $6, 'original') RETURNING id`,
        [batch.workspace_id, assetKey, s.original_filename, s.mime_type, Number(s.byte_size), s.sha256],
      );
      await this.db.pool.query(
        `INSERT INTO versions (id, key, digest, format, headers, profile, status, workspace_id, knowledge_base_id, document_id, asset_id, display_name, original_filename, chunk_strategy, chunk_size, chunk_overlap, parse_config, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, 'queued', $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17)`,
        [
          versionId,
          docRes.rows[0].id,
          s.sha256,
          s.format,
          opts.headerRows,
          gateway.profile,
          batch.workspace_id,
          batch.knowledge_base_id,
          docRes.rows[0].id,
          assetRes.rows[0].id,
          s.display_name,
          s.original_filename,
          opts.chunkStrategy,
          opts.chunkSize,
          opts.chunkOverlap,
          JSON.stringify({ enableOcr: opts.enableOcr, enableVision: opts.enableVision, autoPublish: opts.autoPublish }),
          identity.userId,
        ],
      );
      const j = await this.db.pool.query<{ id: string }>(
        `INSERT INTO jobs (workspace_id, knowledge_base_id, type, target_id, status, stage, created_by, payload)
         VALUES ($1, $2, 'document_import', $3, 'queued', 'queued', $4, $5::jsonb) RETURNING id`,
        [batch.workspace_id, batch.knowledge_base_id, versionId, identity.userId, JSON.stringify({ displayName: s.display_name, format: s.format })],
      );
      await this.db.pool.query("UPDATE staging_assets SET status = 'committed' WHERE id = $1", [s.id]);
      await this.db.boss.send(QUEUE_IMPORT_V2, { versionId, jobId: j.rows[0].id });
      committed.push({ documentId: docRes.rows[0].id, versionId, jobId: j.rows[0].id, displayName: s.display_name });
    }
    await this.db.pool.query("UPDATE import_batches SET status = 'committed', updated_at = now() WHERE id = $1", [batchId]);
    return { batchId, committed };
  }

  @Delete('imports/:id')
  async cancelImportBatch(@Param('id', ParseUUIDPipe) batchId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const bRes = await this.db.pool.query<{ knowledge_base_id: string }>(
      'SELECT knowledge_base_id FROM import_batches WHERE id = $1',
      [batchId],
    );
    if (!bRes.rowCount) throw new AppError('NOT_FOUND', 'Import batch not found', HttpStatus.NOT_FOUND);
    await this.auth.requireKbAccess(identity, bRes.rows[0].knowledge_base_id, 'editor');
    const stgs = await this.db.pool.query<{ storage_key: string }>(
      "UPDATE staging_assets SET status = 'deleted' WHERE batch_id = $1 AND status = 'staged' RETURNING storage_key",
      [batchId],
    );
    for (const row of stgs.rows) await this.storage.deleteStagingFile(row.storage_key);
    await this.db.pool.query("UPDATE import_batches SET status = 'cancelled', updated_at = now() WHERE id = $1", [batchId]);
    return { ok: true, cleanedFiles: stgs.rowCount ?? 0 };
  }

  // --- Jobs & SSE events ---
  @Get('jobs')
  async listJobs(@Query('workspaceId') workspaceId: string, @Query('status') status?: string, @Req() req?: Request) {
    const identity = await this.auth.requireIdentity(req!);
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'viewer');
    const params: unknown[] = [workspaceId];
    let where = 'workspace_id = $1';
    if (status) {
      params.push(status);
      where += ` AND status = $${params.length}`;
    }
    const res = await this.db.pool.query(
      `SELECT id, workspace_id AS "workspaceId", knowledge_base_id AS "knowledgeBaseId",
              type, target_id AS "targetId", status, stage,
              progress_current AS "progressCurrent", progress_total AS "progressTotal",
              payload, result, error_code AS "errorCode", error_message AS "errorMessage",
              created_at AS "createdAt", updated_at AS "updatedAt", finished_at AS "finishedAt"
       FROM jobs WHERE ${where} ORDER BY created_at DESC LIMIT 100`,
      params,
    );
    return { items: res.rows, total: res.rowCount ?? 0 };
  }

  @Get('jobs/:id')
  async getJob(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT id, workspace_id AS "workspaceId", knowledge_base_id AS "knowledgeBaseId",
              type, target_id AS "targetId", status, stage,
              progress_current AS "progressCurrent", progress_total AS "progressTotal",
              payload, result, error_code AS "errorCode", error_message AS "errorMessage",
              created_at AS "createdAt", finished_at AS "finishedAt"
       FROM jobs WHERE id = $1`,
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Job not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, res.rows[0].workspaceId, 'viewer');
    const events = await this.db.pool.query(
      'SELECT seq::text AS seq, stage, message, progress_current AS "progressCurrent", progress_total AS "progressTotal", created_at AS "createdAt" FROM job_events WHERE job_id = $1 ORDER BY seq ASC',
      [id],
    );
    return { ...res.rows[0], events: events.rows.map((e) => ({ ...e, seq: Number(e.seq) })) };
  }

  @Get('jobs/:id/events')
  async streamJobEvents(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('lastSeq') lastSeqRaw: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const identity = await this.auth.requireIdentity(req);
    const job = await this.db.pool.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM jobs WHERE id = $1',
      [id],
    );
    if (!job.rowCount) throw new AppError('NOT_FOUND', 'Job not found', HttpStatus.NOT_FOUND);
    const wsId = job.rows[0].workspace_id;
    await this.auth.requireWorkspaceRole(identity, wsId, 'viewer');
    const lastSeq = Number(req.headers['last-event-id'] ?? lastSeqRaw ?? 0) || 0;
    await streamSseChannel(this.db, `job:${id}`, lastSeq, res, async () => {
      try {
        await this.auth.requireWorkspaceRole(identity, wsId, 'viewer');
        return true;
      } catch {
        return false;
      }
    });
  }

  @Post('jobs/:id/retry')
  async retryJob(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const jRes = await this.db.pool.query<{
      workspace_id: string;
      type: string;
      target_id: string | null;
      status: string;
    }>('SELECT workspace_id, type, target_id, status FROM jobs WHERE id = $1', [id]);
    if (!jRes.rowCount) throw new AppError('NOT_FOUND', 'Job not found', HttpStatus.NOT_FOUND);
    const job = jRes.rows[0];
    await this.auth.requireWorkspaceRole(identity, job.workspace_id, 'editor');
    if (job.status !== 'failed' && job.status !== 'cancelled') {
      throw new AppError('REVISION_CONFLICT', 'Only failed or cancelled jobs can be retried', HttpStatus.CONFLICT);
    }
    await this.db.pool.query(
      "UPDATE jobs SET status = 'queued', stage = 'queued', error_code = NULL, error_message = NULL, updated_at = now() WHERE id = $1",
      [id],
    );
    if (job.target_id && (job.type === 'document_import' || job.type === 'version_rollback')) {
      await this.db.pool.query("UPDATE versions SET status = 'queued', error = NULL WHERE id = $1", [
        job.target_id,
      ]);
      await this.db.boss.send(QUEUE_IMPORT_V2, { versionId: job.target_id, jobId: id });
    }
    return { ok: true, id, status: 'queued' };
  }

  @Post('jobs/:id/cancel')
  async cancelJob(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const jRes = await this.db.pool.query<{ workspace_id: string; status: string }>(
      'SELECT workspace_id, status FROM jobs WHERE id = $1',
      [id],
    );
    if (!jRes.rowCount) throw new AppError('NOT_FOUND', 'Job not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, jRes.rows[0].workspace_id, 'editor');
    if (['succeeded', 'failed', 'cancelled'].includes(jRes.rows[0].status)) {
      return { ok: true, status: jRes.rows[0].status };
    }
    const nextStatus = jRes.rows[0].status === 'queued' ? 'cancelled' : 'cancel_requested';
    await this.db.pool.query('UPDATE jobs SET status = $2, updated_at = now() WHERE id = $1', [
      id,
      nextStatus,
    ]);
    await this.db.emitEvent(
      jRes.rows[0].workspace_id,
      `job:${id}`,
      'job_cancel_requested',
      { jobId: id, status: nextStatus },
      id,
    );
    return { ok: true, status: nextStatus };
  }
}
