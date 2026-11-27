import type { OutboundMediaType } from '../meta/meta-client.js';

const MB = 1024 * 1024;

/** Limites de envio da Cloud API (doc. "Supported media types"). */
const RULES: { type: OutboundMediaType; mimes: string[]; max: number }[] = [
  { type: 'image', mimes: ['image/jpeg', 'image/png'], max: 5 * MB },
  { type: 'video', mimes: ['video/mp4', 'video/3gpp'], max: 16 * MB },
  { type: 'audio', mimes: ['audio/aac', 'audio/amr', 'audio/mpeg', 'audio/mp4', 'audio/ogg'], max: 16 * MB },
];
export const DOCUMENT_MAX = 100 * MB;
export const INBOUND_MAX = 100 * MB;

/** Decide como um arquivo enviado pelo atendente vai para o WhatsApp. Tudo que não é mídia nativa vira documento. */
export function classifyUpload(mime: string, size: number): { type: OutboundMediaType; max: number } {
  const base = mime.split(';')[0]!.trim().toLowerCase();
  const rule = RULES.find((r) => r.mimes.includes(base));
  // imagem/vídeo acima do limite nativo ainda pode ir como documento
  if (rule && size <= rule.max) return { type: rule.type, max: rule.max };
  return { type: 'document', max: DOCUMENT_MAX };
}

export const MEDIA_TYPES = new Set(['image', 'video', 'audio', 'document', 'sticker']);
