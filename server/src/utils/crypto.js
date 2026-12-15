import crypto from 'crypto';

const ALGO = 'aes-256-gcm';

function key() {
  const hex = process.env.ENCRYPTION_KEY || '0'.repeat(64);
  return Buffer.from(hex.slice(0, 64), 'hex');
}

/** Encrypt a string for storage in the settings table. Output: v1:iv:tag:cipher (base64). */
export function encryptSecret(plain) {
  if (plain == null || plain === '') return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, key(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

/** Decrypt a value produced by encryptSecret; returns input unchanged if not encrypted. */
export function decryptSecret(value) {
  if (value == null || typeof value !== 'string' || !value.startsWith('v1:')) return value;
  try {
    const [, ivB64, tagB64, dataB64] = value.split(':');
    const decipher = crypto.createDecipheriv(ALGO, key(), Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function maskSecret(value) {
  if (!value) return '';
  const s = String(value);
  if (s.length <= 8) return '••••';
  return `${s.slice(0, 4)}••••••${s.slice(-4)}`;
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}
