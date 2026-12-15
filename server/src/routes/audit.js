import { Router } from 'express';
import { z } from 'zod';
import { many, one } from '../db.js';
import { requireAuth, requireRole, httpError } from '../middleware/auth.js';
import { validateQuery } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errors.js';

const router = Router();
router.use(requireAuth);

/**
 * Audit trail viewer.
 *  super admin → everything
 *  admin       → actions of users in their own team + their own actions
 *  member      → 403
 */
router.get(
  '/',
  requireRole('admin', 'super_admin'),
  validateQuery(
    z.object({
      action: z.string().max(60).optional(),
      entityType: z.string().max(40).optional(),
      entityId: z.string().max(100).optional(),
      userId: z.string().uuid().optional(),
      days: z.coerce.number().int().min(1).max(365).default(14),
      page: z.coerce.number().int().min(1).max(1000).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(50),
    })
  ),
  asyncHandler(async (req, res) => {
    const conds = [`a.created_at >= now() - ($1 || ' days')::interval`];
    const params = [String(req.query.days)];

    if (req.query.action) {
      params.push(req.query.action);
      conds.push(`a.action = $${params.length}`);
    }
    if (req.query.entityType) {
      params.push(req.query.entityType);
      conds.push(`a.entity_type = $${params.length}`);
    }
    if (req.query.entityId) {
      params.push(req.query.entityId);
      conds.push(`a.entity_id = $${params.length}`);
    }

    if (req.user.role === 'admin') {
      params.push(req.user.teamId);
      conds.push(`(a.user_id IS NULL OR a.user_id IN (SELECT id FROM users WHERE team_id = $${params.length}))`);
    } else if (req.query.userId) {
      params.push(req.query.userId);
      conds.push(`a.user_id = $${params.length}`);
    }

    const where = `WHERE ${conds.join(' AND ')}`;
    const countRow = await one(`SELECT COUNT(*)::int AS total FROM audit_logs a ${where}`, params);

    params.push(req.query.pageSize, (req.query.page - 1) * req.query.pageSize);
    const rows = await many(
      `SELECT a.*, u.name AS user_name, u.email AS user_email, u.role AS user_role
       FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
       ${where}
       ORDER BY a.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    res.json({ items: rows, total: countRow?.total ?? 0, page: req.query.page, pageSize: req.query.pageSize });
  })
);

export default router;
