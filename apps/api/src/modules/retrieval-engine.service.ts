import { HttpStatus, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  AnswerV2,
  AnyLocation,
  EvidenceOrigin,
  MetadataFilterNode,
  RerankAdapterId,
  RetrievalPolicy,
  ReviewStatus,
} from '@pinrag/shared';
import {
  createRoleGateway,
  decideV2,
  extractQueryTerms,
  getRequiredTerms,
  ProviderError,
  resolveIndexStrategy,
  type CandidateV2,
  type RetrievalDiagnostics,
  type RoleGateway,
} from '@pinrag/rag-core';
import type { AppConfig } from '../common/config.js';
import { DbService } from '../common/db.js';
import { AppError } from '../common/errors.js';

/**
 * Compiles typed metadata AND/OR filter AST into parameterized PostgreSQL conditions.
 * Never interpolates user values or unvalidated field names into SQL.
 */
export function compileMetadataFilter(
  node: MetadataFilterNode | undefined,
  params: unknown[],
  alias = 'd.metadata',
): string {
  if (!node) return 'TRUE';
  if (node.kind === 'group') {
    if (!node.items.length) return 'TRUE';
    const parts = node.items.map((item) => compileMetadataFilter(item, params, alias));
    const joiner = node.logic === 'OR' ? ' OR ' : ' AND ';
    return `(${parts.join(joiner)})`;
  }
  if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(node.field)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid metadata field name', HttpStatus.BAD_REQUEST);
  }
  params.push(node.field);
  const keyExpr = `${alias} ->> $${params.length}`;

  if (node.op === 'exists') {
    return node.value === false ? `(${keyExpr} IS NULL)` : `(${keyExpr} IS NOT NULL)`;
  }
  if (node.op === 'in') {
    if (!Array.isArray(node.value)) {
      throw new AppError('VALIDATION_ERROR', 'Operator "in" expects array', HttpStatus.BAD_REQUEST);
    }
    params.push(node.value.map(String));
    return `(${keyExpr} = ANY($${params.length}::text[]))`;
  }
  if (node.op === 'contains') {
    params.push(`%${String(node.value ?? '')}%`);
    return `(${keyExpr} ILIKE $${params.length})`;
  }
  params.push(String(node.value ?? ''));
  const valParam = `$${params.length}`;
  if (node.op === 'eq') return `(${keyExpr} = ${valParam})`;
  if (node.op === 'neq') return `(${keyExpr} IS DISTINCT FROM ${valParam})`;
  // Numeric/date comparison uses safe numeric cast when value is number
  if (typeof node.value === 'number') {
    const cmp =
      node.op === 'gt' ? '>' : node.op === 'gte' ? '>=' : node.op === 'lt' ? '<' : '<=';
    return `(CASE WHEN ${keyExpr} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (${keyExpr})::double precision ${cmp} ${valParam}::double precision ELSE FALSE END)`;
  }
  const cmp = node.op === 'gt' ? '>' : node.op === 'gte' ? '>=' : node.op === 'lt' ? '<' : '<=';
  return `(${keyExpr} ${cmp} ${valParam})`;
}

@Injectable()
export class RetrievalEngineService {
  readonly defaultGateway: RoleGateway;

  constructor(
    private readonly config: AppConfig,
    private readonly db: DbService,
  ) {
    this.defaultGateway = this.buildGatewayFromEnv();
  }

  buildGatewayFromEnv(): RoleGateway {
    const env = process.env;
    const dims = Number(env.EMBEDDING_DIMS ?? 1536);
    const hasEmbed = Boolean(env.EMBEDDING_URL && env.EMBEDDING_MODEL);
    const hasRerank = Boolean(env.RERANK_URL && env.RERANK_MODEL);
    const hasLlm = Boolean(env.LLM_URL && env.LLM_MODEL);
    const adapterId = (env.RERANK_ADAPTER as RerankAdapterId | undefined) ?? 'cohere_v1';

    return createRoleGateway({
      embedding: hasEmbed
        ? { url: env.EMBEDDING_URL!, model: env.EMBEDDING_MODEL!, apiKey: env.EMBEDDING_KEY, dims }
        : undefined,
      rerank: hasRerank
        ? { url: env.RERANK_URL!, model: env.RERANK_MODEL!, apiKey: env.RERANK_KEY, adapterId }
        : undefined,
      llm: hasLlm
        ? { url: env.LLM_URL!, model: env.LLM_MODEL!, apiKey: env.LLM_KEY }
        : undefined,
      urlPolicy: {
        allowedPrivateHosts: this.config.allowedPrivateModelHosts,
        allowHttpForAllowlisted: this.config.allowedPrivateModelHosts.length > 0,
        blockCloudMetadata: true,
      },
    });
  }

