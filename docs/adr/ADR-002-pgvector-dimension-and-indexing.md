# ADR-002：pgvector 维度隔离与近似索引策略

- **状态**：已定案（2026-12-25）
- **阻塞范围**：F09、`003_bm25_and_indexes.sql`、索引重建服务

## 背景

旧表 `chunks.embedding` 为无维度 `vector NOT NULL`，直接建 HNSW/IVFFlat 会因维度不一而失败，且 `EMBEDDING_DIMS` 允许 1—4,096。根据 pgvector 官方限制：
- `vector` 近似索引（HNSW / IVFFlat）上限为 **2,000 维**；
- `halfvec` 近似索引上限为 **4,000 维**；
- 超过 4,000 维（如 4,096）无法创建 HNSW/IVFFlat 近似索引。

## 决策

1. **按 `index_revision` 隔离**：
   - 新增 `index_revisions(id, workspace_id, knowledge_base_id, profile, provider, model, dims, index_strategy, hnsw_index_name, status, doc_count, chunk_count, error, no_approx_index_reason, created_at, activated_at)`。
   - 新增 `chunk_embeddings(chunk_id, version_id, index_revision_id, dims, embedding vector)`，主键 `(index_revision_id, chunk_id)`。
   - 所有在线检索严格绑定单一 `index_revision_id` + `dims`，查询向量维度不匹配立即返回 `409 PROFILE_MISMATCH`。
2. **维度与索引分层策略（`resolveIndexStrategy(dims)`）**：
   - `1 <= dims <= 2000`：`hnsw_vector` —— 创建部分表达式索引：
     `CREATE INDEX CONCURRENTLY idx_emb_<shortId> ON chunk_embeddings USING hnsw ((embedding::vector(<dims>)) vector_cosine_ops) WHERE index_revision_id = '<id>'`
   - `2001 <= dims <= 4000`：`hnsw_halfvec` —— 创建部分表达式索引：
     `CREATE INDEX CONCURRENTLY idx_emb_<shortId> ON chunk_embeddings USING hnsw ((embedding::halfvec(<dims>)) halfvec_cosine_ops) WHERE index_revision_id = '<id>'`
   - `4001 <= dims <= 4096`：`exact_scan` —— **显式不创建近似索引**，记录 `no_approx_index_reason = 'EXCEEDS_PGVECTOR_HALFVEC_4000_CAP'`，并在 `/v2/system/capabilities` 与管理 UI 中告警提示容量与延迟影响。严禁静默截断向量或伪造已建索引。
   - `dims < 1` 或 `dims > 4096`：参数校验拒绝。
3. **零停机原子重建**：
   - 更换模型/维度时新建 `index_revision`（`building`），后台分批向量化写入新行，校验 `chunk_count` 与无维度漂移后标记 `validating` → 事务内切换 `knowledge_bases.active_index_revision_id` 并将旧修订标 `superseded`。构建期间旧修订继续服务问答。

## 权衡

- 相比按维度动态建物理分表，统一 `chunk_embeddings` + `WHERE index_revision_id` 部分表达式索引避免 ORM/SQL 动态拼接表名与复杂外键迁移；删除废弃索引修订时按 `DROP INDEX` + 分批 `DELETE` 即可回收空间。
- 实测性能与 4,096 维 `exact_scan` 尾延迟退化点须在 PostgreSQL 16 环境中通过压测脚本复核。
