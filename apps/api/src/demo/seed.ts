/**
 * Dados de demonstração (empresa fictícia "SolarMax Energia").
 * resetDemo() apaga TUDO e recria. Só roda com DEMO_MODE=1.
 */
import bcrypt from 'bcryptjs';
import { createHash } from 'node:crypto';
import type pg from 'pg';
import { config } from '../config.js';
import { encrypt } from '../common/crypto.js';
import type { LocalStorage } from '../media/storage.js';
import { sampleRoofPng } from './sample-image.js';

export const DEMO_PHONE_NUMBER_ID = '100000000000001';
export const DEMO_WABA_ID = 'WABA-DEMO';

// IDs fixos: restaurar os dados não desloga quem está apresentando
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const DEMO_USERS = [
  // gestores veem tudo pelo perfil; sem departamento, não entram no rodízio da distribuição automática
  { id: U(1), name: 'Administrador Demo', email: 'admin@demo.com.br', role: 'admin', depts: [], label: 'Administrador' },
  { id: U(2), name: 'Fernanda Lima', email: 'supervisor@demo.com.br', role: 'supervisor', depts: [], label: 'Supervisora' },
  { id: U(3), name: 'Ana Souza', email: 'ana@demo.com.br', role: 'agent', depts: ['Vendas'], label: 'Atendente · Vendas' },
  { id: U(4), name: 'Bruno Martins', email: 'bruno@demo.com.br', role: 'agent', depts: ['Vendas'], label: 'Atendente · Vendas' },
  { id: U(5), name: 'Carla Nunes', email: 'carla@demo.com.br', role: 'agent', depts: ['Suporte', 'Financeiro'], label: 'Atendente · Suporte e Financeiro' },
] as const;

/** Clientes fictícios, também usados nos "cenários" do simulador. */
export const DEMO_CUSTOMERS = [
  { phone: '5531988887777', name: 'Maria Oliveira' },
  { phone: '5531977776666', name: 'João Pedro Santos' },
  { phone: '5511966665555', name: 'Juliana Costa' },
  { phone: '5531955554444', name: 'Roberto Alves' },
  { phone: '5531944443333', name: 'Patrícia Gomes' },
  { phone: '5531933332222', name: 'Lucas Ferreira' },
  { phone: '5531922221111', name: 'Sol & Cia Revenda' },
  { phone: '5531911110000', name: 'Fernando Rocha' },
];

const TABLES = ['notifications', 'api_keys', 'campaign_recipients', 'campaigns', 'messages', 'conversation_events', 'conversation_tags',
  'contact_tags', 'conversations', 'contacts', 'canned_responses', 'tags', 'templates', 'media_files', 'department_members',
  'users', 'whatsapp_numbers', 'departments', 'webhook_inbox', 'audit_log', 'bot_flows', 'automation_rules', 'outbound_webhooks', 'integrations'];

const ago = (min: number) => new Date(Date.now() - min * 60_000);

const T = (name: string, category: string, status: string, components: unknown[], reason: string | null = null) =>
  ({ name, category, status, components, reason });