  async resolveWorkspaceGateway(workspaceId: string): Promise<RoleGateway> {
    const res = await this.db.pool.query<{
      role: string;
      endpoint_url: string | null;
      model_name: string;
      dims: number | null;
      adapter_id: string | null;
      params: Record<string, unknown>;
      ciphertext: string | null;
      key_version: number | null;
    }>(
      `SELECT mc.role, mc.endpoint_url, mc.model_name, mc.dims, mc.adapter_id, mc.params,
              sr.ciphertext, sr.key_version
       FROM model_configs mc
       LEFT JOIN secret_refs sr ON sr.id = mc.secret_ref_id AND sr.revoked_at IS NULL
       WHERE mc.workspace_id = $1 AND mc.active = true`,
      [workspaceId],
    );
    if (!res.rowCount) return this.defaultGateway;

    const byRole = new Map<string, typeof res.rows[number]>();
    for (const r of res.rows) byRole.set(r.role, r);

    const toEndpoint = (r?: typeof res.rows[number]) => {
      if (!r || !r.endpoint_url) return undefined;
      const apiKey =
        r.ciphertext && r.key_version
          ? this.config.vault.decrypt(r.ciphertext, r.key_version)
          : undefined;
      return {
        url: r.endpoint_url,
        model: r.model_name,
        apiKey,
        dims: r.dims ?? undefined,
        adapterId: (r.adapter_id as RerankAdapterId | undefined) ?? 'cohere_v1',
        timeoutMs: typeof r.params.timeoutMs === 'number' ? r.params.timeoutMs : 20_000,
        maxRetries: typeof r.params.maxRetries === 'number' ? r.params.maxRetries : 1,
      };
    };

    const env = process.env;
    const hasCustomEmbed = byRole.has('embedding');
    const embedCfg = hasCustomEmbed
      ? toEndpoint(byRole.get('embedding'))
      : env.EMBEDDING_URL && env.EMBEDDING_MODEL
        ? {
            url: env.EMBEDDING_URL,
            model: env.EMBEDDING_MODEL,
            apiKey: env.EMBEDDING_KEY,
            dims: Number(env.EMBEDDING_DIMS ?? 1536),
          }
        : undefined;

    return createRoleGateway({
      embedding: embedCfg,
      rerank: toEndpoint(byRole.get('rerank')),
      llm: toEndpoint(byRole.get('llm')),
      queryRewrite: toEndpoint(byRole.get('query_rewrite')),
      entityExtract: toEndpoint(byRole.get('entity_extract')),
      vision: toEndpoint(byRole.get('vision')),
      urlPolicy: {
        allowedPrivateHosts: this.config.allowedPrivateModelHosts,
        allowHttpForAllowlisted: this.config.allowedPrivateModelHosts.length > 0,
        blockCloudMetadata: true,
      },
    });
  }

