import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));

describe('vercel.json routing', () => {
  // Outside Next.js Vercel compiles api/[...path].js to a SINGLE-SEGMENT route
  // (^/api/([^/]+)$), so nested paths (/api/auth/login, /api/events/delta,
  // /api/internal/sla-tick) would get the platform 404 without this rewrite.
  // Regression guard: the catch-all rewrite must stay first.
  it('routes every /api path to the catch-all function before the SPA fallback', () => {
    expect(vercel.rewrites[0]).toEqual({
      source: '/api/:path*',
      destination: '/api/[...path]',
    });
    expect(vercel.rewrites[1].destination).toBe('/index.html');
  });

  it('keeps the catch-all function limits and daily SLA cron', () => {
    expect(vercel.functions['api/[...path].js']).toMatchObject({
      maxDuration: 60,
      memory: 1024,
    });
    expect(vercel.crons[0]).toMatchObject({
      path: '/api/internal/sla-tick',
      schedule: '0 9 * * *',
    });
  });
});
