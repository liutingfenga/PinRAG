<div align="center">

<p align="center">
  <img src="./docs/images/pinrag.svg" width="100%" alt="PinRAG · 把每条结论钉在原文上。在线客服的 15 分钟响应时限来自新版表格第 8 行。">
</p>

<h3>把每条结论钉在原文上，让企业知识库可核验、可溯源、可拒答。</h3>
<p><i>Pin every answer to its exact source — self-hosted enterprise RAG with deterministic confidence gates.</i></p>

<p align="center">
  <a href="#-快速开始"><img alt="Status" src="https://img.shields.io/badge/version-0.1.0--dev.0_preview-6756e8?style=flat-square&labelColor=191b38"></a>
  <a href="./deploy/docker-compose.yml"><img alt="Docker" src="https://img.shields.io/badge/Docker-2_Containers-2496ED?style=flat-square&labelColor=191b38&logo=docker&logoColor=white"></a>
  <a href="./deploy/docker-compose.yml"><img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-16_+_pgvector-4169E1?style=flat-square&labelColor=191b38&logo=postgresql&logoColor=white"></a>
  <a href="./deploy/sample-data/golden.json"><img alt="Offline Cases" src="https://img.shields.io/badge/offline_eval-30_cases-087f70?style=flat-square&labelColor=191b38"></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-6756e8?style=flat-square&labelColor=191b38"></a>
</p>

<p align="center">
  <a href="./README.md">English</a> · <b>简体中文</b>
</p>

<p align="center">
  <a href="#-web-工作台演示">Web 工作台演示</a> ·
  <a href="#-为什么选择-pinrag">为什么选择 PinRAG</a> ·
  <a href="#-核心特性">核心特性</a> ·
  <a href="#-典型应用场景">应用场景</a> ·
  <a href="#-系统架构">系统架构</a> ·
  <a href="#-快速开始">快速开始</a> ·
  <a href="#-演进路线图">路线图</a> ·
  <a href="#-文档与参与贡献">文档与贡献</a>
</p>

</div>

---

## 🖥️ Web 工作台演示

仓库内置一套**电商客服**虚构数据，可直接预览知识库概况、问答命中情况、证据覆盖率与最近活动。演示模式只在前端使用本地数据，不需要 PostgreSQL、模型密钥或登录账号，适合快速了解产品界面。

![PinRAG Web 工作台日间与夜间双主题展示](./docs/images/web-workbench-themes.png)

<p align="center">
  <a href="./docs/images/web-workbench-ecommerce-light.png">查看日间模式原图</a> ·
  <a href="./docs/images/web-workbench-ecommerce-dark.png">查看夜间模式原图</a>
</p>

```bash
pnpm install
pnpm dev:web:demo
```

启动后打开 `http://localhost:5173/workspaces/ecommerce-demo/overview`。需要连接真实 API 时使用 `pnpm dev:web`，登录与统计数据会从服务端读取。

---

## 💡 为什么选择 PinRAG？

**PinRAG** 是一款可自托管、注重**事实可核验**的开源企业级 RAG 知识库。它只检索**当前生效**的文档版本，每条回答都绑定精确的原文锚点（Excel 工作表与行号、PDF 页码、Word 段落号或文本行号）；当证据不足或存在歧义时，PinRAG 通过**确定性三态门控**列出候选原文供核对，或直接跳过生成并拒答。

许多 RAG 方案在演示阶段看似流畅，一进入真实业务就会暴露三类高频故障，PinRAG 从底层数据模型与门控机制逐一收敛：

