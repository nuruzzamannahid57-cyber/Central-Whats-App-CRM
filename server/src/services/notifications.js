import webpush from 'web-push';
import nodemailer from 'nodemailer';
import config from '../config.js';
import { many, one, query } from '../db.js';
import { emitToUser } from '../sockets/index.js';
import { getSettingsMap } from './settings.js';
import { sendTemplate, sendText } from './whatsapp.js';
import logger from '../utils/logger.js';

let webPushReady = false;
let mailer = null;

/** Call once at startup (API + worker). */
export function initNotifications() {
  if (config.vapid.publicKey && config.vapid.privateKey) {
    try {
      webpush.setVapidDetails(config.vapid.subject, config.vapid.publicKey, config.vapid.privateKey);
      webPushReady = true;
      logger.info('Web Push (VAPID) enabled');
    } catch (err) {
      logger.warn({ err: err.message }, 'VAPID setup failed — push disabled');
    }
  }
  if (config.smtpUrl) {
    try {
      mailer = nodemailer.createTransport(config.smtpUrl);
      logger.info('Email notifications enabled');
    } catch (err) {
      logger.warn({ err: err.message }, 'SMTP setup failed — email disabled');
    }
  }
}

async function inAppNotification(row, payload) {
  emitToUser(row.user_id, 'notification:new', payload);
}

async function sendPush(userId, payload) {
  if (!webPushReady) return;
  try {
    const subs = await many(`SELECT * FROM push_subscriptions WHERE user_id = $1`, [userId]);
    for (const sub of subs) {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          JSON.stringify(payload)
        );
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) {
          await query(`DELETE FROM push_subscriptions WHERE id = $1`, [sub.id]);
        } else {
          logger.debug({ err: err.message }, 'push send failed');
        }
      }
    }
  } catch (err) {
    logger.warn({ err: err.message }, 'sendPush failed');
  }
}

async function sendEmail(user, payload) {
  if (!mailer || !user.email) return;
  try {
    await mailer.sendMail({
      from: process.env.SMTP_FROM || 'WhatsApp CRM <no-reply@whatsapp-crm.local>',
      to: user.email,
      subject: payload.title,
      text: `${payload.body}\n\nOpen: ${config.baseUrl}/escalations`,
    });
  } catch (err) {
    logger.warn({ err: err.message }, 'email send failed');
  }
}

async function sendTelegram(user, payload) {
  if (!config.telegramToken || !user.telegramChatId) return;
  try {
    const res = await fetch(`https://api.telegram.org/bot${config.telegramToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: user.telegramChatId, text: `${payload.title}\n${payload.body}` }),
    });
    if (!res.ok) logger.debug({ status: res.status }, 'telegram send failed');
  } catch (err) {
    logger.debug({ err: err.message }, 'telegram send failed');
  }
}

async function sendWhatsAppAlert(payload) {
  if (!config.alertPhoneNumber) return;
  try {
    // Requires the approved utility template `sla_alert` with 2 placeholders.
    await sendTemplate(config.alertPhoneNumber, 'sla_alert', 'en', [payload.title, payload.body]);
  } catch (err) {
    // Fallback: free text (works only inside the 24h window of that number).
    try {
      await sendText(config.alertPhoneNumber, `${payload.title}\n${payload.body}`);
    } catch (err2) {
      logger.debug({ err: err2.message }, 'whatsapp alert failed');
    }
  }
}

/**
 * Create an in-app notification and fan out over the enabled channels.
 * `channels` defaults to settings.notify_channels.
 */
export async function notify({
  userId,
  type,
  title,
  body = null,
  conversationId = null,
  level = null,
  escalationId = null,
  channels = null,
}) {
  const user = await one(`SELECT id, email, name, role, telegram_chat_id FROM users WHERE id = $1 AND is_active`, [
    userId,
  ]);
  if (!user) return null;

  const settings = await getSettingsMap();
  const enabled = channels ?? settings.notify_channels ?? ['inapp'];

  const row = await one(
    `INSERT INTO notifications (user_id, type, title, body, conversation_id, level)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [userId, type, title, body, conversationId, level]
  );

  const payload = {
    notification: row,
    title,
    body,
    conversationId,
    level,
    escalationId,
    link: conversationId ? `/inbox/${conversationId}` : '/escalations',
  };

  if (enabled.includes('inapp')) await inAppNotification(row, payload);
  if (enabled.includes('push')) await sendPush(userId, payload);
  if (enabled.includes('email')) await sendEmail(user, payload);
  if (enabled.includes('telegram')) await sendTelegram(user, payload);
  if (enabled.includes('whatsapp')) await sendWhatsAppAlert(payload);

  return row;
}

/** SLA escalations use this wrapper (keeps channel naming consistent). */
export function notifyEscalation(args) {
  return notify(args);
}

/** Assignment / reassignment helper. */
export function notifyAssignment(args) {
  return notify({ ...args, channels: args.channels ?? ['inapp', 'push'] });
}
