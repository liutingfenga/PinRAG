# PinRAG 后端开发预览

[快速启动](../README.zh-CN.md) · [项目计划](../PROJECT_PLAN.zh-CN.md) · [贡献指南](../CONTRIBUTING.md)

当前版本为 `0.1.0-dev.0`，仅用于本地可信样例。前端页面未定。这里约定可供后续界面调用的 HTTP 行为，字段在 v1.0 前仍可能调整。

## 1. 启动和试问

根目录执行以下命令。使用 Node.js 24.13 以上的 24.x 版本、pnpm 12.25.1、Docker 和 Compose。首次构建需要网络，离线指问答无需调用外部模型。

```sh
pnpm install --frozen-lockfile
node scripts/init-env.mjs
pnpm run up
pnpm run demo
pnpm run ask "CS-01 在线客服首次响应时限"
pnpm run ask "CS-01 首次响应时限"
pnpm run ask "续约通知应提前多少天"
pnpm run ask "续约通知需要盖章吗"
pnpm run ask "违约金上限是多少"
```

初始化仅在没有 `.env` 时运行，脚本拒绝覆盖已有配置。默认生成独立的 32 字节随机凭据。不要提交该文件。应用只映射到本机 17321 端口，数据库不映射到宿主机。若端口已用，修改 `.env` 的 `APP_PORT` 后重新执行 `pnpm run up`。

| 问题 | 应看到的决定 | 要核对的内容 |
| --- | --- | --- |
| CS-01 在线客服首次响应时限 | green / SUPPORTED | 新版「客服响应」第 8 行，15 分钟。第 9 行时限相同但渠道为电话回拨 |
| CS-01 首次响应时限 | yellow / AMBIGUOUS | `answer` 为空，提供多行依据供核对，需补充客服渠道 |
| 续约通知应提前多少天 | green / SUPPORTED | 虚构合同第 2 段，提前 30 天书面发出 |
| 续约通知需要盖章吗 | yellow / PARTIAL | 原文明确书面通知，未说明盖章要求 |
| 违约金上限是多少 | red / NO_EVIDENCE | 无答案、无引用，未调用答案生成模型 |

`pnpm run down` 停止并移除应用与数据库容器，保留两个数据卷。再次执行 `pnpm run up` 可读取原数据。数据库密码初始化后不能只改环境变量。若直接在宿主机执行 `pnpm dev`，需另备可连接的 PostgreSQL 16、pgvector 与建表权限，配置 `DATABASE_URL`、`API_TOKEN` 和 `PORT=17321`，并停止占用该端口的容器。

## 2. HTTP 接口

默认地址为 `http://127.0.0.1:17321`。除健康检查外，所有请求需要 `Authorization: Bearer <API_TOKEN>`。令牌供单一可信空间使用，持有者可以读取和替换所有文档。不要将令牌写进前端构建产物。

| 方法与路径 | 请求 | 结果 |
| --- | --- | --- |
| `GET /health` | 无 | 数据库可用性、向量模式与重排和生成开关，不检查外部模型是否在线 |
| `POST /v1/documents` | multipart 表单，含 `file`、逻辑文档 `key`，可选 `headerRows` | 202 返回版本记录。新文件初始为 queued，重复请求可直接返回 active |
| `GET /v1/documents` | 无 | 最近 100 条版本记录，含失败和归档记录 |
| `GET /v1/documents/{id}` | 版本 UUID | 返回 id、key、digest、format、status、error、createdAt。轮询至 active、archived 或 failed |
| `POST /v1/questions` | JSON 如 `{"question":"重复扣款工单需要提供什么"}` | 返回 requestId、status、reason、answer、citations、generationCalled |
| `GET /v1/citations/{id}` | 引用 UUID | 返回 id、key、versionId、text、location。失效引用返回 404 |

上传示例使用演示库已有的新版客服响应表。初始化脚本生成的环境文件可直接由 Node 读取。

```sh
node --env-file=.env --input-type=module <<'JS'
import { readFile } from 'node:fs/promises';
const form = new FormData();
form.append('key', 'support');
form.append('headerRows', '2');
form.append('file', new Blob([await readFile('deploy/sample-data/support-v2.xlsx')]), 'support.xlsx');
const res = await fetch('http://127.0.0.1:' + process.env.APP_PORT + '/v1/documents', {
  method: 'POST', headers: { Authorization: 'Bearer ' + process.env.API_TOKEN }, body: form
});
console.log(res.status, await res.json());
JS
```

**调用约束。** `key` 为 1–64 位字母、数字、下划线或连字符。使用同一个 key 更新文档，文件名只用于识别格式。每个文件最多 5 MiB、2,000 个切片，每个切片不超过 8,000 个 UTF-16 代码单元。问题最长 500 个代码单元。错误响应由 HTTP 状态区分，400 表示参数不合法，401 表示凭据错误，409 表示引用更新或向量配置不一致，413 表示超出上传限制，503 表示模型故障或演示库查询超限。请勿把服务故障当作知识缺失。

### 原文锚点

