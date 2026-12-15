import { qb } from '../utils/sql.js';
import { httpError } from '../middleware/auth.js';

/**
 * Role-based visibility — the single place where "who can see what" is decided.
 * EVERY conversation/message/customer query in the API appends one of these
 * predicates; the UI only mirrors what the backend already allows.
 *
 *   member      → chats assigned to them + the shared Unassigned claim queue
 *   admin       → every chat of their own team (incl. team's unassigned queue)
 *   super_admin → every chat of all 40 members across all teams
 */
export function scopeConversations(q, user, alias = 'c') {
  if (!user) throw httpError(401, 'Authentication required', 'NO_TOKEN');
  if (user.role === 'super_admin') return q;
  if (user.role === 'admin') {
    if (!user.teamId) throw httpError(403, 'Admin without a team cannot view chats', 'NO_TEAM');
    q.add(`${alias}.team_id = ?`, user.teamId);
    return q;
  }
  if (user.role === 'member') {
    q.add(`(${alias}.assigned_to = ? OR ${alias}.status = 'unassigned')`, user.id);
    return q;
  }
  throw httpError(403, 'Unknown role', 'UNKNOWN_ROLE');
}

/** True if the user may see this conversation row. */
export function canView(user, conv) {
  if (!user || !conv) return false;
  if (user.role === 'super_admin') return true;
  if (user.role === 'admin') return conv.team_id === user.teamId;
  return conv.assigned_to === user.id || conv.status === 'unassigned';
}

/** True if the user may reply to this conversation. */
export function canReply(user, conv) {
  if (!user || !conv) return false;
  if (user.role === 'super_admin') return true;
  if (user.role === 'admin') return conv.team_id === user.teamId;
  return conv.assigned_to === user.id; // members must claim first
}

/** True if the user may reassign this conversation (admin of the team / super admin). */
export function canReassign(user, conv) {
  if (!user || !conv) return false;
  if (user.role === 'super_admin') return true;
  if (user.role === 'admin') return conv.team_id === user.teamId;
  return false;
}

/** Assert helpers that throw 403/404 with a clear code. */
export function assertView(user, conv) {
  if (!conv) throw httpError(404, 'Conversation not found', 'NOT_FOUND');
  if (!canView(user, conv)) throw httpError(404, 'Conversation not found', 'NOT_FOUND'); // hide existence
  return conv;
}

export function assertReply(user, conv) {
  assertView(user, conv);
  if (!canReply(user, conv)) {
    if (user.role === 'member' && conv.status === 'unassigned') {
      throw httpError(409, 'Claim this conversation before replying', 'CLAIM_REQUIRED');
    }
    throw httpError(403, 'You cannot reply to this conversation', 'FORBIDDEN');
  }
  return conv;
}

export function assertReassign(user, conv) {
  assertView(user, conv);
  if (!canReassign(user, conv)) {
    throw httpError(403, 'Only admins can reassign conversations', 'FORBIDDEN');
  }
  return conv;
}

/**
 * Scope for per-member analytics/global views: which member ids may be inspected.
 * Returns null meaning "no restriction" (super admin), else a list of user ids.
 */
export function scopedMemberIds(user, memberIds) {
  if (user.role === 'super_admin') return null;
  if (user.role === 'admin') return memberIds; // caller filters by team
  return [user.id];
}

export { qb };
