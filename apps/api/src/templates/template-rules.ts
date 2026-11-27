/**
 * Regras de templates do WhatsApp, aplicadas antes de mandar para a Meta. Assim o erro aparece
 * na hora e em português, em vez de uma rejeição vaga da Meta horas depois.
 */
import { z } from 'zod';
import type { MetaTemplateSend } from '../meta/meta-client.js';

const VAR = /\{\{\s*(\d+)\s*\}\}/g;

export function variablesOf(text: string | null | undefined): number[] {
  return [...(text ?? '').matchAll(VAR)].map((m) => Number(m[1]));
}

const Button = z.discriminatedUnion('type', [
  z.object({ type: z.literal('QUICK_REPLY'), text: z.string().trim().min(1).max(25, 'Texto do botão: até 25 caracteres') }),
  z.object({ type: z.literal('URL'), text: z.string().trim().min(1).max(25, 'Texto do botão: até 25 caracteres'),
             url: z.string().url('URL inválida').max(2000) }),
  z.object({ type: z.literal('PHONE_NUMBER'), text: z.string().trim().min(1).max(25, 'Texto do botão: até 25 caracteres'),
             phone: z.string().regex(/^\+?\d{10,15}$/, 'Telefone do botão inválido (use +55DDDNÚMERO)') }),
]);

export const TemplateDraft = z.object({
  name: z.string().trim().regex(/^[a-z0-9_]{1,512}$/, 'Nome: só letras minúsculas, números e _ (ex.: confirmacao_pedido)'),
  language: z.string().default('pt_BR'),
  category: z.enum(['MARKETING', 'UTILITY']),
  header: z.string().trim().max(60, 'Cabeçalho: até 60 caracteres').optional().transform((v) => v || undefined),
  body: z.string().trim().min(1, 'O corpo é obrigatório').max(1024, 'Corpo: até 1024 caracteres'),
  footer: z.string().trim().max(60, 'Rodapé: até 60 caracteres').optional().transform((v) => v || undefined),
  buttons: z.array(Button).max(10, 'No máximo 10 botões').default([]),
  examples: z.object({
    header: z.string().trim().optional(),
    body: z.array(z.string().trim()).default([]),
  }).default({ body: [] }),
  wabaId: z.string().optional(),
}).superRefine((t, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });

  const bodyVars = variablesOf(t.body);
  const distinct = [...new Set(bodyVars)].sort((a, b) => a - b);
  if (distinct.some((v, i) => v !== i + 1)) issue('body', 'Variáveis devem ser sequenciais: {{1}}, {{2}}, {{3}}…');
  if (/^\{\{\s*\d+\s*\}\}/.test(t.body) || /\{\{\s*\d+\s*\}\}\s*$/.test(t.body)) {
    issue('body', 'A Meta não aceita variável no início ou no fim do corpo');
  }
  if (/\{\{\s*\d+\s*\}\}\s*\{\{\s*\d+\s*\}\}/.test(t.body)) issue('body', 'Não coloque duas variáveis seguidas');
  if (t.examples.body.length !== distinct.length || t.examples.body.some((e) => !e)) {
    issue('examples', `Informe um exemplo para cada variável do corpo (${distinct.length})`);
  }

  const headerVars = variablesOf(t.header);
  if (headerVars.length > 1 || headerVars.some((v) => v !== 1)) issue('header', 'O cabeçalho aceita só uma variável, {{1}}');
  if (headerVars.length && !t.examples.header) issue('examples', 'Informe um exemplo para a variável do cabeçalho');
  if (variablesOf(t.footer).length) issue('footer', 'O rodapé não aceita variáveis');

  const count = (type: string) => t.buttons.filter((b) => b.type === type).length;
  if (count('URL') > 2) issue('buttons', 'No máximo 2 botões de link');
  if (count('PHONE_NUMBER') > 1) issue('buttons', 'No máximo 1 botão de telefone');
  if (t.buttons.some((b) => b.type === 'URL' && variablesOf(b.url).length)) issue('buttons', 'Links com variável ainda não são suportados');
});
export type TemplateDraft = z.infer<typeof TemplateDraft>;

