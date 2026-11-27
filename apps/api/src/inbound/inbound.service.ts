import type pg from 'pg';
import type { Queue } from 'bullmq';
import type { Db } from '../db/db.service.js';
import { requestAssign, type AssignJob, type MediaJob, type OutboundJob } from '../queue/queues.js';
import { isOpen } from '../routing/business-hours.js';
import { MEDIA_TYPES } from '../media/rules.js';
import { waIdVariants } from '../contacts/phone.js';
import type { EventBus } from '../realtime/bus.js';
import { roomsForConversation } from '../realtime/bus.js';
import { loadConversation, loadMessage } from '../conversations/queries.js';

type Logger = { log: (m: string) => void; warn: (m: string) => void };

const STATUS_RANK: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3, failed: 4 };

/** Converte uma mensagem do webhook para (type, body) do nosso modelo. */
export function mapInbound(msg: any): { type: string; body: string | null } {
  switch (msg.type) {
    case 'text': return { type: 'text', body: msg.text?.body ?? '' };
    case 'image': case 'video': case 'document': case 'audio': case 'sticker':
      return { type: msg.type, body: msg[msg.type]?.caption ?? msg.document?.filename ?? null };
    case 'location': {
      const l = msg.location ?? {};
      return { type: 'location', body: [l.name, l.address].filter(Boolean).join(' — ') || `${l.latitude},${l.longitude}` };
    }
    case 'interactive': {
      const i = msg.interactive ?? {};
      return { type: 'interactive', body: i.button_reply?.title ?? i.list_reply?.title ?? i.nfm_reply?.body ?? null };
    }
    case 'button': return { type: 'button', body: msg.button?.text ?? null };
    case 'reaction': return { type: 'reaction', body: msg.reaction?.emoji ?? null };
    case 'contacts':
      return { type: 'contacts', body: (msg.contacts ?? []).map((c: any) => c.name?.formatted_name).filter(Boolean).join(', ') || null };
    default: return { type: 'unsupported', body: null };
  }
}

const PREVIEW: Record<string, string> = {
  image: '📷 Imagem', video: '🎥 Vídeo', audio: '🎤 Áudio', document: '📄 Documento', sticker: 'Figurinha',
  location: '📍 Localização', template: '📋 Template', contacts: '👤 Contato', unsupported: 'Mensagem não suportada',
};

export function previewOf(type: string, body: string | null): string {
  const text = body?.trim() ? body.trim() : PREVIEW[type] ?? '';
  return text.length > 140 ? text.slice(0, 139) + '…' : text;
}

export class InboundService {
  constructor(
    private readonly db: Db,
    private readonly bus: EventBus,
    private readonly mediaQueue: Queue<MediaJob>,
    private readonly outboundQueue: Queue<OutboundJob>,
    private readonly assignQueue: Queue<AssignJob>,
    private readonly log: Logger,
  ) {}

  async processWebhook(webhookId: string): Promise<void> {
    const row = await this.db.one<{ payload: any; processed_at: Date | null }>(
      'SELECT payload, processed_at FROM webhook_inbox WHERE id = $1', [webhookId]);
    if (!row || row.processed_at) return;
    try {
      for (const entry of row.payload?.entry ?? []) {
        for (const change of entry.changes ?? []) {
          if (change.field === 'messages') await this.processValue(change.value ?? {});
          else if (change.field === 'message_template_status_update') await this.templateStatus(change.value ?? {});
          else if (change.field === 'template_category_update') await this.templateCategory(change.value ?? {});
        }
      }
      await this.db.pool.query(
        'UPDATE webhook_inbox SET processed_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = $1', [webhookId]);
    } catch (e) {
      await this.db.pool.query('UPDATE webhook_inbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1',
        [webhookId, (e as Error).message]);
      throw e;
    }
  }

  private async processValue(value: any) {
    const phoneNumberId = value.metadata?.phone_number_id;
    const number = await this.db.one<{ id: string; default_department_id: string | null }>(
      'SELECT id, default_department_id FROM whatsapp_numbers WHERE phone_number_id = $1 AND is_active', [phoneNumberId]);
    if (!number) {
      this.log.warn(`webhook para phone_number_id desconhecido: ${phoneNumberId}`);
      return;
    }
    const profiles = new Map<string, string>();
    for (const c of value.contacts ?? []) if (c.wa_id) profiles.set(c.wa_id, c.profile?.name);

    for (const msg of value.messages ?? []) await this.handleMessage(number, msg, profiles.get(msg.from));
    for (const st of value.statuses ?? []) await this.handleStatus(st);
  }

