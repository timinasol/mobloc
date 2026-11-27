import { Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { Db } from '../db/db.service.js';
import { Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { BusinessHours } from '../routing/business-hours.js';
import { Queues } from '../queue/queue.module.js';
import { requestAssign } from '../queue/queues.js';

const UserBody = z.object({
  name: z.string().trim().min(2),
  email: z.string().email(),
  password: z.string().min(8),
  role: z.enum(['admin', 'supervisor', 'agent']).default('agent'),
  departmentIds: z.array(z.string().uuid()).default([]),
});
const UserPatch = UserBody.partial().extend({ isActive: z.boolean().optional() });
const DeptBody = z.object({
  name: z.string().trim().min(2),
  description: z.string().optional(),
  outOfHoursMsg: z.string().optional(),
  maxOpenPerAgent: z.number().int().min(1).max(100).optional(),
});

@Controller()
export class AdminController {
  constructor(private db: Db, private queues: Queues) {}

  // ---- leitura para qualquer usuário logado (usado na transferência) ----
  @Get('departments')
  departments() {
    return this.db.many(
      `SELECT d.id, d.name, d.description, d.is_active, d.max_open_per_agent, d.auto_assign, d.business_hours, d.out_of_hours_msg,
              count(dm.user_id)::int AS member_count
         FROM departments d LEFT JOIN department_members dm ON dm.department_id = d.id
        GROUP BY d.id ORDER BY d.name`);
  }

  @Get('users')
  users() {
    return this.db.many(
      `SELECT u.id, u.name, u.email, u.role, u.presence, u.is_active,
              coalesce(array_agg(dm.department_id) FILTER (WHERE dm.department_id IS NOT NULL), '{}') AS department_ids,
              (SELECT count(*)::int FROM conversations c WHERE c.assignee_id = u.id AND c.status IN ('open','pending')) AS open_count
         FROM users u LEFT JOIN department_members dm ON dm.user_id = u.id
        GROUP BY u.id ORDER BY u.name`);
  }

  @Get('whatsapp-numbers')
  numbers() {
    return this.db.many(
      `SELECT w.id, w.display_name, w.phone_e164, w.quality_rating, w.default_department_id, d.name AS default_department_name
         FROM whatsapp_numbers w LEFT JOIN departments d ON d.id = w.default_department_id
        WHERE w.is_active ORDER BY w.display_name`);
  }

  // ---- administração ----
  @Roles('admin')
  @Post('users')
  async createUser(@Body() body: unknown) {
    const b = parse(UserBody, body);
    const hash = await bcrypt.hash(b.password, 10);
    return this.db.tx(async (tx) => {
      const u = (await tx.query(
        `INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, $4)
         ON CONFLICT (email) DO NOTHING RETURNING id, name, email, role`, [b.name, b.email, hash, b.role])).rows[0];
      if (!u) throw new ConflictException('Já existe um usuário com esse e-mail');
      for (const d of b.departmentIds) {
        await tx.query('INSERT INTO department_members (department_id, user_id) VALUES ($1, $2)', [d, u.id]);
      }
      return u;
    });
  }

  @Roles('admin')
  @Patch('users/:id')
  async updateUser(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(UserPatch, body);
    return this.db.tx(async (tx) => {
      const hash = b.password ? await bcrypt.hash(b.password, 10) : null;
      const u = (await tx.query(
        `UPDATE users SET name = coalesce($2, name), email = coalesce($3, email), role = coalesce($4, role),
                password_hash = coalesce($5, password_hash), is_active = coalesce($6, is_active)
          WHERE id = $1 RETURNING id, name, email, role, is_active`,
        [id, b.name ?? null, b.email ?? null, b.role ?? null, hash, b.isActive ?? null])).rows[0];
      if (!u) throw new NotFoundException('Usuário não encontrado');
      if (b.departmentIds) {
        await tx.query('DELETE FROM department_members WHERE user_id = $1', [id]);
        for (const d of b.departmentIds) {
          await tx.query('INSERT INTO department_members (department_id, user_id) VALUES ($1, $2)', [d, id]);
        }
      }
      return u;
    });
  }

  @Roles('admin')
  @Patch('departments/:id')
  async updateDepartment(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(z.object({
      name: z.string().trim().min(2).optional(),
      autoAssign: z.boolean().optional(),
      maxOpenPerAgent: z.number().int().min(1).max(100).optional(),
      businessHours: BusinessHours.nullable().optional(),
      outOfHoursMsg: z.string().trim().max(1024).nullable().optional(),
    }), body);
    const d = await this.db.one(
      `UPDATE departments SET name = coalesce($2, name), auto_assign = coalesce($3, auto_assign),
              max_open_per_agent = coalesce($4, max_open_per_agent),
              business_hours = CASE WHEN $5::boolean THEN coalesce($6::jsonb, '{}'::jsonb) ELSE business_hours END,
              out_of_hours_msg = CASE WHEN $7::boolean THEN nullif($8, '') ELSE out_of_hours_msg END
        WHERE id = $1 RETURNING id, name, auto_assign, max_open_per_agent, business_hours, out_of_hours_msg`,
      [id, b.name ?? null, b.autoAssign ?? null, b.maxOpenPerAgent ?? null,
       b.businessHours !== undefined, b.businessHours ? JSON.stringify(b.businessHours) : null,
       b.outOfHoursMsg !== undefined, b.outOfHoursMsg ?? null]);
    if (!d) throw new NotFoundException('Departamento não encontrado');
    await requestAssign(this.queues.assign, id);
    return d;
  }

  @Roles('admin')
  @Post('departments')
  async createDepartment(@Body() body: unknown) {
    const b = parse(DeptBody, body);
    const d = await this.db.one(
      `INSERT INTO departments (name, description, out_of_hours_msg, max_open_per_agent)
       VALUES ($1, $2, $3, coalesce($4, 8)) ON CONFLICT (name) DO NOTHING RETURNING *`,
      [b.name, b.description ?? null, b.outOfHoursMsg ?? null, b.maxOpenPerAgent ?? null]);
    if (!d) throw new ConflictException('Já existe um departamento com esse nome');
    return d;
  }
}
