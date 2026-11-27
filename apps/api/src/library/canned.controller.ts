import { Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException,
         Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { Db } from '../db/db.service.js';

const Shortcut = z.string().trim().toLowerCase().transform((s) => s.replace(/^\//, ''))
  .pipe(z.string().regex(/^[a-z0-9_-]{1,32}$/, 'Atalho: até 32 letras minúsculas, números, - ou _ (sem espaço)'));
const Scope = z.enum(['personal', 'department', 'global']);
const CannedBody = z.object({
  shortcut: Shortcut,
  content: z.string().trim().min(1, 'Escreva o texto').max(4096),
  scope: Scope.default('personal'),
  departmentId: z.string().uuid().optional(),
});

const SELECT = `SELECT r.id, r.shortcut, r.content, r.department_id, d.name AS department_name,
                       r.owner_user_id, r.use_count, r.updated_at,
                       CASE WHEN r.owner_user_id IS NOT NULL THEN 'personal'
                            WHEN r.department_id IS NOT NULL THEN 'department' ELSE 'global' END AS scope
                  FROM canned_responses r LEFT JOIN departments d ON d.id = r.department_id`;

/**
 * Respostas rápidas: pessoais (só quem criou vê), do departamento ou da empresa toda.
 * Atendente cria só pessoais; supervisor/admin criam de departamento e globais.
 */
@Controller('canned-responses')
export class CannedController {
  constructor(private db: Db) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.db.many(
      `${SELECT}
        WHERE r.owner_user_id = $1
           OR (r.owner_user_id IS NULL AND r.department_id IS NULL)
           OR (r.owner_user_id IS NULL AND ($2 OR r.department_id = ANY($3::uuid[])))
        ORDER BY r.use_count DESC, r.shortcut`, [user.id, user.role !== 'agent', user.departmentIds]);
  }

  private checkScope(user: AuthUser, scope: z.infer<typeof Scope>, departmentId?: string) {
    if (scope === 'personal') return { owner: user.id, dept: null };
    if (user.role === 'agent') throw new ForbiddenException('Atendentes criam apenas respostas pessoais');
    if (scope === 'department') {
      if (!departmentId) throw new ConflictException('Escolha o departamento');
      return { owner: null, dept: departmentId };
    }
    return { owner: null, dept: null };
  }

  private async editable(user: AuthUser, id: string) {
    const r = await this.db.one<{ owner_user_id: string | null }>('SELECT owner_user_id FROM canned_responses WHERE id = $1', [id]);
    if (!r) throw new NotFoundException('Resposta não encontrada');
    const ok = r.owner_user_id ? r.owner_user_id === user.id : user.role !== 'agent';
    if (!ok) throw new ForbiddenException('Você não pode alterar esta resposta');
  }

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const b = parse(CannedBody, body);
    const { owner, dept } = this.checkScope(user, b.scope, b.departmentId);
    const row = await this.db.one<{ id: string }>(
      `INSERT INTO canned_responses (shortcut, content, department_id, owner_user_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING RETURNING id`, [b.shortcut, b.content, dept, owner]);
    if (!row) throw new ConflictException(`Já existe o atalho /${b.shortcut} nesse escopo`);
    return this.db.one(`${SELECT} WHERE r.id = $1`, [row.id]);
  }

  @Patch(':id')
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.editable(user, id);
    const b = parse(CannedBody.pick({ shortcut: true, content: true }).partial(), body);
    try {
      await this.db.pool.query(
        `UPDATE canned_responses SET shortcut = coalesce($2, shortcut), content = coalesce($3, content) WHERE id = $1`,
        [id, b.shortcut ?? null, b.content ?? null]);
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException('Esse atalho já existe nesse escopo');
      throw e;
    }
    return this.db.one(`${SELECT} WHERE r.id = $1`, [id]);
  }

  @Delete(':id')
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.editable(user, id);
    await this.db.pool.query('DELETE FROM canned_responses WHERE id = $1', [id]);
    return { ok: true };
  }

  /** Chamado quando o atendente usa a resposta: as mais usadas aparecem primeiro. */
  @Post(':id/used')
  @HttpCode(204)
  async used(@Param('id', ParseUUIDPipe) id: string) {
    await this.db.pool.query('UPDATE canned_responses SET use_count = use_count + 1 WHERE id = $1', [id]);
  }
}
