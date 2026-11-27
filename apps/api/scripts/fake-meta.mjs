/**
 * Simulador da Meta para desenvolvimento local, sem número real.
 *  - Faz o papel da Graph API: aceite META_GRAPH_URL=http://localhost:4010 no .env
 *  - Devolve status "delivered" e "read" para a API, como o WhatsApp faria
 *  - Simula cliente:  curl -X POST localhost:4010/simulate -H 'content-type: application/json' \
 *                       -d '{"from":"5531988887777","name":"Maria","text":"Oi!"}'
 *    com foto:  -d '{"from":"...","image":true,"text":"legenda"}'   com PDF: -d '{"from":"...","document":true}'
 * Variáveis: META_APP_SECRET, PHONE_NUMBER_ID, API_URL (padrão http://localhost:3000)
 */
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { deflateSync } from 'node:zlib';

// PNG gerado na hora (gradiente), para simular foto enviada pelo cliente
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function samplePng(w = 480, h = 320) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const i = y * (w * 3 + 1) + 1 + x * 3;
      const sun = Math.hypot(x - w * 0.75, y - h * 0.3) < 40;
      const panel = y > h * 0.55 && ((x >> 5) + (y >> 4)) % 2 === 0;
      raw[i] = sun ? 255 : panel ? 30 : 120 + (y * 100) / h;
      raw[i + 1] = sun ? 200 : panel ? 60 : 170 + (y * 60) / h;
      raw[i + 2] = sun ? 40 : panel ? 120 : 230;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const SAMPLE = { png: samplePng(), pdf: Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF') };
const MIME = { png: 'image/png', pdf: 'application/pdf' };

const PORT = Number(process.env.FAKE_META_PORT ?? 4010);
const API_URL = process.env.API_URL ?? 'http://localhost:3000';
const SECRET = process.env.META_APP_SECRET;
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID ?? '100000000000001';
if (!SECRET) { console.error('defina META_APP_SECRET'); process.exit(1); }

let seq = 0;
const now = () => String(Math.floor(Date.now() / 1000));

const templates = new Map();

async function webhook(value, field = 'messages') {
  const v = field === 'messages'
    ? { messaging_product: 'whatsapp', metadata: { display_phone_number: '5500000000000', phone_number_id: PHONE_NUMBER_ID }, ...value }
    : value;
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'WABA-FAKE', changes: [{ field, value: v }] }] });
  const sig = 'sha256=' + createHmac('sha256', SECRET).update(body).digest('hex');
  const r = await fetch(`${API_URL}/webhooks/meta`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, body });
  if (!r.ok) console.error('webhook recusado', r.status, await r.text());
}

const read = async (req) => { const parts = []; for await (const c of req) parts.push(c); return Buffer.concat(parts); };

createServer(async (req, res) => {
  const raw = await read(req);
  const isJson = (req.headers['content-type'] ?? '').includes('json');
  const body = isJson && raw.length ? JSON.parse(raw) : {};
  res.setHeader('content-type', 'application/json');
  const url = new URL(req.url, 'http://x');

  if (url.pathname === '/simulate') {
    const from = body.from ?? '5531988887777';
    const id = `wamid.FAKEIN${Date.now()}${seq++}`;
    let msg = { type: 'text', text: { body: body.text ?? 'Olá!' } };
    if (body.image) msg = { type: 'image', image: { id: 'FAKEMID-png', mime_type: 'image/png', caption: body.text } };
    if (body.document) msg = { type: 'document', document: { id: 'FAKEMID-pdf', mime_type: 'application/pdf', filename: 'nota-fiscal.pdf', caption: body.text } };
    await webhook({ contacts: [{ profile: { name: body.name ?? 'Cliente Teste' }, wa_id: from }],
      messages: [{ from, id, timestamp: now(), ...msg }] });
    res.end('{"ok":true}');
    return;
  }

  // templates: aprovados automaticamente em ~3s (ou reprovados se o corpo tiver "reprovar")
  const tpl = url.pathname.match(/^\/v[\d.]+\/([^/]+)\/message_templates$/);
  if (tpl) {
    if (req.method === 'POST') {
      const id = `FAKETPL${Date.now()}`;
      const t = { id, name: body.name, language: body.language, category: body.category, components: body.components, status: 'PENDING' };
      templates.set(id, t);
      console.log(`📋 template "${t.name}" enviado para análise`);
      const bodyText = body.components?.find((c) => c.type === 'BODY')?.text ?? '';
      setTimeout(async () => {
        t.status = /reprovar/i.test(bodyText) ? 'REJECTED' : 'APPROVED';
        await webhook({ event: t.status, message_template_id: id, message_template_name: t.name, message_template_language: t.language,
          reason: t.status === 'REJECTED' ? 'INVALID_FORMAT' : 'NONE' }, 'message_template_status_update');
        console.log(`📋 template "${t.name}" → ${t.status}`);
      }, 3000);
      res.end(JSON.stringify({ id, status: 'PENDING', category: body.category }));
      return;
    }
    if (req.method === 'DELETE') {
      for (const [k, t] of templates) if (t.name === url.searchParams.get('name')) templates.delete(k);
      res.end('{"success":true}');
      return;
    }
    res.end(JSON.stringify({ data: [...templates.values()], paging: {} }));
    return;
  }

  // metadados e download de mídia recebida
  const mid = url.pathname.match(/^\/v[\d.]+\/FAKEMID-(\w+)$/);
  if (req.method === 'GET' && mid) {
    const k = mid[1];
    res.end(JSON.stringify({ id: `FAKEMID-${k}`, mime_type: MIME[k], file_size: SAMPLE[k].length, url: `http://${req.headers.host ?? `localhost:${PORT}`}/download/${k}` }));
    return;
  }
  if (req.method === 'GET' && url.pathname.startsWith('/download/')) {
    const k = url.pathname.split('/').pop();
    res.setHeader('content-type', MIME[k] ?? 'application/octet-stream');
    res.end(SAMPLE[k] ?? '');
    return;
  }
  // upload de mídia enviada pelo atendente
  if (req.method === 'POST' && url.pathname.endsWith('/media')) {
    console.log(`↑ upload de mídia (${Math.round(raw.length / 1024)} KB)`);
    res.end(JSON.stringify({ id: `FAKEUP${Date.now()}${seq++}` }));
    return;
  }

  if (req.url?.endsWith('/messages')) {
    if (body.status === 'read') { res.end('{"success":true}'); return; }
    const wamid = `wamid.FAKEOUT${Date.now()}${seq++}`;
    if (body.type === 'template') console.log(`→ para ${body.to}: [template ${body.template?.name}] ${JSON.stringify(body.template?.components ?? [])}`);
    else console.log(`→ para ${body.to}: ${body.text?.body ?? `[${body.type}] ${body[body.type]?.caption ?? body[body.type]?.filename ?? ''}`}`);
    res.end(JSON.stringify({ messaging_product: 'whatsapp', contacts: [{ wa_id: body.to }], messages: [{ id: wamid }] }));
    setTimeout(() => webhook({ statuses: [{ id: wamid, status: 'delivered', timestamp: now(), recipient_id: body.to }] }), 800);
    setTimeout(() => webhook({ statuses: [{ id: wamid, status: 'read', timestamp: now(), recipient_id: body.to }] }), 2500);
    return;
  }
  res.statusCode = 404;
  res.end('{}');
}).listen(PORT, () => console.log(`Meta simulada em http://localhost:${PORT}`));
