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
} from '@nestjs/common';
import type { HttpRequest as Request } from '../common/http-types.js';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import {
  generateOpenApiSpec,
  MAX_DISPLAY_NAME_BYTES,
  MAX_DISPLAY_NAME_CHARS,
  MAX_UPLOAD_BYTES,
  modelRole,
  MULTIMODAL_UPLOAD_FORMATS,
  rerankAdapterId,
  resolveEmbeddingDisplay,
} from '@pinrag/shared';
import {
  compareEvaluationRuns,
  detectSnapshotInvalidation,
  evalCaseV2Schema,
  evaluateV2,
  exportCasesToCsv,
  parseCasesFromCsv,
  type EvalCaseResultV2,
  type EvalMetricsV2,
  type EvalSnapshotV2,
} from '@pinrag/eval-engine';
import { createRoleGateway, resolveIndexStrategy, validateOutboundUrl } from '@pinrag/rag-core';
import { checkDoclingHealth } from '@pinrag/doc-parser';
import { AuthService } from '../common/auth-context.js';
import type { AppConfig } from '../common/config.js';
import { redactText } from '../common/crypto.js';
import { DbService } from '../common/db.js';
import { AppError } from '../common/errors.js';
import { QUEUE_INDEX_REBUILD } from './ingest-worker.service.js';
import { RetrievalEngineService } from './retrieval-engine.service.js';

@Controller('v2')
export class EvalModelsObsController {
  constructor(
    private readonly config: AppConfig,
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly retrieval: RetrievalEngineService,
  ) {}

  // --- System status, capabilities & OpenAPI (F02 / §11.2) ---
  @Get('openapi.json')
  getOpenApi() {
    return generateOpenApiSpec();
  }

  @Get('system/status')
  async systemStatus() {
    await this.db.pool.query('SELECT 1');
    const gw = this.retrieval.defaultGateway;
    const embedding = resolveEmbeddingDisplay({
      mode: gw.embeddingMode,
      provider: gw.embeddingProvider,
      model: gw.embeddingModel,
      profile: gw.profile,
      dimensions: gw.embeddingDims,
      configured: true,
    });
    let parserStatus: { configured: boolean; reachable: boolean; detail?: unknown } = {
      configured: Boolean(this.config.parserServiceUrl),
      reachable: false,
    };
    if (this.config.parserServiceUrl && this.config.parserServiceToken) {
      try {
        parserStatus = {
          configured: true,
          reachable: true,
          detail: await checkDoclingHealth({
            url: this.config.parserServiceUrl,
            token: this.config.parserServiceToken,
          }),
        };
      } catch (e) {
        parserStatus = {
          configured: true,
          reachable: false,
          detail: e instanceof Error ? e.message : 'UNREACHABLE',
        };
      }
    }
    let sandboxStatus: { configured: boolean; reachable: boolean } = {
      configured: Boolean(this.config.sandboxServiceUrl),
      reachable: false,
    };
    if (this.config.sandboxServiceUrl) {
      try {
        const r = await fetch(`${this.config.sandboxServiceUrl.replace(/\/$/, '')}/health`, {
          signal: AbortSignal.timeout(3000),
        });
        sandboxStatus = { configured: true, reachable: r.ok };
      } catch {
        sandboxStatus = { configured: true, reachable: false };
      }
    }
    return {
      status: 'ok',
      embedding: {
        ...embedding,
        profile: gw.profile,
        dimensions: gw.embeddingDims,
        provider: gw.embeddingProvider,
        model: gw.embeddingModel,
        configured: true,
        indexStrategy: gw.indexStrategy,
      },
      rerank: { configured: gw.hasRerank, adapterId: gw.rerankAdapterId, adapterVersion: gw.rerankAdapterVersion },
      generation: { configured: gw.hasLlm },
      cookieSecurityMode: this.config.cookieSecurityMode,
      masterKeyConfigured: this.config.masterKeyConfigured,
      dbPool: this.db.poolStats,
      parserService: parserStatus,
      sandboxService: sandboxStatus,
    };
  }

  @Get('system/capabilities')
  getCapabilities() {
    return {
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxChunksPerDocument: 2000,
      maxPdfPages: 100,
      maxDisplayNameChars: MAX_DISPLAY_NAME_CHARS,
      maxDisplayNameBytes: MAX_DISPLAY_NAME_BYTES,
      supportedFormats: [...MULTIMODAL_UPLOAD_FORMATS],
      cookieSecurityMode: this.config.cookieSecurityMode,
      privateHttpAllowlistConfigured: this.config.allowedPrivateModelHosts.length > 0,
      allowedPrivateModelHosts: this.config.allowedPrivateModelHosts,
      allowedServerDirsConfigured: this.config.allowedServerDirs.length > 0,
      parserServiceConfigured: Boolean(this.config.parserServiceUrl),
      sandboxServiceConfigured: Boolean(this.config.sandboxServiceUrl),
      graphEnabled: true,
      rerankAdapters: ['cohere_v1', 'jina_v1', 'tei_v1', 'bge_raw_v1', 'dashscope_v1'],
      workflowBudgets: { maxSteps: 40, maxIterations: 20, maxTimeoutMs: 60_000 },
      indexStrategyNotes:
        'ADR-002: <=2000 dims uses HNSW vector; 2001..4000 uses HNSW halfvec; 4001..4096 uses exact_scan explicitly.',
    };
  }

