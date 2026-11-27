import 'reflect-metadata';
import { UnrecoverableError, Worker } from 'bullmq';
import { config } from './config.js';
import { Db } from './db/db.service.js';
import { EventBus } from './realtime/bus.js';
import { InboundService } from './inbound/inbound.service.js';
import { OutboundService, PermanentSendError } from './outbound/outbound.service.js';
import { MediaDownloadService, PermanentMediaError } from './media/media-download.service.js';
import { MetaClients } from './meta/meta-clients.js';
import { storage } from './media/storage.js';
import { TemplatesService } from './templates/templates.service.js';
import { Assigner } from './routing/assigner.js';
import { createQueues, webhookJobId, QUEUE_ASSIGN, QUEUE_INBOUND, QUEUE_MEDIA, requestAssign, type AssignJob, QUEUE_OUTBOUND, redisConnection, type InboundJob, type MediaJob, type OutboundJob } from './queue/queues.js';

const log = {
  log: (m: string) => console.log(`[worker] ${m}`),
  warn: (m: string) => console.warn(`[worker] ${m}`),
  error: (m: string) => console.error(`[worker] ${m}`),
};

export async function startWorker() {
  config(); // falha cedo se o .env estiver incompleto
  const db = new Db();
  const bus = new EventBus();
  const queues = createQueues();
  const clients = new MetaClients(db);
  const store = storage();
  const inbound = new InboundService(db, bus, queues.media, queues.outbound, queues.assign, log);
  const assigner = new Assigner(db, bus);
  const outbound = new OutboundService(db, bus, clients, store);
  const media = new MediaDownloadService(db, bus, clients, store);
  const connection = redisConnection();

  const inboundWorker = new Worker<InboundJob>(QUEUE_INBOUND, async (job) => {
    await inbound.processWebhook(job.data.webhookId);
  }, { connection, concurrency: 8 });

  // concorrência baixa no envio: respeita limites de vazão por número da Meta
  const outboundWorker = new Worker<OutboundJob>(QUEUE_OUTBOUND, async (job) => {
    const data = job.data;
    if (data.kind === 'send') {
      const last = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      try {
        await outbound.send(data.messageId, last);
      } catch (e) {
        if (e instanceof PermanentSendError) throw new UnrecoverableError(e.message);
        throw e;
      }
    } else if (data.kind === 'mark-read') {
      await outbound.markRead(data.whatsappNumberId, data.wamid).catch((e) => log.warn(`mark-read: ${e.message}`));
    }
  }, { connection, concurrency: 4, limiter: { max: 60, duration: 1000 } });

  const mediaWorker = new Worker<MediaJob>(QUEUE_MEDIA, async (job) => {
    const last = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    try {
      await media.download(job.data.messageId, last);
    } catch (e) {
      if (e instanceof PermanentMediaError) throw new UnrecoverableError(e.message);
      throw e;
    }
  }, { connection, concurrency: 4 });

  const assignWorker = new Worker<AssignJob>(QUEUE_ASSIGN, async (job) => {
    const n = await assigner.assignDepartment(job.data.departmentId);
    if (n) log.log(`distribuídas ${n} conversa(s)`);
  }, { connection, concurrency: 2 });

  // rede de segurança: redistribui periodicamente (atendente que ficou livre, worker reiniciado…)
  const assignSweep = setInterval(async () => {
    try {
      const depts = await db.many<{ id: string }>(`SELECT id FROM departments WHERE auto_assign AND is_active`);
      for (const d of depts) await requestAssign(queues.assign, d.id);
    } catch (e) { log.warn(`varredura de distribuição: ${(e as Error).message}`); }
  }, Number(process.env.ASSIGN_SWEEP_MS ?? 20_000));

  for (const w of [inboundWorker, outboundWorker, mediaWorker, assignWorker]) {
    w.on('failed', (job, err) => log.warn(`${w.name} job ${job?.id} falhou (tentativa ${job?.attemptsMade}): ${err.message}`));
    w.on('error', (err) => log.error(`${w.name}: ${err.message}`));
  }

  // Varredura: webhooks gravados mas nunca enfileirados (ex.: Redis fora do ar no momento do POST)
  const sweep = setInterval(async () => {
    try {
      const rows = await db.many<{ id: string; received_at: Date }>(
        `SELECT id, received_at FROM webhook_inbox WHERE processed_at IS NULL AND attempts = 0
           AND received_at < now() - interval '2 minutes' ORDER BY id LIMIT 500`);
      for (const r of rows) await queues.inbound.add('webhook', { webhookId: String(r.id) }, { jobId: webhookJobId(r) });
    } catch (e) {
      log.warn(`varredura: ${(e as Error).message}`);
    }
  }, 60_000);

  // Templates: o webhook avisa mudanças de status, mas sincronizamos de tempos em tempos
  // para pegar os criados direto no Gerenciador do WhatsApp e corrigir eventos perdidos.
  const templates = new TemplatesService(db, clients);
  const syncTemplates = () => templates.sync().catch((e) => log.warn(`sync de templates: ${(e as Error).message}`));
  const templateTimer = process.env.NODE_ENV === 'test' || config().DEMO_MODE ? undefined : setInterval(syncTemplates, 30 * 60_000);
  if (templateTimer) setTimeout(syncTemplates, 10_000);

  log.log('worker iniciado');

  return async function stop() {
    clearInterval(sweep);
    clearInterval(assignSweep);
    if (templateTimer) clearInterval(templateTimer);
    await Promise.all([inboundWorker.close(), outboundWorker.close(), mediaWorker.close(), assignWorker.close()]);
    await Promise.all([queues.inbound.close(), queues.outbound.close(), queues.media.close(), queues.assign.close()]);
    await bus.close();
    await db.pool.end();
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const stop = await startWorker();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, async () => { await stop(); process.exit(0); });
  }
}
