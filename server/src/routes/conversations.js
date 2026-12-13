import { Router } from 'express';
import { z } from 'zod';
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { many, one, query } from '../db.js';
import config from '../config.js';
import { requireAuth, requireRole, httpError } from '../middleware/auth.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errors.js';
import { sendLimiter } from '../middleware/rateLimit.js';
import { qb, likePattern } from '../utils/sql.js';
import { scopeConversations, assertView, assertReply, assertReassign, canView } from '../services/visibility.js';
import { claimConversation, reassignConversation } from '../services/routing.js';
import { audit } from '../utils/audit.js';
import * as sla from '../services/sla.js';
import * as wa from '../services/whatsapp.js';
import { notifyAssignment } from '../services/notifications.js';
import { emitConversationEvent } from '../sockets/index.js';
import { publicConversation } from '../services/inbound.js';

const router = Router();
router.use(requireAuth);

const CONV_SELECT = `
  SELECT c.*,
         cu.name AS customer_name, cu.phone AS customer_phone, cu.wa_id AS customer_wa_id,
         cu.email AS customer_email, cu.notes AS customer_notes,
         u.name AS assignee_name, u.email AS assignee_email,
         t.name AS team_name,
         (SELECT json_build_object('id', m.id, 'body', m.body, 'direction', m.direction,
                                   'kind', m.kind, 'createdAt', m.created_at, 'status', m.status)
            FROM (SELECT * FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) m) AS last_message,
         (SELECT json_agg(json_build_object('id', g.id, 'name', g.name, 'color', g.color))
            FROM conversation_tags ct JOIN tags g ON g.id = ct.tag_id
            WHERE ct.conversation_id = c.id) AS tags,
         (SELECT json_build_object('level', e.level, 'breachedAt', e.breached_at, 'id', e.id)
            FROM escalations e WHERE e.conversation_id = c.id AND e.outcome = 'pending'
            ORDER BY e.level DESC LIMIT 1) AS pending_escalation
  FROM conversations c
  JOIN customers cu ON cu.id = c.customer_id
  LEFT JOIN users u ON u.id = c.assigned_to
  LEFT JOIN teams t ON t.id = c.team_id
`;

function rowToJson(r) {
  if (!r) return null;
  return {
    id: r.id,
    status: r.status,
    slaStatus: r.sla_status,
    unreadCount: r.unread_count,
    subject: r.subject,
    lastMessageAt: r.last_message_at,
    lastIncomingAt: r.last_incoming_at,
    lastAgentReplyAt: r.last_agent_reply_at,
    resolvedAt: r.resolved_at,
    createdAt: r.created_at,
    teamId: r.team_id,
    teamName: r.team_name ?? null,
    assignedTo: r.assigned_to,
    assignee: r.assigned_to ? { id: r.assigned_to, name: r.assignee_name, email: r.assignee_email } : null,
    customer: {
      id: r.customer_id,
      name: r.customer_name,
      phone: r.customer_phone,
      waId: r.customer_wa_id,
      email: r.customer_email,
      notes: r.customer_notes,
    },
    lastMessage: r.last_message ?? null,
    tags: r.tags ?? [],
    pendingEscalation: r.pending_escalation ?? null,
  };
}

async function loadConv(id) {
  const row = await one(`${CONV_SELECT} WHERE c.id = $1`, [id]);
  if (!row) throw httpError(404, 'Conversation not found', 'NOT_FOUND');
  return row;
}

// ---------------------------------------------------------------------------
// List — role-scoped, filterable
// ---------------------------------------------------------------------------
const listQuerySchema = z.object({
  status: z.string().max(100).optional(),
  memberId: z.string().uuid().optional(),
  tagId: z.string().uuid().optional(),
  sla: z.enum(['none', 'waiting', 'breached_l1', 'breached_l2', 'breached']).optional(),
  q: z.string().max(200).optional(),
  unassignedOnly: z.enum(['0', '1']).optional(),
  mine: z.enum(['0', '1']).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
});

