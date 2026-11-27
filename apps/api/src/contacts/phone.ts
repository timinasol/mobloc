/**
 * Telefones no formato wa_id (só dígitos, com DDI).
 * Celulares brasileiros: a Meta às vezes identifica o número SEM o 9º dígito
 * (5531988887777 ↔ 553188887777). Consideramos as duas formas a mesma pessoa.
 */
export function normalizePhone(input: string): string | null {
  let d = input.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 10 || d.length === 11) d = `55${d}`; // digitado sem DDI: assume Brasil
  return d.length >= 10 && d.length <= 15 ? d : null;
}

export function waIdVariants(waId: string): string[] {
  if (!waId.startsWith('55')) return [waId];
  const ddd = waId.slice(2, 4);
  const rest = waId.slice(4);
  if (rest.length === 9 && rest.startsWith('9')) return [waId, `55${ddd}${rest.slice(1)}`];
  if (rest.length === 8 && /^[6-9]/.test(rest)) return [waId, `55${ddd}9${rest}`];
  return [waId];
}
