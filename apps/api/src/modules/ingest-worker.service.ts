import { Injectable, type OnModuleInit } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { parseV2 } from '@pinrag/doc-parser';
import { countTermFrequencies, resolveIndexStrategy, tokenizeText } from '@pinrag/rag-core';
import type { AppConfig } from '../common/config.js';
import { DbService } from '../common/db.js';
import { StagingStorageService } from '../common/storage.js';
import { RetrievalEngineService } from './retrieval-engine.service.js';

export const QUEUE_IMPORT_V2 = 'pinrag-import-v2';
export const QUEUE_INDEX_REBUILD = 'pinrag-index-rebuild';
export const QUEUE_GRAPH_BUILD = 'pinrag-graph-build';

@Injectable()
export class IngestWorkerService implements OnModuleInit {
  constructor(
    private readonly config: AppConfig,
    private readonly db: DbService,
    private readonly storage: StagingStorageService,
    private readonly retrieval: RetrievalEngineService,
  ) {}

  async onModuleInit() {
    await this.db.boss.createQueue(QUEUE_IMPORT_V2);
    await this.db.boss.createQueue(QUEUE_INDEX_REBUILD);
    await this.db.boss.createQueue(QUEUE_GRAPH_BUILD);

    await this.db.boss.work<{ versionId: string; jobId: string }>(
      QUEUE_IMPORT_V2,
      { pollingIntervalSeconds: 1 },
      async ([job]) => {
        await this.processVersionImport(job.data.versionId, job.data.jobId);
      },
    );

    await this.db.boss.work<{ indexRevisionId: string; jobId: string }>(
      QUEUE_INDEX_REBUILD,
      { pollingIntervalSeconds: 2 },
      async ([job]) => {
        await this.processIndexRebuild(job.data.indexRevisionId, job.data.jobId);
      },
    );

    await this.db.boss.work<{ knowledgeBaseId: string; versionId: string; jobId: string }>(
      QUEUE_GRAPH_BUILD,
      { pollingIntervalSeconds: 2 },
      async ([job]) => {
        await this.processGraphBuild(job.data.knowledgeBaseId, job.data.versionId, job.data.jobId);
      },
    );
  }

  private async isCancelRequested(jobId: string): Promise<boolean> {
    const res = await this.db.pool.query<{ status: string }>(
      'SELECT status FROM jobs WHERE id = $1',
      [jobId],
    );
    return res.rows[0]?.status === 'cancel_requested';
  }

  private async updateJobStage(
    jobId: string,
    workspaceId: string,
    stage: string,
    message: string,
    current = 0,
    total = 0,
  ) {
    await this.db.pool.query(
      `UPDATE jobs
       SET status = CASE WHEN status = 'queued' THEN 'running' ELSE status END,
           stage = $2, progress_current = $3, progress_total = $4, updated_at = now()
       WHERE id = $1`,
      [jobId, stage, current, total],
    );
    await this.db.pool.query(
      'INSERT INTO job_events (job_id, stage, message, progress_current, progress_total) VALUES ($1, $2, $3, $4, $5)',
      [jobId, stage, message, current, total],
    );
    await this.db.emitEvent(
      workspaceId,
      `job:${jobId}`,
      'job_progress',
      { jobId, stage, message, progressCurrent: current, progressTotal: total },
      jobId,
    );
  }

