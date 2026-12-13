import { Router } from 'express';
import { z } from 'zod';
import { login, refresh, logout } from '../services/authService.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { asyncHandler } from '../middleware/errors.js';
import { authLimiter } from '../middleware/rateLimit.js';

const router = Router();

const loginSchema = z.object({
  email: z.string().min(3).max(255),
  password: z.string().min(1).max(200),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(10).max(4000),
});

router.post(
  '/login',
  authLimiter,
  validateBody(loginSchema),
  asyncHandler(async (req, res) => {
    const result = await login({
      ...req.body,
      userAgent: req.headers['user-agent'],
      ip: req.ip,
    });
    res.json(result);
  })
);

router.post(
  '/refresh',
  authLimiter,
  validateBody(refreshSchema),
  asyncHandler(async (req, res) => {
    const result = await refresh({
      refreshToken: req.body.refreshToken,
      userAgent: req.headers['user-agent'],
      ip: req.ip,
    });
    res.json(result);
  })
);

router.post(
  '/logout',
  validateBody(refreshSchema.partial().optional().default({})),
  asyncHandler(async (req, res) => {
    await logout({ refreshToken: req.body?.refreshToken ?? null, userId: req.user?.id ?? null, ip: req.ip });
    res.json({ ok: true });
  })
);

router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json({ user: req.user });
  })
);

export default router;
