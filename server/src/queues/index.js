import config from '../config.js';
import logger from '../utils/logger.js';

/**
 * Delayed-job driver abstraction used by the SLA engine.
 *   bullmq — production (Redis-backed, survives restarts, runs in `worker.js`)
 *   memory — dev/tests without Redis (in-process setTimeout, same interface)
 *
 * Interface:
 *   await initQueue(onFire)          – create producer (+ in-process consumer for memory)
 *   await scheduleFire(timerId, ms)  – schedule/replace the fire job, returns jobId
 *   await cancelFire(jobId)          – remove a scheduled job (best effort)
 *   await closeQueue()
 */

let driver = null;
let queue = null;
let worker = null;
let handler = null;
const memoryTimers = new Map(); // jobId -> timeout

const jobName = 'sla-fire';

export async function initQueue(onFire) {
  handler = onFire;
  if (config.queueDriver === 'bullmq') {
    const { Queue } = await import('bullmq');
    const connection = { url: config.redisUrl };
    queue = new Queue('sla', {
      connection,
      defaultJobOptions: {
        removeOnComplete: { age: 3600, count: 1000 },
        removeOnFail: { age: 86_400 * 7 },
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
      },
    });
    driver = 'bullmq';
    logger.info('SLA queue: bullmq driver ready');
    return driver;
  }

  // memory driver — consumer runs in-process (started by index.js / tests)
  driver = 'memory';
  logger.info('SLA queue: memory driver ready (in-process)');
  return driver;
}

export function getDriver() {
  return driver;
}

export async function scheduleFire(timerId, delayMs) {
  const jobId = `sla-fire-${timerId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const delay = Math.max(0, Math.round(delayMs));

  if (driver === 'bullmq') {
    await queue.add(jobName, { timerId }, { jobId, delay });
    return jobId;
  }

  const timeout = setTimeout(() => {
    memoryTimers.delete(jobId);
    Promise.resolve(handler?.(timerId)).catch((err) =>
      logger.error({ err: err.message, timerId }, 'memory sla fire failed')
    );
  }, delay);
  // Don't keep the process alive just for a demo timer
  if (typeof timeout.unref === 'function') timeout.unref();
  memoryTimers.set(jobId, timeout);
  return jobId;
}

export async function cancelFire(jobId) {
  if (!jobId) return;
  if (driver === 'bullmq') {
    try {
      const job = await queue.getJob(jobId);
      if (job) await job.remove();
    } catch (err) {
      logger.debug({ err: err.message, jobId }, 'cancelFire: job already gone');
    }
    return;
  }
  const timeout = memoryTimers.get(jobId);
  if (timeout) {
    clearTimeout(timeout);
    memoryTimers.delete(jobId);
  }
}

/** Start the in-process consumer (memory driver only). */
export function startMemoryWorker() {
  if (driver !== 'memory' || worker) return;
  worker = { started: true };
  logger.info('SLA in-process worker started');
}

export async function closeQueue() {
  for (const t of memoryTimers.values()) clearTimeout(t);
  memoryTimers.clear();
  if (queue) {
    await queue.close();
    queue = null;
  }
  worker = null;
}
