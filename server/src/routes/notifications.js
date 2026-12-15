import { Router } from 'express';
import { z } from 'zod';
import { many, one, query } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errors.js';
import config from '../config.js';

const router = Router();
router.use(requireAuth);

router.get(
  '/',
  validateQuery(
    z.object({
      unreadOnly: z.enum(['0', '1']).default('0'),
      limit: z.coerce.number().int().min(1).max(100).default(30),
    })
  ),
  asyncHandler(async (req, res) => {
    const { unreadOnly, limit } = req.query;
    const rows = await many(
      `SELECT n.*, c.status AS conv_status, c.sla_status
       FROM notifications n
       LEFT JOIN conversations c ON c.id = n.conversation_id
       WHERE n.user_id = $1 ${unreadOnly === '1' ? 'AND n.read_at IS NULL' : ''}
       ORDER BY n.created_at DESC
       LIMIT $2`,
      [req.user.id, limit]
    );
    const unread = await one(
      `SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL`,
      [req.user.id]
    );
    res.json({ items: rows, unreadCount: unread?.n ?? 0 });
  })
);

router.post(
  '/read',
  validateBody(
    z
      .object({
        ids: z.array(z.string().uuid()).max(200).optional(),
        all: z.boolean().optional(),
      })
      .refine((v) => v.ids?.length || v.all, { message: 'ids or all required' })
  ),
  asyncHandler(async (req, res) => {
    if (req.body.all) {
      await query(`UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`, [req.user.id]);
    } else if (req.body.ids?.length) {
      await query(
        `UPDATE notifications SET read_at = now() WHERE user_id = $1 AND id = ANY($2) AND read_at IS NULL`,
        [req.user.id, req.body.ids]
      );
    }
    const unread = await one(
      `SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL`,
      [req.user.id]
    );
    res.json({ ok: true, unreadCount: unread?.n ?? 0 });
  })
);

// ---------------------------------------------------------------------------
// Web Push
// ---------------------------------------------------------------------------
router.get(
  '/vapid-public-key',
  asyncHandler(async (req, res) => {
    res.json({ publicKey: config.vapid.publicKey || null });
  })
);

router.post(
  '/push/subscribe',
  validateBody(
    z.object({
      endpoint: z.string().url().max(1000),
      keys: z.object({ p256dh: z.string().min(10).max(500), auth: z.string().min(5).max(500) }),
    })
  ),
  asyncHandler(async (req, res) => {
    await query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (endpoint) DO UPDATE SET p256dh = $3, auth = $4`,
      [req.user.id, req.body.endpoint, req.body.keys.p256dh, req.body.keys.auth]
    );
    res.status(201).json({ ok: true });
  })
);

router.delete(
  '/push/unsubscribe',
  validateBody(z.object({ endpoint: z.string().url().max(1000) })),
  asyncHandler(async (req, res) => {
    await query(`DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2`, [
      req.user.id,
      req.body.endpoint,
    ]);
    res.json({ ok: true });
  })
);

export default router;
