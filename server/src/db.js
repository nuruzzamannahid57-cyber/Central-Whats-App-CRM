import pg from 'pg';
import config from './config.js';

const { Pool } = pg;

/**
 * Supabase's pooler serves a self-signed certificate chain, so pg's default
 * mapping of `sslmode=require` (→ verify-full) fails with
 * "self-signed certificate in certificate chain". Keep TLS encryption but skip
 * CA verification for require/prefer/no-verify; honor verify-ca/verify-full.
 * URLs without sslmode (e.g. local Postgres) are passed through untouched.
 */
function buildPoolConfig(databaseUrl) {
  if (!databaseUrl) return {};
  try {
    const url = new URL(databaseUrl);
    const mode = url.searchParams.get('sslmode');
    if (!mode) return { connectionString: databaseUrl };
    url.searchParams.delete('sslmode');
    const connectionString = url.toString();
    if (mode === 'verify-ca' || mode === 'verify-full') return { connectionString, ssl: {} };
    if (mode === 'disable') return { connectionString };
    return { connectionString, ssl: { rejectUnauthorized: false } };
  } catch {
    return { connectionString: databaseUrl };
  }
}

export const pool = new Pool({
  ...buildPoolConfig(config.databaseUrl),
  max: config.poolMax,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

pool.on('error', (err) => {
  // Avoid crashing on idle client errors (e.g. DB restart)
  console.error('[db] idle client error:', err.message);
});

export async function query(text, params) {
  return pool.query(text, params);
}

/** Return the first row or null. */
export async function one(text, params) {
  const res = await pool.query(text, params);
  return res.rows[0] ?? null;
}

/** Return all rows. */
export async function many(text, params) {
  const res = await pool.query(text, params);
  return res.rows;
}

/** Run fn inside a transaction; rolls back on error. */
export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  } finally {
    client.release();
  }
}

/** Convenience: run a query with a provided client (inside tx). */
export async function q(client, text, params) {
  return client.query(text, params);
}

export async function closePool() {
  await pool.end();
}

/**
 * Diagnostic: try every plausible Supabase endpoint for this project and
 * report which one accepts connections (used by /api/healthz?probe=1).
 * Candidate list is hardcoded — no user input — so it cannot be abused.
 */
export async function probeDbCandidates(databaseUrl) {
  const out = {};
  let base;
  try {
    base = new URL(databaseUrl);
  } catch {
    return { error: 'DATABASE_URL is not a URL' };
  }
  const password = decodeURIComponent(base.password || '');
  const ref = (base.username || '').includes('.')
    ? base.username.split('.').pop()
    : '';
  const candidates = {};
  if (ref) {
    for (const [name, port] of [['txn', 6543], ['session', 5432]]) {
      for (const n of ['0', '1']) {
        candidates[`aws-${n}-${name}`] = {
          host: `aws-${n}-ap-southeast-1.pooler.supabase.com`,
          port,
          user: `postgres.${ref}`,
        };
      }
    }
  }
  candidates.direct = { host: `db.${ref}.supabase.co`, port: 5432, user: 'postgres' };
  await Promise.all(
    Object.entries(candidates).map(async ([label, c]) => {
      const client = new pg.Client({
        ...c,
        password,
        database: 'postgres',
        ssl: { rejectUnauthorized: false },
        connectionTimeoutMillis: 6000,
      });
      const t0 = Date.now();
      try {
        await client.connect();
        await client.query('select 1');
        out[label] = `ok ${Date.now() - t0}ms`;
      } catch (e) {
        out[label] = `fail: ${e.message} (${Date.now() - t0}ms)`;
      } finally {
        try { await client.end(); } catch { /* ignore */ }
      }
    }),
  );
  return out;
}
