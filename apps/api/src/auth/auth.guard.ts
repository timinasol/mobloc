import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Db } from '../db/db.service.js';
import type { AuthUser, JwtPayload, Role } from './auth.types.js';
import { IS_PUBLIC, ROLES } from './decorators.js';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private reflector: Reflector, private jwt: JwtService, private db: Db) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest();
    const header: string = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    let payload: JwtPayload;
    try {
      payload = await this.jwt.verifyAsync<JwtPayload>(token);
    } catch {
      throw new UnauthorizedException('Sessão inválida ou expirada');
    }

    // Recarrega do banco a cada request: desativar um usuário corta o acesso na hora
    const user = await this.db.one<AuthUser & { is_active: boolean }>(
      `SELECT u.id, u.name, u.email, u.role, u.is_active,
              coalesce(array_agg(dm.department_id) FILTER (WHERE dm.department_id IS NOT NULL), '{}') AS "departmentIds"
         FROM users u LEFT JOIN department_members dm ON dm.user_id = u.id
        WHERE u.id = $1 GROUP BY u.id`, [payload.sub]);
    if (!user?.is_active) throw new UnauthorizedException('Usuário inativo');
    req.user = { id: user.id, name: user.name, email: user.email, role: user.role, departmentIds: user.departmentIds };

    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES, targets);
    if (roles?.length && !roles.includes(user.role)) throw new ForbiddenException('Sem permissão');
    return true;
  }
}
