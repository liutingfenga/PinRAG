# PinRAG Web 工作台全功能执行文档（修订定稿版）

> **文档状态说明**：本文是待执行的工程规格修订版，整合了基于当前源码、锁文件、构建配置、官方 pgvector/PostgreSQL 文档及仓库旧规划的多轮交叉复核结论。**本次操作仅更新本文件，未实施任何业务代码、数据库迁移、构建脚本、`Dockerfile`、`.dockerignore` 或锁文件变更。** 当前环境未执行完整 `docker build`、混合负载压测或真实外部供应商/飞书/Docling 联调，相关项均待实施阶段真实复现与验证。

---

## 1. 文档目标、执行范围与决策边界

本文将 **F01—F17** 全部功能纳入同一次完整最终交付与验收，**不设置排期、不划分交付批次，也不保留后置功能**。章节顺序用于表达技术依赖，不构成发布分期。

**持续验证与独立推进规则（与一次最终验收并行）**：

- 一次完整交付**不禁止**开发过程中的持续验证、迁移动态校验、回滚演练和按模块运行回归测试。
- 基础缺陷修复（如中文文件身份、向量模式显示、表头参数透传、构建上下文与 `/api` 生产托管、孤儿文件清理）**不阻塞于**外围模块选型，可独立推进并立即执行回归测试。
- 核心决策（证据契约、中文 BM25 与截断语义、向量维度与索引策略）须在依赖它们的表结构与核心接口定稿前完成；依赖模块通过接口、数据与安全检查后再进入下游开发。
- **全部 F01—F17 与跨模块、安全、部署验收通过后**，才声明全功能交付完成。

**必须如实记录的两项交付风险**：

1. **外部依赖导致完工判定阻塞风险**：即便核心模块全部通过验证，只要任意外围项（如飞书租户凭据、Docling 解析环境、沙箱逃逸验证）未闭环，整个版本仍不可声明全功能完成。
2. **先行实现与外围规格之间的返工风险**：在 F14—F17 的沙箱、外部身份映射、多模态服务协议完全定案前推进基础架构，后续可能发生二次迁移或接口调整。此外，本文不包含人员、预算、容量或工期测算，无法据此承诺全量实施成本与交付日期。

执行完成意味着页面、真实接口、数据持久化、异步任务、权限、异常处理、自动化测试和部署文档共同完成。静态原型、占位按钮、硬编码统计、仅有模拟响应或仅显示“即将支持”均不构成功能交付。

### 1.1 全量范围对照

| 执行编号 | 功能                       | 完整交付范围                                                         |
| -------- | -------------------------- | -------------------------------------------------------------------- |
| F01      | 中文文件名与文档标识修复   | 显示名称、逻辑文档和版本身份分离，编码与字段限额修复，迁移历史映射   |
| F02      | 向量服务标识修复           | 统一健康响应解释、本地与远程展示、共享类型和回归测试                 |
| F03      | 文档详情与证据查看器       | 原件预览、切片浏览、双向定位、来源类型/复核状态、核验与失效处理      |
| F04      | 导入向导与任务中心         | 批量导入、表头参数、预解析、孤儿文件清理、队列、进度、重试和取消     |
| F05      | 检索测试与门控解释         | 候选、分项得分、过滤与门控原因、中文 BM25 扩容、截断歧义保护与发布   |
| F06      | 文档版本管理               | 时间线、版本差异、发布、归档、回滚、状态解耦和历史引用治理           |
| F07      | 独立问答与会话管理         | 服务端历史、多轮问题解析、反馈、引用操作、证据资格展示和导出         |
| F08      | 质量评测中心               | 通用题集、全量环境/权限快照、异步评测、逐题结果、指标、对比与转题    |
| F09      | 模型与连接设置             | 多角色模型、受控内网 HTTP、Rerank 适配、密钥保护、维度索引与重建     |
| F10      | 多知识库、元数据与身份权限 | 工作空间、成员角色、知识库隔离、元数据、ACL 修订和访问控制           |
| F11      | 运行日志、运营指标与反馈   | 请求跟踪、真实统计、脱敏日志、问题归档与处理闭环                     |
| F12      | 外部数据源同步             | 网页、文件链接、服务端目录、飞书文档与表格、外部身份映射与增量同步   |
| F13      | 应用发布与 API 调试        | 应用配置、版本发布、受控分享、嵌入、API Key 与在线调试               |
| F14      | 实体知识图谱               | 实体关系抽取、证据关联、图谱维护、状态解耦、交互浏览和图谱检索       |
| F15      | 可视化工作流               | 拖拽编排、变量、分支、迭代、调试、副作用台账、版本、发布及运行记录   |
| F16      | 插件与模板市场             | 插件协议、目录、安装升级、凭据、选定沙箱隔离执行和工作流集成         |
| F17      | OCR、多模态与复杂版面解析  | 扫描 PDF、图片、表格、图表、版面结构、跨语言服务协议、定位与解析审校 |

### 1.2 实施技术栈与“暂定默认方案”（区分已定与待论证）

下列选择用于消除执行歧义，但须明确区分**仓库既有事实**与**编制时暂定的默认方案**——后者并非不可更改的用户硬性指定，正式冻结前须依据部署成本、兼容性、许可与维护成本补充 ADR 验证记录：

**沿用仓库既有事实**：

- 交付文件采用仓库内 Markdown，方便与代码一同维护。
- 前端沿用 Vue 3、TypeScript、Naive UI 和 Vite，扩展 Vue Router、Pinia、Vue Flow 和 Sigma.js；文档预览使用 PDF.js 及格式适配器。
- 后端沿用 NestJS、PostgreSQL、pgvector 和 pg-boss，按业务域拆分现有集中式实现。
- 新功能接口使用 `/v2`，保留已有 `/v1` 接口的兼容适配，浏览器通过同源 `/api` 前缀访问。
- 图谱默认使用 PostgreSQL 存储实体、关系及证据关联，不强制增加独立图数据库。
- 完整功能默认不强制依赖 Redis 或独立向量库；但 PostgreSQL 承载查询、向量、队列、通知与限流时须完成连接池预算与混合负载验证（见 §11.3）。
- 基础离线问答继续支持无外部模型密钥运行；“2 容器核心部署”与“启用解析/沙箱的完整功能部署”通过 Compose profile 区分，完整验收须启用对应服务。

**暂定默认方案（待通过 ADR-000—004 重新论证并定案，禁止未验证即视作最终决定）**：

- **账号体系**：暂定本地用户 + 服务端会话 + 邀请制 + 工作空间角色（与旧规划 OIDC 的关系见 §1.3）。
- **内置外部数据源**：暂定网页、文件链接、服务端目录、飞书文档与飞书表格连接器（是否精简或改由插件提供需复核；飞书依赖外部测试租户与身份映射）。
- **插件市场形态**：暂定自托管目录、内置示例与可配置远程源，不依赖 PinRAG 官方公共市场。
- **OCR 与版面解析**：暂定 Docling 结构化解析 + Tesseract 中英文 OCR + 外部视觉模型（须核验模型权重许可、跨语言协议与离线镜像体积，对比旧规划 PaddleOCR-VL）。
- **沙箱执行器**：原则已确定为“独立进程/容器隔离执行，严禁在 API 主进程运行插件代码，严禁挂载宿主机 `docker.sock`”，**具体运行时技术尚未定案**（见 ADR-003）。

### 1.3 与旧规划和公开路线图对照（ADR-000）

旧 [PROJECT_PLAN.zh-CN.md](../PROJECT_PLAN.zh-CN.md) 与 [README.zh-CN.md](../README.zh-CN.md) 曾给出阶段性路线图和范围边界。由于全量交付已形成新的产品范围要求，**实施前须同步更新旧规划文档并在此记录变更与遗留项状态**，避免路线图能力在不知情的情况下被新功能替换：

| 旧规划 / 路线图条目 | 原规划位置 | 本文状态 | 说明与衔接要求 |
| --- | --- | --- | --- |
| 通用 Agent 画布 | `PROJECT_PLAN.zh-CN.md` §1.2（原列“范围外”） | **范围变更：已纳入 F15** | 基于全量交付要求新增；需同步修订 `PROJECT_PLAN.zh-CN.md`，保留核心 RAG 与通用输出严格分离 |
| 实体知识图谱 | 原规划未列 | **范围变更：已纳入 F14** | 辅助召回与证据浏览须遵循 §3.1 证据契约；图谱就绪与基础发布解耦 |
| OIDC / 单点登录 | `PROJECT_PLAN.zh-CN.md` Q2 v0.4 | **未默认内置，预留扩展接口** | 暂定本地账号先行；账号模型须预留 `external_identities` 支持后续 OIDC 与飞书 SSO 绑定 |
| 企业微信 / 钉钉机器人 | `PROJECT_PLAN.zh-CN.md` Q2 / README v0.4 | **未在本轮单列，通过 F13/F15/F16 衔接** | 飞书暂为内置文档/表格同步连接器（非 IM 机器人）；需明确是否以 Webhook/插件模板承接企微/钉钉/飞书机器人 |
| OpenAI 兼容问答接口 | README v0.4–v1.0 | **待补充确认（归入 F13 或独立兼容端点）** | 如对外提供 `/v1/chat/completions` 兼容适配，须遵循 §3.1.3 降级映射，不得将未核验内容标绿 |
| MCP Server（对外提供检索） | README v0.4–v1.0 | **区分于 F16（本轮 F16 为 MCP Client）** | F16 仅内置消费外部工具的 MCP 工具适配器；若保留对外 MCP Server，需作为独立端点/适配器增补规格 |
| Dify 外部知识库接口 | README v0.4–v1.0 | **未单列，需明确是否纳入 F13** | 仅返回经授权与版本过滤的切片与位置，不绕过 ACL |
| ParadeDB 原生 BM25 | README v0.3 | **待 ADR-001 决策** | 不得在无中文分词与 BM25 方案的前提下取消 5,000 切片上限 |
| PaddleOCR-VL | `PROJECT_PLAN.zh-CN.md` Q3 v0.7 | **暂替换为 Docling + Tesseract + VLM（待 ADR-004 论证）** | 须从中文扫描精度、显存/内存开销、镜像体积、离线分发与许可兼容性完成对比记录 |
| 2 容器核心 + 可选解析服务 | `PROJECT_PLAN.zh-CN.md` §1.2 | **保留双 profile 部署** | 基础离线部署仍只含 `app` + `postgres`；完整功能验收启用解析与沙箱 profile |

### 1.4 必须先闭合的核心 ADR 清单

| 编号 | 决策主题 | 阻塞范围 | 必须在文档/代码定稿前闭合的内容 |
| --- | --- | --- | --- |
| **ADR-000** | 旧规划变更与生态兼容取舍 | 全局文档与对外接口 | 更新 `PROJECT_PLAN.zh-CN.md` / `README.zh-CN.md`，明确 OpenAI 兼容、MCP Server、Dify 外部库、OIDC 与 IM 机器人去向 |
| **ADR-001** | 中文 BM25 召回、统计语料与歧义一致性 | F05、数据库 schema、检索核心 | 选定中文分词与 BM25 存储/检索方案（对比 PG 内置倒排统计表、ParadeDB `pg_search` 等），定义 `df`/`avg`/`max` 统计范围、候选截断与全量冲突/歧义检查策略 |
| **ADR-002** | pgvector 维度隔离与近似索引策略 | F09、索引表 schema | 选定“按 profile/维度分表或强类型列”vs“统一无维度 `vector` + 类型转换表达式索引 + 部分索引”；处理 `vector` 2,000 维 / `halfvec` 4,000 维上限与 `EMBEDDING_DIMS`（现有最高 4,096）冲突 |
| **ADR-003** | 插件与 `stdio MCP` 沙箱执行器选型 | F16 与完整部署编排 | 选定具体隔离机制（严禁 API/插件访问 `docker.sock`），明确文件系统、网络、凭据、子进程、资源限额、超时强杀与逃逸验证方案 |
| **ADR-004** | Docling / OCR 跨语言服务协议与许可 | F17 与完整部署编排 | 确定 Node ↔ Python 协议、任务标识、原件与裁剪图传递、超时取消/重试、依赖与模型权重许可核对及离线分发方式 |

---

## 2. 当前代码基线与已知缺陷清单

### 2.1 工作树基线