router.get(
  '/',
  validateQuery(listQuerySchema),
  asyncHandler(async (req, res) => {
    const { status, memberId, tagId, sla, q, unassignedOnly, mine, page, pageSize } = req.query;
    const user = req.user;

    if (memberId && user.role === 'member' && memberId !== user.id) {
      throw httpError(400, 'Members can only filter by themselves', 'INVALID_MEMBER');
    }
    if (memberId && user.role === 'admin') {
      const target = await one(`SELECT team_id FROM users WHERE id = $1`, [memberId]);
      if (!target || target.team_id !== user.teamId) {
        throw httpError(400, 'Member is not part of your team', 'INVALID_MEMBER');
      }
    }

    const filters = qb();
    scopeConversations(filters, user, 'c');

    if (status) {
      const statuses = status.split(',').map((s) => s.trim()).filter(Boolean);
      const allowed = ['unassigned', 'open', 'pending', 'resolved'];
      if (statuses.some((s) => !allowed.includes(s))) throw httpError(400, 'Invalid status filter', 'INVALID_STATUS');
      filters.add(`c.status = ANY(?)`, statuses);
    }
    if (memberId) filters.add(`c.assigned_to = ?`, memberId);
    if (mine === '1') filters.add(`c.assigned_to = ?`, user.id);
    if (unassignedOnly === '1') filters.add(`c.status = 'unassigned' AND c.assigned_to IS NULL`);
    if (sla === 'breached') filters.add(`c.sla_status IN ('breached_l1', 'breached_l2')`);
    else if (sla) filters.add(`c.sla_status = ?`, sla);
    if (tagId) {
      filters.add(`EXISTS (SELECT 1 FROM conversation_tags ct WHERE ct.conversation_id = c.id AND ct.tag_id = ?)`, tagId);
    }
    if (q) {
      filters.add(
        `(cu.name ILIKE ? OR cu.phone ILIKE ? OR cu.wa_id ILIKE ? OR COALESCE(c.subject, '') ILIKE ?)`,
        likePattern(q),
        likePattern(q),
        likePattern(q),
        likePattern(q)
      );
    }

    const where = filters.where();
    const params = filters.params;

    const countRow = await one(
      `SELECT COUNT(*)::int AS total
       FROM conversations c
       JOIN customers cu ON cu.id = c.customer_id
       ${where}`,
      params
    );

    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;
    const rows = await many(
      `${CONV_SELECT}
       ${where}
       ORDER BY (c.unread_count > 0) DESC,
                (SELECT e.id FROM escalations e
                  WHERE e.conversation_id = c.id AND e.outcome = 'pending'
                  LIMIT 1) DESC NULLS LAST,
                c.last_message_at DESC NULLS LAST,
                c.created_at DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      [...params, pageSize, (page - 1) * pageSize]
    );

    res.json({
      items: rows.map(rowToJson),
      total: countRow?.total ?? 0,
      page,
      pageSize,
    });
  })
);

// ---------------------------------------------------------------------------
// Detail (audited: "who viewed which chat")
// ---------------------------------------------------------------------------
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const row = await loadConv(req.params.id);
    assertView(req.user, row);
    await audit({
      userId: req.user.id,
      action: 'view_conversation',
      entityType: 'conversation',
      entityId: row.id,
      ip: req.ip,
    });
    res.json({ conversation: rowToJson(row) });
  })
);

// ---------------------------------------------------------------------------
// Messages (history)
// ---------------------------------------------------------------------------
router.get(
  '/:id/messages',
  asyncHandler(async (req, res) => {
    const row = await loadConv(req.params.id);
    assertView(req.user, row);

    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
    const before = req.query.before ? new Date(req.query.before) : null;
    const params = [row.id];
    let beforeClause = '';
    if (before && !Number.isNaN(before.getTime())) {
      params.push(before);
      beforeClause = 'AND created_at < $2';
    }
    params.push(limit);

    const messages = await many(
      `SELECT m.*, u.name AS sender_name
       FROM messages m
       LEFT JOIN users u ON u.id = m.sender_id
       WHERE m.conversation_id = $1 ${beforeClause}
       ORDER BY m.created_at DESC
       LIMIT $${params.length}`,
      params
    );
    res.json({ messages: messages.reverse() });
  })
);

// ---------------------------------------------------------------------------
// Send a reply (text / template / media) — 24h window enforced
// ---------------------------------------------------------------------------
const sendSchema = z
  .object({
    body: z.string().min(1).max(4096).optional(),
    templateName: z.string().min(1).max(100).optional(),
    templateLanguage: z.string().min(2).max(20).default('en'),
    templateParams: z.array(z.string().max(500)).max(20).default([]),
    media: z
      .object({
        data: z.string().min(1).max(20_000_000), // base64, ~15MB decoded
        mime: z.string().min(3).max(150),
        filename: z.string().max(255).optional(),
      })
      .optional(),
  })
  .refine((v) => v.body || v.templateName || v.media, {
    message: 'Provide body, templateName or media',
  });

function withinServiceWindow(conv) {
  if (!conv.last_incoming_at) return false;
  return Date.now() - new Date(conv.last_incoming_at).getTime() < 24 * 60 * 60 * 1000;
}

async function saveMediaLocally(buffer, mime, filename) {
  const ext = wa.extForMime(mime);
  const stored = `${crypto.randomUUID()}${ext}`;
  const dir = path.resolve(config.mediaDir);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, stored), buffer);
  return { url: `/api/media/${stored}`, filename: filename || `file${ext}` };
}

router.post(
  '/:id/messages',
  sendLimiter,
  validateBody(sendSchema),
  asyncHandler(async (req, res) => {
    const conv = await loadConv(req.params.id);
    assertReply(req.user, conv);

    const { body, templateName, templateLanguage, templateParams, media } = req.body;
    const isTemplate = !!templateName;

    // 24-hour customer service window: free text/media only inside it.
    if (!isTemplate && !withinServiceWindow(conv)) {
      throw httpError(
        428,
        'The 24-hour customer service window has closed. Send an approved template message instead.',
        'WINDOW_CLOSED'
      );
    }

    const customer = await one(`SELECT * FROM customers WHERE id = $1`, [conv.customer_id]);
    if (!customer?.wa_id) throw httpError(400, 'Customer has no WhatsApp id', 'NO_WA_ID');

    let kind = 'text';
    let messageBody = body ?? null;
    let mediaUrl = null;
    let mediaMime = null;
    let mediaFilename = null;
    let buffer = null;

    if (media) {
      buffer = Buffer.from(media.data.replace(/^data:[^;]+;base64,/, ''), 'base64');
      if (buffer.length > 15 * 1024 * 1024) throw httpError(413, 'Media too large (max 15MB)', 'MEDIA_TOO_LARGE');
      const mime = media.mime || 'application/octet-stream';
      kind = mime.startsWith('image/')
        ? 'image'
        : mime.startsWith('audio/')
          ? 'audio'
          : mime.startsWith('video/')
            ? 'video'
            : 'document';
      const saved = await saveMediaLocally(buffer, mime, media.filename);
      mediaUrl = saved.url;
      mediaMime = mime;
      mediaFilename = saved.filename;
    } else if (isTemplate) {
      kind = 'template';
      const tpl = await one(
        `SELECT * FROM templates WHERE name = $1 AND language = $2 AND is_active = true`,
        [templateName, templateLanguage]
      );
      if (!tpl) throw httpError(400, 'Template not found or inactive', 'TEMPLATE_NOT_FOUND');
      messageBody = tpl.body;
    }

    // Persist optimistically (pending), then update with the WhatsApp result.
    const msg = await one(
      `INSERT INTO messages
         (conversation_id, direction, kind, body, media_url, media_mime, media_filename,
          template_name, sender_id, status)
       VALUES ($1, 'outbound', $2, $3, $4, $5, $6, $7, $8, 'pending')
       RETURNING *`,
      [
        conv.id,
        kind,
        messageBody,
        mediaUrl,
        mediaMime,
        mediaFilename,
        isTemplate ? templateName : null,
        req.user.id,
      ]
    );

    let wamid = null;
    try {
      let result;
      if (isTemplate) {
        result = await wa.sendTemplate(customer.wa_id, templateName, templateLanguage, templateParams);
      } else if (buffer && kind === 'image') {
        const mediaId = await wa.uploadMediaBuffer(buffer, mediaMime, mediaFilename);
        result = await wa.sendImage(customer.wa_id, mediaId, body || '');
      } else if (buffer && kind === 'audio') {
        const mediaId = await wa.uploadMediaBuffer(buffer, mediaMime, mediaFilename);
        result = await wa.sendAudio(customer.wa_id, mediaId);
      } else if (buffer) {
        const mediaId = await wa.uploadMediaBuffer(buffer, mediaMime, mediaFilename);
        result = await wa.sendDocument(customer.wa_id, mediaId, mediaFilename, body || '');
      } else {
        result = await wa.sendText(customer.wa_id, messageBody);
      }
      wamid = result?.messages?.[0]?.id ?? null;
      await query(`UPDATE messages SET status = 'sent', wamid = COALESCE($2, wamid) WHERE id = $1`, [msg.id, wamid]);
    } catch (err) {
      await query(`UPDATE messages SET status = 'failed', error = $2 WHERE id = $1`, [
        msg.id,
        err.message.slice(0, 500),
      ]);
      throw httpError(502, `WhatsApp send failed: ${err.message}`, 'WA_SEND_FAILED', { messageId: msg.id });
    }

    // Conversation bookkeeping + SLA: a successful reply stops the clock.
    const updated = await one(
      `UPDATE conversations
       SET last_agent_reply_at = now(),
           last_message_at = now(),
           status = CASE WHEN status IN ('pending', 'resolved') THEN 'open' ELSE status END,
           resolved_at = CASE WHEN status = 'resolved' THEN NULL ELSE resolved_at END,
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [conv.id]
    );
    await sla.onAgentActed(updated, req.user, 'replied');

    const sent = { ...msg, status: 'sent', wamid };
    await audit({
      userId: req.user.id,
      action: 'send_message',
      entityType: 'conversation',
      entityId: conv.id,
      meta: { messageId: msg.id, kind, template: templateName ?? null },
      ip: req.ip,
    });

    emitConversationEvent(updated, 'message:new', {
      conversationId: updated.id,
      message: sent,
      conversation: publicConversation(updated),
    });
    emitConversationEvent(updated, 'conversation:updated', {
      conversationId: updated.id,
      conversation: publicConversation(updated),
    });

    res.status(201).json({ message: sent, conversation: publicConversation(updated) });
  })
);

