# ADR-000：旧规划范围变更与生态兼容取舍

- **状态**：已定案（2026-12-25）
- **关联文档**：`PROJECT_PLAN.zh-CN.md`、`README.zh-CN.md`、`docs/web-workbench-execution.zh-CN.md`

## 背景

旧 `PROJECT_PLAN.zh-CN.md` 与 `README.zh-CN.md` 采用 v0.1–v1.0 季度路线图，将通用 Agent 画布列为范围外，且未单列知识图谱、自托管插件市场与数据源同步平台。全量执行规格要求将 F01—F17 纳入同一次最终交付，因此必须显式记录范围变更与生态兼容项去向，避免能力被静默替换。

## 决策

| 旧规划 / 路线图条目 | 新状态 | 衔接方案 |
| --- | --- | --- |
| 通用 Agent 画布（原范围外） | 纳入 **F15** | 新增 `@pinrag/workflow-engine` 与可视化编排器；严格分离受门控知识问答输出（`qa_output`）与未核验通用文本输出（`general_output` / `synthesized_text`），禁止绕过门控 |
| 实体知识图谱（原未列） | 纳入 **F14** | 使用 PostgreSQL 存储实体/关系/证据支持，独立 `graph_builds`/`graph_revisions` 与基础发布解耦 |
| OIDC / 单点登录 | 预留扩展接口 | 默认内置本地账号 + 服务端会话 + 邀请制；数据模型包含 `external_identities` 与 `external_acl_mappings`，支持后续绑定 OIDC / 飞书 SSO |
| 企微 / 钉钉 / 飞书 IM 机器人 | 通过 F13/F15/F16 衔接 | 内置飞书连接器负责文档与表格同步（F12）；IM 机器人通过受控 Webhook 触发器（F15）、应用 API（F13）与插件模板（F16）承接 |
| OpenAI 兼容 `/v1/chat/completions` | 纳入 **F13** 可选兼容端点 | 受 API Key/应用范围鉴权约束；遵循 §3.1.4 降级规则，禁止将未核验 OCR/VLM 或综合输出标记为 `green` |
| Dify 外部知识库接口 | 纳入 **F13** `/v2/compat/dify/retrieval` | 仅返回经 ACL 与生效版本过滤的切片及坐标，附 `evidenceOrigin`、`reviewStatus` 元数据 |
| 对外 MCP Server | 独立于 **F16**（F16 为 MCP Client） | 对外只读检索适配器作为 F13 独立兼容端点提供，强制走统一授权与生效版本过滤，不绕过 ACL |
| ParadeDB 原生 BM25 | 见 **ADR-001** | 默认采用 PG 16 兼容的倒排词频表 + 无截断 SQL 歧义检查；保留 `Bm25Backend` 接口以适配 ParadeDB |
| PaddleOCR-VL | 见 **ADR-004** | 默认切换为 Docling + Tesseract + 可选外部 VLM 的内部跨语言服务协议，并记录许可/体积/显存对比 |
| 2 容器核心部署 | 保留双 Compose Profile | 基础 `deploy/docker-compose.yml` 保持 `app` + `postgres`（默认离线零密钥）；`full` profile 启用 `parser-service` 与 `plugin-sandbox` |

## 影响

- 同步更新 `PROJECT_PLAN.zh-CN.md` 与 `README.zh-CN.md` 中的范围说明与链接。
- v1 `/health` 与 `/v1/*` 契约完整保留，新增证据类型严格遵守 §3.1.4 降级映射。
