import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Db } from '../db/db.service.js';
import { Queues } from '../queue/queue.module.js';
import { Bus } from '../realtime/realtime.module.js';
import { roomsForConversation } from '../realtime/bus.js';
import { loadConversation, loadMessage } from '../conversations/queries.js';
import { normalizePhone, waIdVariants } from '../contacts/phone.js';
import { previewOf } from '../inbound/inbound.service.js';
import { prepareTemplateSend, TemplateParamError } from '../templates/template-rules.js';
import type { ApiKeyContext } from './api-key.guard.js';

export interface NotificationInput {
  phone: string;
  name?: string;
  template: string;
  language?: string;
  header: string[];
  body: string[];
  whatsappNumberId?: string;
  department?: string;
  idempotencyKey?: string;
  metadata: Record<string, unknown>;
}

const STATUS_SELECT = `
  SELECT n.id, n.idempotency_key, n.phone, n.template_name AS template, n.conversation_id, n.metadata, n.created_at,
         m.status, m.wamid, m.error_code, m.error_detail, m.sent_at, m.delivered_at, m.read_at, c.number AS protocol,
         k.name AS api_key_name
    FROM notifications n
    LEFT JOIN messages m ON m.id = n.message_id
    LEFT JOIN conversations c ON c.id = n.conversation_id
    JOIN api_keys k ON k.id = n.api_key_id`;

/** Formato público e estável (contrato com os sistemas externos). */
function present(r: any) {
  if (!r) return r;
  return {
    id: r.id, idempotencyKey: r.idempotency_key, phone: r.phone, template: r.template,
    status: r.status ?? 'queued',
    error: r.status === 'failed' ? { code: r.error_code, message: r.error_detail } : null,
    conversationId: r.conversation_id, protocol: r.protocol, metadata: r.metadata,
    createdAt: r.created_at, sentAt: r.sent_at, deliveredAt: r.delivered_at, readAt: r.read_at,
  };
}

@Injectable()
export class NotificationsService {
  constructor(private db: Db, private queues: Queues, private bus: Bus) {}