// ---------------------------------------------------------------------------
// Internal note (never sent to the customer; does NOT stop the SLA clock)
// ---------------------------------------------------------------------------
router.post(
  '/:id/notes',
  validateBody(z.object({ body: z.string().min(1).max(4000) })),
  asyncHandler(async (req, res) => {
    const conv = await loadConv(req.params.id);
    assertView(req.user, conv);

    const note = await one(
      `INSERT INTO messages (conversation_id, direction, kind, body, sender_id, status, is_internal)
       VALUES ($1, 'outbound', 'note', $2, $3, 'sent', true)
       RETURNING *`,
      [conv.id, req.body.body, req.user.id]
    );
    await audit({
      userId: req.user.id,
      action: 'create_note',
      entityType: 'conversation',
      entityId: conv.id,
      meta: { messageId: note.id },
      ip: req.ip,
    });
    emitConversationEvent(conv, 'message:new', {
      conversationId: conv.id,
      message: note,
      conversation: publicConversation(conv),
    });
    res.status(201).json({ note });
  })
);

// ---------------------------------------------------------------------------
// Claim from the Unassigned queue (manual routing mode)
// ---------------------------------------------------------------------------
router.post(
  '/:id/claim',
  requireRole('member'),
  asyncHandler(async (req, res) => {
    const conv = await loadConv(req.params.id);
    assertView(req.user, conv);
    const updated = await claimConversation(conv, req.user);
    await audit({
      userId: req.user.id,
      action: 'claim',
      entityType: 'conversation',
      entityId: conv.id,
      ip: req.ip,
    });
    emitConversationEvent(updated, 'conversation:updated', {
      conversationId: updated.id,
      conversation: publicConversation(updated),
    });
    res.json({ conversation: publicConversation(updated) });
  })
);

