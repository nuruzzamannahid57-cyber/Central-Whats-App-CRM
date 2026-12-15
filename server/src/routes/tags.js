import { Router } from 'express';
import { z } from 'zod';
import { many, one, query } from '../db.js';
import { requireAuth, requireRole, httpError } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errors.js';

const router = Router();
router.use(requireAuth);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const rows = await many(`SELECT * FROM tags ORDER BY name`);
    res.json({ items: rows });
  })
);

router.post(
  '/',
  requireRole('admin', 'super_admin'),
  validateBody(
    z.object({
      name: z.string().min(1).max(50),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#6366f1'),
    })
  ),
  asyncHandler(async (req, res) => {
    const exists = await one(`SELECT id FROM tags WHERE lower(name) = lower($1)`, [req.body.name]);
    if (exists) throw httpError(409, 'Tag already exists', 'TAG_EXISTS');
    const tag = await one(`INSERT INTO tags (name, color) VALUES ($1, $2) RETURNING *`, [
      req.body.name,
      req.body.color,
    ]);
    res.status(201).json({ tag });
  })
);

router.delete(
  '/:id',
  requireRole('super_admin'),
  asyncHandler(async (req, res) => {
    const tag = await one(`SELECT id FROM tags WHERE id = $1`, [req.params.id]);
    if (!tag) throw httpError(404, 'Tag not found', 'NOT_FOUND');
    await query(`DELETE FROM tags WHERE id = $1`, [tag.id]);
    res.json({ ok: true });
  })
);

export default router;
