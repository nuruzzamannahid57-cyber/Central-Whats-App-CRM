import { many, one, query, tx } from '../db.js';
import { addOpenMs, isOpenAt, nextOpenStart } from '../utils/businessHours.js';
import { getSlaSettings, bhWithHolidays } from './settings.js';
import { scheduleFire, cancelFire } from '../queues/index.js';
import { notifyEscalation } from './notifications.js';
import { emitConversationEvent } from '../sockets/index.js';
import config from '../config.js';
import logger from '../utils/logger.js';

/**
 * SLA & escalation state machine.
 *
 *   inbound message  → start L1 timer (15 min, configurable)
 *   agent reply/reassign/resolve → cancel timers, close pending escalations
 *   L1 fires → mark breached_l1, notify team Admin, start L2 (30 min from now)
 *   L2 fires → mark breached_l2, notify all Super Admins
 *
 * Deadlines are computed with addOpenMs() so time only elapses during business
 * hours (when enabled). Every transition is persisted for reporting.
 */

const l1ms = (s) => Math.round(s.l1Minutes * 60_000);
const l2ms = (s) => Math.round(s.l2Minutes * 60_000);

/** A new customer message arrived: (re)start the L1 clock. */
export async function onInboundMessage(conv) {
  try {
    const s = await getSlaSettings();
    if (!s.enabled) return { skipped: 'sla_disabled' };
    const bh = bhWithHolidays(s);

    // An escalation already in flight (L1 fired, nobody acted) keeps counting
    // toward L2 — a new customer message does not un-breach it.
    const pending = await one(
      `SELECT id, level FROM escalations WHERE conversation_id = $1 AND outcome = 'pending'
       ORDER BY breached_at DESC LIMIT 1`,
      [conv.id]
    );
    if (pending) return { skipped: 'escalation_in_flight', escalationId: pending.id };

    const now = Date.now();
    const deadline = addOpenMs(now, l1ms(s), bh);

    const active = await one(
      `SELECT * FROM sla_timers
       WHERE conversation_id = $1 AND level = 1 AND status IN ('running', 'paused')
       ORDER BY created_at DESC LIMIT 1`,
      [conv.id]
    );

    if (active) {
      // New customer message restarts the timer.
      await cancelFire(active.job_id);
      await query(
        `UPDATE sla_timers
         SET status = 'running', started_at = now(), deadline_at = $2, job_id = NULL, updated_at = now()
         WHERE id = $1`,
        [active.id, new Date(deadline)]
      );
      const jobId = await scheduleFire(active.id, deadline - now);
      await query(`UPDATE sla_timers SET job_id = $2 WHERE id = $1`, [active.id, jobId]);
      await markWaiting(conv.id);
      return { timerId: active.id, restarted: true, deadline: new Date(deadline) };
    }

    const inserted = await one(
      `INSERT INTO sla_timers (conversation_id, level, status, deadline_at)
       VALUES ($1, 1, 'running', $2)
       RETURNING id, deadline_at`,
      [conv.id, new Date(deadline)]
    );
    const jobId = await scheduleFire(inserted.id, deadline - now);
    await query(`UPDATE sla_timers SET job_id = $2 WHERE id = $1`, [inserted.id, jobId]);
    await markWaiting(conv.id);
    return { timerId: inserted.id, deadline: inserted.deadline_at };
  } catch (err) {
    logger.error({ err: err.message, conv: conv.id }, 'sla.onInboundMessage failed');
    return { error: err.message };
  }
}

async function markWaiting(conversationId) {
  // Only called when a fresh L1 timer starts (no escalation in flight), so a
  // previous breach badge may safely be replaced by the new cycle's state.
  await query(`UPDATE conversations SET sla_status = 'waiting', updated_at = now() WHERE id = $1`, [conversationId]);
}

/** Any staff action that counts as "acting": reply, reassign, resolve. */
export async function onAgentActed(conv, user = null, outcome = 'replied') {
  const cancelled = await many(
    `UPDATE sla_timers
     SET status = 'cancelled', updated_at = now()
     WHERE conversation_id = $1 AND status IN ('running', 'paused')
     RETURNING id, job_id`,
    [conv.id]
  );
  for (const t of cancelled) await cancelFire(t.job_id);

  const closed = await query(
    `UPDATE escalations
     SET outcome = $2, acted_at = now(), acted_by = $3
     WHERE conversation_id = $1 AND outcome = 'pending'`,
    [conv.id, outcome, user?.id ?? null]
  );

  await query(
    `UPDATE conversations
     SET sla_status = CASE WHEN sla_status = 'waiting' THEN 'none' ELSE sla_status END,
         updated_at = now()
     WHERE id = $1`,
    [conv.id]
  );

  if (cancelled.length || closed.rowCount) {
    emitConversationEvent(conv, 'sla:updated', {
      conversationId: conv.id,
      cancelledTimers: cancelled.length,
      closedEscalations: closed.rowCount,
      outcome,
    });
  }
  return { cancelled: cancelled.length, closed: closed.rowCount };
}

