import { config } from '../config.js';

/** Erro devolvido pela Graph API. `retryable` decide se o worker tenta de novo. */
export class MetaApiError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly code: number | undefined,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

// Códigos temporários conhecidos (limites de vazão, erros transitórios da Meta)
const RETRYABLE_CODES = new Set([1, 2, 4, 80007, 130429, 131000, 131016, 131056, 133004]);

export interface SendResult { wamid: string }
export interface MetaTemplateSend {
  name: string;
  language: { code: string };
  components?: { type: 'header' | 'body'; parameters: { type: 'text'; text: string }[] }[];
}
export type OutboundMediaType = 'image' | 'video' | 'audio' | 'document';

export class MetaClient {
  constructor(private readonly phoneNumberId: string, private readonly accessToken: string) {}

  private get root() {
    const c = config();
    return `${c.META_GRAPH_URL}/${c.META_GRAPH_VERSION}`;
  }

  private async call(url: string, init: RequestInit, timeoutMs = 20_000): Promise<Response> {
    try {
      return await fetch(url, {
        ...init,
        headers: { Authorization: `Bearer ${this.accessToken}`, ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new MetaApiError(`Falha de rede ao chamar a Meta: ${(e as Error).message}`, 0, undefined, true);
    }
  }

  private async post(path: string, body: unknown): Promise<any> {
    const res = await this.call(`${this.root}/${this.phoneNumberId}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return this.json(res);
  }

  private async json(res: Response): Promise<any> {
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = json?.error ?? {};
      const code: number | undefined = err.code;
      const retryable = res.status >= 500 || res.status === 429 || (code !== undefined && RETRYABLE_CODES.has(code));
      const detail = err.error_data?.details ? ` (${err.error_data.details})` : '';
      throw new MetaApiError(`${err.message ?? `HTTP ${res.status}`}${detail}`, res.status, code, retryable);
    }
    return json;
  }

  async sendText(to: string, body: string, replyToWamid?: string): Promise<SendResult> {
    const json = await this.post('/messages', {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { body, preview_url: true },
      ...(replyToWamid ? { context: { message_id: replyToWamid } } : {}),
    });
    const wamid = json?.messages?.[0]?.id;
    if (!wamid) throw new MetaApiError('Resposta da Meta sem id da mensagem', 200, undefined, false);
    return { wamid };
  }

  async markRead(wamid: string): Promise<void> {
    await this.post('/messages', { messaging_product: 'whatsapp', status: 'read', message_id: wamid });
  }

  /** Envia imagem, vídeo, áudio ou documento já carregado na Meta (uploadMedia). */
  async sendMedia(to: string, type: OutboundMediaType,
                  media: { id: string; caption?: string | null; filename?: string | null }, replyToWamid?: string): Promise<SendResult> {
    const obj: Record<string, string> = { id: media.id };
    if (media.caption && type !== 'audio') obj.caption = media.caption;
    if (media.filename && type === 'document') obj.filename = media.filename;
    const json = await this.post('/messages', {
      messaging_product: 'whatsapp', recipient_type: 'individual', to, type, [type]: obj,
      ...(replyToWamid ? { context: { message_id: replyToWamid } } : {}),
    });
    const wamid = json?.messages?.[0]?.id;
    if (!wamid) throw new MetaApiError('Resposta da Meta sem id da mensagem', 200, undefined, false);
    return { wamid };
  }

  /** Envia template aprovado (funciona com a janela de 24h fechada). */
  async sendTemplate(to: string, template: MetaTemplateSend): Promise<SendResult> {
    const json = await this.post('/messages', {
      messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'template', template,
    });
    const wamid = json?.messages?.[0]?.id;
    if (!wamid) throw new MetaApiError('Resposta da Meta sem id da mensagem', 200, undefined, false);
    return { wamid };
  }

  // ---- templates (nível da conta WABA) ----
  async createTemplate(wabaId: string, body: unknown): Promise<{ id: string; status: string; category?: string }> {
    const res = await this.call(`${this.root}/${wabaId}/message_templates`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return this.json(res);
  }

  async listTemplates(wabaId: string): Promise<any[]> {
    const out: any[] = [];
    let url: string | undefined = `${this.root}/${wabaId}/message_templates?limit=100&fields=` +
      'id,name,language,status,category,components,rejected_reason,quality_score';
    for (let page = 0; url && page < 50; page++) {
      const json = await this.json(await this.call(url, { method: 'GET' }));
      out.push(...(json.data ?? []));
      url = json.paging?.next;
    }
    return out;
  }

  async deleteTemplate(wabaId: string, name: string): Promise<void> {
    await this.json(await this.call(`${this.root}/${wabaId}/message_templates?name=${encodeURIComponent(name)}`, { method: 'DELETE' }));
  }

  /** Sobe um arquivo para a Meta e devolve o id de mídia (válido por ~30 dias). */
  async uploadMedia(file: Blob, mime: string, filename: string): Promise<string> {
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', mime);
    form.set('file', file, filename);
    const res = await this.call(`${this.root}/${this.phoneNumberId}/media`, { method: 'POST', body: form }, 120_000);
    const json = await this.json(res);
    if (!json?.id) throw new MetaApiError('Resposta da Meta sem id de mídia', 200, undefined, false);
    return json.id;
  }

  /** Metadados de uma mídia recebida: a URL de download expira em minutos. */
  async mediaInfo(mediaId: string): Promise<{ url: string; mime_type: string; sha256?: string; file_size?: number }> {
    return this.json(await this.call(`${this.root}/${encodeURIComponent(mediaId)}`, { method: 'GET' }));
  }

  /** Baixa o conteúdo (a URL da Meta também exige o token). */
  async download(url: string): Promise<Response> {
    const res = await this.call(url, { method: 'GET' }, 120_000);
    if (!res.ok || !res.body) {
      throw new MetaApiError(`Falha ao baixar mídia: HTTP ${res.status}`, res.status, undefined, res.status >= 500 || res.status === 429);
    }
    return res;
  }
}
