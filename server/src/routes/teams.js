import { Router } from 'express';
import { z } from 'zod';
import { many, one, query } from '../db.js';
import { requireAuth, requireRole, httpError } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errors.js';
import { audit } from '../utils/audit.js';

const router = Router();
router.use(requireAuth);

const SELECT = `
  SELECT t.*,
    (SELECT COUNT(*)::int FROM users u WHERE u.team_id = t.id AND u.role = 'member' AND u.is_active) AS member_count,
    (SELECT COUNT(*)::int FROM users u WHERE u.team_id = t.id AND u.role = 'admin' AND u.is_active) AS admin_count,
    (SELECT COUNT(*)::int FROM conversations c WHERE c.team_id = t.id AND c.status IN ('open', 'pending')) AS open_chats
  FROM teams t`;

/** super admin → all teams; admin → own team; member → own team (for display). */
router.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    if (req.user.role === 'admin') {
      const team = await one(`${SELECT} WHERE t.id = $1`, [req.user.teamId]);
      return res.json({ items: team ? [team] : [] });
    }
    if (req.user.role === 'member') {
      const team = req.user.teamId ? await one(`${SELECT} WHERE t.id = $1`, [req.user.teamId]) : null;
      return res.json({ items: team ? [team] : [] });
    }
    const rows = await many(`${SELECT} ORDER BY t.name`);
    res.json({ items: rows });
  })
);

router.post(
  '/',
  requireRole('super_admin'),
  validateBody(z.object({ name: z.string().min(1).max(100), slug: z.string().min(1).max(60).regex(/^[a-z0-9-]+$/) })),
  asyncHandler(async (req, res) => {
    const exists = await one(`SELECT id FROM teams WHERE slug = $1`, [req.body.slug]);
    if (exists) throw httpError(409, 'Slug already exists', 'SLUG_TAKEN');
    const team = await one(`INSERT INTO teams (name, slug) VALUES ($1, $2) RETURNING *`, [
      req.body.name,
      req.body.slug,
    ]);
    await audit({ userId: req.user.id, action: 'team_create', entityType: 'team', entityId: team.id, ip: req.ip });
    res.status(201).json({ team });
  })
);

router.patch(
  '/:id',
  requireRole('super_admin'),
  validateBody(
    z.object({
      name: z.string().min(1).max(100).optional(),
      slug: z.string().min(1).max(60).regex(/^[a-z0-9-]+$/).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const team = await one(`SELECT * FROM teams WHERE id = $1`, [req.params.id]);
    if (!team) throw httpError(404, 'Team not found', 'NOT_FOUND');
    const updated = await one(
      `UPDATE teams SET name = COALESCE($1, name), slug = COALESCE($2, slug), updated_at = now()
       WHERE id = $3 RETURNING *`,
      [req.body.name ?? null, req.body.slug ?? null, team.id]
    );
    await audit({ userId: req.user.id, action: 'team_update', entityType: 'team', entityId: team.id, ip: req.ip });
    res.json({ team: updated });
  })
);

router.delete(
  '/:id',
  requireRole('super_admin'),
  asyncHandler(async (req, res) => {
    const team = await one(`SELECT * FROM teams WHERE id = $1`, [req.params.id]);
    if (!team) throw httpError(404, 'Team not found', 'NOT_FOUND');
    const members = await one(
      `SELECT COUNT(*)::int AS n FROM users WHERE team_id = $1 AND is_active = true AND role <> 'super_admin'`,
      [team.id]
    );
    if (members.n > 0) {
      throw httpError(409, 'Team still has active users; move or deactivate them first', 'TEAM_NOT_EMPTY');
    }
    await query(`DELETE FROM teams WHERE id = $1`, [team.id]);
    await audit({ userId: req.user.id, action: 'team_delete', entityType: 'team', entityId: team.id, ip: req.ip });
    res.json({ ok: true });
  })
);

export default router;
