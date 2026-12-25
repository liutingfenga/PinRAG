# 部署、迁移与运维指南

本文对应 **PinRAG** 全功能交付（F01—F17、ADR-000—ADR-004）。

## 1. 双 Compose Profile 部署

- **基础离线部署（2 容器：`app` + `postgres`）**：
  ```sh
  node scripts/init-env.mjs
  pnpm run up
  ```
  无需任何外部模型密钥即可启动完整 Web 工作台（生产镜像内置 `apps/web/dist`，同源承接 `/api/*` → 后端根路径，SPA fallback 排除 `/api`、`/v1`、`/v2`、`/health`）。
- **完整功能部署（含 Docling/OCR 解析与插件沙箱）**：
  在 `.env` 中配置强随机 `PARSER_SERVICE_TOKEN`、`SANDBOX_SERVICE_TOKEN`、`PARSER_SERVICE_URL=http://parser-service:8081`、`SANDBOX_SERVICE_URL=http://plugin-sandbox:8082`，然后执行：
  ```sh
  pnpm run up:full
  ```
  两个扩展服务均运行于 `full-internal` 内部网络、非 root 用户、只读根文件系统、`cap_drop: [ALL]`、`no-new-privileges:true`、资源与 PID 限额，且**严禁挂载宿主机 `docker.sock`**。

## 2. 数据库迁移、备份与首个管理员初始化

1. **备份与恢复校验**（生产升级前必须执行）：
   - 同时备份 PostgreSQL（`pg_dump -Fc`）与 `uploads` / `staging` 卷。
   - 在隔离库验证 `pg_restore` 成功后再执行迁移。
2. **执行迁移**：
   ```sh
   pnpm run db:migrate
   ```
   迁移文件位于 `apps/api/src/migrations/`（`001`—`004`），采用 `schema_migrations` 校验和与 `pg_advisory_lock` 防并发。`002_v2_foundation.sql` 保留全部既有 `versions.id`、`chunks.id`、`decisions.id`，并将历史 `key` 映射至默认工作空间与默认知识库（对历史中文退化值 `knowledge-document` 标记 `ambiguous=true` 供管理员人工拆分）。
3. **一次性初始化 owner**：
   ```sh
   pnpm run admin:bootstrap
   ```
   秘密通过环境变量 `BOOTSTRAP_ADMIN_PASSWORD` 或交互输入注入，无默认密码；若已存在 `owner` 则拒绝再次运行。

## 3. Cookie 与受控内网 HTTP 模型策略

- **生产 HTTPS**：默认强制 `HttpOnly; Secure; SameSite=Lax`。
- **纯内网 HTTP**：仅在明确设置 `ALLOW_INSECURE_LAN_HTTP_COOKIE=true` 时允许关闭 `Secure`，并在健康检查与设置页显著告警。
- **受控内网模型（Ollama / vLLM / TEI）**：默认仅允许公网 HTTPS，禁止重定向与云元数据访问；管理员通过 `ALLOWED_PRIVATE_MODEL_HOSTS=127.0.0.1:11434,192.168.1.0/24` 显式放行私有地址。

## 4. 锁文件与 Registry 策略说明

- 历史本地工作树锁文件曾包含 139 条 `registry.npmmirror.com` tarball 地址（`HEAD` 为 0 条）。当前执行环境通过 `registry.npmmirror.com` 重建统一锁文件并保留 integrity 摘要；若团队 CI 需切换回官方 `registry.npmjs.org`，请在干净 Node 24 + pnpm 12 环境统一重新生成并提交 `pnpm-lock.yaml`。

## 5. 混合负载容量与压测边界

- `DbService` 为主查询池、`pg-boss`（`max: 2`）与**单一共享 `LISTEN/NOTIFY` 连接**分别预留预算，禁止每个 SSE 客户端独占 PG 连接。
- 在具备 PostgreSQL 16 + pgvector 的环境中，须执行包含在线向量检索、BM25 倒排查询、`pg-boss` 入库、`rate_limit_buckets` 原子计数与 SSE `LISTEN` 扇出的混合负载压测，验证尾延迟退化点与 4,096 维 `exact_scan` 影响。
