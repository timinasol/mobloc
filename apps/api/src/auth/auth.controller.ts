import { Body, Controller, Get, HttpCode, Patch, Post, UnauthorizedException } from '@nestjs/common';
import { Queues } from '../queue/queue.module.js';
import { requestAssign } from '../queue/queues.js';
import { Bus } from '../realtime/realtime.module.js';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { Db } from '../db/db.service.js';
import { parse } from '../common/validation.js';
import type { AuthUser, JwtPayload } from './auth.types.js';
import { CurrentUser, Public } from './decorators.js';

const LoginBody = z.object({ email: z.string().email(), password: z.string().min(1) });

@Controller('auth')
export class AuthController {
  constructor(private db: Db, private jwt: JwtService, private queues: Queues, private bus: Bus) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() body: unknown) {
    const { email, password } = parse(LoginBody, body);
    const user = await this.db.one<{ id: string; role: JwtPayload['role']; password_hash: string; is_active: boolean }>(
      'SELECT id, role, password_hash, is_active FROM users WHERE email = $1', [email]);
    // compara mesmo quando o usuário não existe, para não vazar por tempo de resposta
    const ok = await bcrypt.compare(password, user?.password_hash ?? '$2b$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva');
    if (!user || !ok || !user.is_active) throw new UnauthorizedException('E-mail ou senha inválidos');
    await this.db.pool.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    const token = await this.jwt.signAsync({ sub: user.id, role: user.role } satisfies JwtPayload);
    return { token };
  }

  @Get('me')
  async me(@CurrentUser() user: AuthUser) {
    const p = await this.db.one<{ presence: string }>('SELECT presence FROM users WHERE id = $1', [user.id]);
    return { ...user, presence: p?.presence };
  }

  /** "Disponível" recebe conversas da distribuição automática; "Pausa" não. */
  @Patch('presence')
  async presence(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const { presence } = parse(z.object({ presence: z.enum(['online', 'away']) }), body);
    await this.db.pool.query('UPDATE users SET presence = $2, presence_at = now() WHERE id = $1', [user.id, presence]);
    if (presence === 'online') for (const d of user.departmentIds) await requestAssign(this.queues.assign, d);
    await this.bus.publish({ event: 'presence.updated', rooms: ['admins', `user:${user.id}`], data: { userId: user.id, presence } });
    return { presence };
  }
}
