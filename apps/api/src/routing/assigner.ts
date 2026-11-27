import type { Db } from '../db/db.service.js';
import type { EventBus } from '../realtime/bus.js';
import { roomsForConversation } from '../realtime/bus.js';
import { loadConversation } from '../conversations/queries.js';

/**
 * Distribui a fila de um departamento com distribuição automática ligada.
 * Regra: atendente ativo, membro do departamento, "Disponível" (online), abaixo do limite
 * de conversas em atendimento. Vai para quem tem menos conversas abertas; empate → quem
 * recebeu há mais tempo (rodízio). Conversas "aguardando cliente" não contam no limite.
 */
export class Assigner {
  constructor(private db: Db, private bus: EventBus) {}

  async assignDepartment(departmentId: string): Promise<number> {
    const assigned = await this.db.tx(async (tx) => {
      // uma distribuição por departamento por vez (vários workers não brigam)
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext('assign:' || $1))`, [departmentId]);
      const dept = (await tx.query('SELECT auto_assign, max_open_per_agent FROM departments WHERE id = $1 AND is_active',
        [departmentId])).rows[0];
      if (!dept?.auto_assign) return [];

      const done: { id: string; agent: string }[] = [];
      for (let i = 0; i < 200; i++) {
        const conv = (await tx.query(
          `SELECT id FROM conversations WHERE department_id = $1 AND status = 'queued' AND assignee_id IS NULL
            ORDER BY queued_at NULLS FIRST, created_at LIMIT 1 FOR UPDATE SKIP LOCKED`, [departmentId])).rows[0];
        if (!conv) break;
        const agent = (await tx.query(
          `SELECT u.id, (SELECT count(*) FROM conversations c WHERE c.assignee_id = u.id AND c.status = 'open') AS load
             FROM users u JOIN department_members dm ON dm.user_id = u.id AND dm.department_id = $1
            WHERE u.is_active AND u.presence = 'online'
              AND (SELECT count(*) FROM conversations c WHERE c.assignee_id = u.id AND c.status = 'open') < $2
            ORDER BY load, u.last_assigned_at NULLS FIRST, u.id
            LIMIT 1 FOR UPDATE OF u`, [departmentId, dept.max_open_per_agent])).rows[0];
        if (!agent) break;
        await tx.query(
          `UPDATE conversations SET assignee_id = $2, status = 'open', assigned_at = now() WHERE id = $1`, [conv.id, agent.id]);
        await tx.query('UPDATE users SET last_assigned_at = now() WHERE id = $1', [agent.id]);
        await tx.query(`INSERT INTO conversation_events (conversation_id, kind, data) VALUES ($1, 'assigned', $2)`,
          [conv.id, { to: agent.id, auto: true }]);
        done.push({ id: conv.id, agent: agent.id });
      }
      return done;
    });

    for (const a of assigned) {
      const card = await loadConversation(this.db.pool, a.id);
      if (card) await this.bus.publish({ event: 'conversation.updated', rooms: roomsForConversation(card), data: card });
    }
    return assigned.length;
  }
}
