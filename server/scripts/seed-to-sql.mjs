// One-shot helper: run migrations + seed against a throwaway embedded Postgres,
// then pg_dump --data-only --inserts to stdout (SQL to feed Supabase).
// Usage: DATABASE_URL=... node scripts/seed-to-sql.mjs > /tmp/seed.sql
import { spawnSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const binDir = path.resolve(__dirname, '../../node_modules/@embedded-postgres/linux-x64/native/bin');
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL required');

for (const bin of ['migrate', 'seed']) {
  const script = bin === 'migrate' ? 'src/migrate.js' : 'seed/seed.js';
  const args = bin === 'migrate' ? ['src/migrate.js', 'up'] : ['seed/seed.js'];
  const r = spawnSync('node', args, { env: process.env, stdio: 'inherit', cwd: path.resolve(__dirname, '..') });
  if (r.status !== 0) throw new Error(`${bin} failed`);
}

const dump = spawnSync(
  path.join(binDir, 'pg_dump'),
  [
    url,
    '--data-only',
    '--inserts',
    '--no-owner',
    '--no-privileges',
    '--disable-triggers', // ensure pure DML
  ],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
);
if (dump.status !== 0) {
  process.stderr.write(dump.stderr || '');
  throw new Error('pg_dump failed');
}
let sql = dump.stdout;
// Drop pg_dump session artifacts we don't need
sql = sql.replace(/^SET .*;$/gm, '').replace(/^SELECT pg_catalog\.set_config.*;$/gm, '');
process.stdout.write(sql);
