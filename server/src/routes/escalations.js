import { Router } from 'express';
import { z } from 'zod';
import { many, one } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { validateQuery } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errors.js';
import { qb } from '../utils/sql.js';
import { scopeConversations } from '../services/visibility.js';

const router = Router();
router.use(requireAuth);

/**
 * Escalation center — live list of breached / in-flight escalations with the
 * information the UI needs to render a countdown.
 *   pending level 1 → countdown to the L2 deadline (admin's 30 minutes)
 *   pending level 2 → already breached; show elapsed time since breach
 */
router.get(
  '/',
  validateQuery(
    z.object({
      status: z.enum(['pending', 'resolved', 'all']).default('pending'),
      level: z.coerce.number().int().min(1).max(2).optional(),
      page: z.coerce.number().int().min(1).max(500).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(50),
    })
  ),
  asyncHandler(async (req, res) => {
    const { status, level, page, pageSize } = req.query;
    const filters = qb();
    scopeConversations(filters, req.user, 'c');
    if (status === 'pending') filters.add(`e.outcome = 'pending'`);
    else if (status === 'resolved') filters.add(`e.outcome <> 'pending'`);
    if (level) filters.add(`e.level = ?`, level);
    const where = filters.where();
    const params = filters.params;

    const countRow = await one(
      `SELECT COUNT(*)::int AS total FROM escalations e
       JOIN conversations c ON c.id = e.conversation_id
       ${where}`,
      params
    );

    const rows = await many(
      `SELECT e.id, e.level, e.breached_at, e.outcome, e.acted_at, e.acted_by, e.conversation_id,
              c.status AS conv_status, c.sla_status, c.team_id, c.assigned_to, c.unread_count,
              cu.name AS customer_name, cu.phone AS customer_phone, cu.wa_id AS customer_wa_id,
              notified.name AS notified_name, notified.role AS notified_role,
              assignee.name AS assignee_name,
              t2.deadline_at AS l2_deadline,
              (SELECT json_build_object('id', tm.id, 'name', tm.name)
                 FROM conversation_tags ct JOIN tags tm ON tm.id = ct.tag_id
                 WHERE ct.conversation_id = c.id) AS tags
       FROM escalations e
       JOIN conversations c ON c.id = e.conversation_id
       JOIN customers cu ON cu.id = c.customer_id
       LEFT JOIN users notified ON notified.id = e.notified_user_id
       LEFT JOIN users assignee ON assignee.id = c.assigned_to
       LEFT JOIN sla_timers t2 ON t2.conversation_id = e.conversation_id
              AND t2.level = 2 AND t2.status IN ('running', 'paused')
       ${where}
       ORDER BY (e.outcome = 'pending') DESC, e.breached_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, (page - 1) * pageSize]
    );

    const now = Date.now();
    res.json({
      total: countRow?.total ?? 0,
      page,
      pageSize,
      now,
      items: rows.map((r) => ({
        id: r.id,
        level: r.level,
        outcome: r.outcome,
        breachedAt: r.breached_at,
        actedAt: r.acted_at,
        notified: r.notified_name ? { name: r.notified_name, role: r.notified_role } : null,
        // For a pending L1 the countdown runs to the L2 deadline (30 min from
        // the admin notification). Pending L2 is already breached → elapsed.
        countdownDeadline: r.outcome === 'pending' && r.level === 1 && r.l2_deadline ? r.l2_deadline : null,
        conversation: {
          id: r.conversation_id,
          status: r.conv_status,
          slaStatus: r.sla_status,
          unreadCount: r.unread_count,
          assignedTo: r.assigned_to,
          assigneeName: r.assignee_name,
          customer: { name: r.customer_name, phone: r.customer_phone, waId: r.customer_wa_id },
          tags: r.tags ? (Array.isArray(r.tags) ? r.tags : [r.tags]) : [],
        },
      })),
    });
  })
);

/** One escalation (for detail views) — same scope rules. */
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const row = await one(
      `SELECT e.*, c.team_id, c.assigned_to, cu.name AS customer_name, cu.phone AS customer_phone
       FROM escalations e
       JOIN conversations c ON c.id = e.conversation_id
       JOIN customers cu ON cu.id = c.customer_id
       WHERE e.id = $1`,
      [req.params.id]
    );
    if (!row) return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });

    const filters = qb();
    scopeConversations(filters, req.user, 'c');
    const visible = await one(
      `SELECT e.id FROM escalations e JOIN conversations c ON c.id = e.conversation_id
       WHERE e.id = $1${filters.text() ? ` AND ${filters.text()}` : ''}`,
      [row.id, ...filters.params]
    );
    if (!visible) return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
    res.json({ escalation: row });
  })
);

export default router;
