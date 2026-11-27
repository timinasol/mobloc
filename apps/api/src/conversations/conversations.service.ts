import { createReadStream } from 'node:fs';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import type pg from 'pg';
import { Db } from '../db/db.service.js';
import { Queues } from '../queue/queue.module.js';
import { requestAssign } from '../queue/queues.js';
import { Bus } from '../realtime/realtime.module.js';
import { roomsForConversation } from '../realtime/bus.js';
import type { AuthUser } from '../auth/auth.types.js';
import { previewOf } from '../inbound/inbound.service.js';
import { classifyUpload } from '../media/rules.js';
import { LocalStorage } from '../media/storage.js';
import { normalizePhone, waIdVariants } from '../contacts/phone.js';
import { prepareTemplateSend, TemplateParamError } from '../templates/template-rules.js';

export interface UploadedAttachment { path: string; mime: string; size: number; name: string }
import { CONVERSATION_SELECT, MESSAGE_SELECT, loadConversation, loadMessage, presentMessage, type ConversationCard } from './queries.js';

export interface ListFilter {
  scope: 'mine' | 'queue' | 'all';
  status?: string;
  departmentId?: string;
  tagId?: string;
  q?: string;
  before?: string;
  limit: number;
}

@Injectable()
export class ConversationsService {
  constructor(private db: Db, private queues: Queues, private bus: Bus, private store: LocalStorage) {}

  /** Atendente vê o que é dos seus departamentos ou atribuído a ele; supervisor/admin veem tudo. */
  private visibility(user: AuthUser, params: unknown[]): string {
    if (user.role !== 'agent') return 'TRUE';
    params.push(user.departmentIds, user.id);
    return `(c.department_id = ANY($${params.length - 1}::uuid[]) OR c.assignee_id = $${params.length})`;
  }

