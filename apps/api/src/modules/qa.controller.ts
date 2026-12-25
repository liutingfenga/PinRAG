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
import { z } from 'zod';
import { metadataFilterNodeSchema, retrievalPolicySchema } from '@pinrag/shared';
import { resolveMultiTurnQuery } from '@pinrag/rag-core';
import { AuthService } from '../common/auth-context.js';
import { redactText } from '../common/crypto.js';
import { DbService } from '../common/db.js';
import { AppError } from '../common/errors.js';
import { streamSseChannel } from '../common/sse.js';
import { RetrievalEngineService } from './retrieval-engine.service.js';

const askV2Schema = z.object({
  workspaceId: z.string().uuid(),
  knowledgeBaseIds: z.array(z.string().uuid()).min(1).max(20).optional(),
  question: z.string().trim().min(1).max(1000),
  conversationId: z.string().uuid().optional(),
  documentIds: z.array(z.string().uuid()).optional(),
  metadataFilter: metadataFilterNodeSchema.optional(),
  policy: retrievalPolicySchema.partial().optional(),
  async: z.boolean().default(false),
});

const retrievalTestSchema = z.object({
  workspaceId: z.string().uuid(),
  knowledgeBaseIds: z.array(z.string().uuid()).min(1).max(20),
  question: z.string().trim().min(1).max(1000),
  documentIds: z.array(z.string().uuid()).optional(),
  metadataFilter: metadataFilterNodeSchema.optional(),
  policy: retrievalPolicySchema.partial().optional(),
  runGeneration: z.boolean().default(false),
});

@Controller('v2')
export class QaController {
  constructor(
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly retrieval: RetrievalEngineService,
  ) {}

  @Post('retrieval-tests')
  async runRetrievalTest(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = retrievalTestSchema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.auth.requireWorkspaceRole(identity, parsed.data.workspaceId, 'viewer');
    const authorized = await this.auth.getAuthorizedKbIds(identity, parsed.data.workspaceId);
    const targetKbs = parsed.data.knowledgeBaseIds.filter((id) => authorized.includes(id));
    if (!targetKbs.length) {
      throw new AppError('FORBIDDEN', 'No authorized knowledge bases in request', HttpStatus.FORBIDDEN);
    }
    const result = await this.retrieval.retrieveAndDecide({
      workspaceId: parsed.data.workspaceId,
      knowledgeBaseIds: targetKbs,
      question: parsed.data.question,
      policy: parsed.data.policy,
      metadataFilter: parsed.data.metadataFilter,
      documentIds: parsed.data.documentIds,
      skipGeneration: !parsed.data.runGeneration,
    });
    const ins = await this.db.pool.query<{ id: string }>(
      `INSERT INTO retrieval_runs (workspace_id, knowledge_base_ids, query, policy, diagnostics, created_by)
       VALUES ($1, $2::uuid[], $3, $4::jsonb, $5::jsonb, $6) RETURNING id`,
      [
        parsed.data.workspaceId,
        targetKbs,
        parsed.data.question,
        JSON.stringify(parsed.data.policy ?? {}),
        JSON.stringify(result.diagnostics),
        identity.userId,
      ],
    );
    return { id: ins.rows[0].id, diagnostics: result.diagnostics, answer: result.answer };
  }