| 格式 | `location` 的字段 | 限制 |
| --- | --- | --- |
| XLSX | kind=xlsx、sheet、row | 从第 1 行起连续 1–8 行作表头，默认 1 行。支持表头合并，忽略隐藏工作表。公式、错误单元格和数据区合并会中止导入。使用底层值，日期和有前导零的编号建议预先转成文本 |
| PDF | kind=pdf、page | 最多 100 页。若任一页未提取到文字，记录 NO_TEXT_PAGES 和页码，拒绝整份导入。未实现 OCR、版面还原或边界框 |
| DOCX | kind=docx、paragraph | 按主文档段落顺序编号，保留空段落的序号。暂不重建表格结构 |
| TXT、MD | kind=text、line | UTF-8，逐行切片，保留空行造成的行号间隔 |

所有位置从 1 开始。接口提供证据文本与定位，暂不返回原文件下载地址。

## 3. 版本、检索与门控

- **导入。** 原文件按版本 UUID 写入上传卷。相同逻辑 key 的最新活动或排队版本，若 SHA-256、格式、表头设置和向量配置都相同，则复用。pg-boss 与版本记录在同一数据库事务入队。失败自动重试一次。数据库使用同一 key 的事务锁和唯一约束，完成解析、向量化后切换。归档版本不再参与问答。重新上传较早的文件内容会创建新版本，系统不自动判断制度的业务生效日期。
- **检索。** 仅查询 active 版本。PostgreSQL 计算 pgvector 余弦相似度，TypeScript 对当前切片计算 BM25，使用中文单字、双字和英文数字编码分词。先按 60% 归一化 BM25 和 40% 非负余弦值融合。当前全量扫描，超过 5,000 条生效切片时拒绝查询。该上限是保护措施，尚未压测。
- **决定。** 缺失带数字的编码或问题词项覆盖不足 42% 的候选被排除。没有候选就拒答。可选重排对前 10 条按原得分 40%、重排分 60% 融合。首条缺关键词、覆盖不足 80%、得分低于 0.45 或有多个条件匹配时，返回黄标及最多 3 条依据。其余场景只允许原样摘录整条证据。模型改写会返回 UNVERIFIED 并抑制输出。阈值是开发初值，无法保证语义正确。
- **审计。** decisions 保存请求 ID、时间、判定原因、是否生成和引用 ID，不保存原始问题。上传原件、失败记录和归档数据尚未自动清理。数据库卷与原件卷应一致保存。

## 4. 可选外部模型

默认未启用远端服务。需要时在根目录 `.env` 中独立配置下列各组的 `_URL`、`_MODEL` 和可选 `_KEY`，重新执行 `pnpm run up`。URL 应填完整 HTTPS 接口地址，不在 URL 中携带凭据。每个请求超时 20 秒，不跟随重定向。

| 前缀 | 外发数据 | 预期响应 |
| --- | --- | --- |
| EMBEDDING | 切片或问题，按 input 数组提交 | data 含 index 与 embedding，维度匹配 EMBEDDING_DIMS，默认 1536。改变配置后需重导所有文档 |
| RERANK | query 和 documents 候选列表 | results 含每个 index 和 0–1 的 relevance_score |
| LLM | 问题与单条证据，按聊天 messages 提交 | choices[0].message.content，必须逐字等于完整证据才放行 |

尚未使用真实供应商密钥验证。外部服务可能收费并保留输入。红标跳过生成调用，向量服务仍可能收到问题。仅对获准外发的内容启用。演示和集成脚本只接受默认离线模式。

## 5. 复现、验收与限制

| 命令 | 验证内容 |
| --- | --- |
| `pnpm run check` | 格式、TypeScript 构建、解析器、检索门控、模拟供应商及评测器测试 |
| `pnpm run benchmark` | 对照 BM25、256 维哈希向量及混合排序，仅测本地排序，跳过 HTTP 和数据库 |
| `pnpm run demo` | 在专用空库导入两版客服响应表、客服手册、虚构合同与内部审批规则、PDF 条款附件，核验 30 题和当前版本。重复执行时复用已生效的样例 |
| `pnpm run integration` | 需要先运行 demo。检查鉴权、参数、并发去重、坏文件、旧引用失效和版本切换，会写入测试记录 |

[样例生成脚本](../scripts/fixtures.mjs)生成的文件均为项目自制虚构内容，随项目以 Apache-2.0 提供。[30 题清单](../deploy/sample-data/golden.json)每项依次为问题、预期状态、文档 key、原文位置、必需片段。红标只需前两项。评测同时检查版本，黄标要求候选中包含目标依据。

**客服与法律样例的本地基线。** 客服组 15 题（9 绿、3 黄、3 红），法律组 15 题（9 绿、2 黄、4 红）。法律组只核对虚构文档，不提供法律意见。合计 30/30 符合脚本断言，其中绿标 18、黄标 5、红标 7。绿标覆盖率 18/30，库外红标 7/7。18 道绿标题中，三种排序的 Recall@1 和 Recall@3 均为 18/18。样例与规则在同一开发周期编写，词面重叠高，不能外推真实业务准确率或模型效果。此前没有可运行的基线。

本轮实现了项目计划 B–F 的第一版，并提供 H 的本地构建与测试流程。G 前端暂缓。真实模型兼容矩阵、独立留出集、长文档性能、备份还原、权限隔离、精细实体核验、多架构发布及线上监控尚待完成。请勿将此版本暴露到公网。
