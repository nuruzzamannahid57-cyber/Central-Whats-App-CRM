import http from 'http';
import path from 'path';
import fs from 'fs';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import config from './config.js';
import logger from './utils/logger.js';
import { globalLimiter } from './middleware/rateLimit.js';
import { notFound, errorHandler } from './middleware/errors.js';
import { initQueue, startMemoryWorker } from './queues/index.js';
import { handleFire } from './services/sla.js';
import { initNotifications } from './services/notifications.js';
import { initSockets, initPublisher, closeSockets } from './sockets/index.js';
import { closePool, one, probeDbCandidates } from './db.js';

import authRoutes from './routes/auth.js';
import webhookRoutes from './routes/webhook.js';
import conversationRoutes from './routes/conversations.js';
import escalationRoutes from './routes/escalations.js';
import analyticsRoutes from './routes/analytics.js';
import notificationRoutes from './routes/notifications.js';
import customerRoutes from './routes/customers.js';
import userRoutes from './routes/users.js';
import teamRoutes from './routes/teams.js';
import settingsRoutes from './routes/settings.js';
import templateRoutes from './routes/templates.js';
import tagRoutes from './routes/tags.js';
import auditRoutes from './routes/audit.js';
import mediaRoutes from './routes/media.js';
import bootstrapRoutes from './routes/bootstrap.js';
import slaTickRoutes from './routes/slaTick.js';
import eventsRoutes from './routes/events.js';

export async function createApp() {
  const app = express();

  app.set('trust proxy', 1); // Render puts us behind a proxy
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(
    cors({
      // Token-authenticated API (Bearer in Authorization header — no cookies),
      // so reflecting the request origin is safe and works behind any proxy.
      origin: true,
      credentials: false,
    })
  );

  // Webhook MUST see the raw body for HMAC verification — mount before json.
  app.use('/api/webhook', express.raw({ type: '*/*', limit: '2mb' }), webhookRoutes);

  app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url.endsWith('/healthz') } }));
  app.use(express.json({ limit: '25mb' })); // base64 media uploads
  app.use(express.urlencoded({ extended: true }));
  app.use(globalLimiter);

  app.get(['/healthz', '/api/healthz'], async (req, res) => {
    if (req.query.probe) {
      return res.json({ probe: await probeDbCandidates(config.databaseUrl) });
    }
    let db = 'ok';
    try {
      await one('SELECT 1 AS ok');
    } catch (err) {
      db = err.message;
    }
    res.json({ ok: true, db, queue: config.queueDriver, uptime: process.uptime() });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/internal/sla-tick', slaTickRoutes);
  app.use('/api/events', eventsRoutes);
  app.use('/api/bootstrap', bootstrapRoutes);
  app.use('/api/conversations', conversationRoutes);
  app.use('/api/escalations', escalationRoutes);
  app.use('/api/analytics', analyticsRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api/customers', customerRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/teams', teamRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/templates', templateRoutes);
  app.use('/api/tags', tagRoutes);
  app.use('/api/audit', auditRoutes);
  app.use('/api/media', mediaRoutes);

  // Push/email channel setup is safe to run per-process (serverless too).
  try {
    initNotifications();
  } catch (err) {
    logger.warn({ err: err.message }, 'initNotifications failed (channels disabled)');
  }

  // Optional single-service deploy: serve the built SPA from the API process.
  // On Vercel the platform serves client/dist itself (vercel.json), skip here.
  const clientDist = ['../client/dist', '../../client/dist', './client/dist']
    .map((p) => path.resolve(process.cwd(), p))
    .find((p) => fs.existsSync(path.join(p, 'index.html')));
  if (clientDist && !config.serverless) {
    app.use(express.static(clientDist));
    // SPA fallback (HTML5 history) for non-API GETs — must run before notFound.
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next();
      res.sendFile(path.join(clientDist, 'index.html'), (err) => err && next());
    });
  }

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

async function main() {
  const app = await createApp();
  const server = http.createServer(app);

  // Real-time layer + cross-process event bridge (Redis pub/sub when configured)
  initSockets(server);
  initPublisher();

  // Delayed-job driver (BullMQ in production, in-process for QUEUE_DRIVER=memory)
  await initQueue(handleFire);
  if (config.queueDriver === 'memory') startMemoryWorker();

  initNotifications();

  server.listen(config.port, '0.0.0.0', () => {
    logger.info(
      { port: config.port, env: config.env, queue: config.queueDriver },
      `WhatsApp CRM API listening on :${config.port}`
    );
  });

  const shutdown = async (signal) => {
    logger.info({ signal }, 'shutting down');
    server.close();
    await closeSockets();
    const { closeQueue } = await import('./queues/index.js');
    await closeQueue();
    await closePool();
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

// Only auto-start when executed directly (tests import createApp instead).
const isMain = process.argv[1] && process.argv[1].endsWith('src/index.js');
if (isMain) {
  main().catch((err) => {
    logger.error({ err: err.message, stack: err.stack }, 'failed to start');
    process.exit(1);
  });
}
