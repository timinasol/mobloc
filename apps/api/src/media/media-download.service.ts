import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { Db } from '../db/db.service.js';
import type { EventBus } from '../realtime/bus.js';
import { publishMessageUpdate } from '../conversations/queries.js';
import { MetaApiError } from '../meta/meta-client.js';
import type { MetaClients } from '../meta/meta-clients.js';
import { INBOUND_MAX } from './rules.js';
import { FileTooLargeError, type LocalStorage } from './storage.js';

export class PermanentMediaError extends Error {}

/** Baixa da Meta a mídia de uma mensagem recebida e guarda no nosso armazenamento. */
export class MediaDownloadService {
  constructor(private db: Db, private bus: EventBus, private clients: MetaClients, private store: LocalStorage) {}

  async download(messageId: string, isLastAttempt: boolean): Promise<void> {
    const m = await this.db.one<{ id: string; type: string; payload: any; media_id: string | null; conversation_id: string; whatsapp_number_id: string }>(
      `SELECT m.id, m.type, m.payload, m.media_id, m.conversation_id, c.whatsapp_number_id
         FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.id = $1`, [messageId]);
    if (!m || m.media_id) return; // já baixada
    const meta = m.payload?.[m.type];
    if (!meta?.id) return;

    try {
      const client = await this.clients.get(m.whatsapp_number_id);
      const info = await client.mediaInfo(meta.id);
      if (info.file_size && info.file_size > INBOUND_MAX) throw new PermanentMediaError('Arquivo grande demais para armazenar');
      const res = await client.download(info.url);
      const mime = (info.mime_type ?? meta.mime_type ?? 'application/octet-stream').split(';')[0].trim();
      const key = this.store.newKey('inbound', mime);
      const { size, sha256 } = await this.store.put(key, Readable.fromWeb(res.body as WebReadableStream), INBOUND_MAX);
      await this.db.tx(async (tx) => {
        const file = (await tx.query(
          `INSERT INTO media_files (storage_key, mime_type, size_bytes, sha256, original_name, wa_media_id, whatsapp_number_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [key, mime, size, sha256, meta.filename ?? null, meta.id, m.whatsapp_number_id])).rows[0];
        await tx.query('UPDATE messages SET media_id = $2, error_detail = NULL WHERE id = $1', [m.id, file.id]);
      });
    } catch (e) {
      const permanent = e instanceof PermanentMediaError || e instanceof FileTooLargeError
        || (e instanceof MetaApiError && !e.retryable);
      if (permanent || isLastAttempt) {
        await this.db.pool.query('UPDATE messages SET error_detail = $2 WHERE id = $1',
          [m.id, `Mídia indisponível: ${(e as Error).message}`]);
        await publishMessageUpdate(this.db, this.bus, m.id, m.conversation_id);
      }
      if (permanent) throw new PermanentMediaError((e as Error).message);
      throw e;
    }
    await publishMessageUpdate(this.db, this.bus, m.id, m.conversation_id);
  }
}
