import type { Db, Queryable } from '../db/db.service.js';
import { signedMediaUrl } from '../media/media-url.js';
import { roomsForConversation, type EventBus } from '../realtime/bus.js';

/** Colunas do "cartão" de conversa usado no inbox e nos eventos em tempo real. */
export const CONVERSATION_SELECT = `
  SELECT c.id, c.number, c.status, c.priority, c.subject,
         c.department_id, d.name AS department_name,
         c.assignee_id, u.name AS assignee_name,
         c.whatsapp_number_id, w.display_name AS whatsapp_number_name,
         c.window_expires_at, (c.window_expires_at IS NOT NULL AND c.window_expires_at > now()) AS can_send_free_text,
         c.last_message_at, c.last_message_preview, c.unread_count,
         c.first_response_at, c.queued_at, c.assigned_at, c.resolved_at, c.created_at,
         json_build_object('id', ct.id, 'wa_id', ct.wa_id, 'name', coalesce(ct.name, ct.profile_name, ct.wa_id),
                           'profile_name', ct.profile_name, 'phone', ct.phone_e164) AS contact,
         (SELECT coalesce(json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color) ORDER BY lower(t.name)), '[]')
            FROM conversation_tags x JOIN tags t ON t.id = x.tag_id WHERE x.conversation_id = c.id) AS tags,
         (SELECT coalesce(json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color) ORDER BY lower(t.name)), '[]')
            FROM contact_tags x JOIN tags t ON t.id = x.tag_id WHERE x.contact_id = c.contact_id) AS contact_tags
    FROM conversations c
    JOIN contacts ct ON ct.id = c.contact_id
    JOIN whatsapp_numbers w ON w.id = c.whatsapp_number_id
    LEFT JOIN departments d ON d.id = c.department_id
    LEFT JOIN users u ON u.id = c.assignee_id`;

export const MESSAGE_SELECT = `
  SELECT m.id, m.conversation_id, m.wamid, m.direction, m.sender_type, m.sender_user_id,
         su.name AS sender_name, m.type, m.body, m.payload, m.is_private, m.status,
         m.error_code, m.error_detail, m.reply_to_id, m.sent_at, m.delivered_at, m.read_at, m.created_at,
         m.media_id, mf.mime_type AS media_mime, mf.size_bytes AS media_size, mf.original_name AS media_name
    FROM messages m
    LEFT JOIN users su ON su.id = m.sender_user_id
    LEFT JOIN media_files mf ON mf.id = m.media_id`;

/** Formato público da mensagem: troca as colunas de mídia por um objeto com URL assinada. */
export function presentMessage(row: any) {
  if (!row) return row;
  const { media_id, media_mime, media_size, media_name, ...rest } = row;
  return {
    ...rest,
    media: media_id
      ? { url: signedMediaUrl(media_id), mime: media_mime, size: Number(media_size ?? 0), name: media_name }
      : null,
  };
}

export interface ConversationCard {
  id: string;
  department_id: string | null;
  assignee_id: string | null;
  status: string;
  [k: string]: unknown;
}

export async function loadConversation(q: Queryable, id: string): Promise<ConversationCard | undefined> {
  return (await q.query(`${CONVERSATION_SELECT} WHERE c.id = $1`, [id])).rows[0];
}

export async function loadMessage(q: Queryable, id: string) {
  return presentMessage((await q.query(`${MESSAGE_SELECT} WHERE m.id = $1`, [id])).rows[0]);
}

export async function publishMessageUpdate(db: Db, bus: EventBus, messageId: string, conversationId: string) {
  const card = await loadConversation(db.pool, conversationId);
  const message = await loadMessage(db.pool, messageId);
  await bus.publish({ event: 'message.updated', rooms: roomsForConversation(card!), data: message });
}
