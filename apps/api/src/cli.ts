/**
 * Comandos de administração:
 *   node dist/cli.js migrate
 *   node dist/cli.js create-admin --name "Fulano" --email a@b.com --password 'senha-forte'
 *   node dist/cli.js create-department --name Vendas
 *   META_ACCESS_TOKEN=... node dist/cli.js add-number --name Principal --phone +5531... \
 *        --phone-number-id 123 --waba-id 456 --department Vendas
 *   META_ACCESS_TOKEN=... node dist/cli.js set-token --phone-number-id 123
 * O token da Meta vem da variável META_ACCESS_TOKEN (não fica no histórico do shell como argumento).
 */
import { parseArgs } from 'node:util';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import { config } from './config.js';
import { encrypt } from './common/crypto.js';
import { migrate } from './db/migrate.js';

const [cmd, ...rest] = process.argv.slice(2);
const { values: a } = parseArgs({
  args: rest,
  options: {
    name: { type: 'string' }, email: { type: 'string' }, password: { type: 'string' },
    phone: { type: 'string' }, 'phone-number-id': { type: 'string' }, 'waba-id': { type: 'string' },
    department: { type: 'string' },
  },
});

function need(v: string | undefined, flag: string): string {
  if (!v) { console.error(`faltou --${flag}`); process.exit(2); }
  return v;
}
function token(): string {
  const t = process.env.META_ACCESS_TOKEN;
  if (!t) { console.error('defina META_ACCESS_TOKEN no ambiente'); process.exit(2); }
  return t;
}

const db = new pg.Client({ connectionString: config().DATABASE_URL });

async function main() {
  if (cmd === 'migrate') { await migrate(config().DATABASE_URL); return; }
  await db.connect();
  switch (cmd) {
    case 'create-admin': {
      const hash = await bcrypt.hash(need(a.password, 'password'), 10);
      const r = await db.query(
        `INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, 'admin')
         ON CONFLICT (email) DO UPDATE SET password_hash = excluded.password_hash, role = 'admin', is_active = true
         RETURNING id`, [need(a.name, 'name'), need(a.email, 'email'), hash]);
      console.log(`admin pronto: ${r.rows[0].id}`);
      break;
    }
    case 'create-department': {
      const r = await db.query(
        `INSERT INTO departments (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET is_active = true RETURNING id`,
        [need(a.name, 'name')]);
      console.log(`departamento pronto: ${r.rows[0].id}`);
      break;
    }
    case 'add-number': {
      let deptId: string | null = null;
      if (a.department) {
        deptId = (await db.query('SELECT id FROM departments WHERE name = $1', [a.department])).rows[0]?.id;
        if (!deptId) throw new Error(`departamento "${a.department}" não existe`);
      }
      const r = await db.query(
        `INSERT INTO whatsapp_numbers (display_name, phone_e164, phone_number_id, waba_id, access_token_enc, default_department_id)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (phone_number_id) DO UPDATE SET display_name = excluded.display_name, phone_e164 = excluded.phone_e164,
           waba_id = excluded.waba_id, access_token_enc = excluded.access_token_enc,
           default_department_id = excluded.default_department_id, is_active = true
         RETURNING id`,
        [need(a.name, 'name'), need(a.phone, 'phone'), need(a['phone-number-id'], 'phone-number-id'),
         need(a['waba-id'], 'waba-id'), encrypt(token()), deptId]);
      console.log(`número pronto: ${r.rows[0].id}`);
      break;
    }
    case 'set-token': {
      const r = await db.query('UPDATE whatsapp_numbers SET access_token_enc = $2 WHERE phone_number_id = $1',
        [need(a['phone-number-id'], 'phone-number-id'), encrypt(token())]);
      console.log(r.rowCount ? 'token atualizado' : 'número não encontrado');
      break;
    }
    case 'reset-demo': {
      // apaga tudo e recarrega os dados de demonstração (exige DEMO_MODE=1)
      const { resetDemo, DEMO_USERS } = await import('./demo/seed.js');
      const { LocalStorage } = await import('./media/storage.js');
      await db.query('BEGIN');
      try {
        await resetDemo(db as unknown as import('pg').PoolClient, new LocalStorage());
        await db.query('COMMIT');
      } catch (e) {
        await db.query('ROLLBACK');
        throw e;
      }
      console.log('dados de demonstração carregados. Acessos (senha: ' + config().DEMO_PASSWORD + '):');
      for (const u of DEMO_USERS) console.log(`  ${u.label.padEnd(34)} ${u.email}`);
      break;
    }
    default:
      console.error('comandos: migrate | create-admin | create-department | add-number | set-token | reset-demo');
      process.exit(2);
  }
}

try {
  await main();
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
