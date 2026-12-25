FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN npm install -g pnpm@12.25.1
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/doc-parser/package.json packages/doc-parser/
COPY packages/eval-engine/package.json packages/eval-engine/
COPY packages/rag-core/package.json packages/rag-core/
COPY packages/workflow-engine/package.json packages/workflow-engine/
COPY packages/plugin-sdk/package.json packages/plugin-sdk/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build:api && pnpm --filter @pinrag/web --fail-if-no-match build && test -f apps/web/dist/index.html
RUN pnpm --filter @pinrag/api deploy --legacy --prod /runtime

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 STORAGE_DIR=/app/data/uploads WEB_DIST_DIR=/app/public
COPY --from=build /runtime ./
COPY --from=build /app/apps/web/dist ./public
COPY --from=build /app/apps/api/src/migrations ./migrations
COPY LICENSE NOTICE ./
RUN mkdir -p /app/data/uploads /app/data/staging && chown -R node:node /app/data /app/public /app/migrations
USER node
EXPOSE 3000
CMD ["node","dist/index.js"]
