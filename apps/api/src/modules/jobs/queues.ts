import { Queue, Worker, type Job } from 'bullmq';
import Redis from 'ioredis';
import { appConfig } from '../../../../../packages/config/index.ts';
import { logStructured } from '../../core/logger.ts';

export const QUEUE_NAMES = {
  ORDER_EXPIRY: 'rdm-order-expiry',
  FILE_SCAN: 'rdm-file-scan',
  NOTIFICATIONS: 'rdm-notifications',
  PAYMENT_RECONCILIATION: 'rdm-payment-reconciliation',
  PAYOUT_SCHEDULE: 'rdm-payout-schedule',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

let bullConnection: Redis | null = null;
const queues = new Map<QueueName, Queue>();
const workers: Worker[] = [];
let workersStarted = false;

export function isQueueConfigured(): boolean {
  return Boolean(appConfig.redisUrl.trim());
}

function getBullConnection(): Redis | null {
  if (!isQueueConfigured()) return null;
  if (!bullConnection) {
    bullConnection = new Redis(appConfig.redisUrl, {
      ...(process.env['REDIS_PASSWORD'] ? { password: process.env['REDIS_PASSWORD'] } : {}),
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      lazyConnect: true,
    });
    bullConnection.on('error', (err) => {
      logStructured('warn', 'jobs.redis_error', { message: err.message });
    });
  }
  return bullConnection;
}

export function getOrCreateQueue(name: QueueName): Queue | null {
  const connection = getBullConnection();
  if (!connection) return null;

  let queue = queues.get(name);
  if (!queue) {
    queue = new Queue(name, {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 5000,
        },
        removeOnComplete: { count: 200 },
        removeOnFail: { count: 500 }, // Retained as inspectable DLQ
      },
    });
    queues.set(name, queue);
  }
  return queue;
}

export async function enqueueJob<T extends Record<string, unknown>>(
  queueName: QueueName,
  jobName: string,
  payload: T,
  options?: { jobId?: string; delayMs?: number },
): Promise<{ enqueued: boolean; queue: QueueName; jobId?: string; reason?: string }> {
  const queue = getOrCreateQueue(queueName);
  if (!queue) {
    return {
      enqueued: false,
      queue: queueName,
      reason: 'REDIS_URL تنظیم نشده است؛ صف BullMQ در دسترس نیست.',
    };
  }

  try {
    const job = await queue.add(jobName, payload, {
      ...(options?.jobId ? { jobId: options.jobId } : {}),
      ...(options?.delayMs ? { delay: options.delayMs } : {}),
    });
    return { enqueued: true, queue: queueName, jobId: job.id };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logStructured('error', 'jobs.enqueue_failed', { queueName, jobName, error: message });
    return { enqueued: false, queue: queueName, reason: message };
  }
}

export interface JobHandlers {
  onOrderExpiry?: (data: { orderId?: number }) => Promise<unknown>;
  onFileScan?: (data: { assetId: number }) => Promise<unknown>;
  onNotification?: (data: {
    userId: number;
    eventType: string;
    title: string;
    body: string;
    category?: 'order' | 'seller' | 'security';
    metadata?: Record<string, unknown>;
  }) => Promise<unknown>;
  onPaymentReconciliation?: (data: { staleMinutes?: number }) => Promise<unknown>;
}

export async function startBullWorkers(handlers: JobHandlers): Promise<{ started: boolean; count: number }> {
  if (!isQueueConfigured() || workersStarted) {
    return { started: workersStarted, count: workers.length };
  }

  const connection = getBullConnection();
  if (!connection) return { started: false, count: 0 };

  workersStarted = true;

  const attachWorker = (queueName: QueueName, processor: (job: Job) => Promise<unknown>) => {
    const worker = new Worker(queueName, processor, {
      connection,
      concurrency: 3,
    });
    worker.on('failed', (job, err) => {
      logStructured('error', 'jobs.worker_failed', {
        queue: queueName,
        jobId: job?.id,
        jobName: job?.name,
        attemptsMade: job?.attemptsMade,
        error: err.message,
      });
    });
    workers.push(worker);
  };

  if (handlers.onOrderExpiry) {
    attachWorker(QUEUE_NAMES.ORDER_EXPIRY, (job) => handlers.onOrderExpiry!(job.data as { orderId?: number }));
  }
  if (handlers.onFileScan) {
    attachWorker(QUEUE_NAMES.FILE_SCAN, (job) => handlers.onFileScan!(job.data as { assetId: number }));
  }
  if (handlers.onNotification) {
    attachWorker(QUEUE_NAMES.NOTIFICATIONS, (job) =>
      handlers.onNotification!(
        job.data as {
          userId: number;
          eventType: string;
          title: string;
          body: string;
          category?: 'order' | 'seller' | 'security';
          metadata?: Record<string, unknown>;
        },
      ),
    );
  }
  if (handlers.onPaymentReconciliation) {
    attachWorker(QUEUE_NAMES.PAYMENT_RECONCILIATION, (job) =>
      handlers.onPaymentReconciliation!(job.data as { staleMinutes?: number }),
    );
  }

  logStructured('info', 'jobs.workers_started', { workerCount: workers.length });
  return { started: true, count: workers.length };
}

export async function getQueuesStatus(): Promise<{
  configured: boolean;
  workersRunning: number;
  queues: Record<string, { waiting: number; active: number; failed: number; delayed: number }>;
}> {
  if (!isQueueConfigured()) {
    return {
      configured: false,
      workersRunning: 0,
      queues: {},
    };
  }

  const stats: Record<string, { waiting: number; active: number; failed: number; delayed: number }> = {};
  for (const name of Object.values(QUEUE_NAMES)) {
    const queue = getOrCreateQueue(name);
    if (!queue) continue;
    try {
      const counts = await queue.getJobCounts('waiting', 'active', 'failed', 'delayed');
      stats[name] = {
        waiting: counts['waiting'] || 0,
        active: counts['active'] || 0,
        failed: counts['failed'] || 0,
        delayed: counts['delayed'] || 0,
      };
    } catch {
      stats[name] = { waiting: 0, active: 0, failed: 0, delayed: 0 };
    }
  }

  return {
    configured: true,
    workersRunning: workers.length,
    queues: stats,
  };
}
