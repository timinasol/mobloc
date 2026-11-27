import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';

/**
 * URLs assinadas para mídia: <img>/<audio> não mandam o cabeçalho Authorization,
 * então o link carrega uma assinatura com validade. Só é gerado para quem já
 * podia ver a mensagem (listagem autorizada ou evento enviado à sala certa).
 */
const TTL_SECONDS = 12 * 3600;

function sig(id: string, exp: number): string {
  return createHmac('sha256', config().JWT_SECRET).update(`media:${id}:${exp}`).digest('base64url');
}

export function signedMediaUrl(id: string, now = Date.now()): string {
  // arredonda a validade para a hora cheia: a URL fica estável e o navegador aproveita o cache
  const exp = Math.ceil(now / 1000 / 3600) * 3600 + TTL_SECONDS;
  return `/api/media/${id}?exp=${exp}&sig=${sig(id, exp)}`;
}

export function verifyMediaSignature(id: string, exp: string | undefined, s: string | undefined): boolean {
  const e = Number(exp);
  if (!s || !Number.isFinite(e) || e < Date.now() / 1000) return false;
  const a = Buffer.from(sig(id, e));
  const b = Buffer.from(s);
  return a.length === b.length && timingSafeEqual(a, b);
}
