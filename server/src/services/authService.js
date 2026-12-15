import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { one, query } from '../db.js';
import config from '../config.js';
import { httpError } from '../middleware/auth.js';
import { signAccessToken, signRefreshToken } from '../middleware/auth.js';
import { audit } from '../utils/audit.js';

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

export async function hashPassword(plain) {
  return bcrypt.hash(plain, 10);
}

export async function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

async function issueTokens(user, { userAgent, ip }) {
  const refreshId = crypto.randomUUID();
  const refreshToken = signRefreshToken(user, refreshId);
  await query(
    `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, user_agent, ip)
     VALUES ($1, $2, $3, now() + ($4 || ' days')::interval, $5, $6)`,
    [refreshId, user.id, hashToken(refreshToken), String(config.jwt.refreshTtlDays), userAgent ?? null, ip ?? null]
  );
  return { accessToken: signAccessToken(user), refreshToken };
}

function publicUser(u) {
  return { id: u.id, email: u.email, name: u.name, role: u.role, teamId: u.team_id ?? u.teamId ?? null };
}

export async function login({ email, password, userAgent, ip }) {
  const user = await one(`SELECT * FROM users WHERE lower(email) = lower($1)`, [email]);
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    throw httpError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
  }
  if (!user.is_active) throw httpError(403, 'Account is disabled', 'DISABLED');

  await query(`UPDATE users SET last_login_at = now(), updated_at = now() WHERE id = $1`, [user.id]);
  const tokens = await issueTokens(user, { userAgent, ip });
  await audit({ userId: user.id, action: 'login', entityType: 'user', entityId: user.id, ip });
  return { user: publicUser(user), ...tokens };
}

export async function refresh({ refreshToken, userAgent, ip }) {
  if (!refreshToken) throw httpError(401, 'Refresh token required', 'NO_REFRESH_TOKEN');

  let payload;
  try {
    payload = jwt.verify(refreshToken, config.jwt.refreshSecret);
  } catch {
    throw httpError(401, 'Invalid refresh token', 'INVALID_REFRESH');
  }
  if (payload.typ !== 'refresh' || !payload.jti) throw httpError(401, 'Invalid refresh token', 'INVALID_REFRESH');

  const stored = await one(`SELECT * FROM refresh_tokens WHERE id = $1`, [payload.jti]);
  if (!stored || stored.token_hash !== hashToken(refreshToken)) {
    throw httpError(401, 'Invalid refresh token', 'INVALID_REFRESH');
  }
  if (stored.revoked_at) {
    // Token reuse → assume theft: revoke every token of this user.
    await query(`UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [
      stored.user_id,
    ]);
    throw httpError(401, 'Refresh token reuse detected; all sessions revoked', 'REFRESH_REUSED');
  }
  if (new Date(stored.expires_at).getTime() < Date.now()) {
    throw httpError(401, 'Refresh token expired', 'REFRESH_EXPIRED');
  }

  const user = await one(`SELECT * FROM users WHERE id = $1`, [stored.user_id]);
  if (!user || !user.is_active) throw httpError(401, 'Account is disabled', 'DISABLED');

  // Rotate: revoke the presented token, issue a fresh pair.
  await query(`UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1`, [stored.id]);
  const tokens = await issueTokens(user, { userAgent, ip });
  return { user: publicUser(user), ...tokens };
}

export async function logout({ refreshToken, userId, ip }) {
  if (refreshToken) {
    const stored = await one(`SELECT * FROM refresh_tokens WHERE token_hash = $1`, [hashToken(refreshToken)]);
    if (stored) {
      await query(`UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1`, [stored.id]);
      await audit({ userId: stored.user_id, action: 'logout', entityType: 'user', entityId: stored.user_id, ip });
      return;
    }
  }
  if (userId) {
    await query(`UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
    await audit({ userId, action: 'logout', entityType: 'user', entityId: userId, ip });
  }
}