  // --- Model configs & index rebuilds (F09) ---
  @Get('model-configs')
  async listModelConfigs(@Query('workspaceId') workspaceId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'admin');
    const res = await this.db.pool.query(
      `SELECT mc.id, mc.workspace_id AS "workspaceId", mc.role, mc.name, mc.provider,
              mc.endpoint_url AS "endpointUrl", mc.model_name AS "modelName", mc.dims,
              mc.adapter_id AS "adapterId", mc.params, mc.active, mc.revision,
              mc.last_test_ok AS "lastTestOk", mc.last_test_latency_ms AS "lastTestLatencyMs",
              mc.last_test_error AS "lastTestError", mc.last_tested_at AS "lastTestedAt",
              (sr.id IS NOT NULL AND sr.revoked_at IS NULL) AS "hasSecret",
              sr.mask AS "secretMask"
       FROM model_configs mc
       LEFT JOIN secret_refs sr ON sr.id = mc.secret_ref_id
       WHERE mc.workspace_id = $1 ORDER BY mc.role ASC, mc.created_at DESC`,
      [workspaceId],
    );
    return { items: res.rows };
  }

  @Post('model-configs')
  async createModelConfig(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const schema = z.object({
      workspaceId: z.string().uuid(),
      role: modelRole,
      name: z.string().trim().min(1).max(100),
      provider: z.string().trim().min(1).max(64),
      endpointUrl: z.string().url().optional(),
      modelName: z.string().trim().min(1).max(120),
      dims: z.coerce.number().int().min(1).max(4096).optional(),
      adapterId: rerankAdapterId.optional(),
      apiKey: z.string().max(500).optional(),
      params: z.record(z.string(), z.unknown()).default({}),
      active: z.boolean().default(false),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.auth.requireWorkspaceRole(identity, parsed.data.workspaceId, 'admin');
    if (parsed.data.endpointUrl) {
      try {
        validateOutboundUrl(parsed.data.endpointUrl, {
          allowedPrivateHosts: this.config.allowedPrivateModelHosts,
          allowHttpForAllowlisted: this.config.allowedPrivateModelHosts.length > 0,
          blockCloudMetadata: true,
        });
      } catch (e) {
        throw new AppError(
          'SSRF_BLOCKED',
          `Endpoint URL rejected by security policy: ${e instanceof Error ? e.message : 'INVALID_URL'}`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    let secretRefId: string | null = null;
    if (parsed.data.apiKey) {
      const enc = this.config.vault.encrypt(parsed.data.apiKey);
      const sr = await this.db.pool.query<{ id: string }>(
        `INSERT INTO secret_refs (workspace_id, name, key_version, ciphertext, mask, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [parsed.data.workspaceId, parsed.data.name, enc.keyVersion, enc.ciphertext, enc.mask, identity.userId],
      );
      secretRefId = sr.rows[0].id;
    }

    if (parsed.data.active) {
      await this.db.pool.query(
        'UPDATE model_configs SET active = false WHERE workspace_id = $1 AND role = $2',
        [parsed.data.workspaceId, parsed.data.role],
      );
    }

    const res = await this.db.pool.query(
      `INSERT INTO model_configs (workspace_id, role, name, provider, endpoint_url, model_name, dims, adapter_id, secret_ref_id, params, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
       RETURNING id, role, name, provider, endpoint_url AS "endpointUrl", model_name AS "modelName", dims, adapter_id AS "adapterId", active, revision`,
      [
        parsed.data.workspaceId,
        parsed.data.role,
        parsed.data.name,
        parsed.data.provider,
        parsed.data.endpointUrl ?? null,
        parsed.data.modelName,
        parsed.data.dims ?? null,
        parsed.data.adapterId ?? null,
        secretRefId,
        JSON.stringify(parsed.data.params),
        parsed.data.active,
      ],
    );
    await this.db.pool.query(
      'INSERT INTO model_config_revisions (model_config_id, revision, snapshot, actor_id) VALUES ($1, 1, $2::jsonb, $3)',
      [res.rows[0].id, JSON.stringify({ ...res.rows[0], secretMask: secretRefId ? '****' : null }), identity.userId],
    );
    return {
      ...res.rows[0],
      indexStrategy: parsed.data.dims ? resolveIndexStrategy(parsed.data.dims) : null,
    };
  }

  @Patch('model-configs/:id')
  async updateModelConfig(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const cur = await this.db.pool.query<{ workspace_id: string; role: string; secret_ref_id: string | null }>(
      'SELECT workspace_id, role, secret_ref_id FROM model_configs WHERE id = $1',
      [id],
    );
    if (!cur.rowCount) throw new AppError('NOT_FOUND', 'Model config not found', HttpStatus.NOT_FOUND);
    const row = cur.rows[0];
    await this.auth.requireWorkspaceRole(identity, row.workspace_id, 'admin');
    const schema = z.object({
      name: z.string().trim().min(1).max(100).optional(),
      endpointUrl: z.string().url().optional(),
      modelName: z.string().trim().min(1).max(120).optional(),
      dims: z.coerce.number().int().min(1).max(4096).optional(),
      adapterId: rerankAdapterId.optional(),
      apiKey: z.string().max(500).optional(),
      revokeKey: z.boolean().optional(),
      active: z.boolean().optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    if (parsed.data.endpointUrl) {
      validateOutboundUrl(parsed.data.endpointUrl, {
        allowedPrivateHosts: this.config.allowedPrivateModelHosts,
        allowHttpForAllowlisted: this.config.allowedPrivateModelHosts.length > 0,
        blockCloudMetadata: true,
      });
    }
    let secretRefId = row.secret_ref_id;
    if (parsed.data.revokeKey && secretRefId) {
      await this.db.pool.query('UPDATE secret_refs SET revoked_at = now() WHERE id = $1', [secretRefId]);
      secretRefId = null;
    } else if (parsed.data.apiKey) {
      const enc = this.config.vault.encrypt(parsed.data.apiKey);
      const sr = await this.db.pool.query<{ id: string }>(
        `INSERT INTO secret_refs (workspace_id, name, key_version, ciphertext, mask, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [row.workspace_id, parsed.data.name ?? row.role, enc.keyVersion, enc.ciphertext, enc.mask, identity.userId],
      );
      secretRefId = sr.rows[0].id;
    }
    if (parsed.data.active) {
      await this.db.pool.query(
        'UPDATE model_configs SET active = false WHERE workspace_id = $1 AND role = $2 AND id <> $3',
        [row.workspace_id, row.role, id],
      );
    }
    const upd = await this.db.pool.query(
      `UPDATE model_configs
       SET name = COALESCE($2, name), endpoint_url = COALESCE($3, endpoint_url),
           model_name = COALESCE($4, model_name), dims = COALESCE($5, dims),
           adapter_id = COALESCE($6, adapter_id), secret_ref_id = $7,
           active = COALESCE($8, active), revision = revision + 1, updated_at = now()
       WHERE id = $1
       RETURNING id, role, name, model_name AS "modelName", dims, adapter_id AS "adapterId", active, revision`,
      [
        id,
        parsed.data.name ?? null,
        parsed.data.endpointUrl ?? null,
        parsed.data.modelName ?? null,
        parsed.data.dims ?? null,
        parsed.data.adapterId ?? null,
        secretRefId,
        parsed.data.active ?? null,
      ],
    );
    return upd.rows[0];
  }

  @Delete('model-configs/:id')
  async deleteModelConfig(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const cur = await this.db.pool.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM model_configs WHERE id = $1',
      [id],
    );
    if (!cur.rowCount) throw new AppError('NOT_FOUND', 'Model config not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, cur.rows[0].workspace_id, 'admin');
    await this.db.pool.query('DELETE FROM model_configs WHERE id = $1', [id]);
    return { ok: true };
  }

  @Post('model-configs/:id/test')
  async testModelConfig(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query<{
      workspace_id: string;
      role: string;
      endpoint_url: string | null;
      model_name: string;
      dims: number | null;
      adapter_id: string | null;
      ciphertext: string | null;
      key_version: number | null;
    }>(
      `SELECT mc.workspace_id, mc.role, mc.endpoint_url, mc.model_name, mc.dims, mc.adapter_id,
              sr.ciphertext, sr.key_version
       FROM model_configs mc LEFT JOIN secret_refs sr ON sr.id = mc.secret_ref_id AND sr.revoked_at IS NULL
       WHERE mc.id = $1`,
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Model config not found', HttpStatus.NOT_FOUND);
    const mc = res.rows[0];
    await this.auth.requireWorkspaceRole(identity, mc.workspace_id, 'admin');

    const apiKey =
      mc.ciphertext && mc.key_version ? this.config.vault.decrypt(mc.ciphertext, mc.key_version) : undefined;
    const urlPolicy = {
      allowedPrivateHosts: this.config.allowedPrivateModelHosts,
      allowHttpForAllowlisted: this.config.allowedPrivateModelHosts.length > 0,
      blockCloudMetadata: true,
    };
    const started = Date.now();
    try {
      if (!mc.endpoint_url) {
        return { ok: true, mode: 'local_hash', latencyMs: Date.now() - started };
      }
      const cfg = {
        url: mc.endpoint_url,
        model: mc.model_name,
        apiKey,
        dims: mc.dims ?? 1536,
        adapterId: (mc.adapter_id as 'cohere_v1' | undefined) ?? 'cohere_v1',
        maxRetries: 0,
        timeoutMs: 10_000,
      };
      const gw = createRoleGateway({
        embedding: mc.role === 'embedding' ? cfg : undefined,
        rerank: mc.role === 'rerank' ? cfg : undefined,
        llm: mc.role === 'llm' ? cfg : undefined,
        urlPolicy,
      });
      if (mc.role === 'embedding') await gw.embed(['pinrag health probe']);
      else if (mc.role === 'rerank') await gw.rerank?.('pinrag probe', ['test document']);
      else if (mc.role === 'llm') await gw.generate?.('pinrag probe', 'pinrag probe');
      const latencyMs = Date.now() - started;
      await this.db.pool.query(
        'UPDATE model_configs SET last_test_ok = true, last_test_latency_ms = $2, last_test_error = NULL, last_tested_at = now() WHERE id = $1',
        [id, latencyMs],
      );
      return { ok: true, latencyMs };
    } catch (e) {
      const msg = redactText(e instanceof Error ? e.message : 'CONNECTION_FAILED');
      const latencyMs = Date.now() - started;
      await this.db.pool.query(
        'UPDATE model_configs SET last_test_ok = false, last_test_latency_ms = $2, last_test_error = $3, last_tested_at = now() WHERE id = $1',
        [id, latencyMs, msg],
      );
      return { ok: false, latencyMs, error: msg };
    }
  }

  @Post('index-rebuilds')
  @HttpCode(202)
  async startIndexRebuild(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z.object({ knowledgeBaseId: z.string().uuid() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const { workspaceId } = await this.auth.requireKbAccess(identity, parsed.data.knowledgeBaseId, 'admin');
    const gw = await this.retrieval.resolveWorkspaceGateway(workspaceId);
    const strategy = resolveIndexStrategy(gw.embeddingDims);
    const revRes = await this.db.pool.query<{ id: string }>(
      `INSERT INTO index_revisions (workspace_id, knowledge_base_id, profile, provider, model, dims, index_strategy, no_approx_index_reason, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'building') RETURNING id`,
      [
        workspaceId,
        parsed.data.knowledgeBaseId,
        gw.profile,
        gw.embeddingProvider,
        gw.embeddingModel,
        gw.embeddingDims,
        strategy.strategy,
        strategy.noApproxIndexReason,
      ],
    );
    const jRes = await this.db.pool.query<{ id: string }>(
      `INSERT INTO jobs (workspace_id, knowledge_base_id, type, target_id, status, stage, created_by)
       VALUES ($1, $2, 'index_rebuild', $3, 'queued', 'queued', $4) RETURNING id`,
      [workspaceId, parsed.data.knowledgeBaseId, revRes.rows[0].id, identity.userId],
    );
    await this.db.boss.send(QUEUE_INDEX_REBUILD, {
      indexRevisionId: revRes.rows[0].id,
      jobId: jRes.rows[0].id,
    });
    return { indexRevisionId: revRes.rows[0].id, jobId: jRes.rows[0].id, indexStrategy: strategy };
  }

  // --- Evaluations (F08) ---
  @Get('evaluation-sets')
  async listEvalSets(@Query('workspaceId') workspaceId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'viewer');
    const res = await this.db.pool.query(
      `SELECT es.id, es.name, es.description, es.is_demo_set AS "isDemoSet",
              es.current_revision AS "currentRevision",
              (SELECT count(*)::int FROM evaluation_cases ec WHERE ec.set_id = es.id) AS "caseCount",
              es.updated_at AS "updatedAt"
       FROM evaluation_sets es WHERE es.workspace_id = $1 ORDER BY es.updated_at DESC`,
      [workspaceId],
    );
    return { items: res.rows };
  }

  @Post('evaluation-sets')
  async createEvalSet(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        workspaceId: z.string().uuid(),
        name: z.string().trim().min(1).max(120),
        description: z.string().max(500).default(''),
        isDemoSet: z.boolean().default(false),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.auth.requireWorkspaceRole(identity, parsed.data.workspaceId, 'editor');
    const res = await this.db.pool.query(
      `INSERT INTO evaluation_sets (workspace_id, name, description, is_demo_set, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, description, is_demo_set AS "isDemoSet", current_revision AS "currentRevision"`,
      [parsed.data.workspaceId, parsed.data.name, parsed.data.description, parsed.data.isDemoSet, identity.userId],
    );
    return res.rows[0];
  }

  @Get('evaluation-sets/:id')
  async getEvalSet(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT id, workspace_id AS "workspaceId", name, description, is_demo_set AS "isDemoSet", current_revision AS "currentRevision"
       FROM evaluation_sets WHERE id = $1`,
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Evaluation set not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, res.rows[0].workspaceId, 'viewer');
    const runs = await this.db.pool.query(
      `SELECT id, set_revision AS "setRevision", status, invalidation_reasons AS "invalidationReasons",
              metrics, created_at AS "createdAt", finished_at AS "finishedAt"
       FROM evaluation_runs WHERE set_id = $1 ORDER BY created_at DESC LIMIT 30`,
      [id],
    );
    return { ...res.rows[0], runs: runs.rows };
  }

  @Patch('evaluation-sets/:id')
  async updateEvalSet(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const set = await this.getEvalSet(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, set.workspaceId, 'editor');
    const parsed = z.object({ name: z.string().min(1).max(120).optional(), description: z.string().max(500).optional() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const upd = await this.db.pool.query(
      'UPDATE evaluation_sets SET name = COALESCE($2, name), description = COALESCE($3, description), updated_at = now() WHERE id = $1 RETURNING id, name, description',
      [id, parsed.data.name ?? null, parsed.data.description ?? null],
    );
    return upd.rows[0];
  }

  @Get('evaluation-sets/:id/cases')
  async listEvalCases(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('format') format?: string,
    @Req() req?: Request,
  ) {
    await this.getEvalSet(id, req!);
    const res = await this.db.pool.query(
      `SELECT id, question, expected_status AS "expectedStatus", expected_reason AS "expectedReason",
              target_document_id AS "targetDocumentId", target_key AS "targetKey",
              expected_location AS "expectedLocation", expected_fragment AS "expectedFragment",
              tags, source_request_id AS "sourceRequestId"
       FROM evaluation_cases WHERE set_id = $1 ORDER BY created_at ASC`,
      [id],
    );
    if (format === 'csv') {
      return { format: 'csv', content: exportCasesToCsv(res.rows) };
    }
    return { items: res.rows, total: res.rowCount ?? 0 };
  }

  @Post('evaluation-sets/:id/cases')
  async addEvalCases(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const set = await this.getEvalSet(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, set.workspaceId, 'editor');
    let casesToAdd = [];
    if (typeof (body as { csv?: unknown })?.csv === 'string') {
      casesToAdd = parseCasesFromCsv((body as { csv: string }).csv);
    } else if (Array.isArray((body as { cases?: unknown })?.cases)) {
      casesToAdd = z.array(evalCaseV2Schema).parse((body as { cases: unknown }).cases);
    } else {
      casesToAdd = [evalCaseV2Schema.parse(body)];
    }
    const inserted = [];
    for (const c of casesToAdd) {
      const r = await this.db.pool.query(
        `INSERT INTO evaluation_cases (set_id, question, expected_status, expected_reason, target_document_id, target_key, expected_location, expected_fragment, tags, source_request_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::text[], $10)
         RETURNING id, question, expected_status AS "expectedStatus"`,
        [
          id,
          c.question,
          c.expectedStatus,
          c.expectedReason ?? null,
          c.targetDocumentId ?? null,
          c.targetKey ?? null,
          c.expectedLocation ? JSON.stringify(c.expectedLocation) : null,
          c.expectedFragment ?? null,
          c.tags,
          c.sourceRequestId ?? null,
        ],
      );
      inserted.push(r.rows[0]);
    }
    await this.db.pool.query(
      'UPDATE evaluation_sets SET current_revision = current_revision + 1, updated_at = now() WHERE id = $1',
      [id],
    );
    return { inserted };
  }

  @Patch('evaluation-cases/:id')
  async updateEvalCase(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const cRes = await this.db.pool.query<{ workspace_id: string; set_id: string }>(
      'SELECT es.workspace_id, ec.set_id FROM evaluation_cases ec JOIN evaluation_sets es ON es.id = ec.set_id WHERE ec.id = $1',
      [id],
    );
    if (!cRes.rowCount) throw new AppError('NOT_FOUND', 'Case not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, cRes.rows[0].workspace_id, 'editor');
    const parsed = evalCaseV2Schema.partial().parse(body);
    await this.db.pool.query(
      `UPDATE evaluation_cases
       SET question = COALESCE($2, question), expected_status = COALESCE($3, expected_status),
           expected_fragment = COALESCE($4, expected_fragment), updated_at = now()
       WHERE id = $1`,
      [id, parsed.question ?? null, parsed.expectedStatus ?? null, parsed.expectedFragment ?? null],
    );
    return { ok: true };
  }

  @Delete('evaluation-cases/:id')
  async deleteEvalCase(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const cRes = await this.db.pool.query<{ workspace_id: string }>(
      'SELECT es.workspace_id FROM evaluation_cases ec JOIN evaluation_sets es ON es.id = ec.set_id WHERE ec.id = $1',
      [id],
    );
    if (!cRes.rowCount) throw new AppError('NOT_FOUND', 'Case not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, cRes.rows[0].workspace_id, 'editor');
    await this.db.pool.query('DELETE FROM evaluation_cases WHERE id = $1', [id]);
    return { ok: true };
  }

  private async captureSnapshot(workspaceId: string, kbIds: string[], actorUserId: string | null): Promise<EvalSnapshotV2> {
    const [wsRes, kbRes, verRes] = await Promise.all([
      this.db.pool.query<{ acl_revision: string }>('SELECT acl_revision::text FROM workspaces WHERE id = $1', [workspaceId]),
      this.db.pool.query<{
        annotation_revision: string;
        metadata_revision: string;
        graph_revision: string;
        active_index_revision_id: string | null;
        active_policy_revision_id: string | null;
      }>(
        `SELECT COALESCE(max(annotation_revision), 0)::text AS annotation_revision,
                COALESCE(max(metadata_revision), 0)::text AS metadata_revision,
                COALESCE(max(graph_revision), 0)::text AS graph_revision,
                (array_agg(active_index_revision_id) FILTER (WHERE active_index_revision_id IS NOT NULL))[1] AS active_index_revision_id,
                (array_agg(active_policy_revision_id) FILTER (WHERE active_policy_revision_id IS NOT NULL))[1] AS active_policy_revision_id
         FROM knowledge_bases WHERE id = ANY($1::uuid[])`,
        [kbIds],
      ),
      this.db.pool.query<{ document_id: string; id: string }>(
        "SELECT document_id, id FROM versions WHERE knowledge_base_id = ANY($1::uuid[]) AND status = 'active' ORDER BY document_id ASC",
        [kbIds],
      ),
    ]);
    const gw = await this.retrieval.resolveWorkspaceGateway(workspaceId);
    const corpusVersions: Record<string, string> = {};
    for (const v of verRes.rows) corpusVersions[v.document_id] = v.id;
    return {
      corpusVersions,
      indexRevisionId: kbRes.rows[0]?.active_index_revision_id ?? null,
      modelProfile: gw.profile,
      policyRevisionId: kbRes.rows[0]?.active_policy_revision_id ?? null,
      workflowRevisionId: null,
      annotationRevision: Number(kbRes.rows[0]?.annotation_revision ?? 0),
      metadataRevision: Number(kbRes.rows[0]?.metadata_revision ?? 0),
      graphRevision: Number(kbRes.rows[0]?.graph_revision ?? 0),
      actorUserId,
      workspaceId,
      knowledgeBaseIds: [...kbIds].sort(),
      aclRevision: Number(wsRes.rows[0]?.acl_revision ?? 0),
    };
  }

  @Post('evaluation-runs')
  @HttpCode(202)
  async startEvalRun(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        setId: z.string().uuid(),
        knowledgeBaseIds: z.array(z.string().uuid()).min(1).optional(),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const set = await this.getEvalSet(parsed.data.setId, req);
    const allowedKbs = await this.auth.getAuthorizedKbIds(identity, set.workspaceId);
    const targetKbs = parsed.data.knowledgeBaseIds
      ? parsed.data.knowledgeBaseIds.filter((id) => allowedKbs.includes(id))
      : allowedKbs;
    const initialSnap = await this.captureSnapshot(set.workspaceId, targetKbs, identity.userId);
    const runId = randomUUID();
    await this.db.pool.query(
      `INSERT INTO evaluation_runs (id, workspace_id, set_id, set_revision, status, created_by)
       VALUES ($1, $2, $3, $4, 'running', $5)`,
      [runId, set.workspaceId, set.id, set.currentRevision, identity.userId],
    );
    await this.db.pool.query(
      `INSERT INTO evaluation_run_snapshots (
         run_id, corpus_versions, index_revision_id, model_profile, policy_revision_id,
         workflow_revision_id, annotation_revision, metadata_revision, graph_revision,
         actor_user_id, workspace_id, knowledge_base_ids, acl_revision
       ) VALUES ($1, $2::jsonb, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::uuid[], $13)`,
      [
        runId,
        JSON.stringify(initialSnap.corpusVersions),
        initialSnap.indexRevisionId,
        initialSnap.modelProfile,
        initialSnap.policyRevisionId,
        initialSnap.workflowRevisionId,
        initialSnap.annotationRevision,
        initialSnap.metadataRevision,
        initialSnap.graphRevision,
        initialSnap.actorUserId,
        initialSnap.workspaceId,
        initialSnap.knowledgeBaseIds,
        initialSnap.aclRevision,
      ],
    );

    const casesRes = await this.db.pool.query(
      `SELECT id, question, expected_status AS "expectedStatus", expected_reason AS "expectedReason",
              target_document_id AS "targetDocumentId", target_key AS "targetKey",
              expected_location AS "expectedLocation", expected_fragment AS "expectedFragment", tags
       FROM evaluation_cases WHERE set_id = $1 ORDER BY created_at ASC`,
      [set.id],
    );

    // Execute async evaluation and detect mid-run snapshot invalidation (F08!)
    void (async () => {
      try {
        const { results, metrics } = await evaluateV2(
          casesRes.rows,
          async (q) =>
            (
              await this.retrieval.retrieveAndDecide({
                workspaceId: set.workspaceId,
                knowledgeBaseIds: targetKbs,
                question: q,
                aclRevision: initialSnap.aclRevision,
              })
            ).answer,
          { isDemoSet: Boolean(set.isDemoSet) },
        );
        for (const r of results) {
          await this.db.pool.query(
            `INSERT INTO evaluation_results (run_id, case_id, question, expected_status, actual_status, actual_reason, located, version_error, missed_citation, pass, request_id, citation_ids, duration_ms, input_tokens, output_tokens)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::uuid[], $13, $14, $15)`,
            [
              runId,
              /^[0-9a-f-]{36}$/i.test(r.caseId) ? r.caseId : null,
              r.question,
              r.expectedStatus,
              r.actualStatus,
              r.actualReason,
              r.located,
              r.versionError,
              r.missedCitation,
              r.pass,
              r.requestId,
              r.citationIds,
              r.durationMs,
              r.inputTokens,
              r.outputTokens,
            ],
          );
        }
        const finalSnap = await this.captureSnapshot(set.workspaceId, targetKbs, identity.userId);
        const inv = detectSnapshotInvalidation(initialSnap, finalSnap);
        await this.db.pool.query(
          `UPDATE evaluation_runs
           SET status = $2, invalidation_reasons = $3::text[], metrics = $4::jsonb, finished_at = now()
           WHERE id = $1`,
          [runId, inv.invalidated ? 'invalidated' : 'completed', inv.reasons, JSON.stringify(metrics)],
        );
      } catch (e) {
        await this.db.pool.query(
          "UPDATE evaluation_runs SET status = 'failed', invalidation_reasons = $2::text[], finished_at = now() WHERE id = $1",
          [runId, [e instanceof Error ? e.message : 'EVAL_FAILED']],
        );
      }
    })();

    return { id: runId, status: 'running', snapshot: initialSnap };
  }

  @Get('evaluation-runs/:id')
  async getEvalRun(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT er.id, er.workspace_id AS "workspaceId", er.set_id AS "setId",
              er.set_revision AS "setRevision", er.status, er.invalidation_reasons AS "invalidationReasons",
              er.metrics, er.created_at AS "createdAt", er.finished_at AS "finishedAt",
              row_to_json(s) AS snapshot
       FROM evaluation_runs er
       LEFT JOIN evaluation_run_snapshots s ON s.run_id = er.id
       WHERE er.id = $1`,
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Evaluation run not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, res.rows[0].workspaceId, 'viewer');
    return res.rows[0];
  }

  @Get('evaluation-runs/:id/results')
  async getEvalResults(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    await this.getEvalRun(id, req);
    const res = await this.db.pool.query(
      `SELECT id, case_id AS "caseId", question, expected_status AS "expectedStatus",
              actual_status AS "actualStatus", actual_reason AS "actualReason",
              located, version_error AS "versionError", missed_citation AS "missedCitation",
              pass, request_id AS "requestId", citation_ids AS "citationIds", duration_ms AS "durationMs"
       FROM evaluation_results WHERE run_id = $1 ORDER BY created_at ASC`,
      [id],
    );
    return { items: res.rows };
  }

  @Post('evaluation-runs/compare')
  async compareRuns(@Body() body: unknown, @Req() req: Request) {
    const parsed = z.object({ baselineId: z.string().uuid(), candidateId: z.string().uuid() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const [bRun, cRun, bRes, cRes] = await Promise.all([
      this.getEvalRun(parsed.data.baselineId, req),
      this.getEvalRun(parsed.data.candidateId, req),
      this.db.pool.query(
        'SELECT COALESCE(case_id::text, question) AS "caseId", question, expected_status AS "expectedStatus", actual_status AS "actualStatus", actual_reason AS "actualReason", located, version_error AS "versionError", missed_citation AS "missedCitation", pass, duration_ms AS "durationMs", input_tokens AS "inputTokens", output_tokens AS "outputTokens", request_id AS "requestId", citation_ids AS "citationIds" FROM evaluation_results WHERE run_id = $1',
        [parsed.data.baselineId],
      ),
      this.db.pool.query(
        'SELECT COALESCE(case_id::text, question) AS "caseId", question, expected_status AS "expectedStatus", actual_status AS "actualStatus", actual_reason AS "actualReason", located, version_error AS "versionError", missed_citation AS "missedCitation", pass, duration_ms AS "durationMs", input_tokens AS "inputTokens", output_tokens AS "outputTokens", request_id AS "requestId", citation_ids AS "citationIds" FROM evaluation_results WHERE run_id = $1',
        [parsed.data.candidateId],
      ),
    ]);
    const mapSnap = (s: Record<string, unknown>): EvalSnapshotV2 => ({
      corpusVersions: (s.corpus_versions as Record<string, string>) ?? {},
      indexRevisionId: (s.index_revision_id as string | null) ?? null,
      modelProfile: String(s.model_profile ?? ''),
      policyRevisionId: (s.policy_revision_id as string | null) ?? null,
      workflowRevisionId: (s.workflow_revision_id as string | null) ?? null,
      annotationRevision: Number(s.annotation_revision ?? 0),
      metadataRevision: Number(s.metadata_revision ?? 0),
      graphRevision: Number(s.graph_revision ?? 0),
      actorUserId: (s.actor_user_id as string | null) ?? null,
      workspaceId: String(s.workspace_id ?? ''),
      knowledgeBaseIds: (s.knowledge_base_ids as string[]) ?? [],
      aclRevision: Number(s.acl_revision ?? 0),
    });
    return compareEvaluationRuns(
      {
        id: bRun.id,
        snapshot: mapSnap(bRun.snapshot ?? {}),
        results: bRes.rows as EvalCaseResultV2[],
        metrics: bRun.metrics as EvalMetricsV2,
      },
      {
        id: cRun.id,
        snapshot: mapSnap(cRun.snapshot ?? {}),
        results: cRes.rows as EvalCaseResultV2[],
        metrics: cRun.metrics as EvalMetricsV2,
      },
    );
  }

  // --- Logs, Metrics, Feedback & Exports (F11) ---
  @Get('logs')
  async listLogs(
    @Query('workspaceId') workspaceId: string,
    @Query('status') status?: string,
    @Query('requestId') requestId?: string,
    @Req() req?: Request,
  ) {
    const identity = await this.auth.requireIdentity(req!);
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'viewer');
    const params: unknown[] = [workspaceId];
    let where = 'workspace_id = $1';
    if (status) {
      params.push(status);
      where += ` AND (gate_status = $${params.length} OR status = $${params.length})`;
    }
    if (requestId) {
      params.push(requestId);
      where += ` AND request_id::text = $${params.length}`;
    }
    const res = await this.db.pool.query(
      `SELECT request_id AS "requestId", knowledge_base_ids AS "knowledgeBaseIds",
              question_redacted AS "questionRedacted", status, gate_status AS "gateStatus",
              gate_reason AS "gateReason", error_code AS "errorCode",
              query_rewrite_called AS "queryRewriteCalled", embedding_called AS "embeddingCalled",
              rerank_called AS "rerankCalled", generation_called AS "generationCalled",
              input_tokens AS "inputTokens", output_tokens AS "outputTokens",
              estimated_cost_usd AS "estimatedCostUsd", cost_is_estimate AS "costIsEstimate",
              duration_ms AS "durationMs", evidence_origins AS "evidenceOrigins",
              created_at AS "createdAt"
       FROM question_runs WHERE ${where} ORDER BY created_at DESC LIMIT 200`,
      params,
    );
    return { items: res.rows, total: res.rowCount ?? 0 };
  }

  @Get('logs/:requestId')
  async getLogDetail(@Param('requestId', ParseUUIDPipe) requestId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT request_id AS "requestId", workspace_id AS "workspaceId", knowledge_base_ids AS "knowledgeBaseIds",
              question_redacted AS "questionRedacted", resolved_query AS "resolvedQuery",
              status, gate_status AS "gateStatus", gate_reason AS "gateReason",
              error_code AS "errorCode", duration_ms AS "durationMs", snapshot,
              evidence_origins AS "evidenceOrigins", created_at AS "createdAt"
       FROM question_runs WHERE request_id = $1`,
      [requestId],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Log not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, res.rows[0].workspaceId, 'viewer');
    return res.rows[0];
  }

  @Get('metrics')
  async getMetrics(@Query('workspaceId') workspaceId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'viewer');
    const [docs, jobs, qruns, fb] = await Promise.all([
      this.db.pool.query(
        `SELECT (SELECT count(*)::int FROM documents WHERE workspace_id = $1 AND NOT archived) AS "documentCount",
                (SELECT count(*)::int FROM versions WHERE workspace_id = $1) AS "versionCount",
                (SELECT count(*)::int FROM versions WHERE workspace_id = $1 AND status = 'active') AS "activeVersionCount",
                (SELECT count(*)::int FROM chunks c JOIN versions v ON v.id = c.version_id WHERE v.workspace_id = $1 AND v.status = 'active') AS "activeChunkCount"`,
        [workspaceId],
      ),
      this.db.pool.query(
        `SELECT count(*) FILTER (WHERE status IN ('queued', 'running'))::int AS "pendingJobs",
                count(*) FILTER (WHERE status = 'succeeded')::int AS "succeededJobs",
                count(*) FILTER (WHERE status = 'failed')::int AS "failedJobs"
         FROM jobs WHERE workspace_id = $1`,
        [workspaceId],
      ),
      this.db.pool.query(
        `SELECT count(*)::int AS "totalRequests",
                count(*) FILTER (WHERE gate_status = 'green')::int AS "greenCount",
                count(*) FILTER (WHERE gate_status = 'yellow')::int AS "yellowCount",
                count(*) FILTER (WHERE gate_status = 'red')::int AS "redCount",
                count(*) FILTER (WHERE status = 'failed')::int AS "errorCount",
                percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) AS "p50LatencyMs",
                percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS "p95LatencyMs"
         FROM question_runs WHERE workspace_id = $1`,
        [workspaceId],
      ),
      this.db.pool.query(
        `SELECT count(*) FILTER (WHERE status = 'open')::int AS "openFeedback",
                count(*) FILTER (WHERE rating = 'up')::int AS "upVotes",
                count(*) FILTER (WHERE rating = 'down')::int AS "downVotes"
         FROM feedback WHERE workspace_id = $1`,
        [workspaceId],
      ),
    ]);
    return {
      documents: docs.rows[0],
      jobs: jobs.rows[0],
      questions: qruns.rows[0],
      feedback: fb.rows[0],
    };
  }

  @Get('feedback')
  async listFeedback(@Query('workspaceId') workspaceId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'viewer');
    const res = await this.db.pool.query(
      `SELECT id, request_id AS "requestId", message_id AS "messageId", rating, category, comment,
              status, assignee_id AS "assigneeId", resolution_note AS "resolutionNote",
              followup_result AS "followupResult", converted_case_id AS "convertedCaseId",
              created_at AS "createdAt"
       FROM feedback WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 200`,
      [workspaceId],
    );
    return { items: res.rows };
  }

  @Post('feedback')
  async createFeedback(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        workspaceId: z.string().uuid(),
        requestId: z.string().uuid().optional(),
        messageId: z.string().uuid().optional(),
        rating: z.enum(['up', 'down']).optional(),
        category: z.string().max(64).optional(),
        comment: z.string().max(1000).optional(),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.auth.requireWorkspaceRole(identity, parsed.data.workspaceId, 'viewer');
    const res = await this.db.pool.query(
      `INSERT INTO feedback (workspace_id, request_id, message_id, rating, category, comment, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, status, created_at AS "createdAt"`,
      [
        parsed.data.workspaceId,
        parsed.data.requestId ?? null,
        parsed.data.messageId ?? null,
        parsed.data.rating ?? null,
        parsed.data.category ?? null,
        parsed.data.comment ? redactText(parsed.data.comment) : null,
        identity.userId,
      ],
    );
    return res.rows[0];
  }

  @Patch('feedback/:id')
  async updateFeedback(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const fRes = await this.db.pool.query<{ workspace_id: string; request_id: string | null }>(
      'SELECT workspace_id, request_id FROM feedback WHERE id = $1',
      [id],
    );
    if (!fRes.rowCount) throw new AppError('NOT_FOUND', 'Feedback not found', HttpStatus.NOT_FOUND);
    const fb = fRes.rows[0];
    await this.auth.requireWorkspaceRole(identity, fb.workspace_id, 'editor');
    const parsed = z
      .object({
        status: z.enum(['open', 'in_progress', 'resolved', 'dismissed']).optional(),
        assigneeId: z.string().uuid().nullable().optional(),
        resolutionNote: z.string().max(1000).optional(),
        followupResult: z.string().max(500).optional(),
        convertToEvalSetId: z.string().uuid().optional(),
        expectedStatus: z.enum(['green', 'yellow', 'red']).optional(),
        question: z.string().max(500).optional(),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);

    let convertedCaseId: string | null = null;
    if (parsed.data.convertToEvalSetId && parsed.data.question) {
      const cRes = await this.db.pool.query<{ id: string }>(
        `INSERT INTO evaluation_cases (set_id, question, expected_status, source_request_id, tags)
         VALUES ($1, $2, $3, $4, ARRAY['from-feedback']) RETURNING id`,
        [
          parsed.data.convertToEvalSetId,
          parsed.data.question,
          parsed.data.expectedStatus ?? 'yellow',
          fb.request_id,
        ],
      );
      convertedCaseId = cRes.rows[0].id;
    }

    const res = await this.db.pool.query(
      `UPDATE feedback
       SET status = COALESCE($2, status), assignee_id = COALESCE($3, assignee_id),
           resolution_note = COALESCE($4, resolution_note), followup_result = COALESCE($5, followup_result),
           converted_case_id = COALESCE($6, converted_case_id), updated_at = now()
       WHERE id = $1
       RETURNING id, status, converted_case_id AS "convertedCaseId"`,
      [
        id,
        parsed.data.status ?? null,
        parsed.data.assigneeId ?? null,
        parsed.data.resolutionNote ?? null,
        parsed.data.followupResult ?? null,
        convertedCaseId,
      ],
    );
    return res.rows[0];
  }

  @Post('exports')
  async createExport(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        workspaceId: z.string().uuid(),
        kind: z.enum(['logs', 'feedback', 'audit']).default('logs'),
        format: z.enum(['json', 'csv']).default('json'),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.auth.requireWorkspaceRole(identity, parsed.data.workspaceId, 'admin');
    const expiresAt = new Date(Date.now() + 24 * 3600 * 1000);
    const res = await this.db.pool.query(
      `INSERT INTO export_jobs (workspace_id, kind, format, status, created_by, expires_at)
       VALUES ($1, $2, $3, 'ready', $4, $5)
       RETURNING id, kind, format, status, expires_at AS "expiresAt"`,
      [parsed.data.workspaceId, parsed.data.kind, parsed.data.format, identity.userId, expiresAt],
    );
    return res.rows[0];
  }

  @Get('exports/:id')
  async getExport(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query<{ workspace_id: string; kind: string; format: string; status: string }>(
      'SELECT workspace_id, kind, format, status FROM export_jobs WHERE id = $1 AND expires_at > now()',
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Export not found or expired', HttpStatus.NOT_FOUND);
    const ej = res.rows[0];
    await this.auth.requireWorkspaceRole(identity, ej.workspace_id, 'admin');
    const rows =
      ej.kind === 'logs'
        ? (await this.db.pool.query('SELECT request_id, question_redacted, status, gate_status, gate_reason, error_code, duration_ms, created_at FROM question_runs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1000', [ej.workspace_id])).rows
        : ej.kind === 'feedback'
          ? (await this.db.pool.query('SELECT id, request_id, rating, category, comment, status, created_at FROM feedback WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1000', [ej.workspace_id])).rows
          : (await this.db.pool.query('SELECT id, action, resource_type, resource_id, details, created_at FROM audit_events WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1000', [ej.workspace_id])).rows;
    if (ej.format === 'csv') {
      const headers = rows[0] ? Object.keys(rows[0]) : [];
      const csv = [
        headers.join(','),
        ...rows.map((r) => headers.map((h) => `"${redactText(String((r as Record<string, unknown>)[h] ?? '')).replace(/"/g, '""')}"`).join(',')),
      ].join('\n');
      return { id, format: 'csv', content: csv };
    }
    return { id, format: 'json', items: rows };
  }
}
