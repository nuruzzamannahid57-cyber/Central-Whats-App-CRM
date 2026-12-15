import { Router } from 'express';
import path from 'path';
import fs from 'fs';
import { requireAuth, httpError } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import config from '../config.js';

const router = Router();

/**
 * Authenticated media download. The SPA fetches these with the Authorization
 * header and renders them via object URLs (keeps media private).
 */
router.get(
  '/:filename',
  requireAuth,
  asyncHandler(async (req, res) => {
    const filename = path.basename(req.params.filename); // path traversal safe
    if (!/^[\w.-]+$/.test(filename)) throw httpError(400, 'Invalid filename', 'INVALID_FILENAME');
    const full = path.resolve(config.mediaDir, filename);
    const root = path.resolve(config.mediaDir);
    if (!full.startsWith(root + path.sep) && full !== root) throw httpError(400, 'Invalid path', 'INVALID_PATH');
    if (!fs.existsSync(full)) throw httpError(404, 'Media not found', 'NOT_FOUND');
    res.sendFile(full);
  })
);

export default router;
