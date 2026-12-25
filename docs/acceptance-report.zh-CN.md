# PinRAG 全功能执行与验收报告（诚实基线）

- **执行日期**：2026-12-25
- **对照规格**：[web-workbench-execution.zh-CN.md](web-workbench-execution.zh-CN.md)（F01—F17、ADR-000—ADR-004）
- **当前环境约束**：本机为 Windows，运行时为 Node.js `v22.16.0`（项目 `engines` 目标为 Node 24.x），**未安装 Docker / PostgreSQL / Python**，亦无真实外部模型密钥、飞书测试租户或 Docling 权重环境。
- **总体完工判定**：**代码、契约、迁移、前后端页面、配套微服务及离线自动化测试均已落地并通过本地验证；因 Docker、PostgreSQL 16 + pgvector、真实供应商、飞书租户与 Docling/沙箱容器运行时未在本机实测，按规格 §1 与 §14.3 约定，暂不声明“全量交付验收已完成”。**

## 1. ADR 闭合状态

| ADR | 文档 | 状态 |
| --- | --- | --- |
| ADR-000 | [ADR-000-scope-and-compatibility.md](adr/ADR-000-scope-and-compatibility.md) | 已定案并同步 `PROJECT_PLAN.zh-CN.md` / `README.zh-CN.md` |
| ADR-001 | [ADR-001-chinese-bm25-and-ambiguity.md](adr/ADR-001-chinese-bm25-and-ambiguity.md) | 已定案并实现倒排表 `chunk_terms` + 无截断冲突检查（本地 5,050 切片对抗测试通过；待 PG16 实库验证 SQL 计划） |
| ADR-002 | [ADR-002-pgvector-dimension-and-indexing.md](adr/ADR-002-pgvector-dimension-and-indexing.md) | 已定案并实现 `index_revisions`、`chunk_embeddings` 与 2000/4000 维分层策略（本地单测通过；待 PG16 pgvector 实库建索引验证） |
| ADR-003 | [ADR-003-plugin-sandbox-executor.md](adr/ADR-003-plugin-sandbox-executor.md) | 已定案并实现 `services/plugin-sandbox`（无 `docker.sock`、只读/非 root Compose profile；待 Linux 容器逃逸实测） |
| ADR-004 | [ADR-004-docling-ocr-protocol-and-licenses.md](adr/ADR-004-docling-ocr-protocol-and-licenses.md) | 已定案并实现 `services/parser-service` 与 Node 客户端协议 + `LICENSES.md`（待 Python/Docling 镜像实跑） |

## 2. 本地已验证命令与结果

| 命令 / 检查 | 结果 | 关键证据 |
| --- | --- | --- |
| `tsc -b`（7 个后端与共享包） | **PASS (`0`)** | `packages/{shared,doc-parser,rag-core,eval-engine,workflow-engine,plugin-sdk}`、`apps/api` 全量严格模式编译通过 |
| `services/plugin-sandbox` `tsc` | **PASS (`0`)** | `services/plugin-sandbox/dist/server.js` 编译通过 |
| `vue-tsc --noEmit`（`apps/web`） | **PASS (`0`)** | 17 路由 + `/p/:token` + `/embed/:token` + Pinia + Vue Router + Sigma.js + Vue Flow 全部零类型错误 |
| `vite build`（`apps/web`） | **PASS (`0`)** | 4,107 modules 构建成功，产出 `apps/web/dist/index.html` |
| `node --test tests/*.test.mjs` | **PASS (`30/30`)** | 含 PDF Windows `standardFontDataUrl` 修复、>5,000 切片歧义对抗、v2→v1 降级、未复核 VLM 禁标绿、SSRF/私网 HTTP 白名单、Rerank 异构适配、工作流防绕过门控与 `uncertain` 台账、插件契约测试 |
| `vitest run`（`apps/web`） | **PASS (`3/3`)** | F02 向量模式显示、零分母指标安全格式、错误码中文指导 |
| `node scripts/benchmark.mjs` | **PASS (`0`)** | 24.8 ms；BM25 / Hash / Hybrid 的 Recall@1 与 Recall@3 均为 `18/18` |
| 静态安全扫描 | **PASS** | `deploy/docker-compose.yml` 零 `docker.sock` 挂载；前端无硬编码 `API_TOKEN` 注入；Markdown 渲染均经 `DOMPurify.sanitize` |

## 3. F01—F17 实现与验证矩阵

