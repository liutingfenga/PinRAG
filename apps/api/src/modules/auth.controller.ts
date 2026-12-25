import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import type { HttpRequest as Request, HttpResponse as Response } from '../common/http-types.js';
import { z } from 'zod';
import { metadataFieldType, workspaceRole } from '@pinrag/shared';
import { AuthService } from '../common/auth-context.js';
import { hashPassword, randomToken, sha256Hex, verifyPassword } from '../common/crypto.js';
import { DbService } from '../common/db.js';
import { AppError } from '../common/errors.js';

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(200),
});
const changePwdSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(12).max(200),
});
const createWsSchema = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,48}$/),
  name: z.string().trim().min(1).max(100),
  description: z.string().max(500).default(''),
});
const addMemberSchema = z.object({
  email: z.string().email(),
  role: workspaceRole,
});
const inviteSchema = z.object({
  email: z.string().email(),
  role: z.enum(['admin', 'editor', 'viewer']),
  expiresHours: z.coerce.number().int().min(1).max(168).default(72),
});
const acceptInviteSchema = z.object({
  displayName: z.string().trim().min(1).max(100),
  password: z.string().min(12).max(200),
});
const createKbSchema = z.object({
  workspaceId: z.string().uuid(),
  name: z.string().trim().min(1).max(100),
  description: z.string().max(500).default(''),
  icon: z.string().max(40).default('book'),
  restricted: z.boolean().default(false),
  autoPublish: z.boolean().default(true),
  graphEnabled: z.boolean().default(false),
});
const metadataFieldSchema = z.object({
  name: z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/),
  label: z.string().trim().min(1).max(100),
  fieldType: metadataFieldType,
  required: z.boolean().default(false),
  defaultValue: z.unknown().optional(),
  enumOptions: z.array(z.string()).optional(),
});

