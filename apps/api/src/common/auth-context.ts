import { HttpStatus, Injectable } from '@nestjs/common';
import { hasRole, type WorkspaceRole } from '@pinrag/shared';
import type { AppConfig } from './config.js';
import { safeEqual, sha256Hex } from './crypto.js';
import { DbService, DEFAULT_WORKSPACE_ID } from './db.js';
import { AppError } from './errors.js';

export type IdentityKind = 'session' | 'api_key' | 'legacy_token' | 'published_guest';

export interface RequestIdentity {
  kind: IdentityKind;
  userId: string | null;
  email: string | null;
  displayName: string;
  sessionId: string | null;
  csrfToken: string | null;
  apiKeyId: string | null;
  scopes: string[];
  /** Restricted workspace scope for legacy API_TOKEN or API key */
  restrictedWorkspaceId: string | null;
  restrictedKbIds: string[] | null;
  appId: string | null;
}

export const SESSION_COOKIE_NAME = 'pinrag_session';

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly config: AppConfig,
    private readonly db: DbService,
  ) {}

  async resolveRequest(req: {
    headers: Record<string, string | string[] | undefined>;
    method?: string;
  }): Promise<RequestIdentity | null> {
    const authHeader = String(req.headers.authorization ?? '');
    if (authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      // 1) Legacy API_TOKEN -> scoped strictly to DEFAULT_WORKSPACE_ID (§8.3)
      if (safeEqual(token, this.config.apiToken)) {
        return {
          kind: 'legacy_token',
          userId: null,
          email: null,
          displayName: 'Legacy API Token',
          sessionId: null,
          csrfToken: null,
          apiKeyId: null,
          scopes: ['v1:all', 'qa:ask', 'citations:read'],
          restrictedWorkspaceId: DEFAULT_WORKSPACE_ID,
          restrictedKbIds: null,
          appId: null,
        };
      }
      // 2) Scoped API Key (SHA-256 irreversible hash lookup)
      const hash = sha256Hex(token);
      const res = await this.db.pool.query<{
        id: string;
        workspace_id: string;
        name: string;
        scopes: string[];
        knowledge_base_ids: string[] | null;
        app_id: string | null;
      }>(
        `SELECT id, workspace_id, name, scopes, knowledge_base_ids, app_id
         FROM api_keys
         WHERE key_hash = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
        [hash],
      );
      if (res.rowCount) {
        const key = res.rows[0];
        void this.db.pool
          .query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [key.id])
          .catch(() => undefined);
        return {
          kind: 'api_key',
          userId: null,
          email: null,
          displayName: `API Key: ${key.name}`,
          sessionId: null,
          csrfToken: null,
          apiKeyId: key.id,
          scopes: key.scopes,
          restrictedWorkspaceId: key.workspace_id,
          restrictedKbIds: key.knowledge_base_ids,
          appId: key.app_id,
        };
      }
      return null;
    }

    // 3) Server-side session cookie
    const cookies = parseCookieHeader(String(req.headers.cookie ?? ''));
    const sessionToken = cookies[SESSION_COOKIE_NAME];
    if (!sessionToken) return null;

    const hash = sha256Hex(sessionToken);
    const res = await this.db.pool.query<{
      session_id: string;
      csrf_token: string;
      user_id: string;
      email: string;
      display_name: string;
      status: string;
    }>(
      `SELECT s.id AS session_id, s.csrf_token, u.id AS user_id, u.email, u.display_name, u.status
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
      [hash],
    );
    if (!res.rowCount || res.rows[0].status !== 'active') return null;
    const row = res.rows[0];

    // CSRF validation on state-changing cookie-authenticated requests
    const method = (req.method ?? 'GET').toUpperCase();
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      const csrfHeader = String(req.headers['x-csrf-token'] ?? '');
      if (csrfHeader && !safeEqual(csrfHeader, row.csrf_token)) {
        throw new AppError('FORBIDDEN', 'CSRF token mismatch', HttpStatus.FORBIDDEN);
      }
    }

    void this.db.pool
      .query('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [row.session_id])
      .catch(() => undefined);

    return {
      kind: 'session',
      userId: row.user_id,
      email: row.email,
      displayName: row.display_name,
      sessionId: row.session_id,
      csrfToken: row.csrf_token,
      apiKeyId: null,
      scopes: ['*'],
      restrictedWorkspaceId: null,
      restrictedKbIds: null,
      appId: null,
    };
  }

  async requireIdentity(req: { headers: Record<string, string | string[] | undefined>; method?: string }) {
    const identity = await this.resolveRequest(req);
    if (!identity) {
      throw new AppError('UNAUTHENTICATED', 'Authentication required', HttpStatus.UNAUTHORIZED);
    }
    return identity;
  }

  async requireWorkspaceRole(
    identity: RequestIdentity,
    workspaceId: string,
    required: WorkspaceRole,
  ): Promise<WorkspaceRole> {
    if (identity.kind === 'legacy_token') {
      // Legacy API_TOKEN is explicitly barred from new admin/other-workspace endpoints (§8.3)
      if (workspaceId !== DEFAULT_WORKSPACE_ID) {
        throw new AppError('FORBIDDEN', 'Legacy API token restricted to default workspace', HttpStatus.FORBIDDEN);
      }
      throw new AppError('FORBIDDEN', 'Legacy API token cannot access v2 workspace management APIs', HttpStatus.FORBIDDEN);
    }
    if (identity.kind === 'api_key') {
      if (identity.restrictedWorkspaceId !== workspaceId) {
        throw new AppError('FORBIDDEN', 'API key not scoped to this workspace', HttpStatus.FORBIDDEN);
      }
      if (required === 'viewer') return 'viewer';
      if (required === 'editor' && identity.scopes.includes('docs:write')) return 'editor';
      throw new AppError('FORBIDDEN', 'API key lacks required role scope', HttpStatus.FORBIDDEN);
    }
    if (!identity.userId) {
      throw new AppError('FORBIDDEN', 'User identity required', HttpStatus.FORBIDDEN);
    }
    const res = await this.db.pool.query<{ role: WorkspaceRole }>(
      'SELECT role FROM memberships WHERE workspace_id = $1 AND user_id = $2',
      [workspaceId, identity.userId],
    );
    if (!res.rowCount) {
      throw new AppError('FORBIDDEN', 'Not a member of this workspace', HttpStatus.FORBIDDEN);
    }
    const role = res.rows[0].role;
    if (!hasRole(role, required)) {
      throw new AppError('FORBIDDEN', `Requires role ${required}`, HttpStatus.FORBIDDEN);
    }
    return role;
  }

  async getAuthorizedKbIds(identity: RequestIdentity, workspaceId: string): Promise<string[]> {
    if (identity.kind === 'api_key' || identity.kind === 'published_guest') {
      if (identity.restrictedWorkspaceId !== workspaceId) return [];
      if (identity.restrictedKbIds && identity.restrictedKbIds.length > 0) {
        return identity.restrictedKbIds;
      }
      const all = await this.db.pool.query<{ id: string }>(
        'SELECT id FROM knowledge_bases WHERE workspace_id = $1 AND NOT archived',
        [workspaceId],
      );
      return all.rows.map((r) => r.id);
    }
    if (!identity.userId) return [];
    const mem = await this.db.pool.query<{ role: WorkspaceRole }>(
      'SELECT role FROM memberships WHERE workspace_id = $1 AND user_id = $2',
      [workspaceId, identity.userId],
    );
    if (!mem.rowCount) return [];
    const role = mem.rows[0].role;
    // Note: owner/admin manage workspace, restricted KBs still enforce explicit grants unless owner
    const res = await this.db.pool.query<{ id: string }>(
      `SELECT kb.id
       FROM knowledge_bases kb
       LEFT JOIN knowledge_base_grants g
         ON g.knowledge_base_id = kb.id AND g.user_id = $2
       WHERE kb.workspace_id = $1
         AND NOT kb.archived
         AND ($3 = 'owner' OR NOT kb.restricted OR g.user_id IS NOT NULL)`,
      [workspaceId, identity.userId, role],
    );
    return res.rows.map((r) => r.id);
  }

  async requireKbAccess(
    identity: RequestIdentity,
    kbId: string,
    required: WorkspaceRole = 'viewer',
  ): Promise<{ workspaceId: string; role: WorkspaceRole; aclRevision: number }> {
    const kbRes = await this.db.pool.query<{ workspace_id: string; restricted: boolean; acl_revision: string }>(
      'SELECT workspace_id, restricted, acl_revision::text FROM knowledge_bases WHERE id = $1 AND NOT archived',
      [kbId],
    );
    if (!kbRes.rowCount) {
      throw new AppError('NOT_FOUND', 'Knowledge base not found', HttpStatus.NOT_FOUND);
    }
    const kb = kbRes.rows[0];

    if (identity.kind === 'api_key' || identity.kind === 'published_guest') {
      if (
        identity.restrictedWorkspaceId !== kb.workspace_id ||
        (identity.restrictedKbIds && !identity.restrictedKbIds.includes(kbId))
      ) {
        // Use 404 to avoid leaking existence across tenants (§8.1)
        throw new AppError('NOT_FOUND', 'Knowledge base not found', HttpStatus.NOT_FOUND);
      }
      if (required !== 'viewer') {
        throw new AppError('FORBIDDEN', 'Read-only scope', HttpStatus.FORBIDDEN);
      }
      return { workspaceId: kb.workspace_id, role: 'viewer', aclRevision: Number(kb.acl_revision) };
    }

    if (!identity.userId) {
      throw new AppError('NOT_FOUND', 'Knowledge base not found', HttpStatus.NOT_FOUND);
    }

    const mem = await this.db.pool.query<{ role: WorkspaceRole }>(
      'SELECT role FROM memberships WHERE workspace_id = $1 AND user_id = $2',
      [kb.workspace_id, identity.userId],
    );
    if (!mem.rowCount) {
      throw new AppError('NOT_FOUND', 'Knowledge base not found', HttpStatus.NOT_FOUND);
    }
    let effectiveRole: WorkspaceRole = mem.rows[0].role;
    if (kb.restricted && effectiveRole !== 'owner') {
      const grant = await this.db.pool.query<{ role: WorkspaceRole }>(
        'SELECT role FROM knowledge_base_grants WHERE knowledge_base_id = $1 AND user_id = $2',
        [kbId, identity.userId],
      );
      if (!grant.rowCount) {
        throw new AppError('NOT_FOUND', 'Knowledge base not found', HttpStatus.NOT_FOUND);
      }
      effectiveRole = grant.rows[0].role;
    }
    if (!hasRole(effectiveRole, required)) {
      throw new AppError('FORBIDDEN', `Requires ${required} permission`, HttpStatus.FORBIDDEN);
    }
    return { workspaceId: kb.workspace_id, role: effectiveRole, aclRevision: Number(kb.acl_revision) };
  }

  buildSessionCookie(token: string, maxAgeSeconds = 7 * 24 * 3600): string {
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      'Path=/',
      `Max-Age=${maxAgeSeconds}`,
      'HttpOnly',
      'SameSite=Lax',
    ];
    if (this.config.cookieSecure) parts.push('Secure');
    return parts.join('; ');
  }

  buildClearSessionCookie(): string {
    const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'Max-Age=0', 'HttpOnly', 'SameSite=Lax'];
    if (this.config.cookieSecure) parts.push('Secure');
    return parts.join('; ');
  }
}
