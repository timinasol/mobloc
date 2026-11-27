import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Db } from '../db/db.service.js';
import { config } from '../config.js';
import { MetaApiError, type MetaClient } from '../meta/meta-client.js';
import { MetaClients } from '../meta/meta-clients.js';
import type { AuthUser } from '../auth/auth.types.js';
import { describe, toMetaComponents, type TemplateDraft } from './template-rules.js';

const SELECT = `SELECT t.id, t.waba_id, t.meta_template_id, t.name, t.language, t.category, t.status, t.components,
                       t.rejection_reason, t.quality_score, t.created_at, t.updated_at, u.name AS created_by_name
                  FROM templates t LEFT JOIN users u ON u.id = t.created_by`;

@Injectable()
export class TemplatesService {
  private readonly log = new Logger('Templates');
  constructor(private db: Db, private clients: MetaClients) {}

  /** Cliente da Graph API com token de algum número ativo dessa conta WABA. */
  private async clientForWaba(wabaId?: string): Promise<{ client: MetaClient; wabaId: string }> {
    const n = await this.db.one<{ id: string; waba_id: string }>(
      `SELECT id, waba_id FROM whatsapp_numbers WHERE is_active AND ($1::text IS NULL OR waba_id = $1)
        ORDER BY created_at LIMIT 1`, [wabaId ?? null]);
    if (!n) throw new BadRequestException('Nenhum número de WhatsApp ativo cadastrado para essa conta');
    return { client: await this.clients.get(n.id), wabaId: n.waba_id };
  }

  async list(onlyApproved: boolean) {
    const rows = await this.db.many(`${SELECT} ${onlyApproved ? `WHERE t.status = 'APPROVED'` : ''} ORDER BY t.name, t.language`);
    return rows.map((r) => ({ ...r, parts: describe(r.components) }));
  }

  async get(id: string) {
    const r = await this.db.one(`${SELECT} WHERE t.id = $1`, [id]);
    if (!r) throw new NotFoundException('Template não encontrado');
    return { ...r, parts: describe(r.components) };
  }

  async create(user: AuthUser, draft: TemplateDraft) {
    const { client, wabaId } = await this.clientForWaba(draft.wabaId);
    const components = toMetaComponents(draft);
    const dup = await this.db.one('SELECT 1 FROM templates WHERE waba_id = $1 AND name = $2 AND language = $3',
      [wabaId, draft.name, draft.language]);
    if (dup) throw new ConflictException('Já existe um template com esse nome e idioma');

    let created: { id: string; status: string; category?: string };
    try {
      created = await client.createTemplate(wabaId, {
        name: draft.name, language: draft.language, category: draft.category, components,
      });
    } catch (e) {
      if (e instanceof MetaApiError) throw new BadRequestException(`A Meta recusou o template: ${e.message}`);
      throw e;
    }
    const status = ['APPROVED', 'REJECTED', 'PENDING', 'PAUSED', 'DISABLED'].includes(created.status) ? created.status : 'PENDING';
    const row = await this.db.one<{ id: string }>(
      `INSERT INTO templates (waba_id, meta_template_id, name, language, category, status, components, created_by, submitted_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now()) RETURNING id`,
      [wabaId, created.id, draft.name, draft.language, created.category ?? draft.category, status, JSON.stringify(components), user.id]);
    return this.get(row!.id);
  }

  async remove(id: string) {
    const t = await this.get(id);
    const { client } = await this.clientForWaba(t.waba_id);
    try {
      await client.deleteTemplate(t.waba_id, t.name);
    } catch (e) {
      // já apagado na Meta: segue e apaga aqui
      if (!(e instanceof MetaApiError) || e.httpStatus !== 404) {
        throw new BadRequestException(`A Meta não permitiu excluir: ${(e as Error).message}`);
      }
    }
    // a Meta apaga todos os idiomas com esse nome
    await this.db.pool.query('DELETE FROM templates WHERE waba_id = $1 AND name = $2', [t.waba_id, t.name]);
    return { ok: true };
  }

  /** Traz da Meta todos os templates (inclusive os criados direto no Gerenciador do WhatsApp). */
  async sync() {
    // na demonstração os templates vêm dos dados de exemplo; o simulador não guarda uma lista
    if (config().DEMO_MODE) return { synced: (await this.db.one<{ n: number }>('SELECT count(*)::int AS n FROM templates'))!.n, demo: true };
    const wabas = await this.db.many<{ waba_id: string }>('SELECT DISTINCT waba_id FROM whatsapp_numbers WHERE is_active');
    let total = 0;
    for (const { waba_id } of wabas) {
      const { client } = await this.clientForWaba(waba_id);
      const remote = await client.listTemplates(waba_id);
      const seen: string[] = [];
      for (const t of remote) {
        const status = ['APPROVED', 'REJECTED', 'PENDING', 'PAUSED', 'DISABLED'].includes(t.status) ? t.status : 'PENDING';
        const category = ['MARKETING', 'UTILITY', 'AUTHENTICATION'].includes(t.category) ? t.category : 'UTILITY';
        const r = await this.db.one<{ id: string }>(
          `INSERT INTO templates (waba_id, meta_template_id, name, language, category, status, components, rejection_reason, quality_score)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (waba_id, name, language) DO UPDATE SET
             meta_template_id = excluded.meta_template_id, category = excluded.category, status = excluded.status,
             components = excluded.components, rejection_reason = excluded.rejection_reason, quality_score = excluded.quality_score
           RETURNING id`,
          [waba_id, String(t.id), t.name, t.language, category, status, JSON.stringify(t.components ?? []),
           t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : null, t.quality_score?.score ?? null]);
        seen.push(r!.id);
        total++;
      }
      // removidos na Meta somem daqui também
      await this.db.pool.query(
        `DELETE FROM templates WHERE waba_id = $1 AND status <> 'DRAFT' AND NOT (id = ANY($2::uuid[]))`, [waba_id, seen]);
    }
    this.log.log(`sincronizados ${total} templates`);
    return { synced: total };
  }
}
