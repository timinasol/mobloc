import type { Db } from '../db/db.service.js';
import { decrypt } from '../common/crypto.js';
import { MetaClient } from './meta-client.js';

export class UnknownNumberError extends Error {}

/** Cache de clientes da Graph API por número; relê o token do banco a cada minuto. */
export class MetaClients {
  private readonly cache = new Map<string, { client: MetaClient; at: number }>();
  constructor(private readonly db: Db) {}

  async get(whatsappNumberId: string): Promise<MetaClient> {
    const hit = this.cache.get(whatsappNumberId);
    if (hit && Date.now() - hit.at < 60_000) return hit.client;
    const n = await this.db.one<{ phone_number_id: string; access_token_enc: Buffer }>(
      'SELECT phone_number_id, access_token_enc FROM whatsapp_numbers WHERE id = $1', [whatsappNumberId]);
    if (!n) throw new UnknownNumberError('Número de WhatsApp não encontrado');
    const client = new MetaClient(n.phone_number_id, decrypt(n.access_token_enc));
    this.cache.set(whatsappNumberId, { client, at: Date.now() });
    return client;
  }
}
