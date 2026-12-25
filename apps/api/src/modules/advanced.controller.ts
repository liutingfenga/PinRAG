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
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  BUILTIN_WORKFLOW_TEMPLATES,
  executeWorkflow,
  validateWorkflowGraph,
  workflowGraphSchema,
} from '@pinrag/workflow-engine';
import { buildBuiltInCatalog, runPluginContractTests } from '@pinrag/plugin-sdk';
import { AuthService } from '../common/auth-context.js';
import type { AppConfig } from '../common/config.js';
import { hmacSha256Hex, randomToken, safeEqual, sha256Hex } from '../common/crypto.js';
import { DbService } from '../common/db.js';
import { AppError } from '../common/errors.js';
import { streamSseChannel } from '../common/sse.js';
import { QUEUE_GRAPH_BUILD } from './ingest-worker.service.js';
import { RetrievalEngineService } from './retrieval-engine.service.js';

@Controller('v2')
export class GraphWorkflowPluginController {
  constructor(
    private readonly config: AppConfig,
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly retrieval: RetrievalEngineService,
  ) {}

  // --- Knowledge Graph (F14) ---
  @Get('knowledge-bases/:id/graph')
  async queryGraph(
    @Param('id', ParseUUIDPipe) kbId: string,
    @Query('search') search?: string,
    @Query('entityType') entityType?: string,
    @Query('limit') limitRaw?: string,
    @Req() req?: Request,
  ) {
    const identity = await this.auth.requireIdentity(req!);
    await this.auth.requireKbAccess(identity, kbId, 'viewer');
    const limit = Math.min(Math.max(Number(limitRaw ?? 100), 1), 300);
    const params: unknown[] = [kbId];
    let where = 'e.knowledge_base_id = $1 AND e.merged_into_id IS NULL';
    if (search?.trim()) {
      params.push(`%${search.trim()}%`);
      where += ` AND (e.name ILIKE $${params.length} OR e.description ILIKE $${params.length})`;
    }
    if (entityType?.trim()) {
      params.push(entityType.trim());
      where += ` AND e.entity_type = $${params.length}`;
    }
    params.push(limit);
    const nodesRes = await this.db.pool.query(
      `SELECT e.id, e.name, e.entity_type AS "entityType", e.description,
              (SELECT array_agg(ea.alias) FROM entity_aliases ea WHERE ea.entity_id = e.id) AS aliases,
              (SELECT count(*)::int FROM graph_supports gs JOIN versions v ON v.id = gs.version_id WHERE gs.entity_id = e.id AND v.status = 'active') AS "activeSupportCount"
       FROM entities e WHERE ${where} ORDER BY e.updated_at DESC LIMIT $${params.length}`,
      params,
    );
    const nodeIds = nodesRes.rows.map((r) => r.id);
    const edgesRes = nodeIds.length
      ? await this.db.pool.query(
          `SELECT r.id, r.source_entity_id AS "sourceId", r.target_entity_id AS "targetId",
                  r.relation_type AS "relationType", r.description, r.review_status AS "reviewStatus",
                  (SELECT count(*)::int FROM graph_supports gs JOIN versions v ON v.id = gs.version_id WHERE gs.relation_id = r.id AND v.status = 'active') AS "activeSupportCount"
           FROM relations r
           WHERE r.knowledge_base_id = $1
             AND r.source_entity_id = ANY($2::uuid[])
             AND r.target_entity_id = ANY($2::uuid[])`,
          [kbId, nodeIds],
        )
      : { rows: [] };
    const meta = await this.db.pool.query(
      `SELECT kb.graph_revision::text AS "graphRevision",
              (SELECT status FROM graph_builds WHERE knowledge_base_id = $1 ORDER BY created_at DESC LIMIT 1) AS "buildStatus"
       FROM knowledge_bases kb WHERE kb.id = $1`,
      [kbId],
    );
    return {
      graphRevision: Number(meta.rows[0]?.graphRevision ?? 0),
      buildStatus: meta.rows[0]?.buildStatus ?? 'not_enabled',
      nodes: nodesRes.rows,
      edges: edgesRes.rows,
    };
  }

  @Post('knowledge-bases/:id/graph/rebuild')
  @HttpCode(202)
  async rebuildGraph(@Param('id', ParseUUIDPipe) kbId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const { workspaceId } = await this.auth.requireKbAccess(identity, kbId, 'editor');
    const versions = await this.db.pool.query<{ id: string }>(
      "SELECT id FROM versions WHERE knowledge_base_id = $1 AND status = 'active'",
      [kbId],
    );
    const jobs = [];
    for (const v of versions.rows) {
      const j = await this.db.pool.query<{ id: string }>(
        `INSERT INTO jobs (workspace_id, knowledge_base_id, type, target_id, status, stage, created_by)
         VALUES ($1, $2, 'graph_build', $3, 'queued', 'queued', $4) RETURNING id`,
        [workspaceId, kbId, v.id, identity.userId],
      );
      await this.db.boss.send(QUEUE_GRAPH_BUILD, { knowledgeBaseId: kbId, versionId: v.id, jobId: j.rows[0].id });
      jobs.push({ jobId: j.rows[0].id, versionId: v.id });
    }
    return { queued: jobs.length, jobs };
  }

