import { describe, it, expect } from 'vitest';
import { scopeConversations, canView, canReply, canReassign, assertView, assertReply } from '../src/services/visibility.js';
import { qb } from '../src/utils/sql.js';

const member = { id: 'M1', role: 'member', teamId: 'T1' };
const otherMember = { id: 'M2', role: 'member', teamId: 'T1' };
const admin = { id: 'A1', role: 'admin', teamId: 'T1' };
const superAdmin = { id: 'S1', role: 'super_admin', teamId: null };

const ownOpen = { id: 'C1', team_id: 'T1', assigned_to: 'M1', status: 'open' };
const othersChat = { id: 'C2', team_id: 'T1', assigned_to: 'M2', status: 'open' };
const unassigned = { id: 'C3', team_id: 'T1', assigned_to: null, status: 'unassigned' };
const otherTeamChat = { id: 'C4', team_id: 'T2', assigned_to: 'M9', status: 'open' };

describe('role visibility — row level', () => {
  it('member sees own + unassigned only', () => {
    expect(canView(member, ownOpen)).toBe(true);
    expect(canView(member, unassigned)).toBe(true);
    expect(canView(member, othersChat)).toBe(false);
    expect(canView(member, otherTeamChat)).toBe(false);
  });

  it('admin sees own team only', () => {
    expect(canView(admin, othersChat)).toBe(true);
    expect(canView(admin, unassigned)).toBe(true);
    expect(canView(admin, otherTeamChat)).toBe(false);
    expect(canView(admin, { ...othersChat, team_id: 'T2' })).toBe(false);
  });

  it('super admin sees everything', () => {
    expect(canView(superAdmin, ownOpen)).toBe(true);
    expect(canView(superAdmin, otherTeamChat)).toBe(true);
  });
});

describe('role visibility — reply/reassign', () => {
  it('member can reply only to assigned chats (must claim first)', () => {
    expect(canReply(member, ownOpen)).toBe(true);
    expect(canReply(member, unassigned)).toBe(false);
    expect(canReply(member, othersChat)).toBe(false);
    expect(canReply(otherMember, ownOpen)).toBe(false);
  });

  it('member claim requirement surfaces as 409', () => {
    expect(() => assertReply(member, unassigned)).toThrowError(expect.objectContaining({ status: 409, code: 'CLAIM_REQUIRED' }));
  });

  it('admin can reply to team chats, not other teams', () => {
    expect(canReply(admin, othersChat)).toBe(true);
    expect(canReply(admin, otherTeamChat)).toBe(false);
  });

  it('only admin/super admin can reassign', () => {
    expect(canReassign(member, ownOpen)).toBe(false);
    expect(canReassign(admin, othersChat)).toBe(true);
    expect(canReassign(superAdmin, otherTeamChat)).toBe(true);
  });

  it('assertView hides existence of foreign chats (404, not 403)', () => {
    expect(() => assertView(member, othersChat)).toThrowError(expect.objectContaining({ status: 404 }));
  });
});

describe('role visibility — SQL scope predicates', () => {
  it('member scope: assigned to me OR unassigned', () => {
    const q = qb();
    scopeConversations(q, member, 'c');
    expect(q.where()).toBe("WHERE (c.assigned_to = $1 OR c.status = 'unassigned')");
    expect(q.params).toEqual(['M1']);
  });

  it('admin scope: team filter', () => {
    const q = qb();
    scopeConversations(q, admin, 'c');
    expect(q.where()).toBe('WHERE c.team_id = $1');
    expect(q.params).toEqual(['T1']);
  });

  it('super admin scope: unrestricted', () => {
    const q = qb();
    scopeConversations(q, superAdmin, 'c');
    expect(q.where()).toBe('');
    expect(q.params).toEqual([]);
  });

  it('unknown role is rejected', () => {
    expect(() => scopeConversations(qb(), { id: 'x', role: 'hacker' }, 'c')).toThrow();
  });
});
