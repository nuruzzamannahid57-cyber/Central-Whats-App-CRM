import { Router } from 'express';
import { z } from 'zod';
import { many, one } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { validateQuery } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errors.js';
import { qb, renumber } from '../utils/sql.js';
import { scopeConversations } from '../services/visibility.js';

const router = Router();
router.use(requireAuth);

function convScope(user, alias = 'c') {
  const q = qb();
  scopeConversations(q, user, alias);
  // Return conditions WITHOUT the WHERE keyword — call sites write `WHERE ${where}`.
  const raw = q.where();
  return { where: raw ? raw.replace(/^WHERE\s+/, '') : 'TRUE', params: q.params };
}

/**
 * Summary KPIs: first response time, avg resolution time, SLA compliance %,
 * open load — all restricted to the caller's role scope.
 */
router.get(
  '/summary',
  asyncHandler(async (req, res) => {
    const user = req.user;
    const { where, params } = convScope(user);

    const counts = await many(
      `SELECT status, COUNT(*)::int AS n FROM conversations c WHERE ${where} GROUP BY status`,
      params
    );
    const byStatus = Object.fromEntries(counts.map((r) => [r.status, r.n]));

    const frt = await one(
      `SELECT AVG(EXTRACT(EPOCH FROM (t.first_out - t.first_in))) AS avg_seconds,
              COUNT(*) FILTER (WHERE t.first_out IS NOT NULL AND t.first_out > t.first_in)::int AS answered
       FROM (
         SELECT c.id,
           (SELECT MIN(m.created_at) FROM messages m
             WHERE m.conversation_id = c.id AND m.direction = 'inbound' AND NOT m.is_internal) AS first_in,
           (SELECT MIN(m.created_at) FROM messages m
             WHERE m.conversation_id = c.id AND m.direction = 'outbound' AND NOT m.is_internal) AS first_out
         FROM conversations c WHERE ${where}
       ) t`,
      params
    );

    const resolution = await one(
      `SELECT AVG(EXTRACT(EPOCH FROM (resolved_at - created_at))) AS avg_seconds,
              COUNT(*)::int AS resolved
       FROM conversations c WHERE ${where} AND resolved_at IS NOT NULL`,
      params
    );

    const sla = await one(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE t.status = 'fired')::int AS fired,
              COUNT(*) FILTER (WHERE t.status IN ('running', 'paused'))::int AS running
       FROM sla_timers t
       JOIN conversations c ON c.id = t.conversation_id
       WHERE t.level = 1 AND ${where}`,
      params
    );

    const messages = await one(
      `SELECT
         COUNT(*) FILTER (WHERE m.direction = 'inbound' AND NOT m.is_internal)::int AS inbound,
         COUNT(*) FILTER (WHERE m.direction = 'outbound' AND NOT m.is_internal)::int AS outbound,
         COUNT(*) FILTER (WHERE m.is_internal)::int AS notes
       FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE ${where}`,
      params
    );

    const compliance = sla.total > 0 ? ((sla.total - sla.fired) / sla.total) * 100 : 100;

    res.json({
      conversations: {
        unassigned: byStatus.unassigned ?? 0,
        open: byStatus.open ?? 0,
        pending: byStatus.pending ?? 0,
        resolved: byStatus.resolved ?? 0,
        total: Object.values(byStatus).reduce((a, b) => a + b, 0),
      },
      firstResponseTimeAvgSec: frt?.avg_seconds != null ? Math.round(Number(frt.avg_seconds)) : null,
      resolutionTimeAvgSec: resolution?.avg_seconds != null ? Math.round(Number(resolution.avg_seconds)) : null,
      resolvedTotal: resolution?.resolved ?? 0,
      sla: {
        totalTimers: sla?.total ?? 0,
        fired: sla?.fired ?? 0,
        running: sla?.running ?? 0,
        compliancePct: Math.round(compliance * 10) / 10,
      },
      messages: messages ?? { inbound: 0, outbound: 0, notes: 0 },
    });
  })
);

/** Per-day series for the analytics charts. */
router.get(
  '/timeseries',
  validateQuery(z.object({ days: z.coerce.number().int().min(7).max(90).default(30) })),
  asyncHandler(async (req, res) => {
    const user = req.user;
    const days = req.query.days;
    const conv = convScope(user, 'c');
    const convMsg = convScope(user, 'mc'); // messages join alias
    const msgWhere = renumber(convMsg.where, conv.params.length);
    const d1 = conv.params.length + convMsg.params.length + 1;
    const params = [...conv.params, ...convMsg.params, days];

    const rows = await many(
      `SELECT day::date AS day,
              COALESCE(mi.inbound, 0) AS inbound,
              COALESCE(mo.outbound, 0) AS outbound,
              COALESCE(br.breaches, 0) AS breaches,
              COALESCE(nc.new_conversations, 0) AS new_conversations
       FROM generate_series(
              (CURRENT_DATE - ($${d1}::int - 1))::date,
              CURRENT_DATE::date, '1 day') AS day
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS inbound
         FROM messages m JOIN conversations mc ON mc.id = m.conversation_id
         WHERE ${msgWhere} AND m.direction = 'inbound' AND NOT m.is_internal
           AND m.created_at >= day::timestamp
       ) mi ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS outbound
         FROM messages m JOIN conversations mc ON mc.id = m.conversation_id
         WHERE ${msgWhere} AND m.direction = 'outbound' AND NOT m.is_internal
           AND m.created_at >= day::timestamp
       ) mo ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS breaches
         FROM escalations e JOIN conversations c ON c.id = e.conversation_id
         WHERE ${conv.where} AND e.level = 1 AND e.breached_at >= day::timestamp
       ) br ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS new_conversations
         FROM conversations c
         WHERE ${conv.where} AND c.created_at >= day::timestamp
       ) nc ON true
       ORDER BY day`,
      params
    );

    res.json({ days, items: rows });
  })
);

/** Per-member table (admin: own team; super admin: all 40; member: self). */
router.get(
  '/members',
  validateQuery(z.object({ days: z.coerce.number().int().min(7).max(90).default(30) })),
  asyncHandler(async (req, res) => {
    const user = req.user;
    const days = req.query.days;

    let memberFilter = 'TRUE';
    const memberParams = [];
    if (user.role === 'admin') {
      memberParams.push(user.teamId);
      memberFilter = `u.team_id = $${memberParams.length}`;
    } else if (user.role === 'member') {
      memberParams.push(user.id);
      memberFilter = `u.id = $${memberParams.length}`;
    }

    const rows = await many(
      `SELECT u.id, u.name, u.email, u.team_id, t.name AS team_name,
              COALESCE(oc.open_chats, 0) AS open_chats,
              COALESCE(oc.pending_chats, 0) AS pending_chats,
              COALESCE(oc.total_chats, 0) AS total_chats,
              COALESCE(br.breaches, 0) AS breaches,
              frt.avg_frt_seconds,
              COALESCE(ms.sent, 0) AS messages_sent
       FROM users u
       LEFT JOIN teams t ON t.id = u.team_id
       LEFT JOIN LATERAL (
         SELECT COUNT(*) FILTER (WHERE c.status = 'open')::int AS open_chats,
                COUNT(*) FILTER (WHERE c.status = 'pending')::int AS pending_chats,
                COUNT(*)::int AS total_chats
         FROM conversations c WHERE c.assigned_to = u.id
       ) oc ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS breaches
         FROM escalations e JOIN conversations c ON c.id = e.conversation_id
         WHERE c.assigned_to = u.id AND e.level = 1
       ) br ON true
       LEFT JOIN LATERAL (
         SELECT AVG(EXTRACT(EPOCH FROM (t2.first_out - t2.first_in))) AS avg_frt_seconds
         FROM (
           SELECT (SELECT MIN(m.created_at) FROM messages m
                    WHERE m.conversation_id = c.id AND m.direction = 'inbound' AND NOT m.is_internal) AS first_in,
                  (SELECT MIN(m.created_at) FROM messages m
                    WHERE m.conversation_id = c.id AND m.direction = 'outbound' AND NOT m.is_internal) AS first_out
           FROM conversations c WHERE c.assigned_to = u.id
         ) t2
         WHERE t2.first_in IS NOT NULL AND t2.first_out IS NOT NULL AND t2.first_out > t2.first_in
       ) frt ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS sent
         FROM messages m
         WHERE m.sender_id = u.id AND m.direction = 'outbound' AND NOT m.is_internal
           AND m.created_at >= now() - ($${memberParams.length + 1} || ' days')::interval
       ) ms ON true
       WHERE u.role = 'member' AND u.is_active = true AND ${memberFilter}
       ORDER BY open_chats DESC, breaches DESC, u.name ASC`,
      [...memberParams, days]
    );

    res.json({
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        teamId: r.team_id,
        teamName: r.team_name,
        openChats: r.open_chats,
        pendingChats: r.pending_chats,
        totalChats: r.total_chats,
        breaches: r.breaches,
        avgFrtSec: r.avg_frt_seconds != null ? Math.round(Number(r.avg_frt_seconds)) : null,
        messagesSent: r.messages_sent,
      })),
    });
  })
);

export default router;
