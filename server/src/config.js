import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';

// Load .env from the nearest ancestor directory (works from repo root or server/)
function loadEnv() {
  let dir = process.cwd();
  for (;;) {
    const candidate = path.join(dir, '.env');
    if (fs.existsSync(candidate)) {
      dotenv.config({ path: candidate });
      return;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}
loadEnv();

const env = process.env.NODE_ENV || 'development';
const isProd = env === 'production';

function required(name, fallback) {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') {
    if (isProd) throw new Error(`Missing required env var: ${name}`);
    return fallback;
  }
  return v;
}

function bool(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}

function int(name, fallback) {
  const v = parseInt(process.env[name], 10);
  return Number.isFinite(v) ? v : fallback;
}

const jwtSecret = required('JWT_SECRET', 'dev-access-secret-change-me-0123456789abcdef');
const refreshSecret = required('JWT_REFRESH_SECRET', 'dev-refresh-secret-change-me-0123456789abcdef');
if (isProd && (jwtSecret.length < 32 || refreshSecret.length < 32)) {
  throw new Error('JWT_SECRET and JWT_REFRESH_SECRET must be at least 32 characters in production');
}

// cron — serverless (Vercel): sla_timers.deadline_at is the source of truth,
//   fired by the /api/internal/sla-tick endpoint (Vercel cron + request piggyback).
const queueDriver = (
  process.env.QUEUE_DRIVER ||
  (process.env.VERCEL ? 'cron' : process.env.REDIS_URL ? 'bullmq' : 'memory')
).toLowerCase();
if (!['bullmq', 'memory', 'cron'].includes(queueDriver)) {
  throw new Error(`QUEUE_DRIVER must be bullmq, memory or cron, got: ${queueDriver}`);
}

const mediaBackend = (process.env.MEDIA_BACKEND || (process.env.VERCEL ? 'db' : 'disk')).toLowerCase();
if (!['disk', 'db'].includes(mediaBackend)) {
  throw new Error(`MEDIA_BACKEND must be disk or db, got: ${mediaBackend}`);
}

export const config = {
  env,
  isProd,
  port: int('PORT', 4000),
  baseUrl: process.env.BASE_URL || `http://localhost:${int('PORT', 4000)}`,
  clientOrigins: (process.env.CLIENT_ORIGIN || 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  databaseUrl: required('DATABASE_URL', 'postgres://crm:crm@localhost:5432/whatsapp_crm'),
  redisUrl: process.env.REDIS_URL || (queueDriver === 'bullmq' ? 'redis://localhost:6379' : ''),
  queueDriver,
  poolMax: int('PG_POOL_MAX', 10),

  // Serverless (Vercel) markers
  serverless: !!process.env.VERCEL,
  cronSecret: process.env.CRON_SECRET || '',
  mediaBackend,

  jwt: {
    secret: jwtSecret,
    refreshSecret,
    accessTtl: process.env.JWT_ACCESS_TTL || '15m',
    refreshTtlDays: int('JWT_REFRESH_TTL_DAYS', 7),
  },

  wa: {
    phoneNumberId: process.env.WA_PHONE_NUMBER_ID || '',
    token: process.env.WA_TOKEN || '',
    verifyToken: process.env.WA_VERIFY_TOKEN || 'change-me-verify-token',
    appSecret: process.env.WA_APP_SECRET || '',
    graphVersion: process.env.WA_GRAPH_VERSION || 'v21.0',
  },

  mediaDir: process.env.MEDIA_DIR || './media',
  encryptionKey: process.env.ENCRYPTION_KEY || '0'.repeat(64),

  vapid: {
    publicKey: process.env.VAPID_PUBLIC_KEY || '',
    privateKey: process.env.VAPID_PRIVATE_KEY || '',
    subject: process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
  },
  smtpUrl: process.env.SMTP_URL || '',
  telegramToken: process.env.TELEGRAM_BOT_TOKEN || '',
  alertPhoneNumber: process.env.ALERT_PHONE_NUMBER || '',
};

export default config;