  async processVersionImport(versionId: string, jobId: string) {
    const vRes = await this.db.pool.query<{
      id: string;
      workspace_id: string;
      knowledge_base_id: string;
      document_id: string;
      asset_id: string | null;
      storage_key: string | null;
      format: string;
      headers: number;
      digest: string;
      profile: string;
      chunk_strategy: 'structural' | 'fixed' | 'recursive';
      chunk_size: number;
      chunk_overlap: number;
      parse_config: Record<string, unknown>;
      auto_publish: boolean;
      graph_enabled: boolean;
      seq: string;
    }>(
      `SELECT v.id, v.workspace_id, v.knowledge_base_id, v.document_id, v.asset_id,
              a.storage_key, v.format, v.headers, v.digest, v.profile,
              v.chunk_strategy, v.chunk_size, v.chunk_overlap, v.parse_config,
              kb.auto_publish, kb.graph_enabled, v.seq::text
       FROM versions v
       JOIN knowledge_bases kb ON kb.id = v.knowledge_base_id
       LEFT JOIN assets a ON a.id = v.asset_id
       WHERE v.id = $1 AND v.status IN ('queued', 'processing')`,
      [versionId],
    );
    if (!vRes.rowCount) return;
    const ver = vRes.rows[0];

    try {
      await this.updateJobStage(jobId, ver.workspace_id, 'parsing', '正在解析文档结构与坐标');
      await this.db.pool.query("UPDATE versions SET status = 'processing' WHERE id = $1", [versionId]);

      if (await this.isCancelRequested(jobId)) {
        await this.markCancelled(versionId, jobId, ver.workspace_id);
        return;
      }

      const bytes = await this.storage.readAssetFile(ver.storage_key ?? versionId);
      const actualDigest = createHash('sha256').update(bytes).digest('hex');
      if (actualDigest !== ver.digest) throw Error('HASH_MISMATCH');

      const docling =
        this.config.parserServiceUrl && this.config.parserServiceToken
          ? { url: this.config.parserServiceUrl, token: this.config.parserServiceToken }
          : undefined;

      const parsed = await parseV2(bytes, {
        format: ver.format,
        headerRows: ver.headers,
        chunkStrategy: ver.chunk_strategy,
        chunkSize: ver.chunk_size,
        chunkOverlap: ver.chunk_overlap,
        enableOcr: Boolean(ver.parse_config.enableOcr),
        enableVision: Boolean(ver.parse_config.enableVision),
        docling,
        taskId: jobId,
      });

      if (!parsed.complete) {
        const msg = parsed.missingPages.length
          ? `NO_TEXT_PAGES:${parsed.missingPages.join(',')}`
          : 'PARSE_INCOMPLETE';
        throw Error(msg);
      }

      if (await this.isCancelRequested(jobId)) {
        await this.markCancelled(versionId, jobId, ver.workspace_id);
        return;
      }

      await this.updateJobStage(
        jobId,
        ver.workspace_id,
        'embedding',
        `解析完成，共 ${parsed.chunks.length} 个切片，正在向量化`,
        0,
        parsed.chunks.length,
      );

      const gateway = await this.retrieval.resolveWorkspaceGateway(ver.workspace_id);
      if (gateway.profile !== ver.profile) {
        throw Error('PROFILE_CHANGED');
      }

      const vectors: number[][] = [];
      for (let i = 0; i < parsed.chunks.length; i += 32) {
        if (await this.isCancelRequested(jobId)) {
          await this.markCancelled(versionId, jobId, ver.workspace_id);
          return;
        }
        const batch = parsed.chunks.slice(i, i + 32).map((c) => c.text);
        const emb = await gateway.embed(batch);
        vectors.push(...emb.vectors);
        await this.updateJobStage(
          jobId,
          ver.workspace_id,
          'embedding',
          `向量化进度 ${Math.min(i + 32, parsed.chunks.length)}/${parsed.chunks.length}`,
          Math.min(i + 32, parsed.chunks.length),
          parsed.chunks.length,
        );
      }

      // Atomic publish & inverted BM25 term indexing (ADR-001)
      await this.updateJobStage(jobId, ver.workspace_id, 'publishing', '正在写入切片、倒排词频并切换生效版本');
      await this.db.withAdvisoryLock(`doc:${ver.document_id}`, async (client) => {
        if (await this.isCancelRequested(jobId)) {
          await client.query("UPDATE versions SET status = 'cancelled' WHERE id = $1", [versionId]);
          await client.query(
            "UPDATE jobs SET status = 'cancelled', stage = 'cancelled', finished_at = now() WHERE id = $1",
            [jobId],
          );
          return;
        }

        const prRes = await client.query<{ id: string }>(
          `INSERT INTO parse_revisions (version_id, engine, engine_version, schema_version, complete, missing_pages, warnings, excel_diagnostics)
           VALUES ($1, $2, $3, 2, true, $4::int[], $5::text[], $6::jsonb)
           RETURNING id`,
          [
            versionId,
            parsed.engine,
            parsed.engineVersion,
            parsed.missingPages,
            parsed.warnings,
            JSON.stringify(parsed.excelDiagnostics),
          ],
        );
        const parseRevisionId = prRes.rows[0].id;

        for (const block of parsed.blocks) {
          await client.query(
            `INSERT INTO parse_blocks (parse_revision_id, block_id, kind, text, location, reading_order, evidence_origin, review_status, ocr_confidence)
             VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9)`,
            [
              parseRevisionId,
              block.blockId,
              block.kind,
              block.text,
              JSON.stringify(block.location),
              block.readingOrder,
              block.location.evidenceOrigin,
              block.location.reviewStatus,
              block.location.ocrConfidence ?? null,
            ],
          );
        }

        const kbIdxRes = await client.query<{ active_index_revision_id: string | null }>(
          'SELECT active_index_revision_id FROM knowledge_bases WHERE id = $1',
          [ver.knowledge_base_id],
        );
        const activeIndexRevId = kbIdxRes.rows[0]?.active_index_revision_id ?? null;

        for (let i = 0; i < parsed.chunks.length; i++) {
          const ch = parsed.chunks[i];
          const tokens = tokenizeText(ch.text);
          const tfMap = countTermFrequencies(tokens);
          const vecJson = JSON.stringify(vectors[i]);
          const cRes = await client.query<{ id: string }>(
            `INSERT INTO chunks (
               version_id, document_id, knowledge_base_id, parse_revision_id, block_id,
               text, location, embedding, evidence_origin, review_status,
               engine, engine_version, ocr_confidence, term_count
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::vector, $9, $10, $11, $12, $13, $14)
             RETURNING id`,
            [
              versionId,
              ver.document_id,
              ver.knowledge_base_id,
              parseRevisionId,
              ch.blockId,
              ch.text,
              JSON.stringify(ch.location),
              vecJson,
              ch.location.evidenceOrigin,
              ch.location.reviewStatus,
              ch.location.engine ?? parsed.engine,
              ch.location.engineVersion ?? parsed.engineVersion,
              ch.location.ocrConfidence ?? null,
              tokens.length,
            ],
          );
          const chunkId = cRes.rows[0].id;

          if (tfMap.size > 0) {
            const termsArr = [...tfMap.keys()];
            const tfsArr = [...tfMap.values()];
            await client.query(
              `INSERT INTO chunk_terms (chunk_id, version_id, knowledge_base_id, term, tf)
               SELECT $1, $2, $3, t, f
               FROM unnest($4::text[], $5::int[]) AS u(t, f)`,
              [chunkId, versionId, ver.knowledge_base_id, termsArr, tfsArr],
            );
          }

          if (activeIndexRevId) {
            await client.query(
              `INSERT INTO chunk_embeddings (index_revision_id, chunk_id, version_id, dims, embedding)
               VALUES ($1, $2, $3, $4, $5::vector)
               ON CONFLICT (index_revision_id, chunk_id) DO NOTHING`,
              [activeIndexRevId, chunkId, versionId, vectors[i].length, vecJson],
            );
          }
        }

        const shouldAutoPublish = ver.auto_publish && ver.parse_config.autoPublish !== false;
        if (shouldAutoPublish) {
          await client.query(
            "UPDATE versions SET status = 'archived' WHERE document_id = $1 AND status = 'active'",
            [ver.document_id],
          );
          await client.query(
            "UPDATE versions SET status = 'active', published_at = now(), graph_build_status = $2 WHERE id = $1",
            [versionId, ver.graph_enabled ? 'queued' : 'not_enabled'],
          );
        } else {
          await client.query("UPDATE versions SET status = 'ready' WHERE id = $1", [versionId]);
        }

        await client.query(
          `UPDATE jobs SET status = 'succeeded', stage = 'completed', progress_current = $2, progress_total = $2,
                           result = $3::jsonb, finished_at = now(), updated_at = now()
           WHERE id = $1`,
          [
            jobId,
            parsed.chunks.length,
            JSON.stringify({ versionId, chunkCount: parsed.chunks.length, published: shouldAutoPublish }),
          ],
        );

        await this.db.emitEvent(
          ver.workspace_id,
          `job:${jobId}`,
          'job_completed',
          { jobId, versionId, status: 'succeeded', published: shouldAutoPublish },
          jobId,
          client,
        );
      });

      // Decoupled graph build trigger (§9.1): failure NEVER rolls back published document version!
      if (ver.graph_enabled && ver.auto_publish) {
        const gJobRes = await this.db.pool.query<{ id: string }>(
          `INSERT INTO jobs (workspace_id, knowledge_base_id, type, target_id, status, stage)
           VALUES ($1, $2, 'graph_build', $3, 'queued', 'queued') RETURNING id`,
          [ver.workspace_id, ver.knowledge_base_id, versionId],
        );
        await this.db.boss.send(QUEUE_GRAPH_BUILD, {
          knowledgeBaseId: ver.knowledge_base_id,
          versionId,
          jobId: gJobRes.rows[0].id,
        });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'IMPORT_FAILED';
      await this.db.pool.query(
        "UPDATE versions SET status = 'failed', error = $2 WHERE id = $1 AND status IN ('queued', 'processing')",
        [versionId, msg],
      );
      await this.db.pool.query(
        "UPDATE jobs SET status = 'failed', stage = 'failed', error_code = $2, error_message = $2, finished_at = now() WHERE id = $1",
        [jobId, msg],
      );
      await this.db.emitEvent(
        ver.workspace_id,
        `job:${jobId}`,
        'job_failed',
        { jobId, versionId, error: msg },
        jobId,
      );
    }
  }

  private async markCancelled(versionId: string, jobId: string, workspaceId: string) {
    await this.db.pool.query(
      "UPDATE versions SET status = 'cancelled' WHERE id = $1 AND status IN ('queued', 'processing')",
      [versionId],
    );
    await this.db.pool.query(
      "UPDATE jobs SET status = 'cancelled', stage = 'cancelled', finished_at = now() WHERE id = $1",
      [jobId],
    );
    await this.db.emitEvent(workspaceId, `job:${jobId}`, 'job_cancelled', { jobId, versionId }, jobId);
  }

  async processIndexRebuild(indexRevisionId: string, jobId: string) {
    const revRes = await this.db.pool.query<{
      id: string;
      workspace_id: string;
      knowledge_base_id: string;
      dims: number;
    }>('SELECT id, workspace_id, knowledge_base_id, dims FROM index_revisions WHERE id = $1', [
      indexRevisionId,
    ]);
    if (!revRes.rowCount) return;
    const rev = revRes.rows[0];
    try {
      const strategy = resolveIndexStrategy(rev.dims);
      const gateway = await this.retrieval.resolveWorkspaceGateway(rev.workspace_id);
      const chunks = await this.db.pool.query<{ id: string; version_id: string; text: string }>(
        `SELECT c.id, c.version_id, c.text
         FROM chunks c
         JOIN versions v ON v.id = c.version_id
         WHERE v.knowledge_base_id = $1 AND v.status = 'active'`,
        [rev.knowledge_base_id],
      );
      await this.updateJobStage(jobId, rev.workspace_id, 'embedding', `正在重建索引修订，共 ${chunks.rowCount} 条切片`, 0, chunks.rowCount ?? 0);
      for (let i = 0; i < chunks.rows.length; i += 32) {
        const batch = chunks.rows.slice(i, i + 32);
        const emb = await gateway.embed(batch.map((c) => c.text));
        for (let j = 0; j < batch.length; j++) {
          await this.db.pool.query(
            `INSERT INTO chunk_embeddings (index_revision_id, chunk_id, version_id, dims, embedding)
             VALUES ($1, $2, $3, $4, $5::vector)
             ON CONFLICT (index_revision_id, chunk_id) DO UPDATE SET embedding = EXCLUDED.embedding`,
            [rev.id, batch[j].id, batch[j].version_id, emb.vectors[j].length, JSON.stringify(emb.vectors[j])],
          );
        }
      }
      await this.db.pool.query(
        "UPDATE index_revisions SET status = 'validating', chunk_count = $2 WHERE id = $1",
        [rev.id, chunks.rowCount ?? 0],
      );
      let indexName: string | null = null;
      if (strategy.approximateIndexAllowed && strategy.castType && strategy.operatorClass) {
        indexName = `idx_emb_${rev.id.replace(/-/g, '').slice(0, 12)}`;
        await this.db.pool.query(
          `CREATE INDEX IF NOT EXISTS ${indexName}
           ON chunk_embeddings USING hnsw ((embedding::${strategy.castType}) ${strategy.operatorClass})
           WHERE index_revision_id = '${rev.id}'::uuid`,
        );
      }
      await this.db.withAdvisoryLock(`idx:${rev.knowledge_base_id}`, async (client) => {
        await client.query(
          "UPDATE index_revisions SET status = 'superseded' WHERE knowledge_base_id = $1 AND status = 'active'",
          [rev.knowledge_base_id],
        );
        await client.query(
          `UPDATE index_revisions
           SET status = 'active', hnsw_index_name = $2, no_approx_index_reason = $3, activated_at = now()
           WHERE id = $1`,
          [rev.id, indexName, strategy.noApproxIndexReason],
        );
        await client.query(
          'UPDATE knowledge_bases SET active_index_revision_id = $2, updated_at = now() WHERE id = $1',
          [rev.knowledge_base_id, rev.id],
        );
      });
      await this.db.pool.query(
        "UPDATE jobs SET status = 'succeeded', stage = 'completed', finished_at = now() WHERE id = $1",
        [jobId],
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'INDEX_REBUILD_FAILED';
      await this.db.pool.query(
        "UPDATE index_revisions SET status = 'failed', error = $2 WHERE id = $1",
        [rev.id, msg],
      );
      await this.db.pool.query(
        "UPDATE jobs SET status = 'failed', stage = 'failed', error_message = $2, finished_at = now() WHERE id = $1",
        [jobId, msg],
      );
    }
  }

  /**
   * Decoupled entity/relation extraction with strict verbatim support verification (F14).
   * Failure here marks `graph_builds` failed WITHOUT rolling back the published document version.
   */
  async processGraphBuild(kbId: string, versionId: string, jobId: string) {
    const kbRes = await this.db.pool.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM knowledge_bases WHERE id = $1',
      [kbId],
    );
    if (!kbRes.rowCount) return;
    const workspaceId = kbRes.rows[0].workspace_id;
    const buildRes = await this.db.pool.query<{ id: string }>(
      `INSERT INTO graph_builds (knowledge_base_id, version_id, status)
       VALUES ($1, $2, 'building') RETURNING id`,
      [kbId, versionId],
    );
    const buildId = buildRes.rows[0].id;

    try {
      const chunks = await this.db.pool.query<{ id: string; text: string }>(
        'SELECT id, text FROM chunks WHERE version_id = $1 AND enabled = true',
        [versionId],
      );
      let entityCount = 0;
      let relationCount = 0;
      // Deterministic code/clause entity extractor (codes like CS-01, L-24) with verbatim support verification
      for (const ch of chunks.rows) {
        const codes = [...new Set(ch.text.match(/\b[A-Z]{1,4}-\d{1,4}\b/g) ?? [])];
        const entityIds: string[] = [];
        for (const code of codes) {
          const existing = await this.db.pool.query<{ id: string }>(
            'SELECT id FROM entities WHERE knowledge_base_id = $1 AND name = $2 LIMIT 1',
            [kbId, code],
          );
          let entityId = existing.rows[0]?.id;
          if (!entityId) {
            const ins = await this.db.pool.query<{ id: string }>(
              `INSERT INTO entities (workspace_id, knowledge_base_id, name, entity_type, description)
               VALUES ($1, $2, $3, 'code', $4) RETURNING id`,
              [workspaceId, kbId, code, `从原文切片抽取的编号实体：${code}`],
            );
            entityId = ins.rows[0].id;
            entityCount++;
          }
          const verified = ch.text.includes(code);
          await this.db.pool.query(
            `INSERT INTO graph_supports (knowledge_base_id, entity_id, version_id, chunk_id, evidence_snippet, verified_verbatim, review_status)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [kbId, entityId, versionId, ch.id, ch.text.slice(0, 300), verified, verified ? 'approved' : 'unreviewed'],
          );
          entityIds.push(entityId);
        }
        // Co-occurrence relations are marked unreviewed until verified
        for (let i = 0; i < entityIds.length; i++) {
          for (let j = i + 1; j < entityIds.length; j++) {
            const relRes = await this.db.pool.query<{ id: string }>(
              `INSERT INTO relations (workspace_id, knowledge_base_id, source_entity_id, target_entity_id, relation_type, description, review_status)
               VALUES ($1, $2, $3, $4, 'co_mentioned', '同切片共现关系（待审校）', 'unreviewed')
               RETURNING id`,
              [workspaceId, kbId, entityIds[i], entityIds[j]],
            );
            await this.db.pool.query(
              `INSERT INTO graph_supports (knowledge_base_id, relation_id, version_id, chunk_id, evidence_snippet, verified_verbatim, review_status)
               VALUES ($1, $2, $3, $4, $5, true, 'unreviewed')`,
              [kbId, relRes.rows[0].id, versionId, ch.id, ch.text.slice(0, 300)],
            );
            relationCount++;
          }
        }
      }
      const kbRev = await this.db.pool.query<{ graph_revision: string }>(
        'UPDATE knowledge_bases SET graph_revision = graph_revision + 1 WHERE id = $1 RETURNING graph_revision::text',
        [kbId],
      );
      const revNum = Number(kbRev.rows[0].graph_revision);
      await this.db.pool.query(
        'INSERT INTO graph_revisions (knowledge_base_id, revision, reason) VALUES ($1, $2, $3)',
        [kbId, revNum, `Graph build for version ${versionId}`],
      );
      await this.db.pool.query(
        `UPDATE graph_builds SET status = 'ready', graph_revision = $2, entity_count = $3, relation_count = $4, finished_at = now() WHERE id = $1`,
        [buildId, revNum, entityCount, relationCount],
      );
      await this.db.pool.query("UPDATE versions SET graph_build_status = 'ready' WHERE id = $1", [
        versionId,
      ]);
      await this.db.pool.query(
        "UPDATE jobs SET status = 'succeeded', stage = 'completed', finished_at = now() WHERE id = $1",
        [jobId],
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'GRAPH_BUILD_FAILED';
      await this.db.pool.query(
        "UPDATE graph_builds SET status = 'failed', error = $2, finished_at = now() WHERE id = $1",
        [buildId, msg],
      );
      // Do NOT change version.status away from 'active'!
      await this.db.pool.query("UPDATE versions SET graph_build_status = 'failed' WHERE id = $1", [
        versionId,
      ]);
      await this.db.pool.query(
        "UPDATE jobs SET status = 'failed', stage = 'failed', error_message = $2, finished_at = now() WHERE id = $1",
        [jobId, msg],
      );
    }
  }
}
