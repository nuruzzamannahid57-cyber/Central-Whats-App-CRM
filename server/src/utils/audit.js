import { query } from '../db.js';
import logger from './logger.js';

/**
 * Append-only audit trail: who did what to which entity, when, from where.
 * Never throws — auditing must not break the main flow.
 */
export async function audit({ userId = null, action, entityType = null, entityId = null, meta = {}, ip = null }) {
  try {
    await query(
      `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, meta, ip)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [userId, action, entityType, entityId, JSON.stringify(meta ?? {}), ip]
    );
  } catch (err) {
    logger.warn({ err: err.message, action }, 'audit write failed');
  }
}

export default audit;