// ---------------------------------------------------------------------------
// Reassign (admin / super admin) — counts as "acting" for SLA L2
// ---------------------------------------------------------------------------
router.post(
  '/:id/assign',
  requireRole('admin', 'super_admin'),
  validateBody(z.object({ memberId: z.string().uuid() })),
  asyncHandler(async (req, res) => {
    const conv = await loadConv(req.params.id);
    assertReassign(req.user, conv);
    const updated = await reassignConversation(conv, req.body.memberId, req.user);
    await sla.onAgentActed(updated, req.user, 'reassigned');
    await audit({
      userId: req.user.id,
      action: 'reassign',
      entityType: 'conversation',
      entityId: conv.id,
      meta: { from: conv.assigned_to, to: req.body.memberId },
      ip: req.ip,
    });
    if (updated.assigned_to && updated.assigned_to !== conv.assigned_to) {
      await notifyAssignment({
        userId: updated.assigned_to,
        type: 'assignment',
        title: 'Conversation assigned to you',
        body: `A customer chat was assigned by ${req.user.name}.`,
        conversationId: updated.id,
      });
    }
    emitConversationEvent(updated, 'conversation:updated', {
      conversationId: updated.id,
      conversation: publicConversation(updated),
    });
    res.json({ conversation: publicConversation(updated) });
  })
);

