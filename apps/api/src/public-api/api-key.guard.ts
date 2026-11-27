import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, OnModuleDestroy, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Redis } from 'ioredis';
import { config } from '../config.js';
import { Db } from '../db/db.service.js';

export interface ApiKeyContext { id: string; name: string; scopes: string[] }

export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

const RATE_PER_MINUTE = 600;

/**
 * Autentica sistemas externos por chave de API ("Authorization: Bearer atd_...").
 * A chave é guardada só como hash; revogar corta o acesso na hora.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate, OnModuleDestroy {
  private readonly redis = new Redis(config().REDIS_URL);
  constructor(private db: Db) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const header: string = req.headers.authorization ?? '';
    const key = header.startsWith('Bearer ') ? header.slice(7).trim() : String(req.headers['x-api-key'] ?? '');
    if (!key.startsWith('atd_')) throw new UnauthorizedException('Chave de API ausente ou inválida');
    const row = await this.db.one<ApiKeyContext>(
      'SELECT id, name, scopes FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL', [hashKey(key)]);
    if (!row) throw new UnauthorizedException('Chave de API inválida ou revogada');

    // limite simples por chave e por minuto (protege a conta na Meta de um loop no ERP)
    const bucket = `rl:${row.id}:${Math.floor(Date.now() / 60_000)}`;
    const n = await this.redis.incr(bucket);
    if (n === 1) await this.redis.expire(bucket, 120);
    if (n > RATE_PER_MINUTE) {
      throw new HttpException({ message: `Limite de ${RATE_PER_MINUTE} requisições por minuto atingido`, code: 'RATE_LIMITED' },
        HttpStatus.TOO_MANY_REQUESTS);
    }
    this.db.pool.query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [row.id]).catch(() => {});
    req.apiKey = row;
    return true;
  }

  async onModuleDestroy() { await this.redis.quit(); }
}
