# ADR-003：插件与 `stdio MCP` 沙箱执行器选型

- **状态**：已定案（2026-12-25）
- **阻塞范围**：F16、`services/plugin-sandbox`、`deploy/docker-compose.yml`（`full` profile）

## 背景

F16 允许安装与调用外部 OpenAPI 工具、MCP 工具（含 `stdio MCP` 子进程）及插件代码。严禁在 NestJS API 主进程运行不受信任插件代码，严禁将宿主机 `docker.sock` 挂载到 API 或插件容器（等价于宿主机 root 权限）。

## 决策

1. **独立沙箱执行器服务（`services/plugin-sandbox`）**：
   - 通过内部 HTTP+JSON 接口接收来自 API 的执行请求，使用独立共享认证令牌 `SANDBOX_SERVICE_TOKEN` 鉴权。
   - API 与沙箱之间仅传递受 Schema 校验的输入参数与插件声明的最小秘密（逐次注入，不落盘、不共享主密钥、不共享 `DATABASE_URL`）。
2. **多层隔离机制**：
   - **容器级默认约束**（`full` Compose profile）：
     - 非 root 用户（`node` / UID 1000）、`read_only: true` 根文件系统、独立小容量 `tmpfs: /tmp`；
     - `cap_drop: [ALL]`、`security_opt: ["no-new-privileges:true"]`；
     - `mem_limit: 512m`、`cpus: 1.0`、`pids_limit: 64`；
     - 无宿主机卷挂载，**无 `docker.sock`**；仅接入内部 `sandbox-net`。
   - **进程级执行约束**：
     - 每次插件或 `stdio MCP` 调用派生短生命周期隔离 worker 子进程，严格剥离环境变量（仅保留 `PATH`、最小运行变量与显式授权凭据）；
     - 强制超时终止（SIGKILL 整个进程组）、stdout/stderr 字节上限与输出 Zod Schema 校验；
     - 出站网络调用统一通过 SSRF 校验与每实例显式允许域名/网段白名单（禁止访问云元数据及未授权内网地址）。
     - JS 代码插件仅允许通过受控子进程（`--permission` / 无宿主 FS 写入 / 无未授权网络）执行；`stdio MCP` 仅允许启动管理员在 `MCP_ALLOWED_COMMANDS` 白名单内登记的可执行文件，禁止 shell 拼接（`shell: false`）。
3. **生产高风险隔离建议**：
   - 对于多租户或不可信第三方任意二进制/代码插件，生产部署建议在 Docker daemon 中为 `plugin-sandbox` 启用 **gVisor (`runsc`)** 或 **Firecracker MicroVM** 运行时，或外挂 `nsjail`。当前标准 Linux `runc` 下已明确记录内核共享残留风险。

## 验证要求

- 沙箱逃逸与负例测试：宿主文件读取、`../` 路径穿越、环境变量窃取（如 `DATABASE_URL`）、云元数据/非白名单出站、死循环/超时强杀、超大输出、非法 `stdio MCP` 命令、插件崩溃不拖垮主 API 进程。
