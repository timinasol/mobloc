import { Redis } from 'ioredis';
import { config } from '../config.js';

/**
 * Barramento de eventos em tempo real. API e worker publicam aqui; a API repassa
 * para os navegadores via Socket.IO. Assim o worker não precisa conhecer o Socket.IO.
 */
export const RT_CHANNEL = 'rt-events';

export interface RtEvent {
  event: 'conversation.updated' | 'message.created' | 'message.updated' | 'presence.updated';
  /** Salas Socket.IO de destino: "dept:<id>", "user:<id>", "admins" */
  rooms: string[];
  data: unknown;
}

export class EventBus {
  private readonly pub = new Redis(config().REDIS_URL, { lazyConnect: false });

  async publish(evt: RtEvent) {
    await this.pub.publish(RT_CHANNEL, JSON.stringify(evt));
  }

  async close() {
    await this.pub.quit();
  }
}

export function roomsForConversation(c: { department_id: string | null; assignee_id: string | null }): string[] {
  const rooms = ['admins'];
  if (c.department_id) rooms.push(`dept:${c.department_id}`);
  if (c.assignee_id) rooms.push(`user:${c.assignee_id}`);
  return rooms;
}
