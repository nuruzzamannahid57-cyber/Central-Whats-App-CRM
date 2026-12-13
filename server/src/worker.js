import config from './config.js';
import logger from './utils/logger.js';
import { initQueue } from './queues/index.js';
import { handleFire } from './services/sla.js';
import { initNotifications } from './services/notifications.js';
import { initPublisher, closeSockets } from './sockets/index.js';
import { closePool } from './db.js';

/**
 * Standalone worker process (Render "worker" service).
 * Consumes SLA delayed jobs from BullMQ: L1 → admin, L2 → super admin.
 */
async function main() {
  if (config.queueDriver !== 'bullmq') {
    logger.warn(
      'QUEUE_DRIVER=memory — the standalone worker has nothing to consume; SLA runs in-process with the API. ' +
        'Set QUEUE_DRIVER=bullmq + REDIS_URL for production.'
    );
  }

  initPublisher(); // publish escalation events to the API over Redis
  initNotifications();
  await initQueue(handleFire);

  const { Worker } = await import('bullmq');
  const worker = new Worker(
    'sla',
    async (job) => {
      if (job.name !== 'sla-fire') return;
      logger.info({ timerId: job.data.timerId, attempt: job.attemptsMade + 1 }, 'sla fire');
      return handleFire(job.data.timerId);
    },
    { connection: { url: config.redisUrl }, concurrency: 5 }
  );

  worker.on('failed', (job, err) => logger.error({ err: err.message, jobId: job?.id }, 'sla job failed'));
  worker.on('error', (err) => logger.error({ err: err.message }, 'worker error'));

  logger.info('SLA worker started (bullmq)');

  const shutdown = async (signal) => {
    logger.info({ signal }, 'worker shutting down');
    await worker.close();
    await closeSockets();
    await closePool();
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error({ err: err.message, stack: err.stack }, 'worker failed to start');
  process.exit(1);
});
