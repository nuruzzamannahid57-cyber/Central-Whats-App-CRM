import { Router } from 'express';
import config from '../config.js';
import { verifyHandshake, verifyWebhookSignature } from '../services/whatsapp.js';
import { processWebhookPayload } from '../services/inbound.js';
import { asyncHandler } from '../middleware/errors.js';
import logger from '../utils/logger.js';

const router = Router();

/**
 * GET /api/webhook — Meta subscription verification handshake.
 * Must be mounted with express.raw so req.body is the raw Buffer.
 */
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const result = verifyHandshake(mode, token, challenge);
    if (result == null) {
      logger.warn({ mode }, 'webhook verification failed');
      return res.sendStatus(403);
    }
    res.status(200).send(String(result));
  })
);

/**
 * POST /api/webhook — inbound events.
 * 1. verify X-Hub-Signature-256 against WA_APP_SECRET (raw body!)
 * 2. idempotent processing (webhook_events + messages.wamid)
 */
router.post(
  '/',
  asyncHandler(async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body ?? {}));
    const signature = req.headers['x-hub-signature-256'];

    if (!verifyWebhookSignature(raw, signature)) {
      logger.warn('webhook signature verification failed');
      return res.status(401).json({ error: 'Invalid signature' });
    }

    let payload;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'Invalid JSON' });
    }

    // Acknowledge quickly; Meta expects 2xx within seconds.
    const results = await processWebhookPayload(payload);
    logger.info({ results }, 'webhook processed');
    res.status(200).json({ ok: true, ...results });
  })
);

export default router;
export const webhookConfig = config;