| 编号 | 代码落点（核心） | 本地自动化 | 待实库/外部环境验证项 |
| --- | --- | --- | --- |
| F01 | `packages/shared/src/v2.ts`、`apps/api/src/modules/documents.controller.ts` | PASS（中文/长名/Emoji 编解码） | 实库 multipart 上传与历史 `knowledge-document` 拆分演练 |
| F02 | `packages/shared/src/v2.ts`、`apps/web/src/utils/format.ts`、`AssistantPanel.vue` | PASS（Node + Vitest） | 联调真实远程向量服务展示 |
| F03 | `DocumentDetailView.vue`、`documents.controller.ts`（Range & `410`） | PASS（DOCX 段落兼容、diff） | 真实浏览器 PDF/Range 预览联调 |
| F04 | `ImportWizardView.vue`、`storage.ts`、`ingest-worker.service.ts` | PASS（1—8 行表头/Excel 诊断） | 模拟 DB 回滚孤儿清理与重启恢复 |
| F05 | `retrieval-v2.ts`、`retrieval-engine.service.ts`、`RetrievalTestView.vue` | PASS（5,050 切片歧义对抗） | PG16 `chunk_terms` 实库等价性与性能 |
| F06 | `documents.controller.ts`（publish/rollback/diff）、`ingest-worker.service.ts` | PASS（结构 diff） | 并发发布竞态与图谱失败解耦实库测试 |
| F07 | `qa.controller.ts`、`stores/chat.ts`、`ChatView.vue` | PASS（多轮指代消歧） | SSE 断线重连 `lastSeq` 实库验证 |
| F08 | `packages/eval-engine/src/v2.ts`、`eval-obs.controller.ts`、`EvaluationsView.vue` | PASS（30 题迁移/CSV/失效/ACL 不可比） | 实库 30 题与自定义题集异步重跑 |
| F09 | `gateway.ts`、`rerank-adapters.ts`、`url-security.ts`、`SettingsView.vue` | PASS（维度策略/SSRF/Rerank 拒收） | 至少一套真实远程模型与 Ollama 内网 HTTP 联调 |
| F10 | `002_v2_foundation.sql`、`auth-context.ts`、`auth.controller.ts` | PASS（RBAC 层级单测） | 两空间两库四角色实库越权回归与 HTTPS Cookie 校验 |
| F11 | `eval-obs.controller.ts`、`LogsView.vue` | 编译通过 | 实库日志聚合与反馈转题核对 |
| F12 | `platform.controller.ts`、`DataSourcesView.vue` | 编译与 SSRF 策略通过 | 真实网页/目录/飞书租户与 ACL 映射联调 |
| F13 | `platform.controller.ts`、`AppsView.vue`、`PublishedAppView.vue` | 编译与 v1 降级单测通过 | PG `rate_limit_buckets` 并发压测与 iframe origin 联调 |
| F14 | `ingest-worker.service.ts`、`advanced.controller.ts`、`GraphView.vue` | 编译通过 | 实库跨文档实体、撤权隔离与 Sigma.js 渲染性能 |
| F15 | `packages/workflow-engine/src/index.ts`、`WorkflowsView.vue` | PASS（模板校验/防绕过/`uncertain` 台账） | 实库触发器、Webhook 重放窗口与恢复联调 |
| F16 | `packages/plugin-sdk/src/index.ts`、`services/plugin-sandbox/`、`PluginsView.vue` | PASS（契约与摘要校验） | Linux 容器内逃逸、资源耗尽与 `stdio MCP` 隔离实测 |
| F17 | `packages/doc-parser/src/v2.ts`、`services/parser-service/` | PASS（炸弹像素限制/未复核禁标绿） | Python Docling + Tesseract 容器构建与中英文扫描样张精度测试 |

## 4. 关键环境与部署阻塞说明（诚实记录）

1. **Docker 构建与运行**：本机未安装 Docker，因此未执行 `docker build` 与 `docker compose up --profile full`。请于具备 Docker 24+ / Compose v2+ 的 Linux/macOS/WSL2 主机验证 `pnpm run up`、`pnpm run up:full`、`pnpm run test:e2e`、`pnpm run test:acceptance`。
2. **PostgreSQL 16 + pgvector 迁移与压测**：本机未安装 PostgreSQL，未执行 `pnpm run db:migrate`、`pnpm run admin:bootstrap`、`pnpm run demo`、`pnpm run integration` 及 PG 混合负载压测（检索 + `pg-boss` + 限流桶 + `LISTEN/NOTIFY`）。
3. **pnpm 锁文件版本说明**：原仓库 `package.json` 声明 `packageManager: pnpm@12.25.1`，本机全局 `pnpm` 为 `10.12.1`；执行 `pnpm install` 时 pnpm 10 提示原 lockfile 多文档头不兼容并基于 `registry.npmmirror.com` 重新生成了 lockfile。在 CI/生产环境中请统一 Node 24 与 pnpm 12/10 及 registry 策略后再冻结 `--frozen-lockfile`。
4. **PDF.js 字体提示**：`tests/parser.test.mjs` 修复了 Windows 路径缺少尾斜杠导致的崩溃（现 100% 通过）；测试日志中仍出现 `LiberationSans-Regular.ttf` 加载 warning（不影响文本提取结果，后续可在 Node 环境改为传入 `fs` 读取的字体数据或关闭标准字体警告）。
5. **外部凭据与服务**：飞书文档/表格租户凭据、真实 LLM/Embedding/Rerank 端点与 Docling 模型权重尚未联调，代码均保留明确报错/fail-closed 行为，未使用模拟响应冒充通过。
