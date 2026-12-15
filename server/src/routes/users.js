import { Router } from 'express';
import { z } from 'zod';
import { many, one, query } from '../db.js';
import { requireAuth, requireRole, httpError } from '../middleware/auth.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errors.js';
import { hashPassword } from '../services/authService.js';
import { audit } from '../utils/audit.js';

const router = Router();
router.use(requireAuth);

const publicUser = (u) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  teamId: u.team_id,
  teamName: u.team_name ?? null,
  phone: u.phone,
  isActive: u.is_active,
  lastLoginAt: u.last_login_at,
  createdAt: u.created_at,
});

const SELECT = `SELECT u.*, t.name AS team_name FROM users u LEFT JOIN teams t ON t.id = u.team_id`;

/**
 * List users.
 *  super admin → everyone (filterable)
 *  admin       → members of their own team only
 *  member      → nobody (403); the UI resolves names from conversation payloads
 */
router.get(
  '/',
  requireRole('admin', 'super_admin'),
  validateQuery(
    z.object({
      teamId: z.string().uuid().optional(),
      role: z.enum(['admin', 'member', 'super_admin']).optional(),
      includeInactive: z.enum(['0', '1']).default('0'),
      q: z.string().max(200).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const conds = [];
    const params = [];
    if (req.user.role === 'admin') {
      params.push(req.user.teamId);
      conds.push(`u.team_id = $${params.length}`);
    } else if (req.query.teamId) {
      params.push(req.query.teamId);
      conds.push(`u.team_id = $${params.length}`);
    }
    if (req.query.role) {
      params.push(req.query.role);
      conds.push(`u.role = $${params.length}`);
    }
    if (req.query.includeInactive !== '1') conds.push(`u.is_active = true`);
    if (req.query.q) {
      params.push(`%${req.query.q}%`);
      conds.push(`(u.name ILIKE $${params.length} OR u.email ILIKE $${params.length})`);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = await many(`${SELECT} ${where} ORDER BY u.role, u.name`, params);
    res.json({ items: rows.map(publicUser) });
  })
);

const createSchema = z.object({
  email: z.string().email().max(255),
  name: z.string().min(1).max(200),
  password: z.string().min(8).max(200),
  role: z.enum(['admin', 'member', 'super_admin']),
  teamId: z.string().uuid().optional().nullable(),
  phone: z.string().max(30).optional().nullable(),
});

router.post(
  '/',
  requireRole('super_admin'),
  validateBody(createSchema),
  asyncHandler(async (req, res) => {
    const { email, name, password, role, teamId, phone } = req.body;
    if (role === 'super_admin' && teamId) throw httpError(400, 'Super admins cannot belong to a team', 'INVALID_TEAM');
    if (role !== 'super_admin' && !teamId) throw httpError(400, 'A team is required for admins and members', 'TEAM_REQUIRED');

    const exists = await one(`SELECT id FROM users WHERE lower(email) = lower($1)`, [email]);
    if (exists) throw httpError(409, 'Email already in use', 'EMAIL_TAKEN');

    if (teamId) {
      const team = await one(`SELECT id FROM teams WHERE id = $1`, [teamId]);
      if (!team) throw httpError(400, 'Team not found', 'TEAM_NOT_FOUND');
    }

    const user = await one(
      `INSERT INTO users (email, name, password_hash, role, team_id, phone)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [email, name, await hashPassword(password), role, teamId ?? null, phone ?? null]
    );
    await audit({ userId: req.user.id, action: 'user_create', entityType: 'user', entityId: user.id, meta: { email, role }, ip: req.ip });
    res.status(201).json({ user: publicUser(user) });
  })
);

const patchSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  password: z.string().min(8).max(200).optional(),
  role: z.enum(['admin', 'member', 'super_admin']).optional(),
  teamId: z.string().uuid().nullable().optional(),
  isActive: z.boolean().optional(),
  phone: z.string().max(30).nullable().optional(),
  telegramChatId: z.string().max(100).nullable().optional(),
});

router.patch(
  '/:id',
  requireRole('admin', 'super_admin'),
  validateBody(patchSchema),
  asyncHandler(async (req, res) => {
    const target = await one(`SELECT * FROM users WHERE id = $1`, [req.params.id]);
    if (!target) throw httpError(404, 'User not found', 'NOT_FOUND');

    // Admins may only edit members of their own team and may not touch role/team.
    if (req.user.role === 'admin') {
      if (target.team_id !== req.user.teamId) throw httpError(403, 'User is not in your team', 'FORBIDDEN');
      if (target.role !== 'member') throw httpError(403, 'Admins cannot edit other admins', 'FORBIDDEN');
      if (req.body.role !== undefined || req.body.teamId !== undefined) {
        throw httpError(403, 'Only super admins can change roles or teams', 'FORBIDDEN');
      }
    }

    const fields = [];
    const params = [];
    const push = (col, val) => {
      params.push(val);
      fields.push(`${col} = $${params.length}`);
    };
    if (req.body.name !== undefined) push('name', req.body.name);
    if (req.body.phone !== undefined) push('phone', req.body.phone);
    if (req.body.telegramChatId !== undefined) push('telegram_chat_id', req.body.telegramChatId);
    if (req.body.isActive !== undefined) push('is_active', req.body.isActive);
    if (req.user.role === 'super_admin') {
      if (req.body.role !== undefined) {
        if (req.body.role === 'super_admin' && (req.body.teamId ?? target.team_id)) {
          // super admin must have no team — fixed below
        }
        push('role', req.body.role);
      }
      if (req.body.teamId !== undefined) push('team_id', req.body.teamId);
      if (req.body.role === 'super_admin') {
        params.push(null);
        fields.push(`team_id = $${params.length}`);
      }
    }
    if (req.body.password) push('password_hash', await hashPassword(req.body.password));

    if (!fields.length) throw httpError(400, 'Nothing to update', 'NOTHING_TO_UPDATE');
    params.push(target.id);
    const updated = await one(
      `UPDATE users SET ${fields.join(', ')}, updated_at = now() WHERE id = $${params.length} RETURNING *`,
      params
    );
    await audit({
      userId: req.user.id,
      action: 'user_update',
      entityType: 'user',
      entityId: target.id,
      meta: { fields: Object.keys(req.body).filter((k) => k !== 'password') },
      ip: req.ip,
    });
    res.json({ user: publicUser(updated) });
  })
);

// Deactivate (soft delete) — never allow removing yourself.
router.delete(
  '/:id',
  requireRole('super_admin'),
  asyncHandler(async (req, res) => {
    if (req.params.id === req.user.id) throw httpError(400, 'You cannot deactivate yourself', 'SELF_DEACTIVATE');
    const target = await one(`SELECT * FROM users WHERE id = $1`, [req.params.id]);
    if (!target) throw httpError(404, 'User not found', 'NOT_FOUND');

    await query(`UPDATE users SET is_active = false, updated_at = now() WHERE id = $1`, [target.id]);
    await query(`UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [target.id]);
    // Their chats fall back to the Unassigned queue on the next inbound; also
    // unassign now so members don't hold dead chats.
    await query(
      `UPDATE conversations SET assigned_to = NULL, status = 'unassigned', updated_at = now()
       WHERE assigned_to = $1 AND status <> 'resolved'`,
      [target.id]
    );
    await audit({ userId: req.user.id, action: 'user_deactivate', entityType: 'user', entityId: target.id, ip: req.ip });
    res.json({ ok: true });
  })
);

export default router;
