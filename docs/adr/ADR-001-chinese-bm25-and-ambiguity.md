# ADR-001：中文 BM25 召回、统计语料与歧义截断一致性

- **状态**：已定案（2026-12-25）
- **阻塞范围**：F05、`003_bm25_and_indexes.sql`、`@pinrag/rag-core`、检索服务

## 背景

旧实现将最多 5,000 个生效切片全量拉入 Node 进程计算 BM25，`df`/`docs.length`/`avg`、BM25 `max` 归一化与 `ambiguous` 判定全部基于全量传入切片。如果简单改成 SQL `LIMIT 10` 后再在 Node 中判断歧义，排名 #11 及以后的同条件冲突切片会被静默漏掉，从而把 `yellow / AMBIGUOUS` 误判为 `green / SUPPORTED`。同时默认镜像 `pgvector/pgvector:pg16` 未内置 ParadeDB `pg_search` 扩展。

## 决策

1. **存储与分词方案（零额外 PG 扩展依赖）**：
   - 采用与 `@pinrag/rag-core` 完全一致的确定性分词器（NFKC 小写、英文/数字/连字符编码、`Han` 单字与双字二元切片）。
   - 入库时同步写入 `chunk_terms(chunk_id, version_id, kb_id, term, tf)` 与 `chunks.term_count`，在 `(term, kb_id)`、`(version_id)` 与 `(chunk_id)` 建立索引，支持 >5,000 切片无上限查询。
   - 抽象 `Bm25Backend` 接口，默认使用 `PostgresInvertedBm25`，后续可按需接入 ParadeDB `pg_search`。
2. **统计语料范围（显式快照）**：
   - `docCount`、`avgDocLen`、`df(term)` 均限定在**当前调用者获授权的生效切片范围**（`workspaceId` + `knowledgeBaseIds` + `document.enabled = true` + `version.status = 'active'` + `reviewStatus != 'rejected'` + 元数据条件）。
   - 若语料范围为单库或多库，`retrieval_runs` 与评测快照均记录 `statsScope: 'authorized_query_scope'`、`docCount` 与 `avgDocLen`，确保可解释与可复现。
3. **候选截断与归一化**：
   - 词项初筛使用 `chunk_terms` 过滤缺失数字编码词项（`missingCode`）与词项覆盖率 `< minCoverage`（默认 0.42）的切片。
   - BM25 `max` 归一化在**通过前置过滤的全量候选集**的 SQL 聚合 `MAX(bm25_raw)` 上计算，不因只取 Top-K 而改变分母。
   - SQL 仅返回 Top-K（默认候选池 50、重排前 10）给 Node 做重排与展示。
4. **独立全量冲突/歧义检查（核心防回归机制）**：
   - 在 SQL 层单独执行一条**无 LIMIT 截断**的冲突计数查询（或在 `LIMIT 2` 快速存在性检查下扫描全量授权集合）：统计所有满足 `missingCode = false`、`allRequiredMatched = true` 且 `coverage >= ambiguityCoverage`（默认 0.80）的切片总数 `conflictCount` 与除最佳切片外的冲突样例 ID。
   - 只要 `conflictCount > 1`（哪怕第二个冲突切片在原始融合排序中位于 #11 或 #5000），门控强制判定 `yellow / AMBIGUOUS`、`answer: null`、`generationCalled: false`。

## 备选方案对比

- **ParadeDB `pg_search`**：原生 BM25 性能优越，但需更换基础 Postgres 镜像并维护中文分词字典与外部扩展升级，增加基础 2 容器离线交付门槛；作为可选高规模适配器保留。
- **PG 原生 `tsvector` + `simple`**：无原生中文分词，对连续汉字与编号匹配差；否决。

## 验证要求

- 等价性测试：对比内存 `rank()` 与倒排索引检索算法在 30 题黄金集上的分数与三态 100% 一致。
- 歧义对抗测试：构造 >5,000 切片语料，将同条件冲突切片排在 Top-10 之外，验证 `conflictCount >= 2` 强制触发 `yellow / AMBIGUOUS`。
