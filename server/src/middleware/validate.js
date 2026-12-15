import { httpError } from './auth.js';

/** Validate req.body with a zod schema; replaces body with the parsed value. */
export const validateBody = (schema) => (req, res, next) => {
  try {
    req.body = schema.parse(req.body ?? {});
    next();
  } catch (err) {
    next(err);
  }
};

/** Validate req.query with a zod schema; replaces query with the parsed value. */
export const validateQuery = (schema) => (req, res, next) => {
  try {
    const parsed = schema.parse(req.query ?? {});
    // Express 5 exposes req.query as a prototype getter — shadow it on the instance.
    Object.defineProperty(req, 'query', {
      value: { ...req.query, ...parsed },
      writable: true,
      configurable: true,
      enumerable: true,
    });
    next();
  } catch (err) {
    next(err);
  }
};

/** Ensure a fetched row exists, else 404. */
export function mustExist(row, message = 'Not found') {
  if (!row) throw httpError(404, message, 'NOT_FOUND');
  return row;
}
