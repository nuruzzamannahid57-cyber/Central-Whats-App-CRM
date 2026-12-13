import jwt from 'jsonwebtoken';
import config from '../config.js';
import { one } from '../db.js';

export class HttpError extends Error {
  constructor(status, message, code = null, details = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const httpError = (status, message, code, details) => new HttpError(status, message, code, details);

export function signAccessToken(user) {
  return jwt.sign(
    { sub: user.id, role: user.role, teamId: user.team_id ?? null, name: user.name, email: user.email, typ: 'access' },
    config.jwt.secret,
    { expiresIn: config.jwt.accessTtl }
  );
}

export function signRefreshToken(user, tokenId) {
  return jwt.sign({ sub: user.id, jti: tokenId, typ: 'refresh' }, config.jwt.refreshSecret, {
    expiresIn: `${config.jwt.refreshTtlDays}d`,
  });
}

export function verifyAccessToken(token) {
  const payload = jwt.verify(token, config.jwt.secret);
  if (payload.typ !== 'access') throw new Error('wrong token type');
  return payload;
}

/** Express middleware: require a valid Bearer access token. */
export async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) throw httpError(401, 'Authentication required', 'NO_TOKEN');

    let payload;
    try {
      payload = verifyAccessToken(token);
    } catch {
      throw httpError(401, 'Invalid or expired token', 'INVALID_TOKEN');
    }

    const user = await one(
      `SELECT id, email, name, role, team_id, is_active, telegram_chat_id
       FROM users WHERE id = $1`,
      [payload.sub]
    );
    if (!user || !user.is_active) throw httpError(401, 'Account is disabled', 'DISABLED');

    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      teamId: user.team_id,
      telegramChatId: user.telegram_chat_id,
    };
    next();
  } catch (err) {
    next(err);
  }
}

/** Role gate — enforced on the backend for every mutating/sensitive route. */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(httpError(401, 'Authentication required', 'NO_TOKEN'));
    if (!roles.includes(req.user.role)) {
      return next(httpError(403, 'You do not have permission to perform this action', 'FORBIDDEN'));
    }
    next();
  };
}

export const isSuperAdmin = (user) => user?.role === 'super_admin';
export const isAdmin = (user) => user?.role === 'admin';
export const isMember = (user) => user?.role === 'member';