/** Converte o rascunho no formato de componentes da Graph API. */
export function toMetaComponents(t: TemplateDraft): any[] {
  const comps: any[] = [];
  if (t.header) {
    comps.push({ type: 'HEADER', format: 'TEXT', text: t.header,
      ...(variablesOf(t.header).length ? { example: { header_text: [t.examples.header] } } : {}) });
  }
  comps.push({ type: 'BODY', text: t.body,
    ...(t.examples.body.length ? { example: { body_text: [t.examples.body] } } : {}) });
  if (t.footer) comps.push({ type: 'FOOTER', text: t.footer });
  if (t.buttons.length) {
    comps.push({ type: 'BUTTONS', buttons: t.buttons.map((b) =>
      b.type === 'QUICK_REPLY' ? { type: b.type, text: b.text }
        : b.type === 'URL' ? { type: b.type, text: b.text, url: b.url }
          : { type: b.type, text: b.text, phone_number: b.phone.startsWith('+') ? b.phone : `+${b.phone}` }) });
  }
  return comps;
}

/** Lê os componentes (formato Meta) e diz quantos parâmetros cada parte exige. */
export function describe(components: any[]) {
  const find = (type: string) => components.find((c) => String(c.type).toUpperCase() === type);
  const header = find('HEADER');
  const body = find('BODY');
  const footer = find('FOOTER');
  const buttons = find('BUTTONS')?.buttons ?? [];
  return {
    headerFormat: header ? String(header.format ?? 'TEXT').toUpperCase() : null,
    header: header?.text as string | undefined,
    body: (body?.text ?? '') as string,
    footer: footer?.text as string | undefined,
    buttons: buttons as { type: string; text: string; url?: string; phone_number?: string }[],
    headerVars: new Set(variablesOf(header?.text)).size,
    bodyVars: new Set(variablesOf(body?.text)).size,
  };
}

export function render(text: string | undefined, params: string[]): string | undefined {
  return text?.replace(VAR, (_, n) => params[Number(n) - 1] ?? `{{${n}}}`);
}

export const SendParams = z.object({
  header: z.array(z.string()).default([]),
  body: z.array(z.string()).default([]),
});

/** Parâmetros: a Meta recusa valores vazios, com quebra de linha/tab ou mais de 4 espaços seguidos. */
export function checkParam(v: string): string | null {
  if (!v.trim()) return 'Preencha todas as variáveis';
  if (/[\n\t]/.test(v)) return 'Variáveis não podem ter quebra de linha';
  if (/ {5,}/.test(v)) return 'Variáveis não podem ter mais de 4 espaços seguidos';
  if (v.length > 1024) return 'Variável muito longa';
  return null;
}

export function buildSend(name: string, language: string, header: string[], body: string[]): MetaTemplateSend {
  const components: NonNullable<MetaTemplateSend['components']> = [];
  if (header.length) components.push({ type: 'header', parameters: header.map((text) => ({ type: 'text', text })) });
  if (body.length) components.push({ type: 'body', parameters: body.map((text) => ({ type: 'text', text })) });
  return { name, language: { code: language }, ...(components.length ? { components } : {}) };
}

export class TemplateParamError extends Error {}

/**
 * Valida os parâmetros contra o template e monta: texto renderizado (para mostrar na conversa)
 * e o payload guardado na mensagem, incluindo o bloco `send` no formato da Graph API.
 */
export function prepareTemplateSend(t: { id: string; name: string; language: string; components: any[] },
                                    headerIn: string[], bodyIn: string[]) {
  const parts = describe(t.components);
  if (parts.headerFormat && parts.headerFormat !== 'TEXT') {
    throw new TemplateParamError('Templates com cabeçalho de mídia ainda não são suportados para envio');
  }
  if (headerIn.length !== parts.headerVars || bodyIn.length !== parts.bodyVars) {
    throw new TemplateParamError(
      `O template "${t.name}" precisa de ${parts.headerVars} variável(is) no cabeçalho e ${parts.bodyVars} no corpo`);
  }
  for (const v of [...headerIn, ...bodyIn]) {
    const err = checkParam(v);
    if (err) throw new TemplateParamError(err);
  }
  const header = headerIn.map((v) => v.trim());
  const body = bodyIn.map((v) => v.trim());
  const rendered = render(parts.body, body)!;
  return {
    rendered,
    payload: {
      template: { id: t.id, name: t.name, language: t.language },
      header: render(parts.header, header) ?? null,
      footer: parts.footer ?? null,
      buttons: parts.buttons.map((b) => ({ type: b.type, text: b.text })),
      send: buildSend(t.name, t.language, header, body),
    },
  };
}
