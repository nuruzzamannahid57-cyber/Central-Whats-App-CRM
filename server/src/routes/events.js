import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { many } from '../db.js';
import { qb } from '../utils/sql.js';
import { scopeConversations } from '../services/visibility.js';
import { publicConversation } from '../services/inbound.js';
import { maybeFireDue } from '../services/sla.js';

const router = Router();

/** "WHERE scope AND …" — qb.where() is empty for super admins (no scope conds). */
function scopeWhere(q, extra) {
  const scope = q.text();
  return scope ? `WHERE ${scope} AND ${extra}` : `WHERE ${extra}`;
}

/**
 * Polling delta for serverless deploys (Socket.IO can't run there).
 * The client polls every ~4s while its socket is disconnected and replays the
 * returned events through the same listener bus, so UI code is identical.
 *
 * GET /api/events/delta?since=<ISO> → { ts, events: [{ event, data }] }
 * `ts` is the server time to use as the next `since` (never move it backwards).
 */
router.get(
  '/delta',
  requireAuth,
  asyncHandler(async (req, res) => {
    // Opportunistic SLA tick (throttled, no-op for bullmq/memory drivers).
    maybeFireDue().catch(() => {});

    const nowMs = Date.now();
    let sinceMs = nowMs - 15_000;
    if (req.query.since) {
      const parsed = Date.parse(String(req.query.since));
      if (Number.isFinite(parsed)) sinceMs = Math.max(parsed, nowMs - 5 * 60_000); // clamp replay window
    }
    const since = new Date(sinceMs);
    const events = [];

    // ---- conversations visible to this user, updated since ----
    const cq = qb();
    scopeConversations(cq, req.user, 'c');
    const cSince = cq.push(since);
    const convRows = await many(
      `SELECT c.* FROM conversations c
       ${scopeWhere(cq, `c.updated_at > ${cSince}`)}
       ORDER BY c.updated_at ASC LIMIT 60`,
      cq.params
    );
    for (const c of convRows) {
      events.push({
        event: 'conversation:updated',
        data: { conversationId: c.id, conversation: publicConversation(c) },
      });
    }

    // ---- messages: new (created_at) + status changes (updated_at) ----
    const mq = qb();
    scopeConversations(mq, req.user, 'c');
    const [mSinceCreate, mSinceUpdate] = mq.push(since, since);
    const msgs = await many(
      `SELECT m.*, c.id AS cid FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       ${scopeWhere(mq, `(m.created_at > ${mSinceCreate} OR m.updated_at > ${mSinceUpdate})`)}
       ORDER BY m.created_at ASC LIMIT 100`,
      mq.params
    );
    if (msgs.length) {
      const convIds = [...new Set(msgs.map((m) => m.cid))];
      const convs = await many(`SELECT * FROM conversations WHERE id = ANY($1::uuid[])`, [convIds]);
      const convMap = new Map(convs.map((c) => [c.id, c]));
      for (const m of msgs) {
        const conv = convMap.get(m.cid);
        if (!conv) continue;
        if (new Date(m.created_at).getTime() > sinceMs) {
          events.push({
            event: 'message:new',
            data: { conversationId: m.cid, message: m, conversation: publicConversation(conv) },
          });
        } else if (new Date(m.updated_at).getTime() > sinceMs) {
          events.push({
            event: 'message:status',
            data: { conversationId: m.cid, messageId: m.id, wamid: m.wamid, status: m.status },
          });
        }
      }
    }

    // ---- escalations raised since ----
    const eq = qb();
    scopeConversations(eq, req.user, 'c');
    const eSince = eq.push(since);
    const escs = await many(
      `SELECT e.* FROM escalations e
       JOIN conversations c ON c.id = e.conversation_id
       ${scopeWhere(eq, `e.created_at > ${eSince}`)}
       ORDER BY e.created_at ASC LIMIT 30`,
      eq.params
    );
    for (const e of escs) {
      events.push({
        event: 'escalation:new',
        data: { conversationId: e.conversation_id, escalationId: e.id, level: e.level, outcome: e.outcome },
      });
    }

    // ---- notifications for this user ----
    const notes = await many(
      `SELECT * FROM notifications
       WHERE user_id = $1 AND created_at > $2
       ORDER BY created_at ASC LIMIT 30`,
      [req.user.id, since]
    );
    for (const n of notes) {
      events.push({
        event: 'notification:new',
        data: {
          notification: n,
          title: n.title,
          body: n.body,
          conversationId: n.conversation_id,
          level: n.level,
          escalationId: null,
          link: n.conversation_id ? `/inbox/${n.conversation_id}` : '/escalations',
        },
      });
    }

    // `ts` AFTER the queries so nothing committed mid-flight is skipped.
    res.json({ ts: new Date().toISOString(), events });
  })
);

export default router;
