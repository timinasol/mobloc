import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import type { Conversation, Department, User } from '../types';
import { Button, inputCls, Modal } from './ui';

const PRESENCE = { online: '🟢', away: '🟡', offline: '⚪' };

export function TransferDialog({ conversation, onClose, onDone }:
  { conversation: Conversation; onClose: () => void; onDone: (c: Conversation) => void }) {
  const depts = useQuery({ queryKey: ['departments'], queryFn: () => api<Department[]>('/departments') });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const [departmentId, setDept] = useState(conversation.department_id ?? '');
  const [assigneeId, setAssignee] = useState('');
  const [note, setNote] = useState('');

  const members = users.data?.filter((u) => u.is_active && u.department_ids.includes(departmentId)) ?? [];
  const m = useMutation({
    mutationFn: () => api<Conversation>(`/conversations/${conversation.id}/transfer`,
      { body: { departmentId, assigneeId: assigneeId || null, note: note || undefined } }),
    onSuccess: (c) => { onDone(c); onClose(); },
  });

  return (
    <Modal title="Transferir conversa" onClose={onClose}>
      <div className="space-y-3">
        <label className="block space-y-1">
          <span className="text-sm font-medium">Departamento</span>
          <select className={inputCls} value={departmentId} onChange={(e) => { setDept(e.target.value); setAssignee(''); }}>
            <option value="" disabled>Escolha…</option>
            {depts.data?.filter((d) => d.is_active).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="text-sm font-medium">Atendente</span>
          <select className={inputCls} value={assigneeId} onChange={(e) => setAssignee(e.target.value)} disabled={!departmentId}>
            <option value="">Deixar na fila do departamento</option>
            {members.map((u) => (
              <option key={u.id} value={u.id}>{PRESENCE[u.presence]} {u.name} — {u.open_count} em atendimento</option>
            ))}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="text-sm font-medium">Nota para quem recebe <span className="font-normal text-slate-400">(opcional)</span></span>
          <textarea className={inputCls} rows={3} value={note} onChange={(e) => setNote(e.target.value)}
                    placeholder="Contexto do atendimento até aqui" />
        </label>
        {m.error && <p className="text-sm text-red-600">{(m.error as Error).message}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={!departmentId || m.isPending} onClick={() => m.mutate()}>Transferir</Button>
        </div>
      </div>
    </Modal>
  );
}