| 企业真实痛点 | 传统 RAG 常见表现 | PinRAG 的工程解法 |
| :--- | :--- | :--- |
| **复杂表格行列错位** | 多级合并表头的 Excel 切散后丢失语义，答出相邻行数值 | 自动展开 1–8 行合并表头，每条切片精确锁定 `sheet` 与 `row` |
| **新旧制度混答** | 上传新版 SOP 后旧切片残留，仍引用已作废条款 | 原子版本切换：新版本解析索引完成后生效，旧版退出检索且旧引用失效（`404`） |
| **无依据强行编造** | 知识库未覆盖或条件缺失，大模型凭常识瞎编数字与流程 | 代码级确定性 🟢/🟡/🔴 三态门控，红标直接前置拒答且不调用生成模型 |
| **部署栈过于沉重** | 需同时维护 ES、Milvus、Redis、MinIO 等多个中间件 | **仅 2 个容器**（NestJS 应用 + PostgreSQL 16 单库），默认离线演示零 API 密钥 |

---

## ✨ 核心特性

### 1. 确定性三态置信度门控（非 LLM 口头自评）

PinRAG 不依赖大模型自我打分，而是在代码层对**数字/字母编码命中、词项覆盖率、候选歧义度与逐字核验**做确定性判断。颜色代表系统对证据的处理策略，不表示答案正确的概率估计：

| 门控状态 | 判定原因 (`reason`) | 系统行为 | 典型示例 |
| :--- | :--- | :--- | :--- |
| 🟢 **绿标直答** | `SUPPORTED` | 单一明确依据满足全部关键词、覆盖率 ≥ 80%、综合分 ≥ 0.45，且通过原文逐字核验后直答 | 问 `CS-01 在线客服首次响应时限` → 定位新版第 8 行（15 分钟） |
| 🟡 **黄标核对** | `AMBIGUOUS` / `PARTIAL` / `UNVERIFIED` | 多条记录竞争、条件覆盖不全、得分偏低或模型改写了原文；`answer` 留空并返回最多 3 条候选原文 | 问 `CS-01 首次响应时限`（缺渠道）或 `续约通知需要盖章吗`（原文未提盖章） |
| 🔴 **红标拒答** | `NO_EVIDENCE` | 缺失关键编号或词项覆盖不足 42%，无合格依据；不返回引用，且**跳过答案生成模型** | 问 `积分兑换规则` 或 `违约金上限是多少` |

<details>
<summary><b>点击查看 <code>POST /v1/questions</code> 真实响应示例（绿标溯源到 Excel 第 8 行）</b></summary>

```json
{
  "requestId": "7f3c8d12-...",
  "status": "green",
  "reason": "SUPPORTED",
  "answer": "客服方案=CS-01 | 首次响应/渠道=在线客服 | 首次响应/时限=15 | 单位=分钟",
  "citations": [
    {
      "id": "c1a9b2e0-...",
      "key": "support",
      "versionId": "a91d4f20-...",
      "text": "客服方案=CS-01 | 首次响应/渠道=在线客服 | 首次响应/时限=15 | 单位=分钟",
      "location": { "kind": "xlsx", "sheet": "客服响应", "row": 8 }
    }
  ],
  "generationCalled": false
}
```

</details>

### 2. 精确原文锚定与多格式解析

保留结构化位置坐标（全部从 1 开始计数），支持通过 `GET /v1/citations/{id}` 随时回查原文片段：

| 格式 | 原文锚点 (`location`) | 解析能力与当前约束 |
| :--- | :--- | :--- |
| **XLSX** | `{ kind: "xlsx", sheet, row }` | 支持第 1 行起连续 1–8 行合并表头展开、自动跳过隐藏工作表；遇到公式、错误单元格或数据区合并会快速失败以防静默错行 |
| **PDF** | `{ kind: "pdf", page }` | 文本型 PDF，单文件最多 100 页；若任一页无法提取文本则记录 `NO_TEXT_PAGES` 并拒绝整份导入（扫描件需先做 OCR） |
| **DOCX** | `{ kind: "docx", paragraph }` | 按主文档段落顺序编号，保留空段落的序号偏移 |
| **MD / TXT** | `{ kind: "text", line }` | UTF-8 逐行切片，保留空行造成的真实行号间隔 |

### 3. 原子文档版本治理