  /**
   * Executes PostgreSQL-backed Chinese BM25 (ADR-001) + pgvector similarity (ADR-002)
   * + unbounded SQL ambiguity check beyond Top-K + optional graph-linked chunk recall.
   */
  async retrieveAndDecide(params: {
    workspaceId: string;
    knowledgeBaseIds: string[];
    question: string;
    policy?: Partial<RetrievalPolicy>;
    metadataFilter?: MetadataFilterNode;
    documentIds?: string[];
    skipGeneration?: boolean;
    gateway?: RoleGateway;
    aclRevision?: number;
  }): Promise<{
    diagnostics: RetrievalDiagnostics;
    answer: AnswerV2;
    indexRevisionId: string | null;
    annotationRevision: number;
    metadataRevision: number;
    graphRevision: number;
  }> {
    const started = Date.now();
    const requestId = randomUUID();
    const gateway = params.gateway ?? (await this.resolveWorkspaceGateway(params.workspaceId));

    if (!params.knowledgeBaseIds.length) {
      const empty = await decideV2(params.question, [], { policy: params.policy, skipGeneration: true });
      return {
        diagnostics: empty,
        answer: {
          requestId,
          outputKind: 'gated_qa',
          status: 'red',
          reason: 'NO_EVIDENCE',
          answer: null,
          citations: [],
          generationCalled: false,
        },
        indexRevisionId: null,
        annotationRevision: 0,
        metadataRevision: 0,
        graphRevision: 0,
      };
    }

    const mode = params.policy?.mode ?? 'hybrid';
    const candidatePool = Math.min(Math.max(params.policy?.candidatePool ?? 50, 10), 500);
    const minCoverage = params.policy?.minCoverage ?? 0.42;
    const strongCoverage = params.policy?.strongCoverage ?? 0.8;

    // Fetch KB revision snapshots for immutable audit/eval tracking
    const kbMeta = await this.db.pool.query<{
      annotation_revision: string;
      metadata_revision: string;
      graph_revision: string;
      active_index_revision_id: string | null;
    }>(
      `SELECT COALESCE(max(annotation_revision), 0)::text AS annotation_revision,
              COALESCE(max(metadata_revision), 0)::text AS metadata_revision,
              COALESCE(max(graph_revision), 0)::text AS graph_revision,
              (array_agg(active_index_revision_id) FILTER (WHERE active_index_revision_id IS NOT NULL))[1] AS active_index_revision_id
       FROM knowledge_bases
       WHERE id = ANY($1::uuid[])`,
      [params.knowledgeBaseIds],
    );
    const meta = kbMeta.rows[0];
    const indexRevisionId = meta?.active_index_revision_id ?? null;

    // Check active index revision dimensions to prevent PROFILE_MISMATCH (ADR-002)
    if (indexRevisionId) {
      const idxCheck = await this.db.pool.query<{ profile: string; dims: number }>(
        'SELECT profile, dims FROM index_revisions WHERE id = $1',
        [indexRevisionId],
      );
      if (
        idxCheck.rowCount &&
        (idxCheck.rows[0].profile !== gateway.profile ||
          idxCheck.rows[0].dims !== gateway.embeddingDims)
      ) {
        throw new AppError(
          'PROFILE_MISMATCH',
          'Embedding profile or dimensions differ from active index revision; rebuild index first',
          HttpStatus.CONFLICT,
        );
      }
    }

    let queryVector: number[] = [];
    let embeddingCalled = false;
    try {
      const emb = await gateway.embed([params.question]);
      queryVector = emb.vectors[0];
      embeddingCalled = true;
    } catch (e) {
      if (e instanceof ProviderError) {
        throw new AppError('PROVIDER_ERROR', `Embedding provider failed: ${e.message}`, HttpStatus.SERVICE_UNAVAILABLE, true);
      }
      throw e;
    }

    const terms = extractQueryTerms(params.question);
    const required = getRequiredTerms(terms);
    const codeTerms = required.filter((t) => /\d/.test(t));

    // Build authorization + active-version + metadata filter clause
    const sqlParams: unknown[] = [params.knowledgeBaseIds];
    let scopeWhere = `
      v.knowledge_base_id = ANY($1::uuid[])
      AND v.status = 'active'
      AND d.enabled = true
      AND NOT d.archived
      AND c.enabled = true
      AND c.review_status <> 'rejected'
    `;
    if (params.documentIds?.length) {
      sqlParams.push(params.documentIds);
      scopeWhere += ` AND d.id = ANY($${sqlParams.length}::uuid[])`;
    }
    if (params.metadataFilter) {
      scopeWhere += ` AND ${compileMetadataFilter(params.metadataFilter, sqlParams)}`;
    }

    // Optional graph-linked chunk IDs (F14)
    let graphChunkIds: string[] = [];
    if ((mode === 'graph' || mode === 'hybrid_graph') && terms.length) {
      const gRes = await this.db.pool.query<{ chunk_id: string }>(
        `SELECT DISTINCT gs.chunk_id
         FROM graph_supports gs
         JOIN entities e ON (e.id = gs.entity_id OR e.id IN (
           SELECT r.source_entity_id FROM relations r WHERE r.id = gs.relation_id
           UNION
           SELECT r.target_entity_id FROM relations r WHERE r.id = gs.relation_id
         ))
         JOIN versions v ON v.id = gs.version_id AND v.status = 'active'
         WHERE gs.knowledge_base_id = ANY($1::uuid[])
           AND gs.review_status <> 'rejected'
           AND (lower(e.name) = ANY($2::text[]) OR EXISTS (
             SELECT 1 FROM entity_aliases ea WHERE ea.entity_id = e.id AND lower(ea.alias) = ANY($2::text[])
           ))`,
        [params.knowledgeBaseIds, terms],
      );
      graphChunkIds = gRes.rows.map((r) => r.chunk_id);
    }

    // 1) Corpus statistics over the exact authorized scope (ADR-001)
    const corpusStatsRes = await this.db.pool.query<{ doc_count: string; avg_len: string }>(
      `SELECT count(*)::text AS doc_count, COALESCE(avg(NULLIF(c.term_count, 0)), 1)::text AS avg_len
       FROM chunks c
       JOIN versions v ON v.id = c.version_id
       JOIN documents d ON d.id = v.document_id
       WHERE ${scopeWhere}`,
      sqlParams,
    );
    const corpusDocCount = Number(corpusStatsRes.rows[0]?.doc_count ?? 0);
    const avgDocLength = Number(corpusStatsRes.rows[0]?.avg_len ?? 1) || 1;

    // 2) Vector similarity expression using ADR-002 revision-isolated table when available
    const vecParamIdx = sqlParams.length + 1;
    const profParamIdx = sqlParams.length + 2;
    sqlParams.push(JSON.stringify(queryVector), gateway.profile);

    // 3) Check whether `chunk_terms` has been populated for this scope;
    //    compute candidate pool via BM25 inverted SQL + unbounded conflict count (ADR-001!)
    const termsParamIdx = sqlParams.length + 1;
    const reqParamIdx = sqlParams.length + 2;
    const codeParamIdx = sqlParams.length + 3;
    sqlParams.push(terms, required, codeTerms);

    const hasTermsCheck = await this.db.pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM chunk_terms WHERE knowledge_base_id = ANY($1::uuid[]) LIMIT 1
       ) AS exists`,
      [params.knowledgeBaseIds],
    );

    let candidates: CandidateV2[] = [];
    let externalAmbiguity: { conflictCount: number; conflictIds: string[] } | undefined;
    let bm25Max: number | undefined;

    if (hasTermsCheck.rows[0]?.exists && terms.length > 0 && mode !== 'vector') {
      // Unbounded conflict check across ALL matching active chunks (no Top-K truncation!)
      const conflictRes = await this.db.pool.query<{ chunk_id: string }>(
        `WITH matched AS (
           SELECT ct.chunk_id,
                  count(DISTINCT ct.term) AS matched_count,
                  count(DISTINCT ct.term) FILTER (WHERE ct.term = ANY($${reqParamIdx}::text[])) AS req_matched,
                  count(DISTINCT ct.term) FILTER (WHERE ct.term = ANY($${codeParamIdx}::text[])) AS code_matched
           FROM chunk_terms ct
           JOIN chunks c ON c.id = ct.chunk_id
           JOIN versions v ON v.id = c.version_id
           JOIN documents d ON d.id = v.document_id
           WHERE ${scopeWhere}
             AND ct.term = ANY($${termsParamIdx}::text[])
           GROUP BY ct.chunk_id
         )
         SELECT chunk_id
         FROM matched
         WHERE code_matched = cardinality($${codeParamIdx}::text[])
           AND req_matched = cardinality($${reqParamIdx}::text[])
           AND (matched_count::double precision / GREATEST(cardinality($${termsParamIdx}::text[]), 1)) >= ${strongCoverage}`,
        sqlParams,
      );
      externalAmbiguity = {
        conflictCount: conflictRes.rowCount ?? 0,
        conflictIds: conflictRes.rows.map((r) => r.chunk_id).slice(0, 25),
      };

      // Ranked SQL BM25 pool (using full-scope MAX normalization)
      const graphFilter =
        mode === 'graph' && graphChunkIds.length > 0
          ? ` AND c.id = ANY($${sqlParams.push(graphChunkIds)}::uuid[])`
          : '';
      const embJoin = indexRevisionId
        ? `LEFT JOIN chunk_embeddings ce ON ce.chunk_id = c.id AND ce.index_revision_id = '${indexRevisionId}'::uuid`
        : '';
      const simExpr = indexRevisionId
        ? `CASE WHEN ce.embedding IS NOT NULL THEN 1 - (ce.embedding <=> $${vecParamIdx}::vector) ELSE 0 END`
        : `CASE WHEN v.profile = $${profParamIdx} THEN 1 - (c.embedding <=> $${vecParamIdx}::vector) ELSE 0 END`;

      const sqlRes = await this.db.pool.query<{
        id: string;
        document_id: string;
        display_name: string;
        legacy_key: string | null;
        version_id: string;
        knowledge_base_id: string;
        text: string;
        location: AnyLocation;
        similarity: number;
        bm25_raw: number;
        bm25_max: number;
        evidence_origin: EvidenceOrigin;
        review_status: ReviewStatus;
        engine: string;
        engine_version: string;
        ocr_confidence: number | null;
        crop_asset_id: string | null;
        verifier: string | null;
      }>(
        `WITH df AS (
           SELECT ct.term, count(DISTINCT ct.chunk_id)::double precision AS n
           FROM chunk_terms ct
           JOIN chunks c ON c.id = ct.chunk_id
           JOIN versions v ON v.id = c.version_id
           JOIN documents d ON d.id = v.document_id
           WHERE ${scopeWhere} AND ct.term = ANY($${termsParamIdx}::text[])
           GROUP BY ct.term
         ),
         scored AS (
           SELECT ct.chunk_id,
                  sum(
                    ln(1 + (${corpusDocCount} - df.n + 0.5) / (df.n + 0.5)) *
                    (ct.tf * 2.2) / (ct.tf + 1.2 * (0.25 + 0.75 * GREATEST(c.term_count, 1) / ${avgDocLength}))
                  ) AS bm25_raw,
                  count(DISTINCT ct.term)::double precision / GREATEST(cardinality($${termsParamIdx}::text[]), 1) AS coverage,
                  count(DISTINCT ct.term) FILTER (WHERE ct.term = ANY($${codeParamIdx}::text[])) AS code_matched
           FROM chunk_terms ct
           JOIN df ON df.term = ct.term
           JOIN chunks c ON c.id = ct.chunk_id
           JOIN versions v ON v.id = c.version_id
           JOIN documents d ON d.id = v.document_id
           WHERE ${scopeWhere} AND ct.term = ANY($${termsParamIdx}::text[]) ${graphFilter}
           GROUP BY ct.chunk_id, c.term_count
           HAVING count(DISTINCT ct.term) FILTER (WHERE ct.term = ANY($${codeParamIdx}::text[])) = cardinality($${codeParamIdx}::text[])
              AND count(DISTINCT ct.term)::double precision / GREATEST(cardinality($${termsParamIdx}::text[]), 1) >= ${minCoverage}
         ),
         norm AS (
           SELECT *, max(bm25_raw) OVER () AS bm25_max FROM scored
         )
         SELECT c.id, v.document_id, COALESCE(d.display_name, v.key) AS display_name,
                v.key AS legacy_key, v.id AS version_id, v.knowledge_base_id,
                c.text, c.location, (${simExpr})::double precision AS similarity,
                n.bm25_raw::double precision, GREATEST(n.bm25_max, 1)::double precision AS bm25_max,
                c.evidence_origin, c.review_status, c.engine, c.engine_version,
                c.ocr_confidence, c.crop_asset_id, c.verifier
         FROM norm n
         JOIN chunks c ON c.id = n.chunk_id
         JOIN versions v ON v.id = c.version_id
         JOIN documents d ON d.id = v.document_id
         ${embJoin}
         ORDER BY (0.6 * n.bm25_raw / GREATEST(n.bm25_max, 1) + 0.4 * GREATEST(0, ${simExpr})) DESC, c.id ASC
         LIMIT ${candidatePool}`,
        sqlParams,
      );
      bm25Max = sqlRes.rows[0]?.bm25_max;
      candidates = sqlRes.rows.map((r) => ({
        id: r.id,
        documentId: r.document_id,
        displayName: r.display_name,
        key: r.legacy_key ?? undefined,
        versionId: r.version_id,
        knowledgeBaseId: r.knowledge_base_id,
        text: r.text,
        location: r.location,
        similarity: Number(r.similarity ?? 0),
        bm25Raw: Number(r.bm25_raw),
        evidenceOrigin: r.evidence_origin,
        reviewStatus: r.review_status,
        engine: r.engine,
        engineVersion: r.engine_version,
        ocrConfidence: r.ocr_confidence,
        cropAssetId: r.crop_asset_id,
        verifier: r.verifier,
      }));
    } else {
      // Fallback for legacy unindexed rows or pure vector mode
      const baseParams = sqlParams.slice(0, vecParamIdx + 1);
      const qRes = await this.db.pool.query<{
        id: string;
        document_id: string;
        display_name: string;
        legacy_key: string | null;
        version_id: string;
        knowledge_base_id: string;
        text: string;
        location: AnyLocation;
        similarity: number;
        profile: string;
        evidence_origin: EvidenceOrigin;
        review_status: ReviewStatus;
        engine: string;
        engine_version: string;
        ocr_confidence: number | null;
        crop_asset_id: string | null;
        verifier: string | null;
      }>(
        `SELECT c.id, v.document_id, COALESCE(d.display_name, v.key) AS display_name,
                v.key AS legacy_key, v.id AS version_id, v.knowledge_base_id,
                c.text, c.location, v.profile,
                CASE WHEN v.profile = $${profParamIdx} THEN 1 - (c.embedding <=> $${vecParamIdx}::vector) ELSE 0 END AS similarity,
                c.evidence_origin, c.review_status, c.engine, c.engine_version,
                c.ocr_confidence, c.crop_asset_id, c.verifier
         FROM chunks c
         JOIN versions v ON v.id = c.version_id
         JOIN documents d ON d.id = v.document_id
         WHERE ${scopeWhere}
         ORDER BY similarity DESC
         LIMIT 5000`,
        baseParams,
      );
      if (qRes.rows.some((r) => r.profile !== gateway.profile)) {
        throw new AppError(
          'PROFILE_MISMATCH',
          'Re-import documents or rebuild index after changing embedding profile',
          HttpStatus.CONFLICT,
        );
      }
      candidates = qRes.rows.map((r) => ({
        id: r.id,
        documentId: r.document_id,
        displayName: r.display_name,
        key: r.legacy_key ?? undefined,
        versionId: r.version_id,
        knowledgeBaseId: r.knowledge_base_id,
        text: r.text,
        location: r.location,
        similarity: Number(r.similarity ?? 0),
        evidenceOrigin: r.evidence_origin,
        reviewStatus: r.review_status,
        engine: r.engine,
        engineVersion: r.engine_version,
        ocrConfidence: r.ocr_confidence,
        cropAssetId: r.crop_asset_id,
        verifier: r.verifier,
      }));
    }

    let diagnostics: RetrievalDiagnostics;
    try {
      diagnostics = await decideV2(params.question, candidates, {
        policy: params.policy,
        rerank: gateway.rerank
          ? async (q, texts) => (await gateway.rerank!(q, texts)).scores
          : undefined,
        generate: gateway.generate
          ? async (q, text) => (await gateway.generate!(q, text)).text
          : undefined,
        skipGeneration: params.skipGeneration,
        externalBm25Stats: hasTermsCheck.rows[0]?.exists
          ? { docCount: corpusDocCount, avgDocLength, bm25Max }
          : undefined,
        externalAmbiguity,
        statsScope: 'authorized_query_scope',
      });
    } catch (e) {
      if (e instanceof ProviderError) {
        throw new AppError('PROVIDER_ERROR', `Model provider failed: ${e.message}`, HttpStatus.SERVICE_UNAVAILABLE, true);
      }
      throw e;
    }

    const answer: AnswerV2 = {
      requestId,
      outputKind: 'gated_qa',
      status: diagnostics.gate.status,
      reason: diagnostics.gate.reason,
      answer: diagnostics.gate.answer,
      citations: diagnostics.citations,
      generationCalled: diagnostics.gate.generationCalled,
      calls: {
        queryRewriteCalled: false,
        embeddingCalled,
        rerankCalled: diagnostics.gate.rerankCalled,
        generationCalled: diagnostics.gate.generationCalled,
        inputTokens: null,
        outputTokens: null,
        estimatedCostUsd: null,
        costIsEstimate: false,
        durationMs: Date.now() - started,
      },
      snapshot: {
        indexRevisionId,
        policyRevisionId: null,
        annotationRevision: Number(meta?.annotation_revision ?? 0),
        metadataRevision: Number(meta?.metadata_revision ?? 0),
        graphRevision: Number(meta?.graph_revision ?? 0),
        aclRevision: params.aclRevision ?? 0,
        statsScope: 'authorized_query_scope',
        corpusDocCount,
        ambiguityConflictCount: diagnostics.ambiguityCheck.unboundedConflictCount,
      },
    };

    return {
      diagnostics,
      answer,
      indexRevisionId,
      annotationRevision: Number(meta?.annotation_revision ?? 0),
      metadataRevision: Number(meta?.metadata_revision ?? 0),
      graphRevision: Number(meta?.graph_revision ?? 0),
    };
  }

  getIndexStrategyPreview(dims: number) {
    return resolveIndexStrategy(dims);
  }
}
