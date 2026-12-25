# 插件开发与沙箱协议指南（F16 / ADR-003）

## 1. 插件 Manifest 契约

插件通过 `@pinrag/plugin-sdk` 的 `pluginManifestSchema` 定义与校验：

- `id`、`version`（固定 SemVer）、`type`（`connector` / `parser` / `tool` / `workflow_template`）
- `author`、`license`、`source`
- `capabilities`、`permissions`（`network:allowlisted`、`kb:read_scoped`、`parser:invoke`、`mcp:stdio_allowlisted`、`secret:read_scoped`）
- `inputSchema`、`outputSchema`、`configSchema`
- `runtime`（`openapi_http` / `mcp_client` / `sandbox_js` / `template`）
- `sha256Digest`（安装时常量时间校验）

## 2. 隔离执行规则

- API 主进程**永不**直接执行第三方插件代码或派生 `stdio MCP` 子进程。
- 所有插件执行均经由 `services/plugin-sandbox`（独立容器、`SANDBOX_SERVICE_TOKEN` 鉴权、只读根文件系统、无 `docker.sock`、无 `DATABASE_URL`、环境变量剥离、硬超时 SIGKILL、字节上限与 SSRF/域名白名单校验）。
- `stdio MCP` 仅允许管理员在 `MCP_ALLOWED_COMMANDS` 中显式登记的命令，严格使用 `shell: false`。

## 3. 内置目录样例

- `builtin.openapi-tool`：受控 OpenAPI 工具适配器
- `builtin.mcp-client`：消费外部工具的 MCP 客户端（区分于 F13 对外只读 MCP Server）
- `builtin.http-connector`：HTTP JSON 增量连接器样例
- `builtin.cs-workflow-template`：客服问答、合同条款核验、文档入库处理三套工作流模板

## 4. 契约测试

通过 `@pinrag/plugin-sdk` 的 `runPluginContractTests(manifest)` 校验 schema、版本锁定、许可声明与摘要完整性；卸载插件前服务端自动检测已发布工作流修订引用依赖。