async function cancelTimerRow(timer) {
  await cancelFire(timer.job_id);
  await query(`UPDATE sla_timers SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status = 'running'`, [
    timer.id,
  ]);
}

/** Queue driver callback — runs in the worker process (or in-process for memory driver). */
export async function handleFire(timerId) {
  const timer = await one(`SELECT * FROM sla_timers WHERE id = $1`, [timerId]);
  if (!timer || timer.status !== 'running') return { skipped: 'not_running' };

  const conv = await one(`SELECT * FROM conversations WHERE id = $1`, [timer.conversation_id]);
  if (!conv) {
    await cancelTimerRow(timer);
    return { skipped: 'conversation_missing' };
  }

  // Safety nets: a reply/resolve should have cancelled us already.
  if (conv.last_agent_reply_at && new Date(conv.last_agent_reply_at).getTime() >= new Date(timer.started_at).getTime()) {
    await cancelTimerRow(timer);
    return { skipped: 'already_replied' };
  }
  if (conv.status === 'resolved') {
    await cancelTimerRow(timer);
    return { skipped: 'resolved' };
  }

  const s = await getSlaSettings();
  if (!s.enabled) {
    await cancelTimerRow(timer);
    return { skipped: 'sla_disabled' };
  }
  const bh = bhWithHolidays(s);
  const now = Date.now();

  // Outside business hours (clock changed / holiday added): re-arm at next open.
  if (!isOpenAt(now, bh)) {
    const next = nextOpenStart(now, bh);
    if (config.queueDriver === 'cron') {
      // Serverless: push the DB deadline itself — no job to schedule.
      await query(`UPDATE sla_timers SET deadline_at = $2, updated_at = now() WHERE id = $1`, [
        timer.id,
        new Date(next),
      ]);
    } else {
      const jobId = await scheduleFire(timer.id, next - now);
      await query(`UPDATE sla_timers SET job_id = $2, updated_at = now() WHERE id = $1`, [timer.id, jobId]);
    }
    return { rescheduled: new Date(next).toISOString() };
  }

  return timer.level === 1 ? fireL1(timer, conv, s, bh) : fireL2(timer, conv, s, bh);
}

async function fireL1(timer, conv, s, bh) {
  // Atomically claim the fire (only one writer wins).
  const claimed = await one(
    `UPDATE sla_timers SET status = 'fired', updated_at = now()
     WHERE id = $1 AND status = 'running' RETURNING id`,
    [timer.id]
  );
  if (!claimed) return { skipped: 'race' };

  await query(`UPDATE conversations SET sla_status = 'breached_l1', updated_at = now() WHERE id = $1`, [conv.id]);

  // L1 target: the team's Admin (fallback: super admins when no admin exists).
  const admin = conv.team_id
    ? await one(
        `SELECT id, name, email FROM users
         WHERE role = 'admin' AND team_id = $1 AND is_active = true
         ORDER BY created_at ASC LIMIT 1`,
        [conv.team_id]
      )
    : null;

  const escalation = await one(
    `INSERT INTO escalations (conversation_id, sla_timer_id, level, notified_user_id)
     VALUES ($1, $2, 1, $3) RETURNING *`,
    [conv.id, timer.id, admin?.id ?? null]
  );

  // L2 timer starts now — 30 minutes (configurable) from the Admin's notification.
  const l2Deadline = addOpenMs(Date.now(), l2ms(s), bh);
  const l2 = await one(
    `INSERT INTO sla_timers (conversation_id, level, status, deadline_at)
     VALUES ($1, 2, 'running', $2) RETURNING id, deadline_at`,
    [conv.id, new Date(l2Deadline)]
  );
  const jobId = await scheduleFire(l2.id, l2Deadline - Date.now());
  await query(`UPDATE sla_timers SET job_id = $2 WHERE id = $1`, [l2.id, jobId]);

  // Notify
  const customer = await one(`SELECT name, phone, wa_id FROM customers WHERE id = $1`, [conv.customer_id]);
  const member = conv.assigned_to ? await one(`SELECT name FROM users WHERE id = $1`, [conv.assigned_to]) : null;
  const targets = admin
    ? [admin.id]
    : (await many(`SELECT id FROM users WHERE role = 'super_admin' AND is_active = true`)).map((u) => u.id);

  const title = 'SLA L1 — customer waiting too long';
  const body =
    `${customer?.name || customer?.phone || 'Customer'} has been waiting ${s.l1Minutes} min for a reply` +
    `${member ? ` (owner: ${member.name})` : ' (unassigned)'} — chat marked “SLA Breached – L1”.`;

  for (const userId of targets) {
    await notifyEscalation({
      userId,
      type: 'sla_l1',
      title,
      body,
      conversationId: conv.id,
      level: 1,
      escalationId: escalation.id,
    });
  }

  emitConversationEvent(conv, 'sla:updated', {
    conversationId: conv.id,
    slaStatus: 'breached_l1',
    level: 1,
    escalationId: escalation.id,
    deadlineL2: l2.deadline_at,
  });
  logger.info({ conv: conv.id, admin: admin?.id ?? null }, 'SLA L1 fired');

  return { level: 1, escalationId: escalation.id, notified: targets };
}

