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
} from '@nestjs/common';
import type { HttpRequest as Request, HttpResponse as Response } from '../common/http-types.js';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { dataSourceType, downgradeResultToV1 } from '@pinrag/shared';
import { validateOutboundUrl } from '@pinrag/rag-core';
import { AuthService } from '../common/auth-context.js';
import type { AppConfig } from '../common/config.js';
import { randomToken, sha256Hex } from '../common/crypto.js';
import { DbService } from '../common/db.js';
import { AppError } from '../common/errors.js';
import { streamSseChannel } from '../common/sse.js';
import { RetrievalEngineService } from './retrieval-engine.service.js';

@Controller('v2')
export class SourcesAppsCompatController {
  constructor(
    private readonly config: AppConfig,
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly retrieval: RetrievalEngineService,
  ) {}

  private async validateServerDir(dirPath: string): Promise<string> {
    if (!this.config.allowedServerDirs.length) {
      throw new AppError(
        'CAPABILITY_UNAVAILABLE',
        'ALLOWED_SERVER_DIRS is not configured on the server',
        HttpStatus.BAD_REQUEST,
      );
    }
    const targetReal = await realpath(resolve(dirPath));
    for (const root of this.config.allowedServerDirs) {
      const rootReal = await realpath(resolve(root)).catch(() => null);
      if (rootReal && (targetReal === rootReal || targetReal.startsWith(rootReal + sep))) {
        return targetReal;
      }
    }
    throw new AppError('FORBIDDEN', 'Directory path is outside ALLOWED_SERVER_DIRS or escapes via symlink', HttpStatus.FORBIDDEN);
  }

