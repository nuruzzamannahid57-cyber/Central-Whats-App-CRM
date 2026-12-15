import { Router } from 'express';
import { z } from 'zod';
import { many, one, query } from '../db.js';
import { requireAuth, httpError } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errors.js';
import { qb } from '../utils/sql.js';
import { scopeConversations, assertView } from '../services/visibility.js';
import { audit } from '../utils/audit.js';

const router = Router();
router.use(requireAuth);

/** Customer profile + full chat history (scoped through their conversations). */
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const customer = await one(`SELECT * FROM customers WHERE id = $1`, [req.params.id]);
    if (!customer) throw httpError(404, 'Customer not found', 'NOT_FOUND');

    // Visibility: at least one conversation of this customer must be in scope.
    const scope = qb();
    scopeConversations(scope, req.user, 'c');
    const visible = await one(
      `SELECT c.id FROM conversations c WHERE c.customer_id = $1${scope.text() ? ` AND ${scope.text()}` : ''} LIMIT 1`,
      [customer.id, ...scope.params]
    );
    if (!visible) throw httpError(404, 'Customer not found', 'NOT_FOUND');

    const conversations = await many(
      `SELECT c.*, u.name AS assignee_name,
              (SELECT json_build_object('id', m.id, 'body', m.body, 'direction', m.direction, 'kind', m.kind, 'createdAt', m.created_at)
                 FROM (SELECT * FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) m) AS last_message
       FROM conversations c
       LEFT JOIN users u ON u.id = c.assigned_to
       WHERE c.customer_id = $1
       ORDER BY c.created_at DESC`,
      [customer.id]
    );

    res.json({ customer, conversations });
  })
);

router.patch(
  '/:id',
  validateBody(
    z.object({
      name: z.string().max(200).nullable().optional(),
      email: z.string().email().max(255).nullable().optional().or(z.literal('')),
      company: z.string().max(200).nullable().optional(),
      notes: z.string().max(4000).nullable().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const customer = await one(`SELECT * FROM customers WHERE id = $1`, [req.params.id]);
    if (!customer) throw httpError(404, 'Customer not found', 'NOT_FOUND');

    const scope = qb();
    scopeConversations(scope, req.user, 'c');
    const visible = await one(
      `SELECT c.id FROM conversations c WHERE c.customer_id = $1${scope.text() ? ` AND ${scope.text()}` : ''} LIMIT 1`,
      [customer.id, ...scope.params]
    );
    if (!visible) throw httpError(404, 'Customer not found', 'NOT_FOUND');

    const fields = [];
    const params = [];
    for (const key of ['name', 'email', 'company', 'notes']) {
      if (req.body[key] !== undefined) {
        params.push(req.body[key] === '' ? null : req.body[key]);
        fields.push(`${key} = $${params.length}`);
      }
    }
    if (!fields.length) throw httpError(400, 'Nothing to update', 'NOTHING_TO_UPDATE');
    params.push(customer.id);
    const updated = await one(
      `UPDATE customers SET ${fields.join(', ')}, updated_at = now() WHERE id = $${params.length} RETURNING *`,
      params
    );
    await audit({
      userId: req.user.id,
      action: 'update_customer',
      entityType: 'customer',
      entityId: customer.id,
      meta: { fields: Object.keys(req.body) },
      ip: req.ip,
    });
    res.json({ customer: updated });
  })
);

export default router;
