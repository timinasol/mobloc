import { Queue, type ConnectionOptions } from 'bullmq';
import { config } from '../config.js';

export const QUEUE_INBOUND = 'wa-inbound';   // processa webhooks da Meta
export const QUEUE_OUTBOUND = 'wa-outbound'; // envia mensagens para a Meta
export const QUEUE_MEDIA = 'wa-media';       // baixa mídias recebidas
export const QUEUE_ASSIGN = 'assign';        // distribui a fila dos departamentos

export interface InboundJob { webhookId: string }
export interface MediaJob { messageId: string }
export interface AssignJob { departmentId: string }
export type OutboundJob =
  | { kind: 'send'; messageId: string }
  | { kind: 'mark-read'; whatsappNumberId: string; wamid: string };

export function redisConnection(): ConnectionOptions {
  const url = new URL(config().REDIS_URL);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username || undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0,
    maxRetriesPerRequest: null,
  };
}

export const defaultJobOptions = {
  attempts: 6,
  backoff: { type: 'exponential' as const, delay: 2000 },
  removeOnComplete: { age: 3600, count: 5000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

export function createQueues() {
  const connection = redisConnection();
  return {
    inbound: new Queue<InboundJob>(QUEUE_INBOUND, { connection, defaultJobOptions }),
    outbound: new Queue<OutboundJob>(QUEUE_OUTBOUND, { connection, defaultJobOptions }),
    media: new Queue<MediaJob>(QUEUE_MEDIA, { connection, defaultJobOptions }),
    assign: new Queue<AssignJob>(QUEUE_ASSIGN, { connection, defaultJobOptions: { attempts: 3, removeOnComplete: true, removeOnFail: 100 } }),
  };
}

/** Pede redistribuição; o jobId evita empilhar pedidos repetidos enquanto um já espera. */
export async function requestAssign(queue: Queue<AssignJob>, departmentId: string | null | undefined) {
  if (departmentId) await queue.add('assign', { departmentId }, { jobId: `assign-${departmentId}` });
}

/**
 * Id da tarefa de um webhook. Inclui o instante do recebimento porque a numeração da tabela pode
 * recomeçar (backup restaurado, demonstração reiniciada) enquanto a fila ainda lembra ids antigos;
 * com o mesmo id, a fila descartaria o webhook novo como duplicado.
 */
export function webhookJobId(row: { id: string | number; received_at: Date }): string {
  return `wh-${row.id}-${new Date(row.received_at).getTime()}`;
}
