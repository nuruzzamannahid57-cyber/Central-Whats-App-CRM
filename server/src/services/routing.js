import { many, one, query, tx } from '../db.js';
import { httpError } from '../middleware/auth.js';
import { getSettingsMap } from './settings.js';

/**
 * Auto-assignment / routing:
 *   round_robin – atomic per-team cursor over active members
 *   least_busy  – fewest open+pending chats among active members
 *   manual      – conversation lands in the shared Unassigned queue
 *
 * Sticky rule: a returning customer keeps their previous assignee — handled by
 * the caller (inbound pipeline) before routeNewConversation is ever invoked.
 */

export async function getActiveMembers(teamId) {
  return many(
    `SELECT id, name, email FROM users
     WHERE role = 'member' AND is_active = true AND team_id = $1
     ORDER BY created_at, id`,
    [teamId]
  );
}

/** Round-robin: bump the team cursor atomically and index into the member list. */
export async function pickRoundRobin(teamId) {
  const members = await getActiveMembers(teamId);
  if (!members.length) return null;
  const row = await one(
    `UPDATE teams SET round_robin_cursor = round_robin_cursor + 1, updated_at = now()
     WHERE id = $1 RETURNING round_robin_cursor`,
    [teamId]
  );
  const idx = (Math.max(row?.round_robin_cursor ?? 1, 1) - 1) % members.length;
  return members[idx];
}

/** Least-busy: fewest open/pending conversations (ties → oldest-created member). */
export async function pickLeastBusy(teamId) {
  const row = await one(
    `SELECT u.id, u.name, u.email, COUNT(c.id) AS load
     FROM users u
     LEFT JOIN conversations c
       ON c.assigned_to = u.id AND c.status IN ('open', 'pending')
     WHERE u.role = 'member' AND u.is_active = true AND u.team_id = $1
     GROUP BY u.id
     ORDER BY load ASC, u.created_at ASC, u.id ASC
     LIMIT 1`,
    [teamId]
  );
  return row ?? null;
}

/**
 * Decide the initial assignment for a brand-new conversation.
 * Returns { assignedTo, status, source, member } (member may be null).
 */
export async function routeNewConversation(teamId) {
  const settings = await getSettingsMap();
  const mode = settings.routing_mode || 'round_robin';
  if (mode === 'manual' || !teamId) {
    return { assignedTo: null, status: 'unassigned', source: 'auto', member: null };
  }
  const member = mode === 'least_busy' ? await pickLeastBusy(teamId) : await pickRoundRobin(teamId);
  if (!member) return { assignedTo: null, status: 'unassigned', source: 'auto', member: null };
  return { assignedTo: member.id, status: 'open', source: mode, member };
}

/** Member pulls a chat from the shared Unassigned queue. */
export async function claimConversation(conv, user) {
  if (conv.assigned_to) throw httpError(409, 'Conversation is already assigned', 'ALREADY_ASSIGNED');
  if (conv.status === 'resolved') throw httpError(409, 'Conversation is resolved', 'RESOLVED');
  await tx(async (client) => {
    await client.query(
      `UPDATE conversations
       SET assigned_to = $1, status = 'open', updated_at = now()
       WHERE id = $2 AND assigned_to IS NULL`,
      [user.id, conv.id]
    );
    await client.query(
      `INSERT INTO assignments (conversation_id, member_id, assigned_by, source)
       VALUES ($1, $2, $2, 'manual_claim')`,
      [conv.id, user.id]
    );
  });
  return one(`SELECT * FROM conversations WHERE id = $1`, [conv.id]);
}

/**
 * Reassign a conversation (admin/super admin). Returns the updated conversation.
 * The SLA hook (cancel timers / outcome=reassigned) is applied by the route layer.
 */
export async function reassignConversation(conv, toUserId, byUser, source = 'reassign') {
  const member = await one(`SELECT * FROM users WHERE id = $1 AND is_active = true`, [toUserId]);
  if (!member) throw httpError(404, 'Target member not found or inactive', 'USER_NOT_FOUND');
  if (member.role !== 'member') throw httpError(400, 'Conversations can only be assigned to members', 'INVALID_ROLE');
  if (conv.team_id && member.team_id !== conv.team_id) {
    throw httpError(400, 'Member belongs to a different conversation team', 'TEAM_MISMATCH');
  }

  await tx(async (client) => {
    await client.query(
      `UPDATE assignments SET released_at = now()
       WHERE conversation_id = $1 AND released_at IS NULL`,
      [conv.id]
    );
    await client.query(
      `UPDATE conversations
       SET assigned_to = $1,
           status = CASE WHEN status IN ('unassigned', 'resolved') THEN 'open' ELSE status END,
           updated_at = now()
       WHERE id = $2`,
      [member.id, conv.id]
    );
    await client.query(
      `INSERT INTO assignments (conversation_id, member_id, assigned_by, source)
       VALUES ($1, $2, $3, $4)`,
      [conv.id, member.id, byUser.id, source]
    );
  });
  return one(`SELECT * FROM conversations WHERE id = $1`, [conv.id]);
}

/** Resolve the team that a new conversation should belong to. */
export async function resolveDefaultTeam() {
  const settings = await getSettingsMap();
  if (settings.default_team_id) {
    const t = await one(`SELECT id FROM teams WHERE id = $1`, [settings.default_team_id]);
    if (t) return t.id;
  }
  const t = await one(`SELECT id FROM teams ORDER BY created_at LIMIT 1`);
  return t?.id ?? null;
}
