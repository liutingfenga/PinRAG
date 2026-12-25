import { EventEmitter } from 'node:events';
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Client, Pool, type PoolClient } from 'pg';
import { PgBoss } from 'pg-boss';
import { runMigrations } from '../migrations/runner.js';
import type { AppConfig } from './config.js';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';

export const DEFAULT_WORKSPACE_ID = '00000000-0000-4000-8000-000000000001';
export const DEFAULT_KB_ID = '00000000-0000-4000-8000-000000000002';
export const EVENT_CHANNEL = 'pinrag_events';

export interface NotifySignal {
  seq: number;
  channel: string;
  eventType: string;
  workspaceId: string;
  resourceId?: string | null;
}

/**
 * Shared PostgreSQL service managing:
 * 1. Bounded query Pool (explicit `max`)
 * 2. pg-boss queue instance
 * 3. Dedicated single LISTEN client (never 1 PG connection per SSE client!)
 *    with automatic reconnect, <8000-byte NOTIFY payload enforcement,
 *    and durable event_logs catchup by `lastSeq`.
 */
@Injectable()
export class DbService implements OnModuleInit, OnModuleDestroy {
  readonly pool: Pool;
  readonly boss: PgBoss;
  readonly emitter = new EventEmitter();
  private listenClient: Client | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private shuttingDown = false;
  private lastConnected = false;

  constructor(private readonly config: AppConfig) {
    this.emitter.setMaxListeners(500);
    // Reserve connections explicitly for pg-boss + 1 dedicated LISTEN client
    const queryPoolMax = Math.max(4, config.pgPoolMax - 3);
    this.pool = new Pool({
      connectionString: config.databaseUrl,
      max: queryPoolMax,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
    this.boss = new PgBoss({
      connectionString: config.databaseUrl,
      max: 2,
    });
  }

  async onModuleInit() {
    this.pool.on('error', () => console.error('PG query pool error'));
    this.boss.on('error', () => console.error('pg-boss queue error'));

    const sqlDir = [
      resolve(process.cwd(), 'migrations'),
      resolve(process.cwd(), 'apps/api/src/migrations'),
    ].find((d) => existsSync(d));
    if (sqlDir) {
      await runMigrations(this.pool, sqlDir);
    }

    await this.boss.start();
    await this.startListener();
  }

  async onModuleDestroy() {
    this.shuttingDown = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.listenClient) {
      await this.listenClient.query(`UNLISTEN ${EVENT_CHANNEL}`).catch(() => undefined);
      await this.listenClient.end().catch(() => undefined);
      this.listenClient = null;
    }
    await this.boss.stop({ graceful: true }).catch(() => undefined);
    await this.pool.end().catch(() => undefined);
  }

  private async startListener() {
    if (this.shuttingDown) return;
    try {
      const client = new Client({ connectionString: this.config.databaseUrl });
      client.on('error', () => {
        this.lastConnected = false;
        this.scheduleReconnect();
      });
      client.on('end', () => {
        this.lastConnected = false;
        this.scheduleReconnect();
      });
      client.on('notification', (msg) => {
        if (msg.channel !== EVENT_CHANNEL || !msg.payload) return;
        try {
          const parsed = JSON.parse(msg.payload) as NotifySignal;
          this.emitter.emit('signal', parsed);
          this.emitter.emit(`channel:${parsed.channel}`, parsed);
        } catch {
          // Ignore malformed notify payloads
        }
      });
      await client.connect();
      await client.query(`LISTEN ${EVENT_CHANNEL}`);
      this.listenClient = client;
      this.lastConnected = true;
      // Notify subscribers to catch up missed events via `lastSeq`
      this.emitter.emit('reconnected');
    } catch {
      this.lastConnected = false;
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    if (this.shuttingDown || this.reconnectTimer) return;
    this.listenClient = null;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.startListener();
    }, 2000);
  }

  get listenerConnected(): boolean {
    return this.lastConnected;
  }