* **内容去重**：同逻辑 `key` 上传相同 SHA-256、格式、表头配置与向量配置时直接复用现有版本，避免重复索引。
* **安全切换**：通过 PostgreSQL 事务锁（`pg_advisory_xact_lock`）与 `pg-boss` 异步队列保证新版本解析和向量化全部成功后才切换为 `active`。
* **失效即清理**：归档版本自动退出检索范围，指向旧版本的 `GET /v1/citations/{id}` 请求返回 `404`。

### 4. PostgreSQL 单库混合检索 + 零密钥离线运行

* **混合召回**：仅针对 `active` 版本结合 **BM25 关键词匹配**（支持中文单字/双字与英文数字编号分词，权重 60%）与 **pgvector 余弦相似度**（权重 40%），并支持接入可选 Rerank（前 10 候选按 40%/60% 二次融合）。
* **离线优先 & BYO-API**：默认使用本地 256 维哈希向量与原文核验，**无需任何外部模型密钥即可跑通完整链路**；需要更强语义能力时，可在 `.env` 中按需独立配置 OpenAI 兼容的 `EMBEDDING`、`RERANK` 或 `LLM` HTTPS 接口。

---

## 💼 典型应用场景

| 业务场景 | 典型文档类型 | PinRAG 如何保障准确性 |
| :--- | :--- | :--- |
| **客服 SLA 与工单规范** | 多级合并表头的响应时限表（XLSX）、客服处理手册（DOCX） | 精准区分同数值不同渠道（如在线客服第 8 行 vs 电话回拨第 9 行），更新版本后自动淘汰旧时限（30 分钟 → 15 分钟） |
| **合同条款与内部审批核查** | 协议正文（DOCX）、条款附件（PDF） | 定位到具体段落或页码；对“需书面通知但未约定盖章”给出黄标核验，对未约定的违约金上限直接红标拒答 *(注：仓库内置样例均为虚构文本，不构成法律意见)* |
| **运维规程与企业 SOP 查询** | 故障排查手册、制度文档（MD / TXT / PDF） | 兼顾编号/型号精确字面命中（BM25 编码强校验）与语义检索，杜绝凭常识编造审批阈值或操作参数 |

---

## 🏗️ 系统架构

PinRAG 采用**单库双容器极简架构**，无需部署独立搜索引擎、向量库、缓存或对象存储即可运行完整链路：

```mermaid
flowchart LR
  Client["REST API / CLI / 未来 Web 工作台"] --> Api["PinRAG App 容器 (NestJS + TypeScript)"]

  subgraph AppCore["核心处理管线"]
    direction TB
    Ingest["文档解析 (@pinrag/doc-parser) · XLSX/PDF/DOCX/MD/TXT"]
    Queue["异步队列消费者 (pg-boss)"]
    Search["混合检索 (@pinrag/rag-core) · BM25 60% + pgvector 40%"]
    Gate["确定性三态门控 · 🟢 直答 / 🟡 核对 / 🔴 拒答"]
  end

  Api --> Ingest --> Queue
  Api --> Search --> Gate

  subgraph Storage["PostgreSQL 16 容器 + 本地卷"]
    direction TB
    PG["PostgreSQL 16 (versions / chunks / pgvector / pg-boss / decisions)"]
    Vol["Uploads 持久卷 (按版本 UUID 存储原件)"]
  end

  Queue --> PG
  Ingest --> Vol
  Search --> PG
  Gate -.->|"可选 HTTPS BYO-API (Embedding / Rerank / LLM)"| Ext["外部模型服务 (默认关闭)"]
```

### 技术栈一览

| 层级 | 组件选型 | 说明 |
| :--- | :--- | :--- |
| **运行时与工程** | Node.js 24.x (`>=24.13`) · TypeScript 5.9 · pnpm 12.25.1 | `pnpm workspace` Monorepo，前后端/核心包契约由 Zod 4 统一约束 |
| **后端与队列** | NestJS 12 · `pg` · `pg-boss` | 提供 `/health` 与 `/v1/*` 接口，单库事务内完成入队与版本切换 |
| **存储与向量** | PostgreSQL 16 (`pgvector/pgvector:pg16`) | 统一承载文档版本、切片、向量检索、任务队列与审计日志 |
| **文档解析** | `@pinrag/doc-parser` (`fflate` + `pdfjs-dist`) | 原生解析 Office XML 与文本型 PDF，保留精确坐标 |
| **模型接入** | 默认离线模式 / 可选 HTTPS BYO-API | 独立配置 `EMBEDDING_*`、`RERANK_*`、`LLM_*` 环境变量，按需开启 |

