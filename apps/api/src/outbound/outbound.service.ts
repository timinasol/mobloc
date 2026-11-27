import { openAsBlob } from 'node:fs';
import type { Db } from '../db/db.service.js';
import type { EventBus } from '../realtime/bus.js';
import { publishMessageUpdate } from '../conversations/queries.js';
import { MetaApiError, type MetaClient, type OutboundMediaType } from '../meta/meta-client.js';
import { MetaClients, UnknownNumberError } from '../meta/meta-clients.js';
import type { LocalStorage } from '../media/storage.js';

export class PermanentSendError extends Error {}

const MEDIA_ID_REUSE_MS = 25 * 24 * 3600e3; // a Meta guarda a mídia ~30 dias; reaproveita com folga

/** Envia para a Meta as mensagens que a API deixou com status 'queued'. */
export class OutboundService {
  constructor(private readonly db: Db, private readonly bus: EventBus,
              private readonly clients: MetaClients, private readonly store: LocalStorage) {}

  /**
   * @param isLastAttempt quando true, uma falha temporária também marca a mensagem como 'failed'.
   * Lança PermanentSendError para falhas que não adianta repetir.
   */
  async send(messageId: string, isLastAttempt: boolean): Promise<void> {
    const m = await this.db.one<{
      id: string; status: string; type: string; body: string | null; is_private: boolean; conversation_id: string;
      whatsapp_number_id: string; wa_id: string; reply_wamid: string | null; window_open: boolean; media_id: string | null; payload: any;
    }>(
      `SELECT m.id, m.status, m.type, m.body, m.payload, m.is_private, m.conversation_id, m.media_id, c.whatsapp_number_id, ct.wa_id,
              r.wamid AS reply_wamid,
              (c.window_expires_at IS NOT NULL AND c.window_expires_at > now()) AS window_open
         FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
         JOIN contacts ct ON ct.id = c.contact_id
         LEFT JOIN messages r ON r.id = m.reply_to_id
        WHERE m.id = $1`, [messageId]);
    if (!m || m.status !== 'queued' || m.is_private) return; // já processada (retentativa/duplicata)

    try {
      if (!m.window_open && m.type !== 'template') {
        throw new PermanentSendError('Janela de 24h encerrada: só é possível enviar template aprovado');
      }
      const client = await this.clients.get(m.whatsapp_number_id).catch((e) => {
        throw e instanceof UnknownNumberError ? new PermanentSendError(e.message) : e;
      });
      let wamid: string;
      if (m.type === 'template') {
        if (!m.payload?.send) throw new PermanentSendError('Template sem dados de envio');
        ({ wamid } = await client.sendTemplate(m.wa_id, m.payload.send));
      } else if (m.type === 'text') {
        ({ wamid } = await client.sendText(m.wa_id, m.body ?? '', m.reply_wamid ?? undefined));
      } else if (['image', 'video', 'audio', 'document'].includes(m.type) && m.media_id) {
        const media = await this.ensureUploaded(client, m.media_id, m.whatsapp_number_id);
        ({ wamid } = await client.sendMedia(m.wa_id, m.type as OutboundMediaType,
          { id: media.waId, caption: m.body, filename: media.name }, m.reply_wamid ?? undefined));
      } else {
        throw new PermanentSendError(`Tipo ${m.type} não suportado no envio`);
      }
      await this.db.pool.query(
        `UPDATE messages SET wamid = $2, status = 'sent', sent_at = coalesce(sent_at, now()), error_code = NULL, error_detail = NULL
          WHERE id = $1 AND status = 'queued'`, [m.id, wamid]);
    } catch (e) {
      const permanent = e instanceof PermanentSendError || (e instanceof MetaApiError && !e.retryable);
      if (permanent || isLastAttempt) {
        await this.db.pool.query(
          `UPDATE messages SET status = 'failed', error_code = $2, error_detail = $3 WHERE id = $1 AND status = 'queued'`,
          [m.id, e instanceof MetaApiError ? e.code ?? null : null, (e as Error).message]);
        await publishMessageUpdate(this.db, this.bus, m.id, m.conversation_id);
      }
      if (permanent) throw new PermanentSendError((e as Error).message);
      throw e;
    }
    await publishMessageUpdate(this.db, this.bus, m.id, m.conversation_id);
  }

  /** Sobe o arquivo para a Meta, ou reaproveita o id de um upload recente pelo mesmo número. */
  private async ensureUploaded(client: MetaClient, mediaId: string, whatsappNumberId: string) {
    const f = await this.db.one<{ storage_key: string; mime_type: string; original_name: string | null;
                                  wa_media_id: string | null; wa_media_uploaded_at: Date | null; whatsapp_number_id: string | null }>(
      'SELECT storage_key, mime_type, original_name, wa_media_id, wa_media_uploaded_at, whatsapp_number_id FROM media_files WHERE id = $1',
      [mediaId]);
    if (!f) throw new PermanentSendError('Arquivo do anexo não encontrado');
    const fresh = f.wa_media_id && f.wa_media_uploaded_at && f.whatsapp_number_id === whatsappNumberId
      && Date.now() - f.wa_media_uploaded_at.getTime() < MEDIA_ID_REUSE_MS;
    if (fresh) return { waId: f.wa_media_id!, name: f.original_name };

    let blob: Blob;
    try {
      blob = await openAsBlob(this.store.absolutePath(f.storage_key), { type: f.mime_type });
    } catch {
      throw new PermanentSendError('Arquivo do anexo não está mais no armazenamento');
    }
    const waId = await client.uploadMedia(blob, f.mime_type, f.original_name ?? `arquivo`);
    await this.db.pool.query(
      'UPDATE media_files SET wa_media_id = $2, wa_media_uploaded_at = now(), whatsapp_number_id = $3 WHERE id = $1',
      [mediaId, waId, whatsappNumberId]);
    return { waId, name: f.original_name };
  }

  async markRead(whatsappNumberId: string, wamid: string) {
    const client = await this.clients.get(whatsappNumberId);
    await client.markRead(wamid);
  }
}