实施前重新核对工作树，保留已有修改和未跟踪文件。本文编制时已存在 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml` 的本地修改，以及未跟踪的 `apps/web/` 和本文，不得将这些内容当作可清理的生成物。

| 位置 | 当前已核实事实 | 执行时需要衔接的变化 |
| --- | --- | --- |
| `apps/web/src/components/WorkbenchShell.vue` | 仅工作台与知识库两种视图；把 `health.embedding` 与 `'hash-256-v1'` 比较，导致离线 `'hash'` 被误标为 `Cloud / 远程向量模型`；设置仅提示消息 | 改为真实路由与页面容器；统一健康响应模式解析（F02） |
| `apps/web/src/components/KnowledgeLibrary.vue` | 单文件上传、版本列表、名称搜索与基础状态；“最近更新”等按钮禁用 | 增加知识库、文档、版本与任务的独立资源视图 |
| `apps/web/src/components/AssistantPanel.vue` | 内存消息列表，仅发送当前问题；底部直接显示裸字符串 `Embedding · hash` | 增加服务端会话、上下文解析、引用状态检查与友好模式标签 |
| `apps/web/src/api/pinrag.ts` | `apiRoot = '/api'` 依赖开发代理 rewrite；`documentKey()` 会剥离中文使不同文件退化为共同 `knowledge-document` | 移除文件名决定身份逻辑；生产同源承接 `/api` 前缀；接入认证与 v2 客户端 |
| `apps/web/src/composables/useWorkbench.ts` | 上传调用未传 `headerRows`（默认 1），无法从界面正确导入需要 2 行表头的 `support-v2.xlsx` | 透传 1—8 行表头参数并与服务端能力协商一致 |
| `apps/web/vite.config.ts` | 仅开发服务器代理剥离 `/api` 并注入 `Bearer ${env.API_TOKEN}` | 生产浏览器改用会话；生产镜像/反代实现 `/api` 路由映射 |
| `apps/api/src/index.ts` | **已有 `timingSafeEqual` 共享 `API_TOKEN` 守卫**（缺失的是用户身份/角色/细粒度授权，并非“零认证”）；接口挂载在根路径 `/health`、`/v1/*`；`FileInterceptor` 限 `fields: 2, fieldSize: 128` 字节且 multer/busboy 默认按 Latin-1 解析 `originalname` | 拆分模块，加入会话、权限、API Key、v1 适配、UTF-8 `displayName` 与字段限额升级 |
| `apps/api/src/store.ts` | 事务提交前 `writeFile` 存在回滚遗留孤儿文件风险；单一默认 `new Pool()` 未设连接池预算与监听隔离；按 `key` 切换版本，列表最多 100 条；全量拉取最多 5,000 个生效切片进 Node 算 BM25；`/health` 返回 `embedding: 'hash' \| 'remote'`；`process()` 按 `seq > $2` 静态归档；`decisions` 不存原文也不记失败/冲突请求 | 引入 `documentId`、暂存清理、连接池预算、专用监听连接、服务端分页、分范围检索、容量验证与 `question_runs` |
| `apps/api/src/schema.ts` | 含 `versions`、`chunks`、`decisions` 三张表；`chunks.embedding` 为无维度 `vector NOT NULL`；无迁移框架 | 新增可追踪迁移，保留已有主键与历史数据，按 ADR-002 建立维度隔离与索引 |
| `packages/shared/src/index.ts` | Zod 4 共享契约，`upload` 为 `z.strictObject`，`headerRows` 1—8；位置仅支持 4 种，答案契约固定单切片逐字模型 | 保留 v1 契约兼容，新增独立 v2 领域契约、证据来源类型、复核状态与版本化定位 |
| `packages/doc-parser/src/index.ts`、`office.ts` | PDF 仅抽纯文本无 bbox，缺字页报 `NO_TEXT_PAGES` 拒导；**DOCX 已递归遍历表格内 `<w:p>` 并线性编号**（改为独立表格定位会偏移既有 `paragraph` 序号）；**Excel 未按样式恢复日期序列号、前导零与格式化数字** | 用 `schemaVersion` 保护历史定位兼容，补齐 Excel 格式化/日期与 DOCX 表格结构化回归，接入多模态适配器 |
| `packages/rag-core/src/retrieval.ts` | 固定混合权重与阈值；`df`/`docs.length`/`avg`/`bm25 max` 及 **`ambiguous`（扫描全量 `ranked`，不止前 10）**均基于全量传入切片；`red` 禁最终生成，`yellow` 可在生成前（`PARTIAL`/`AMBIGUOUS`）或生成后（`UNVERIFIED`）产生；`green` 要求单切片且 `answer === source.text` | 增加诊断明细、策略配置与证据资格校验，同时保留既有严格核验基线 |
| `packages/rag-core/src/models.ts` | `EMBEDDING_DIMS` 允许 1—4096；强制 `https:` 且 `redirect: 'error'`（阻塞本地 Ollama / 内网 HTTP 服务）；Rerank 仅接受 `{ results: [{ index, relevance_score: 0..1 }] }` 且要求数量完整；LLM prompt 固定为逐字抄写 | 增加受控内网 HTTP 策略、多供应商 Rerank 响应适配与角色化模型网关 |
| `packages/eval-engine/src/index.ts` | 题集硬编码 4 个样例 `key` 与 `sheet === '客服响应'`；绿标断言 `citations.length === 1 && text === citations[0].text` | 泛化题集、全量快照（含注释/元数据/图谱/ACL）、指标与结果存储 |
| `.dockerignore`、`Dockerfile`、`tsconfig.json` | **`.dockerignore` 默认 `**` 排除，未放行 `apps/web/`**；`Dockerfile` 未复制 `apps/web/package.json` 且运行镜像未含 Web 静态产物及 `/api` 代理/SPA fallback；根 `tsconfig.json` 不含 Web；`pnpm --filter` 无 `--fail-if-no-match`（注：未实跑 `docker build`，具体首次报错阶段待复现确认） | 放行并构建 Web、校验产物存在、生产容器提供静态资源与 `/api` 转发及 SPA fallback |
| `pnpm-lock.yaml` | 当前本地工作树锁文件含 **139 条**显式 `registry.npmmirror.com` tarball 地址（`HEAD` 为 **0 条**），均带 integrity 摘要 | 统一依赖来源策略，验证干净环境安装与离线交付（不因镜像源本身判定篡改） |
| `scripts/client.mjs` | `checkTarget()` 严格断言 `/health` 返回值与隔离演示库摘要 | 维持 v1 `/health` 与演示流程兼容 |

### 2.2 可独立先行推进的基础缺陷修复清单

下列问题不依赖外围 ADR（ADR-001—004）定案，可在实施初期优先修复并单独通过回归测试：

1. **F01 中文身份与编码**：分离 `displayName` / `originalFilename` / `documentId`，修复 Multer Latin-1 乱码并放宽 `fields`、`fieldSize`（按 UTF-8 最长字符 × 4 字节预留）。
2. **F02 向量模式显示**：修复 `hash` vs `hash-256-v1` 判定错误及 `AssistantPanel` 裸字符串展示。
3. **Web `headerRows` 透传**：允许上传界面配置 1—8 行表头，支持仓库自带 `support-v2.xlsx`。
4. **Web Docker 构建链路**：更新 `.dockerignore`、`Dockerfile`、`--fail-if-no-match`、静态产物校验、生产 `/api` 前缀映射与 SPA fallback，统一 `pnpm-lock.yaml` registry 策略。
5. **事务写盘孤儿文件清理**：将文件写入改为暂存 + 事务关联提交 + 失败补偿与定期清扫。
6. **Excel 日期/前导零/格式提示与回归**：识别日期序列号、前导零编码与数字格式，或在解析预览与文档中明确提示并建立回归测试。
7. **DOCX 表格与段落号兼容保护**：任何结构化变更前先锁定现有 `contract.docx` / `helpdesk.docx` 段落编号兼容性测试。

---

## 3. 全局产品与工程约束

### 3.1 证据契约、来源资格与版本

#### 3.1.1 核心门控语义（修正精准口径）

1. 正式问答仅检索当前生效、启用且当前调用者有权访问的来源。
2. 候选进入重排、生成、图谱抽取、工作流或外部插件前完成授权与范围过滤。
3. `green`、`yellow`、`red` 表示证据处理状态，界面不将它们标注为正确概率。
4. **`red / NO_EVIDENCE` 的最终答案生成调用数为零。** 审计区分查询解析、Embedding、Rerank 与最终答案生成，避免混淆调用含义。
5. **`yellow` 可出现在生成前（`PARTIAL`、`AMBIGUOUS`）或生成后因核验失败出现（`UNVERIFIED`，此时 `generationCalled: true`）。** 无论 `yellow` 或 `red`，其 `answer` 均保持为空；界面只展示状态说明、允许的候选和补充条件入口。
6. 现行 **`green / SUPPORTED`** 规则要求：**单一来源切片（`citations.length === 1`）且答案与该切片文本逐字相同（`answer === source.text`）**。图谱、模型更换、多轮对话与工作流**不得隐式放宽核验**。
7. 新版解析、向量化或发布失败时，旧生效版继续可用。并发发布完成最终事务核对后才返回成功。
8. 历史引用保留原版本身份，失效后明确标记，不自动替换为新版文本。
9. 人工修订原文生成新版本。关键词、标签与启停操作单独审计，不能把修改后的正文挂在旧原文坐标上。
10. 解析器、模型、切片配置、检索策略、切片注释、元数据、图谱、权限快照和执行流程均记录版本或修订标识，使问答与评测结果可追踪、可解释、可判定是否可比。

#### 3.1.2 证据来源类型、复核状态与能力边界

**核心原则**：**字符串逐字一致只能证明“复述一致”，无法证明“识别或抽取正确”。** 模型读错图表数字后若答案逐字复述错误描述，现有字符串核验仍可能放行。因此 v2 契约必须显式记录 `evidenceOrigin`（来源类型）、`reviewStatus`（人工复核状态：`unreviewed` / `approved` / `rejected`）、`engine` / `engineVersion` 及 `verifier`。

| 证据来源类型 (`evidenceOrigin`) | 产生方式 | 默认进入正式问答与 `green` 的资格 | 展示与风险要求 |
| --- | --- | --- | --- |
| `native_text` | PDF 文本层、DOCX/XLSX/TXT/MD 原生提取 | 满足单切片逐字核验且来源有效时可 `green` | 展示格式、原始坐标、版本与生效状态 |
| `human_curated` | 人工录入/修订并发布为新版本 | 满足单切片逐字核验时可 `green` | 独立记录修订人、来源说明与审计记录 |
| `ocr_text` | Tesseract / Docling OCR 识别 | **已人工复核（`approved`）**视同可核验原文；**未复核（`unreviewed`）**默认仅返回 `yellow`（或由工作空间显式策略降级标注），绝不冒充原生提取文本 | 必须展示 OCR 识别来源、识别器自身分数与人工复核标记，严禁换算为答案正确率 |
| `vlm_description` | 视觉模型生成的图表/图片语义描述 | **未经人工复核严禁单独支撑 `green / SUPPORTED`**（即使模型回答逐字复述该描述）；仅在原图裁剪与人工复核确认后方可升格，否则仅作 `yellow` 候选或未核验辅助参考 | 显著标注“视觉模型生成描述 · 待核对原图”，必须附原图裁剪入口 |
| `graph_relation` | 实体关系抽取结果 | **不得仅凭“附带一个引用 ID”判定有原文支持**；必须绑定可定位的原文片段并经复核。检索时仅用于召回关联原文切片，不直接替代原文作为 `green` 答案 | 未核验关系标记待审校并排除出正式回答依据 |
| `synthesized_text` | 多轮综合、跨来源/多跳推理或工作流通用生成 | **不得标 `green / SUPPORTED`**；统一作为独立的“未核验辅助输出”（`outputKind: 'general_generation'`）。若未来需跨来源综合回答标绿，须另立独立的声明级核验契约与基准测试 | 显著区分于受门控问答输出，不使用三态已核验徽标 |

#### 3.1.3 功能与现有严格门控的兼容性矩阵

| 功能 | 与现有单切片逐字门控兼容的能力 | 必须区分或另行定义契约的能力 |
| --- | --- | --- |
| 多轮问答 (F07) | 指代消解、补充条件、查询改写后检索原文 | 综合多轮历史/多条切片生成新结论（仅作未核验输出，禁止将历史答案当证据） |
| 知识图谱 (F14) | 实体浏览、关系溯源、图谱辅助召回关联切片 | 跨来源多跳推理后的综合回答 |
| 工作流 (F15) | 检索、分支、工具调用、经统一门控的问答输出 | 将任意 LLM/HTTP/插件输出标为已核验答案 |
| OCR / 视觉理解 (F17) | 展示识别结果、坐标、原图裁剪及人工审校状态 | 将未复核模型描述直接认定为可靠原文 |

#### 3.1.4 v2 → v1 兼容降级映射规则

新增证据类型置于独立 **v2 契约**中，不原地破坏既有 `packages/shared/src/index.ts` 的 v1 类型定义。经 v1 兼容层对外暴露时严格遵守以下映射：

| v2 内部结果 / 证据类型 | `/v1/questions` 响应映射 | `/v1/citations/:id` 映射 |
| --- | --- | --- |
| `native_text` / `human_curated` 且满足严格单切片逐字核验 | 正常映射 `green / SUPPORTED` | 正常返回（`location` 保持原有 4 种 `kind`；若新位置含额外坐标则剥离扩展字段或保留基础页/行/段） |
| 未复核 `ocr_text` 或仅含扩展定位（如图片区域无页/段/行） | **禁止映射为 `green`**；映射为 `yellow`（`answer: null`），reason 为 `UNVERIFIED` 或 `PARTIAL`（若完全无有效原文依据则为 `red`） | 无对应 v1 `location.kind` 时返回兼容 `404` 或不作为 v1 可直引来源（严禁伪造 `page/row/line`） |
| 未复核 `vlm_description` | **禁止映射为 `green`**；作为辅助提示降级为 `yellow / UNVERIFIED`（`answer: null`）或排除出 v1 绿标候选 | 仅当具备受支持文档基础定位时返回原文本或排除，不把视觉描述冒充原生原文 |
| `graph_relation` 召回的底层切片 | 若底层切片本身为合法 `native_text`/`human_curated` 且通过单切片门控，可按该切片正常映射；关系本身不直接输出为 `green` | 仅返回关联的底层切片引用 |
| `synthesized_text` / 跨来源综合输出 | **禁止映射为 `green`**；v1 仅接受受门控问答结果，调用非核验型应用/工作流时返回 `400/422`（不支持通过 v1 问答端点返回）或降级为 `yellow / UNVERIFIED`（`answer: null`） | 不适用 |
| 引用已失效 / 被新版替代 | 仍按当前生效版本实时检查 | v1 保持原有 **`404`**；v2 返回 **`410`**（`SOURCE_SUPERSEDED`） |

### 3.2 身份、权限、内网部署与秘密信息

- 工作空间成员角色为 owner、admin、editor、viewer，知识库可进一步限制成员或角色的访问范围。
- owner 管理工作空间与成员，admin 管理知识库和应用，editor 维护获授权知识库内容，viewer 读取获授权内容并提问。
- 系统配置管理权与知识库内容访问权分开校验，能够管理模型不自动获得全部业务文档的读取权。
- **Cookie 与内网 HTTP 部署策略**：
  - 生产 HTTPS 及可信反向代理 TLS 终结部署下，服务端会话 Cookie 强制 `HttpOnly`、`Secure`、`SameSite`。
  - 针对自托管本地回环或纯内网 HTTP 访问（如 `http://192.168.x.x:17321`，浏览器会丢弃非 localhost 的 `Secure` Cookie），仅允许通过显式环境变量（如明确标记非 TLS 内网模式并配可信网段/风险警示）关闭 `Secure`，**禁止公网生产模式默认关闭安全属性**；启动健康检查与设置页须明确显示当前 Cookie 安全级别。
  - 登录、改密和注销处理会话轮换或撤销，状态变更接口防护 CSRF。
- **受控 HTTP 模型连接策略**：
  - 默认要求 HTTPS，保留防重定向绕过、防 SSRF、防云元数据访问限制。
  - 为兼容本地 **Ollama**、内网 **vLLM / TEI** 等私有模型服务，允许管理员显式配置私网/回环地址白名单并启用受控 HTTP 模式；禁止全局关闭 URL 安全校验。
- 提供 `admin:bootstrap` 管理命令创建首个 owner，秘密通过交互输入或部署秘密注入。初始化只能在未创建 owner 时成功一次，不提供固定默认密码。后续成员通过到期、单次使用且可撤销的邀请链接加入并设置自己的密码。
- 密码使用成熟的密码散列库。模型密钥和连接器秘密使用成熟加密库与服务端主密钥保护，API Key 仅在创建时展示一次并以不可逆校验值保存。
- 浏览器不持有根级 `API_TOKEN`、模型密钥、数据库凭据或插件执行器凭据。
- 检索、文档预览、切片、引用、图谱、导出、日志、评测和事件订阅均执行服务端授权。
- URL 抓取、HTTP 节点和插件调用统一限制目的地址，防止 SSRF、重定向绕过和云元数据访问。内网数据源仅允许管理员显式登记的地址范围。
- Markdown、HTML、文件内容和插件输出作为不可信输入处理，预览经过清理并禁止活动脚本。
- 文档和插件输出中的指令作为数据处理，不改变系统授权、工具能力或数据发送范围。
- 反馈、日志和导出遵守工作空间的数据保留与脱敏配置，秘密信息始终排除在日志之外。

### 3.3 交互与真实性

- 所有页面提供加载、空数据、无权限、断连、失败、重试和完成状态。
- 数量、阶段、百分比、时延、Token 和费用均来自实际记录。供应商未提供用量时显示未知，估算费用单独标识。
- 区分逻辑文档数、版本数、切片数和任务数。分页与统计由服务端在相同授权范围内计算。
- 前后端校验约束一致，上传限制可由服务端返回，当前 5 MB 约束在明确调整配置前保持有效。
- 列表筛选、分页和选中的知识库保留在路由查询参数中。刷新、直接访问链接和浏览器前进后退正常工作。
- 键盘可完成导航、上传、对话、抽屉与主要编辑操作，状态同时使用文字和图标。

---

## 4. 页面与导航

| 页面       | 前端路由                                          | 主要内容                                     |
| ---------- | ------------------------------------------------- | -------------------------------------------- |
| 登录与账号 | `/login`、`/account`                              | 登录、改密、会话管理                         |
| 工作台     | `/workspaces/:workspaceId/overview`               | 真实概况、异常任务、质量与使用趋势、操作入口 |
| 知识库列表 | `/workspaces/:workspaceId/knowledge-bases`        | 创建、搜索、分组与权限可见性                 |
| 知识库详情 | `/knowledge-bases/:knowledgeBaseId/documents`     | 文档、元数据筛选、批量操作                   |
| 文档与版本 | `/documents/:documentId`                          | 原文、切片、版本时间线、差异与历史状态       |
| 导入向导   | `/knowledge-bases/:knowledgeBaseId/import`        | 来源、目标、参数、预览、确认                 |
| 任务中心   | `/workspaces/:workspaceId/jobs`                   | 导入、重建、同步、评测、图谱和工作流任务     |
| 知识问答   | `/workspaces/:workspaceId/chat/:conversationId?`  | 会话列表、全屏问答、引用与反馈               |
| 检索测试   | `/knowledge-bases/:knowledgeBaseId/retrieval`     | 候选、分数、策略和对比                       |
| 质量评测   | `/workspaces/:workspaceId/evaluations`            | 题集、运行、逐题结果与回归                   |
| 图谱       | `/knowledge-bases/:knowledgeBaseId/graph`         | 实体、关系、来源与检索调试                   |
| 数据源     | `/knowledge-bases/:knowledgeBaseId/sources`       | 连接、范围、同步计划与同步记录               |
| 工作流     | `/workspaces/:workspaceId/workflows/:workflowId?` | 列表、画布、版本、调试与运行                 |
| 插件市场   | `/workspaces/:workspaceId/plugins`                | 目录、详情、安装、升级、凭据与权限           |
| 应用发布   | `/workspaces/:workspaceId/apps/:appId?`           | 应用设置、发布版本、分享、嵌入与 API         |
| 运行日志   | `/workspaces/:workspaceId/logs`                   | 问答与任务追踪、反馈、指标与导出             |
| 连接与设置 | `/workspaces/:workspaceId/settings/:section`      | 模型、连接测试、成员角色、策略与系统状态     |

保留侧栏快捷问答，并使其与独立问答页使用同一服务端会话。路由页面负责组合，文档预览、上传队列、引用核验和工作流调试分别拥有独立组件与状态生命周期。

---

## 5. 全部功能执行规格

### F01 中文文件名与文档身份修复

**交付内容**

- 增加 `displayName`、`originalFilename`、`documentId` 与 `versionId`。保留用户上传的 Unicode 名称，逻辑身份由服务端生成。
- **Multipart 中文编码与字段限额同步修复**：
  - 因 Multer/busboy 默认可能按 Latin-1 解码 `originalname`，前端提交独立的 UTF-8 `displayName` 表单字段，服务端按 UTF-8 明确解码与校验（对仅带 `originalname` 的旧客户端亦做安全兼容）。
  - 同步调整 `FileInterceptor` 的 `fields` 数量（当前仅 `2`）与 `fieldSize`（当前仅 `128` **字节**，UTF-8 下约 42 个汉字，含 4 字节 Emoji 时更短；须按最大显示名称字符数 × 4 字节留足空间并配合字符长度校验）。
  - 同步更新共享上传契约（`packages/shared` 中 `z.strictObject` 及 v2 上传契约）、长度校验与持久化。
- 新建文档即使文件名相同也具有独立身份，更新操作必须指向明确的 `documentId`。
- `key` 仅作为 v1 兼容映射，作用域限定到知识库，避免跨知识库冲突。
- 相同逻辑文档的相同内容与相同解析、模型配置可以复用处理结果，显示复用来源和结果。
- 对历史 `knowledge-document` 记录提供归属检查与按版本拆分工具。原始文件名未存储时明确显示信息缺失，允许管理员提供名称与归属，不自动猜测。

**实现落点**

`apps/web/src/api/pinrag.ts` 移除文件名决定身份逻辑；API 入口上传拦截器、共享契约、文档服务和迁移共同接入新身份模型。

**验收**

- 同库上传 `客服制度.pdf` 与 `采购制度.pdf` 得到不同 `documentId`，均保持可检索。
- 长中文名（>50 汉字）、空格、4 字节 Emoji、同名、名称规范化差异及 multipart 编码均通过前后端联测；历史版本与已有引用 ID 保持可追踪。

### F02 向量服务标识修复

**交付内容**

- v1 `/health` 响应保留 `hash`、`remote` 的既有行为（兼容 `scripts/client.mjs`），前端通过统一适配函数解释。
- v2 系统状态区分 `mode`、`provider`、`model`、`profile`、`dimensions` 与 `configured`，避免把模型 profile 当作模式值。
- 本地显示“本地 Hash 向量”，远程显示真实供应商与模型，未连接或信息不足显示对应状态；修复 `AssistantPanel.vue` 裸显 `Embedding · hash`。
- 同时展示 Rerank 与生成服务是否配置，配置状态与最近连接测试结果分开。

**验收**

覆盖本地、远程、未配置、断连和未知旧响应值，未知值不会被默认标为 Cloud。共享契约和前端组件测试覆盖原有 `hash` 响应。

### F03 文档详情与证据查看器

**交付内容**

- 文档页包含原件、解析文本、切片、元数据与版本入口。切片支持服务端分页、全文搜索、位置和启用状态筛选。
- 双栏展示原文与切片，点击引用或切片跳转来源，点击已标注原文可查看关联切片。
- PDF 按页和可用坐标高亮，Excel 按 Sheet、行、列与表头路径展示，DOCX 按段落与表格定位，文本按行号定位。
- **定位历史兼容**：DOCX 既有解析已递归收集表格内 `<w:p>` 并线性编号；新增结构化表格定位须通过定位 `schemaVersion` 隔离，确保不破坏既有 `contract.docx` / `helpdesk.docx` 与 30 题位置断言。
- **预览降级边界**：DOCX/XLSX 无浏览器原生对等 PDF.js 的高保真渲染器，须定义清晰的结构化 HTML/表格预览适配器及回退说明（不强求像素级 Word 还原而破坏段落映射一致性）。
- 图片和扫描件显示区域框、OCR 文本、解析来源（`evidenceOrigin`）、人工复核状态（`reviewStatus`）和核验状态；缺坐标时退化为跳页与文本核对并说明限制。
- 展示引用的当前版本状态与最后核验时间，提供复制引用、原文片段和定位链接。
- 原文下载与预览均使用受控服务端接口，支持 PDF Range 请求与正确 MIME，不暴露磁盘路径。
- 原文修订走新版本，切片启停与附加关键词操作保留审计（记录修订号供评测快照引用）。手工知识以有独立来源的文本文档入库。

**验收**

从问答、检索结果、评测失败项和图谱证据均可打开同一位置。覆盖文本 PDF、扫描 PDF、合并表头 Excel、Word 表格、Markdown、TXT 和图片。无权限访问原件、切片或引用统一拒绝，旧版引用不会显示为当前有效依据，未复核视觉/OCR 来源有显著标识。

### F04 导入向导与任务中心

**交付内容**

- 导入包含来源选择、知识库与新建或更新目标、文件检查、解析参数、预解析预览和正式提交。
- **修复现有 Web 表头缺失**：上传向导提供 Excel 1—8 行表头设置（预览展开结果与原始行坐标），并修复日期序列号、前导零与格式化数字的提示/处理回归。
- 支持多文件选择、拖拽、逐项删除、失败项重传、可见上传进度、队列并发控制和批次结果。
- 长文档提供固定长度、递归和段落结构切片，展示大小、重叠与结构保留配置。
- **文件与数据库一致性（修复现存事务前写盘缺陷）**：上传先写入受控暂存区并记录 `staging_assets`，在事务提交并成功入队后绑定版本归属；回滚、超时过期或任务取消须执行补偿删除与定期孤儿文件清扫任务。
- 预解析只产生暂存资源与预览，不修改当前生效版本。
- 正式任务展示上传、排队、解析、OCR（启用时）、切片、向量化、图谱处理（启用时，且与基础发布解耦）和发布的实际阶段，以及阶段计数与日志。
- 重试保持幂等，取消覆盖排队和运行中任务，工作进程在安全检查点响应取消。
- 转换已知错误码为明确中文建议，并区分内容不支持、模型失败、超限、取消和系统故障。
- 向导中的文件限制与后端能力协商一致，单项失败不丢失其他文件的进度。

**验收**

混合批次包含成功、重复内容、超限、格式错误、2 行合并表头 Excel、日期/前导零 Excel、扫描件和模型失败，逐项结果正确。模拟数据库回滚无永久孤儿文件残留。刷新和服务重启后任务可恢复查询。取消任务不发布部分索引，失败版本不替换旧版。进度来自任务事件，不能用定时器模拟。

### F05 检索测试与门控解释

**交付内容**

- 支持选择知识库、文档、元数据条件、检索模式、Top K、关键词与向量权重、Rerank 及候选数。
- 展示召回顺序、BM25 原始值、归一化值、向量相似度、重排分、最终排序分、词项覆盖率与处理耗时。
- 列出已过滤候选的原因摘要，过滤规则和结果均限定于调用者已授权的数据范围。
- 解释 `SUPPORTED`、`PARTIAL`、`AMBIGUOUS`、`UNVERIFIED`、`NO_EVIDENCE`，标明缺失条件、编码校验、候选竞争及最终逐字核验结果。
- **中文 BM25 扩容与召回截断一致性（ADR-001 落地要求）**：
  - 当前实现中 `df`/`docs.length`/`avg` 词频统计、`bm25 / max` 归一化、`rerank` Top-10 窗口及全量 `ranked` 上的 `ambiguous` 歧义判断**全部基于全量传入切片**。
  - 迁往数据库检索并移除 5,000 切片上限时，**必须明确定义**：① 中文分词与 BM25 索引/更新机制（如倒排词频统计表或 ParadeDB）；② 词频统计语料范围（授权全范围 vs 知识库级）；③ 候选截断阈值与归一化规则；④ **独立冲突/歧义检查**，防止因仅截取 Top K 而漏掉第 11 名及以后的同条件冲突切片，把 `yellow / AMBIGUOUS` 静默变成 `green / SUPPORTED`。
- 一次测试默认执行检索与门控前置诊断，最终生成诊断是明确选项，其真实调用情况单独显示。
- 支持相同问题的两组参数对比、测试历史、保存为题集，以及把选定策略发布到知识库或应用。
- 测试草稿与正式策略隔离，正式策略保存 revision 并可以查看历史和回退。

**验收**

构造关键词命中、语义命中、缺编号、跨行同数值、歧义（含排名 #11 以外存在同条件冲突切片的对抗样本）、重排失败、未复核 OCR/VLM 和无证据样例，诊断结果与正式检索核心一致。超过 5,000 切片数据集下完成等价性与门控一致性验证。修改草稿不改变正式问答，发布后的问答记录对应策略版本。

### F06 文档版本管理

**交付内容**

- 同一文档的版本时间线展示上传人、原始名称、摘要、解析配置、模型 profile、状态和生效时间。
- **解耦发布状态与派生能力状态**：显式区分 `version.status`（文档版本发布）、`index_revision.status`（向量索引）、`graph_build.status`（图谱构建）以及应用声明的所需能力级别；图谱构建失败时，不要求图谱的普通问答应用仍可使用新发布版本，要求图谱的应用须明确等待或报告依赖未就绪。
- 对比两个版本的新增、删除和修改内容。Excel 按表头路径和行定位对比，PDF、DOCX 与文本按结构块对比。
- 支持自动发布和人工发布两种配置，默认保持现有成功处理后自动发布的行为。
- 人工发布前展示索引与核验结果，事务内保证同一 `documentId` 只有一个生效版本。
- 回滚从历史版本创建新的版本记录，必要时重建索引，再完成正常发布。旧版本与旧引用身份保持不变。
- 重建仅替换目标索引修订，不通过删除知识库数据来恢复模型一致性。
- 显式区分归档、停用文档、取消处理中版本和删除文档，执行前展示影响范围。
- 历史浏览使用独立权限路径并明确历史标识，历史会话不静默改写。

**验收**

覆盖新版失败、并发上传、并发发布、手动发布、图谱失败不影响普通问答、配置变更、取消及回滚。运行中的旧任务不能覆盖后来发布的回滚版本。引用在切换后显示失效，历史审计仍可追踪。

### F07 独立问答与会话管理

**交付内容**

- 独立页面提供会话列表、新建、重命名、搜索、归档、删除、分页和最近访问。
- 会话及消息由服务端持久化，侧栏与独立页共享 `conversationId`，刷新和重新登录后按权限恢复。
- 消息包含问题、解析后的检索问题、检索范围、三态结果、原因、引用、`evidenceOrigin`、`reviewStatus`、`requestId`、真实耗时与调用状态（区分查询解析、Embedding、Rerank、最终答案生成）。
- 多轮问题解析只使用当前用户有权访问的会话上下文，展示“本次检索问题”，允许用户编辑。
- 对“它”“上述规则”等缺少唯一指代的问题发起澄清，不能把历史答案当成当前证据；综合多轮历史生成的新结论须标为未核验辅助输出，不得标绿。
- 对黄标展示缺失条件和候选供用户补充问题，对红标展示无证据说明及有权限的资料补充入口。
- 支持停止、失败重试、复制、Markdown 渲染、引用核验、赞踩、问题类型与备注反馈，以及 Markdown、JSON 导出。
- 事件流可以先呈现处理阶段。最终答案与来源通过门控及版本复核后发送，避免未核验答案提前展示。

**验收**

覆盖刷新恢复、跨页面同步、多轮明确指代、多轮歧义、多轮综合不标绿、撤权、历史来源失效、取消、重试幂等和导出脱敏。持久化后的消息仍保持黄红答案为空，红标最终生成调用数为零。

### F08 质量评测中心

**交付内容**

- 将现有 30 题完整迁入通用题集，支持 UI 编辑及 JSON、CSV 导入导出。
- 每题包含问题、期望三态、可选原因、目标来源、允许的位置或文本片段和标签，不再硬编码四个文档 `key`。
- **全量不可变快照（补全遗漏变量）**：题集与运行结果分别版本化，运行除保存语料生效版本、索引 revision、模型、策略和工作流快照外，**还必须保存**：
  - `chunk_annotations`（切片启停与附加关键词）修订标识；
  - 元数据字段与取值修订标识；
  - `graph_revisions`（若启用图谱）；
  - **运行身份、授权范围及 `aclRevision`**。权限范围不同的两次运行须显式标注“不可直接比较”；历史快照**绝不得**赋予已撤权用户重新读取资料的权限。
- 异步执行、取消、失败重试、逐题明细、失败筛选、引用跳转、结果导出和两次运行对比均可操作。
- 指标包含总体通过率、三态混淆矩阵、绿标正确率与覆盖率、库外拒答正确率、漏引率、定位正确率、版本错误、延迟及实际用量。
- 所有比例同时显示分子和分母，零分母显示无样本。单独标记样例演示集，不把演示集成绩解释为泛化证明。
- 支持将反馈和检索测试转成待维护题目，并保留原 `requestId`。
- 运行开始时检查来源与权限，运行过程中检测相关版本、注释、元数据、图谱或权限变化，将快照不再适用的运行标记为 `invalidated`，不强行计作模型回归。

**验收**

既有样例预期保持不变，自定义知识库与新文档类型均可建题。相同全量快照重复运行的确定性规则结果一致；修改关键词注释或撤权后重跑可正确触发快照差异或 `invalidated` 标记。大量拒答时，覆盖率与通过率共同反映该问题。

### F09 模型与连接设置

**交付内容**

- 管理 Embedding、Rerank、答案生成、查询解析、实体抽取与视觉模型的提供方、端点、模型和参数。
- 兼容 OpenAI 风格接口、本地 Hash 模式，以及**经管理员显式登记白名单的受控内网 HTTP 模型端点**（如 Ollama、内网 vLLM / TEI）。
- **多供应商 Rerank 适配器**：不得假定单一 `{ results: [{ index, relevance_score: 0..1 }] }` 响应；按适配器声明响应字段、原始索引映射、返回数量及分数区间与语义，并记录适配版本。**严禁通过简单截断分数或给缺失结果补零来伪造兼容。**
- 管理员可创建配置草稿、连接测试、保存、查看 revision 和恢复旧配置。连接测试展示耗时与脱敏错误。
- 密钥写入后仅返回是否存在与掩码，支持替换、撤销与服务端主密钥轮换。
- **Embedding profile、维度隔离与索引策略（ADR-002 落地要求）**：
  - 按模型 `profile` 与维度隔离存储或索引（比较强类型分表/列 vs 表达式索引+部分索引的查询计划、迁移与清理成本）。
  - 显式处理 pgvector 近似索引维度上限（常规 `vector` ≤ 2,000 维、`halfvec` ≤ 4,000 维）与现有 `EMBEDDING_DIMS` 最高 `4,096` 的冲突；超过索引上限须显式声明无近似索引或拒绝并提示性能/容量影响。
  - 变更后先创建新索引修订并执行重建，成功后原子切换；新索引构建期间旧索引继续服务，同一次查询始终使用匹配的查询向量与文档向量。
- 模型限制、超时、重试和并发可配置，重试总预算有上限，失败不伪装成证据不足。
- v1 环境配置继续可导入为受保护配置，浏览器配置权限不能读取环境中的明文秘密。

**验收**

本地 Hash 无密钥可用；远程与受控内网 HTTP 模型测试覆盖成功、非白名单拒绝、重定向拒绝、超时、鉴权失败、Rerank 异构格式/缺失项拒收、维度不匹配、超过 2,000/4,000 维处理和限流。至少一套已配置真实服务完成联通验证并记录配置标识，报告不包含密钥。

### F10 多知识库、元数据与身份权限

**交付内容**

- 创建工作空间和知识库，支持名称、描述、图标、归档、搜索、成员管理与知识库授权。
- 知识库元数据字段支持文本、数值、日期、布尔与枚举，提供必填、默认值、批量编辑和字段管理，且元数据变更递增修订标识供评测快照引用。
- 筛选器支持明确的 AND、OR 组及受支持操作，服务端进行字段类型和操作符校验。
- 检索前限定 `workspaceId`、`knowledgeBaseIds`、文档启用状态、当前生效版本和 ACL，再应用元数据条件。
- 服务端暂定实现本地账号、登录、注销、修改密码、会话管理、邀请及 owner、admin、editor、viewer 角色矩阵；**数据模型预留 `external_identities`** 以衔接未来 OIDC/SSO 与 F12 飞书身份映射。
- 维护工作空间/知识库级 `aclRevision`；成员或权限变更立即递增修订，使缓存、导出、分享、长连接与后台任务重新检查访问范围。
- 用户可查看自己有权限的知识库范围，跨知识库问答与应用配置保存显式范围。
- 删除和撤权操作具有影响提示与审计，不能仅依赖前端隐藏按钮实现隔离。

**验收**

至少建立两个工作空间、两个部门知识库和四种角色。对检索、引用、原件、切片、图谱、会话、评测、日志和导出分别做跨空间、跨库、撤权后的拒绝测试。验证 HTTPS 与显式内网 HTTP 模式下 Cookie 策略符合 §3.2。

### F11 运行日志、指标与反馈

**交付内容**

- `requestId` 关联问题、候选摘要、门控、证据来源类型、模型调用、来源版本、策略、任务、工作流和最终状态。
- 记录每阶段耗时、调用类型、实际 Token、费用估算依据、失败类别（含 `PROVIDER_ERROR`、`REVISION_CONFLICT` 等非决策成功请求）与重试次数。
- 默认记录脱敏摘要，受控诊断模式可存业务内容并设置保留期、访问权限和清理策略。
- 面板展示文档和切片统计、导入成功率、任务积压、请求量、三态分布、延迟分位数、模型错误、无证据问题和反馈。
- 日志支持按时间、知识库、状态、模型、`requestId` 与来源筛选，详情可以跳转对应文档和版本。
- 反馈状态包括待处理、处理中、已解决和忽略，支持责任人、处理说明、回访结果与转评测题。
- 提供 JSON、CSV 导出，日志导出任务和文件下载均受权限与保留期约束。

**验收**

面板统计与数据库明细可核对，未知用量与费用估算明确标识。任何错误路径和导出文件均不包含密钥。撤权后无法通过日志读取已无权访问的业务原文。

### F12 外部数据源同步

**交付内容**

- 暂定内置网页与站点范围抓取（明确注明：纯 HTTP 抓取不支持需 JS 渲染的 SPA，需渲染的站点须明确报不支持或接入受控渲染器）、HTTPS 文件链接、管理员登记的只读服务端目录（显式声明容器挂载与租户归属隔离）、飞书文档与表格连接器。
- 网页连接器支持种子 URL、路径范围、深度与数量上限、排除规则、抓取频率、页面预览及来源 URL。
- 文件链接保留内容类型、ETag、Last-Modified 与摘要。目录连接器限定允许根路径，防止路径穿越、跨空间共享目录与符号链接逃逸。
- 飞书连接器通过服务端凭据调用授权文档与表格接口，支持租户访问范围、分页、限流与表格来源定位。
- **外部身份与 ACL 映射协议（必补）**：
  - 建立 `external_identities` 与 `external_acl_mappings`，明确外部租户、用户、群组与本地成员/工作空间角色的绑定、解绑、离职同步和权限同步失败处置。
  - **在缺少有效映射或来源权限拉取失败时，严禁声称已正确完成权限交集**——默认按拒绝未映射主体访问（仅限明确配置为公开/管理员托管范围的资料）处理并产生告警。
- 支持首次同步、手动同步、定时同步、取消、失败重试和同步历史。
- `externalId`、规范来源键和内容摘要共同确定更新，保持与目标 `documentId` 的稳定绑定。
- 来源更新创建新版本，来源删除按可见策略停用或归档，提供影响预览并留审计。
- 解析与入库复用导入流水线，页面展示抓取失败、解析失败和发布失败的不同阶段。

**验收**

各内置连接器分别完成首次同步、无变化、内容更新、来源删除、限流、凭据失效、取消和恢复场景。验证未映射外部主体、离职与权限同步失败时的默认安全行为。恶意 URL 与越界目录访问被拒绝，重试不产生重复逻辑文档。

### F13 应用发布与 API 调试

**交付内容**

- 应用配置包含名称、描述、欢迎语、推荐问题、知识库范围、模型、检索策略、**所需能力级别（如是否要求图谱就绪）**与工作流版本。
- 提供草稿、测试、发布历史、启用、停用和回退，已发布应用绑定不可变配置版本。
- 生成独立问答入口、嵌入代码和范围化调用凭据，支持过期、撤销、域名限制和速率限制（PostgreSQL 原子计数限流须完成并发与写压力验证，见 §11.3）。
- 独立问答页使用 `/p/:token`，嵌入页使用 `/embed/:token`，两者按对应应用发布身份读取数据。
- 默认分享要求登录并按调用者权限执行。可另建显式访客应用，所有者选择允许对外公开的资料范围并预览影响。
- 访客应用使用受限发布身份，不继承 owner 的其他权限，原文和引用访问同样限定在发布资料范围内。
- API 调试页提供请求编辑、参数验证、真实响应、`requestId`、耗时与复制示例，凭据不写入页面源码或持久化导出。
- 嵌入采用隔离 iframe 和明确的消息 origin 校验，CORS、Cookie 与 CSRF 策略共同验证。
- 依据 ADR-000 决定是否同步交付 OpenAI 兼容接口、Dify 外部知识库接口与对外 MCP Server，如交付须复用同一授权与 §3.1 证据契约。

**验收**

登录应用、访客应用、嵌入与程序接口均可完整问答。发布回退后恢复对应配置，停用应用或撤销 Key 立即阻止新请求，知识库撤权使相关发布范围失效。

### F14 实体知识图谱

**交付内容**

- 从有权限的文档版本与切片抽取实体、类型、别名、关系、描述和逐项证据位置。
- 抽取结果必须能回到原文片段与位置；**仅挂引用 ID 但缺乏原文实质支持的关系不得判定为有效证据**，标记待审校并排除正式回答依据。
- 图谱构建拥有独立 `graph_build.status` 与 `graph_revisions`，与文档基础发布状态解耦；仅明确声明“需要图谱”的应用检查图谱就绪状态。
- 图谱页支持关键词搜索、类型筛选、邻居展开、深度限制、聚焦、缩放、布局、图例、全屏与属性面板。
- 实体和关系详情展示所有当前可访问证据，点击直接进入查看器。对合并、拆分、别名和描述修订保留操作记录与修订号（供评测快照引用）。
- 版本切换与停用更新有效证据视图，删除一个来源不删除仍被其他有效来源支持的实体和关系。
- 检索模式包含向量、关键词与向量混合、图谱、混合图谱，界面解释模式与候选来源。
- 图谱检索先确定关联切片，再进入统一重排和三态门控；跨来源多跳综合回答遵循 §3.1.2，不隐式放宽绿标。
- 实体合并与拆分任务支持重试与恢复，图谱只加载授权范围并分页展开，避免一次下载整个私有知识库。

**验收**

使用跨文档实体、同名异义实体、别名、多来源关系和无依据关系样例验证抽取、审校、合并、检索与溯源。归档一个证据来源后图谱及时变化；图谱构建失败不阻断普通问答应用使用新版文档；跨库实体不泄露名称、关系或计数。

### F15 可视化工作流

**交付内容**

- 基于 Vue Flow 提供拖拽节点、连线、画布缩放、自动布局、撤销重做、复制粘贴、节点搜索与版本化保存。
- 内置开始与输入、变量、问题解析、知识检索、重排、条件分支、有界迭代、模型调用、HTTP、插件调用、证据门控和输出节点。
- 节点声明输入输出类型，连线时校验类型与必填字段，禁止未声明的循环和无界递归。
- 调试支持节点输入输出、分阶段耗时、错误位置、日志、取消和从允许检查点重试，秘密参数始终脱敏。
- 工作流发布绑定不可变节点配置、插件版本、模型和策略，保留发布记录并支持回退及 JSON 导入导出。
- 支持手动、API、应用问答、受控 Webhook 和定时触发，触发凭据可撤销并验证请求完整性与重放窗口。
- 运行有并发、超时、步数、迭代次数和调用预算限制，队列消费者重启后按执行记录恢复。
- 对有外部副作用的节点保存 `dispatchId` 与执行结果，向支持幂等的服务传递幂等键。外部超时且结果不明时进入待核实状态，禁止盲目重试造成重复操作，调试界面提供核实与显式重跑入口。
- 问答输出节点只能接受通过统一门控的答案结构，用户不能通过连线绕过最终来源核验。
- 通用文本生成输出（`synthesized_text`）与知识问答输出分别标识，前者不使用三态已核验标记，输出类型在应用发布与 v1 兼容映射时清晰呈现。

**验收**

客服问答、合同条款核验、文档入库处理三类模板均真实运行。覆盖错误连线、分支、迭代上限、供应商失败、超时、取消、Webhook 重放、发布回退和绕过门控测试。

### F16 插件与模板市场

**交付内容**

- 定义插件 manifest，包含 ID、版本、类型、作者、许可、来源、能力、输入输出 Schema、配置 Schema 与所需权限。
- 插件类型覆盖连接器、解析器、工具与工作流模板，使用统一注册和版本管理机制。
- 支持目录浏览、搜索、分类、详情、安装、启用、停用、升级、回退与卸载，展示依赖和受影响的应用或工作流。
- 内置 OpenAPI 工具、MCP 工具适配器（Client）、连接器样例和工作流模板，并提供开发说明及契约测试。
- 自托管目录维护插件清单，远程目录源由管理员配置，安装固定版本并验证包摘要、来源与许可信息。
- 每个安装实例独立保存凭据和能力授权，安装权限不自动赋予插件全部文档或网络权限。
- **沙箱隔离执行机制（ADR-003 落地要求）**：
  - 实施前必须确定具体隔离运行时方案（例如 gVisor / Firecracker / nsjail / 受限独立执行容器池等），并明确**严禁 API 或插件挂载宿主机 `docker.sock` 获得宿主机控制权**。
  - HTTPS 工具按目的地址策略运行；`stdio MCP` 子进程派生与代码插件必须通过独立沙箱执行器运行，显式约束只读根文件系统、独立临时目录、网络出站白名单、凭据剥离、内存/CPU/PID/文件句柄上限与强制超时终止。
- 插件调用记录版本、输入输出摘要、耗时与状态，输出通过 Schema 和内容校验后进入工作流。
- 工作流固定依赖已安装插件版本，升级不自动改写已发布工作流，卸载时明确处理依赖关系。

**验收**

实际安装、调用、升级、回退和卸载至少一个 OpenAPI 工具、MCP 工具、连接器与模板。完成越界网络、宿主文件访问、`stdio MCP` 子进程越权、资源耗尽、无效输出和插件崩溃测试，均不影响 API 主进程。

### F17 OCR、多模态与复杂版面解析

**交付内容**

- 支持扫描 PDF、混合文本与扫描页 PDF、PNG、JPEG，以及包含复杂表格或图片的现有文档格式。
- 路由器检测文本层、页面结构和配置，选择原生、结构化解析、OCR 或视觉模型适配器。
- **跨语言解析服务协议（ADR-004 落地要求）**：明确 Node ↔ Python（Docling）内部服务接口、认证凭据、任务标识、原件/裁剪图传递方式（共享受控存储或流式上传）、超时取消、幂等重试、引擎与模型版本固定，以及**所有新增 Python 依赖、OCR 语言包与模型权重的许可兼容与离线镜像/权重分发清单**。
- Docling 适配器保留阅读顺序、标题层级、段落、表格、页码和区域坐标，Tesseract 适配器提供中英文 OCR。
- 表格保存标题、表头路径、行列与跨页关系，图表保存原图裁剪、视觉描述与出处，无法可靠识别的值进入审校。
- 定位契约增加 `schemaVersion`、页面尺寸、坐标系、`bbox`、`blockId`、解析引擎、`evidenceOrigin`、`reviewStatus` 与识别信息，继续读取旧位置格式。
- 展示逐页解析结果、缺失页、OCR 原文对照和结构检查，支持人工校正并产生新的解析修订或文档版本。
- 对包含未解析内容的文档，默认不发布为完整可检索版本。明确展示问题页并允许修复后重试。
- OCR 分数仅展示识别器自身的含义，不转换成答案正确率；**未复核 `vlm_description` 不得单独支撑 `green / SUPPORTED`**，未复核 `ocr_text` 按 §3.1.2 处理。
- 复杂 Excel 的公式或数据区合并默认继续明确拒绝；若提供转换预览，必须展示并验证原始坐标映射和值来源后才允许发布。同步补齐 Excel 日期序列号、前导零与格式化数字处理或明确诊断。
- 解析设置提供受限资源、页数、像素、解压体积和超时控制，抵御恶意文件与解压炸弹。

**验收**

中英文扫描、旋转页、双栏排版、跨页表格、图表、混合扫描页和低质量图片分别有合法可再分发样例。支持的内容定位正确，无法解析的内容清楚报告，受损文件和超限任务不能产生“完整成功”的假象，图表误读在未人工复核时无法通过绿标核验。

---

## 6. 前后端实现结构

### 6.1 前端职责与状态

`App.vue` 仅承载全局 Provider，`WorkbenchShell.vue` 负责导航和布局，业务通过路由页接入。保留现有 Naive UI 视觉基础，统一空态、错误态、反馈消息和主题变量。

`apps/web/src/features/` 按 `documents`、`imports`、`retrieval`、`versions`、`chat`、`evaluations`、`models`、`knowledge-bases`、`logs`、`sources`、`apps`、`graph`、`workflows`、`plugins` 与 `parsing` 组织。

| 状态或行为                     | 所有者                        | 消费方式                               |
| ------------------------------ | ----------------------------- | -------------------------------------- |
| 当前用户、工作空间与有效权限   | 认证和工作空间 store          | 页面读取有效能力，权限判定仍由后端负责 |
| 列表筛选、分页与选中资源       | 路由查询参数和页面 composable | 可直接分享和刷新恢复                   |
| 上传队列、单文件取消与批次汇总 | 导入 feature                  | 展示组件调用明确操作                   |
| 引用核验、预览位置与查看器状态 | evidence composable 与查看器  | 问答、检索、评测和图谱复用             |
| 服务端会话与事件流             | chat feature                  | 侧栏与全屏页面共享同一会话             |
| 画布草稿与校验                 | workflow editor store         | 节点组件使用有类型的 props 与 emits    |
| 工作流运行与节点事件           | workflow run composable       | 调试面板按 runId 订阅                  |

组件采用 `<script setup lang="ts">`、组合式 API、只读 props 与有类型事件。派生数据使用 computed，网络请求支持取消，离开页面后清理轮询、订阅和 DOM 事件。大型预览、图谱与画布按路由懒加载。

### 6.2 后端模块与共享包

| 位置                                                             | 职责                                              |
| ---------------------------------------------------------------- | ------------------------------------------------- |
| `apps/api/src/modules/auth`、`workspaces`                        | 账号、会话、邀请、外部身份、API Key、成员与授权   |
| `apps/api/src/modules/knowledge-bases`、`documents`、`citations` | 文档、元数据、版本、原件、切片与证据              |
| `apps/api/src/modules/imports`、`jobs`                           | 暂存、孤儿清理、预解析、入库、任务状态与事件      |
| `apps/api/src/modules/retrieval`、`questions`、`conversations`   | 检索诊断、正式问答、会话与 `LISTEN` 事件分发      |
| `apps/api/src/modules/evaluations`、`feedback`、`observability`  | 评测（含全量快照）、反馈、指标与脱敏日志          |
| `apps/api/src/modules/models`、`sources`                         | 模型配置、Rerank 适配、密钥引用、连接器与同步     |
| `apps/api/src/modules/apps`、`workflows`、`plugins`、`graph`     | 发布、流程、插件注册、沙箱网关及图谱              |
| `apps/api/src/compat/v1`                                         | 既有接口、key 与 v2→v1 证据降级映射兼容层         |
| `apps/api/src/migrations`                                        | 有版本、可校验和可恢复的 SQL 迁移                 |
| `packages/shared/src`                                            | 保留 v1 契约，新增 v2 领域契约、证据来源/复核类型 |
| `packages/doc-parser/src`                                        | 原生、结构化、OCR、视觉适配器与版本化位置映射     |
| `packages/rag-core/src`                                          | 候选生成、排名诊断、门控、歧义保护、策略与网关    |
| `packages/eval-engine/src`                                       | 通用题集、指标、全量快照、运行比较与确定性校验    |
| `packages/workflow-engine`                                       | 新增有类型的执行图、检查点、预算、取消和节点协议  |
| `packages/plugin-sdk`                                            | 新增 manifest、插件能力、配置、协议与契约测试工具 |

业务控制器、队列消费者和测试共用服务层，检索测试与正式问答复用相同检索和门控实现，避免页面与后台各自计算分数。

---

## 7. 数据模型与状态机

### 7.1 资源与关系

下表定义需要持久化的业务实体。可合并存储结构，但必须保留权限边界、证据来源资格、版本引用和唯一性约束。

| 领域 | 实体 | 核心关系与约束 |
| --- | --- | --- |
| 身份 | `users`、`sessions`、`invitations`、`api_keys`、`external_identities`、`external_acl_mappings` | Key 有 scope、到期与撤销时间，凭据不可逆校验存储；外部身份与 ACL 映射支持解绑与失败标记 |
| 空间 | `workspaces`、`memberships`、`knowledge_bases`、`knowledge_base_grants`、`acl_revisions` | 资源含 `workspaceId`；成员/授权变更递增 `aclRevision` |
| 文档 | `documents`、`versions`、`assets`、`staging_assets`、`legacy_document_keys` | `documentId` 稳定、`versionId` 不变；暂存资源支持到期与事务回滚孤儿清理 |
| 解析 | `parse_revisions`、`parse_blocks`、`chunks`、`chunk_annotations`、`annotation_revisions` | 块/切片带 `evidenceOrigin`、`reviewStatus`、`engine`、`engineVersion`、`verifiedAt`；注释变更产生修订号 |
| 索引 | `index_revisions`、`chunk_embeddings` | 按 ADR-002 管理 `profile`/维度隔离与索引上限；重建成功后原子切换 active revision |
| 元数据 | `metadata_fields`、`document_metadata`、`metadata_revisions` | 按知识库定义并校验类型，修改留审计与修订号 |
| 任务与事件 | `jobs`、`job_attempts`、`job_events`、`event_logs`、`import_batches` | 幂等键、尝试次数、取消状态；持久事件表配单调 `seq` 支撑断线续传与 `NOTIFY` 唤醒 |
| 问答 | `conversations`、`messages`、`question_runs`、`decisions`、`decision_sources`、`retrieval_runs` | 决定关联问题、全量配置/来源快照与实际调用明细，保留既有 `decisions.id` |
| 评测 | `evaluation_sets`、`evaluation_set_revisions`、`evaluation_cases`、`evaluation_runs`、`evaluation_run_snapshots`、`evaluation_results` | 快照含文档版本、索引、模型、策略、工作流、注释、元数据、图谱、运行身份与 `aclRevision` |
| 模型 | `model_configs`、`model_config_revisions`、`secret_refs`、`retrieval_policy_revisions` | 公开配置与秘密引用分离，Rerank 记录适配版本，修订不可变 |
| 数据源 | `data_sources`、`source_bindings`、`sync_runs`、`sync_items` | source 与 `externalId` 唯一绑定目标文档；记录来源 ACL 同步状态 |
| 图谱 | `entities`、`entity_aliases`、`relations`、`graph_supports`、`graph_builds`、`graph_revisions` | 独立记录图谱构建状态；有效关系绑定原文切片、位置与 `reviewStatus` |
| 应用 | `applications`、`app_revisions`、`app_publications`、`share_grants`、`rate_limit_buckets` | 发布绑定不可变修订与所需能力级别；分享仅限显式范围；PG 限流桶原子计数 |
| 工作流 | `workflows`、`workflow_revisions`、`workflow_runs`、`node_runs`、`workflow_checkpoints`、`dispatch_ledger` | 固定节点/插件/配置版本；外部副作用保存 `dispatchId` 与幂等状态 |
| 插件 | `plugin_sources`、`plugin_packages`、`plugin_installs`、`plugin_grants`、`plugin_invocations` | 版本固定、摘要校验、安装隔离到空间、能力显式授予 |
| 审计 | `feedback`、`audit_events`、`metric_rollups`、`export_jobs` | 详情与聚合使用相同数据范围，清理有保留期 |

唯一生效版本约束由现有 `key` 维度迁移到 `documentId` 维度。需要强一致的资源在事务内再次校验归属、状态和 revision。

### 7.2 状态机（解耦基础发布与派生任务）

| 对象 | 状态 | 主要规则 |
| --- | --- | --- |
| 文档版本 | `queued`、`processing`、`ready`、`active`、`archived`、`failed`、`cancelled` | `ready` 检查基础解析与向量后发布；`active` 唯一；不因未要求图谱而阻塞 |
| 后台任务 | `queued`、`running`、`cancel_requested`、`succeeded`、`failed`、`cancelled` | 取消请求需 worker 确认，成功与取消竞态由事务裁决 |
| 索引修订 | `building`、`validating`、`active`、`superseded`、`failed` | 新索引成功后替换引用，失败不移除旧索引 |
| 图谱构建 | `not_enabled`、`queued`、`building`、`ready`、`failed`、`stale` | 独立于文档版本发布；仅要求图谱的应用校验 `ready` |
| 证据复核 | `unreviewed`、`approved`、`rejected` | 未复核视觉/OCR 不得单独支撑 `green` |
| 评测运行 | `queued`、`running`、`completed`、`failed`、`cancelled`、`invalidated` | 语料/注释/元数据/图谱/权限快照变化显式标 `invalidated` |
| 工作流修订 | `draft`、`published`、`archived` | 已发布修订不可原地改写 |
| 插件安装 | `installed`、`enabled`、`disabled`、`upgrading`、`failed`、`removed` | 已发布工作流依赖检查先于卸载与版本切换 |
| 副作用投递 | `pending`、`succeeded`、`failed`、`uncertain` | 超时且结果不明进入 `uncertain`，禁盲目重试 |
| 反馈 | `open`、`in_progress`、`resolved`、`dismissed` | 状态变化记录操作者与说明 |

业务任务表负责用户可见状态，`pg-boss` 负责投递。入队与创建任务保持事务一致，所有 worker 操作按任务及目标修订幂等。

---

## 8. API 契约、事件分发与兼容

### 8.1 公共协议与事件分发架构

- **生产同源 `/api` 前缀映射与 SPA Fallback**：
  - 当前 `apps/web/src/api/pinrag.ts` 使用 `'/api'` 前缀，仅靠 Vite dev proxy 剥离，后端路由挂在根路径 `/health`、`/v1/*`。
  - 生产镜像或反向代理层必须显式处理 `/api/*` → `/*` 转发；前端静态托管的 SPA history fallback **必须明确排除** `/api`、`/v1`、`/v2`、`/health` 等后端路径。
- 列表采用 `cursor`、`limit` 与稳定排序，返回 `items`、`nextCursor` 和按授权范围计算的 `total`。
- 变更接口支持资源 `revision` 或 `If-Match`，防止覆盖他人的更新。
- 导入、发布、重试、回滚、问答提交与工作流运行支持幂等键，同一键不同载荷返回冲突。
- 异步接口返回 `taskId` 或 `runId`，事件包含递增 `seq`、时间、阶段、计数、资源身份与脱敏错误。
- v2 问答支持同步响应和异步事件模式。异步模式分配 `requestId`、`taskId` 与 `messageId`，返回 `202`，最终决定沿用同一 `requestId`。取消按请求身份操作，重复请求不插入重复消息。
- **SSE 多实例分发与 PostgreSQL 连接预算**：
  - SSE 是 HTTP 长连接，**不得为每个客户端独占一个 PostgreSQL 连接**。
  - 每个 API 实例使用**独立于业务查询 `Pool` 的专用监听连接**执行 `LISTEN`，在内存向本实例已授权的 SSE 客户端分发。
  - `NOTIFY` 严格限制在 **PostgreSQL 16 默认 `< 8000` 字节**内，仅传递事件 ID/频道/序号，不承载完整业务载荷。
  - 持久事件表（`event_logs` / `job_events`）负责断线按 `lastSeq` 续传与权限复核；监听连接必须实现断线自动重连、重连后按 `lastSeq` 补拉断档事件，并在 `onModuleDestroy()` 中显式关闭。
  - 明确配置业务查询 `Pool`、`pg-boss` 与专用监听连接的预算上限。
- 错误对象统一包含 `requestId`、`code`、`message`、`retryable` 与经授权过滤的 `details`；至少定义 `VALIDATION_ERROR`、`UNAUTHENTICATED`、`FORBIDDEN`、`NOT_FOUND`、`SOURCE_SUPERSEDED`、`REVISION_CONFLICT`、`PROFILE_MISMATCH`、`PROVIDER_ERROR`、`TASK_CANCELLED`、`LIMIT_EXCEEDED`。
- 无权限查询引用和来源使用不暴露存在性的 `404`。已授权但引用失效时 v2 返回 `410`（`SOURCE_SUPERSEDED`），v1 保留原有 `404` 兼容行为。
- 原件与图片资源支持受控 MIME、下载名称、Range 和缓存失效，禁止共享缓存泄露私有内容。

### 8.2 端点清单

| 领域 | 主要端点 |
| --- | --- |
| 账号与会话 | `POST /v2/auth/login`、`POST /v2/auth/logout`、`GET /v2/auth/me`、`POST /v2/auth/change-password`、`GET /v2/auth/sessions`、`DELETE /v2/auth/sessions/:id` |
| 邀请与外部身份 | `POST /v2/workspaces/:id/invitations`、`DELETE /v2/invitations/:id`、`POST /v2/invitations/:token/accept`、`GET/PUT /v2/workspaces/:id/external-identities` |
| 空间与成员 | `GET/POST /v2/workspaces`、`GET/PATCH /v2/workspaces/:id`、`GET/POST /v2/workspaces/:id/members`、`PATCH/DELETE /v2/workspaces/:id/members/:userId` |
| 知识库 | `GET/POST /v2/knowledge-bases`、`GET/PATCH/DELETE /v2/knowledge-bases/:id`、`GET/PUT /v2/knowledge-bases/:id/grants` |
| 元数据 | `GET/POST /v2/knowledge-bases/:id/metadata-fields`、`PATCH/DELETE /v2/metadata-fields/:fieldId`、`PATCH /v2/documents/:id/metadata`、`POST /v2/documents/batch-metadata` |
| 文档 | `GET/POST /v2/knowledge-bases/:id/documents`、`GET/PATCH/DELETE /v2/documents/:id`、`GET /v2/documents/:id/versions` |
| 版本 | `POST /v2/documents/:id/versions`、`GET /v2/versions/:id`、`GET /v2/versions/:id/diff`、`POST /v2/versions/:id/publish`、`POST /v2/versions/:id/rollback` |
| 原件与切片 | `GET /v2/versions/:id/original`、`GET /v2/versions/:id/preview`、`GET /v2/versions/:id/blocks`、`GET /v2/versions/:id/chunks`、`GET /v2/chunks/:id`、`PATCH /v2/chunks/:id/annotations`、`GET /v2/citations/:id` |
| 导入与审校 | `POST /v2/imports`、`POST /v2/imports/:id/files`、`POST /v2/imports/:id/preview`、`POST /v2/imports/:id/commit`、`DELETE /v2/imports/:id`、`POST /v2/versions/:id/parse-revisions`、`PATCH /v2/parse-blocks/:id/review` |
| 任务 | `GET /v2/jobs`、`GET /v2/jobs/:id`、`GET /v2/jobs/:id/events`、`POST /v2/jobs/:id/retry`、`POST /v2/jobs/:id/cancel` |
| 检索 | `POST /v2/retrieval-tests`、`GET /v2/retrieval-tests`、`GET /v2/retrieval-tests/:id`、`POST /v2/retrieval-policies`、`POST /v2/retrieval-policies/:id/publish` |
| 问答与会话 | `POST /v2/questions`、`GET /v2/questions/:requestId/events`、`POST /v2/questions/:requestId/cancel`、`GET /v2/decisions/:id`、`GET/POST /v2/conversations`、`GET/PATCH/DELETE /v2/conversations/:id`、`GET/POST /v2/conversations/:id/messages`、`GET /v2/conversations/:id/events`、`POST /v2/conversations/:id/exports` |
| 评测 | `GET/POST /v2/evaluation-sets`、`GET/PATCH /v2/evaluation-sets/:id`、`GET/POST /v2/evaluation-sets/:id/cases`、`PATCH/DELETE /v2/evaluation-cases/:id`、`POST /v2/evaluation-runs`、`GET /v2/evaluation-runs/:id`、`GET /v2/evaluation-runs/:id/results`、`POST /v2/evaluation-runs/compare` |
| 模型与状态 | `GET/POST /v2/model-configs`、`PATCH/DELETE /v2/model-configs/:id`、`POST /v2/model-configs/:id/test`、`POST /v2/index-rebuilds`、`GET /v2/system/status`、`GET /v2/system/capabilities` |
| 数据源 | `GET/POST /v2/data-sources`、`GET/PATCH/DELETE /v2/data-sources/:id`、`POST /v2/data-sources/:id/test`、`POST /v2/data-sources/:id/preview`、`POST /v2/data-sources/:id/sync`、`GET /v2/data-sources/:id/runs` |
| 日志与反馈 | `GET /v2/logs`、`GET /v2/logs/:requestId`、`GET /v2/metrics`、`GET/POST /v2/feedback`、`PATCH /v2/feedback/:id`、`POST /v2/exports`、`GET /v2/exports/:id` |
| 应用与凭据 | `GET/POST /v2/apps`、`GET/PATCH /v2/apps/:id`、`POST /v2/apps/:id/publish`、`POST /v2/apps/:id/unpublish`、`POST /v2/apps/:id/rollback`、`GET/POST /v2/apps/:id/shares`、`DELETE /v2/shares/:id`、`GET/POST /v2/api-keys`、`DELETE /v2/api-keys/:id` |
| 发布运行入口 | `GET /v2/published-apps/:token`、`POST /v2/published-apps/:token/questions`、`GET /v2/published-apps/:token/questions/:requestId/events`、`POST /v2/published-apps/:token/questions/:requestId/cancel`、`GET /v2/published-apps/:token/citations/:id` |
| 图谱 | `GET /v2/knowledge-bases/:id/graph`、`POST /v2/knowledge-bases/:id/graph/rebuild`、`GET/PATCH /v2/entities/:id`、`GET/PATCH /v2/relations/:id`、`POST /v2/entities/merge`、`POST /v2/entities/:id/split`、`GET /v2/graph-supports/:id` |
| 工作流 | `GET/POST /v2/workflows`、`GET/PATCH/DELETE /v2/workflows/:id`、`GET /v2/workflows/:id/revisions`、`POST /v2/workflows/:id/validate`、`POST /v2/workflows/:id/publish`、`POST /v2/workflows/:id/rollback`、`POST /v2/workflows/:id/runs`、`GET /v2/workflow-runs/:id`、`GET /v2/workflow-runs/:id/events`、`POST /v2/workflow-runs/:id/cancel` |
| 触发器与插件 | `GET/POST /v2/workflows/:id/triggers`、`PATCH/DELETE /v2/workflow-triggers/:id`、`POST /v2/webhooks/:token`、`GET /v2/plugins/catalog`、`GET/POST /v2/plugin-sources`、`GET/POST /v2/plugin-installs`、`PATCH/DELETE /v2/plugin-installs/:id`、`POST /v2/plugin-installs/:id/test`、`GET /v2/plugin-invocations/:id` |

对应契约在 `packages/shared` 中定义并生成 OpenAPI。表中的复合 HTTP 方法代表分别实现的操作，不是运行时路径语法。

### 8.3 v1 兼容规则

- `GET /health` 保留现有必要字段（`status`、`embedding: 'hash' | 'remote'`、`rerank`、`generation`），不公开新增秘密信息与内部拓扑。
- `/v1/documents` 返回既有版本视图，`/v1/documents/:id` 的 `id` 继续表示 `versionId`。
- v1 上传 `key` 仅映射到默认迁移知识库中的明确逻辑文档。迁移后有歧义的 `key` 返回冲突并提供受控处理入口，不猜测目标。
- `/v1/questions` 保留三态、`reason`、`answer`、`citations`、`generationCalled` 与 `requestId`，**新增证据类型严格按 §3.1.4 降级映射**。
- 现有 `API_TOKEN` 兼容为默认空间内受限的机器身份，不获得新管理接口或其他空间的权限。生产浏览器改用会话，不沿用代理自动注入根级令牌的方式。
- 保留现有 CLI、demo 和 integration 调用测试，给出 v2 调用示例与迁移说明。

### 8.4 关键资源输入输出

所有资源都从认证身份与服务端关系中核对 `workspaceId`，客户端提交的资源 ID 不能替代授权。

| 操作 | 必须明确的输入 | 必须返回或持久化的输出 |
| --- | --- | --- |
| 创建与更新文档 | `knowledgeBaseId`、UTF-8 `displayName`，新建不带目标 `documentId`，更新显式带 `documentId` | `documentId`、`versionId`、`originalFilename`、状态、`revision`、任务身份 |
| 导入预览 | 暂存文件身份、格式、`headerRows`、解析引擎、OCR 和切片参数 | `parseRevisionId`、预览块、坐标、问题页、切片数量、限制与参数快照 |
| 发布与回滚 | `versionId`、预期资源 `revision`、发布模式，回滚指定来源版本 | 新生效 `versionId`、`indexRevisionId`、`graphBuildStatus`、失效引用范围与审计事件 |
| 检索测试 | `question`、知识库范围、元数据条件、策略草稿、诊断选项 | `testId`、范围与统计快照、候选分项、过滤原因、门控前置判断、歧义检查记录与真实调用 |
| 正式问答 | `question`、可选 `conversationId`、应用或知识库范围、同步或异步模式 | `requestId`、最终三态与原因、可空答案、引用（含 `evidenceOrigin`/`reviewStatus`）、全量快照、调用摘要 |
| 图谱查询 | 知识库范围、关键词、种子实体、关系类型、深度与分页 | 授权节点与边、当前有效证据、下一游标、范围和 `graphRevision` |
| 会话消息 | `conversationId`、用户问题、幂等键 | `messageId`、运行状态、检索问题、最终决定、引用有效状态 |
| 评测运行 | 题集 `revision`、运行身份、全量环境与 `aclRevision` 快照 | `runId`、`taskId`、逐题结果、指标分子分母、对比可用性与失效状态 |
| 数据源同步 | `dataSourceId`、手动或计划触发、增量游标 | `runId`、来源项、增改删计数、ACL 映射状态、目标文档映射、阶段错误和新游标 |
| 应用发布 | 应用草稿 `revision`、发布范围、所需能力级别、模型或工作流 `revision`、访问模式 | `publicationId`、不可变配置、访问入口、scope 与可撤销分享 |
| 插件安装 | `sourceId`、`pluginId`、精确版本、能力授权、沙箱配置和秘密引用 | `installId`、已验证摘要、安装状态、权限、依赖与测试结果 |
| 工作流运行 | 发布 `revision` 或调试草稿、输入、调用身份与预算 | `runId`、`taskId`、节点事件、检查点、输出类型与副作用 `dispatchId` 状态 |

客户端响应中不返回秘密字段。时间使用 UTC 标准时间，坐标标明单位与坐标系，分数标明定义，不能把 BM25 值、相似度和识别分数混作同一种百分比。

---

## 9. 核心执行链路

### 9.1 导入、解析、发布与派生图谱解耦

认证和范围校验 → 暂存（`staging_assets`）与资源限制检查 → 预解析与参数确认 → 创建文档或目标版本 → 事务内关联资源、创建任务并入队（失败补偿清理）→ 解析与 OCR → 结构化块与切片（标注 `evidenceOrigin` 与 `reviewStatus`）→ 核验坐标和覆盖情况 → 向量索引修订构建 → 基础发布前状态复核 → 原子切换 `active` → 发出索引与引用失效事件 → 异步触发图谱构建（仅启用时）。

**图谱构建失败不回滚已通过基础检查的文档发布**，仅将对应 `graph_builds` 标记为 `failed`；仅在应用显式声明“需要图谱就绪”时，该应用才拒绝将未就绪图谱视作满足依赖。

### 9.2 问答与证据

认证 → 应用和知识库范围 → 会话上下文权限检查 → 明确当前检索问题 → 固定本次生效版本、索引、注释、元数据、图谱与权限快照 → 关键词、向量或图谱召回 → 独立冲突/歧义检查 → 重排 → 确定性门控（校验 `evidenceOrigin` 与 `reviewStatus`）→ 允许时调用最终生成 → 原文核验 → 再次检查来源有效性 → 持久化结果 → 发送最终响应。

问答、检索测试、评测和工作流的知识问答节点共享该链路。供应商故障返回可区分的错误，不能计作库外拒答。

### 9.3 版本切换与撤权

事务更新生效版本或授权 → 更新资源 `revision` / `aclRevision` → 使旧缓存和分享范围失效 → 终止不再有权访问的 SSE 订阅 → 后台任务在下一检查点复核 → 旧会话展示历史或失效状态。

图谱和指标查询基于有效来源与当前权限，异步物化尚未更新时也通过实时过滤阻止泄露或引用旧版。

---

## 10. 数据迁移与恢复

1. 先登记现有 schema、版本数、切片数、`decisions` 数量、上传卷和所有 ID，生成迁移前校验记录。
2. 创建数据库与上传资源的一致备份，并实际验证备份可以在隔离环境恢复。
3. 增加迁移记录表与逐版本迁移文件，先做增量建表和可空字段，再回填、校验，最后加唯一与外键约束。
4. 创建默认工作空间与知识库，为现有 `key` 建立 `documentId` 映射，保留所有 `versions.id`、`chunks.id` 和 `decisions.id`。
5. 保存原先 `active`、`archived`、`failed` 与 `queued` 状态，处理中任务按幂等键接续，迁移不自动重新发布归档版本。
6. 回填原件 `asset` 和来源关系，标记历史解析切片的 `evidenceOrigin` 为 `native_text`、`reviewStatus` 为 `approved`（按当时实际解析方式核实），并对缺失文件、缺失名称或含歧义 `key` 生成可修复清单，禁止伪造信息。
7. 为 Hash 或远程配置建立 `profile`、维度与索引修订映射（按 ADR-002），异常项明确报告并进入重建流程。
8. 为 v1 建立兼容映射并同时验证新旧接口，切换生产 Web 到会话认证。
9. 用迁移前后的数量、摘要、ID、有效版本及 30 题结果做一致性检查，并演练回退。

旧版本程序回退必须使用与旧 schema 兼容的恢复方案。已有新业务写入后，先备份新数据并记录差异，再执行经验证的恢复步骤，不直接运行破坏性 down migration。历史中文 `key` 冲突只能依据现存原件和管理员确认拆分。

---

## 11. 依赖、构建、部署与容量

### 11.1 部署与完整 Web 构建链路修复

- **构建上下文与清单修复**：
  - 更新 `.dockerignore`（当前 `**` 默认排除未放行 `apps/web/`），显式放行 `apps/web/` 及必要配置与源码。
  - 更新 `Dockerfile`，在安装前复制 `apps/web/package.json`（及后续新增 `packages/workflow-engine`、`packages/plugin-sdk` 等清单），构建时使用 **`pnpm --filter @pinrag/web --fail-if-no-match build`** 并显式断言输出产物存在（如 `test -f apps/web/dist/index.html`），避免因过滤器未匹配而静默退出码为 0。
  - 根 `tsconfig.json` 未包含 Web，须同时独立执行 `typecheck:web`。
  - 将前端静态产物打包入运行镜像，配置同源 `/api/*` → 后端根路径转发与 SPA history fallback（排除 `/api`、`/v1`、`/v2`、`/health`）。
- **依赖来源策略与锁文件治理**：
  - 当前本地 `pnpm-lock.yaml` 含 **139 条 `registry.npmmirror.com`** 显式 tarball（`HEAD` 为 0 条），均带完整性摘要。须统一团队/CI/离线构建的 registry 策略（明确使用官方源还是统一镜像源并记录理由），验证干净环境安装与离线缓存分发。
- **双 Compose Profile 编排**：
  - 基础 Compose 保留 `app` 和 `postgres`（默认离线无密钥可用）。
  - 完整功能 Compose profile 增加 Docling/OCR 解析服务与 ADR-003 选定的插件沙箱执行器。
  - 解析服务与执行器仅在内部网络提供受控接口，非 root、最小权限、资源限制、独立临时存储，严禁挂载宿主机 `docker.sock`。
- 原件、暂存、解析产物、数据库与主密钥分别具有持久化和备份说明，主密钥通过部署秘密管理注入。
- 配置健康检查与能力状态，分别报告数据库、连接池/队列、解析器、沙箱和已配置模型，避免整体“在线”掩盖部分功能不可用。

### 11.2 配置与能力协商

服务端提供上传大小、支持格式、最大页数、解析器、模型角色、Rerank 适配器、图谱、插件执行器、Cookie 安全模式、允许内网 HTTP 地址范围与工作流预算等能力信息。

高级能力缺少依赖时页面显示具体配置要求与诊断结果。该状态可以用于部署说明，但不能作为已经通过相应功能验收的依据。

### 11.3 性能、容量与 PostgreSQL 混合负载验证

- 记录导入量、切片数、并发、部署资源、连接池配置、各阶段延迟及错误率，给出可复现压测脚本与原始报告。
- 增加 100 条以上文档版本与 5,000 个以上切片的数据集，验证分页、统计、索引和资源控制，不通过截断返回假成功。
- 中文 BM25 与向量候选生成在授权范围内执行，先通过 ADR-001 等价性与歧义对抗集测试，再切换数据库检索实现。
- **PostgreSQL 混合负载验证**：针对同一 PG 实例同时承载在线检索（含向量索引）、`pg-boss` 队列、事务写入、**PG 原子计数限流**与**单监听连接 `LISTEN/NOTIFY` 扇出**的场景执行混合压测，验证连接池隔离预算与尾延迟退化点。
- 大图、切片和日志按需加载，原件和图谱不一次性拉取全部内容。图谱与工作流画布使用真实数据测试交互性能。
- 性能报告给出测试条件和分位数，资源不足时明确限流或拒绝，不承诺未经测量的性能数字。

---

## 12. 执行工作分解

本节仅说明工程依赖，不构成交付分期。全部条目属于同一次完整交付；允许并要求在每项依赖完成后立即运行对应回归与集成检查。

1. **固定基线与修复独立缺陷**：锁定当前回归样例与未提交改动，先行推进 F01（含编码与 Multer 字节限制）、F02、Web `headerRows`、`.dockerignore`/`Dockerfile`/生产 `/api` 托管、锁文件源策略、暂存孤儿清理及 DOCX 兼容保护测试。
2. **闭合核心与外围 ADR**：完成 ADR-000（旧规划变更与生态取舍）、ADR-001（中文 BM25 与截断歧义一致性）、ADR-002（pgvector 维度与索引）、ADR-003（沙箱隔离技术）、ADR-004（Docling 协议与许可）。
3. **建立契约、迁移与安全底座**：v2 契约与 v1 降级映射、证据来源/复核状态、迁移框架、资源身份、认证授权、`aclRevision`、Cookie/受控 HTTP 策略、服务端错误、`event_logs` 与 `LISTEN` 断线补发协议。
4. **文档、版本、解析与模型服务**：原件、版本、解析、索引重建、任务、Rerank 异构适配与模型配置，接入迁移和 v1 适配。
5. **检索、问答、评测与观测链路**：数据库 BM25/混检与独立歧义检查、正式问答、会话、日志、反馈与全量快照评测。
6. **外围高级能力接入**：数据源与外部身份映射（F12）、图谱与独立就绪状态（F14）、工作流与副作用台账（F15）、插件市场与沙箱（F16）、Docling/OCR/视觉解析与审校（F17）。
7. **全量前端路由、应用发布与跨入口一致性**：全部 17 路由与交互、登录/访客/嵌入/API 调试，验证权限、证据资格与取消恢复一致。
8. **完整部署、迁移恢复与压力测试**：干净 Docker Web 镜像构建访问验证、完整 profile 部署、备份恢复演练、安全与混合负载压测。
9. **最终全量验收与文档同步**：按 F01—F17 和跨模块场景逐项验收，生成最终报告并同步更新 `PROJECT_PLAN.zh-CN.md`、`README.zh-CN.md` 与开发部署文档。

遇到外部凭据或真实服务不可达时继续完成其他独立工作，明确记录未验证的集成，不用占位实现或跳过测试伪装成全部完成。

---

## 13. 测试与验收矩阵

### 13.1 分功能验收

| 编号 | 核心自动化证据 | 集成或界面证据 |
| --- | --- | --- |
| F01 | Unicode/Emoji/长中文身份、Multer 字段限额、显式更新、去重与旧映射测试 | 两个中文文件同时生效，更新仅影响选定文档 |
| F02 | Hash、remote、未知值与断连状态契约测试 | 状态、供应商、模型及模式标签与后端一致 |
| F03 | 各格式定位、`schemaVersion` 兼容、越权、失效 `410`/`404` 和 Range 测试 | 四个入口跳到同一位置，原文/切片联动，来源与复核标识清晰 |
| F04 | 批次、1—8 行表头、日期/前导零提示、回滚孤儿清理、幂等、取消与恢复测试 | 混合批次逐项成功失败，进度与日志真实 |
| F05 | 分数分解、#11 以外冲突切片歧义对抗、过滤原因、草稿隔离与策略测试 | >5,000 切片等价与门控一致性、双组对比与发布生效 |
| F06 | 单一 active、并发切换、旧任务竞争、图谱失败不阻断基础发布与回滚测试 | 时间线、差异、发布、失效和回滚完整操作 |
| F07 | 持久化、多轮歧义、多轮综合不标绿、撤权、取消和红标零最终生成断言 | 刷新恢复、侧栏同步、澄清、反馈和导出 |
| F08 | 通用题集、指标分母、全量快照（注释/元数据/图谱/ACL）、不可比标记与 `invalidated` 测试 | 30 题及自定义题集运行、失败定位与导出 |
| F09 | 密钥不可读、受控 HTTP 白名单、Rerank 异构适配/缺项拒收、维度上限与重建测试 | 本地、内网 HTTP 与已配置远程模型连接、重建与切换 |
| F10 | 完整角色矩阵、Cookie 模式、跨空间、跨库与 `aclRevision` 撤权测试 | 四角色界面与直接调用接口结果一致 |
| F11 | 日志脱敏、非成功请求记录、聚合一致、保留期和导出授权测试 | 明细可核对指标，反馈流转并转为题目 |
| F12 | 各连接器契约、外部身份映射/离职/同步失败拒收、增量、删除、限流与 SSRF 测试 | 五类来源真实同步和来源位置核对 |
| F13 | 发布修订、Key scope、PG 限流并发、停用、分享、origin 与 v1 映射测试 | 登录、访客、嵌入及 API 入口完整问答 |
| F14 | 抽取证据实质校验、关系有效性、版本更新、独立构建状态与隔离测试 | 实体搜索、邻居展开、维护、图谱问答及来源跳转 |
| F15 | 图校验、类型、预算、恢复、取消、副作用 `uncertain` 态和门控测试 | 三类模板、调试、触发、发布和回退 |
| F16 | manifest、能力授权、包校验、`stdio MCP`/代码沙箱逃逸与资源限制测试 | 安装、调用、升级、回退和依赖卸载流程 |
| F17 | OCR、Docling 协议、坐标映射、未复核 VLM 禁标绿、缺页、Excel 拒绝与资源限制测试 | 中英文扫描、复杂版面、表格和图表核验 |

### 13.2 必测跨模块场景

1. 从长中文/Emoji 文件导入，设置 2 行表头预览，发布版本，检索测试，再问答并打开精确引用。
2. 上传新版失败或事务回滚时旧版继续服务且无孤儿文件，成功切换后旧会话引用在 v2 返回 `410`（v1 为 `404`），再回滚并核验新版本身份。
3. 将一次错误反馈转为评测题，修改切片关键词注释或元数据后重跑，验证快照差异、引用位置与三态结果。
4. Embedding 变更构建新索引，构建期间继续问答，切换前后均不存在维度混用；验证超 2,000/4,000 维处理策略。
5. 飞书或网页同步更新来源，验证已映射/未映射用户可见性、版本、图谱、应用问答与评测范围状态。
6. 工作流调用沙箱插件并返回知识问答，最终结果保留门控、来源、`requestId` 与完整调用轨迹；通用输出不得以已核验标绿。
7. 用户在运行、SSE 订阅、导出或分享过程中被撤权，后续访问和新数据发送立即停止或在安全检查点终止。
8. 同一实体存在于不同权限知识库，图谱、搜索、候选数与日志均不暴露未授权部分。
9. 扫描 PDF 部分页失败或图表 VLM 误读数字（未复核）时，任务明确报告且不会产生虚假 `green / SUPPORTED`。
10. 供应商超时、Rerank 缺项、队列重启、重复请求、SSE 监听断线重连与 `lastSeq` 补发、取消与重试后，不产生重复版本、重复发布或重复外部副作用。
11. **干净 Docker 构建验证**：放行 `apps/web/` 后执行带 `--fail-if-no-match` 的构建，真实启动容器并访问 `/api/*`、所有深层前端路由刷新、静态资源路径、空数据与无权限状态。
12. 发布访客应用后更改知识库权限或停用分享，问答、引用、原件与嵌入入口一致失效。
13. **v1 降级映射验证**：分别向 `/v1/questions` 与 `/v1/citations/:id` 请求涉及未复核 OCR、VLM 描述、图谱与综合生成的数据，确认绝不错误返回 v1 `green`。
14. **召回截断歧义对抗测试**：在 >5,000 切片语料中构造排名第 11 位以外仍存在同条件冲突切片的查询，确认不会误判为 `green`。
15. **PostgreSQL 混合负载验证**：在线检索、导入队列、原子限流与 SSE `LISTEN` 并发下连接池不耗尽且错误可控。

### 13.3 测试命令与产物

保留当前已存在的验证入口：

```powershell
pnpm run typecheck:web
pnpm run build
pnpm run check
pnpm run demo
pnpm run integration
```

实施时新增下列脚本并实现其实际行为，当前仓库尚不具备这些脚本：

```powershell
pnpm run db:migrate
pnpm run admin:bootstrap
pnpm run test:unit
pnpm run test:integration
pnpm run test:e2e
pnpm run test:security
pnpm run test:acceptance
```

- 前端使用 Vitest、Vue Test Utils 和 Playwright，后端保留现有 Node 测试并补充服务、契约、并发和数据库测试。
- 自动化可使用确定性供应商与连接器 fixture 复现错误，但须同时交付真实服务 smoke test 脚本和实际集成记录。
- 测试数据库、上传路径和外部测试租户与已有业务数据隔离，清理仅删除本次测试创建且可识别的资源。
- 测试报告关联功能编号、ADR 编号、用例、运行配置与结果，失败或未执行项如实列明。
- 文档修订时未执行上述业务验收或 Docker 构建，不能把本文清单视为测试已通过。

---

## 14. 完成定义与交付清单

### 14.1 决策与基础修复闭合

- [ ] ADR-000 旧规划变更、路线图差异（OIDC / OpenAI 兼容 / MCP Server / Dify 外部库 / 企微钉钉）同步文档
- [ ] ADR-001 中文 BM25 选型、统计范围与歧义检查一致性验证
- [ ] ADR-002 pgvector 维度隔离、索引策略及 2,000/4,000 维上限处理
- [ ] ADR-003 插件与 `stdio MCP` 沙箱执行器选型与逃逸验证
- [ ] ADR-004 Docling / OCR 跨语言服务协议、许可与离线分发清单
- [ ] `.dockerignore`、`Dockerfile`、`--fail-if-no-match`、生产 `/api` 与 SPA fallback、`pnpm-lock.yaml` 源策略修复

### 14.2 逐项功能完成

- [ ] F01 中文文件名、UTF-8 `displayName`/字段限额、文档身份与历史冲突修复
- [ ] F02 向量服务标识、契约与状态展示修复
- [ ] F03 文档详情、原件、切片、预览回退与证据查看器
- [ ] F04 批量导入、表头参数、孤儿文件清理、预解析与任务中心
- [ ] F05 检索测试、中文 BM25 扩容、歧义保护、诊断与策略管理
- [ ] F06 版本差异、基础/派生状态解耦、发布、归档与回滚
- [ ] F07 独立问答、持久化会话、多轮解析与导出
- [ ] F08 通用题集、全量快照（含注释/元数据/图谱/ACL）、质量评测与对比
- [ ] F09 模型设置、受控内网 HTTP、Rerank 异构适配、秘密管理与索引重建
- [ ] F10 多知识库、元数据、身份、Cookie 安全模式与服务端隔离
- [ ] F11 日志、真实指标、反馈与导出
- [ ] F12 所有约定的内置数据源、外部身份/ACL 映射与增量同步
- [ ] F13 应用发布、分享、嵌入、API Key、PG 限流与调试
- [ ] F14 实体关系抽取、证据核验、图谱交互、维护与图谱检索
- [ ] F15 拖拽工作流、副作用台账、调试、执行、触发与版本
- [ ] F16 插件市场、SDK、内置内容与已选型隔离执行
- [ ] F17 OCR、多模态、复杂版面、跨语言协议、定位与审校

### 14.3 共同交付

- [ ] 前后端实现、v2/v1 共享契约、OpenAPI 和数据库迁移共同提交
- [ ] v1 接口（含 §3.1.4 降级映射）、原有 CLI、默认离线流程及 30 题结果兼容
- [ ] 基础部署（2 容器）和完整功能部署（含解析与沙箱）均能从干净环境复现并实际访问 Web
- [ ] 迁移前备份、数据一致性、孤儿清理与恢复演练有记录
- [ ] 全部功能、跨模块、安全、混合负载及真实集成测试有结果
- [ ] 无占位按钮、伪造统计、未接真实服务的完成标记或未说明的跳过
- [ ] `PROJECT_PLAN.zh-CN.md`、`README.zh-CN.md`、前端使用、模型配置、权限、数据源、插件开发、工作流及解析部署文档同步
- [ ] 提供验收报告，关联每个功能编号、ADR、实现位置、验证命令与证据
- [ ] 报告明确区分已实现、已验证、因具体外部依赖尚未验证的项目，全部通过后才声明全功能交付

---

## 15. 参考依据与适用边界

本规格以当前工作树为实施基线，前次调研的官方公开源码与文档用于能力参考。竞品开发分支包含尚未稳定或存在许可限制的内容，本文不将其视为可直接复制的实现。

- [FastGPT 知识库导入、预览与搜索测试](https://github.com/labring/FastGPT/tree/main/projects/app/src/pageComponents/dataset/detail)
- [RAGFlow 切片与原文联动](https://github.com/infiniflow/ragflow/blob/main/docs/guides/dataset/chunk_parsing_results_and_knowledge_fragment_management.md)
- [RAGFlow 检索测试](https://github.com/infiniflow/ragflow/blob/main/docs/guides/dataset/retrieval_testing.md)
- [LightRAG WebUI](https://github.com/HKUDS/LightRAG/tree/main/lightrag_webui/src)
- [Dify 知识库前端](https://github.com/langgenius/dify/tree/main/web/app/components/datasets)
- [pgvector 多维度向量与部分/表达式索引](https://github.com/pgvector/pgvector#can-i-store-vectors-with-different-dimensions-in-the-same-column)
- [PostgreSQL 16 LISTEN/NOTIFY 与全文检索文档](https://www.postgresql.org/docs/16/sql-notify.html)
- [Vue Flow](https://vueflow.dev/)
- [Sigma.js](https://www.sigmajs.org/)
- [Docling](https://docling-project.github.io/docling/)
- [Tesseract](https://tesseract-ocr.github.io/)
- [飞书开放平台](https://open.feishu.cn/document/)
- [MCP 规范](https://modelcontextprotocol.io/specification)

新依赖（含 Python 包、OCR 语言包与模型权重）在实际安装时固定兼容版本并核对许可，保留 `NOTICE` 所需归属。参考交互和协议能力不代表允许复制受限制的代码、图标或商业资源。

本文 §1.2 所列“暂定默认方案”（本地账号、五类内置连接器、自托管插件目录、Docling/Tesseract 及未定型的沙箱运行时）须按 §1.4 的 ADR 流程完成验证与定案后执行，不代表当前项目已具备这些能力，亦不代表已经通过构建、压测或真实外部联调。