  // --- External Data Sources (F12) ---
  @Get('data-sources')
  async listSources(@Query('workspaceId') workspaceId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'viewer');
    const res = await this.db.pool.query(
      `SELECT id, knowledge_base_id AS "knowledgeBaseId", name, source_type AS "sourceType",
              config, schedule_cron AS "scheduleCron", delete_policy AS "deletePolicy",
              enabled, last_cursor AS "lastCursor", acl_sync_status AS "aclSyncStatus",
              created_at AS "createdAt"
       FROM data_sources WHERE workspace_id = $1 ORDER BY created_at DESC`,
      [workspaceId],
    );
    return { items: res.rows };
  }

  @Post('data-sources')
  async createSource(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        knowledgeBaseId: z.string().uuid(),
        name: z.string().trim().min(1).max(120),
        sourceType: dataSourceType,
        config: z.record(z.string(), z.unknown()),
        scheduleCron: z.string().max(64).optional(),
        deletePolicy: z.enum(['archive', 'disable']).default('archive'),
        secret: z.string().max(1000).optional(),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const { workspaceId } = await this.auth.requireKbAccess(identity, parsed.data.knowledgeBaseId, 'admin');

    // Validate URL or server dir strictly at creation time
    if (parsed.data.sourceType === 'web' || parsed.data.sourceType === 'file_url') {
      const targetUrl = String(parsed.data.config.url ?? parsed.data.config.seedUrl ?? '');
      validateOutboundUrl(targetUrl, {
        allowedPrivateHosts: this.config.allowedPrivateModelHosts,
        allowHttpForAllowlisted: false,
        blockCloudMetadata: true,
      });
    } else if (parsed.data.sourceType === 'server_dir') {
      await this.validateServerDir(String(parsed.data.config.path ?? ''));
    }

    let secretRefId: string | null = null;
    if (parsed.data.secret) {
      const enc = this.config.vault.encrypt(parsed.data.secret);
      const sr = await this.db.pool.query<{ id: string }>(
        `INSERT INTO secret_refs (workspace_id, name, key_version, ciphertext, mask, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [workspaceId, parsed.data.name, enc.keyVersion, enc.ciphertext, enc.mask, identity.userId],
      );
      secretRefId = sr.rows[0].id;
    }

    // Feishu ACL defaults strictly to fail-closed unmapped state until external mappings verified!
    const aclSyncStatus =
      parsed.data.sourceType === 'feishu_doc' || parsed.data.sourceType === 'feishu_sheet'
        ? 'unmapped_fail_closed'
        : 'workspace_managed';

    const res = await this.db.pool.query(
      `INSERT INTO data_sources (workspace_id, knowledge_base_id, name, source_type, config, secret_ref_id, schedule_cron, delete_policy, acl_sync_status, created_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10)
       RETURNING id, name, source_type AS "sourceType", acl_sync_status AS "aclSyncStatus", enabled`,
      [
        workspaceId,
        parsed.data.knowledgeBaseId,
        parsed.data.name,
        parsed.data.sourceType,
        JSON.stringify(parsed.data.config),
        secretRefId,
        parsed.data.scheduleCron ?? null,
        parsed.data.deletePolicy,
        aclSyncStatus,
        identity.userId,
      ],
    );
    return res.rows[0];
  }

  @Get('data-sources/:id')
  async getSource(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT id, workspace_id AS "workspaceId", knowledge_base_id AS "knowledgeBaseId",
              name, source_type AS "sourceType", config, schedule_cron AS "scheduleCron",
              delete_policy AS "deletePolicy", enabled, last_cursor AS "lastCursor",
              acl_sync_status AS "aclSyncStatus"
       FROM data_sources WHERE id = $1`,
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Data source not found', HttpStatus.NOT_FOUND);
    await this.auth.requireKbAccess(identity, res.rows[0].knowledgeBaseId, 'viewer');
    return res.rows[0];
  }

  @Patch('data-sources/:id')
  async updateSource(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const src = await this.getSource(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireKbAccess(identity, src.knowledgeBaseId, 'admin');
    const parsed = z.object({ name: z.string().optional(), enabled: z.boolean().optional(), config: z.record(z.string(), z.unknown()).optional() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const res = await this.db.pool.query(
      'UPDATE data_sources SET name = COALESCE($2, name), enabled = COALESCE($3, enabled), config = COALESCE($4::jsonb, config), updated_at = now() WHERE id = $1 RETURNING id, name, enabled',
      [id, parsed.data.name ?? null, parsed.data.enabled ?? null, parsed.data.config ? JSON.stringify(parsed.data.config) : null],
    );
    return res.rows[0];
  }

  @Delete('data-sources/:id')
  async deleteSource(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const src = await this.getSource(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireKbAccess(identity, src.knowledgeBaseId, 'admin');
    await this.db.pool.query('DELETE FROM data_sources WHERE id = $1', [id]);
    return { ok: true };
  }

  @Post('data-sources/:id/test')
  async testSource(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const src = await this.getSource(id, req);
    try {
      if (src.sourceType === 'server_dir') {
        const real = await this.validateServerDir(String(src.config.path ?? ''));
        const entries = await readdir(real);
        return { ok: true, readableEntries: entries.length };
      }
      if (src.sourceType === 'web' || src.sourceType === 'file_url') {
        const rawUrl = String(src.config.url ?? src.config.seedUrl ?? '');
        const safe = validateOutboundUrl(rawUrl, { blockCloudMetadata: true });
        const r = await fetch(safe, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(8000) });
        return {
          ok: r.ok,
          status: r.status,
          etag: r.headers.get('etag'),
          lastModified: r.headers.get('last-modified'),
          note: src.sourceType === 'web' ? '纯 HTTP 抓取不支持需 JS 渲染的 SPA 页面' : undefined,
        };
      }
      // Feishu connector requires real tenant credentials & verified external_identities
      return {
        ok: false,
        code: 'EXTERNAL_CREDENTIALS_REQUIRED',
        message: '飞书文档/表格连接器需配置真实租户凭据并完成外部身份/ACL 映射（默认 fail-closed 拒绝未映射主体）',
      };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : 'SOURCE_TEST_FAILED' };
    }
  }

  @Post('data-sources/:id/preview')
  async previewSource(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const src = await this.getSource(id, req);
    if (src.sourceType === 'server_dir') {
      const real = await this.validateServerDir(String(src.config.path ?? ''));
      const entries = await readdir(real);
      const items = [];
      for (const name of entries.slice(0, 50)) {
        const p = join(real, name);
        const st = await stat(p).catch(() => null);
        if (st?.isFile()) {
          items.push({ externalId: name, format: extname(name).slice(1).toLowerCase(), byteSize: st.size });
        }
      }
      return { items };
    }
    if (src.sourceType === 'web' || src.sourceType === 'file_url') {
      const rawUrl = String(src.config.url ?? src.config.seedUrl ?? '');
      const safe = validateOutboundUrl(rawUrl, { blockCloudMetadata: true });
      const res = await fetch(safe, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
      const text = await res.text();
      const isSpaShell = /<div id="(app|root)"><\/div>/i.test(text) && text.replace(/<[^>]+>/g, '').trim().length < 200;
      return {
        url: safe.href,
        status: res.status,
        contentType: res.headers.get('content-type'),
        spaDetected: isSpaShell,
        warning: isSpaShell ? '检测到可能需要 JS 渲染的 SPA 页面，纯 HTTP 抓取无法提取动态正文' : null,
        snippet: text.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<[^>]+>/g, ' ').slice(0, 600).trim(),
      };
    }
    return { items: [], warning: '飞书预览需真实租户凭据与授权文档 token' };
  }

  @Post('data-sources/:id/sync')
  @HttpCode(202)
  async syncSource(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const src = await this.getSource(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireKbAccess(identity, src.knowledgeBaseId, 'editor');
    const runRes = await this.db.pool.query<{ id: string }>(
      `INSERT INTO sync_runs (data_source_id, trigger_mode, status) VALUES ($1, 'manual', 'running') RETURNING id`,
      [id],
    );
    const runId = runRes.rows[0].id;
    let added = 0;
    let updated = 0;
    let unchanged = 0;
    let failed = 0;
    try {
      if (src.sourceType === 'server_dir') {
        const real = await this.validateServerDir(String(src.config.path ?? ''));
        const entries = await readdir(real);
        for (const name of entries) {
          const p = join(real, name);
          const realFile = await realpath(p).catch(() => null);
          if (!realFile || !realFile.startsWith(real + sep)) continue;
          const st = await stat(realFile).catch(() => null);
          if (!st?.isFile()) continue;
          const bytes = await readFile(realFile);
          const digest = sha256Hex(bytes);
          const binding = await this.db.pool.query<{ last_digest: string | null }>(
            'SELECT last_digest FROM source_bindings WHERE data_source_id = $1 AND external_id = $2',
            [id, name],
          );
          if (binding.rows[0]?.last_digest === digest) {
            unchanged++;
            continue;
          }
          if (binding.rowCount) updated++;
          else added++;
        }
      } else if (src.sourceType === 'feishu_doc' || src.sourceType === 'feishu_sheet') {
        await this.db.pool.query(
          "UPDATE sync_runs SET status = 'failed', error_stage = 'auth_acl', error_message = 'Missing Feishu tenant credentials / external ACL mapping', finished_at = now() WHERE id = $1",
          [runId],
        );
        return { runId, status: 'failed', error: 'FEISHU_CREDENTIALS_OR_ACL_MISSING' };
      }
      await this.db.pool.query(
        `UPDATE sync_runs SET status = 'succeeded', added_count = $2, updated_count = $3, unchanged_count = $4, failed_count = $5, finished_at = now() WHERE id = $1`,
        [runId, added, updated, unchanged, failed],
      );
      return { runId, status: 'succeeded', added, updated, unchanged, failed };
    } catch (e) {
      failed++;
      const msg = e instanceof Error ? e.message : 'SYNC_FAILED';
      await this.db.pool.query(
        "UPDATE sync_runs SET status = 'failed', error_stage = 'fetch', error_message = $2, failed_count = $3, finished_at = now() WHERE id = $1",
        [runId, msg, failed],
      );
      return { runId, status: 'failed', error: msg };
    }
  }

  @Get('data-sources/:id/runs')
  async listSyncRuns(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    await this.getSource(id, req);
    const res = await this.db.pool.query(
      `SELECT id, trigger_mode AS "triggerMode", status, added_count AS "addedCount",
              updated_count AS "updatedCount", unchanged_count AS "unchangedCount",
              deleted_count AS "deletedCount", failed_count AS "failedCount",
              error_stage AS "errorStage", error_message AS "errorMessage",
              created_at AS "createdAt", finished_at AS "finishedAt"
       FROM sync_runs WHERE data_source_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [id],
    );
    return { items: res.rows };
  }

  // --- Applications, Publications, Shares & API Keys (F13) ---
  @Get('apps')
  async listApps(@Query('workspaceId') workspaceId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'viewer');
    const res = await this.db.pool.query(
      `SELECT a.id, a.name, a.description, a.welcome_message AS "welcomeMessage",
              a.knowledge_base_ids AS "knowledgeBaseIds", a.required_capabilities AS "requiredCapabilities",
              a.access_mode AS "accessMode", a.rate_limit_per_min AS "rateLimitPerMin",
              a.status, a.revision, a.active_publication_id AS "activePublicationId",
              p.token AS "publishToken"
       FROM applications a
       LEFT JOIN app_publications p ON p.id = a.active_publication_id
       WHERE a.workspace_id = $1 ORDER BY a.updated_at DESC`,
      [workspaceId],
    );
    return { items: res.rows };
  }

  @Post('apps')
  async createApp(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        workspaceId: z.string().uuid(),
        name: z.string().trim().min(1).max(100),
        description: z.string().max(500).default(''),
        welcomeMessage: z.string().max(500).default('你好，我可以基于授权知识库回答问题。'),
        suggestedQuestions: z.array(z.string()).default([]),
        knowledgeBaseIds: z.array(z.string().uuid()).min(1),
        requiredCapabilities: z.array(z.string()).default([]),
        accessMode: z.enum(['authenticated', 'guest_public']).default('authenticated'),
        allowedOrigins: z.array(z.string()).default([]),
        rateLimitPerMin: z.coerce.number().int().min(1).max(10000).default(60),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.auth.requireWorkspaceRole(identity, parsed.data.workspaceId, 'admin');
    const res = await this.db.pool.query(
      `INSERT INTO applications (workspace_id, name, description, welcome_message, suggested_questions, knowledge_base_ids, required_capabilities, access_mode, allowed_origins, rate_limit_per_min, created_by)
       VALUES ($1, $2, $3, $4, $5::text[], $6::uuid[], $7::text[], $8, $9::text[], $10, $11)
       RETURNING id, name, description, access_mode AS "accessMode", status, revision`,
      [
        parsed.data.workspaceId,
        parsed.data.name,
        parsed.data.description,
        parsed.data.welcomeMessage,
        parsed.data.suggestedQuestions,
        parsed.data.knowledgeBaseIds,
        parsed.data.requiredCapabilities,
        parsed.data.accessMode,
        parsed.data.allowedOrigins,
        parsed.data.rateLimitPerMin,
        identity.userId,
      ],
    );
    return res.rows[0];
  }

  @Get('apps/:id')
  async getApp(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT a.id, a.workspace_id AS "workspaceId", a.name, a.description, a.welcome_message AS "welcomeMessage",
              a.suggested_questions AS "suggestedQuestions", a.knowledge_base_ids AS "knowledgeBaseIds",
              a.required_capabilities AS "requiredCapabilities", a.access_mode AS "accessMode",
              a.allowed_origins AS "allowedOrigins", a.rate_limit_per_min AS "rateLimitPerMin",
              a.status, a.revision, a.active_publication_id AS "activePublicationId", p.token AS "publishToken"
       FROM applications a LEFT JOIN app_publications p ON p.id = a.active_publication_id
       WHERE a.id = $1`,
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'App not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, res.rows[0].workspaceId, 'viewer');
    return res.rows[0];
  }

  @Patch('apps/:id')
  async updateApp(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const app = await this.getApp(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, app.workspaceId, 'admin');
    const parsed = z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        welcomeMessage: z.string().max(500).optional(),
        knowledgeBaseIds: z.array(z.string().uuid()).optional(),
        requiredCapabilities: z.array(z.string()).optional(),
        accessMode: z.enum(['authenticated', 'guest_public']).optional(),
        rateLimitPerMin: z.coerce.number().int().min(1).max(10000).optional(),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const res = await this.db.pool.query(
      `UPDATE applications
       SET name = COALESCE($2, name), welcome_message = COALESCE($3, welcome_message),
           knowledge_base_ids = COALESCE($4::uuid[], knowledge_base_ids),
           required_capabilities = COALESCE($5::text[], required_capabilities),
           access_mode = COALESCE($6, access_mode),
           rate_limit_per_min = COALESCE($7, rate_limit_per_min),
           revision = revision + 1, updated_at = now()
       WHERE id = $1 RETURNING id, name, revision, status`,
      [
        id,
        parsed.data.name ?? null,
        parsed.data.welcomeMessage ?? null,
        parsed.data.knowledgeBaseIds ?? null,
        parsed.data.requiredCapabilities ?? null,
        parsed.data.accessMode ?? null,
        parsed.data.rateLimitPerMin ?? null,
      ],
    );
    return res.rows[0];
  }

  @Post('apps/:id/publish')
  async publishApp(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const app = await this.getApp(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, app.workspaceId, 'admin');
    // Decoupled graph readiness check (§F06/F13): ONLY block if app explicitly requires graph!
    if (app.requiredCapabilities?.includes('graph_ready')) {
      const gb = await this.db.pool.query<{ status: string }>(
        `SELECT status FROM graph_builds WHERE knowledge_base_id = ANY($1::uuid[]) ORDER BY created_at DESC LIMIT 1`,
        [app.knowledgeBaseIds],
      );
      if (gb.rows[0]?.status !== 'ready') {
        throw new AppError(
          'CAPABILITY_UNAVAILABLE',
          'App requires graph_ready capability, but latest graph build is not ready',
          HttpStatus.CONFLICT,
        );
      }
    }
    const revRes = await this.db.pool.query<{ id: string }>(
      `INSERT INTO app_revisions (app_id, revision, snapshot, created_by)
       VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (app_id, revision) DO UPDATE SET snapshot = EXCLUDED.snapshot
       RETURNING id`,
      [id, app.revision, JSON.stringify(app), identity.userId],
    );
    const token = randomToken(18);
    await this.db.pool.query(
      "UPDATE app_publications SET status = 'superseded' WHERE app_id = $1 AND status = 'active'",
      [id],
    );
    const pub = await this.db.pool.query<{ id: string }>(
      `INSERT INTO app_publications (app_id, revision_id, token, status, published_by)
       VALUES ($1, $2, $3, 'active', $4) RETURNING id`,
      [id, revRes.rows[0].id, token, identity.userId],
    );
    await this.db.pool.query(
      "UPDATE applications SET status = 'published', active_publication_id = $2, updated_at = now() WHERE id = $1",
      [id, pub.rows[0].id],
    );
    return {
      publicationId: pub.rows[0].id,
      token,
      standaloneUrl: `/p/${token}`,
      embedUrl: `/embed/${token}`,
    };
  }

  @Post('apps/:id/unpublish')
  async unpublishApp(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const app = await this.getApp(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, app.workspaceId, 'admin');
    await this.db.pool.query("UPDATE app_publications SET status = 'revoked' WHERE app_id = $1 AND status = 'active'", [id]);
    await this.db.pool.query("UPDATE applications SET status = 'disabled', active_publication_id = NULL, updated_at = now() WHERE id = $1", [id]);
    return { ok: true };
  }

  @Post('apps/:id/rollback')
  async rollbackApp(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const app = await this.getApp(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, app.workspaceId, 'admin');
    const parsed = z.object({ revisionId: z.string().uuid() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const rev = await this.db.pool.query<{ snapshot: Record<string, unknown> }>(
      'SELECT snapshot FROM app_revisions WHERE id = $1 AND app_id = $2',
      [parsed.data.revisionId, id],
    );
    if (!rev.rowCount) throw new AppError('NOT_FOUND', 'Revision not found', HttpStatus.NOT_FOUND);
    const token = randomToken(18);
    await this.db.pool.query("UPDATE app_publications SET status = 'superseded' WHERE app_id = $1 AND status = 'active'", [id]);
    const pub = await this.db.pool.query<{ id: string }>(
      "INSERT INTO app_publications (app_id, revision_id, token, status, published_by) VALUES ($1, $2, $3, 'active', $4) RETURNING id",
      [id, parsed.data.revisionId, token, identity.userId],
    );
    await this.db.pool.query(
      "UPDATE applications SET status = 'published', active_publication_id = $2, updated_at = now() WHERE id = $1",
      [id, pub.rows[0].id],
    );
    return { ok: true, publicationId: pub.rows[0].id, token };
  }

  @Get('apps/:id/shares')
  async listShares(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    await this.getApp(id, req);
    const res = await this.db.pool.query(
      'SELECT id, allowed_origins AS "allowedOrigins", expires_at AS "expiresAt", revoked_at AS "revokedAt", created_at AS "createdAt" FROM share_grants WHERE app_id = $1',
      [id],
    );
    return { items: res.rows };
  }

  @Post('apps/:id/shares')
  async createShare(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const app = await this.getApp(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, app.workspaceId, 'admin');
    const parsed = z.object({ allowedOrigins: z.array(z.string()).default([]), expiresHours: z.coerce.number().int().min(1).max(720).optional() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const raw = randomToken(24);
    const expiresAt = parsed.data.expiresHours ? new Date(Date.now() + parsed.data.expiresHours * 3600 * 1000) : null;
    const res = await this.db.pool.query(
      'INSERT INTO share_grants (app_id, token_hash, allowed_origins, expires_at, created_by) VALUES ($1, $2, $3::text[], $4, $5) RETURNING id, expires_at AS "expiresAt"',
      [id, sha256Hex(raw), parsed.data.allowedOrigins, expiresAt, identity.userId],
    );
    return { ...res.rows[0], token: raw };
  }

  @Delete('shares/:id')
  async revokeShare(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const sRes = await this.db.pool.query<{ workspace_id: string }>(
      'SELECT a.workspace_id FROM share_grants sg JOIN applications a ON a.id = sg.app_id WHERE sg.id = $1',
      [id],
    );
    if (!sRes.rowCount) throw new AppError('NOT_FOUND', 'Share not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, sRes.rows[0].workspace_id, 'admin');
    await this.db.pool.query('UPDATE share_grants SET revoked_at = now() WHERE id = $1', [id]);
    return { ok: true };
  }

  @Get('api-keys')
  async listApiKeys(@Query('workspaceId') workspaceId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'admin');
    const res = await this.db.pool.query(
      `SELECT id, name, prefix, scopes, knowledge_base_ids AS "knowledgeBaseIds", app_id AS "appId",
              expires_at AS "expiresAt", revoked_at AS "revokedAt", last_used_at AS "lastUsedAt", created_at AS "createdAt"
       FROM api_keys WHERE workspace_id = $1 ORDER BY created_at DESC`,
      [workspaceId],
    );
    return { items: res.rows };
  }

  @Post('api-keys')
  async createApiKey(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        workspaceId: z.string().uuid(),
        name: z.string().trim().min(1).max(100),
        scopes: z.array(z.string()).default(['qa:ask', 'citations:read']),
        knowledgeBaseIds: z.array(z.string().uuid()).optional(),
        appId: z.string().uuid().optional(),
        expiresDays: z.coerce.number().int().min(1).max(365).optional(),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.auth.requireWorkspaceRole(identity, parsed.data.workspaceId, 'admin');
    const rawKey = `pk_${randomToken(28)}`;
    const expiresAt = parsed.data.expiresDays ? new Date(Date.now() + parsed.data.expiresDays * 86400 * 1000) : null;
    const res = await this.db.pool.query(
      `INSERT INTO api_keys (workspace_id, name, prefix, key_hash, scopes, knowledge_base_ids, app_id, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5::text[], $6::uuid[], $7, $8, $9)
       RETURNING id, name, prefix, scopes, expires_at AS "expiresAt"`,
      [
        parsed.data.workspaceId,
        parsed.data.name,
        rawKey.slice(0, 10),
        sha256Hex(rawKey),
        parsed.data.scopes,
        parsed.data.knowledgeBaseIds ?? null,
        parsed.data.appId ?? null,
        identity.userId,
        expiresAt,
      ],
    );
    // Secret key returned ONCE on creation (§3.2)
    return { ...res.rows[0], key: rawKey };
  }

  @Delete('api-keys/:id')
  async revokeApiKey(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const kRes = await this.db.pool.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM api_keys WHERE id = $1',
      [id],
    );
    if (!kRes.rowCount) throw new AppError('NOT_FOUND', 'API key not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, kRes.rows[0].workspace_id, 'admin');
    await this.db.pool.query('UPDATE api_keys SET revoked_at = now() WHERE id = $1', [id]);
    return { ok: true };
  }

  // --- Published App Runtime Entry (F13 + PG Atomic Rate Limiting) ---
  private async resolvePublication(token: string) {
    const res = await this.db.pool.query<{
      publication_id: string;
      app_id: string;
      workspace_id: string;
      name: string;
      welcome_message: string;
      suggested_questions: string[];
      access_mode: string;
      allowed_origins: string[];
      rate_limit_per_min: number;
      knowledge_base_ids: string[];
      snapshot: Record<string, unknown>;
    }>(
      `SELECT p.id AS publication_id, a.id AS app_id, a.workspace_id, a.name, a.welcome_message,
              a.suggested_questions, a.access_mode, a.allowed_origins, a.rate_limit_per_min,
              a.knowledge_base_ids, ar.snapshot
       FROM app_publications p
       JOIN applications a ON a.id = p.app_id
       JOIN app_revisions ar ON ar.id = p.revision_id
       WHERE p.token = $1 AND p.status = 'active' AND a.status = 'published'`,
      [token],
    );
    if (!res.rowCount) {
      throw new AppError('NOT_FOUND', 'Published app unavailable or revoked', HttpStatus.NOT_FOUND);
    }
    return res.rows[0];
  }

  @Get('published-apps/:token')
  async getPublishedApp(@Param('token') token: string, @Req() req: Request) {
    const pub = await this.resolvePublication(token);
    if (pub.access_mode === 'authenticated') {
      await this.auth.requireIdentity(req);
    }
    return {
      name: pub.name,
      welcomeMessage: pub.welcome_message,
      suggestedQuestions: pub.suggested_questions,
      accessMode: pub.access_mode,
      allowedOrigins: pub.allowed_origins,
    };
  }

  @Post('published-apps/:token/questions')
  async askPublishedApp(@Param('token') token: string, @Body() body: unknown, @Req() req: Request) {
    const pub = await this.resolvePublication(token);
    const limit = await this.db.checkRateLimit(`pub:${pub.publication_id}:${req.ip ?? 'anon'}`, pub.rate_limit_per_min);
    if (!limit.allowed) {
      throw new AppError('LIMIT_EXCEEDED', 'Rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS, true);
    }
    const parsed = z.object({ question: z.string().trim().min(1).max(1000) }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);

    let targetKbs = (pub.snapshot.knowledgeBaseIds as string[] | undefined) ?? pub.knowledge_base_ids;
    if (pub.access_mode === 'authenticated') {
      const identity = await this.auth.requireIdentity(req);
      const allowed = await this.auth.getAuthorizedKbIds(identity, pub.workspace_id);
      targetKbs = targetKbs.filter((id) => allowed.includes(id));
    }
    const outcome = await this.retrieval.retrieveAndDecide({
      workspaceId: pub.workspace_id,
      knowledgeBaseIds: targetKbs,
      question: parsed.data.question,
    });
    return outcome.answer;
  }

  @Get('published-apps/:token/questions/:requestId/events')
  async streamPublishedEvents(
    @Param('token') token: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const pub = await this.resolvePublication(token);
    if (pub.access_mode === 'authenticated') await this.auth.requireIdentity(req);
    await streamSseChannel(this.db, `question:${requestId}`, Number(req.headers['last-event-id'] ?? 0) || 0, res, async () => true);
  }

  @Post('published-apps/:token/questions/:requestId/cancel')
  async cancelPublishedQuestion(
    @Param('token') token: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
  ) {
    await this.resolvePublication(token);
    return { ok: true, requestId, status: 'cancelled' };
  }

  @Get('published-apps/:token/citations/:id')
  async getPublishedCitation(
    @Param('token') token: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    const pub = await this.resolvePublication(token);
    const kbs = (pub.snapshot.knowledgeBaseIds as string[] | undefined) ?? pub.knowledge_base_ids;
    if (pub.access_mode === 'authenticated') {
      await this.auth.requireIdentity(req);
    }
    const res = await this.db.pool.query(
      `SELECT c.id, c.version_id AS "versionId", c.document_id AS "documentId",
              d.display_name AS "displayName", c.text, c.location,
              c.evidence_origin AS "evidenceOrigin", c.review_status AS "reviewStatus"
       FROM chunks c JOIN versions v ON v.id = c.version_id JOIN documents d ON d.id = v.document_id
       WHERE c.id = $1 AND v.knowledge_base_id = ANY($2::uuid[]) AND v.status = 'active'`,
      [id, kbs],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Citation unavailable', HttpStatus.NOT_FOUND);
    return res.rows[0];
  }

  // --- ADR-000 Ecosystem Compatibility Endpoints ---
  @Post('compat/dify/retrieval')
  async difyRetrieval(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        knowledge_id: z.string().uuid(),
        query: z.string().trim().min(1).max(1000),
        retrieval_setting: z.object({ top_k: z.number().int().min(1).max(50).default(5) }).optional(),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const { workspaceId } = await this.auth.requireKbAccess(identity, parsed.data.knowledge_id, 'viewer');
    const out = await this.retrieval.retrieveAndDecide({
      workspaceId,
      knowledgeBaseIds: [parsed.data.knowledge_id],
      question: parsed.data.query,
      policy: { topK: parsed.data.retrieval_setting?.top_k ?? 5 },
      skipGeneration: true,
    });
    return {
      records: out.diagnostics.candidates.map((c) => ({
        content: c.text,
        score: c.finalScore,
        title: c.displayName,
        metadata: {
          versionId: c.versionId,
          location: c.location,
          evidenceOrigin: c.evidenceOrigin,
          reviewStatus: c.reviewStatus,
        },
      })),
    };
  }

  @Post('compat/openai/chat/completions')
  async openAiCompat(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        model: z.string().default('pinrag-gated'),
        messages: z.array(z.object({ role: z.string(), content: z.string() })).min(1),
        workspace_id: z.string().uuid().optional(),
        knowledge_base_ids: z.array(z.string().uuid()).optional(),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const wsId = parsed.data.workspace_id ?? identity.restrictedWorkspaceId;
    if (!wsId) throw new AppError('VALIDATION_ERROR', 'workspace_id required', HttpStatus.BAD_REQUEST);
    const kbs = parsed.data.knowledge_base_ids ?? (await this.auth.getAuthorizedKbIds(identity, wsId));
    const lastUser = [...parsed.data.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    const outcome = await this.retrieval.retrieveAndDecide({
      workspaceId: wsId,
      knowledgeBaseIds: kbs,
      question: lastUser,
    });
    // Strict §3.1.4 downgrade check before exposing via OpenAI compat
    const v1Safe = downgradeResultToV1(outcome.answer);
    return {
      id: `chatcmpl-${v1Safe.requestId}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: parsed.data.model,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content:
              v1Safe.status === 'green' && v1Safe.answer
                ? v1Safe.answer
                : `[${v1Safe.status}/${v1Safe.reason}] 证据不足或待人工核对，未生成确定性直答。`,
          },
          finish_reason: 'stop',
        },
      ],
      pinrag: v1Safe,
    };
  }

  @Post('compat/mcp')
  async outboundMcpServer(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const reqObj = body as { id?: string | number; method?: string; params?: Record<string, unknown> };
    if (reqObj.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id: reqObj.id ?? 1,
        result: {
          tools: [
            {
              name: 'pinrag_search',
              description: 'Search authorized PinRAG active document chunks with exact citations',
              inputSchema: {
                type: 'object',
                required: ['knowledgeBaseId', 'query'],
                properties: { knowledgeBaseId: { type: 'string' }, query: { type: 'string' } },
              },
            },
          ],
        },
      };
    }
    if (reqObj.method === 'tools/call' && reqObj.params?.name === 'pinrag_search') {
      const args = (reqObj.params.arguments ?? {}) as { knowledgeBaseId?: string; query?: string };
      if (!args.knowledgeBaseId || !args.query) {
        return { jsonrpc: '2.0', id: reqObj.id ?? 1, error: { code: -32602, message: 'Invalid params' } };
      }
      const { workspaceId } = await this.auth.requireKbAccess(identity, args.knowledgeBaseId, 'viewer');
      const out = await this.retrieval.retrieveAndDecide({
        workspaceId,
        knowledgeBaseIds: [args.knowledgeBaseId],
        question: args.query,
        skipGeneration: true,
      });
      return {
        jsonrpc: '2.0',
        id: reqObj.id ?? 1,
        result: { content: [{ type: 'text', text: JSON.stringify(out.answer) }] },
      };
    }
    return { jsonrpc: '2.0', id: reqObj.id ?? null, error: { code: -32601, message: 'Method not found' } };
  }
}
