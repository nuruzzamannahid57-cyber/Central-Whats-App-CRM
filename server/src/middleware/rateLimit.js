import { rateLimit, ipKeyGenerator } from 'express-rate-limit';

const skipInTest = (req) => process.env.NODE_ENV === 'test' || process.env.RATE_LIMIT_DISABLED === '1';

/** Global API limiter: 300 requests / 15 min / IP. */
export const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: skipInTest,
  message: { error: 'Too many requests, please try again later', code: 'RATE_LIMITED' },
});

/** Login/refresh limiter: 10 / 15 min / IP (brute-force protection). */
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: skipInTest,
  message: { error: 'Too many authentication attempts, please try again later', code: 'RATE_LIMITED' },
});

/** Message send limiter: 60 / min / user. */
export const sendLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: skipInTest,
  keyGenerator: (req) => (req.user?.id ? req.user.id : ipKeyGenerator(req.ip)),
  message: { error: 'Sending rate limit reached, slow down a little', code: 'RATE_LIMITED' },
});
