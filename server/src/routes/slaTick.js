import { Router } from 'express';
import { requireAuth, httpError } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import config from '../config.js';
import { fireDueTimers } from '../services/sla.js';

const router = Router();

/**
 * Serverless SLA tick — fired by:
 *   • Vercel Cron (vercel.json → /api/internal/sla-tick every minute; Vercel
 *     sends `Authorization: Bearer ${CRON_SECRET}` automatically), and
 *   • manual curl with ?secret=….
 *
 * Also piggybacked (throttled) from hot authenticated endpoints so timers
 * fire on time even if the platform cron is unavailable on the plan.
 */
function assertAuthorized(req) {
  const secret = config.cronSecret;
  if (!secret) {
    if (config.isProd) throw httpError(401, 'CRON_SECRET is not configured', 'CRON_SECRET_MISSING');
    return; // dev convenience
  }
  const header = req.headers.authorization || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
  const provided = bearer || String(req.query.secret || '');
  if (provided !== secret) throw httpError(401, 'Invalid tick secret', 'BAD_CRON_SECRET');
}

router.all(
  '/',
  asyncHandler(async (req, res) => {
    assertAuthorized(req);
    const result = await fireDueTimers();
    res.json({ ok: true, ...result });
  })
);

export default router;
