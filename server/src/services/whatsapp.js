import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import config from '../config.js';
import logger from '../utils/logger.js';

const GRAPH = () => `https://graph.facebook.com/${config.wa.graphVersion}`;

export class WhatsAppError extends Error {
  constructor(status, message, payload = null) {
    super(message);
    this.status = status;
    this.payload = payload;
    this.isWhatsApp = true;
  }
}

function requireConfig() {
  if (!config.wa.phoneNumberId || !config.wa.token) {
    throw new WhatsAppError(0, 'WhatsApp Cloud API is not configured (WA_PHONE_NUMBER_ID / WA_TOKEN missing)');
  }
}

async function graphPost(pathname, body, { token = config.wa.token } = {}) {
  const res = await fetch(`${GRAPH()}${pathname}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `WhatsApp API error (${res.status})`;
    logger.warn({ status: res.status, msg, data }, 'graph api error');
    throw new WhatsAppError(res.status, msg, data);
  }
  return data;
}

// ---------------------------------------------------------------------------
// Webhook security
// ---------------------------------------------------------------------------

/**
 * Verify Meta's X-Hub-Signature-256 (HMAC-SHA256 of the raw body with the
 * app secret). Returns false when WA_APP_SECRET is unset only in dev — in
 * production a missing secret is a configuration error (fail closed).
 */
export function verifyWebhookSignature(rawBody, signatureHeader) {
  const secret = config.wa.appSecret;
  if (!secret) return !config.isProd; // dev without secret: allow; prod: fail closed
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  const provided = signatureHeader.slice('sha256='.length);
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(provided, 'utf8'));
  } catch {
    return false;
  }
}

export function verifyHandshake(mode, token, challenge) {
  if (mode === 'subscribe' && token === config.wa.verifyToken) return challenge;
  return null;
}

// ---------------------------------------------------------------------------
// Outbound messages
// ---------------------------------------------------------------------------

export async function sendText(to, text) {
  requireConfig();
  return graphPost(`/${config.wa.phoneNumberId}/messages`, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: { preview_url: false, body: text },
  });
}

/** Send an approved template (required outside the 24h customer-service window). */
export async function sendTemplate(to, name, language = 'en', parameters = []) {
  requireConfig();
  const template = { name, language: { code: language } };
  if (parameters.length) {
    template.components = [
      { type: 'body', parameters: parameters.map((p) => (typeof p === 'string' ? { type: 'text', text: p } : p)) },
    ];
  }
  return graphPost(`/${config.wa.phoneNumberId}/messages`, {
    messaging_product: 'whatsapp',
    to,
    type: 'template',
    template,
  });
}

export async function sendImage(to, mediaId, caption = '') {
  requireConfig();
  return graphPost(`/${config.wa.phoneNumberId}/messages`, {
    messaging_product: 'whatsapp',
    to,
    type: 'image',
    image: caption ? { id: mediaId, caption } : { id: mediaId },
  });
}

export async function sendDocument(to, mediaId, filename, caption = '') {
  requireConfig();
  return graphPost(`/${config.wa.phoneNumberId}/messages`, {
    messaging_product: 'whatsapp',
    to,
    type: 'document',
    document: { id: mediaId, filename, ...(caption ? { caption } : {}) },
  });
}

export async function sendAudio(to, mediaId) {
  requireConfig();
  return graphPost(`/${config.wa.phoneNumberId}/messages`, {
    messaging_product: 'whatsapp',
    to,
    type: 'audio',
    audio: { id: mediaId },
  });
}

/** Mark an inbound message as read (read receipt shown to the customer). */
export async function markAsRead(wamid) {
  if (!config.wa.phoneNumberId || !config.wa.token || !wamid) return null;
  try {
    return await graphPost(`/${config.wa.phoneNumberId}/messages`, {
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: wamid,
    });
  } catch (err) {
    logger.debug({ err: err.message }, 'markAsRead failed (non-fatal)');
    return null;
  }
}

// ---------------------------------------------------------------------------
// Media
// ---------------------------------------------------------------------------

export async function uploadMediaBuffer(buffer, mime, filename) {
  requireConfig();
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('file', new Blob([buffer], { type: mime }), filename || 'file.bin');
  const res = await fetch(`${GRAPH()}/${config.wa.phoneNumberId}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.wa.token}` },
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new WhatsAppError(res.status, data?.error?.message || 'Media upload failed', data);
  return data.id;
}

/** Resolve a media id to its download URL + metadata. */
export async function getMediaInfo(mediaId) {
  const res = await fetch(`${GRAPH()}/${mediaId}`, {
    headers: { Authorization: `Bearer ${config.wa.token}` },
  });
  if (!res.ok) throw new WhatsAppError(res.status, 'Media info lookup failed');
  return res.json();
}

/** Download WhatsApp media to MEDIA_DIR; returns { url, mime, filename }. */
export async function downloadMediaToDisk(mediaId, mimeHint, filenameHint) {
  const info = await getMediaInfo(mediaId);
  const url = info.url || info.signed_url;
  if (!url) throw new WhatsAppError(404, 'Media URL missing');
  const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(config.wa.token)}`, {
    headers: { Authorization: `Bearer ${config.wa.token}` },
  });
  if (!res.ok) throw new WhatsAppError(res.status, 'Media download failed');
  const buf = Buffer.from(await res.arrayBuffer());
  const mime = info.mime_type || mimeHint || 'application/octet-stream';
  const ext = extForMime(mime);
  const filename = `${crypto.randomUUID()}${ext}`;
  const dir = path.resolve(config.mediaDir);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, filename), buf);
  return {
    url: `/api/media/${filename}`,
    mime,
    filename: filenameHint || info.filename || `media${ext}`,
    storedAs: filename,
  };
}

export function extForMime(mime) {
  const map = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'video/mp4': '.mp4',
    'video/3gp': '.3gp',
    'audio/mpeg': '.mp3',
    'audio/ogg': '.ogg',
    'audio/amr': '.amr',
    'audio/mp4': '.m4a',
    'application/pdf': '.pdf',
    'text/plain': '.txt',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
    'application/msword': '.doc',
  };
  return map[mime] || path.extname(mime) || '.bin';
}
