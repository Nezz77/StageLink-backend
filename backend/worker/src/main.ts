import { createServer } from 'node:http';
import { DelayedError, Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { readConfig } from '../../shared/config.js';
import { closeResources, databaseMatchesBuild, readiness, resources } from '../../shared/resources.js';
import { consume, dispatchBatch, QUEUE } from '../../shared/outbox.js';
import { publishNotificationChange } from '../../shared/notification-signals.js';
import { createMailer, deliverAuthMail } from '../../shared/auth-mail.js';
import { MediaStore } from '../../shared/media-store.js';
import { processMediaBatch, cleanupMediaBatch } from '../../shared/media-processing.js';
import { processSmsVerifications } from '../../shared/sms-verification.js';
import { processBookingSmsReminders } from '../../shared/booking-sms-reminders.js';
import { processBookingReminders } from '../../shared/booking-reminders.js';
import { processBookingDocuments } from '../../shared/booking-documents.js';
import { processPromotionalSms } from '../../shared/promotional-sms.js';
import { processPromotionalEmail } from '../../shared/campaign-delivery.js';
import { log } from '../../shared/log.js';

async function main() {
  const config = readConfig();
  const deps = resources(config);
  const mailer = createMailer(config);
  const mediaStore = new MediaStore(config);
  let mediaRunning = false, mediaStopping = false;
  async function mediaScan() {
    if (mediaRunning || mediaStopping) return;
    mediaRunning = true;
    try {
      if (!await databaseMatchesBuild(deps.db) || mediaStopping) return;
      await processMediaBatch(deps, mediaStore);
      await cleanupMediaBatch(deps, mediaStore);
      await processBookingDocuments(deps.db, mediaStore);
    } catch {
      log('media.scan_failed', { code: 'MEDIA_RETRY' });
    } finally { mediaRunning = false; }
  }
  const mediaTimer = setInterval(() => void mediaScan(), 1000);
  const publisher = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 1000, commandTimeout: 2000 });
  const subscriber = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null, connectTimeout: 1000 });
  for (const connection of [publisher, subscriber]) connection.on('error', () => {});
  const queue = new Queue(QUEUE, { connection: publisher, defaultJobOptions: {
    attempts: 5, backoff: { type: 'exponential', delay: 500 }, removeOnComplete: true, removeOnFail: true,
  } });
  const worker = new Worker(QUEUE, async (job, token) => {
    if (!await databaseMatchesBuild(deps.db)) {
      await job.moveToDelayed(Date.now() + 2000, token);
      throw new DelayedError();
    }
    const recipients = await consume(deps.db, String(job.data.eventId));
    await publishNotificationChange(publisher, recipients);
  }, { connection: subscriber, concurrency: 4 });
  worker.on('error', () => log('worker.error', { code: 'WORKER_CONNECTION_ERROR' }));
  worker.on('failed', () => log('worker.job_failed', { code: 'RETRY_OR_REDISPATCH' }));
  queue.on('error', () => log('queue.error', { code: 'QUEUE_CONNECTION_ERROR' }));
  let stopping = false;
  let running = false;
  let lastScan = 0;
  let authMailRunning = false;
  let remindersRunning = false;
  async function scanAuthMail() {
    if (stopping || authMailRunning) return;
    authMailRunning = true;
    try { await deliverAuthMail(deps, config, mailer); }
    catch { log('auth_mail.scan_failed', { code: 'AUTH_MAIL_PROCESSING_UNAVAILABLE' }); }
    finally { authMailRunning = false; }
  }
  async function scan() {
    if (running || stopping) return;
    running = true;
    try {
      if (!await databaseMatchesBuild(deps.db) || stopping) return;
      await dispatchBatch(deps.db, queue);
      lastScan = Date.now();
      void scanAuthMail();
    }
    catch { log('outbox.scan_failed', { code: 'DATABASE_OR_QUEUE_UNAVAILABLE' }); }
    finally { running = false; }
  }
  async function scanReminders() {
    if (stopping || remindersRunning) return;
    remindersRunning = true;
    try {
      if (!await databaseMatchesBuild(deps.db) || stopping) return;
      await processBookingReminders(deps.db, config, mailer);
      await processSmsVerifications(deps.db, config);
      await processBookingSmsReminders(deps.db, config);
    }
    catch { log('reminder.scan_failed', { code: 'REMINDER_PROCESSING_UNAVAILABLE' }); }
    finally { remindersRunning = false; }
  }
  let campaignsRunning = false;
  async function scanCampaigns() {
    if (stopping || campaignsRunning) return;
    campaignsRunning = true;
    try {
      if (!await databaseMatchesBuild(deps.db) || stopping) return;
      await processPromotionalEmail(deps.db, config, mailer);
      await processPromotionalSms(deps.db, config);
    }
    catch { log('campaign.scan_failed', { code: 'CAMPAIGN_PROCESSING_UNAVAILABLE' }); }
    finally { campaignsRunning = false; }
  }
  const campaignTimer = setInterval(() => void scanCampaigns(), 3000);
  void scanCampaigns();
  const reminderTimer = setInterval(() => void scanReminders(), 3000);
  void scanReminders();
  const timer = setInterval(() => void scan(), 1000);
  void scan();
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/health/live') { res.end(JSON.stringify({ status: 'alive', service: 'worker' })); return; }
    const verifyStorage = req.url === '/health/ready?verifyStorage=true';
    if (req.url !== '/health/ready' && !verifyStorage) { res.writeHead(404); res.end('{"code":"NOT_FOUND"}'); return; }
    const health = await readiness(deps, verifyStorage ? mediaStore : undefined);
    const active = !stopping && Date.now() - lastScan < 5000 && worker.isRunning() && subscriber.status === 'ready' && publisher.status === 'ready';
    res.writeHead(health.status === 'ready' && active ? 200 : 503);
    res.end(JSON.stringify({ ...health, status: health.status === 'ready' && active ? 'ready' : 'unavailable', dispatcher: active ? 'up' : 'down' }));
  });
  server.listen(config.WORKER_HEALTH_PORT, '0.0.0.0');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    stopping = true; mediaStopping=true; clearInterval(mediaTimer); clearInterval(timer); clearInterval(reminderTimer); clearInterval(campaignTimer); server.close();
    void (async () => {
      while (running || authMailRunning || mediaRunning || remindersRunning || campaignsRunning) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      await worker.close(); await queue.close(); mailer.close(); mediaStore.close();
      await Promise.allSettled([publisher.quit(), subscriber.quit(), closeResources(deps)]);
    })().catch(() => { process.exitCode = 1; });
  });
  log('service.started', { service: 'worker' });
}
main().catch(() => { log('service.start_failed', { service: 'worker', code: 'STARTUP_FAILED' }); process.exitCode = 1; });