  async send(key: ApiKeyContext, input: NotificationInput) {
    if (input.idempotencyKey) {
      const prev = await this.db.one(`${STATUS_SELECT} WHERE n.api_key_id = $1 AND n.idempotency_key = $2`, [key.id, input.idempotencyKey]);
      if (prev) return { created: false, notification: present(prev) };
    }
    const waId = normalizePhone(input.phone);
    if (!waId) throw new BadRequestException({ message: 'Telefone inválido', code: 'INVALID_PHONE' });

    const number = await this.db.one<{ id: string; waba_id: string; default_department_id: string | null }>(
      `SELECT id, waba_id, default_department_id FROM whatsapp_numbers
        WHERE is_active AND ($1::uuid IS NULL OR id = $1) ORDER BY created_at LIMIT 1`, [input.whatsappNumberId ?? null]);
    if (!number) throw new BadRequestException({ message: 'Número de WhatsApp não encontrado', code: 'NUMBER_NOT_FOUND' });

    const t = await this.db.one<{ id: string; name: string; language: string; status: string; category: string; components: any[] }>(
      `SELECT id, name, language, status, category, components FROM templates
        WHERE waba_id = $1 AND name = $2 AND ($3::text IS NULL OR language = $3)
        ORDER BY (language = 'pt_BR') DESC LIMIT 1`, [number.waba_id, input.template, input.language ?? null]);
    if (!t) throw new NotFoundException({ message: `Template "${input.template}" não encontrado`, code: 'TEMPLATE_NOT_FOUND' });
    if (t.status !== 'APPROVED') {
      throw new ConflictException({ message: `Template "${t.name}" não está aprovado (status: ${t.status})`, code: 'TEMPLATE_NOT_APPROVED' });
    }
    let prepared: ReturnType<typeof prepareTemplateSend>;
    try {
      prepared = prepareTemplateSend(t, input.header, input.body);
    } catch (e) {
      if (e instanceof TemplateParamError) throw new BadRequestException({ message: e.message, code: 'INVALID_VARIABLES' });
      throw e;
    }

    let departmentId = number.default_department_id;
    if (input.department) {
      const d = await this.db.one<{ id: string }>('SELECT id FROM departments WHERE lower(name) = lower($1) AND is_active', [input.department]);
      if (!d) throw new BadRequestException({ message: `Departamento "${input.department}" não encontrado`, code: 'DEPARTMENT_NOT_FOUND' });
      departmentId = d.id;
    }

    const result = await this.db.tx(async (tx) => {
      // trava por chave de idempotência: duas chamadas simultâneas iguais não enviam duas vezes
      if (input.idempotencyKey) {
        await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`notif:${key.id}:${input.idempotencyKey}`]);
        const dup = (await tx.query('SELECT id FROM notifications WHERE api_key_id = $1 AND idempotency_key = $2',
          [key.id, input.idempotencyKey])).rows[0];
        if (dup) return { duplicateId: dup.id as string };
      }
      let contact = (await tx.query(
        `SELECT id, opt_out_at, is_blocked FROM contacts WHERE wa_id = ANY($1) ORDER BY (wa_id = $2) DESC LIMIT 1`,
        [waIdVariants(waId), waId])).rows[0];
      if (!contact) {
        contact = (await tx.query(`INSERT INTO contacts (wa_id, phone_e164, name) VALUES ($1, '+' || $1, $2)
                                   RETURNING id, opt_out_at, is_blocked`, [waId, input.name?.trim() || null])).rows[0];
      } else if (input.name?.trim()) {
        await tx.query('UPDATE contacts SET name = coalesce(name, $2) WHERE id = $1', [contact.id, input.name.trim()]);
      }
      if (contact.is_blocked) throw new ConflictException({ message: 'Contato bloqueado', code: 'CONTACT_BLOCKED' });
      if (t.category === 'MARKETING' && contact.opt_out_at) {
        throw new ConflictException({ message: 'Contato pediu para não receber marketing', code: 'CONTACT_OPTED_OUT' });
      }

      // usa a conversa aberta do cliente; senão abre uma "aguardando cliente", sem dono.
      // Se o cliente responder, ela entra na fila normal do departamento.
      let conv = (await tx.query(
        `SELECT id FROM conversations WHERE contact_id = $1 AND whatsapp_number_id = $2 AND status <> 'resolved' FOR UPDATE`,
        [contact.id, number.id])).rows[0];
      if (!conv) {
        conv = (await tx.query(
          `INSERT INTO conversations (contact_id, whatsapp_number_id, department_id, status) VALUES ($1, $2, $3, 'pending') RETURNING id`,
          [contact.id, number.id, departmentId])).rows[0];
        await tx.query(`INSERT INTO conversation_events (conversation_id, kind, data) VALUES ($1, 'created', $2)`,
          [conv.id, { source: 'api', api_key: key.name }]);
      }
      const msg = (await tx.query(
        `INSERT INTO messages (conversation_id, direction, sender_type, type, body, payload, template_id, status)
         VALUES ($1, 'outbound', 'system', 'template', $2, $3, $4, 'queued') RETURNING id`,
        [conv.id, prepared.rendered, { ...prepared.payload, source: { api_key: key.name } }, t.id])).rows[0];
      await tx.query(`UPDATE conversations SET last_message_at = now(), last_message_preview = $2 WHERE id = $1`,
        [conv.id, previewOf('template', prepared.rendered)]);
      const n = (await tx.query(
        `INSERT INTO notifications (api_key_id, idempotency_key, phone, template_id, template_name, conversation_id, message_id, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [key.id, input.idempotencyKey ?? null, waId, t.id, t.name, conv.id, msg.id, input.metadata])).rows[0];
      return { id: n.id as string, conversationId: conv.id as string, messageId: msg.id as string };
    });

    if ('duplicateId' in result) {
      return { created: false, notification: await this.get(key, result.duplicateId!) };
    }
    await this.queues.outbound.add('send', { kind: 'send', messageId: result.messageId }, { jobId: `send-${result.messageId}` });
    const card = await loadConversation(this.db.pool, result.conversationId);
    const rooms = roomsForConversation(card!);
    await this.bus.publish({ event: 'message.created', rooms, data: await loadMessage(this.db.pool, result.messageId) });
    await this.bus.publish({ event: 'conversation.updated', rooms, data: card });
    return { created: true, notification: await this.get(key, result.id) };
  }

  async get(key: ApiKeyContext | null, id: string) {
    const r = await this.db.one(`${STATUS_SELECT} WHERE n.id = $1 ${key ? 'AND n.api_key_id = $2' : ''}`, key ? [id, key.id] : [id]);
    if (!r) throw new NotFoundException({ message: 'Notificação não encontrada', code: 'NOT_FOUND' });
    return present(r);
  }

  /** Últimas notificações (tela de administração). */
  async recent(limit = 50) {
    const rows = await this.db.many(`${STATUS_SELECT} ORDER BY n.created_at DESC LIMIT $1`, [limit]);
    return rows.map((r) => ({ ...present(r), apiKeyName: r.api_key_name }));
  }
}
