FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN npm install -g pnpm@12.25.1
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
COPY packages/doc-parser/package.json packages/doc-parser/
COPY packages/eval-engine/package.json packages/eval-engine/
COPY packages/rag-core/package.json packages/rag-core/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build
RUN pnpm --filter @pinrag/api deploy --legacy --prod /runtime

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 STORAGE_DIR=/app/data/uploads
COPY --from=build /runtime ./
COPY LICENSE NOTICE ./
RUN mkdir -p /app/data/uploads && chown node:node /app/data/uploads
USER node
EXPOSE 3000
CMD ["node","dist/index.js"]
