import { Router } from 'express';
import { z } from 'zod';
import { one } from '../db.js';
import config from '../config.js';
import { requireAuth, requireRole, httpError } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errors.js';
import { getSettingsMap, setSetting, DEFAULTS } from '../services/settings.js';
import { audit } from '../utils/audit.js';
import { maskSecret } from '../utils/crypto.js';

const router = Router();
router.use(requireAuth);

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const updateSchema = z
  .object({
    routing_mode: z.enum(['round_robin', 'least_busy', 'manual']).optional(),
    default_team_id: z.string().uuid().nullable().optional(),
    sla_enabled: z.boolean().optional(),
    sla_l1_minutes: z.number().min(0.1).max(480).optional(), // fractions allowed for testing
    sla_l2_minutes: z.number().min(0.1).max(1440).optional(),
    business_hours: z
      .object({
        enabled: z.boolean(),
        timezone: z.string().min(2).max(64),
        days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
        start: z.string().regex(TIME_RE),
        end: z.string().regex(TIME_RE),
      })
      .optional(),
    holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(365).optional(),
    notify_channels: z
      .array(z.enum(['inapp', 'push', 'email', 'telegram', 'whatsapp']))
      .min(1)
      .max(5)
      .optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

/** GET settings — secrets are never returned; WhatsApp config is masked. */
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const settings = await getSettingsMap();
    res.json({
      settings,
      defaults: DEFAULTS,
      whatsapp: {
        configured: Boolean(config.wa.phoneNumberId && config.wa.token),
        phoneNumberId: config.wa.phoneNumberId ? `${config.wa.phoneNumberId.slice(0, 6)}…` : null,
        token: config.wa.token ? maskSecret(config.wa.token) : null,
        appSecretSet: Boolean(config.wa.appSecret),
        verifyTokenSet: Boolean(config.wa.verifyToken),
        graphVersion: config.wa.graphVersion,
        source: 'environment variables (WA_PHONE_NUMBER_ID, WA_TOKEN, WA_APP_SECRET, WA_VERIFY_TOKEN)',
      },
      notifications: {
        webPush: Boolean(config.vapid.publicKey && config.vapid.privateKey),
        email: Boolean(config.smtpUrl),
        telegram: Boolean(config.telegramToken),
        whatsappAlert: Boolean(config.alertPhoneNumber),
      },
      queueDriver: config.queueDriver,
    });
  })
);

/** PUT settings — super admin only. */
router.put(
  '/',
  requireRole('super_admin'),
  validateBody(updateSchema),
  asyncHandler(async (req, res) => {
    const before = await getSettingsMap();

    // Validate cross-field rules.
    if (req.body.default_team_id) {
      const team = await one(`SELECT id FROM teams WHERE id = $1`, [req.body.default_team_id]);
      if (!team) throw httpError(400, 'default_team_id does not exist', 'TEAM_NOT_FOUND');
    }
    if (
      req.body.sla_l1_minutes !== undefined &&
      req.body.sla_l2_minutes !== undefined &&
      req.body.sla_l2_minutes < req.body.sla_l1_minutes
    ) {
      throw httpError(400, 'sla_l2_minutes must be >= sla_l1_minutes', 'INVALID_SLA');
    }
    if (req.body.business_hours && req.body.business_hours.start === req.body.business_hours.end) {
      throw httpError(400, 'Business hours start and end cannot be equal', 'INVALID_HOURS');
    }

    for (const [key, value] of Object.entries(req.body)) {
      await setSetting(key, value, req.user.id);
    }

    await audit({
      userId: req.user.id,
      action: 'settings_update',
      entityType: 'settings',
      entityId: null,
      meta: {
        changed: Object.keys(req.body),
        before: Object.fromEntries(Object.keys(req.body).map((k) => [k, before[k]])),
        after: req.body,
      },
      ip: req.ip,
    });

    res.json({ settings: await getSettingsMap() });
  })
);

export default router;