  @Get('entities/:id')
  async getEntity(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const eRes = await this.db.pool.query(
      'SELECT id, knowledge_base_id AS "knowledgeBaseId", name, entity_type AS "entityType", description FROM entities WHERE id = $1',
      [id],
    );
    if (!eRes.rowCount) throw new AppError('NOT_FOUND', 'Entity not found', HttpStatus.NOT_FOUND);
    await this.auth.requireKbAccess(identity, eRes.rows[0].knowledgeBaseId, 'viewer');
    const supports = await this.db.pool.query(
      `SELECT gs.id, gs.version_id AS "versionId", gs.chunk_id AS "chunkId",
              gs.evidence_snippet AS "evidenceSnippet", gs.verified_verbatim AS "verifiedVerbatim",
              gs.review_status AS "reviewStatus", v.status AS "versionStatus", v.document_id AS "documentId"
       FROM graph_supports gs JOIN versions v ON v.id = gs.version_id
       WHERE gs.entity_id = $1 AND v.status = 'active'`,
      [id],
    );
    return { ...eRes.rows[0], supports: supports.rows };
  }

  @Patch('entities/:id')
  async updateEntity(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const ent = await this.getEntity(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireKbAccess(identity, ent.knowledgeBaseId, 'editor');
    const parsed = z.object({ name: z.string().optional(), description: z.string().optional(), aliases: z.array(z.string()).optional() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.db.pool.query(
      'UPDATE entities SET name = COALESCE($2, name), description = COALESCE($3, description), updated_at = now() WHERE id = $1',
      [id, parsed.data.name ?? null, parsed.data.description ?? null],
    );
    if (parsed.data.aliases) {
      await this.db.pool.query('DELETE FROM entity_aliases WHERE entity_id = $1', [id]);
      for (const alias of parsed.data.aliases) {
        await this.db.pool.query('INSERT INTO entity_aliases (entity_id, alias) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, alias]);
      }
    }
    await this.db.pool.query('UPDATE knowledge_bases SET graph_revision = graph_revision + 1 WHERE id = $1', [ent.knowledgeBaseId]);
    return { ok: true };
  }

  @Get('relations/:id')
  async getRelation(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const rRes = await this.db.pool.query(
      `SELECT id, knowledge_base_id AS "knowledgeBaseId", source_entity_id AS "sourceId",
              target_entity_id AS "targetId", relation_type AS "relationType", description,
              review_status AS "reviewStatus"
       FROM relations WHERE id = $1`,
      [id],
    );
    if (!rRes.rowCount) throw new AppError('NOT_FOUND', 'Relation not found', HttpStatus.NOT_FOUND);
    await this.auth.requireKbAccess(identity, rRes.rows[0].knowledgeBaseId, 'viewer');
    return rRes.rows[0];
  }

  @Patch('relations/:id')
  async updateRelation(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const rel = await this.getRelation(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireKbAccess(identity, rel.knowledgeBaseId, 'editor');
    const parsed = z.object({ reviewStatus: z.enum(['unreviewed', 'approved', 'rejected']).optional(), description: z.string().optional() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.db.pool.query(
      'UPDATE relations SET review_status = COALESCE($2, review_status), description = COALESCE($3, description) WHERE id = $1',
      [id, parsed.data.reviewStatus ?? null, parsed.data.description ?? null],
    );
    await this.db.pool.query('UPDATE graph_supports SET review_status = COALESCE($2, review_status) WHERE relation_id = $1', [id, parsed.data.reviewStatus ?? null]);
    await this.db.pool.query('UPDATE knowledge_bases SET graph_revision = graph_revision + 1 WHERE id = $1', [rel.knowledgeBaseId]);
    return { ok: true };
  }

  @Post('entities/merge')
  async mergeEntities(@Body() body: unknown, @Req() req: Request) {
    const parsed = z.object({ targetId: z.string().uuid(), sourceIds: z.array(z.string().uuid()).min(1) }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const target = await this.getEntity(parsed.data.targetId, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireKbAccess(identity, target.knowledgeBaseId, 'editor');
    for (const sid of parsed.data.sourceIds) {
      if (sid === parsed.data.targetId) continue;
      await this.db.pool.query('UPDATE entities SET merged_into_id = $2 WHERE id = $1 AND knowledge_base_id = $3', [sid, parsed.data.targetId, target.knowledgeBaseId]);
      await this.db.pool.query('UPDATE graph_supports SET entity_id = $2 WHERE entity_id = $1', [sid, parsed.data.targetId]);
    }
    await this.db.pool.query('UPDATE knowledge_bases SET graph_revision = graph_revision + 1 WHERE id = $1', [target.knowledgeBaseId]);
    return { ok: true, targetId: parsed.data.targetId };
  }

  @Post('entities/:id/split')
  async splitEntity(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const ent = await this.getEntity(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireKbAccess(identity, ent.knowledgeBaseId, 'editor');
    const parsed = z.object({ newName: z.string().trim().min(1), supportIds: z.array(z.string().uuid()) }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const ws = await this.db.pool.query<{ workspace_id: string }>('SELECT workspace_id FROM knowledge_bases WHERE id = $1', [ent.knowledgeBaseId]);
    const ins = await this.db.pool.query<{ id: string }>(
      'INSERT INTO entities (workspace_id, knowledge_base_id, name, entity_type) VALUES ($1, $2, $3, $4) RETURNING id',
      [ws.rows[0].workspace_id, ent.knowledgeBaseId, parsed.data.newName, ent.entityType],
    );
    if (parsed.data.supportIds.length) {
      await this.db.pool.query('UPDATE graph_supports SET entity_id = $2 WHERE id = ANY($1::uuid[]) AND knowledge_base_id = $3', [parsed.data.supportIds, ins.rows[0].id, ent.knowledgeBaseId]);
    }
    await this.db.pool.query('UPDATE knowledge_bases SET graph_revision = graph_revision + 1 WHERE id = $1', [ent.knowledgeBaseId]);
    return { ok: true, newEntityId: ins.rows[0].id };
  }

  @Get('graph-supports/:id')
  async getGraphSupport(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT gs.id, gs.knowledge_base_id AS "knowledgeBaseId", gs.version_id AS "versionId",
              gs.chunk_id AS "chunkId", gs.evidence_snippet AS "evidenceSnippet",
              gs.verified_verbatim AS "verifiedVerbatim", gs.review_status AS "reviewStatus",
              c.location, v.document_id AS "documentId"
       FROM graph_supports gs JOIN chunks c ON c.id = gs.chunk_id JOIN versions v ON v.id = gs.version_id
       WHERE gs.id = $1`,
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Graph support not found', HttpStatus.NOT_FOUND);
    await this.auth.requireKbAccess(identity, res.rows[0].knowledgeBaseId, 'viewer');
    return res.rows[0];
  }

  // --- Visual Workflows (F15) ---
  @Get('workflow-templates')
  getWorkflowTemplates() {
    return { items: BUILTIN_WORKFLOW_TEMPLATES };
  }

  @Get('workflows')
  async listWorkflows(@Query('workspaceId') workspaceId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'viewer');
    const res = await this.db.pool.query(
      `SELECT id, name, description, draft_graph AS "draftGraph",
              published_revision_id AS "publishedRevisionId", revision, updated_at AS "updatedAt"
       FROM workflows WHERE workspace_id = $1 ORDER BY updated_at DESC`,
      [workspaceId],
    );
    return { items: res.rows };
  }

  @Post('workflows')
  async createWorkflow(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        workspaceId: z.string().uuid(),
        name: z.string().trim().min(1).max(120),
        description: z.string().max(500).default(''),
        graph: workflowGraphSchema.optional(),
        templateId: z.string().optional(),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.auth.requireWorkspaceRole(identity, parsed.data.workspaceId, 'editor');
    const tpl = parsed.data.templateId
      ? BUILTIN_WORKFLOW_TEMPLATES.find((t) => t.id === parsed.data.templateId)?.graph
      : undefined;
    const graph = parsed.data.graph ?? tpl ?? BUILTIN_WORKFLOW_TEMPLATES[0].graph;
    const res = await this.db.pool.query(
      `INSERT INTO workflows (workspace_id, name, description, draft_graph, created_by)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       RETURNING id, name, description, draft_graph AS "draftGraph", revision`,
      [parsed.data.workspaceId, parsed.data.name, parsed.data.description, JSON.stringify(graph), identity.userId],
    );
    return res.rows[0];
  }

  @Get('workflows/:id')
  async getWorkflow(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT id, workspace_id AS "workspaceId", name, description, draft_graph AS "draftGraph",
              published_revision_id AS "publishedRevisionId", revision, updated_at AS "updatedAt"
       FROM workflows WHERE id = $1`,
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Workflow not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, res.rows[0].workspaceId, 'viewer');
    return res.rows[0];
  }

  @Patch('workflows/:id')
  async updateWorkflow(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const wf = await this.getWorkflow(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, wf.workspaceId, 'editor');
    const parsed = z.object({ name: z.string().optional(), description: z.string().optional(), draftGraph: workflowGraphSchema.optional() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const res = await this.db.pool.query(
      `UPDATE workflows
       SET name = COALESCE($2, name), description = COALESCE($3, description),
           draft_graph = COALESCE($4::jsonb, draft_graph), revision = revision + 1, updated_at = now()
       WHERE id = $1 RETURNING id, name, revision`,
      [id, parsed.data.name ?? null, parsed.data.description ?? null, parsed.data.draftGraph ? JSON.stringify(parsed.data.draftGraph) : null],
    );
    return res.rows[0];
  }

  @Delete('workflows/:id')
  async deleteWorkflow(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const wf = await this.getWorkflow(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, wf.workspaceId, 'admin');
    await this.db.pool.query('DELETE FROM workflows WHERE id = $1', [id]);
    return { ok: true };
  }

  @Get('workflows/:id/revisions')
  async listWorkflowRevisions(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    await this.getWorkflow(id, req);
    const res = await this.db.pool.query(
      'SELECT id, revision, status, graph, plugin_pins AS "pluginPins", published_at AS "publishedAt" FROM workflow_revisions WHERE workflow_id = $1 ORDER BY revision DESC',
      [id],
    );
    return { items: res.rows };
  }

  @Post('workflows/:id/validate')
  async validateWorkflow(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const wf = await this.getWorkflow(id, req);
    const rawGraph = (body as { graph?: unknown })?.graph ?? wf.draftGraph;
    const graph = workflowGraphSchema.parse(rawGraph);
    return validateWorkflowGraph(graph);
  }

  @Post('workflows/:id/publish')
  async publishWorkflow(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const wf = await this.getWorkflow(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, wf.workspaceId, 'admin');
    const validation = validateWorkflowGraph(wf.draftGraph);
    if (!validation.valid) {
      throw new AppError('VALIDATION_ERROR', `Workflow invalid: ${validation.errors.join(', ')}`, HttpStatus.BAD_REQUEST);
    }
    await this.db.pool.query("UPDATE workflow_revisions SET status = 'archived' WHERE workflow_id = $1 AND status = 'published'", [id]);
    const rev = await this.db.pool.query<{ id: string }>(
      `INSERT INTO workflow_revisions (workflow_id, revision, status, graph, published_by, published_at)
       VALUES ($1, $2, 'published', $3::jsonb, $4, now())
       ON CONFLICT (workflow_id, revision) DO UPDATE SET status = 'published', graph = EXCLUDED.graph, published_at = now()
       RETURNING id`,
      [id, wf.revision, JSON.stringify(wf.draftGraph), identity.userId],
    );
    await this.db.pool.query('UPDATE workflows SET published_revision_id = $2 WHERE id = $1', [id, rev.rows[0].id]);
    return { ok: true, revisionId: rev.rows[0].id };
  }

  @Post('workflows/:id/rollback')
  async rollbackWorkflow(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const wf = await this.getWorkflow(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, wf.workspaceId, 'admin');
    const parsed = z.object({ revisionId: z.string().uuid() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const target = await this.db.pool.query<{ graph: unknown }>(
      'SELECT graph FROM workflow_revisions WHERE id = $1 AND workflow_id = $2',
      [parsed.data.revisionId, id],
    );
    if (!target.rowCount) throw new AppError('NOT_FOUND', 'Revision not found', HttpStatus.NOT_FOUND);
    await this.db.pool.query("UPDATE workflow_revisions SET status = 'archived' WHERE workflow_id = $1 AND status = 'published'", [id]);
    await this.db.pool.query("UPDATE workflow_revisions SET status = 'published', published_at = now() WHERE id = $1", [parsed.data.revisionId]);
    await this.db.pool.query('UPDATE workflows SET published_revision_id = $2, draft_graph = $3::jsonb WHERE id = $1', [id, parsed.data.revisionId, JSON.stringify(target.rows[0].graph)]);
    return { ok: true, revisionId: parsed.data.revisionId };
  }

  @Post('workflows/:id/runs')
  async runWorkflow(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const wf = await this.getWorkflow(id, req);
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        input: z.record(z.string(), z.unknown()).default({}),
        knowledgeBaseIds: z.array(z.string().uuid()).optional(),
        useDraft: z.boolean().default(true),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const allowedKbs = await this.auth.getAuthorizedKbIds(identity, wf.workspaceId);
    const targetKbs = parsed.data.knowledgeBaseIds
      ? parsed.data.knowledgeBaseIds.filter((k) => allowedKbs.includes(k))
      : allowedKbs;

    let graph = wf.draftGraph;
    if (!parsed.data.useDraft && wf.publishedRevisionId) {
      const r = await this.db.pool.query<{ graph: unknown }>('SELECT graph FROM workflow_revisions WHERE id = $1', [wf.publishedRevisionId]);
      if (r.rowCount) graph = r.rows[0].graph;
    }

    const runId = randomUUID();
    await this.db.pool.query(
      `INSERT INTO workflow_runs (id, workspace_id, workflow_id, revision_id, status, input, created_by)
       VALUES ($1, $2, $3, $4, 'running', $5::jsonb, $6)`,
      [runId, wf.workspaceId, id, parsed.data.useDraft ? null : wf.publishedRevisionId, JSON.stringify(parsed.data.input), identity.userId],
    );

    const execResult = await executeWorkflow(graph, parsed.data.input, {
      retrieve: async (q) => {
        const res = await this.retrieval.retrieveAndDecide({
          workspaceId: wf.workspaceId,
          knowledgeBaseIds: targetKbs,
          question: q,
          skipGeneration: true,
        });
        return res.diagnostics.candidates;
      },
      evidenceGate: async (q) => {
        const res = await this.retrieval.retrieveAndDecide({
          workspaceId: wf.workspaceId,
          knowledgeBaseIds: targetKbs,
          question: q,
        });
        return res.answer;
      },
      callPlugin: async (input, cfg) => {
        const installId = String(cfg.pluginInstallId ?? '');
        if (!installId || !this.config.sandboxServiceUrl || !this.config.sandboxServiceToken) {
          return { ok: false, error: 'SANDBOX_SERVICE_NOT_CONFIGURED' };
        }
        try {
          const r = await fetch(`${this.config.sandboxServiceUrl.replace(/\/$/, '')}/v1/execute`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${this.config.sandboxServiceToken}`,
            },
            body: JSON.stringify({
              invocationId: randomUUID(),
              pluginId: installId,
              pluginVersion: '1.0.0',
              runtime: 'openapi_http',
              input: typeof input === 'object' && input ? input : { value: input },
              allowedHosts: Array.isArray(cfg.allowedHosts) ? cfg.allowedHosts : [],
            }),
            signal: AbortSignal.timeout(10_000),
          });
          if (!r.ok) return { ok: false, error: `SANDBOX_HTTP_${r.status}` };
          const json = (await r.json()) as { ok: boolean; output?: unknown; errorMessage?: string };
          return { ok: json.ok, data: json.output, error: json.errorMessage };
        } catch (e) {
          return { ok: false, uncertain: true, error: e instanceof Error ? e.message : 'TIMEOUT' };
        }
      },
      onCheckpoint: async (nodeId, state) => {
        await this.db.pool.query(
          `INSERT INTO workflow_checkpoints (run_id, node_id, state) VALUES ($1, $2, $3::jsonb)
           ON CONFLICT (run_id, node_id) DO UPDATE SET state = EXCLUDED.state`,
          [runId, nodeId, JSON.stringify(state)],
        );
      },
      onDispatch: async (entry) => {
        await this.db.pool.query(
          `INSERT INTO dispatch_ledger (dispatch_id, run_id, node_id, idempotency_key, status, result_summary, error, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, now())
           ON CONFLICT (dispatch_id) DO UPDATE
           SET status = EXCLUDED.status, result_summary = EXCLUDED.result_summary, error = EXCLUDED.error, updated_at = now()`,
          [
            entry.dispatchId,
            runId,
            entry.nodeId,
            entry.idempotencyKey,
            entry.status,
            entry.resultSummary !== undefined ? JSON.stringify(entry.resultSummary) : null,
            entry.error ?? null,
          ],
        );
      },
    }, { runId });

    for (const nr of execResult.nodeRuns) {
      await this.db.pool.query(
        `INSERT INTO node_runs (run_id, node_id, node_type, status, input, output, duration_ms, error, dispatch_id)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9)`,
        [
          runId,
          nr.nodeId,
          nr.type,
          nr.status,
          JSON.stringify(nr.input),
          JSON.stringify(nr.output),
          nr.durationMs,
          nr.error ?? null,
          nr.dispatchId ?? null,
        ],
      );
    }

    await this.db.pool.query(
      `UPDATE workflow_runs SET status = $2, output_kind = $3, output = $4::jsonb, error = $5, finished_at = now() WHERE id = $1`,
      [runId, execResult.status, execResult.outputKind, JSON.stringify(execResult.output), execResult.error ?? null],
    );
    await this.db.emitEvent(wf.workspaceId, `workflow-run:${runId}`, 'run_finished', { runId, status: execResult.status }, runId);
    return execResult;
  }

  @Get('workflow-runs/:id')
  async getWorkflowRun(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT id, workspace_id AS "workspaceId", workflow_id AS "workflowId", status,
              output_kind AS "outputKind", input, output, error, created_at AS "createdAt", finished_at AS "finishedAt"
       FROM workflow_runs WHERE id = $1`,
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Workflow run not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, res.rows[0].workspaceId, 'viewer');
    const [nodes, ledger] = await Promise.all([
      this.db.pool.query('SELECT node_id AS "nodeId", node_type AS "nodeType", status, input, output, duration_ms AS "durationMs", error, dispatch_id AS "dispatchId" FROM node_runs WHERE run_id = $1 ORDER BY created_at ASC', [id]),
      this.db.pool.query('SELECT dispatch_id AS "dispatchId", node_id AS "nodeId", idempotency_key AS "idempotencyKey", status, error, updated_at AS "updatedAt" FROM dispatch_ledger WHERE run_id = $1', [id]),
    ]);
    return { ...res.rows[0], nodeRuns: nodes.rows, dispatchLedger: ledger.rows };
  }

  @Get('workflow-runs/:id/events')
  async streamWorkflowRun(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const run = await this.getWorkflowRun(id, req);
    await streamSseChannel(this.db, `workflow-run:${id}`, Number(req.headers['last-event-id'] ?? 0) || 0, res, async () => Boolean(run.id));
  }

  @Post('workflow-runs/:id/cancel')
  async cancelWorkflowRun(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const run = await this.getWorkflowRun(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, run.workspaceId, 'editor');
    await this.db.pool.query("UPDATE workflow_runs SET status = 'cancelled' WHERE id = $1 AND status = 'running'", [id]);
    return { ok: true, id, status: 'cancelled' };
  }

  @Get('workflows/:id/triggers')
  async listTriggers(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    await this.getWorkflow(id, req);
    const res = await this.db.pool.query(
      'SELECT id, trigger_type AS "triggerType", schedule_cron AS "scheduleCron", enabled, revoked_at AS "revokedAt", created_at AS "createdAt" FROM workflow_triggers WHERE workflow_id = $1',
      [id],
    );
    return { items: res.rows };
  }

  @Post('workflows/:id/triggers')
  async createTrigger(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const wf = await this.getWorkflow(id, req);
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, wf.workspaceId, 'admin');
    const parsed = z.object({ triggerType: z.enum(['manual', 'api', 'app', 'webhook', 'schedule']), scheduleCron: z.string().optional() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const rawToken = randomToken(24);
    const signingSecret = randomToken(24);
    const enc = this.config.vault.encrypt(signingSecret);
    const sr = await this.db.pool.query<{ id: string }>(
      'INSERT INTO secret_refs (workspace_id, name, key_version, ciphertext, mask, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [wf.workspaceId, `webhook:${id}`, enc.keyVersion, enc.ciphertext, enc.mask, identity.userId],
    );
    const res = await this.db.pool.query(
      'INSERT INTO workflow_triggers (workflow_id, trigger_type, token_hash, secret_ref_id, schedule_cron) VALUES ($1, $2, $3, $4, $5) RETURNING id, trigger_type AS "triggerType"',
      [id, parsed.data.triggerType, sha256Hex(rawToken), sr.rows[0].id, parsed.data.scheduleCron ?? null],
    );
    return { ...res.rows[0], webhookToken: rawToken, signingSecret };
  }

  @Patch('workflow-triggers/:id')
  async updateTrigger(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const t = await this.db.pool.query<{ workspace_id: string }>('SELECT w.workspace_id FROM workflow_triggers wt JOIN workflows w ON w.id = wt.workflow_id WHERE wt.id = $1', [id]);
    if (!t.rowCount) throw new AppError('NOT_FOUND', 'Trigger not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, t.rows[0].workspace_id, 'admin');
    const parsed = z.object({ enabled: z.boolean() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.db.pool.query('UPDATE workflow_triggers SET enabled = $2 WHERE id = $1', [id, parsed.data.enabled]);
    return { ok: true };
  }

  @Delete('workflow-triggers/:id')
  async deleteTrigger(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const t = await this.db.pool.query<{ workspace_id: string }>('SELECT w.workspace_id FROM workflow_triggers wt JOIN workflows w ON w.id = wt.workflow_id WHERE wt.id = $1', [id]);
    if (!t.rowCount) throw new AppError('NOT_FOUND', 'Trigger not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, t.rows[0].workspace_id, 'admin');
    await this.db.pool.query('UPDATE workflow_triggers SET revoked_at = now(), enabled = false WHERE id = $1', [id]);
    return { ok: true };
  }

  @Post('webhooks/:token')
  async invokeWebhook(@Param('token') token: string, @Body() body: unknown, @Req() req: Request) {
    const hash = sha256Hex(token);
    const tRes = await this.db.pool.query<{
      id: string;
      workflow_id: string;
      ciphertext: string;
      key_version: number;
    }>(
      `SELECT wt.id, wt.workflow_id, sr.ciphertext, sr.key_version
       FROM workflow_triggers wt JOIN secret_refs sr ON sr.id = wt.secret_ref_id
       WHERE wt.token_hash = $1 AND wt.enabled = true AND wt.revoked_at IS NULL`,
      [hash],
    );
    if (!tRes.rowCount) throw new AppError('NOT_FOUND', 'Webhook invalid or revoked', HttpStatus.NOT_FOUND);
    const trg = tRes.rows[0];
    const ts = Number(req.headers['x-pinrag-timestamp'] ?? 0);
    const nonce = String(req.headers['x-pinrag-nonce'] ?? '');
    const sig = String(req.headers['x-pinrag-signature'] ?? '');
    // Strict 5-minute replay window + nonce deduplication + HMAC verification (F15!)
    if (!ts || Math.abs(Date.now() - ts) > 5 * 60 * 1000 || !nonce || !sig) {
      throw new AppError('UNAUTHENTICATED', 'Missing or expired webhook signature headers', HttpStatus.UNAUTHORIZED);
    }
    const secret = this.config.vault.decrypt(trg.ciphertext, trg.key_version);
    const expected = hmacSha256Hex(secret, `${ts}.${nonce}.${JSON.stringify(body ?? {})}`);
    if (!safeEqual(sig, expected)) {
      throw new AppError('UNAUTHENTICATED', 'Invalid webhook signature', HttpStatus.UNAUTHORIZED);
    }
    const nonceRes = await this.db.pool.query(
      'INSERT INTO webhook_nonces (trigger_id, nonce, expires_at) VALUES ($1, $2, now() + interval \'10 minutes\') ON CONFLICT DO NOTHING',
      [trg.id, nonce],
    );
    if (!nonceRes.rowCount) {
      throw new AppError('REVISION_CONFLICT', 'Webhook replay detected', HttpStatus.CONFLICT);
    }
    return { ok: true, workflowId: trg.workflow_id, status: 'accepted' };
  }

  // --- Plugins & Market (F16) ---
  @Get('plugins/catalog')
  async getPluginCatalog() {
    const builtins = buildBuiltInCatalog();
    return { items: builtins };
  }

  @Get('plugin-sources')
  async listPluginSources(@Query('workspaceId') workspaceId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'viewer');
    const res = await this.db.pool.query(
      'SELECT id, name, url, enabled, created_at AS "createdAt" FROM plugin_sources WHERE workspace_id = $1',
      [workspaceId],
    );
    return { items: res.rows };
  }

  @Post('plugin-sources')
  async addPluginSource(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z.object({ workspaceId: z.string().uuid(), name: z.string().min(1), url: z.string().url() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.auth.requireWorkspaceRole(identity, parsed.data.workspaceId, 'admin');
    const res = await this.db.pool.query(
      'INSERT INTO plugin_sources (workspace_id, name, url) VALUES ($1, $2, $3) RETURNING id, name, url, enabled',
      [parsed.data.workspaceId, parsed.data.name, parsed.data.url],
    );
    return res.rows[0];
  }

  @Get('plugin-installs')
  async listPluginInstalls(@Query('workspaceId') workspaceId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'viewer');
    const res = await this.db.pool.query(
      `SELECT id, plugin_id AS "pluginId", version, previous_version AS "previousVersion",
              status, config, sha256_digest AS "sha256Digest", created_at AS "createdAt"
       FROM plugin_installs WHERE workspace_id = $1 AND status <> 'removed' ORDER BY created_at DESC`,
      [workspaceId],
    );
    return { items: res.rows };
  }

  @Post('plugin-installs')
  async installPlugin(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        workspaceId: z.string().uuid(),
        pluginId: z.string().min(1),
        version: z.string().min(1),
        permissions: z.array(z.string()).default([]),
        config: z.record(z.string(), z.unknown()).default({}),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.auth.requireWorkspaceRole(identity, parsed.data.workspaceId, 'admin');
    const manifest = buildBuiltInCatalog().find((p) => p.id === parsed.data.pluginId && p.version === parsed.data.version);
    if (!manifest) {
      throw new AppError('NOT_FOUND', 'Plugin package version not found in catalog', HttpStatus.NOT_FOUND);
    }
    const contract = await runPluginContractTests(manifest);
    if (!contract.passed) {
      throw new AppError('VALIDATION_ERROR', 'Plugin failed contract verification', HttpStatus.BAD_REQUEST);
    }
    const ins = await this.db.pool.query<{ id: string }>(
      `INSERT INTO plugin_installs (workspace_id, plugin_id, version, status, config, sha256_digest, installed_by)
       VALUES ($1, $2, $3, 'enabled', $4::jsonb, $5, $6) RETURNING id`,
      [
        parsed.data.workspaceId,
        manifest.id,
        manifest.version,
        JSON.stringify(parsed.data.config),
        manifest.sha256Digest,
        identity.userId,
      ],
    );
    for (const perm of parsed.data.permissions) {
      await this.db.pool.query(
        'INSERT INTO plugin_grants (install_id, permission, granted_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [ins.rows[0].id, perm, identity.userId],
      );
    }
    return { id: ins.rows[0].id, manifest, status: 'enabled' };
  }

  @Patch('plugin-installs/:id')
  async updatePluginInstall(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const cur = await this.db.pool.query<{ workspace_id: string }>('SELECT workspace_id FROM plugin_installs WHERE id = $1', [id]);
    if (!cur.rowCount) throw new AppError('NOT_FOUND', 'Plugin install not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, cur.rows[0].workspace_id, 'admin');
    const parsed = z.object({ status: z.enum(['enabled', 'disabled']).optional(), config: z.record(z.string(), z.unknown()).optional() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.db.pool.query(
      'UPDATE plugin_installs SET status = COALESCE($2, status), config = COALESCE($3::jsonb, config), updated_at = now() WHERE id = $1',
      [id, parsed.data.status ?? null, parsed.data.config ? JSON.stringify(parsed.data.config) : null],
    );
    return { ok: true };
  }

  @Delete('plugin-installs/:id')
  async uninstallPlugin(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const cur = await this.db.pool.query<{ workspace_id: string }>('SELECT workspace_id FROM plugin_installs WHERE id = $1', [id]);
    if (!cur.rowCount) throw new AppError('NOT_FOUND', 'Plugin install not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, cur.rows[0].workspace_id, 'admin');
    // Check published workflow dependencies before uninstall (F16!)
    const deps = await this.db.pool.query(
      `SELECT id FROM workflow_revisions WHERE status = 'published' AND graph::text LIKE $1 LIMIT 1`,
      [`%${id}%`],
    );
    if (deps.rowCount) {
      throw new AppError('REVISION_CONFLICT', 'Plugin is pinned by a published workflow revision; rollback/update workflow first', HttpStatus.CONFLICT);
    }
    await this.db.pool.query("UPDATE plugin_installs SET status = 'removed', updated_at = now() WHERE id = $1", [id]);
    return { ok: true };
  }

  @Post('plugin-installs/:id/test')
  async testPluginInstall(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const cur = await this.db.pool.query<{ workspace_id: string; plugin_id: string; version: string }>(
      'SELECT workspace_id, plugin_id, version FROM plugin_installs WHERE id = $1',
      [id],
    );
    if (!cur.rowCount) throw new AppError('NOT_FOUND', 'Plugin install not found', HttpStatus.NOT_FOUND);
    const inst = cur.rows[0];
    await this.auth.requireWorkspaceRole(identity, inst.workspace_id, 'admin');
    const started = Date.now();
    if (!this.config.sandboxServiceUrl || !this.config.sandboxServiceToken) {
      return {
        ok: false,
        code: 'CAPABILITY_UNAVAILABLE',
        message: 'SANDBOX_SERVICE_URL not configured. Start full Compose profile to execute plugins in isolation.',
      };
    }
    const r = await fetch(`${this.config.sandboxServiceUrl.replace(/\/$/, '')}/v1/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.config.sandboxServiceToken}`,
      },
      body: JSON.stringify({
        invocationId: randomUUID(),
        pluginId: inst.plugin_id,
        pluginVersion: inst.version,
        runtime: 'sandbox_js',
        input: (body as { input?: Record<string, unknown> })?.input ?? { ping: true },
        script: 'return { ok: true, echo: input };',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const out = await r.json();
    const inv = await this.db.pool.query<{ id: string }>(
      `INSERT INTO plugin_invocations (install_id, workspace_id, plugin_version, status, input_summary, output_summary, duration_ms)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7) RETURNING id`,
      [id, inst.workspace_id, inst.version, out.ok ? 'succeeded' : 'failed', JSON.stringify(body ?? {}), JSON.stringify(out), Date.now() - started],
    );
    return { invocationId: inv.rows[0].id, result: out };
  }

  @Get('plugin-invocations/:id')
  async getPluginInvocation(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      'SELECT id, workspace_id AS "workspaceId", install_id AS "installId", plugin_version AS "pluginVersion", status, input_summary AS "inputSummary", output_summary AS "outputSummary", error, duration_ms AS "durationMs", created_at AS "createdAt" FROM plugin_invocations WHERE id = $1',
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Invocation not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, res.rows[0].workspaceId, 'viewer');
    return res.rows[0];
  }
}