  get poolStats() {
    return {
      totalCount: this.pool.totalCount,
      idleCount: this.pool.idleCount,
      waitingCount: this.pool.waitingCount,
      configuredMax: this.pool.options.max ?? null,
      listenerConnected: this.lastConnected,
    };
  }

  async withAdvisoryLock<T>(lockKey: string, work: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockKey]);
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

  /**
   * Append a durable event to `event_logs` and broadcast a compact (<8000-byte) NOTIFY signal.
   */
  async emitEvent(
    workspaceId: string,
    channel: string,
    eventType: string,
    payload: Record<string, unknown>,
    resourceId?: string | null,
    client?: PoolClient,
  ): Promise<number> {
    const runner = client ?? this.pool;
    const res = await runner.query<{ seq: string }>(
      `INSERT INTO event_logs (workspace_id, channel, event_type, resource_id, payload)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING seq::text`,
      [workspaceId, channel, eventType, resourceId ?? null, JSON.stringify(payload)],
    );
    const seq = Number(res.rows[0].seq);
    const signal: NotifySignal = { seq, channel, eventType, workspaceId, resourceId };
    const encoded = JSON.stringify(signal);
    // Strict PostgreSQL 16 NOTIFY payload limit (< 8000 bytes)
    if (Buffer.byteLength(encoded, 'utf8') < 7500) {
      await runner.query('SELECT pg_notify($1, $2)', [EVENT_CHANNEL, encoded]);
    }
    return seq;
  }

  async fetchEventsSince(channel: string, lastSeq: number, limit = 200) {
    const res = await this.pool.query(
      `SELECT seq::bigint, workspace_id AS "workspaceId", channel, event_type AS "eventType",
              resource_id AS "resourceId", payload, created_at AS "createdAt"
       FROM event_logs
       WHERE channel = $1 AND seq > $2
       ORDER BY seq ASC
       LIMIT $3`,
      [channel, lastSeq, Math.min(limit, 500)],
    );
    return res.rows.map((r) => ({ ...r, seq: Number(r.seq) }));
  }

  /**
   * Atomic PostgreSQL fixed-window rate limiter (§11.3 / F13).
   */
  async checkRateLimit(bucketKey: string, limitPerMinute: number): Promise<{ allowed: boolean; count: number }> {
    const res = await this.pool.query<{ count: number }>(
      `INSERT INTO rate_limit_buckets (bucket_key, window_start, count)
       VALUES ($1, date_trunc('minute', now()), 1)
       ON CONFLICT (bucket_key, window_start)
       DO UPDATE SET count = rate_limit_buckets.count + 1
       RETURNING count`,
      [bucketKey],
    );
    const count = res.rows[0].count;
    return { allowed: count <= limitPerMinute, count };
  }

  async bumpAclRevision(workspaceId: string, reason: string, actorId?: string | null, kbId?: string | null, client?: PoolClient) {
    const runner = client ?? this.pool;
    const ws = await runner.query<{ acl_revision: string }>(
      'UPDATE workspaces SET acl_revision = acl_revision + 1, updated_at = now() WHERE id = $1 RETURNING acl_revision::text',
      [workspaceId],
    );
    const rev = Number(ws.rows[0]?.acl_revision ?? 1);
    if (kbId) {
      await runner.query(
        'UPDATE knowledge_bases SET acl_revision = acl_revision + 1, updated_at = now() WHERE id = $1',
        [kbId],
      );
    }
    await runner.query(
      'INSERT INTO acl_revisions (workspace_id, knowledge_base_id, revision, reason, actor_id) VALUES ($1, $2, $3, $4, $5)',
      [workspaceId, kbId ?? null, rev, reason, actorId ?? null],
    );
    return rev;
  }

  async audit(
    workspaceId: string,
    actorId: string | null,
    action: string,
    resourceType: string,
    resourceId: string | null,
    details: Record<string, unknown> = {},
    client?: PoolClient,
  ) {
    const runner = client ?? this.pool;
    await runner.query(
      `INSERT INTO audit_events (workspace_id, actor_id, action, resource_type, resource_id, details)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [workspaceId, actorId, action, resourceType, resourceId, JSON.stringify(details)],
    );
  }
}
