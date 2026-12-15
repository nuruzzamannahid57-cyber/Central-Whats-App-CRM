import { Router } from 'express';
import { z } from 'zod';
import { many, one, query } from '../db.js';
import { requireAuth, requireRole, httpError } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errors.js';
import { audit } from '../utils/audit.js';

const router = Router();
router.use(requireAuth);

/** Everyone may list templates (needed for the composer's quick-reply picker). */
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const rows = await many(
      `SELECT t.*, u.name AS created_by_name
       FROM templates t LEFT JOIN users u ON u.id = t.created_by
       ORDER BY t.name, t.language`
    );
    res.json({ items: rows });
  })
);

const saveSchema = z.object({
  name: z.string().min(1).max(100).regex(/^[a-z0-9_]+$/, 'Lowercase snake_case template name'),
  language: z.string().min(2).max(20).default('en'),
  category: z.enum(['MARKETING', 'UTILITY', 'AUTHENTICATION']).default('UTILITY'),
  header: z.string().max(60).nullable().optional(),
  body: z.string().min(1).max(1020),
  footer: z.string().max(60).nullable().optional(),
  buttons: z
    .array(z.object({ type: z.enum(['url', 'phone', 'reply']).default('reply'), text: z.string().max(25), value: z.string().max(200) }))
    .max(3)
    .default([]),
  isActive: z.boolean().default(true),
});

router.post(
  '/',
  requireRole('super_admin'),
  validateBody(saveSchema),
  asyncHandler(async (req, res) => {
    const exists = await one(`SELECT id FROM templates WHERE name = $1 AND language = $2`, [
      req.body.name,
      req.body.language,
    ]);
    if (exists) throw httpError(409, 'Template with this name/language already exists', 'TEMPLATE_EXISTS');
    const tpl = await one(
      `INSERT INTO templates (name, language, category, header, body, footer, buttons, is_active, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [
        req.body.name,
        req.body.language,
        req.body.category,
        req.body.header ?? null,
        req.body.body,
        req.body.footer ?? null,
        JSON.stringify(req.body.buttons),
        req.body.isActive,
        req.user.id,
      ]
    );
    await audit({ userId: req.user.id, action: 'template_create', entityType: 'template', entityId: tpl.id, ip: req.ip });
    res.status(201).json({ template: tpl });
  })
);

router.put(
  '/:id',
  requireRole('super_admin'),
  validateBody(saveSchema.partial()),
  asyncHandler(async (req, res) => {
    const tpl = await one(`SELECT * FROM templates WHERE id = $1`, [req.params.id]);
    if (!tpl) throw httpError(404, 'Template not found', 'NOT_FOUND');
    const b = req.body;
    const updated = await one(
      `UPDATE templates SET
         name = COALESCE($1, name),
         language = COALESCE($2, language),
         category = COALESCE($3, category),
         header = COALESCE($4, header),
         body = COALESCE($5, body),
         footer = COALESCE($6, footer),
         buttons = COALESCE($7, buttons),
         is_active = COALESCE($8, is_active),
         updated_at = now()
       WHERE id = $9 RETURNING *`,
      [
        b.name ?? null,
        b.language ?? null,
        b.category ?? null,
        b.header ?? null,
        b.body ?? null,
        b.footer ?? null,
        b.buttons ? JSON.stringify(b.buttons) : null,
        b.isActive ?? null,
        tpl.id,
      ]
    );
    await audit({ userId: req.user.id, action: 'template_update', entityType: 'template', entityId: tpl.id, ip: req.ip });
    res.json({ template: updated });
  })
);

router.delete(
  '/:id',
  requireRole('super_admin'),
  asyncHandler(async (req, res) => {
    const tpl = await one(`SELECT * FROM templates WHERE id = $1`, [req.params.id]);
    if (!tpl) throw httpError(404, 'Template not found', 'NOT_FOUND');
    await query(`DELETE FROM templates WHERE id = $1`, [tpl.id]);
    await audit({ userId: req.user.id, action: 'template_delete', entityType: 'template', entityId: tpl.id, ip: req.ip });
    res.json({ ok: true });
  })
);

export default router;
