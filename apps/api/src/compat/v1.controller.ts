import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  ServiceUnavailableException,
  UnauthorizedException,
  UploadedFile,
  UseInterceptors,
  Req,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { HttpRequest as Request } from '../common/http-types.js';
import { extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { formats } from '@pinrag/doc-parser';
import {
  downgradeCitationToV1,
  downgradeResultToV1,
  question,
  upload,
  type CitationV2,
} from '@pinrag/shared';
import { AuthService } from '../common/auth-context.js';
import { sha256Hex } from '../common/crypto.js';
import { DbService, DEFAULT_KB_ID, DEFAULT_WORKSPACE_ID } from '../common/db.js';
import { StagingStorageService } from '../common/storage.js';
import { QUEUE_IMPORT_V2 } from '../modules/ingest-worker.service.js';
import { RetrievalEngineService } from '../modules/retrieval-engine.service.js';

const FIELDS = 'id,key,digest,format,status,error,created_at AS "createdAt"';

/**
 * Preserved v1 compatible API adapter (§8.3).
 * - `/health` preserves exact `{ status: 'ok', embedding: 'hash' | 'remote', rerank, generation }`
 * - `/v1/citations/:id` returns 404 when superseded or incompatible with v1 anchors
 * - `/v1/questions` strictly enforces §3.1.4 downgrade mapping
 */
@Controller()
export class CompatV1Controller {
  constructor(
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly storage: StagingStorageService,
    private readonly retrieval: RetrievalEngineService,
  ) {}

  private async requireV1Auth(req: Request) {
    const id = await this.auth.resolveRequest(req);
    if (!id) throw new UnauthorizedException();
    return id;
  }

  @Get('health')
  async health() {
    await this.db.pool.query('SELECT 1');
    const gw = this.retrieval.defaultGateway;
    return {
      status: 'ok',
      embedding: gw.profile === 'hash-256-v1' ? 'hash' : 'remote',
      rerank: gw.hasRerank,
      generation: gw.hasLlm,
    };
  }

  @Post('v1/documents')
  @HttpCode(202)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 4, fieldSize: 256 },
    }),
  )
  async uploadV1(
    @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined,
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    await this.requireV1Auth(req);
    const params = upload.safeParse(body);
    const format = extname(file?.originalname ?? '')
      .slice(1)
      .toLowerCase();
    if (!params.success || !file?.buffer.length || !formats.includes(format)) {
      throw new BadRequestException('Expected key, file and optional headerRows');
    }
    const digest = sha256Hex(file.buffer);
    const gw = await this.retrieval.resolveWorkspaceGateway(DEFAULT_WORKSPACE_ID);

    return this.db.withAdvisoryLock(`v1:${params.data.key}`, async (client) => {
      const latest = (
        await client.query(
          `SELECT ${FIELDS}, headers, profile FROM versions
           WHERE key = $1 AND knowledge_base_id = $2 AND status IN ('queued', 'active')
           ORDER BY seq DESC LIMIT 1`,
          [params.data.key, DEFAULT_KB_ID],
        )
      ).rows[0];
      if (
        latest?.digest === digest &&
        latest.format === format &&
        latest.headers === params.data.headerRows &&
        latest.profile === gw.profile
      ) {
        return (await client.query(`SELECT ${FIELDS} FROM versions WHERE id = $1`, [latest.id])).rows[0];
      }

      // Resolve or create stable logical documentId for legacy key inside DEFAULT_KB_ID
      const lk = await client.query<{ document_id: string; ambiguous: boolean }>(
        'SELECT document_id, ambiguous FROM legacy_document_keys WHERE knowledge_base_id = $1 AND legacy_key = $2',
        [DEFAULT_KB_ID, params.data.key],
      );
      if (lk.rows[0]?.ambiguous) {
        throw new ConflictException('Ambiguous legacy key requires admin disambiguation in v2');
      }
      let documentId = lk.rows[0]?.document_id;
      if (!documentId) {
        const docRes = await client.query<{ id: string }>(
          'INSERT INTO documents (workspace_id, knowledge_base_id, display_name) VALUES ($1, $2, $3) RETURNING id',
          [DEFAULT_WORKSPACE_ID, DEFAULT_KB_ID, params.data.key],
        );
        documentId = docRes.rows[0].id;
        await client.query(
          'INSERT INTO legacy_document_keys (knowledge_base_id, legacy_key, document_id) VALUES ($1, $2, $3)',
          [DEFAULT_KB_ID, params.data.key, documentId],
        );
      }

      const versionId = randomUUID();
      const assetKey = `asset-${versionId}`;
      await this.storage.writeAssetDirect(file.buffer, assetKey);
      try {
        const assetRes = await client.query<{ id: string }>(
          `INSERT INTO assets (workspace_id, storage_key, original_filename, mime_type, byte_size, sha256, kind)
           VALUES ($1, $2, $3, $4, $5, $6, 'original') RETURNING id`,
          [
            DEFAULT_WORKSPACE_ID,
            assetKey,
            file.originalname,
            this.storage.mimeForFormat(format),
            file.buffer.length,
            digest,
          ],
        );
        const { rows } = await client.query(
          `INSERT INTO versions (id, key, digest, format, headers, profile, status, workspace_id, knowledge_base_id, document_id, asset_id, display_name)
           VALUES ($1, $2, $3, $4, $5, $6, 'queued', $7, $8, $9, $10, $2)
           RETURNING ${FIELDS}`,
          [
            versionId,
            params.data.key,
            digest,
            format,
            params.data.headerRows,
            gw.profile,
            DEFAULT_WORKSPACE_ID,
            DEFAULT_KB_ID,
            documentId,
            assetRes.rows[0].id,
          ],
        );
        const jobRes = await client.query<{ id: string }>(
          `INSERT INTO jobs (workspace_id, knowledge_base_id, type, target_id, status, stage)
           VALUES ($1, $2, 'document_import', $3, 'queued', 'queued') RETURNING id`,
          [DEFAULT_WORKSPACE_ID, DEFAULT_KB_ID, versionId],
        );
        const enq = await this.db.boss.send(
          QUEUE_IMPORT_V2,
          { versionId, jobId: jobRes.rows[0].id },
          { db: { executeSql: (sql, vals) => client.query(sql, vals) }, retryLimit: 1, retryDelay: 1 },
        );
        if (!enq) throw new ServiceUnavailableException();
        return rows[0];
      } catch (e) {
        await this.storage.deleteAssetFile(assetKey);
        throw e;
      }
    });
  }

  @Get('v1/documents')
  async listV1(@Req() req: Request) {
    await this.requireV1Auth(req);
    const { rows } = await this.db.pool.query(
      `SELECT ${FIELDS} FROM versions WHERE knowledge_base_id = $1 ORDER BY seq DESC LIMIT 100`,
      [DEFAULT_KB_ID],
    );
    return rows;
  }

  @Get('v1/documents/:id')
  async getV1(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    await this.requireV1Auth(req);
    const res = await this.db.pool.query(
      `SELECT ${FIELDS} FROM versions WHERE id = $1 AND knowledge_base_id = $2`,
      [id, DEFAULT_KB_ID],
    );
    if (!res.rowCount) throw new NotFoundException();
    return res.rows[0];
  }

  @Get('v1/citations/:id')
  async citeV1(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    await this.requireV1Auth(req);
    const { rows } = await this.db.pool.query(
      `SELECT c.id, v.key, v.id AS "versionId", v.document_id AS "documentId",
              COALESCE(d.display_name, v.key) AS "displayName",
              c.text, c.location, c.evidence_origin AS "evidenceOrigin", c.review_status AS "reviewStatus"
       FROM chunks c
       JOIN versions v ON c.version_id = v.id
       JOIN documents d ON d.id = v.document_id
       WHERE v.knowledge_base_id = $1 AND v.status = 'active' AND c.id = $2`,
      [DEFAULT_KB_ID, id],
    );
    if (!rows.length) throw new NotFoundException('Citation unavailable or superseded');
    const downgraded = downgradeCitationToV1(rows[0] as CitationV2);
    // Strict §3.1.4: unreviewed VLM/graph/synthesized/non-v1 locations return 404 in v1
    if (!downgraded) throw new NotFoundException('Citation incompatible with v1 contract');
    return downgraded;
  }

  @Post('v1/questions')
  @HttpCode(200)
  async askV1(@Body() body: unknown, @Req() req: Request) {
    await this.requireV1Auth(req);
    const input = question.safeParse(body);
    if (!input.success) {
      throw new BadRequestException('Expected question (1–500 characters)');
    }
    const { answer } = await this.retrieval.retrieveAndDecide({
      workspaceId: DEFAULT_WORKSPACE_ID,
      knowledgeBaseIds: [DEFAULT_KB_ID],
      question: input.data.question,
    });
    const downgraded = downgradeResultToV1(answer);
    const citationIds = downgraded.citations.map((c) => c.id);
    const audit = await this.db.pool.query<{ id: string }>(
      `INSERT INTO decisions (status, reason, generated, citations)
       SELECT $1, $2, $3, $4::uuid[]
       WHERE (SELECT count(*) FROM chunks c JOIN versions v ON v.id = c.version_id
              WHERE v.knowledge_base_id = $5 AND v.status = 'active' AND c.id = ANY($4::uuid[])) = cardinality($4::uuid[])
       RETURNING id`,
      [downgraded.status, downgraded.reason, downgraded.generationCalled, citationIds, DEFAULT_KB_ID],
    );
    if (!audit.rowCount) throw new ConflictException('Sources changed during query, retry');
    return { ...downgraded, requestId: audit.rows[0].id };
  }
}