---

## 🚀 快速开始

> [!IMPORTANT]
> **开发预览 (`0.1.0-dev.0`)**：当前分支提供完整的 REST API、双容器编排、命令行演示、自动化测试与 Vue Web 工作台。线上部署仍请使用专用数据库与可信资料，**切勿直接暴露到公网**。

### 前置条件

* **Node.js** `24.13+`（24.x）与 **pnpm** `12.25.1`
* **Docker** 与 **Docker Compose v2+**
* 首次构建需联网拉取依赖与容器镜像；**默认演示完全本地运行，无需任何大模型 API Key**

### 1. 安装依赖并初始化环境

在仓库根目录执行（如已有 `.env` 文件，可跳过 `init-env.mjs`，脚本会自动拒绝覆盖已有配置）：

```sh
git clone https://github.com/liutingfenga/PinRAG.git
cd PinRAG
pnpm install --frozen-lockfile
node scripts/init-env.mjs
```

### 2. 启动 2 容器服务并运行 30 题演示

```sh
pnpm run up
pnpm run demo
```

* 服务默认仅绑定本机 `http://127.0.0.1:17321`，可访问 [健康检查](http://127.0.0.1:17321/health) 确认就绪状态。
* 在空库首次运行 `pnpm run demo` 时，脚本会依次导入旧版（`support-v1.xlsx`）与新版（`support-v2.xlsx`）客服响应表、客服手册、虚构合同与 PDF 条款附件，并自动核验 [30 道回归样例题](./deploy/sample-data/golden.json)。

### 3. 命令行体验三态门控与原文核对

```sh
# 🟢 绿标直答：精确命中新版响应表第 8 行（在线客服 15 分钟），不混淆第 9 行（电话回拨）
pnpm run ask "CS-01 在线客服首次响应时限"

# 🟡 黄标核对（歧义）：省略渠道时，在线客服、电话回拨与邮件（2 小时）同时匹配，列出候选原文
pnpm run ask "CS-01 首次响应时限"

# 🟡 黄标核对（部分依据）：虚构合同第 2 段写明提前 30 天书面通知，但未提盖章要求
pnpm run ask "续约通知需要盖章吗"

# 🔴 红标拒答：知识库无依据，不返回引用且不调用生成模型
pnpm run ask "积分兑换规则"
```

* 核对来源：将返回结果中 `citations[0].versionId` 与 `GET /v1/documents` 的生效版本 ID 对照，查看 `location.sheet` / `location.row`，或调用 `GET /v1/citations/{id}` 回查原文。
* 停止服务并保留数据卷：运行 `pnpm run down`。

---

## 📦 目录结构与质量验证

### Monorepo 目录结构

```text
PinRAG/
├── apps/
│   └── api/                # NestJS HTTP 服务、鉴权、PostgreSQL 存储与 pg-boss 异步消费者
├── packages/
│   ├── doc-parser/         # XLSX（多级合并表头）/ PDF / DOCX / MD / TXT 解析与原文锚点提取
│   ├── rag-core/           # BM25 + pgvector 混合排序、三态置信度门控与可选模型网关
│   ├── eval-engine/        # 离线回归评测执行器
│   └── shared/             # Zod 请求/响应与定位契约
├── deploy/
│   ├── docker-compose.yml  # 2 容器极简编排（app + postgres）
│   └── sample-data/        # 内置虚构客服与合同样例文档 + 30 题黄金评测集
├── scripts/                # 环境初始化、演示评测、命令行问答、排序基准与集成测试脚本
├── tests/                  # 解析器、混合检索、三态门控与模拟供应商单元测试
└── docs/                   # 后端 API 指南与仓库视觉资源
```

### 自动化验证命令

| 命令 | 验证范围 |
| :--- | :--- |
| `pnpm run check` | Prettier 格式检查 + TypeScript 全量构建 + 解析器/检索门控/评测器单元测试 |
| `pnpm run benchmark` | 本地对比 BM25、256 维哈希向量与混合排序效果（跳过 HTTP 与数据库） |
| `pnpm run demo` | 在专用演示库导入 5 份样例文档并校验 30 道题的门控状态、版本与原文位置 |
| `pnpm run integration` | 需先运行 `demo`；校验鉴权、并发去重、坏文件拦截、版本切换与旧引用失效 |

> **基线口径说明**：当前 30 题（15 客服 + 15 虚构合同，含 18 绿 / 5 黄 / 7 红）在离线默认模式下全部通过脚本断言。该题集用于确定性回归验证，不能直接外推真实业务准确率或外部模型表现。

---

## 🗺️ 演进路线图

| 阶段 | 状态 | 核心交付范围 |
| :--- | :---: | :--- |
| **v0.1 · 后端开发预览** | ✅ 已落地 | 2 容器部署、5 类格式精确锚定、原子版本切换、BM25 + pgvector 混检、三态门控、可选 HTTPS BYO-API、30 题离线评测与集成测试 |
| **v0.2—全量工作台（F01—F17）** | 🛠️ 已实现代码（详见验收报告区分已验证与待环境联调项） | Vue 3 + Pinia + Vue Router 17 路由工作台、认证/RBAC/ACL、中文身份与编码修复、PG 倒排 BM25 与维度隔离 pgvector、多轮会话、全量快照评测、模型设置/Rerank 适配、外部数据源、应用发布/限流、Sigma.js 图谱、Vue Flow 工作流、插件市场与沙箱服务、Docling/OCR 解析服务与双 Compose Profile |
| **v0.3 · 复杂 SOP 与合规增强** | 🚧 规划中 | 多部门 RBAC 检索前硬过滤、父子分段与目录树路由、ParadeDB 原生 BM25、纯内网离线（Air-Gapped）交付栈 |
| **v0.4 – v1.0 · 生态接入与 GA** | 🚧 规划中 | OpenAI 兼容接口、MCP Server、Dify 外部知识库接口、企微/飞书/钉钉机器人、评测阈值校准与稳定版发布 |

---

## 📚 文档与参与贡献

### 文档导航

| 文档 | 内容说明 |
| :--- | :--- |
| [后端开发与 API 指南](./docs/backend.zh-CN.md) | HTTP 接口详表、鉴权方式、上传约束、外部模型配置、审计边界与验证命令 |
| [演示数据说明](./deploy/sample-data/README.md) | 5 份虚构样例文档用途、预期引用锚点与 `fixtures.mjs` 重新生成方法 |
| [项目规划与技术方案](./PROJECT_PLAN.zh-CN.md) | 项目立项背景、功能边界（Non-Goals）、里程碑验收口径与架构决策记录 |
| [参与贡献指南](./CONTRIBUTING.md) | 本地验证流程、可复现样例提交规范、Conventional Commits 与 PR 检查清单 |

### 参与贡献

欢迎通过 [Issues](https://github.com/liutingfenga/PinRAG/issues) 或 Pull Request 参与共建！特别欢迎提交**脱敏/虚构的典型 Bad Case**（例如容易引错行号的合并表头表格、新旧版本冲突样例，以及应当触发红标拒答的问题）。修改检索或门控逻辑的 PR，请附带 30 题基线前后对照结果。

### 开源协议

本项目基于 [Apache License 2.0](./LICENSE) 开源，允许免费私有化部署、二次开发与商业使用。再分发或衍生作品请保留 [LICENSE](./LICENSE) 与 [NOTICE](./NOTICE) 中的归属声明。
