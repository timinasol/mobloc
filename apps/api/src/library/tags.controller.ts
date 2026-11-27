import { Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { Db } from '../db/db.service.js';

const TagBody = z.object({
  name: z.string().trim().min(1).max(40, 'Nome: até 40 caracteres'),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Cor inválida').default('#64748b'),
});

@Controller('tags')
export class TagsController {
  constructor(private db: Db) {}

  @Get()
  list() {
    return this.db.many(
      `SELECT t.id, t.name, t.color,
              (SELECT count(*)::int FROM conversation_tags x WHERE x.tag_id = t.id) AS conversation_count,
              (SELECT count(*)::int FROM contact_tags x WHERE x.tag_id = t.id) AS contact_count
         FROM tags t ORDER BY lower(t.name)`);
  }

  @Roles('admin', 'supervisor')
  @Post()
  async create(@Body() body: unknown) {
    const b = parse(TagBody, body);
    const t = await this.db.one('INSERT INTO tags (name, color) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING *', [b.name, b.color]);
    if (!t) throw new ConflictException('Já existe uma etiqueta com esse nome');
    return t;
  }

  @Roles('admin', 'supervisor')
  @Patch(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(TagBody.partial(), body);
    try {
      const t = await this.db.one('UPDATE tags SET name = coalesce($2, name), color = coalesce($3, color) WHERE id = $1 RETURNING *',
        [id, b.name ?? null, b.color ?? null]);
      if (!t) throw new NotFoundException();
      return t;
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException('Já existe uma etiqueta com esse nome');
      throw e;
    }
  }

  @Roles('admin', 'supervisor')
  @Delete(':id')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.db.pool.query('DELETE FROM tags WHERE id = $1', [id]);
    return { ok: true };
  }
}