async function fireL2(timer, conv, s, bh) {
  const claimed = await one(
    `UPDATE sla_timers SET status = 'fired', updated_at = now()
     WHERE id = $1 AND status = 'running' RETURNING id`,
    [timer.id]
  );
  if (!claimed) return { skipped: 'race' };

  await query(`UPDATE conversations SET sla_status = 'breached_l2', updated_at = now() WHERE id = $1`, [conv.id]);

  const supers = await many(`SELECT id, name FROM users WHERE role = 'super_admin' AND is_active = true`);

  const customer = await one(`SELECT name, phone, wa_id FROM customers WHERE id = $1`, [conv.customer_id]);
  const member = conv.assigned_to ? await one(`SELECT name FROM users WHERE id = $1`, [conv.assigned_to]) : null;
  const title = 'SLA L2 — escalation overdue';
  const body =
    `Admin did not act within ${s.l2Minutes} min. ` +
    `${customer?.name || customer?.phone || 'Customer'} still waiting` +
    `${member ? ` (owner: ${member.name})` : ''} — chat marked “SLA Breached – L2”.`;

  const notified = [];
  for (const u of supers) {
    const esc = await one(
      `INSERT INTO escalations (conversation_id, sla_timer_id, level, notified_user_id)
       VALUES ($1, $2, 2, $3) RETURNING id`,
      [conv.id, timer.id, u.id]
    );
    await notifyEscalation({
      userId: u.id,
      type: 'sla_l2',
      title,
      body,
      conversationId: conv.id,
      level: 2,
      escalationId: esc.id,
    });
    notified.push(u.id);
  }

  emitConversationEvent(conv, 'sla:updated', {
    conversationId: conv.id,
    slaStatus: 'breached_l2',
    level: 2,
  });
  logger.warn({ conv: conv.id, notified }, 'SLA L2 fired');

  return { level: 2, notified };
}

/** Convenience for routes: is a timer currently running for this conversation? */
export async function getActiveTimer(conversationId) {
  return one(
    `SELECT * FROM sla_timers
     WHERE conversation_id = $1 AND status IN ('running', 'paused')
     ORDER BY level ASC LIMIT 1`,
    [conversationId]
  );
}

/**
 * Serverless SLA tick: fire every timer whose DB deadline has passed.
 * Safe to run concurrently — handleFire claims each timer atomically
 * (UPDATE … WHERE status = 'running'), so a losing racer skips.
 */
export async function fireDueTimers(limit = 25) {
  const due = await many(
    `SELECT id FROM sla_timers
     WHERE status = 'running' AND deadline_at <= now()
     ORDER BY deadline_at ASC
     LIMIT $1`,
    [limit]
  );
  const results = [];
  for (const t of due) {
    try {
      results.push(await handleFire(t.id));
    } catch (err) {
      logger.error({ err: err.message, timerId: t.id }, 'sla.fireDueTimers: handleFire failed');
    }
  }
  return { due: due.length, fired: results.filter((r) => r && (r.level || r.rescheduled)).length, results };
}

let lastTickAt = 0;

/**
 * Throttled piggyback tick for serverless: hot authenticated endpoints call this
 * so timers fire close to their deadline even if the platform cron is slow/absent.
 * No-op for bullmq/memory drivers (jobs handle firing there).
 */
export async function maybeFireDue(minIntervalMs = 15_000) {
  if (config.queueDriver !== 'cron') return null;
  const now = Date.now();
  if (now - lastTickAt < minIntervalMs) return null;
  lastTickAt = now;
  try {
    const res = await fireDueTimers();
    if (res.due) logger.info({ due: res.due, fired: res.fired }, 'sla: piggyback tick');
    return res;
  } catch (err) {
    logger.warn({ err: err.message }, 'sla: piggyback tick failed');
    return null;
  }
}
