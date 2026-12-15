import { one, query } from '../db.js';
import * as wa from './whatsapp.js';
import { routeNewConversation, resolveDefaultTeam } from './routing.js';
import { getSettingsMap } from './settings.js';
import * as sla from './sla.js';
import { emitConversationEvent } from '../sockets/index.js';
import logger from '../utils/logger.js';

/**
 * Inbound webhook pipeline:
 *   idempotency (webhook_events + messages.wamid) → customer upsert →
 *   conversation find-or-create (sticky / routing) → message insert →
 *   counters → SLA hook → socket fan-out.
 *
 * Duplicate deliveries are dropped; a failed processing releases the claim so
 * Meta's retry can succeed (at-least-once with idempotent side effects).
 */

async function claimEvent(eventKey, payload) {
  const row = await one(
    `INSERT INTO webhook_events (event_key, payload) VALUES ($1, $2)
     ON CONFLICT (event_key) DO NOTHING RETURNING id`,
    [eventKey, JSON.stringify(payload ?? {})]
  );
  return !!row;
}

async function releaseEvent(eventKey) {
  await query(`DELETE FROM webhook_events WHERE event_key = $1`, [eventKey]);
}

export async function processWebhookPayload(payload) {
  const results = { events: 0, duplicates: 0, messages: 0, statuses: 0, errors: 0 };

  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      const value = change?.value ?? {};
      const metadata = value.metadata ?? {};
      const contacts = new Map((value.contacts ?? []).map((c) => [c.wa_id, c.profile ?? {}]));

      for (const status of value.statuses ?? []) {
        results.events += 1;
        const key = `status:${status.id}:${status.status}`;
        if (!(await claimEvent(key, status))) {
          results.duplicates += 1;
          continue;
        }
        try {
          await handleStatus(status);
          results.statuses += 1;
        } catch (err) {
          results.errors += 1;
          await releaseEvent(key);
          logger.error({ err: err.message, key }, 'status processing failed');
        }
      }

      for (const msg of value.messages ?? []) {
        results.events += 1;
        const key = `msg:${msg.id}`;
        if (!(await claimEvent(key, msg))) {
          results.duplicates += 1;
          continue;
        }
        try {
          await handleInbound(msg, metadata, contacts.get(msg.from) ?? {});
          results.messages += 1;
        } catch (err) {
          results.errors += 1;
          await releaseEvent(key);
          logger.error({ err: err.message, wamid: msg.id }, 'inbound processing failed');
          throw err; // surface → 500 → Meta retries
        }
      }
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// Status callbacks (sent / delivered / read / failed for outbound messages)
// ---------------------------------------------------------------------------

const STATUS_RANK = { pending: 0, sent: 1, delivered: 2, read: 3, failed: 99 };

async function handleStatus(status) {
  const wamid = status.id;
  if (!wamid) return;
  const target = status.status;
  if (!['sent', 'delivered', 'read', 'failed'].includes(target)) return;

  const msg = await one(`SELECT * FROM messages WHERE wamid = $1 AND direction = 'outbound'`, [wamid]);
  if (!msg) return;

  const current = STATUS_RANK[msg.status] ?? 0;
  const next = STATUS_RANK[target] ?? 0;
  // Never downgrade (delivered → sent), but always allow failed.
  if (target !== 'failed' && next <= current) return;

  const errorText =
    target === 'failed' ? JSON.stringify(status.errors ?? status.error_payload ?? {}) || 'failed' : null;

  const updated = await one(
    `UPDATE messages SET status = $2, error = COALESCE($3, error), updated_at = now()
     WHERE id = $1 RETURNING *`,
    [msg.id, target, errorText]
  );
  if (!updated) return;

  const conv = await one(`SELECT id, team_id, assigned_to FROM conversations WHERE id = $1`, [msg.conversation_id]);
  if (conv) {
    emitConversationEvent(conv, 'message:status', {
      conversationId: conv.id,
      messageId: updated.id,
      wamid,
      status: target,
    });
  }
}

// ---------------------------------------------------------------------------
// Inbound messages
// ---------------------------------------------------------------------------

function decodeMessage(msg) {
  switch (msg.type) {
    case 'text':
      return { kind: 'text', body: msg.text?.body ?? '' };
    case 'image':
      return {
        kind: 'image',
        body: msg.image?.caption ?? null,
        mediaId: msg.image?.id,
        mime: msg.image?.mime_type,
        filename: msg.image?.filename,
      };
    case 'document':
      return {
        kind: 'document',
        body: msg.document?.caption ?? null,
        mediaId: msg.document?.id,
        mime: msg.document?.mime_type,
        filename: msg.document?.filename,
      };
    case 'audio':
      return { kind: 'audio', body: null, mediaId: msg.audio?.id, mime: msg.audio?.mime_type, filename: 'voice-note' };
    case 'video':
      return {
        kind: 'video',
        body: msg.video?.caption ?? null,
        mediaId: msg.video?.id,
        mime: msg.video?.mime_type,
        filename: msg.video?.filename,
      };
    case 'sticker':
      return { kind: 'sticker', body: null, mediaId: msg.sticker?.id, mime: msg.sticker?.mime_type, filename: 'sticker' };
    case 'interactive': {
      const reply = msg.interactive?.button_reply || msg.interactive?.list_reply;
      return { kind: 'text', body: reply?.title ?? '[interactive reply]' };
    }
    case 'reaction':
      return { kind: 'text', body: msg.reaction?.emoji ? `Reacted with ${msg.reaction.emoji}` : 'Reacted' };
    case 'location':
      return {
        kind: 'text',
        body: `Location: ${msg.location?.latitude ?? '?'}, ${msg.location?.longitude ?? '?'}${
          msg.location?.address ? ` (${msg.location.address})` : ''
        }`,
      };
    case 'button':
      return { kind: 'text', body: msg.button?.text ?? '[button]' };
    default:
      return { kind: 'text', body: `[${msg.type} message]` };
  }
}

async function upsertCustomer(from, profile) {
  const name = profile?.name ?? null;
  return one(
    `INSERT INTO customers (wa_id, name, phone, last_seen_at)
     VALUES ($1, $2, $1, now())
     ON CONFLICT (wa_id) DO UPDATE SET
       name = COALESCE(customers.name, EXCLUDED.name),
       phone = COALESCE(customers.phone, EXCLUDED.phone),
       last_seen_at = now(),
       updated_at = now()
     RETURNING *`,
    [from, name]
  );
}

function nextStatus(conv, assignedTo) {
  if (conv.status === 'resolved') return assignedTo ? 'open' : 'unassigned';
  if (conv.status === 'pending') return assignedTo ? 'open' : 'unassigned';
  if (conv.status === 'unassigned' && assignedTo) return 'open';
  return conv.status === 'open' && !assignedTo ? 'unassigned' : conv.status;
}

async function handleInbound(msg, metadata, profile) {
  const customer = await upsertCustomer(msg.from, profile);

  let conv = await one(
    `SELECT * FROM conversations WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [customer.id]
  );

  const content = decodeMessage(msg);

  // Download media (best effort — a failure must not drop the message).
  let media = null;
  if (content.mediaId) {
    try {
      media = await wa.downloadMediaToDisk(content.mediaId, content.mime, content.filename);
    } catch (err) {
      logger.warn({ err: err.message, mediaId: content.mediaId }, 'media download failed');
    }
  }

  const settings = await getSettingsMap();
  const mode = settings.routing_mode || 'round_robin';

  if (!conv) {
    const teamId = await resolveDefaultTeam();
    const route = await routeNewConversation(teamId);
    conv = await one(
      `INSERT INTO conversations
         (customer_id, team_id, assigned_to, status, last_message_at, last_incoming_at)
       VALUES ($1, $2, $3, $4, now(), now())
       RETURNING *`,
      [customer.id, teamId, route.assignedTo, route.status]
    );
    if (route.assignedTo) {
      await query(
        `INSERT INTO assignments (conversation_id, member_id, assigned_by, source)
         VALUES ($1, $2, NULL, $3)`,
        [conv.id, route.assignedTo, route.source]
      );
    }
  } else {
    let assignedTo = conv.assigned_to;

    if (assignedTo) {
      // Sticky assignment — but drop it if the member was deactivated.
      const active = await one(
        `SELECT id FROM users WHERE id = $1 AND is_active = true AND role = 'member'`,
        [assignedTo]
      );
      if (!active) assignedTo = null;
    }

    if (!assignedTo && mode !== 'manual' && conv.team_id) {
      // Auto modes: (re)route chats that are sitting unassigned.
      const route = await routeNewConversation(conv.team_id);
      if (route.assignedTo) {
        assignedTo = route.assignedTo;
        await query(
          `INSERT INTO assignments (conversation_id, member_id, assigned_by, source)
           VALUES ($1, $2, NULL, $3)`,
          [conv.id, route.assignedTo, route.source]
        );
      }
    }

    const status = nextStatus(conv, assignedTo);
    conv = await one(
      `UPDATE conversations
       SET assigned_to = $2,
           status = $3,
           resolved_at = CASE WHEN $3 = 'resolved' THEN resolved_at ELSE NULL END,
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [conv.id, assignedTo, status]
    );
  }

  // Idempotent message insert (second guard after webhook_events).
  const inserted = await one(
    `INSERT INTO messages
       (conversation_id, direction, kind, body, media_url, media_mime, media_filename,
        wamid, status, created_at)
     VALUES ($1, 'inbound', $2, $3, $4, $5, $6, $7, 'received', to_timestamp($8))
     ON CONFLICT (wamid) DO NOTHING
     RETURNING *`,
    [
      conv.id,
      content.kind,
      content.body,
      media?.url ?? null,
      media?.mime ?? content.mime ?? null,
      media?.filename ?? content.filename ?? null,
      msg.id,
      parseInt(msg.timestamp, 10) || Math.floor(Date.now() / 1000),
    ]
  );
  if (!inserted) return { duplicate: true };

  const updated = await one(
    `UPDATE conversations
     SET last_message_at = now(),
         last_incoming_at = now(),
         unread_count = unread_count + 1,
         updated_at = now()
     WHERE id = $1
     RETURNING *`,
    [conv.id]
  );

  // SLA: start (or restart) the 15-minute clock.
  await sla.onInboundMessage(updated);

  // Read receipt (best effort).
  if (msg.id) wa.markAsRead(msg.id).catch(() => {});

  emitConversationEvent(updated, 'message:new', {
    conversationId: updated.id,
    message: inserted,
    conversation: publicConversation(updated),
  });
  emitConversationEvent(updated, 'conversation:updated', {
    conversationId: updated.id,
    conversation: publicConversation(updated),
  });

  return { conversationId: updated.id, messageId: inserted.id };
}

export function publicConversation(c) {
  return {
    id: c.id,
    customerId: c.customer_id,
    teamId: c.team_id,
    assignedTo: c.assigned_to,
    status: c.status,
    slaStatus: c.sla_status,
    unreadCount: c.unread_count,
    lastMessageAt: c.last_message_at,
    lastIncomingAt: c.last_incoming_at,
    lastAgentReplyAt: c.last_agent_reply_at,
    resolvedAt: c.resolved_at,
    subject: c.subject,
  };
}
