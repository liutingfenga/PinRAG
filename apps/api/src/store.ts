import {
  Injectable,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { PgBoss } from 'pg-boss';
import { parse } from '@pinrag/doc-parser';
import { decide, models, ProviderError, type Candidate } from '@pinrag/rag-core';
import { schema } from './schema.js';

const queue = 'pinrag-import';
const fields = 'id,key,digest,format,status,error,created_at AS "createdAt"';
const sources = 'SELECT c.id,v.key,c.text,c.location,v.id AS "versionId"';
const active = " FROM chunks c JOIN versions v ON c.version_id=v.id WHERE v.status='active'";
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');

@Injectable()
export class Store {
  private pool = new Pool({ connectionString: process.env.DATABASE_URL });
  private boss = new PgBoss(process.env.DATABASE_URL!);
  private dir = process.env.STORAGE_DIR ?? './.uploads';
  private model = models(process.env);

  async onModuleInit() {
    this.pool.on('error', () => console.error('Database connection interrupted'));
    this.boss.on('error', () => console.error('Queue connection interrupted'));
    await mkdir(this.dir, { recursive: true });
    await this.pool.query(schema);
    await this.boss.start();
    await this.boss.createQueue(queue);
    await this.boss.work<{ id: string }>(queue, { pollingIntervalSeconds: 1 }, async ([job]) => {
      try {
        await this.process(job.data.id);
      } catch (e) {
        const message = e instanceof Error ? e.message : '';
        const error =
          e instanceof ProviderError
            ? 'PROVIDER_ERROR'
            : /^(NO_TEXT_PAGES:[0-9,]+|MERGED_DATA|FORMULA_OR_ERROR_CELL|MISSING_HEADER|CHUNK_COUNT|PAGE_LIMIT|ARCHIVE_TOO_LARGE|INVALID_CHUNK)$/.test(
                  message,
                )
              ? message
              : 'IMPORT_FAILED';
        if (job.retryCount < 1) throw Error(error);
        await this.pool.query(
          "UPDATE versions SET status='failed',error=$2 WHERE id=$1 AND status='queued'",
          [job.data.id, error],
        );
      }
    });
  }
  async onModuleDestroy() {
    await this.boss.stop({ graceful: true });
    await this.pool.end();
  }
  async health() {
    await this.pool.query('SELECT 1');
    return {
      status: 'ok',
      embedding: this.model.profile === 'hash-256-v1' ? 'hash' : 'remote',
      rerank: !!this.model.rerank,
      generation: !!this.model.generate,
    };
  }
  private async locked<T>(key: string, work: (db: PoolClient) => Promise<T>) {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
      const result = await work(db);
      await db.query('COMMIT');
      return result;
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    } finally {
      db.release();
    }
  }
  async enqueue(key: string, format: string, headers: number, data: Buffer) {
    const digest = sha(data);
    return this.locked(key, async (db) => {
      const latest = (
        await db.query(
          `SELECT ${fields},headers,profile FROM versions WHERE key=$1 AND status IN ('queued','active') ORDER BY seq DESC LIMIT 1`,
          [key],
        )
      ).rows[0];
      if (
        latest?.digest === digest &&
        latest.format === format &&
        latest.headers === headers &&
        latest.profile === this.model.profile
      )
        return (await db.query(`SELECT ${fields} FROM versions WHERE id=$1`, [latest.id])).rows[0];
      const id = randomUUID();
      await writeFile(join(this.dir, id), data, { flag: 'wx', mode: 0o600 });
      const { rows } = await db.query(
        `INSERT INTO versions(id,key,digest,format,headers,profile,status) VALUES($1,$2,$3,$4,$5,$6,'queued') RETURNING ${fields}`,
        [id, key, digest, format, headers, this.model.profile],
      );
      const job = await this.boss.send(
        queue,
        { id },
        {
          db: { executeSql: (sql, values) => db.query(sql, values) },
          retryLimit: 1,
          retryDelay: 1,
        },
      );
      if (!job) throw new ServiceUnavailableException();
      return rows[0];
    });
  }
  private async process(id: string) {
    const version = (
      await this.pool.query("SELECT * FROM versions WHERE id=$1 AND status='queued'", [id])
    ).rows[0];
    if (!version) return;
    if (version.profile !== this.model.profile) throw Error('PROFILE_CHANGED');
    const bytes = await readFile(join(this.dir, id));
    if (sha(bytes) !== version.digest) throw Error('HASH_MISMATCH');
    const chunks = await parse(bytes, version.format, version.headers);
    const vectors: number[][] = [];
    for (let i = 0; i < chunks.length; i += 32)
      vectors.push(...(await this.model.embed(chunks.slice(i, i + 32).map((c) => c.text))));
    await this.locked(version.key, async (db) => {
      const current = await db.query(
        "SELECT id FROM versions WHERE id=$1 AND status='queued' FOR UPDATE",
        [id],
      );
      if (!current.rowCount) return;
      const newer = await db.query(
        "SELECT 1 FROM versions WHERE key=$1 AND status='active' AND seq>$2",
        [version.key, version.seq],
      );
      if (newer.rowCount) {
        await db.query("UPDATE versions SET status='archived' WHERE id=$1", [id]);
        return;
      }
      await db.query(
        `INSERT INTO chunks(version_id,text,location,embedding)
       SELECT $1,r.text,r.location,r.embedding::vector
       FROM jsonb_to_recordset($2::jsonb) AS r(text text,location jsonb,embedding text)`,
        [
          id,
          JSON.stringify(chunks.map((c, i) => ({ ...c, embedding: JSON.stringify(vectors[i]) }))),
        ],
      );
      await db.query("UPDATE versions SET status='archived' WHERE key=$1 AND status='active'", [
        version.key,
      ]);
      await db.query("UPDATE versions SET status='active' WHERE id=$1", [id]);
    });
  }
  async version(id: string) {
    const result = await this.pool.query(`SELECT ${fields} FROM versions WHERE id=$1`, [id]);
    if (!result.rowCount) throw new NotFoundException();
    return result.rows[0];
  }
  async list() {
    return (await this.pool.query(`SELECT ${fields} FROM versions ORDER BY seq DESC LIMIT 100`))
      .rows;
  }
  async citation(id: string) {
    const { rows } = await this.pool.query(sources + active + ' AND c.id=$1', [id]);
    if (!rows.length) throw new NotFoundException('Citation unavailable or superseded');
    return rows[0];
  }
  async ask(query: string) {
    try {
      const [vector] = await this.model.embed([query]);
      const { rows } = await this.pool.query<Candidate & { profile: string }>(
        sources +
          ',v.profile,CASE WHEN v.profile=$2 THEN 1-(c.embedding <=> $1::vector) END AS similarity' +
          active +
          ' LIMIT 5001',
        [JSON.stringify(vector), this.model.profile],
      );
      if (rows.length > 5000)
        throw new ServiceUnavailableException('Demo corpus exceeds 5000 active chunks');
      if (rows.some((r) => r.profile !== this.model.profile))
        throw new ConflictException('Re-import documents after changing embedding profile');
      const result = await decide(
        query,
        rows.map(({ profile, ...r }) => r),
        this.model,
      );
      const ids = result.citations.map((c) => c.id);
      const audit = await this.pool.query(
        `INSERT INTO decisions(status,reason,generated,citations)
       SELECT $1,$2,$3,$4 WHERE (SELECT count(*)${active} AND c.id=ANY($4::uuid[]))=cardinality($4::uuid[]) RETURNING id`,
        [result.status, result.reason, result.generationCalled, ids],
      );
      if (!audit.rowCount) throw new ConflictException('Sources changed during query, retry');
      return { ...result, requestId: audit.rows[0].id };
    } catch (e) {
      if (e instanceof ProviderError)
        throw new ServiceUnavailableException('Model provider failed');
      throw e;
    }
  }
}
