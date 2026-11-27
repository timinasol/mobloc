import { Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { Db } from '../db/db.service.js';
import { hashKey } from './api-key.guard.js';
import { NotificationsService } from './notifications.service.js';

/** Gestão das chaves de API (somente administradores). A chave completa só é mostrada na criação. */
@Roles('admin')
@Controller()
export class ApiKeysController {
  constructor(private db: Db, private notifications: NotificationsService) {}

  @Get('api-keys')
  list() {
    return this.db.many(
      `SELECT k.id, k.name, k.key_prefix, k.last_used_at, k.revoked_at, k.created_at, u.name AS created_by_name,
              (SELECT count(*)::int FROM notifications n WHERE n.api_key_id = k.id) AS notification_count
         FROM api_keys k LEFT JOIN users u ON u.id = k.created_by ORDER BY k.revoked_at NULLS FIRST, k.created_at DESC`);
  }

  @Post('api-keys')
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const { name } = parse(z.object({ name: z.string().trim().min(2).max(80) }), body);
    const key = `atd_${randomBytes(24).toString('base64url')}`;
    const row = await this.db.one(
      `INSERT INTO api_keys (name, key_prefix, key_hash, scopes, created_by) VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, key_prefix, created_at`,
      [name, key.slice(0, 12), hashKey(key), ['notifications:send'], user.id]);
    return { ...row, key };
  }

  @Delete('api-keys/:id')
  async revoke(@Param('id', ParseUUIDPipe) id: string) {
    const r = await this.db.one('UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id', [id]);
    if (!r) throw new NotFoundException('Chave não encontrada ou já revogada');
    return { ok: true };
  }

  @Get('notifications')
  recent(@Query('limit') limit?: string) {
    return this.notifications.recent(Math.min(Math.max(Number(limit) || 50, 1), 200));
  }
}