// ---------------------------------------------------------------------------
// Status change (member owns their chats; admin team-wide; super admin all)
// ---------------------------------------------------------------------------
const patchSchema = z
  .object({
    status: z.enum(['open', 'pending', 'resolved']).optional(),
    subject: z.string().max(200).nullable().optional(),
  })
  .refine((v) => v.status !== undefined || v.subject !== undefined, { message: 'Nothing to update' });

router.patch(
  '/:id',
  validateBody(patchSchema),
  asyncHandler(async (req, res) => {
    const conv = await loadConv(req.params.id);
    if (req.user.role === 'member' && conv.assigned_to !== req.user.id) {
      throw httpError(403, 'You can only change the status of your own conversations', 'FORBIDDEN');
    }
    assertView(req.user, conv);

    const sets = [];
    const params = [];
    if (req.body.status) {
      params.push(req.body.status);
      sets.push(`status = $${params.length}`);
      if (req.body.status === 'resolved') {
        sets.push(`resolved_at = now()`);
      } else {
        sets.push(`resolved_at = NULL`);
      }
    }
    if (req.body.subject !== undefined) {
      params.push(req.body.subject);
      sets.push(`subject = $${params.length}`);
    }
    params.push(conv.id);
    const updated = await one(
      `UPDATE conversations SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length} RETURNING *`,
      params
    );

    if (req.body.status === 'resolved') {
      await sla.onAgentActed(updated, req.user, 'resolved');
    }
    await audit({
      userId: req.user.id,
      action: 'status_change',
      entityType: 'conversation',
      entityId: conv.id,
      meta: { from: conv.status, to: req.body.status ?? conv.status },
      ip: req.ip,
    });
    emitConversationEvent(updated, 'conversation:updated', {
      conversationId: updated.id,
      conversation: publicConversation(updated),
    });
    res.json({ conversation: publicConversation(updated) });
  })
);

// ---------------------------------------------------------------------------
// Mark read (clears the unread counter)
// ---------------------------------------------------------------------------
router.post(
  '/:id/read',
  asyncHandler(async (req, res) => {
    const conv = await loadConv(req.params.id);
    assertView(req.user, conv);
    const updated = await one(
      `UPDATE conversations SET unread_count = 0, updated_at = now() WHERE id = $1 RETURNING *`,
      [conv.id]
    );
    emitConversationEvent(updated, 'conversation:updated', {
      conversationId: updated.id,
      conversation: publicConversation(updated),
    });
    res.json({ ok: true });
  })
);

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------
router.post(
  '/:id/tags',
  validateBody(z.object({ tagId: z.string().uuid() })),
  asyncHandler(async (req, res) => {
    const conv = await loadConv(req.params.id);
    assertView(req.user, conv);
    await query(
      `INSERT INTO conversation_tags (conversation_id, tag_id, created_by)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [conv.id, req.body.tagId, req.user.id]
    );
    await audit({
      userId: req.user.id,
      action: 'tag_add',
      entityType: 'conversation',
      entityId: conv.id,
      meta: { tagId: req.body.tagId },
      ip: req.ip,
    });
    res.status(201).json({ ok: true });
  })
);

router.delete(
  '/:id/tags/:tagId',
  asyncHandler(async (req, res) => {
    const conv = await loadConv(req.params.id);
    assertView(req.user, conv);
    await query(`DELETE FROM conversation_tags WHERE conversation_id = $1 AND tag_id = $2`, [
      conv.id,
      req.params.tagId,
    ]);
    res.json({ ok: true });
  })
);

export default router;
