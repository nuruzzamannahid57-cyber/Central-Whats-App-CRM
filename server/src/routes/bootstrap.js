import { Router } from 'express';
import { many, one } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { getSettingsMap } from '../services/settings.js';

const router = Router();

/** One-shot init payload for the SPA: user, settings, teams, tags, templates, unread count. */
router.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const [settings, unread, teams, tags, templates] = await Promise.all([
      getSettingsMap(),
      one(`SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL`, [req.user.id]),
      many(`SELECT id, name, slug FROM teams ORDER BY name`),
      many(`SELECT * FROM tags ORDER BY name`),
      many(`SELECT id, name, language, category, header, body, footer, buttons, is_active FROM templates ORDER BY name`),
    ]);

    // Members never see other members' rosters beyond display names embedded
    // in conversation payloads; admins get their team roster for filters.
    let members = [];
    if (req.user.role !== 'member') {
      members = await many(
        `SELECT id, name, email, role, team_id FROM users
         WHERE is_active = true ${req.user.role === 'admin' ? 'AND team_id = $1' : ''}
         ORDER BY role, name`,
        req.user.role === 'admin' ? [req.user.teamId] : []
      );
    }

    res.json({
      user: req.user,
      settings: {
        routing_mode: settings.routing_mode,
        sla_enabled: settings.sla_enabled,
        sla_l1_minutes: settings.sla_l1_minutes,
        sla_l2_minutes: settings.sla_l2_minutes,
        business_hours: settings.business_hours,
        holidays: settings.holidays,
        notify_channels: settings.notify_channels,
        default_team_id: settings.default_team_id,
      },
      teams,
      tags,
      templates,
      members,
      unreadNotifications: unread?.n ?? 0,
    });
  })
);

export default router;
