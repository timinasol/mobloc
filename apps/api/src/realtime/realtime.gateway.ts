import { Logger, OnModuleDestroy } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OnGatewayConnection, OnGatewayInit, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Redis } from 'ioredis';
import type { Server, Socket } from 'socket.io';
import { config } from '../config.js';
import { Db } from '../db/db.service.js';
import type { JwtPayload } from '../auth/auth.types.js';
import { RT_CHANNEL, type RtEvent } from './bus.js';
import { Queues } from '../queue/queue.module.js';
import { requestAssign } from '../queue/queues.js';

@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnModuleDestroy {
  private readonly log = new Logger('Realtime');
  private readonly sub = new Redis(config().REDIS_URL);
  @WebSocketServer() server!: Server;

  constructor(private readonly jwt: JwtService, private readonly db: Db, private readonly queues: Queues) {}

  async afterInit() {
    await this.sub.subscribe(RT_CHANNEL);
    this.sub.on('message', (_ch, raw) => {
      try {
        const evt = JSON.parse(raw) as RtEvent;
        this.server.to(evt.rooms).emit(evt.event, evt.data);
      } catch (e) {
        this.log.error(`evento inválido: ${(e as Error).message}`);
      }
    });
  }

  async handleConnection(socket: Socket) {
    try {
      const token = (socket.handshake.auth?.token as string) ?? '';
      const payload = await this.jwt.verifyAsync<JwtPayload>(token);
      const user = await this.db.one<{ id: string; role: string; is_active: boolean }>(
        'SELECT id, role, is_active FROM users WHERE id = $1', [payload.sub]);
      if (!user?.is_active) throw new Error('usuário inativo');
      socket.data.userId = user.id;
      await socket.join(`user:${user.id}`);
      if (user.role !== 'agent') await socket.join('admins');
      const depts = await this.db.many<{ department_id: string }>(
        'SELECT department_id FROM department_members WHERE user_id = $1', [user.id]);
      await socket.join(depts.map((d) => `dept:${d.department_id}`));
      // conectar volta a "Disponível" só quem estava offline; quem pediu pausa continua em pausa
      const went = await this.db.pool.query(
        "UPDATE users SET presence = 'online', presence_at = now() WHERE id = $1 AND presence = 'offline'", [user.id]);
      if (went.rowCount) for (const d of depts) await requestAssign(this.queues.assign, d.department_id);
      socket.on('disconnect', async () => {
        const stillConnected = (await this.server.in(`user:${user.id}`).fetchSockets()).length > 0;
        if (!stillConnected) {
          await this.db.pool.query("UPDATE users SET presence = 'offline', presence_at = now() WHERE id = $1", [user.id]).catch(() => {});
        }
      });
    } catch {
      socket.emit('auth_error', { message: 'não autorizado' });
      socket.disconnect(true);
    }
  }

  async onModuleDestroy() {
    await this.sub.quit();
  }
}