  @Get('retrieval-tests')
  async listRetrievalTests(@Query('workspaceId') workspaceId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'viewer');
    const res = await this.db.pool.query(
      `SELECT id, knowledge_base_ids AS "knowledgeBaseIds", query, policy, diagnostics, created_at AS "createdAt"
       FROM retrieval_runs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [workspaceId],
    );
    return { items: res.rows };
  }

  @Get('retrieval-tests/:id')
  async getRetrievalTest(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT id, workspace_id AS "workspaceId", knowledge_base_ids AS "knowledgeBaseIds", query, policy, diagnostics, created_at AS "createdAt"
       FROM retrieval_runs WHERE id = $1`,
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Retrieval test not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, res.rows[0].workspaceId, 'viewer');
    return res.rows[0];
  }

  @Post('retrieval-policies')
  async createPolicyDraft(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        workspaceId: z.string().uuid(),
        knowledgeBaseId: z.string().uuid().optional(),
        name: z.string().trim().min(1).max(100),
        config: retrievalPolicySchema,
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.auth.requireWorkspaceRole(identity, parsed.data.workspaceId, 'admin');
    const res = await this.db.pool.query(
      `INSERT INTO retrieval_policy_revisions (workspace_id, knowledge_base_id, name, status, config, created_by)
       VALUES ($1, $2, $3, 'draft', $4::jsonb, $5)
       RETURNING id, name, revision, status, config, created_at AS "createdAt"`,
      [
        parsed.data.workspaceId,
        parsed.data.knowledgeBaseId ?? null,
        parsed.data.name,
        JSON.stringify(parsed.data.config),
        identity.userId,
      ],
    );
    return res.rows[0];
  }

  @Post('retrieval-policies/:id/publish')
  async publishPolicy(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const pRes = await this.db.pool.query<{ workspace_id: string; knowledge_base_id: string | null }>(
      'SELECT workspace_id, knowledge_base_id FROM retrieval_policy_revisions WHERE id = $1',
      [id],
    );
    if (!pRes.rowCount) throw new AppError('NOT_FOUND', 'Policy not found', HttpStatus.NOT_FOUND);
    const pol = pRes.rows[0];
    await this.auth.requireWorkspaceRole(identity, pol.workspace_id, 'admin');
    await this.db.pool.query(
      "UPDATE retrieval_policy_revisions SET status = 'archived' WHERE workspace_id = $1 AND knowledge_base_id IS NOT DISTINCT FROM $2 AND status = 'published'",
      [pol.workspace_id, pol.knowledge_base_id],
    );
    await this.db.pool.query(
      "UPDATE retrieval_policy_revisions SET status = 'published', published_at = now() WHERE id = $1",
      [id],
    );
    if (pol.knowledge_base_id) {
      await this.db.pool.query(
        'UPDATE knowledge_bases SET active_policy_revision_id = $2 WHERE id = $1',
        [pol.knowledge_base_id, id],
      );
    }
    return { ok: true, id, status: 'published' };
  }

  @Post('questions')
  async askQuestion(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = askV2Schema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.auth.requireWorkspaceRole(identity, parsed.data.workspaceId, 'viewer');

    const authorizedKbs = await this.auth.getAuthorizedKbIds(identity, parsed.data.workspaceId);
    const targetKbs = parsed.data.knowledgeBaseIds
      ? parsed.data.knowledgeBaseIds.filter((id) => authorizedKbs.includes(id))
      : authorizedKbs;

    let resolvedQuery = parsed.data.question;
    let clarificationPrompt: string | null = null;
    if (parsed.data.conversationId) {
      const hist = await this.db.pool.query<{ role: 'user' | 'assistant'; content: string }>(
        'SELECT role, content FROM messages WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 6',
        [parsed.data.conversationId],
      );
      const resolved = resolveMultiTurnQuery(parsed.data.question, hist.rows.reverse());
      resolvedQuery = resolved.resolvedQuery;
      if (resolved.needsClarification) clarificationPrompt = resolved.clarificationPrompt;
    }

    const wsInfo = await this.db.pool.query<{ acl_revision: string; diagnostic_logging: boolean }>(
      'SELECT acl_revision::text, diagnostic_logging FROM workspaces WHERE id = $1',
      [parsed.data.workspaceId],
    );
    const aclRevision = Number(wsInfo.rows[0]?.acl_revision ?? 1);
    const diagnosticLogging = Boolean(wsInfo.rows[0]?.diagnostic_logging);

    if (parsed.data.async) {
      const requestId = (await import('node:crypto')).randomUUID();
      await this.db.pool.query(
        `INSERT INTO question_runs (request_id, workspace_id, knowledge_base_ids, user_id, conversation_id, question_redacted, status, acl_revision)
         VALUES ($1, $2, $3::uuid[], $4, $5, $6, 'queued', $7)`,
        [
          requestId,
          parsed.data.workspaceId,
          targetKbs,
          identity.userId,
          parsed.data.conversationId ?? null,
          redactText(parsed.data.question).slice(0, 120),
          aclRevision,
        ],
      );
      res.status(202);
      // Execute asynchronously in background and publish ONLY after gate verification (§F07!)
      void this.executeAndPersistQuestion({
        requestId,
        workspaceId: parsed.data.workspaceId,
        knowledgeBaseIds: targetKbs,
        question: parsed.data.question,
        resolvedQuery,
        clarificationPrompt,
        conversationId: parsed.data.conversationId,
        userId: identity.userId,
        policy: parsed.data.policy,
        metadataFilter: parsed.data.metadataFilter,
        documentIds: parsed.data.documentIds,
        aclRevision,
        diagnosticLogging,
      });
      return { requestId, status: 'queued', resolvedQuery };
    }

    if (clarificationPrompt) {
      return {
        requestId: (await import('node:crypto')).randomUUID(),
        outputKind: 'gated_qa',
        status: 'yellow',
        reason: 'PARTIAL',
        answer: null,
        resolvedQuery,
        clarificationPrompt,
        citations: [],
        generationCalled: false,
      };
    }

    return this.executeAndPersistQuestion({
      workspaceId: parsed.data.workspaceId,
      knowledgeBaseIds: targetKbs,
      question: parsed.data.question,
      resolvedQuery,
      clarificationPrompt: null,
      conversationId: parsed.data.conversationId,
      userId: identity.userId,
      policy: parsed.data.policy,
      metadataFilter: parsed.data.metadataFilter,
      documentIds: parsed.data.documentIds,
      aclRevision,
      diagnosticLogging,
    });
  }

  private async executeAndPersistQuestion(params: {
    requestId?: string;
    workspaceId: string;
    knowledgeBaseIds: string[];
    question: string;
    resolvedQuery: string;
    clarificationPrompt: string | null;
    conversationId?: string;
    userId: string | null;
    policy?: Partial<z.infer<typeof retrievalPolicySchema>>;
    metadataFilter?: z.infer<typeof metadataFilterNodeSchema>;
    documentIds?: string[];
    aclRevision: number;
    diagnosticLogging: boolean;
  }) {
    try {
      const outcome = await this.retrieval.retrieveAndDecide({
        workspaceId: params.workspaceId,
        knowledgeBaseIds: params.knowledgeBaseIds,
        question: params.resolvedQuery,
        policy: params.policy,
        metadataFilter: params.metadataFilter,
        documentIds: params.documentIds,
        aclRevision: params.aclRevision,
      });
      const ans = {
        ...outcome.answer,
        requestId: params.requestId ?? outcome.answer.requestId,
        resolvedQuery: params.resolvedQuery,
      };

      // Re-check source validity before committing decision
      const citationIds = ans.citations.map((c) => c.id);
      const decRes = await this.db.pool.query<{ id: string }>(
        `INSERT INTO decisions (status, reason, generated, citations)
         SELECT $1, $2, $3, $4::uuid[]
         WHERE (SELECT count(*) FROM chunks c JOIN versions v ON v.id = c.version_id
                WHERE v.status = 'active' AND c.id = ANY($4::uuid[])) = cardinality($4::uuid[])
         RETURNING id`,
        [ans.status, ans.reason, ans.generationCalled, citationIds],
      );
      if (!decRes.rowCount) {
        throw new AppError('REVISION_CONFLICT', 'Sources changed during query; retry', HttpStatus.CONFLICT, true);
      }
      const decisionId = decRes.rows[0].id;
      for (let i = 0; i < ans.citations.length; i++) {
        const cit = ans.citations[i];
        await this.db.pool.query(
          `INSERT INTO decision_sources (decision_id, chunk_id, version_id, evidence_origin, review_status, rank_order)
           VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
          [decisionId, cit.id, cit.versionId, cit.evidenceOrigin, cit.reviewStatus, i + 1],
        );
      }

      await this.db.pool.query(
        `INSERT INTO question_runs (
           request_id, workspace_id, knowledge_base_ids, user_id, conversation_id, decision_id,
           question_redacted, question_raw, resolved_query, status, gate_status, gate_reason,
           index_revision_id, acl_revision, embedding_called, rerank_called, generation_called,
           duration_ms, evidence_origins, snapshot
         ) VALUES ($1, $2, $3::uuid[], $4, $5, $6, $7, $8, $9, 'succeeded', $10, $11, $12, $13, true, $14, $15, $16, $17::text[], $18::jsonb)
         ON CONFLICT (request_id) DO UPDATE
         SET decision_id = EXCLUDED.decision_id, status = 'succeeded', gate_status = EXCLUDED.gate_status,
             gate_reason = EXCLUDED.gate_reason, duration_ms = EXCLUDED.duration_ms, generation_called = EXCLUDED.generation_called`,
        [
          ans.requestId,
          params.workspaceId,
          params.knowledgeBaseIds,
          params.userId,
          params.conversationId ?? null,
          decisionId,
          redactText(params.question).slice(0, 120),
          params.diagnosticLogging ? params.question : null,
          params.resolvedQuery,
          ans.status,
          ans.reason,
          outcome.indexRevisionId,
          params.aclRevision,
          Boolean(ans.calls?.rerankCalled),
          ans.generationCalled,
          Math.round(ans.calls?.durationMs ?? 0),
          ans.citations.map((c) => c.evidenceOrigin),
          JSON.stringify(ans.snapshot ?? {}),
        ],
      );

      // Stream final verified result AFTER gate verification (never streams unverified tokens!)
      await this.db.emitEvent(
        params.workspaceId,
        `question:${ans.requestId}`,
        'answer_final',
        ans as unknown as Record<string, unknown>,
        ans.requestId,
      );
      if (params.conversationId) {
        await this.db.emitEvent(
          params.workspaceId,
          `conversation:${params.conversationId}`,
          'answer_final',
          ans as unknown as Record<string, unknown>,
          ans.requestId,
        );
      }
      return { ...ans, decisionId };
    } catch (e) {
      const code = e instanceof AppError ? e.code : 'PROVIDER_ERROR';
      if (params.requestId) {
        // Record non-decision error runs in question_runs (F11!)
        await this.db.pool
          .query(
            `UPDATE question_runs SET status = 'failed', error_code = $2 WHERE request_id = $1`,
            [params.requestId, code],
          )
          .catch(() => undefined);
      }
      throw e;
    }
  }

  @Get('questions/:requestId/events')
  async streamQuestionEvents(
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Query('lastSeq') lastSeqRaw: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const identity = await this.auth.requireIdentity(req);
    const run = await this.db.pool.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM question_runs WHERE request_id = $1',
      [requestId],
    );
    if (!run.rowCount) throw new AppError('NOT_FOUND', 'Question run not found', HttpStatus.NOT_FOUND);
    const wsId = run.rows[0].workspace_id;
    await this.auth.requireWorkspaceRole(identity, wsId, 'viewer');
    const lastSeq = Number(req.headers['last-event-id'] ?? lastSeqRaw ?? 0) || 0;
    await streamSseChannel(this.db, `question:${requestId}`, lastSeq, res, async () => {
      try {
        await this.auth.requireWorkspaceRole(identity, wsId, 'viewer');
        return true;
      } catch {
        return false;
      }
    });
  }

  @Post('questions/:requestId/cancel')
  async cancelQuestion(@Param('requestId', ParseUUIDPipe) requestId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const run = await this.db.pool.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM question_runs WHERE request_id = $1',
      [requestId],
    );
    if (!run.rowCount) throw new AppError('NOT_FOUND', 'Question run not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, run.rows[0].workspace_id, 'viewer');
    await this.db.pool.query(
      "UPDATE question_runs SET status = 'cancelled', error_code = 'TASK_CANCELLED' WHERE request_id = $1 AND status IN ('queued', 'running')",
      [requestId],
    );
    return { ok: true, requestId, status: 'cancelled' };
  }

  @Get('decisions/:id')
  async getDecision(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT d.id, d.status, d.reason, d.generated, d.citations, d.created_at AS "createdAt",
              qr.workspace_id AS "workspaceId", qr.resolved_query AS "resolvedQuery"
       FROM decisions d LEFT JOIN question_runs qr ON qr.decision_id = d.id WHERE d.id = $1`,
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Decision not found', HttpStatus.NOT_FOUND);
    if (res.rows[0].workspaceId) {
      await this.auth.requireWorkspaceRole(identity, res.rows[0].workspaceId, 'viewer');
    }
    return res.rows[0];
  }

  // --- Conversations (F07) ---
  @Get('conversations')
  async listConversations(
    @Query('workspaceId') workspaceId: string,
    @Query('search') search?: string,
    @Req() req?: Request,
  ) {
    const identity = await this.auth.requireIdentity(req!);
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'viewer');
    const params: unknown[] = [workspaceId, identity.userId];
    let where = 'workspace_id = $1 AND (user_id = $2 OR user_id IS NULL) AND NOT archived';
    if (search?.trim()) {
      params.push(`%${search.trim()}%`);
      where += ` AND title ILIKE $${params.length}`;
    }
    const res = await this.db.pool.query(
      `SELECT id, workspace_id AS "workspaceId", title, knowledge_base_ids AS "knowledgeBaseIds",
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM conversations WHERE ${where} ORDER BY updated_at DESC LIMIT 100`,
      params,
    );
    return { items: res.rows, total: res.rowCount ?? 0 };
  }

  @Post('conversations')
  async createConversation(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = z
      .object({
        workspaceId: z.string().uuid(),
        title: z.string().trim().min(1).max(120).default('新对话'),
        knowledgeBaseIds: z.array(z.string().uuid()).default([]),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.auth.requireWorkspaceRole(identity, parsed.data.workspaceId, 'viewer');
    const res = await this.db.pool.query(
      `INSERT INTO conversations (workspace_id, user_id, title, knowledge_base_ids)
       VALUES ($1, $2, $3, $4::uuid[])
       RETURNING id, workspace_id AS "workspaceId", title, knowledge_base_ids AS "knowledgeBaseIds", created_at AS "createdAt"`,
      [parsed.data.workspaceId, identity.userId, parsed.data.title, parsed.data.knowledgeBaseIds],
    );
    return res.rows[0];
  }

  @Get('conversations/:id')
  async getConversation(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const res = await this.db.pool.query(
      `SELECT id, workspace_id AS "workspaceId", user_id AS "userId", title,
              knowledge_base_ids AS "knowledgeBaseIds", archived, created_at AS "createdAt", updated_at AS "updatedAt"
       FROM conversations WHERE id = $1`,
      [id],
    );
    if (!res.rowCount) throw new AppError('NOT_FOUND', 'Conversation not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, res.rows[0].workspaceId, 'viewer');
    return res.rows[0];
  }

  @Patch('conversations/:id')
  async updateConversation(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const conv = await this.getConversation(id, req);
    const parsed = z.object({ title: z.string().trim().min(1).max(120).optional(), archived: z.boolean().optional() }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const res = await this.db.pool.query(
      `UPDATE conversations SET title = COALESCE($2, title), archived = COALESCE($3, archived), updated_at = now()
       WHERE id = $1 RETURNING id, title, archived`,
      [conv.id, parsed.data.title ?? null, parsed.data.archived ?? null],
    );
    return res.rows[0];
  }

  @Delete('conversations/:id')
  async deleteConversation(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const conv = await this.getConversation(id, req);
    await this.db.pool.query('UPDATE conversations SET archived = true, updated_at = now() WHERE id = $1', [conv.id]);
    return { ok: true };
  }

  @Get('conversations/:id/messages')
  async listMessages(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    await this.getConversation(id, req);
    const res = await this.db.pool.query(
      `SELECT id, role, content, resolved_query AS "resolvedQuery", decision_id AS "decisionId",
              request_id AS "requestId", output_kind AS "outputKind", status, reason,
              citations, calls, created_at AS "createdAt"
       FROM messages WHERE conversation_id = $1 ORDER BY created_at ASC`,
      [id],
    );
    return { items: res.rows };
  }

  @Post('conversations/:id/messages')
  async postMessage(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const conv = await this.getConversation(id, req);
    const parsed = z
      .object({
        question: z.string().trim().min(1).max(1000),
        resolvedQueryOverride: z.string().trim().min(1).max(1000).optional(),
        knowledgeBaseIds: z.array(z.string().uuid()).optional(),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);

    const hist = await this.db.pool.query<{ role: 'user' | 'assistant'; content: string }>(
      'SELECT role, content FROM messages WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 6',
      [id],
    );
    const resolved = parsed.data.resolvedQueryOverride
      ? { resolvedQuery: parsed.data.resolvedQueryOverride, needsClarification: false, clarificationPrompt: null }
      : resolveMultiTurnQuery(parsed.data.question, hist.rows.reverse());

    const userMsg = await this.db.pool.query(
      `INSERT INTO messages (conversation_id, role, content, resolved_query)
       VALUES ($1, 'user', $2, $3) RETURNING id, role, content, resolved_query AS "resolvedQuery", created_at AS "createdAt"`,
      [id, parsed.data.question, resolved.resolvedQuery],
    );

    const authorizedKbs = await this.auth.getAuthorizedKbIds(identity, conv.workspaceId);
    const wantedKbs =
      parsed.data.knowledgeBaseIds?.length
        ? parsed.data.knowledgeBaseIds
        : conv.knowledgeBaseIds?.length
          ? conv.knowledgeBaseIds
          : authorizedKbs;
    const targetKbs = wantedKbs.filter((k: string) => authorizedKbs.includes(k));

    if (resolved.needsClarification) {
      const assistantMsg = await this.db.pool.query(
        `INSERT INTO messages (conversation_id, role, content, resolved_query, output_kind, status, reason, citations)
         VALUES ($1, 'assistant', $2, $3, 'gated_qa', 'yellow', 'PARTIAL', '[]'::jsonb)
         RETURNING id, role, content, resolved_query AS "resolvedQuery", output_kind AS "outputKind", status, reason, citations, created_at AS "createdAt"`,
        [id, resolved.clarificationPrompt, resolved.resolvedQuery],
      );
      return { userMessage: userMsg.rows[0], assistantMessage: assistantMsg.rows[0] };
    }

    const answer = await this.executeAndPersistQuestion({
      workspaceId: conv.workspaceId,
      knowledgeBaseIds: targetKbs,
      question: parsed.data.question,
      resolvedQuery: resolved.resolvedQuery,
      clarificationPrompt: null,
      conversationId: id,
      userId: identity.userId,
      aclRevision: 1,
      diagnosticLogging: false,
    });

    // Yellow/red answers keep content strictly null/empty explanation without inventing claims (§3.1.1)
    const content = answer.status === 'green' ? (answer.answer ?? '') : '';
    const assistantMsg = await this.db.pool.query(
      `INSERT INTO messages (conversation_id, role, content, resolved_query, decision_id, request_id, output_kind, status, reason, citations, calls)
       VALUES ($1, 'assistant', $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb)
       RETURNING id, role, content, resolved_query AS "resolvedQuery", decision_id AS "decisionId", request_id AS "requestId",
                 output_kind AS "outputKind", status, reason, citations, calls, created_at AS "createdAt"`,
      [
        id,
        content,
        resolved.resolvedQuery,
        (answer as { decisionId?: string }).decisionId ?? null,
        answer.requestId,
        answer.outputKind,
        answer.status,
        answer.reason,
        JSON.stringify(answer.citations),
        JSON.stringify(answer.calls ?? {}),
      ],
    );
    await this.db.pool.query('UPDATE conversations SET updated_at = now() WHERE id = $1', [id]);
    return { userMessage: userMsg.rows[0], assistantMessage: assistantMsg.rows[0], answer };
  }

  @Get('conversations/:id/events')
  async streamConversationEvents(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('lastSeq') lastSeqRaw: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const identity = await this.auth.requireIdentity(req);
    const conv = await this.getConversation(id, req);
    const lastSeq = Number(req.headers['last-event-id'] ?? lastSeqRaw ?? 0) || 0;
    await streamSseChannel(this.db, `conversation:${id}`, lastSeq, res, async () => {
      try {
        await this.auth.requireWorkspaceRole(identity, conv.workspaceId, 'viewer');
        return true;
      } catch {
        return false;
      }
    });
  }

  @Post('conversations/:id/exports')
  async exportConversation(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const conv = await this.getConversation(id, req);
    const parsed = z.object({ format: z.enum(['markdown', 'json']).default('markdown') }).safeParse(body);
    const format = parsed.success ? parsed.data.format : 'markdown';
    const msgs = await this.db.pool.query(
      'SELECT role, content, status, reason, citations, created_at AS "createdAt" FROM messages WHERE conversation_id = $1 ORDER BY created_at ASC',
      [id],
    );
    if (format === 'json') {
      return {
        format: 'json',
        title: conv.title,
        exportedAt: new Date().toISOString(),
        messages: msgs.rows,
      };
    }
    const md = [
      `# ${conv.title}`,
      '',
      ...msgs.rows.map((m) => {
        const who = m.role === 'user' ? '**用户**' : `**PinRAG (${m.status ?? 'n/a'}/${m.reason ?? ''})**`;
        const bodyText = redactText(String(m.content || '（无确定性直答内容，请核对引用）'));
        return `### ${who}\n\n${bodyText}\n`;
      }),
    ].join('\n');
    return { format: 'markdown', title: conv.title, content: md };
  }
}