  private async handleMessage(number: { id: string; default_department_id: string | null }, msg: any, profileName?: string) {
    const ts = new Date(Number(msg.timestamp) * 1000);
    const { type, body } = mapInbound(msg);

    const result = await this.db.tx(async (tx) => {
      const contact = await upsertInboundContact(tx, msg.from, profileName ?? null, ts);
      if (contact.is_blocked) return null;

      const conv = await this.findOrOpenConversation(tx, contact, number);

      const replyTo = msg.context?.id
        ? (await tx.query('SELECT id FROM messages WHERE wamid = $1', [msg.context.id])).rows[0]?.id ?? null
        : null;

      const inserted = (await tx.query(
        `INSERT INTO messages (conversation_id, wamid, direction, sender_type, type, body, payload, reply_to_id, status, created_at)
         VALUES ($1, $2, 'inbound', 'contact', $3, $4, $5, $6, 'received', $7)
         ON CONFLICT (wamid) DO NOTHING RETURNING id`,
        [conv.id, msg.id, type, body, msg, replyTo, ts])).rows[0];
      if (!inserted) return null; // webhook repetido pela Meta

      await tx.query(
        `UPDATE conversations SET
           window_expires_at = greatest(coalesce(window_expires_at, $2), $2 + interval '24 hours'),
           last_message_at = greatest(coalesce(last_message_at, $2), $2),
           last_message_preview = $3,
           unread_count = unread_count + 1,
           -- cliente respondeu: "aguardando cliente" volta para quem atendia, ou para a fila
           status = CASE WHEN status = 'pending' THEN
                      CASE WHEN assignee_id IS NULL THEN 'queued'::conversation_status ELSE 'open'::conversation_status END
                    ELSE status END,
           queued_at = CASE WHEN status = 'pending' AND assignee_id IS NULL THEN now() ELSE queued_at END
         WHERE id = $1`, [conv.id, ts, previewOf(type, body)]);
      return { conversationId: conv.id as string, messageId: inserted.id as string };
    });

    if (!result) return;
    if (MEDIA_TYPES.has(type) && msg[type]?.id) {
      await this.mediaQueue.add('download', { messageId: result.messageId }, { jobId: `media-${result.messageId}` });
    }
    const card = await loadConversation(this.db.pool, result.conversationId);
    const message = await loadMessage(this.db.pool, result.messageId);
    const rooms = roomsForConversation(card!);
    await this.bus.publish({ event: 'message.created', rooms, data: message });
    await this.bus.publish({ event: 'conversation.updated', rooms, data: card });
    if (card?.status === 'queued' && !card.assignee_id) {
      await this.outOfHours(result.conversationId);
      await requestAssign(this.assignQueue, card.department_id);
    }
  }

  /** Fora do horário do departamento: responde a mensagem configurada, uma vez por conversa. */
  private async outOfHours(conversationId: string) {
    const messageId = await this.db.tx(async (tx) => {
      const row = (await tx.query(
        `SELECT c.bot_state, d.business_hours, d.out_of_hours_msg
           FROM conversations c JOIN departments d ON d.id = c.department_id
          WHERE c.id = $1 FOR UPDATE OF c`, [conversationId])).rows[0];
      if (!row?.out_of_hours_msg?.trim() || row.bot_state?.ooh_sent_at || isOpen(row.business_hours)) return null;
      await tx.query(`UPDATE conversations SET bot_state = bot_state || jsonb_build_object('ooh_sent_at', now()) WHERE id = $1`,
        [conversationId]);
      return (await tx.query(
        `INSERT INTO messages (conversation_id, direction, sender_type, type, body, status)
         VALUES ($1, 'outbound', 'bot', 'text', $2, 'queued') RETURNING id`, [conversationId, row.out_of_hours_msg.trim()])).rows[0].id as string;
    });
    if (!messageId) return;
    await this.outboundQueue.add('send', { kind: 'send', messageId }, { jobId: `send-${messageId}` });
    const card = await loadConversation(this.db.pool, conversationId);
    await this.bus.publish({ event: 'message.created', rooms: roomsForConversation(card!), data: await loadMessage(this.db.pool, messageId) });
  }

  /** Conversa ativa do contato neste número; abre uma nova na fila do departamento padrão se não houver. */
  private async findOrOpenConversation(tx: pg.PoolClient, contact: { id: string; owner_user_id: string | null },
                                       number: { id: string; default_department_id: string | null }) {
    const existing = (await tx.query(
      `SELECT id FROM conversations WHERE contact_id = $1 AND whatsapp_number_id = $2 AND status <> 'resolved' FOR UPDATE`,
      [contact.id, number.id])).rows[0];
    if (existing) return { id: existing.id as string };

    // Carteira: se o contato tem dono ativo no departamento, a conversa já cai com ele
    let assignee: string | null = null;
    if (contact.owner_user_id) {
      const owner = (await tx.query(
        `SELECT u.id FROM users u
          WHERE u.id = $1 AND u.is_active
            AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM department_members dm WHERE dm.user_id = u.id AND dm.department_id = $2))`,
        [contact.owner_user_id, number.default_department_id])).rows[0];
      assignee = owner?.id ?? null;
    }

    const created = (await tx.query(
      `INSERT INTO conversations (contact_id, whatsapp_number_id, department_id, assignee_id, status, queued_at, assigned_at)
       VALUES ($1, $2, $3, $4, $5, now(), CASE WHEN $4::uuid IS NULL THEN NULL ELSE now() END)
       ON CONFLICT (contact_id, whatsapp_number_id) WHERE status <> 'resolved' DO NOTHING
       RETURNING id`,
      [contact.id, number.id, number.default_department_id, assignee, assignee ? 'open' : 'queued'])).rows[0];
    if (created) {
      await tx.query(`INSERT INTO conversation_events (conversation_id, kind, data) VALUES ($1, 'created', $2)`,
        [created.id, { department_id: number.default_department_id, assignee_id: assignee }]);
      return { id: created.id as string };
    }
    // corrida com outro worker: pega a que acabou de ser criada
    const raced = (await tx.query(
      `SELECT id FROM conversations WHERE contact_id = $1 AND whatsapp_number_id = $2 AND status <> 'resolved' FOR UPDATE`,
      [contact.id, number.id])).rows[0];
    return { id: raced.id as string };
  }