@Controller('v2')
export class AuthWorkspaceController {
  constructor(
    private readonly db: DbService,
    private readonly auth: AuthService,
  ) {}

  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', 'Expected email and password', HttpStatus.BAD_REQUEST);
    }
    const email = parsed.data.email.toLowerCase();
    const uRes = await this.db.pool.query<{
      id: string;
      email: string;
      display_name: string;
      password_hash: string;
      status: string;
    }>('SELECT id, email, display_name, password_hash, status FROM users WHERE email = $1', [email]);
    if (!uRes.rowCount || uRes.rows[0].status !== 'active') {
      throw new AppError('UNAUTHENTICATED', 'Invalid email or password', HttpStatus.UNAUTHORIZED);
    }
    const user = uRes.rows[0];
    const ok = await verifyPassword(parsed.data.password, user.password_hash);
    if (!ok) {
      throw new AppError('UNAUTHENTICATED', 'Invalid email or password', HttpStatus.UNAUTHORIZED);
    }
    const rawToken = randomToken(32);
    const csrfToken = randomToken(24);
    const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000);
    await this.db.pool.query(
      `INSERT INTO sessions (user_id, token_hash, csrf_token, user_agent, ip_address, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [user.id, sha256Hex(rawToken), csrfToken, req.headers['user-agent'] ?? null, req.ip ?? null, expiresAt],
    );
    res.setHeader('Set-Cookie', this.auth.buildSessionCookie(rawToken));
    return {
      user: { id: user.id, email: user.email, displayName: user.display_name },
      csrfToken,
      expiresAt: expiresAt.toISOString(),
    };
  }

  @Post('auth/logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const id = await this.auth.resolveRequest(req);
    if (id?.sessionId) {
      await this.db.pool.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [
        id.sessionId,
      ]);
    }
    res.setHeader('Set-Cookie', this.auth.buildClearSessionCookie());
    return { ok: true };
  }

  @Get('auth/me')
  async me(@Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    if (!identity.userId) {
      return {
        identityKind: identity.kind,
        user: null,
        csrfToken: null,
        workspaces: [],
      };
    }
    const wsRes = await this.db.pool.query(
      `SELECT w.id, w.slug, w.name, w.description, m.role, w.acl_revision::text AS "aclRevision"
       FROM workspaces w
       JOIN memberships m ON m.workspace_id = w.id
       WHERE m.user_id = $1
       ORDER BY w.created_at ASC`,
      [identity.userId],
    );
    return {
      identityKind: identity.kind,
      user: {
        id: identity.userId,
        email: identity.email,
        displayName: identity.displayName,
      },
      csrfToken: identity.csrfToken,
      workspaces: wsRes.rows.map((r) => ({ ...r, aclRevision: Number(r.aclRevision) })),
    };
  }

  @Post('auth/change-password')
  @HttpCode(200)
  async changePassword(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    if (!identity.userId) {
      throw new AppError('FORBIDDEN', 'Session user required', HttpStatus.FORBIDDEN);
    }
    const parsed = changePwdSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', 'New password must be at least 12 characters', HttpStatus.BAD_REQUEST);
    }
    const uRes = await this.db.pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [identity.userId],
    );
    if (!uRes.rowCount || !(await verifyPassword(parsed.data.currentPassword, uRes.rows[0].password_hash))) {
      throw new AppError('UNAUTHENTICATED', 'Current password incorrect', HttpStatus.UNAUTHORIZED);
    }
    const newHash = await hashPassword(parsed.data.newPassword);
    await this.db.pool.query('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1', [
      identity.userId,
      newHash,
    ]);
    // Revoke all other sessions on password change (§3.2)
    await this.db.pool.query(
      'UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL',
      [identity.userId, identity.sessionId],
    );
    return { ok: true };
  }

  @Get('auth/sessions')
  async listSessions(@Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    if (!identity.userId) throw new AppError('FORBIDDEN', 'Session user required', HttpStatus.FORBIDDEN);
    const res = await this.db.pool.query(
      `SELECT id, user_agent AS "userAgent", ip_address AS "ipAddress",
              created_at AS "createdAt", last_seen_at AS "lastSeenAt", expires_at AS "expiresAt",
              (id = $2) AS current
       FROM sessions
       WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
       ORDER BY last_seen_at DESC`,
      [identity.userId, identity.sessionId],
    );
    return { items: res.rows };
  }

  @Delete('auth/sessions/:id')
  async revokeSession(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    if (!identity.userId) throw new AppError('FORBIDDEN', 'Session user required', HttpStatus.FORBIDDEN);
    await this.db.pool.query(
      'UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2',
      [id, identity.userId],
    );
    return { ok: true };
  }

  @Get('workspaces')
  async listWorkspaces(@Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    if (!identity.userId) throw new AppError('FORBIDDEN', 'Session user required', HttpStatus.FORBIDDEN);
    const res = await this.db.pool.query(
      `SELECT w.id, w.slug, w.name, w.description, m.role, w.acl_revision::text AS "aclRevision",
              w.retention_days AS "retentionDays", w.diagnostic_logging AS "diagnosticLogging",
              w.created_at AS "createdAt"
       FROM workspaces w
       JOIN memberships m ON m.workspace_id = w.id
       WHERE m.user_id = $1
       ORDER BY w.created_at ASC`,
      [identity.userId],
    );
    return { items: res.rows.map((r) => ({ ...r, aclRevision: Number(r.aclRevision) })) };
  }

  @Post('workspaces')
  async createWorkspace(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    if (!identity.userId) throw new AppError('FORBIDDEN', 'Session user required', HttpStatus.FORBIDDEN);
    const parsed = createWsSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    }
    const ws = await this.db.pool.query(
      `INSERT INTO workspaces (slug, name, description) VALUES ($1, $2, $3)
       RETURNING id, slug, name, description, acl_revision::text AS "aclRevision", created_at AS "createdAt"`,
      [parsed.data.slug, parsed.data.name, parsed.data.description],
    );
    await this.db.pool.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
      [ws.rows[0].id, identity.userId],
    );
    return { ...ws.rows[0], aclRevision: Number(ws.rows[0].aclRevision), role: 'owner' };
  }

  @Get('workspaces/:id')
  async getWorkspace(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const role = await this.auth.requireWorkspaceRole(identity, id, 'viewer');
    const res = await this.db.pool.query(
      `SELECT id, slug, name, description, acl_revision::text AS "aclRevision",
              retention_days AS "retentionDays", diagnostic_logging AS "diagnosticLogging",
              created_at AS "createdAt"
       FROM workspaces WHERE id = $1`,
      [id],
    );
    return { ...res.rows[0], role, aclRevision: Number(res.rows[0].aclRevision) };
  }

  @Patch('workspaces/:id')
  async updateWorkspace(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, id, 'owner');
    const schema = z.object({
      name: z.string().trim().min(1).max(100).optional(),
      description: z.string().max(500).optional(),
      retentionDays: z.coerce.number().int().min(1).max(3650).optional(),
      diagnosticLogging: z.boolean().optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const res = await this.db.pool.query(
      `UPDATE workspaces
       SET name = COALESCE($2, name),
           description = COALESCE($3, description),
           retention_days = COALESCE($4, retention_days),
           diagnostic_logging = COALESCE($5, diagnostic_logging),
           updated_at = now()
       WHERE id = $1
       RETURNING id, slug, name, description, retention_days AS "retentionDays", diagnostic_logging AS "diagnosticLogging"`,
      [id, parsed.data.name ?? null, parsed.data.description ?? null, parsed.data.retentionDays ?? null, parsed.data.diagnosticLogging ?? null],
    );
    return res.rows[0];
  }

  @Get('workspaces/:id/members')
  async listMembers(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, id, 'admin');
    const res = await this.db.pool.query(
      `SELECT u.id AS "userId", u.email, u.display_name AS "displayName", m.role, m.created_at AS "joinedAt"
       FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = $1 ORDER BY m.created_at ASC`,
      [id],
    );
    return { items: res.rows };
  }

  @Post('workspaces/:id/members')
  async addMember(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, id, 'owner');
    const parsed = addMemberSchema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const uRes = await this.db.pool.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [
      parsed.data.email.toLowerCase(),
    ]);
    if (!uRes.rowCount) {
      throw new AppError('NOT_FOUND', 'User not found; send an invitation instead', HttpStatus.NOT_FOUND);
    }
    await this.db.pool.query(
      `INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [id, uRes.rows[0].id, parsed.data.role],
    );
    const aclRevision = await this.db.bumpAclRevision(id, 'member_upserted', identity.userId);
    await this.db.audit(id, identity.userId, 'member_upsert', 'user', uRes.rows[0].id, {
      role: parsed.data.role,
    });
    return { ok: true, aclRevision };
  }

  @Patch('workspaces/:id/members/:userId')
  async updateMemberRole(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, id, 'owner');
    const parsed = z.object({ role: workspaceRole }).safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', 'Invalid role', HttpStatus.BAD_REQUEST);
    await this.db.pool.query(
      'UPDATE memberships SET role = $3 WHERE workspace_id = $1 AND user_id = $2',
      [id, userId, parsed.data.role],
    );
    const aclRevision = await this.db.bumpAclRevision(id, 'member_role_changed', identity.userId);
    return { ok: true, aclRevision };
  }

  @Delete('workspaces/:id/members/:userId')
  async removeMember(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Req() req: Request,
  ) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, id, 'owner');
    await this.db.pool.query('DELETE FROM memberships WHERE workspace_id = $1 AND user_id = $2', [
      id,
      userId,
    ]);
    await this.db.pool.query(
      `DELETE FROM knowledge_base_grants WHERE user_id = $1
       AND knowledge_base_id IN (SELECT id FROM knowledge_bases WHERE workspace_id = $2)`,
      [userId, id],
    );
    const aclRevision = await this.db.bumpAclRevision(id, 'member_removed', identity.userId);
    await this.db.audit(id, identity.userId, 'member_remove', 'user', userId);
    return { ok: true, aclRevision };
  }

  @Post('workspaces/:id/invitations')
  async createInvitation(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, id, 'owner');
    const parsed = inviteSchema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const rawToken = randomToken(24);
    const expiresAt = new Date(Date.now() + parsed.data.expiresHours * 3600 * 1000);
    const res = await this.db.pool.query(
      `INSERT INTO invitations (workspace_id, email, role, token_hash, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, email, role, expires_at AS "expiresAt"`,
      [id, parsed.data.email.toLowerCase(), parsed.data.role, sha256Hex(rawToken), identity.userId, expiresAt],
    );
    // Single-time token returned ONLY on creation
    return { ...res.rows[0], token: rawToken };
  }

  @Delete('invitations/:id')
  async revokeInvitation(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const inv = await this.db.pool.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM invitations WHERE id = $1',
      [id],
    );
    if (!inv.rowCount) throw new AppError('NOT_FOUND', 'Invitation not found', HttpStatus.NOT_FOUND);
    await this.auth.requireWorkspaceRole(identity, inv.rows[0].workspace_id, 'owner');
    await this.db.pool.query('UPDATE invitations SET revoked_at = now() WHERE id = $1', [id]);
    return { ok: true };
  }

  @Post('invitations/:token/accept')
  async acceptInvitation(@Param('token') token: string, @Body() body: unknown) {
    const parsed = acceptInviteSchema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const hash = sha256Hex(token);
    const client = await this.db.pool.connect();
    try {
      await client.query('BEGIN');
      const invRes = await client.query<{
        id: string;
        workspace_id: string;
        email: string;
        role: string;
      }>(
        `SELECT id, workspace_id, email, role FROM invitations
         WHERE token_hash = $1 AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at > now()
         FOR UPDATE`,
        [hash],
      );
      if (!invRes.rowCount) {
        throw new AppError('NOT_FOUND', 'Invitation invalid or expired', HttpStatus.NOT_FOUND);
      }
      const inv = invRes.rows[0];
      const pwdHash = await hashPassword(parsed.data.password);
      const userRes = await client.query<{ id: string }>(
        `INSERT INTO users (email, display_name, password_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name
         RETURNING id`,
        [inv.email, parsed.data.displayName, pwdHash],
      );
      await client.query(
        `INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
        [inv.workspace_id, userRes.rows[0].id, inv.role],
      );
      await client.query('UPDATE invitations SET accepted_at = now() WHERE id = $1', [inv.id]);
      await this.db.bumpAclRevision(inv.workspace_id, 'invitation_accepted', userRes.rows[0].id, null, client);
      await client.query('COMMIT');
      return { ok: true, workspaceId: inv.workspace_id, userId: userRes.rows[0].id };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  @Get('workspaces/:id/external-identities')
  async listExternalIdentities(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, id, 'admin');
    const [identities, acls] = await Promise.all([
      this.db.pool.query(
        `SELECT id, provider, tenant_id AS "tenantId", external_user_id AS "externalUserId",
                local_user_id AS "localUserId", status, synced_at AS "syncedAt"
         FROM external_identities WHERE workspace_id = $1 ORDER BY synced_at DESC`,
        [id],
      ),
      this.db.pool.query(
        `SELECT id, provider, tenant_id AS "tenantId", external_principal_id AS "externalPrincipalId",
                external_principal_type AS "externalPrincipalType", knowledge_base_id AS "knowledgeBaseId",
                mapped_role AS "mappedRole", active, last_sync_ok AS "lastSyncOk", last_sync_error AS "lastSyncError"
         FROM external_acl_mappings WHERE workspace_id = $1 ORDER BY updated_at DESC`,
        [id],
      ),
    ]);
    return { identities: identities.rows, aclMappings: acls.rows };
  }

  @Put('workspaces/:id/external-identities')
  async upsertExternalIdentity(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireWorkspaceRole(identity, id, 'owner');
    const schema = z.object({
      provider: z.string().min(1).max(64),
      tenantId: z.string().min(1).max(128),
      externalUserId: z.string().min(1).max(128),
      localUserId: z.string().uuid().nullable(),
      status: z.enum(['active', 'unmapped', 'deprovisioned']).default('active'),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const res = await this.db.pool.query(
      `INSERT INTO external_identities (workspace_id, provider, tenant_id, external_user_id, local_user_id, status, synced_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (workspace_id, provider, tenant_id, external_user_id)
       DO UPDATE SET local_user_id = EXCLUDED.local_user_id, status = EXCLUDED.status, synced_at = now()
       RETURNING id, status`,
      [id, parsed.data.provider, parsed.data.tenantId, parsed.data.externalUserId, parsed.data.localUserId, parsed.data.status],
    );
    await this.db.bumpAclRevision(id, 'external_identity_updated', identity.userId);
    return res.rows[0];
  }

  // --- Knowledge bases & grants ---
  @Get('knowledge-bases')
  async listKbs(@Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const workspaceId = String(req.query.workspaceId ?? '');
    if (!workspaceId) {
      throw new AppError('VALIDATION_ERROR', 'workspaceId query param required', HttpStatus.BAD_REQUEST);
    }
    await this.auth.requireWorkspaceRole(identity, workspaceId, 'viewer');
    const allowedIds = await this.auth.getAuthorizedKbIds(identity, workspaceId);
    if (!allowedIds.length) return { items: [], total: 0 };
    const res = await this.db.pool.query(
      `SELECT kb.id, kb.workspace_id AS "workspaceId", kb.name, kb.description, kb.icon,
              kb.restricted, kb.auto_publish AS "autoPublish", kb.graph_enabled AS "graphEnabled",
              kb.active_index_revision_id AS "activeIndexRevisionId",
              kb.annotation_revision::text AS "annotationRevision",
              kb.metadata_revision::text AS "metadataRevision",
              kb.graph_revision::text AS "graphRevision",
              kb.acl_revision::text AS "aclRevision",
              (SELECT count(*)::int FROM documents d WHERE d.knowledge_base_id = kb.id AND NOT d.archived) AS "documentCount",
              (SELECT count(*)::int FROM versions v WHERE v.knowledge_base_id = kb.id AND v.status = 'active') AS "activeVersionCount",
              kb.updated_at AS "updatedAt"
       FROM knowledge_bases kb
       WHERE kb.id = ANY($1::uuid[]) AND NOT kb.archived
       ORDER BY kb.updated_at DESC`,
      [allowedIds],
    );
    return {
      items: res.rows.map((r) => ({
        ...r,
        annotationRevision: Number(r.annotationRevision),
        metadataRevision: Number(r.metadataRevision),
        graphRevision: Number(r.graphRevision),
        aclRevision: Number(r.aclRevision),
      })),
      total: res.rowCount ?? 0,
    };
  }

  @Post('knowledge-bases')
  async createKb(@Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const parsed = createKbSchema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    await this.auth.requireWorkspaceRole(identity, parsed.data.workspaceId, 'admin');
    const res = await this.db.pool.query(
      `INSERT INTO knowledge_bases (workspace_id, name, description, icon, restricted, auto_publish, graph_enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, workspace_id AS "workspaceId", name, description, icon, restricted,
                 auto_publish AS "autoPublish", graph_enabled AS "graphEnabled", created_at AS "createdAt"`,
      [
        parsed.data.workspaceId,
        parsed.data.name,
        parsed.data.description,
        parsed.data.icon,
        parsed.data.restricted,
        parsed.data.autoPublish,
        parsed.data.graphEnabled,
      ],
    );
    if (identity.userId) {
      await this.db.pool.query(
        "INSERT INTO knowledge_base_grants (knowledge_base_id, user_id, role, granted_by) VALUES ($1, $2, 'admin', $2) ON CONFLICT DO NOTHING",
        [res.rows[0].id, identity.userId],
      );
    }
    return res.rows[0];
  }

  @Get('knowledge-bases/:id')
  async getKb(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const { role } = await this.auth.requireKbAccess(identity, id, 'viewer');
    const res = await this.db.pool.query(
      `SELECT id, workspace_id AS "workspaceId", name, description, icon, restricted,
              auto_publish AS "autoPublish", graph_enabled AS "graphEnabled",
              active_index_revision_id AS "activeIndexRevisionId",
              active_policy_revision_id AS "activePolicyRevisionId",
              annotation_revision::text AS "annotationRevision",
              metadata_revision::text AS "metadataRevision",
              graph_revision::text AS "graphRevision",
              acl_revision::text AS "aclRevision",
              updated_at AS "updatedAt"
       FROM knowledge_bases WHERE id = $1`,
      [id],
    );
    return { ...res.rows[0], role };
  }

  @Patch('knowledge-bases/:id')
  async updateKb(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const { workspaceId } = await this.auth.requireKbAccess(identity, id, 'admin');
    const schema = z.object({
      name: z.string().trim().min(1).max(100).optional(),
      description: z.string().max(500).optional(),
      restricted: z.boolean().optional(),
      autoPublish: z.boolean().optional(),
      graphEnabled: z.boolean().optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const res = await this.db.pool.query(
      `UPDATE knowledge_bases
       SET name = COALESCE($2, name),
           description = COALESCE($3, description),
           restricted = COALESCE($4, restricted),
           auto_publish = COALESCE($5, auto_publish),
           graph_enabled = COALESCE($6, graph_enabled),
           updated_at = now()
       WHERE id = $1
       RETURNING id, name, description, restricted, auto_publish AS "autoPublish", graph_enabled AS "graphEnabled"`,
      [
        id,
        parsed.data.name ?? null,
        parsed.data.description ?? null,
        parsed.data.restricted ?? null,
        parsed.data.autoPublish ?? null,
        parsed.data.graphEnabled ?? null,
      ],
    );
    if (parsed.data.restricted !== undefined) {
      await this.db.bumpAclRevision(workspaceId, 'kb_restricted_toggled', identity.userId, id);
    }
    return res.rows[0];
  }

  @Delete('knowledge-bases/:id')
  async archiveKb(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const { workspaceId } = await this.auth.requireKbAccess(identity, id, 'admin');
    await this.db.pool.query('UPDATE knowledge_bases SET archived = true, updated_at = now() WHERE id = $1', [id]);
    await this.db.bumpAclRevision(workspaceId, 'kb_archived', identity.userId, id);
    return { ok: true };
  }

  @Get('knowledge-bases/:id/grants')
  async getKbGrants(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireKbAccess(identity, id, 'admin');
    const res = await this.db.pool.query(
      `SELECT g.user_id AS "userId", u.email, u.display_name AS "displayName", g.role
       FROM knowledge_base_grants g JOIN users u ON u.id = g.user_id
       WHERE g.knowledge_base_id = $1`,
      [id],
    );
    return { items: res.rows };
  }

  @Put('knowledge-bases/:id/grants')
  async replaceKbGrants(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const { workspaceId } = await this.auth.requireKbAccess(identity, id, 'admin');
    const parsed = z
      .object({
        grants: z.array(
          z.object({ userId: z.string().uuid(), role: z.enum(['admin', 'editor', 'viewer']) }),
        ),
      })
      .safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const client = await this.db.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM knowledge_base_grants WHERE knowledge_base_id = $1', [id]);
      for (const g of parsed.data.grants) {
        await client.query(
          'INSERT INTO knowledge_base_grants (knowledge_base_id, user_id, role, granted_by) VALUES ($1, $2, $3, $4)',
          [id, g.userId, g.role, identity.userId],
        );
      }
      const rev = await this.db.bumpAclRevision(workspaceId, 'kb_grants_replaced', identity.userId, id, client);
      await client.query('COMMIT');
      return { ok: true, aclRevision: rev };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  @Get('knowledge-bases/:id/metadata-fields')
  async listMetadataFields(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireKbAccess(identity, id, 'viewer');
    const res = await this.db.pool.query(
      `SELECT id, name, label, field_type AS "fieldType", required,
              default_value AS "defaultValue", enum_options AS "enumOptions"
       FROM metadata_fields WHERE knowledge_base_id = $1 ORDER BY created_at ASC`,
      [id],
    );
    return { items: res.rows };
  }

  @Post('knowledge-bases/:id/metadata-fields')
  async createMetadataField(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    await this.auth.requireKbAccess(identity, id, 'editor');
    const parsed = metadataFieldSchema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const res = await this.db.pool.query(
      `INSERT INTO metadata_fields (knowledge_base_id, name, label, field_type, required, default_value, enum_options)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::text[])
       RETURNING id, name, label, field_type AS "fieldType", required, default_value AS "defaultValue", enum_options AS "enumOptions"`,
      [
        id,
        parsed.data.name,
        parsed.data.label,
        parsed.data.fieldType,
        parsed.data.required,
        parsed.data.defaultValue !== undefined ? JSON.stringify(parsed.data.defaultValue) : null,
        parsed.data.enumOptions ?? null,
      ],
    );
    await this.db.pool.query(
      'UPDATE knowledge_bases SET metadata_revision = metadata_revision + 1 WHERE id = $1',
      [id],
    );
    return res.rows[0];
  }

  @Patch('metadata-fields/:fieldId')
  async updateMetadataField(
    @Param('fieldId', ParseUUIDPipe) fieldId: string,
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    const identity = await this.auth.requireIdentity(req);
    const fRes = await this.db.pool.query<{ knowledge_base_id: string }>(
      'SELECT knowledge_base_id FROM metadata_fields WHERE id = $1',
      [fieldId],
    );
    if (!fRes.rowCount) throw new AppError('NOT_FOUND', 'Metadata field not found', HttpStatus.NOT_FOUND);
    const kbId = fRes.rows[0].knowledge_base_id;
    await this.auth.requireKbAccess(identity, kbId, 'editor');
    const schema = z.object({
      label: z.string().trim().min(1).max(100).optional(),
      required: z.boolean().optional(),
      enumOptions: z.array(z.string()).optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', parsed.error.message, HttpStatus.BAD_REQUEST);
    const res = await this.db.pool.query(
      `UPDATE metadata_fields
       SET label = COALESCE($2, label), required = COALESCE($3, required), enum_options = COALESCE($4::text[], enum_options)
       WHERE id = $1 RETURNING id, name, label, field_type AS "fieldType", required, enum_options AS "enumOptions"`,
      [fieldId, parsed.data.label ?? null, parsed.data.required ?? null, parsed.data.enumOptions ?? null],
    );
    await this.db.pool.query(
      'UPDATE knowledge_bases SET metadata_revision = metadata_revision + 1 WHERE id = $1',
      [kbId],
    );
    return res.rows[0];
  }

  @Delete('metadata-fields/:fieldId')
  async deleteMetadataField(@Param('fieldId', ParseUUIDPipe) fieldId: string, @Req() req: Request) {
    const identity = await this.auth.requireIdentity(req);
    const fRes = await this.db.pool.query<{ knowledge_base_id: string }>(
      'SELECT knowledge_base_id FROM metadata_fields WHERE id = $1',
      [fieldId],
    );
    if (!fRes.rowCount) throw new AppError('NOT_FOUND', 'Metadata field not found', HttpStatus.NOT_FOUND);
    const kbId = fRes.rows[0].knowledge_base_id;
    await this.auth.requireKbAccess(identity, kbId, 'admin');
    await this.db.pool.query('DELETE FROM metadata_fields WHERE id = $1', [fieldId]);
    await this.db.pool.query(
      'UPDATE knowledge_bases SET metadata_revision = metadata_revision + 1 WHERE id = $1',
      [kbId],
    );
    return { ok: true };
  }
}
