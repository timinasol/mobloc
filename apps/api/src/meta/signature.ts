import { createHmac, timingSafeEqual } from 'node:crypto';

/** Valida o cabeçalho X-Hub-Signature-256 enviado pela Meta (HMAC-SHA256 do corpo bruto). */
export function isValidSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header?.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const received = Buffer.from(header.slice(7), 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function sign(rawBody: Buffer | string, appSecret: string): string {
  return 'sha256=' + createHmac('sha256', appSecret).update(rawBody).digest('hex');
}