  async list(user: AuthUser, f: ListFilter) {
    const params: unknown[] = [];
    const where = [this.visibility(user, params)];
    if (f.scope === 'mine') { params.push(user.id); where.push(`c.assignee_id = $${params.length}`); }
    if (f.scope === 'queue') where.push(`c.status = 'queued' AND c.assignee_id IS NULL`);
    if (f.status) { params.push(f.status); where.push(`c.status = $${params.length}::conversation_status`); }
    else if (f.scope !== 'queue') where.push(`c.status <> 'resolved'`);
    if (f.departmentId) { params.push(f.departmentId); where.push(`c.department_id = $${params.length}`); }
    if (f.tagId) {
      params.push(f.tagId);
      where.push(`(EXISTS (SELECT 1 FROM conversation_tags x WHERE x.conversation_id = c.id AND x.tag_id = $${params.length})
                OR EXISTS (SELECT 1 FROM contact_tags x WHERE x.contact_id = c.contact_id AND x.tag_id = $${params.length}))`);
    }
    if (f.q) {
      params.push(`%${f.q}%`, f.q.replace(/^#/, ''));
      const like = params.length - 1, exact = params.length;
      where.push(`(coalesce(ct.name, ct.profile_name, '') ILIKE $${like} OR ct.wa_id LIKE $${like} OR c.number::text = $${exact})`);
    }
    if (f.before) { params.push(f.before); where.push(`c.last_message_at < $${params.length}`); }
    params.push(f.limit);
    return this.db.many(
      `${CONVERSATION_SELECT} WHERE ${where.join(' AND ')}
       ORDER BY c.last_message_at DESC NULLS LAST, c.id LIMIT $${params.length}`, params);
  }

  async counts(user: AuthUser) {
    const params: unknown[] = [];
    const vis = this.visibility(user, params);
    params.push(user.id);
    return this.db.one(
      `SELECT count(*) FILTER (WHERE c.assignee_id = $${params.length} AND c.status <> 'resolved')::int AS mine,
              count(*) FILTER (WHERE c.status = 'queued' AND c.assignee_id IS NULL)::int AS queue,
              count(*) FILTER (WHERE c.status <> 'resolved')::int AS all
         FROM conversations c WHERE ${vis}`, params);
  }

  async get(user: AuthUser, id: string): Promise<ConversationCard> {
    const params: unknown[] = [id];
    const card = await this.db.one<ConversationCard>(
      `${CONVERSATION_SELECT} WHERE c.id = $1 AND ${this.visibility(user, params)}`, params);
    if (!card) throw new NotFoundException('Conversa não encontrada');
    return card;
  }

  async messages(user: AuthUser, id: string, before?: string, limit = 50) {
    await this.get(user, id);
    const params: unknown[] = [id, limit];
    let cond = '';
    if (before) { params.push(before); cond = `AND m.created_at < $3`; }
    const rows = await this.db.many(
      `${MESSAGE_SELECT} WHERE m.conversation_id = $1 ${cond} ORDER BY m.created_at DESC, m.id DESC LIMIT $2`, params);
    return rows.reverse().map(presentMessage);
  }

  /** Histórico do contato: conversas anteriores (para o painel lateral). */
  async contactHistory(user: AuthUser, id: string) {
    const conv = await this.get(user, id);
    return this.db.many(
      `SELECT id, number, status, created_at, resolved_at, last_message_preview
         FROM conversations WHERE contact_id = $1 AND id <> $2 ORDER BY created_at DESC LIMIT 20`,
      [(conv.contact as { id: string }).id, id]);
  }

  async send(user: AuthUser, id: string, input: {
    body: string | null; isPrivate: boolean; replyToId?: string; attachment?: UploadedAttachment;
  }) {
    const before = await this.get(user, id);
    if (before.status === 'resolved') throw new ConflictException('Conversa encerrada');
    if (!input.isPrivate && !before.can_send_free_text) {
      throw new ConflictException({ code: 'WINDOW_CLOSED',
        message: 'A janela de 24h está fechada. Envie um template aprovado para retomar a conversa.' });
    }
    if (input.attachment && input.isPrivate) throw new BadRequestException('Anexos não podem ser notas internas');

    // grava o anexo antes da transação (I/O de disco fora do lock do banco)
    let file: { key: string; type: string; mime: string; size: number; sha256: string; name: string } | undefined;
    if (input.attachment) {
      const a = input.attachment;
      const { type, max } = classifyUpload(a.mime, a.size);
      if (a.size > max) throw new PayloadTooLargeException(`Arquivo acima do limite do WhatsApp (${Math.round(max / 1048576)} MB)`);
      const key = this.store.newKey('outbound', a.mime);
      const { size, sha256 } = await this.store.put(key, createReadStream(a.path), max);
      file = { key, type, mime: a.mime, size, sha256, name: a.name };
    }
    const type = input.isPrivate ? 'note' : file ? file.type : 'text';

    const messageId = await this.db.tx(async (tx) => {
      // quem responde uma conversa sem dono assume ela
      if (!input.isPrivate && !before.assignee_id) {
        await this.assignTx(tx, user, id, user.id, before);
      }
      const mediaId = file ? (await tx.query(
        `INSERT INTO media_files (storage_key, mime_type, size_bytes, sha256, original_name)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`, [file.key, file.mime, file.size, file.sha256, file.name])).rows[0].id : null;
      const msg = (await tx.query(
        `INSERT INTO messages (conversation_id, direction, sender_type, sender_user_id, type, body, is_private, reply_to_id, media_id, status)
         VALUES ($1, 'outbound', 'agent', $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [id, user.id, type, input.body, input.isPrivate, input.replyToId ?? null, mediaId,
         input.isPrivate ? 'sent' : 'queued'])).rows[0];
      if (!input.isPrivate) {
        await tx.query(
          `UPDATE conversations SET last_message_at = now(), last_message_preview = $2,
                  first_response_at = coalesce(first_response_at, now()),
                  status = CASE WHEN status IN ('queued','pending','bot') THEN 'open' ELSE status END,
                  unread_count = 0
            WHERE id = $1`, [id, previewOf(type, input.body)]);
      }
      return msg.id as string;
    });

    if (!input.isPrivate) {
      await this.queues.outbound.add('send', { kind: 'send', messageId }, { jobId: `send-${messageId}` });
    }
    const message = await loadMessage(this.db.pool, messageId);
    await this.publishChange(id, before, message);
    return message;
  }

  /**
   * Envia template aprovado. É o único tipo permitido com a janela de 24h fechada;
   * a janela só reabre quando o cliente responder.
   */
  async sendTemplate(user: AuthUser, id: string, input: { templateId: string; header: string[]; body: string[] }) {
    const before = await this.get(user, id);
    if (before.status === 'resolved') throw new ConflictException('Conversa encerrada: use "Nova conversa"');
    const t = await this.db.one<{ id: string; name: string; language: string; status: string; waba_id: string; components: any[] }>(
      'SELECT id, name, language, status, waba_id, components FROM templates WHERE id = $1', [input.templateId]);
    if (!t) throw new NotFoundException('Template não encontrado');
    if (t.status !== 'APPROVED') throw new ConflictException('Template ainda não aprovado pela Meta');
    const number = await this.db.one<{ waba_id: string }>('SELECT waba_id FROM whatsapp_numbers WHERE id = $1', [before.whatsapp_number_id]);
    if (number?.waba_id !== t.waba_id) throw new ConflictException('Template de outra conta do WhatsApp');

    let prepared: ReturnType<typeof prepareTemplateSend>;
    try {
      prepared = prepareTemplateSend(t, input.header, input.body);
    } catch (e) {
      if (e instanceof TemplateParamError) throw new BadRequestException(e.message);
      throw e;
    }
    const { rendered: renderedBody, payload } = prepared;

    const messageId = await this.db.tx(async (tx) => {
      if (!before.assignee_id) await this.assignTx(tx, user, id, user.id, before);
      const msg = (await tx.query(
        `INSERT INTO messages (conversation_id, direction, sender_type, sender_user_id, type, body, payload, template_id, status)
         VALUES ($1, 'outbound', 'agent', $2, 'template', $3, $4, $5, 'queued') RETURNING id`,
        [id, user.id, renderedBody, payload, t.id])).rows[0];
      await tx.query(
        `UPDATE conversations SET last_message_at = now(), last_message_preview = $2,
                status = CASE WHEN status IN ('queued','bot') THEN 'pending' ELSE status END, unread_count = 0
          WHERE id = $1`, [id, previewOf('template', renderedBody)]);
      return msg.id as string;
    });
    await this.queues.outbound.add('send', { kind: 'send', messageId }, { jobId: `send-${messageId}` });
    const message = await loadMessage(this.db.pool, messageId);
    await this.publishChange(id, before, message);
    return message;
  }

  /**
   * Inicia contato ativo com um número (ex.: cliente que ligou, retorno de orçamento).
   * Reaproveita a conversa aberta do contato, se houver; senão abre uma nova com quem iniciou.
   */
  async start(user: AuthUser, input: { whatsappNumberId: string; phone: string; name?: string;
                                       templateId: string; header: string[]; body: string[] }) {
    const waId = normalizePhone(input.phone);
    if (!waId) throw new BadRequestException('Telefone inválido. Use DDD + número, ex.: (31) 98888-7777');
    const number = await this.db.one<{ id: string; default_department_id: string | null }>(
      'SELECT id, default_department_id FROM whatsapp_numbers WHERE id = $1 AND is_active', [input.whatsappNumberId]);
    if (!number) throw new NotFoundException('Número de WhatsApp não encontrado');

    const conversationId = await this.db.tx(async (tx) => {
      let contact = (await tx.query(
        `SELECT id FROM contacts WHERE wa_id = ANY($1) ORDER BY (wa_id = $2) DESC LIMIT 1`, [waIdVariants(waId), waId])).rows[0];
      if (!contact) {
        contact = (await tx.query(
          `INSERT INTO contacts (wa_id, phone_e164, name) VALUES ($1, '+' || $1, $2) RETURNING id`,
          [waId, input.name?.trim() || null])).rows[0];
      } else if (input.name?.trim()) {
        await tx.query('UPDATE contacts SET name = coalesce(name, $2) WHERE id = $1', [contact.id, input.name.trim()]);
      }
      const active = (await tx.query(
        `SELECT id FROM conversations WHERE contact_id = $1 AND whatsapp_number_id = $2 AND status <> 'resolved'`,
        [contact.id, number.id])).rows[0];
      if (active) return active.id as string;

      // departamento: o padrão do número se a pessoa faz parte dele; senão o primeiro dela
      const dept = number.default_department_id && (user.role !== 'agent' || user.departmentIds.includes(number.default_department_id))
        ? number.default_department_id : user.departmentIds[0] ?? number.default_department_id;
      const created = (await tx.query(
        `INSERT INTO conversations (contact_id, whatsapp_number_id, department_id, assignee_id, status, assigned_at)
         VALUES ($1, $2, $3, $4, 'pending', now()) RETURNING id`, [contact.id, number.id, dept, user.id])).rows[0];
      await tx.query(`INSERT INTO conversation_events (conversation_id, actor_id, kind, data) VALUES ($1, $2, 'created', $3)`,
        [created.id, user.id, { outbound: true }]);
      return created.id as string;
    });

    try {
      await this.get(user, conversationId);
    } catch {
      throw new ConflictException('Este cliente já está em atendimento em outro departamento');
    }
    await this.sendTemplate(user, conversationId, input);
    return this.get(user, conversationId);
  }

  /** Etiqueta na conversa (assunto do atendimento) ou no contato (perfil do cliente, vale para sempre). */
  async tag(user: AuthUser, id: string, target: 'conversation' | 'contact', tagId: string, add: boolean) {
    const before = await this.get(user, id);
    const exists = await this.db.one('SELECT 1 FROM tags WHERE id = $1', [tagId]);
    if (!exists) throw new NotFoundException('Etiqueta não encontrada');
    const contactId = (before.contact as { id: string }).id;
    const [table, col, key] = target === 'conversation'
      ? ['conversation_tags', 'conversation_id', id] : ['contact_tags', 'contact_id', contactId];
    if (add) {
      await this.db.pool.query(`INSERT INTO ${table} (${col}, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [key, tagId]);
    } else {
      await this.db.pool.query(`DELETE FROM ${table} WHERE ${col} = $1 AND tag_id = $2`, [key, tagId]);
    }
    if (target === 'conversation') {
      await this.db.pool.query(`INSERT INTO conversation_events (conversation_id, actor_id, kind, data) VALUES ($1, $2, $3, $4)`,
        [id, user.id, add ? 'tagged' : 'untagged', { tag_id: tagId }]);
    }
    return this.publishChange(id, before);
  }

  async assign(user: AuthUser, id: string, assigneeId: string | null) {
    const before = await this.get(user, id);
    if (user.role === 'agent' && assigneeId !== user.id) {
      throw new ForbiddenException('Atendentes só podem assumir conversas para si');
    }
    if (before.status === 'resolved') throw new ConflictException('Conversa encerrada');
    await this.db.tx((tx) => this.assignTx(tx, user, id, assigneeId, before));
    return this.publishChange(id, before);
  }

  private async assignTx(tx: pg.PoolClient, user: AuthUser, id: string, assigneeId: string | null, before: ConversationCard) {
    if (assigneeId) {
      const ok = (await tx.query('SELECT 1 FROM users WHERE id = $1 AND is_active', [assigneeId])).rowCount;
      if (!ok) throw new NotFoundException('Atendente não encontrado');
    }
    await tx.query(
      `UPDATE conversations SET assignee_id = $2::uuid,
              assigned_at = CASE WHEN $2::uuid IS NULL THEN NULL ELSE now() END,
              status = CASE WHEN $2::uuid IS NULL THEN 'queued'::conversation_status ELSE 'open'::conversation_status END,
              queued_at = CASE WHEN $2::uuid IS NULL THEN now() ELSE queued_at END
        WHERE id = $1`, [id, assigneeId]);
    await tx.query(`INSERT INTO conversation_events (conversation_id, actor_id, kind, data) VALUES ($1, $2, 'assigned', $3)`,
      [id, user.id, { from: before.assignee_id, to: assigneeId }]);
  }

  async transfer(user: AuthUser, id: string, departmentId: string, assigneeId: string | null, note?: string) {
    const before = await this.get(user, id);
    if (before.status === 'resolved') throw new ConflictException('Conversa encerrada');
    const dept = await this.db.one('SELECT id FROM departments WHERE id = $1 AND is_active', [departmentId]);
    if (!dept) throw new NotFoundException('Departamento não encontrado');
    if (assigneeId) {
      const member = await this.db.one('SELECT 1 FROM department_members WHERE department_id = $1 AND user_id = $2',
        [departmentId, assigneeId]);
      if (!member) throw new ConflictException('O atendente não pertence a esse departamento');
    }
    await this.db.tx(async (tx) => {
      await tx.query(
        `UPDATE conversations SET department_id = $2, assignee_id = $3::uuid,
                status = CASE WHEN $3::uuid IS NULL THEN 'queued'::conversation_status ELSE 'open'::conversation_status END,
                queued_at = now(), assigned_at = CASE WHEN $3::uuid IS NULL THEN NULL ELSE now() END
          WHERE id = $1`, [id, departmentId, assigneeId]);
      await tx.query(`INSERT INTO conversation_events (conversation_id, actor_id, kind, data) VALUES ($1, $2, 'transferred', $3)`,
        [id, user.id, { from_department: before.department_id, to_department: departmentId, from: before.assignee_id, to: assigneeId }]);
      if (note?.trim()) {
        await tx.query(
          `INSERT INTO messages (conversation_id, direction, sender_type, sender_user_id, type, body, is_private, status)
           VALUES ($1, 'outbound', 'agent', $2, 'note', $3, true, 'sent')`, [id, user.id, note.trim()]);
      }
    });
    return this.publishChange(id, before);
  }

  async setStatus(user: AuthUser, id: string, status: 'resolved' | 'pending' | 'open') {
    const before = await this.get(user, id);
    if (user.role === 'agent' && before.assignee_id && before.assignee_id !== user.id) {
      throw new ForbiddenException('Conversa atribuída a outro atendente');
    }
    if (before.status === 'resolved') throw new ConflictException('Conversa já encerrada');
    await this.db.tx(async (tx) => {
      await tx.query(
        `UPDATE conversations SET status = $2::conversation_status,
                resolved_at = CASE WHEN $2 = 'resolved' THEN now() ELSE NULL END,
                resolved_by = CASE WHEN $2 = 'resolved' THEN $3::uuid ELSE NULL END,
                assignee_id = CASE WHEN $2 <> 'resolved' AND assignee_id IS NULL THEN $3::uuid ELSE assignee_id END,
                unread_count = CASE WHEN $2 = 'resolved' THEN 0 ELSE unread_count END
          WHERE id = $1`, [id, status, user.id]);
      await tx.query(`INSERT INTO conversation_events (conversation_id, actor_id, kind, data) VALUES ($1, $2, 'status_changed', $3)`,
        [id, user.id, { from: before.status, to: status }]);
    });
    return this.publishChange(id, before);
  }

  /** Zera não lidas e envia confirmação de leitura (dois tiques azuis) para o cliente. */
  async markRead(user: AuthUser, id: string) {
    const before = await this.get(user, id);
    if (Number(before.unread_count) === 0) return before;
    await this.db.pool.query('UPDATE conversations SET unread_count = 0 WHERE id = $1', [id]);
    const last = await this.db.one<{ wamid: string }>(
      `SELECT wamid FROM messages WHERE conversation_id = $1 AND direction = 'inbound' AND wamid IS NOT NULL
        ORDER BY created_at DESC LIMIT 1`, [id]);
    if (last) {
      await this.queues.outbound.add('mark-read',
        { kind: 'mark-read', whatsappNumberId: before.whatsapp_number_id as string, wamid: last.wamid },
        { attempts: 2, jobId: `read-${last.wamid}` });
    }
    return this.publishChange(id, before);
  }

  private async publishChange(id: string, before: ConversationCard, message?: unknown) {
    const card = (await loadConversation(this.db.pool, id))!;
    // algo mudou de fila ou alguém liberou vaga: pede redistribuição dos departamentos envolvidos
    const freed = before.assignee_id && (card.assignee_id !== before.assignee_id || card.status !== 'open');
    const queued = card.status === 'queued' && !card.assignee_id;
    if (freed || queued) {
      for (const d of new Set([before.department_id, card.department_id])) await requestAssign(this.queues.assign, d);
    }
    const rooms = [...new Set([...roomsForConversation(before), ...roomsForConversation(card)])];
    if (message) await this.bus.publish({ event: 'message.created', rooms, data: message });
    await this.bus.publish({ event: 'conversation.updated', rooms, data: card });
    return card;
  }
}
