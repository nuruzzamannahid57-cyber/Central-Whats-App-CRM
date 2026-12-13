import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from './db.js';

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');

async function ensureTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

async function appliedNames(client) {
  const res = await client.query('SELECT name FROM schema_migrations ORDER BY name');
  return new Set(res.rows.map((r) => r.name));
}

export async function migrateUp() {
  const client = await pool.connect();
  try {
    await ensureTable(client);
    const done = await appliedNames(client);
    const files = (await fs.readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
    let applied = 0;
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        applied += 1;
        console.log(`[migrate] applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${err.message}`);
      }
    }
    if (applied === 0) console.log('[migrate] database already up to date');
    return applied;
  } finally {
    client.release();
  }
}

export async function migrateStatus() {
  const client = await pool.connect();
  try {
    await ensureTable(client);
    const done = await appliedNames(client);
    const files = (await fs.readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) console.log(`${done.has(f) ? '[x]' : '[ ]'} ${f}`);
  } finally {
    client.release();
  }
}

// CLI
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cmd = process.argv[2] || 'up';
  try {
    if (cmd === 'status') await migrateStatus();
    else await migrateUp();
    await pool.end();
    process.exit(0);
  } catch (err) {
    console.error('[migrate] error:', err.message);
    process.exit(1);
  }
}
