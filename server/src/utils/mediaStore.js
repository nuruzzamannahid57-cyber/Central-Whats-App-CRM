import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import config from '../config.js';
import { query, one } from '../db.js';

/**
 * Media persistence with two backends:
 *   disk — self-hosted (Render/docker): files under MEDIA_DIR, served by /api/media/:filename
 *   db   — serverless (Vercel): bytes in Postgres (media_blobs), served by /api/media/db/:id
 *          (local disk is ephemeral per invocation, so files would vanish).
 *
 * Both return { url, filename, storedAs } — messages.media_url stores `url`.
 */

function extForMime(mime) {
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
  return map[mime] || '.bin';
}

export async function storeMedia(buffer, mime, filename) {
  const ext = extForMime(mime);
  if (config.mediaBackend === 'db') {
    const id = crypto.randomUUID();
    await query(`INSERT INTO media_blobs (id, mime, filename, bytes, size) VALUES ($1, $2, $3, $4, $5)`, [
      id,
      mime || 'application/octet-stream',
      filename || null,
      buffer,
      buffer.length,
    ]);
    return { url: `/api/media/db/${id}`, filename: filename || `file${ext}`, storedAs: `db:${id}` };
  }

  const stored = `${crypto.randomUUID()}${ext}`;
  const dir = path.resolve(config.mediaDir);
  await fs.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(path.join(dir, stored), buffer);
  return { url: `/api/media/${stored}`, filename: filename || `file${ext}`, storedAs: stored };
}

/** Read a stored blob back (db backend only — disk reads go through sendFile). */
export async function readMediaBlob(id) {
  const row = await one(`SELECT mime, filename, bytes, size FROM media_blobs WHERE id = $1`, [id]);
  if (!row) return null;
  return { mime: row.mime, filename: row.filename, bytes: row.bytes, size: row.size };
}
