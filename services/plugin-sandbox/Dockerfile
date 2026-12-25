FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY src ./src
RUN node --experimental-strip-types -e "console.log('ready')" 2>/dev/null || true
RUN npm install -g typescript@5.9.3 && tsc --target ES2023 --module NodeNext --moduleResolution NodeNext --outDir dist src/server.ts

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 8082
CMD ["node", "dist/server.js"]
