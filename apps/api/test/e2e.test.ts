/**
 * Teste ponta a ponta do fluxo principal, com Postgres e Redis reais e um servidor HTTP
 * falso no lugar da Graph API da Meta.
 *   TEST_DATABASE_ADMIN_URL=postgres://postgres:postgres@127.0.0.1:5433/postgres \
 *   TEST_REDIS_URL=redis://127.0.0.1:6390/15 npm test
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { Redis } from 'ioredis';
import { io as ioClient, type Socket } from 'socket.io-client';

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@127.0.0.1:5433/postgres';
const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6390/15';
const DB_NAME = 'atendimento_e2e';
const APP_SECRET = 'segredo-do-app-meta';
const PHONE_NUMBER_ID = '1098765';
const CUSTOMER = '5531988887777';

// ---------- Graph API falsa ----------
interface GraphCall { path: string; auth: string | undefined; body: any }
const graphCalls: GraphCall[] = [];
const templateCalls: any[] = [];
let remoteTemplates: any[] = [];
const uploads: { type: unknown; name: string; bytes: Buffer; auth: string | undefined }[] = [];
const FAKE_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(2048)]);
const FAKE_PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), randomBytes(512)]);
let graph: Server;
let outCounter = 0;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((res) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => res(s)); });
}

// ---------- helpers ----------
let base = '';
let stopWorker: () => Promise<void>;
let app: any;
let db: pg.Client;
let sign: (b: string, s: string) => string;

async function api(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${base}${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
}

async function postWebhook(payload: unknown, signed = true) {
  const raw = JSON.stringify(payload);
  return fetch(`${base}/webhooks/meta`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(signed ? { 'X-Hub-Signature-256': sign(raw, APP_SECRET) } : {}) },
    body: raw,
  });
}

function inboundPayload(wamid: string, text: string, ts = Math.floor(Date.now() / 1000)) {
  return { object: 'whatsapp_business_account', entry: [{ id: 'WABA1', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: '553199990000', phone_number_id: PHONE_NUMBER_ID },
    contacts: [{ profile: { name: 'Maria Cliente' }, wa_id: CUSTOMER }],
    messages: [{ from: CUSTOMER, id: wamid, timestamp: String(ts), type: 'text', text: { body: text } }],
  } }] }] };
}

function mediaPayload(wamid: string, media: object) {
  return { object: 'whatsapp_business_account', entry: [{ id: 'WABA1', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: '553199990000', phone_number_id: PHONE_NUMBER_ID },
    contacts: [{ profile: { name: 'Maria Cliente' }, wa_id: CUSTOMER }],
    messages: [{ from: CUSTOMER, id: wamid, timestamp: String(Math.floor(Date.now() / 1000)), ...media }],
  } }] }] };
}

async function upload(conversationId: string, token: string, file: Buffer, name: string, mime: string, caption?: string) {
  const form = new FormData();
  form.set('file', new Blob([file], { type: mime }), name);
  if (caption) form.set('caption', caption);
  const res = await fetch(`${base}/api/conversations/${conversationId}/attachments`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  return { status: res.status, json: await res.json() as any };
}

function statusPayload(wamid: string, status: string, extra: object = {}) {
  return { object: 'whatsapp_business_account', entry: [{ id: 'WABA1', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: '553199990000', phone_number_id: PHONE_NUMBER_ID },
    statuses: [{ id: wamid, status, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: CUSTOMER, ...extra }],
  } }] }] };
}

async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, what: string, ms = 8000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const v = await fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timeout esperando: ${what}`);
}

const q = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows;

// ---------- setup ----------
let adminToken = '', agentToken = '', outsiderToken = '';
let salesId = '', supportId = '', agentId = '';
const socketEvents: { event: string; data: any }[] = [];
let socket: Socket;

before(async () => {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${DB_NAME}`);
  await admin.end();
  const dbUrl = new URL(ADMIN_URL); dbUrl.pathname = `/${DB_NAME}`;

  const redis = new Redis(REDIS_URL);
  await redis.flushdb();
  await redis.quit();

  graph = createServer(async (req, res) => {
    const graphBase = `http://127.0.0.1:${(graph.address() as AddressInfo).port}`;
    // --- mídia ---
    if (req.method === 'GET' && req.url?.startsWith('/download/')) {
      graphCalls.push({ path: req.url, auth: req.headers.authorization, body: null });
      if (req.url === '/download/MID-404') { res.statusCode = 404; res.end(); return; }
      res.setHeader('Content-Type', 'image/jpeg'); res.end(FAKE_JPEG); return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/v23.0/MID')) {
      const mid = req.url.split('/').pop();
      graphCalls.push({ path: req.url, auth: req.headers.authorization, body: null });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ url: `${graphBase}/download/${mid}`, mime_type: 'image/jpeg', file_size: FAKE_JPEG.length, id: mid }));
      return;
    }
    if (req.method === 'POST' && req.url === `/v23.0/${PHONE_NUMBER_ID}/media`) {
      const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
      const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': req.headers['content-type']! } }).formData();
      const file = form.get('file') as File;
      uploads.push({ type: form.get('type'), name: file.name, bytes: Buffer.from(await file.arrayBuffer()), auth: req.headers.authorization });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ id: `UPLOADED-${uploads.length}` }));
      return;
    }
    // --- templates (nível WABA) ---
    if (req.url?.startsWith('/v23.0/WABA1/message_templates')) {
      res.setHeader('Content-Type', 'application/json');
      const u = new URL(req.url, graphBase);
      if (req.method === 'POST') {
        const tb = JSON.parse(await readBody(req));
        templateCalls.push({ method: 'POST', body: tb });
        if (tb.name === 'rejeitar_na_meta') {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: { message: 'Invalid parameter', code: 100, error_data: { details: 'Body text is too generic' } } }));
          return;
        }
        res.end(JSON.stringify({ id: `TPL-${templateCalls.length}`, status: 'PENDING', category: tb.category }));
        return;
      }
      if (req.method === 'DELETE') {
        templateCalls.push({ method: 'DELETE', name: u.searchParams.get('name') });
        res.end('{"success":true}');
        return;
      }
      // GET com paginação: a 1ª página aponta para a 2ª
      templateCalls.push({ method: 'GET' });
      const page2 = u.searchParams.get('after') === 'p2';
      const data = page2 ? remoteTemplates.slice(1) : remoteTemplates.slice(0, 1);
      res.end(JSON.stringify({ data, paging: page2 ? {} : { next: `${graphBase}/v23.0/WABA1/message_templates?after=p2` } }));
      return;
    }
    const body = JSON.parse((await readBody(req)) || '{}');
    graphCalls.push({ path: req.url!, auth: req.headers.authorization, body });
    res.setHeader('Content-Type', 'application/json');
    if (body.status === 'read') { res.end(JSON.stringify({ success: true })); return; }
    if (body.text?.body === 'forçar erro permanente') {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: { message: 'Message undeliverable', code: 131026, error_data: { details: 'recipient not on WhatsApp' } } }));
      return;
    }
    res.end(JSON.stringify({ messaging_product: 'whatsapp', contacts: [{ wa_id: body.to }], messages: [{ id: `wamid.OUT${++outCounter}` }] }));
  });
  await new Promise<void>((r) => graph.listen(0, '127.0.0.1', r));

  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: dbUrl.toString(),
    REDIS_URL,
    JWT_SECRET: randomBytes(32).toString('hex'),
    APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    META_APP_SECRET: APP_SECRET,
    META_VERIFY_TOKEN: 'verifica-123',
    META_GRAPH_URL: `http://127.0.0.1:${(graph.address() as AddressInfo).port}`,
    META_GRAPH_VERSION: 'v23.0',
    STORAGE_DIR: await mkdtemp(join(tmpdir(), 'atend-media-')),
  });

  const { migrate } = await import('../dist/db/migrate.js');
  await migrate(process.env.DATABASE_URL!, () => {});
  ({ sign } = await import('../dist/meta/signature.js'));
  const { encrypt } = await import('../dist/common/crypto.js');
  const bcrypt = (await import('bcryptjs')).default;

  db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const hash = await bcrypt.hash('senha-123', 4);
  [{ id: salesId }] = await q(`INSERT INTO departments (name) VALUES ('Vendas') RETURNING id`);
  [{ id: supportId }] = await q(`INSERT INTO departments (name) VALUES ('Suporte') RETURNING id`);
  await q(`INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'admin@x.com', $1, 'admin')`, [hash]);
  [{ id: agentId }] = await q(`INSERT INTO users (name, email, password_hash) VALUES ('Ana', 'ana@x.com', $1) RETURNING id`, [hash]);
  const [{ id: outsiderId }] = await q(`INSERT INTO users (name, email, password_hash) VALUES ('Beto', 'beto@x.com', $1) RETURNING id`, [hash]);
  await q(`INSERT INTO department_members VALUES ($1, $2, false), ($3, $4, false)`, [salesId, agentId, supportId, outsiderId]);
  await q(`INSERT INTO whatsapp_numbers (display_name, phone_e164, phone_number_id, waba_id, access_token_enc, default_department_id)
           VALUES ('Principal', '+553199990000', $1, 'WABA1', $2, $3)`, [PHONE_NUMBER_ID, encrypt('TOKEN-DA-META'), salesId]);

  const { createApp } = await import('../dist/main.js');
  app = await createApp();
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  ({ startWorker: stopWorker } = { startWorker: await (await import('../dist/worker.js')).startWorker() } as any);

  const login = async (email: string) => (await api('/api/auth/login', { body: { email, password: 'senha-123' } })).json.token;
  adminToken = await login('admin@x.com');
  agentToken = await login('ana@x.com');
  outsiderToken = await login('beto@x.com');

  socket = ioClient(base, { auth: { token: agentToken }, transports: ['websocket'] });
  for (const ev of ['message.created', 'message.updated', 'conversation.updated']) {
    socket.on(ev, (data) => socketEvents.push({ event: ev, data }));
  }
  await new Promise<void>((r) => socket.on('connect', () => r()));
});

after(async () => {
  socket?.close();
  await stopWorker?.();
  await app?.close();
  await db?.end();
  graph?.close();
});

// ---------- testes ----------
describe('fluxo principal WhatsApp', () => {
  let conversationId = '';

  it('verifica o webhook com o token correto e recusa o errado', async () => {
    const ok = await fetch(`${base}/webhooks/meta?hub.mode=subscribe&hub.verify_token=verifica-123&hub.challenge=abc`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), 'abc');
    const bad = await fetch(`${base}/webhooks/meta?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=abc`);
    assert.equal(bad.status, 403);
  });

  it('recusa webhook sem assinatura válida', async () => {
    const res = await postWebhook(inboundPayload('wamid.FAKE', 'oi'), false);
    assert.equal(res.status, 403);
    assert.equal((await q('SELECT count(*)::int AS n FROM webhook_inbox'))[0].n, 0);
  });

  it('mensagem recebida cria contato e conversa na fila do departamento padrão', async () => {
    assert.equal((await postWebhook(inboundPayload('wamid.IN1', 'Olá, quero um orçamento'))).status, 200);
    const [conv] = await waitFor(async () => {
      const r = await q(`SELECT * FROM conversations`); return r.length ? r : null;
    }, 'conversa criada');
    conversationId = conv.id;
    assert.equal(conv.status, 'queued');
    assert.equal(conv.department_id, salesId);
    assert.equal(conv.unread_count, 1);
    assert.ok(conv.window_expires_at > new Date(Date.now() + 23 * 3600e3), 'janela de 24h aberta');
    const [contact] = await q('SELECT * FROM contacts');
    assert.equal(contact.profile_name, 'Maria Cliente');
    assert.equal(contact.phone_e164, `+${CUSTOMER}`);
  });

  it('avisa o atendente do departamento em tempo real', async () => {
    const ev = await waitFor(async () => socketEvents.find((e) => e.event === 'message.created'), 'evento socket');
    assert.equal(ev.data.body, 'Olá, quero um orçamento');
    assert.equal(ev.data.conversation_id, conversationId);
  });

  it('webhook não se perde quando a numeração da tabela recomeça (backup restaurado)', async () => {
    const before = (await q('SELECT count(*)::int AS n FROM messages'))[0].n;
    // simula restauração de backup: a sequência volta para trás, mas a fila ainda lembra os ids antigos
    await q(`SELECT setval(pg_get_serial_sequence('webhook_inbox', 'id'), 1, false)`);
    await q(`DELETE FROM webhook_inbox`);
    await postWebhook(inboundPayload('wamid.SEQ1', 'depois do restore'));
    await waitFor(async () => (await q(`SELECT 1 FROM messages WHERE wamid = 'wamid.SEQ1'`)).length, 'mensagem processada');
    assert.equal((await q('SELECT count(*)::int AS n FROM messages'))[0].n, before + 1);
    await q(`DELETE FROM messages WHERE wamid = 'wamid.SEQ1'`);
    await q(`UPDATE conversations SET unread_count = 1`);
  });

  it('ignora webhook repetido (mesmo wamid)', async () => {
    await postWebhook(inboundPayload('wamid.IN1', 'Olá, quero um orçamento'));
    await waitFor(async () => (await q(`SELECT count(*)::int AS n FROM webhook_inbox WHERE processed_at IS NOT NULL`))[0].n === 2, 'reprocessado');
    assert.equal((await q('SELECT count(*)::int AS n FROM messages'))[0].n, 1);
    assert.equal((await q('SELECT unread_count FROM conversations'))[0].unread_count, 1);
  });

  it('lista na fila para o atendente e esconde de outro departamento', async () => {
    const queue = await api('/api/conversations?scope=queue', { token: agentToken });
    assert.equal(queue.status, 200);
    assert.equal(queue.json.length, 1);
    assert.equal(queue.json[0].contact.name, 'Maria Cliente');
    assert.equal(queue.json[0].can_send_free_text, true);
    const other = await api(`/api/conversations/${conversationId}`, { token: outsiderToken });
    assert.equal(other.status, 404);
    const counts = await api('/api/conversations/counts', { token: agentToken });
    assert.deepEqual(counts.json, { mine: 0, queue: 1, all: 1 });
  });

  it('exige login nas rotas da API', async () => {
    assert.equal((await api('/api/conversations')).status, 401);
  });

  it('resposta do atendente assume a conversa e é enviada à Meta', async () => {
    const res = await api(`/api/conversations/${conversationId}/messages`, { token: agentToken, body: { body: 'Claro! Qual produto?' } });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.json.status, 'queued');

    const call = await waitFor(async () => graphCalls.find((c) => c.body.type === 'text'), 'chamada à Graph API');
    assert.equal(call.path, `/v23.0/${PHONE_NUMBER_ID}/messages`);
    assert.equal(call.auth, 'Bearer TOKEN-DA-META');
    assert.deepEqual(call.body.text, { body: 'Claro! Qual produto?', preview_url: true });
    assert.equal(call.body.to, CUSTOMER);

    const [msg] = await waitFor(async () => {
      const r = await q(`SELECT * FROM messages WHERE direction = 'outbound' AND status = 'sent'`); return r.length ? r : null;
    }, 'mensagem marcada como enviada');
    assert.equal(msg.wamid, 'wamid.OUT1');
    const [conv] = await q('SELECT * FROM conversations');
    assert.equal(conv.assignee_id, agentId);
    assert.equal(conv.status, 'open');
    assert.ok(conv.first_response_at);
  });

  it('atualiza status entregue/lida e não regride com status atrasado', async () => {
    await postWebhook(statusPayload('wamid.OUT1', 'delivered'));
    await postWebhook(statusPayload('wamid.OUT1', 'read'));
    await postWebhook(statusPayload('wamid.OUT1', 'sent'));
    await waitFor(async () => (await q('SELECT count(*)::int AS n FROM webhook_inbox WHERE processed_at IS NULL'))[0].n === 0
      && (await q('SELECT count(*)::int AS n FROM webhook_inbox'))[0].n === 5, 'statuses processados');
    const [msg] = await q(`SELECT * FROM messages WHERE wamid = 'wamid.OUT1'`);
    assert.equal(msg.status, 'read');
    assert.ok(msg.delivered_at && msg.read_at);
  });

  it('nota interna não vai para a Meta', async () => {
    const before = graphCalls.length;
    const res = await api(`/api/conversations/${conversationId}/messages`, { token: agentToken, body: { body: 'cliente VIP', isPrivate: true } });
    assert.equal(res.status, 201);
    assert.equal(res.json.is_private, true);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(graphCalls.length, before);
  });

  it('abrir a conversa confirma leitura na Meta', async () => {
    await postWebhook(inboundPayload('wamid.IN2', 'Quero o modelo X'));
    await waitFor(async () => (await q('SELECT unread_count FROM conversations'))[0].unread_count === 1, 'nova não lida');
    const res = await api(`/api/conversations/${conversationId}/read`, { token: agentToken, body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.json.unread_count, 0);
    const call = await waitFor(async () => graphCalls.find((c) => c.body.status === 'read'), 'mark-read');
    assert.equal(call.body.message_id, 'wamid.IN2');
  });

  it('falha permanente da Meta marca a mensagem como falha sem repetir', async () => {
    const res = await api(`/api/conversations/${conversationId}/messages`, { token: agentToken, body: { body: 'forçar erro permanente' } });
    const [msg] = await waitFor(async () => {
      const r = await q(`SELECT * FROM messages WHERE id = $1 AND status = 'failed'`, [res.json.id]); return r.length ? r : null;
    }, 'mensagem com falha');
    assert.equal(msg.error_code, 131026);
    assert.match(msg.error_detail, /undeliverable/);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(graphCalls.filter((c) => c.body.text?.body === 'forçar erro permanente').length, 1);
  });

  it('bloqueia texto livre com a janela de 24h fechada', async () => {
    await q(`UPDATE conversations SET window_expires_at = now() - interval '1 minute'`);
    const res = await api(`/api/conversations/${conversationId}/messages`, { token: agentToken, body: { body: 'oi?' } });
    assert.equal(res.status, 409);
    assert.equal(res.json.code, 'WINDOW_CLOSED');
  });

  it('transfere para outro departamento com nota', async () => {
    const res = await api(`/api/conversations/${conversationId}/transfer`, {
      token: adminToken, body: { departmentId: supportId, note: 'Dúvida técnica' } });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.department_id, supportId);
    assert.equal(res.json.status, 'queued');
    assert.equal(res.json.assignee_id, null);
    // Ana saiu do departamento: não vê mais a conversa
    assert.equal((await api(`/api/conversations/${conversationId}`, { token: agentToken })).status, 404);
    assert.equal((await api(`/api/conversations/${conversationId}`, { token: outsiderToken })).status, 200);
  });

  it('atendente não atribui conversa a outra pessoa', async () => {
    const res = await api(`/api/conversations/${conversationId}/assign`, { token: outsiderToken, body: { assigneeId: agentId } });
    assert.equal(res.status, 403);
  });

  it('encerrar e receber nova mensagem abre outra conversa', async () => {
    const res = await api(`/api/conversations/${conversationId}/status`, { token: adminToken, body: { status: 'resolved' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.status, 'resolved');
    await postWebhook(inboundPayload('wamid.IN3', 'Voltei!'));
    const rows = await waitFor(async () => {
      const r = await q(`SELECT * FROM conversations ORDER BY number`); return r.length === 2 ? r : null;
    }, 'segunda conversa');
    assert.equal(rows[1].status, 'queued');
    assert.equal(rows[1].department_id, salesId);
    const hist = await api(`/api/conversations/${rows[1].id}/history`, { token: adminToken });
    assert.equal(hist.json.length, 1);
  });

  it('cria usuário pela administração e só admin pode', async () => {
    const denied = await api('/api/users', { token: agentToken, body: { name: 'X', email: 'x@x.com', password: '12345678' } });
    assert.equal(denied.status, 403);
    const ok = await api('/api/users', { token: adminToken,
      body: { name: 'Carla', email: 'carla@x.com', password: '12345678', departmentIds: [salesId] } });
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    const bad = await api('/api/users', { token: adminToken, body: { name: 'C', email: 'nao-email', password: '1' } });
    assert.equal(bad.status, 400);
  });
});

describe('mídia', () => {
  let convId = '';
  before(async () => {
    [{ id: convId }] = await q(`SELECT id FROM conversations WHERE status <> 'resolved'`);
  });

  it('baixa a imagem recebida, guarda e serve por link assinado', async () => {
    await postWebhook(mediaPayload('wamid.IMG1', { type: 'image', image: { id: 'MID1', mime_type: 'image/jpeg', caption: 'foto do telhado' } }));
    const [row] = await waitFor(async () => {
      const r = await q(`SELECT * FROM messages WHERE wamid = 'wamid.IMG1' AND media_id IS NOT NULL`); return r.length ? r : null;
    }, 'mídia baixada');
    assert.equal(row.type, 'image');
    assert.equal(row.body, 'foto do telhado');
    const dl = graphCalls.find((c) => c.path === '/download/MID1');
    assert.equal(dl?.auth, 'Bearer TOKEN-DA-META', 'download da Meta exige o token');

    const msgs = await api(`/api/conversations/${convId}/messages`, { token: agentToken });
    const m = msgs.json.find((x: any) => x.id === row.id);
    assert.equal(m.media.mime, 'image/jpeg');
    assert.equal(m.media.size, FAKE_JPEG.length);
    const file = await fetch(`${base}${m.media.url}`);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'image/jpeg');
    assert.ok(Buffer.from(await file.arrayBuffer()).equals(FAKE_JPEG));
    const tampered = await fetch(`${base}${m.media.url.replace(/sig=.../, 'sig=xxx')}`);
    assert.equal(tampered.status, 403);
    const unsigned = await fetch(`${base}/api/media/${row.media_id}`);
    assert.equal(unsigned.status, 403);
    const conv = await api(`/api/conversations/${convId}`, { token: agentToken });
    assert.equal(conv.json.last_message_preview, 'foto do telhado');
  });

  it('mídia que a Meta não entrega fica marcada como indisponível', async () => {
    await postWebhook(mediaPayload('wamid.IMG404', { type: 'image', image: { id: 'MID-404', mime_type: 'image/jpeg' } }));
    const [row] = await waitFor(async () => {
      const r = await q(`SELECT * FROM messages WHERE wamid = 'wamid.IMG404' AND error_detail IS NOT NULL`); return r.length ? r : null;
    }, 'falha registrada');
    assert.match(row.error_detail, /Mídia indisponível/);
    assert.equal(row.media_id, null);
  });

  it('envia imagem anexada: sobe para a Meta e manda com legenda', async () => {
    const res = await upload(convId, agentToken, FAKE_PNG, 'orçamento.png', 'image/png', 'Segue o orçamento');
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.json.type, 'image');
    assert.equal(res.json.media.name, 'orçamento.png');
    const sent = await waitFor(async () => graphCalls.find((c) => c.body?.type === 'image'), 'envio da imagem');
    assert.equal(uploads.length, 1);
    assert.ok(uploads[0]!.bytes.equals(FAKE_PNG), 'arquivo enviado intacto');
    assert.equal(uploads[0]!.type, 'image/png');
    assert.equal(uploads[0]!.auth, 'Bearer TOKEN-DA-META');
    assert.deepEqual(sent.body.image, { id: 'UPLOADED-1', caption: 'Segue o orçamento' });
    await waitFor(async () => (await q(`SELECT status FROM messages WHERE id = $1`, [res.json.id]))[0].status === 'sent', 'status enviado');
    assert.equal((await q('SELECT last_message_preview FROM conversations WHERE id = $1', [convId]))[0].last_message_preview, 'Segue o orçamento');
  });

  it('PDF vai como documento com nome do arquivo', async () => {
    const pdf = Buffer.from('%PDF-1.4 teste');
    const res = await upload(convId, agentToken, pdf, 'Proposta Comercial.pdf', 'application/pdf');
    assert.equal(res.status, 201);
    assert.equal(res.json.type, 'document');
    const sent = await waitFor(async () => graphCalls.find((c) => c.body?.type === 'document'), 'envio do documento');
    assert.deepEqual(sent.body.document, { id: 'UPLOADED-2', filename: 'Proposta Comercial.pdf' });
  });

  it('valida o anexo', async () => {
    const form = new FormData(); form.set('caption', 'sem arquivo');
    const res = await fetch(`${base}/api/conversations/${convId}/attachments`, {
      method: 'POST', headers: { Authorization: `Bearer ${agentToken}` }, body: form });
    assert.equal(res.status, 400);
    const other = await upload(convId, outsiderToken, FAKE_PNG, 'x.png', 'image/png');
    assert.equal(other.status, 404, 'quem não vê a conversa não anexa');
  });
});

describe('templates', () => {
  let convId = '';
  let tplId = '';
  const draft = {
    name: 'retorno_orcamento', category: 'UTILITY', header: 'Orçamento {{1}}',
    body: 'Olá {{1}}, seu orçamento de {{2}} está pronto. Podemos conversar?',
    footer: 'Equipe Comercial',
    buttons: [{ type: 'QUICK_REPLY', text: 'Sim, pode chamar' }, { type: 'QUICK_REPLY', text: 'Agora não' }],
    examples: { header: '#123', body: ['Maria', '20 painéis'] },
  };

  before(async () => {
    [{ id: convId }] = await q(`SELECT id FROM conversations WHERE status <> 'resolved' ORDER BY number LIMIT 1`);
  });

  it('valida o rascunho antes de mandar para a Meta', async () => {
    const start = await api('/api/templates', { token: adminToken, body: { ...draft, body: '{{1}}, seu pedido saiu' , examples: { body: ['x'] } } });
    const end = await api('/api/templates', { token: adminToken, body: { ...draft, header: undefined, body: 'Seu código é {{1}}', examples: { body: ['x'] } } });
    assert.match(JSON.stringify(end.json), /início ou no fim/);
    assert.equal(start.status, 400);
    assert.match(JSON.stringify(start.json), /início ou no fim/);
    const noExample = await api('/api/templates', { token: adminToken, body: { ...draft, examples: { header: '#1', body: ['Maria'] } } });
    assert.equal(noExample.status, 400);
    assert.match(JSON.stringify(noExample.json), /exemplo para cada variável/);
    const skip = await api('/api/templates', { token: adminToken, body: { ...draft, body: 'Oi {{1}} e {{3}} ok', examples: { header: '#1', body: ['a', 'b'] } } });
    assert.match(JSON.stringify(skip.json), /sequenciais/);
    const agent = await api('/api/templates', { token: agentToken, body: draft });
    assert.equal(agent.status, 403);
    assert.equal(templateCalls.length, 0, 'nada foi enviado à Meta');
  });

  it('erro da Meta volta legível', async () => {
    const res = await api('/api/templates', { token: adminToken, body: { ...draft, name: 'rejeitar_na_meta' } });
    assert.equal(res.status, 400);
    assert.match(res.json.message, /A Meta recusou o template: Invalid parameter \(Body text is too generic\)/);
  });

  it('cria template e envia no formato da Meta', async () => {
    const res = await api('/api/templates', { token: adminToken, body: draft });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    tplId = res.json.id;
    assert.equal(res.json.status, 'PENDING');
    assert.equal(res.json.parts.bodyVars, 2);
    const call = templateCalls.at(-1);
    assert.equal(call.body.language, 'pt_BR');
    assert.deepEqual(call.body.components, [
      { type: 'HEADER', format: 'TEXT', text: 'Orçamento {{1}}', example: { header_text: ['#123'] } },
      { type: 'BODY', text: draft.body, example: { body_text: [['Maria', '20 painéis']] } },
      { type: 'FOOTER', text: 'Equipe Comercial' },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Sim, pode chamar' }, { type: 'QUICK_REPLY', text: 'Agora não' }] },
    ]);
    const dup = await api('/api/templates', { token: adminToken, body: draft });
    assert.equal(dup.status, 409);
  });

  it('template pendente não pode ser enviado', async () => {
    const res = await api(`/api/conversations/${convId}/template`, { token: agentToken, body: { templateId: tplId, header: ['#9'], body: ['Maria', 'x'] } });
    assert.equal(res.status, 409);
  });

  it('webhook de aprovação da Meta atualiza o status', async () => {
    await postWebhook({ object: 'whatsapp_business_account', entry: [{ id: 'WABA1', changes: [{ field: 'message_template_status_update',
      value: { event: 'APPROVED', message_template_id: 'TPL-2', message_template_name: 'retorno_orcamento', message_template_language: 'pt_BR', reason: 'NONE' } }] }] });
    await waitFor(async () => (await q('SELECT status FROM templates WHERE id = $1', [tplId]))[0].status === 'APPROVED', 'aprovado');
    const approved = await api('/api/templates?approved=1', { token: agentToken });
    assert.equal(approved.json.length, 1);
  });

  it('com a janela fechada, template é enviado e texto livre continua bloqueado', async () => {
    await q(`UPDATE conversations SET window_expires_at = now() - interval '1 hour' WHERE id = $1`, [convId]);
    const bad = await api(`/api/conversations/${convId}/template`, { token: agentToken, body: { templateId: tplId, header: ['#9'], body: ['Maria'] } });
    assert.equal(bad.status, 400, 'quantidade de variáveis errada');
    const nl = await api(`/api/conversations/${convId}/template`, { token: agentToken, body: { templateId: tplId, header: ['#9'], body: ['Maria', 'a\nb'] } });
    assert.equal(nl.status, 400, 'quebra de linha em variável');

    const res = await api(`/api/conversations/${convId}/template`, { token: agentToken,
      body: { templateId: tplId, header: ['#4521'], body: ['Maria', '20 painéis 550W'] } });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.json.type, 'template');
    assert.equal(res.json.body, 'Olá Maria, seu orçamento de 20 painéis 550W está pronto. Podemos conversar?');
    assert.equal(res.json.payload.header, 'Orçamento #4521');
    assert.equal(res.json.payload.buttons.length, 2);

    const call = await waitFor(async () => graphCalls.find((c) => c.body?.type === 'template'), 'envio do template');
    assert.deepEqual(call.body.template, {
      name: 'retorno_orcamento', language: { code: 'pt_BR' },
      components: [
        { type: 'header', parameters: [{ type: 'text', text: '#4521' }] },
        { type: 'body', parameters: [{ type: 'text', text: 'Maria' }, { type: 'text', text: '20 painéis 550W' }] },
      ],
    });
    await waitFor(async () => (await q('SELECT status FROM messages WHERE id = $1', [res.json.id]))[0].status === 'sent', 'enviado');
    const free = await api(`/api/conversations/${convId}/messages`, { token: agentToken, body: { body: 'e aí?' } });
    assert.equal(free.status, 409, 'janela segue fechada até o cliente responder');
  });

  it('nova conversa por telefone e resposta sem o 9º dígito caem no mesmo contato', async () => {
    const [{ id: numberId }] = await q('SELECT id FROM whatsapp_numbers');
    const bad = await api('/api/conversations/start', { token: agentToken,
      body: { whatsappNumberId: numberId, phone: '123', templateId: tplId, header: ['#1'], body: ['a', 'b'] } });
    assert.equal(bad.status, 400);

    const res = await api('/api/conversations/start', { token: agentToken,
      body: { whatsappNumberId: numberId, phone: '(31) 97777-6666', name: 'Rafael Lima', templateId: tplId, header: ['#77'], body: ['Rafael', '10 painéis'] } });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.json.contact.wa_id, '5531977776666');
    assert.equal(res.json.contact.name, 'Rafael Lima');
    assert.equal(res.json.assignee_id, agentId);
    assert.equal(res.json.status, 'pending');
    await waitFor(async () => graphCalls.find((c) => c.body?.type === 'template' && c.body.to === '5531977776666'), 'template ao novo contato');

    // a Meta identifica esse cliente sem o 9: 553177776666
    const reply = inboundPayload('wamid.RAFA1', 'Sim, pode chamar');
    reply.entry[0]!.changes[0]!.value.messages[0]!.from = '553177776666';
    reply.entry[0]!.changes[0]!.value.contacts[0]!.wa_id = '553177776666';
    await postWebhook(reply);
    await waitFor(async () => (await q(`SELECT 1 FROM messages WHERE wamid = 'wamid.RAFA1'`)).length, 'resposta');
    const contacts = await q(`SELECT * FROM contacts WHERE wa_id LIKE '5531%7777%6666' OR wa_id LIKE '553177776666'`);
    assert.equal(contacts.length, 1, 'não duplicou o contato');
    assert.equal(contacts[0].wa_id, '553177776666', 'adotou o id oficial da Meta');
    assert.equal(contacts[0].name, 'Rafael Lima');
    const conv = await api(`/api/conversations/${res.json.id}`, { token: agentToken });
    assert.equal(conv.json.can_send_free_text, true, 'resposta do cliente reabriu a janela');
    assert.equal(conv.json.unread_count, 1);
  });

  it('sincroniza com a Meta (com paginação) e remove o que sumiu de lá', async () => {
    remoteTemplates = [
      { id: 'TPL-2', name: 'retorno_orcamento', language: 'pt_BR', status: 'APPROVED', category: 'UTILITY',
        components: [{ type: 'BODY', text: 'Olá {{1}}, seu orçamento de {{2}} está pronto. Podemos conversar?' }], quality_score: { score: 'GREEN' } },
      { id: 'TPL-99', name: 'boas_vindas', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING',
        components: [{ type: 'BODY', text: 'Bem-vindo à nossa loja!' }] },
    ];
    await q(`INSERT INTO templates (waba_id, meta_template_id, name, language, category, status, components)
             VALUES ('WABA1', 'TPL-OLD', 'antigo', 'pt_BR', 'UTILITY', 'APPROVED', '[]')`);
    const res = await api('/api/templates/sync', { token: adminToken, body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.json.synced, 2);
    const rows = await q('SELECT name, status, quality_score FROM templates ORDER BY name');
    assert.deepEqual(rows.map((r) => r.name), ['boas_vindas', 'retorno_orcamento']);
    assert.equal(rows[1].quality_score, 'GREEN');
  });

  it('exclui na Meta e aqui', async () => {
    const [{ id }] = await q(`SELECT id FROM templates WHERE name = 'boas_vindas'`);
    const res = await fetch(`${base}/api/templates/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${adminToken}` } });
    assert.equal(res.status, 200);
    assert.deepEqual(templateCalls.at(-1), { method: 'DELETE', name: 'boas_vindas' });
    assert.equal((await q(`SELECT 1 FROM templates WHERE name = 'boas_vindas'`)).length, 0);
  });
});

describe('respostas rápidas e etiquetas', () => {
  let convId = '';
  before(async () => {
    [{ id: convId }] = await q(`SELECT c.id FROM conversations c JOIN departments d ON d.id = c.department_id
                                 WHERE c.status <> 'resolved' AND d.name = 'Vendas' ORDER BY c.number LIMIT 1`);
  });

  it('atendente cria resposta pessoal; só supervisor/admin criam global ou de departamento', async () => {
    const mine = await api('/api/canned-responses', { token: agentToken, body: { shortcut: '/Pix', content: 'Nossa chave Pix é o CNPJ.' } });
    assert.equal(mine.status, 201, JSON.stringify(mine.json));
    assert.equal(mine.json.shortcut, 'pix', 'normaliza: sem barra e minúsculo');
    assert.equal(mine.json.scope, 'personal');
    const glob = await api('/api/canned-responses', { token: agentToken, body: { shortcut: 'oi', content: 'x', scope: 'global' } });
    assert.equal(glob.status, 403);
    const bad = await api('/api/canned-responses', { token: agentToken, body: { shortcut: 'com espaço', content: 'x' } });
    assert.equal(bad.status, 400);
    const g = await api('/api/canned-responses', { token: adminToken,
      body: { shortcut: 'boleto', content: 'Olá {nome}, segue a 2ª via do boleto.', scope: 'global' } });
    assert.equal(g.status, 201);
    const d = await api('/api/canned-responses', { token: adminToken,
      body: { shortcut: 'tecnico', content: 'Vou chamar o técnico.', scope: 'department', departmentId: supportId } });
    assert.equal(d.status, 201);
    const dup = await api('/api/canned-responses', { token: adminToken, body: { shortcut: 'boleto', content: 'y', scope: 'global' } });
    assert.equal(dup.status, 409);
  });

  it('cada um vê as suas, as globais e as do seu departamento', async () => {
    const ana = await api('/api/canned-responses', { token: agentToken });
    assert.deepEqual(ana.json.map((r: any) => r.shortcut).sort(), ['boleto', 'pix']);
    const beto = await api('/api/canned-responses', { token: outsiderToken });
    assert.deepEqual(beto.json.map((r: any) => r.shortcut).sort(), ['boleto', 'tecnico'], 'Beto (Suporte) não vê a pessoal da Ana');
  });

  it('só o dono edita a pessoal; global só supervisor/admin', async () => {
    const all = (await api('/api/canned-responses', { token: agentToken })).json;
    const pix = all.find((r: any) => r.shortcut === 'pix');
    const boleto = all.find((r: any) => r.shortcut === 'boleto');
    const byOther = await api(`/api/canned-responses/${pix.id}`, { method: 'PATCH', token: outsiderToken, body: { content: 'hack' } });
    assert.equal(byOther.status, 403);
    const own = await api(`/api/canned-responses/${pix.id}`, { method: 'PATCH', token: agentToken, body: { content: 'Chave Pix: CNPJ 00.000.000/0001-00' } });
    assert.equal(own.status, 200);
    assert.equal(own.json.content, 'Chave Pix: CNPJ 00.000.000/0001-00');
    const agentGlobal = await api(`/api/canned-responses/${boleto.id}`, { method: 'DELETE', token: agentToken });
    assert.equal(agentGlobal.status, 403);
    await fetch(`${base}/api/canned-responses/${boleto.id}/used`, { method: 'POST', headers: { Authorization: `Bearer ${agentToken}` } });
    const after = (await api('/api/canned-responses', { token: agentToken })).json;
    assert.equal(after[0].shortcut, 'boleto', 'mais usada aparece primeiro');
  });

  it('etiquetas: só supervisor/admin criam, nome sem duplicar', async () => {
    assert.equal((await api('/api/tags', { token: agentToken, body: { name: 'VIP' } })).status, 403);
    const vip = await api('/api/tags', { token: adminToken, body: { name: 'VIP', color: '#f59e0b' } });
    assert.equal(vip.status, 201);
    assert.equal((await api('/api/tags', { token: adminToken, body: { name: 'vip' } })).status, 409);
    assert.equal((await api('/api/tags', { token: adminToken, body: { name: 'Orçamento', color: '#zzz' } })).status, 400);
    assert.equal((await api('/api/tags', { token: adminToken, body: { name: 'Orçamento', color: '#0ea5e9' } })).status, 201);
  });

  it('atendente etiqueta conversa e contato; filtro e tempo real funcionam', async () => {
    const tags = (await api('/api/tags', { token: agentToken })).json;
    const vip = tags.find((t: any) => t.name === 'VIP');
    const orc = tags.find((t: any) => t.name === 'Orçamento');
    socketEvents.length = 0;
    const r1 = await api(`/api/conversations/${convId}/tags`, { token: agentToken, body: { tagId: orc.id } });
    assert.equal(r1.status, 200, JSON.stringify(r1.json));
    assert.deepEqual(r1.json.tags.map((t: any) => t.name), ['Orçamento']);
    const r2 = await api(`/api/conversations/${convId}/tags`, { token: agentToken, body: { tagId: vip.id, target: 'contact' } });
    assert.deepEqual(r2.json.contact_tags.map((t: any) => t.name), ['VIP']);
    const ev = await waitFor(async () => socketEvents.find((e) => e.event === 'conversation.updated' && e.data.contact_tags?.length), 'evento');
    assert.equal(ev.data.id, convId);

    const filtered = await api(`/api/conversations?scope=all&tagId=${vip.id}`, { token: agentToken });
    assert.deepEqual(filtered.json.map((c: any) => c.id), [convId], 'filtra pela etiqueta do contato');
    const counts = (await api('/api/tags', { token: agentToken })).json.find((t: any) => t.name === 'VIP');
    assert.equal(counts.contact_count, 1);

    const del = await fetch(`${base}/api/conversations/${convId}/tags/${orc.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${agentToken}` } });
    assert.equal(del.status, 200);
    assert.deepEqual(((await del.json()) as any).tags, []);
    const outsider = await api(`/api/conversations/${convId}/tags`, { token: outsiderToken, body: { tagId: orc.id } });
    assert.equal(outsider.status, 404, 'quem não vê a conversa não etiqueta');
  });
});

describe('distribuição automática e horário', () => {
  let deptId = '';
  const tok: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const PLANTAO = '2000';
  const msg = (from: string, wamid: string, text: string) => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA1', changes: [{
    field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '553130000000', phone_number_id: PLANTAO },
      contacts: [{ profile: { name: `Cliente ${from.slice(-4)}` }, wa_id: from }],
      messages: [{ from, id: wamid, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }] } }] }] });
  const convOf = async (from: string) =>
    (await q(`SELECT c.* FROM conversations c JOIN contacts ct ON ct.id = c.contact_id
               WHERE ct.wa_id = $1 ORDER BY c.number DESC LIMIT 1`, [from]))[0];
  const presence = (who: string, p: string) => api('/api/auth/presence', { method: 'PATCH', token: tok[who], body: { presence: p } });

  before(async () => {
    const { encrypt } = await import('../dist/common/crypto.js');
    const bcrypt = (await import('bcryptjs')).default;
    const hash = await bcrypt.hash('senha-123', 4);
    [{ id: deptId }] = await q(`INSERT INTO departments (name) VALUES ('Plantão') RETURNING id`);
    await q(`INSERT INTO whatsapp_numbers (display_name, phone_e164, phone_number_id, waba_id, access_token_enc, default_department_id)
             VALUES ('Plantão', '+553130000000', $1, 'WABA1', $2, $3)`, [PLANTAO, encrypt('TOKEN-DA-META'), deptId]);
    for (const n of ['p1', 'p2']) {
      [{ id: ids[n] }] = await q(`INSERT INTO users (name, email, password_hash, presence) VALUES ($1, $2, $3, 'offline') RETURNING id`,
        [n.toUpperCase(), `${n}@x.com`, hash]);
      await q('INSERT INTO department_members (department_id, user_id) VALUES ($1, $2)', [deptId, ids[n]]);
      tok[n] = (await api('/api/auth/login', { body: { email: `${n}@x.com`, password: 'senha-123' } })).json.token;
    }
  });

  it('só admin configura; horário inválido é recusado', async () => {
    assert.equal((await api(`/api/departments/${deptId}`, { method: 'PATCH', token: agentToken, body: { autoAssign: true } })).status, 403);
    const bad = await api(`/api/departments/${deptId}`, { method: 'PATCH', token: adminToken,
      body: { businessHours: { days: { mon: [['18:00', '08:00']] } } } });
    assert.equal(bad.status, 400);
    const ok = await api(`/api/departments/${deptId}`, { method: 'PATCH', token: adminToken, body: { autoAssign: true, maxOpenPerAgent: 1 } });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.auto_assign, true);
  });

  it('sem ninguém disponível, a conversa espera na fila', async () => {
    await postWebhook(msg('5531911110001', 'wamid.P1', 'oi'));
    const c = await waitFor(async () => convOf('5531911110001'), 'conversa');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal((await convOf('5531911110001')).status, 'queued');
    assert.equal(c.assignee_id, null);
  });

  it('ficar disponível puxa a fila; distribui um para cada respeitando o limite', async () => {
    assert.equal((await presence('p1', 'online')).status, 200);
    await waitFor(async () => (await convOf('5531911110001')).assignee_id === ids.p1, 'P1 recebe a que esperava');
    await presence('p2', 'online');
    await postWebhook(msg('5531911110002', 'wamid.P2', 'oi'));
    await waitFor(async () => (await convOf('5531911110002'))?.assignee_id === ids.p2, 'P2 recebe a segunda');
    await postWebhook(msg('5531911110003', 'wamid.P3', 'oi'));
    await waitFor(async () => convOf('5531911110003'), 'terceira');
    await new Promise((r) => setTimeout(r, 400));
    const third = await convOf('5531911110003');
    assert.equal(third.assignee_id, null, 'os dois estão no limite (1)');
    assert.equal(third.status, 'queued');
    const ev = (await q(`SELECT data FROM conversation_events WHERE conversation_id = $1 AND kind = 'assigned'`,
      [(await convOf('5531911110001')).id]))[0];
    assert.equal(ev.data.auto, true);
  });

  it('encerrar libera vaga e a fila anda', async () => {
    const first = await convOf('5531911110001');
    const r = await api(`/api/conversations/${first.id}/status`, { token: tok.p1, body: { status: 'resolved' } });
    assert.equal(r.status, 200);
    await waitFor(async () => (await convOf('5531911110003')).assignee_id === ids.p1, 'terceira vai para P1');
  });

  it('"aguardando cliente" não ocupa vaga; pausa não recebe', async () => {
    await presence('p2', 'away');
    const second = await convOf('5531911110002');
    await api(`/api/conversations/${second.id}/status`, { token: tok.p2, body: { status: 'pending' } });
    const third = await convOf('5531911110003');
    await api(`/api/conversations/${third.id}/status`, { token: tok.p1, body: { status: 'pending' } });
    await postWebhook(msg('5531911110004', 'wamid.P4', 'oi'));
    await waitFor(async () => (await convOf('5531911110004'))?.assignee_id === ids.p1, 'P1 recebe (pendente não conta)');
    await postWebhook(msg('5531911110005', 'wamid.P5', 'oi'));
    await waitFor(async () => convOf('5531911110005'), 'quinta');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal((await convOf('5531911110005')).assignee_id, null, 'P2 em pausa, P1 no limite');
    await presence('p2', 'online');
    await waitFor(async () => (await convOf('5531911110005')).assignee_id === ids.p2, 'P2 volta e recebe');
  });

  it('fora do horário responde a mensagem automática uma vez por conversa', async () => {
    const r = await api(`/api/departments/${deptId}`, { method: 'PATCH', token: adminToken, body: {
      businessHours: { tz: 'America/Sao_Paulo', days: {} },
      outOfHoursMsg: 'Olá! Nosso horário é de seg a sex, 8h às 18h. Responderemos assim que possível.' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    await presence('p1', 'away'); await presence('p2', 'away');
    await postWebhook(msg('5531911110006', 'wamid.P6', 'tem alguém aí?'));
    const call = await waitFor(async () => graphCalls.find((c) => c.body?.to === '5531911110006'), 'resposta automática');
    assert.match(call.body.text.body, /Nosso horário/);
    await postWebhook(msg('5531911110006', 'wamid.P6b', 'alô?'));
    await waitFor(async () => (await q(`SELECT 1 FROM messages WHERE wamid = 'wamid.P6b'`)).length, 'segunda msg');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(graphCalls.filter((c) => c.body?.to === '5531911110006').length, 1, 'não repete');
    const [bot] = await q(`SELECT m.sender_type, m.status FROM messages m JOIN conversations c ON c.id = m.conversation_id
                            JOIN contacts ct ON ct.id = c.contact_id WHERE ct.wa_id = '5531911110006' AND m.direction = 'outbound'`);
    assert.equal(bot.sender_type, 'bot');
  });
});

describe('API de notificações', () => {
  let key = '';
  let keyId = '';
  const notify = async (body: unknown, k = key, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}/api/v1/notifications`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${k}`, ...headers }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() as any };
  };

  before(async () => {
    // garante um template aprovado conhecido
    await q(`INSERT INTO templates (waba_id, meta_template_id, name, language, category, status, components)
             VALUES ('WABA1', 'TPL-PED', 'pedido_enviado', 'pt_BR', 'UTILITY', 'APPROVED', $1)
             ON CONFLICT (waba_id, name, language) DO NOTHING`,
      [JSON.stringify([{ type: 'BODY', text: 'Olá {{1}}, seu pedido {{2}} foi enviado! Rastreio: {{3}}.' }])]);
    await q(`INSERT INTO templates (waba_id, meta_template_id, name, language, category, status, components)
             VALUES ('WABA1', 'TPL-PROMO', 'promo_mes', 'pt_BR', 'MARKETING', 'APPROVED', $1)`,
      [JSON.stringify([{ type: 'BODY', text: 'Ofertas do mês para você!' }])]);
  });

  it('só admin cria chave; a chave aparece uma única vez', async () => {
    assert.equal((await api('/api/api-keys', { token: agentToken, body: { name: 'ERP' } })).status, 403);
    const r = await api('/api/api-keys', { token: adminToken, body: { name: 'ERP Sankhya' } });
    assert.equal(r.status, 201);
    key = r.json.key; keyId = r.json.id;
    assert.match(key, /^atd_[\w-]{32}$/);
    const list = await api('/api/api-keys', { token: adminToken });
    assert.equal(list.json[0].key, undefined, 'listagem nunca devolve a chave');
    assert.equal(list.json[0].key_prefix, key.slice(0, 12));
    const [row] = await q('SELECT key_hash FROM api_keys WHERE id = $1', [keyId]);
    assert.notEqual(row.key_hash, key, 'guarda só o hash');
  });

  it('recusa sem chave, chave errada ou login de usuário', async () => {
    assert.equal((await notify({ phone: '31999990000', template: 'pedido_enviado' }, '')).status, 401);
    assert.equal((await notify({ phone: '31999990000', template: 'pedido_enviado' }, 'atd_errada')).status, 401);
    assert.equal((await notify({ phone: '31999990000', template: 'pedido_enviado' }, adminToken)).status, 401);
  });

  it('envia aviso para cliente novo e acompanha o status', async () => {
    const r = await notify({ phone: '(31) 98123-4567', name: 'Bruno Dias', template: 'pedido_enviado',
      variables: { 1: 'Bruno', 2: '#8812', 3: 'BR123456789' }, metadata: { pedido: 8812 } });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.ok(['queued', 'sent'].includes(r.json.status), 'o worker pode ter enviado antes da resposta');
    assert.equal(r.json.phone, '5531981234567');
    assert.deepEqual(r.json.metadata, { pedido: 8812 });
    const call = await waitFor(async () => graphCalls.find((c) => c.body?.to === '5531981234567'), 'envio à Meta');
    assert.equal(call.body.template.name, 'pedido_enviado');
    assert.deepEqual(call.body.template.components[0].parameters.map((p: any) => p.text), ['Bruno', '#8812', 'BR123456789']);
    const sent = await waitFor(async () => {
      const s = await fetch(`${base}/api/v1/notifications/${r.json.id}`, { headers: { Authorization: `Bearer ${key}` } });
      const j: any = await s.json(); return j.status === 'sent' ? j : null;
    }, 'status enviado');
    assert.ok(sent.sentAt);
    const conv = (await q('SELECT status, assignee_id FROM conversations WHERE id = $1', [r.json.conversationId]))[0];
    assert.equal(conv.status, 'pending', 'aviso não entra na fila de ninguém');
    assert.equal(conv.assignee_id, null);
  });

  it('cliente respondeu o aviso: conversa entra na fila do departamento', async () => {
    const reply = inboundPayload('wamid.BRUNO1', 'Não recebi ainda, pode verificar?');
    reply.entry[0]!.changes[0]!.value.messages[0]!.from = '5531981234567';
    reply.entry[0]!.changes[0]!.value.contacts[0]!.wa_id = '5531981234567';
    await postWebhook(reply);
    const conv = await waitFor(async () => {
      const r = await q(`SELECT c.status FROM conversations c JOIN contacts ct ON ct.id = c.contact_id
                          WHERE ct.wa_id = '5531981234567' AND c.status = 'queued'`); return r[0];
    }, 'conversa na fila');
    assert.equal(conv.status, 'queued');
  });

  it('idempotência: repetir a mesma chamada não envia duas vezes', async () => {
    const body = { phone: '31981234000', template: 'pedido_enviado', variables: ['Ana', '#9', 'X1'], idempotencyKey: 'pedido-9-enviado' };
    const [a, b] = await Promise.all([notify(body), notify(body)]);
    assert.deepEqual([a.status, b.status].sort(), [200, 202]);
    assert.equal(a.json.id, b.json.id);
    const viaHeader = await notify({ ...body, idempotencyKey: undefined }, key, { 'Idempotency-Key': 'pedido-9-enviado' });
    assert.equal(viaHeader.status, 200);
    assert.equal(viaHeader.json.id, a.json.id);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(graphCalls.filter((c) => c.body?.to === '5531981234000').length, 1);
  });

  it('erros claros com código para o sistema externo tratar', async () => {
    const t = await notify({ phone: '31981234001', template: 'nao_existe' });
    assert.equal(t.status, 404); assert.equal(t.json.code, 'TEMPLATE_NOT_FOUND');
    const v = await notify({ phone: '31981234001', template: 'pedido_enviado', variables: ['só uma'] });
    assert.equal(v.status, 400); assert.equal(v.json.code, 'INVALID_VARIABLES');
    const p = await notify({ phone: '12345678', template: 'pedido_enviado', variables: ['a', 'b', 'c'] });
    assert.equal(p.status, 400); assert.equal(p.json.code, 'INVALID_PHONE');
    await q(`UPDATE templates SET status = 'PAUSED' WHERE name = 'pedido_enviado'`);
    const paused = await notify({ phone: '31981234001', template: 'pedido_enviado', variables: ['a', 'b', 'c'] });
    assert.equal(paused.json.code, 'TEMPLATE_NOT_APPROVED');
    await q(`UPDATE templates SET status = 'APPROVED' WHERE name = 'pedido_enviado'`);
    await q(`UPDATE contacts SET opt_out_at = now() WHERE wa_id = '5531981234567'`);
    const promo = await notify({ phone: '31981234567', template: 'promo_mes' });
    assert.equal(promo.status, 409); assert.equal(promo.json.code, 'CONTACT_OPTED_OUT');
    const utility = await notify({ phone: '31981234567', template: 'pedido_enviado', variables: ['a', 'b', 'c'] });
    assert.equal(utility.status, 202, 'aviso de utilidade continua permitido');
  });

  it('admin vê o histórico; chave revogada para de funcionar', async () => {
    const recent = await api('/api/notifications', { token: adminToken });
    assert.ok(recent.json.length >= 3);
    assert.equal(recent.json[0].apiKeyName, 'ERP Sankhya');
    assert.equal((await api('/api/notifications', { token: agentToken })).status, 403);
    const del = await fetch(`${base}/api/api-keys/${keyId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${adminToken}` } });
    assert.equal(del.status, 200);
    assert.equal((await notify({ phone: '31981234002', template: 'pedido_enviado', variables: ['a', 'b', 'c'] })).status, 401);
  });
});