const TEMPLATES = [
  T('retorno_orcamento', 'UTILITY', 'APPROVED', [
    { type: 'HEADER', format: 'TEXT', text: 'Orçamento {{1}}' },
    { type: 'BODY', text: 'Olá {{1}}, seu orçamento de {{2}} está pronto! Podemos conversar sobre os detalhes?' },
    { type: 'FOOTER', text: 'SolarMax Energia' },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Sim, pode chamar' }, { type: 'QUICK_REPLY', text: 'Agora não' }] }]),
  T('pedido_enviado', 'UTILITY', 'APPROVED', [
    { type: 'BODY', text: 'Olá {{1}}, seu pedido {{2}} foi enviado! Código de rastreio: {{3}}.' },
    { type: 'FOOTER', text: 'SolarMax Energia' }]),
  T('lembrete_boleto', 'UTILITY', 'APPROVED', [
    { type: 'BODY', text: 'Olá {{1}}, o boleto de {{2}} vence em {{3}}. Se já pagou, desconsidere esta mensagem.' },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Enviar 2ª via' }] }]),
  T('instalacao_agendada', 'UTILITY', 'APPROVED', [
    { type: 'BODY', text: 'Olá {{1}}, sua instalação está agendada para {{2}}. Nossa equipe chega entre 8h e 10h.' },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Confirmar' }, { type: 'QUICK_REPLY', text: 'Remarcar' }] }]),
  T('promo_inverno', 'MARKETING', 'APPROVED', [
    { type: 'BODY', text: 'Olá {{1}}! Neste inverno, kits solares com até 15% de desconto. Quer uma simulação gratuita?' },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero simular' }] }]),
  T('pesquisa_satisfacao', 'MARKETING', 'PENDING', [{ type: 'BODY', text: 'Olá {{1}}, como foi seu atendimento? Responda de 1 a 5.' }]),
  T('oferta_relampago', 'MARKETING', 'REJECTED', [{ type: 'BODY', text: 'CORRA!!! Só hoje!!! Clique já!!!' }], 'Conteúdo promocional enganoso ou excessivo'),
];

export async function resetDemo(db: pg.PoolClient, store: LocalStorage): Promise<void> {
  if (!config().DEMO_MODE) throw new Error('resetDemo só pode rodar com DEMO_MODE=1');
  await db.query(`TRUNCATE ${TABLES.join(", ")} RESTART IDENTITY CASCADE`);
  const q = async <R = any>(sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows as R[];
  const one = async <R = any>(sql: string, p: unknown[] = []) => (await q<R>(sql, p))[0]!;

  // --- departamentos
  const hours = { tz: 'America/Sao_Paulo', days: { mon: [['08:00', '18:00']], tue: [['08:00', '18:00']], wed: [['08:00', '18:00']],
    thu: [['08:00', '18:00']], fri: [['08:00', '18:00']], sat: [['08:00', '12:00']] }, holidays: [] };
  const dept: Record<string, string> = {};
  for (const [name, auto] of [['Vendas', true], ['Suporte', false], ['Financeiro', false]] as const) {
    dept[name] = (await one(
      `INSERT INTO departments (name, auto_assign, max_open_per_agent, business_hours, out_of_hours_msg) VALUES ($1, $2, 5, $3, $4) RETURNING id`,
      [name, auto, hours, 'Olá! Nosso horário é de segunda a sexta, das 8h às 18h, e sábado até 12h. Assim que abrirmos, respondemos você. ☀️'])).id;
  }

  // --- equipe
  const hash = await bcrypt.hash(config().DEMO_PASSWORD, 10);
  for (const u of DEMO_USERS) {
    await q(`INSERT INTO users (id, name, email, password_hash, role, presence) VALUES ($1, $2, $3, $4, $5, 'offline')`,
      [u.id, u.name, u.email, hash, u.role]);
    for (const d of u.depts) await q('INSERT INTO department_members (department_id, user_id) VALUES ($1, $2)', [dept[d], u.id]);
  }
  const [admin, sup, ana, bruno, carla] = DEMO_USERS.map((u) => u.id);

  // --- número (token fictício; o simulador não confere)
  const number = (await one(
    `INSERT INTO whatsapp_numbers (display_name, phone_e164, phone_number_id, waba_id, access_token_enc, default_department_id, quality_rating)
     VALUES ('SolarMax Atendimento', '+553130000000', $1, $2, $3, $4, 'GREEN') RETURNING id`,
    [DEMO_PHONE_NUMBER_ID, DEMO_WABA_ID, encrypt('token-demonstracao'), dept.Vendas])).id;

  // --- templates, etiquetas, atalhos
  const tpl: Record<string, string> = {};
  for (const [i, t] of TEMPLATES.entries()) {
    tpl[t.name] = (await one(
      `INSERT INTO templates (waba_id, meta_template_id, name, language, category, status, components, rejection_reason, quality_score, created_by, submitted_at)
       VALUES ($1, $2, $3, 'pt_BR', $4, $5, $6, $7, $8, $9, now() - interval '10 days') RETURNING id`,
      [DEMO_WABA_ID, `DEMO-TPL-${i}`, t.name, t.category, t.status, JSON.stringify(t.components), t.reason,
       t.status === 'APPROVED' ? 'GREEN' : null, sup])).id;
  }
  const tag: Record<string, string> = {};
  for (const [name, color] of [['VIP', '#f59e0b'], ['Orçamento', '#0ea5e9'], ['Revendedor', '#6366f1'], ['Reclamação', '#ef4444'], ['Pós-venda', '#10b981']]) {
    tag[name!] = (await one('INSERT INTO tags (name, color) VALUES ($1, $2) RETURNING id', [name, color])).id;
  }
  const canned: [string, string, string | null, string | null, number][] = [
    ['boleto', 'Olá {nome}! Segue a 2ª via do seu boleto. Qualquer dúvida, estou à disposição. — {atendente}', null, null, 42],
    ['prazo', 'O prazo de instalação é de 15 a 30 dias após a aprovação do projeto pela distribuidora de energia.', null, null, 31],
    ['pix', 'Nossa chave Pix é o CNPJ 00.000.000/0001-00 (SolarMax Energia Ltda).', dept.Financeiro!, null, 18],
    ['garantia', 'Os painéis têm 25 anos de garantia de performance e o inversor, 10 anos.', dept.Vendas!, null, 12],
    ['visita', 'Podemos agendar uma visita técnica gratuita. Qual o melhor dia e horário para você, {nome}?', dept.Vendas!, null, 9],
    ['obrigada', 'Obrigada pelo contato, {nome}! Seu atendimento {protocolo} foi registrado. 😊', null, ana!, 5],
  ];
  for (const [shortcut, content, d, owner, uses] of canned) {
    await q('INSERT INTO canned_responses (shortcut, content, department_id, owner_user_id, use_count) VALUES ($1, $2, $3, $4, $5)',
      [shortcut, content, d, owner, uses]);
  }

  // --- conversas
  const img = sampleRoofPng();
  const imgKey = store.newKey('inbound', 'image/png');
  await store.put(imgKey, img, 5 * 1024 * 1024);
  const imgId = (await one(
    `INSERT INTO media_files (storage_key, mime_type, size_bytes, sha256, wa_media_id) VALUES ($1, 'image/png', $2, $3, 'DEMO-MEDIA') RETURNING id`,
    [imgKey, img.length, createHash('sha256').update(img).digest('hex')])).id;

  let seq = 0;
  type Msg = { at: number; from: 'c' | 'a' | 'bot' | 'api'; text: string; by?: string; note?: boolean; media?: string; type?: string;
               tpl?: string; payload?: object };
  async function conversation(c: { customer: number; dept: string; status: string; assignee?: string; tags?: string[]; contactTags?: string[];
                                    windowOpen?: boolean; unread?: number; msgs: Msg[]; resolvedAgo?: number; owner?: string }) {
    const cust = DEMO_CUSTOMERS[c.customer]!;
    const contact = (await q(`SELECT id FROM contacts WHERE wa_id = $1`, [cust.phone]))[0] ?? (await one(
      `INSERT INTO contacts (wa_id, phone_e164, profile_name, owner_user_id, opt_in_marketing) VALUES ($1, '+' || $1, $2, $3, true) RETURNING id`,
      [cust.phone, cust.name, c.owner ?? null]));
    const first = Math.max(...c.msgs.map((m) => m.at));
    const lastIn = Math.min(...c.msgs.filter((m) => m.from === 'c').map((m) => m.at));
    const last = c.msgs[c.msgs.length - 1]!;
    const conv = (await one(
      `INSERT INTO conversations (contact_id, whatsapp_number_id, department_id, assignee_id, status, created_at, queued_at, assigned_at,
                                  first_response_at, window_expires_at, last_message_at, last_message_preview, unread_count, resolved_at, resolved_by)
       VALUES ($1, $2, $3, $4::uuid, $5, $6::timestamptz, $6::timestamptz,
               CASE WHEN $4::uuid IS NULL THEN NULL ELSE $6::timestamptz + interval '2 minutes' END,
               $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [contact.id, number, dept[c.dept], c.assignee ?? null, c.status, ago(first),
       c.msgs.some((m) => m.from === 'a') ? ago(first - 3) : null,
       Number.isFinite(lastIn) ? (c.windowOpen === false ? ago(lastIn + 24 * 60 + 60) : new Date(ago(lastIn).getTime() + 24 * 3600e3)) : null,
       ago(last.at), last.text.slice(0, 140), c.unread ?? 0,
       c.resolvedAgo !== undefined ? ago(c.resolvedAgo) : null, c.resolvedAgo !== undefined ? c.assignee : null])).id;
    if (c.windowOpen === false) await q(`UPDATE conversations SET window_expires_at = $2 WHERE id = $1`, [conv, ago(60)]);
    for (const m of c.msgs) {
      const outbound = m.from !== 'c';
      await q(
        `INSERT INTO messages (conversation_id, wamid, direction, sender_type, sender_user_id, type, body, payload, media_id, template_id,
                               is_private, status, sent_at, delivered_at, read_at, created_at)
         VALUES ($1, $2, $3::message_direction, $4::message_sender, $5, $6::message_type, $7, $8, $9, $10, $11, $12::message_status,
                 CASE WHEN $3 = 'outbound' THEN $13::timestamptz END, CASE WHEN $3 = 'outbound' THEN $13::timestamptz END,
                 CASE WHEN $3 = 'outbound' AND $11 = false THEN $13::timestamptz END, $13::timestamptz)`,
        [conv, m.note ? null : `wamid.DEMO${++seq}`, outbound ? 'outbound' : 'inbound',
         { c: 'contact', a: 'agent', bot: 'bot', api: 'system' }[m.from], m.from === 'a' ? m.by : null,
         m.note ? 'note' : m.type ?? (m.media ? 'image' : 'text'), m.text, m.payload ?? {}, m.media ?? null, m.tpl ? tpl[m.tpl] : null,
         !!m.note, outbound ? (m.note ? 'sent' : 'read') : 'received', ago(m.at)]);
    }
    for (const t of c.tags ?? []) await q('INSERT INTO conversation_tags VALUES ($1, $2)', [conv, tag[t]]);
    for (const t of c.contactTags ?? []) await q('INSERT INTO contact_tags VALUES ($1, $2) ON CONFLICT DO NOTHING', [contact.id, tag[t]]);
    return conv as string;
  }
  const tplPayload = (name: string, header: string | null, footer: string | null, buttons: string[], extra: object = {}) =>
    ({ template: { id: tpl[name], name, language: 'pt_BR' }, header, footer, buttons: buttons.map((text) => ({ type: 'QUICK_REPLY', text })), ...extra });

  await conversation({ customer: 0, dept: 'Vendas', status: 'open', assignee: ana, tags: ['Orçamento'], contactTags: ['VIP'], unread: 1, owner: ana, msgs: [
    { at: 95, from: 'c', text: 'Boa tarde! Vocês têm o kit de 550W a pronta entrega?' },
    { at: 93, from: 'a', by: ana, text: 'Boa tarde, Maria! Temos sim. Para quantos painéis seria?' },
    { at: 90, from: 'c', text: 'Uns 20. Esse é o meu telhado, dá certo?', media: imgId },
    { at: 88, from: 'a', by: ana, note: true, text: 'Cliente recorrente, já comprou para a fazenda. Aplicar tabela VIP.' },
    { at: 85, from: 'a', by: ana, text: 'Dá certo sim! Telhado com boa inclinação. Vou montar o orçamento e te envio ainda hoje.' },
    { at: 4, from: 'c', text: 'Perfeito, fico no aguardo! Consegue parcelar em 12x?' }] });
  await conversation({ customer: 1, dept: 'Financeiro', status: 'queued', unread: 2, msgs: [
    { at: 12, from: 'c', text: 'Olá, preciso da segunda via do boleto de novembro' },
    { at: 11, from: 'c', text: 'O meu venceu ontem 😕' }] });
  await conversation({ customer: 2, dept: 'Vendas', status: 'queued', unread: 1, msgs: [
    { at: 6, from: 'c', text: 'Oi! Vi o anúncio de vocês. Fazem financiamento para energia solar em São Paulo?' }] });
  await conversation({ customer: 3, dept: 'Suporte', status: 'open', assignee: carla, tags: ['Pós-venda', 'Reclamação'], msgs: [
    { at: 240, from: 'c', text: 'O inversor está piscando uma luz vermelha desde ontem' },
    { at: 236, from: 'a', by: carla, text: 'Olá, Roberto! Pode me mandar uma foto do visor do inversor?' },
    { at: 230, from: 'c', text: 'Mandei aí. Aparece "Erro 202"' },
    { at: 225, from: 'a', by: carla, text: 'Esse erro é de comunicação com a rede. Vou agendar uma visita técnica sem custo, ainda está na garantia.' },
    { at: 224, from: 'a', by: carla, note: true, text: 'Abrir chamado com o fabricante. Instalação de mar/2025.' },
    { at: 220, from: 'c', text: 'Ótimo, obrigado!' }] });
  await conversation({ customer: 4, dept: 'Vendas', status: 'pending', assignee: bruno, tags: ['Orçamento'], windowOpen: false, msgs: [
    { at: 3 * 1440, from: 'c', text: 'Quanto fica um sistema para uma conta de R$ 600?' },
    { at: 3 * 1440 - 10, from: 'a', by: bruno, text: 'Olá, Patrícia! Para essa conta, um sistema de 5 kWp resolve. Vou preparar o orçamento.' },
    { at: 30, from: 'a', by: bruno, type: 'template', tpl: 'retorno_orcamento', text: 'Olá Patrícia, seu orçamento de 5 kWp está pronto! Podemos conversar sobre os detalhes?',
      payload: tplPayload('retorno_orcamento', 'Orçamento #4521', 'SolarMax Energia', ['Sim, pode chamar', 'Agora não']) }] });
  await conversation({ customer: 5, dept: 'Suporte', status: 'resolved', assignee: carla, resolvedAgo: 1300, tags: ['Pós-venda'], msgs: [
    { at: 1500, from: 'c', text: 'Como faço para acompanhar a geração pelo aplicativo?' },
    { at: 1490, from: 'a', by: carla, text: 'Olá, Lucas! Baixe o app do fabricante e entre com o e-mail cadastrado. Te mandei o passo a passo por e-mail.' },
    { at: 1480, from: 'c', text: 'Consegui! Já estou vendo a geração de hoje. Valeu!' },
    { at: 1478, from: 'a', by: carla, text: 'Que ótimo! Qualquer coisa é só chamar. 😊' }] });
  await conversation({ customer: 6, dept: 'Vendas', status: 'open', assignee: bruno, contactTags: ['Revendedor', 'VIP'], msgs: [
    { at: 50, from: 'c', text: 'Bom dia! Precisamos de 80 painéis para um condomínio. Têm condição para revenda?' },
    { at: 45, from: 'a', by: bruno, text: 'Bom dia! Temos tabela especial para revendedores. Vou chamar nossa supervisora para alinhar o desconto.' },
    { at: 44, from: 'a', by: bruno, note: true, text: '@Fernanda pedido grande, podemos fazer 8%?' },
    { at: 20, from: 'c', text: 'Combinado, aguardo o retorno.' }] });
  const notif = await conversation({ customer: 7, dept: 'Vendas', status: 'pending', contactTags: ['Pós-venda'], msgs: [
    { at: 15, from: 'api', type: 'template', tpl: 'pedido_enviado', text: 'Olá Fernando, seu pedido #8812 foi enviado! Código de rastreio: BR123456789.',
      payload: tplPayload('pedido_enviado', null, 'SolarMax Energia', [], { source: { api_key: 'ERP' } }) }] });

  // --- aviso automático do "ERP" via API
  const key = (await one(`INSERT INTO api_keys (name, key_prefix, key_hash, scopes, created_by, last_used_at)
                          VALUES ('ERP', 'atd_demo1234', $1, '{notifications:send}', $2, now() - interval '15 minutes') RETURNING id`,
    [createHash('sha256').update(`demo-${Date.now()}`).digest('hex'), admin])).id;
  const msg = (await one(`SELECT id FROM messages WHERE conversation_id = $1`, [notif])).id;
  await q(`INSERT INTO notifications (api_key_id, idempotency_key, phone, template_id, template_name, conversation_id, message_id, metadata, created_at)
           VALUES ($1, 'pedido-8812-enviado', $2, $3, 'pedido_enviado', $4, $5, '{"pedido": 8812}', now() - interval '15 minutes')`,
    [key, DEMO_CUSTOMERS[7]!.phone, tpl.pedido_enviado, notif, msg]);
}
