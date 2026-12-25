import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Pool } from 'pg';
import { runMigrations } from '../migrations/runner.js';

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  console.error('ERROR: DATABASE_URL is required');
  process.exit(1);
}

// Resolve SQL migration directory whether running from dist/ or source layout
const candidateDirs = [
  resolve(process.cwd(), 'migrations'),
  resolve(process.cwd(), 'apps/api/src/migrations'),
];
const sqlDir = candidateDirs.find((d) => existsSync(d));
if (!sqlDir) {
  console.error('ERROR: Could not locate SQL migrations directory');
  process.exit(1);
}

// Optional check: ensure sql files are valid
const files = (await readdir(sqlDir)).filter((f) => f.endsWith('.sql'));
if (!files.length) {
  console.error('ERROR: No SQL migration files found in', sqlDir);
  process.exit(1);
}
if (process.env.COPY_MIGRATIONS_TO) {
  await mkdir(process.env.COPY_MIGRATIONS_TO, { recursive: true });
  for (const f of files) {
    await copyFile(join(sqlDir, f), join(process.env.COPY_MIGRATIONS_TO, f));
  }
}

const pool = new Pool({ connectionString: dbUrl, max: 2 });
try {
  const result = await runMigrations(pool, sqlDir);
  console.log(JSON.stringify({ ok: true, ...result }, null, 2));
} finally {
  await pool.end();
}
