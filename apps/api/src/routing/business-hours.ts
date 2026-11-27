/**
 * Horário de atendimento de um departamento:
 *   { "tz": "America/Sao_Paulo",
 *     "days": { "mon": [["08:00","12:00"],["13:00","18:00"]], "sat": [["08:00","12:00"]] },
 *     "holidays": ["2026-12-25"] }
 * Sem "days" configurado = atende 24h. Dia ausente ou vazio = fechado.
 */
import { z } from 'zod';

export const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Horário no formato HH:MM');

export const BusinessHours = z.object({
  tz: z.string().default('America/Sao_Paulo').refine((tz) => {
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
  }, 'Fuso horário inválido'),
  days: z.partialRecord(z.enum(DAY_KEYS), z.array(z.tuple([HHMM, HHMM]).refine(([a, b]) => a < b, 'Início deve ser antes do fim')).max(4)).optional(),
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(100).default([]),
});
export type BusinessHours = z.infer<typeof BusinessHours>;

function localParts(date: Date, tz: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map((p) => [p.type, p.value]));
  return {
    day: String(parts.weekday).toLowerCase().slice(0, 3) as (typeof DAY_KEYS)[number],
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

export function isOpen(raw: unknown, at = new Date()): boolean {
  const parsed = BusinessHours.safeParse(raw ?? {});
  if (!parsed.success || !parsed.data.days) return true; // sem configuração: sempre aberto
  const h = parsed.data;
  const { day, date, time } = localParts(at, h.tz);
  if (h.holidays.includes(date)) return false;
  return (h.days?.[day] ?? []).some(([start, end]) => time >= start && time < end);
}