  /** Meta avisa aprovação/rejeição/pausa de template. */
  private async templateStatus(v: any) {
    const status = String(v.event ?? '').toUpperCase();
    if (!['APPROVED', 'REJECTED', 'PENDING', 'PAUSED', 'DISABLED'].includes(status)) return;
    const reason = v.reason && v.reason !== 'NONE' ? String(v.reason) : null;
    const r = await this.db.pool.query(
      `UPDATE templates SET status = $2::template_status, rejection_reason = $3
        WHERE meta_template_id = $1 OR (name = $4 AND language = $5 AND meta_template_id IS NULL)`,
      [String(v.message_template_id ?? ''), status, reason, v.message_template_name ?? '', v.message_template_language ?? '']);
    this.log.log(`template ${v.message_template_name} → ${status} (${r.rowCount} atualizado)`);
  }

  private async templateCategory(v: any) {
    if (!['MARKETING', 'UTILITY', 'AUTHENTICATION'].includes(v.new_category)) return;
    await this.db.pool.query('UPDATE templates SET category = $2::template_category WHERE meta_template_id = $1',
      [String(v.message_template_id ?? ''), v.new_category]);
  }

  private async handleStatus(st: any) {
    const rank = STATUS_RANK[st.status];
    if (rank === undefined) return;
    const ts = new Date(Number(st.timestamp) * 1000);
    const err = st.errors?.[0];
    const updated = (await this.db.pool.query(
      `UPDATE messages SET
         status = $2::message_status,
         sent_at = CASE WHEN $2 IN ('sent','delivered','read') THEN coalesce(sent_at, $4) ELSE sent_at END,
         delivered_at = CASE WHEN $2 IN ('delivered','read') THEN coalesce(delivered_at, $4) ELSE delivered_at END,
         read_at = CASE WHEN $2 = 'read' THEN coalesce(read_at, $4) ELSE read_at END,
         error_code = coalesce($5, error_code),
         error_detail = coalesce($6, error_detail)
       WHERE wamid = $1
         AND (CASE status WHEN 'queued' THEN 0 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE 4 END) < $3
       RETURNING id, conversation_id`,
      [st.id, st.status, rank, ts, err?.code ?? null,
       err ? [err.title, err.message, err.error_data?.details].filter(Boolean).join(' — ') : null])).rows[0];
    if (!updated) return;
    const card = await loadConversation(this.db.pool, updated.conversation_id);
    const message = await loadMessage(this.db.pool, updated.id);
    await this.bus.publish({ event: 'message.updated', rooms: roomsForConversation(card!), data: message });
  }
}

/**
 * Acha o contato por qualquer variante do número (9º dígito) ou cria. O wa_id que a Meta manda
 * no webhook é o oficial, então o contato passa a usá-lo.
 */
async function upsertInboundContact(tx: pg.PoolClient, waId: string, profileName: string | null, ts: Date) {
  const existing = (await tx.query(
    `SELECT id FROM contacts WHERE wa_id = ANY($1) ORDER BY (wa_id = $2) DESC, created_at LIMIT 1 FOR UPDATE`,
    [waIdVariants(waId), waId])).rows[0];
  if (existing) {
    return (await tx.query(
      `UPDATE contacts SET wa_id = $2, phone_e164 = '+' || $2,
              profile_name = coalesce($3, profile_name),
              last_inbound_at = greatest(last_inbound_at, $4)
        WHERE id = $1 RETURNING id, is_blocked, owner_user_id`, [existing.id, waId, profileName, ts])).rows[0];
  }
  return (await tx.query(
    `INSERT INTO contacts (wa_id, phone_e164, profile_name, last_inbound_at)
     VALUES ($1, '+' || $1, $2, $3)
     ON CONFLICT (wa_id) DO UPDATE SET
       profile_name = coalesce(excluded.profile_name, contacts.profile_name),
       last_inbound_at = greatest(contacts.last_inbound_at, excluded.last_inbound_at)
     RETURNING id, is_blocked, owner_user_id`, [waId, profileName, ts])).rows[0];
}
