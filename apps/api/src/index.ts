import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { HttpNext as NextFunction, HttpRequest as Request, HttpResponse as Response } from './common/http-types.js';
import { loadAppConfig } from './common/config.js';
import { GlobalExceptionFilter } from './common/errors.js';
import { DbService } from './common/db.js';
import { StagingStorageService } from './common/storage.js';
import { AuthService } from './common/auth-context.js';
import { RetrievalEngineService } from './modules/retrieval-engine.service.js';
import { IngestWorkerService } from './modules/ingest-worker.service.js';
import { AuthWorkspaceController } from './modules/auth.controller.js';
import { DocumentsImportsController } from './modules/documents.controller.js';
import { QaController } from './modules/qa.controller.js';
import { EvalModelsObsController } from './modules/eval-obs.controller.js';
import { SourcesAppsCompatController } from './modules/platform.controller.js';
import { GraphWorkflowPluginController } from './modules/advanced.controller.js';
import { CompatV1Controller } from './compat/v1.controller.js';

const config = loadAppConfig(process.env);
const CONFIG_TOKEN = 'APP_CONFIG';

@Module({
  controllers: [
    CompatV1Controller,
    AuthWorkspaceController,
    DocumentsImportsController,
    QaController,
    EvalModelsObsController,
    SourcesAppsCompatController,
    GraphWorkflowPluginController,
  ],
  providers: [
    { provide: CONFIG_TOKEN, useValue: config },
    { provide: DbService, useFactory: () => new DbService(config) },
    {
      provide: StagingStorageService,
      useFactory: (db: DbService) => new StagingStorageService(config, db),
      inject: [DbService],
    },
    {
      provide: AuthService,
      useFactory: (db: DbService) => new AuthService(config, db),
      inject: [DbService],
    },
    {
      provide: RetrievalEngineService,
      useFactory: (db: DbService) => new RetrievalEngineService(config, db),
      inject: [DbService],
    },
    {
      provide: IngestWorkerService,
      useFactory: (
        db: DbService,
        storage: StagingStorageService,
        retrieval: RetrievalEngineService,
      ) => new IngestWorkerService(config, db, storage, retrieval),
      inject: [DbService, StagingStorageService, RetrievalEngineService],
    },
  ],
})
class AppModule {}

const app = await NestFactory.create(AppModule);
app.useGlobalFilters(new GlobalExceptionFilter());

// Production同源 /api prefix rewrite + requestId + static SPA fallback (excluding /api, /v1, /v2, /health)
const webDistDir = resolve(config.webDistDir);
const indexHtml = join(webDistDir, 'index.html');
const hasWebDist = existsSync(indexHtml);

const expressApp = app.getHttpAdapter().getInstance();
expressApp.use((req: Request & { requestId?: string }, res: Response, next: NextFunction) => {
  const reqId = (req.headers['x-request-id'] as string | undefined) || randomUUID();
  req.requestId = reqId;
  res.setHeader('X-Request-Id', reqId);
  res.setHeader('X-Content-Type-Options', 'nosniff');

  // Same-origin /api/* -> /* rewrite for production container (F01/§8.1/§11.1)
  if (req.url === '/api' || req.url.startsWith('/api/')) {
    req.url = req.url.slice(4) || '/';
    next();
    return;
  }

  // Static asset serving & SPA history fallback excluding backend API prefixes
  const isBackendPath =
    req.path.startsWith('/v1/') ||
    req.path === '/v1' ||
    req.path.startsWith('/v2/') ||
    req.path === '/v2' ||
    req.path === '/health';

  if (hasWebDist && !isBackendPath && (req.method === 'GET' || req.method === 'HEAD')) {
    const cleanPath = req.path.replace(/^\/+/, '');
    if (cleanPath) {
      const candidate = resolve(webDistDir, cleanPath);
      if (candidate.startsWith(webDistDir) && existsSync(candidate) && statSync(candidate).isFile()) {
        res.sendFile(candidate);
        return;
      }
    }
    res.sendFile(indexHtml);
    return;
  }

  next();
});

app.enableShutdownHooks();
await app.listen(config.port, config.host);
console.log(
  `PinRAG API listening on http://${config.host}:${config.port} (cookieMode=${config.cookieSecurityMode}, webDist=${hasWebDist})`,
);
