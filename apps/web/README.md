# PinRAG Web 工作台

Vue 3、Vite、TypeScript 与 Naive UI 构成前端基础。当前工作台支持查看 NestJS API 返回的文档版本、上传 PDF/DOCX/XLSX/Markdown/TXT，以及提交问题并展示检索状态与原文引用。

## 本地运行

从仓库根目录准备 `.env`，其中至少配置后端要求的 `API_TOKEN` 和 `DATABASE_URL`。启动 API 后，在另一个终端运行：

```sh
pnpm --filter @pinrag/web dev
```

Vite 将 `/api` 转发到 `http://127.0.0.1:3000`，并只在本地开发代理中读取根目录 `API_TOKEN`。如后端监听地址不同，可设置 `API_PROXY_TARGET`。浏览器端不会读取或持有后端令牌。

上传上限与现有 API 一致，为单文件 5 MB。Excel 表格首版使用一行表头。文档数量、索引状态和模型摘要来自后端。统计指标、团队权限、对话历史持久化及模型配置页面还没有对应后端接口，因此当前界面不会展示虚构的完成数据。

## 构建与检查

```sh
pnpm --filter @pinrag/web typecheck
pnpm --filter @pinrag/web build
```

现阶段认证仅沿用后端的单一 `API_TOKEN`，由 Vite 本地代理注入。生产部署仍需加入用户身份和服务端会话层，不能将该开发代理当作生产认证方案。
