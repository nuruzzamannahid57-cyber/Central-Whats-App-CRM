import { Router } from 'express';
import path from 'path';
import fs from 'fs';
import { requireAuth, httpError } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import config from '../config.js';
import { readMediaBlob } from '../utils/mediaStore.js';

const router = Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Authenticated media download (db backend). The SPA fetches these with the
 * Authorization header and renders them via object URLs (keeps media private).
 */
router.get(
  '/db/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    if (!UUID_RE.test(req.params.id)) throw httpError(400, 'Invalid media id', 'INVALID_ID');
    const blob = await readMediaBlob(req.params.id);
    if (!blob) throw httpError(404, 'Media not found', 'NOT_FOUND');
    res.set('Content-Type', blob.mime);
    res.set('Cache-Control', 'private, max-age=3600');
    res.send(blob.bytes);
  })
);

/**
 * Authenticated media download (disk backend). The SPA fetches these with the
 * Authorization header and renders them via object URLs (keeps media private).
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
