import { createInterface } from 'node:readline/promises';
import { Pool } from 'pg';
import { hashPassword } from '../common/crypto.js';
import { runMigrations } from '../migrations/runner.js';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  console.error('ERROR: DATABASE_URL is required');
  process.exit(1);
}

async function promptLine(label: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(label)).trim();
  } finally {
    rl.close();
  }
}

const email = (process.env.BOOTSTRAP_ADMIN_EMAIL || (await promptLine('Owner email: '))).toLowerCase();
const displayName = process.env.BOOTSTRAP_ADMIN_NAME || 'Workspace Owner';
const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || (await promptLine('Owner password (>=12 chars): '));

if (!email.includes('@') || password.length < 12) {
  console.error('ERROR: Valid email and password (>=12 characters) are required. No default password is allowed.');
  process.exit(1);
}

const sqlDir = [resolve(process.cwd(), 'migrations'), resolve(process.cwd(), 'apps/api/src/migrations')].find((d) =>
  existsSync(d),
);
const pool = new Pool({ connectionString: dbUrl, max: 2 });
try {
  if (sqlDir) await runMigrations(pool, sqlDir);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(9910421)');
    const owners = await client.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM memberships WHERE role = 'owner'",
    );
    if (Number(owners.rows[0].count) > 0) {
      throw Error('BOOTSTRAP_ALREADY_COMPLETED: An owner account already exists.');
    }
    const wsRes = await client.query<{ id: string }>(
      "SELECT id FROM workspaces WHERE slug = 'default' LIMIT 1",
    );
    const workspaceId =
      wsRes.rows[0]?.id ??
      (
        await client.query<{ id: string }>(
          "INSERT INTO workspaces (slug, name, description) VALUES ('default', '默认工作空间', 'Initial workspace') RETURNING id",
        )
      ).rows[0].id;
    const hash = await hashPassword(password);
    const userRes = await client.query<{ id: string }>(
      'INSERT INTO users (email, display_name, password_hash) VALUES ($1, $2, $3) RETURNING id',
      [email, displayName, hash],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
      [workspaceId, userRes.rows[0].id],
    );
    await client.query('COMMIT');
    console.log(JSON.stringify({ ok: true, userId: userRes.rows[0].id, workspaceId, email }));
  } catch (e) {
    await client.query('ROLLBACK');
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
