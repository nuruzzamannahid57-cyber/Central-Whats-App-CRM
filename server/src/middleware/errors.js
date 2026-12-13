import { ZodError } from 'zod';
import logger from '../utils/logger.js';
import { HttpError } from './auth.js';

export function notFound(req, res) {
  res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: 'Validation failed',
      code: 'VALIDATION',
      details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload too large', code: 'PAYLOAD_TOO_LARGE' });
  }
  // body-parser syntax errors
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON body', code: 'BAD_JSON' });
  }
  logger.error({ err: err?.message, stack: err?.stack, path: req.path }, 'unhandled error');
  res.status(500).json({ error: 'Internal server error', code: 'INTERNAL' });
}

/** Wrap async route handlers so rejections reach the error middleware (Express 5 does this natively, but be explicit). */
export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
