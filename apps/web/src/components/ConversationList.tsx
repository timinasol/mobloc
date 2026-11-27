import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { shortTime } from '../format';
import type { Conversation, Counts, Department } from '../types';
import { TemplateSendDialog } from './TemplateSendDialog';
import { TagChip, useTags } from './Tags';
import { Avatar, Badge, Button, inputCls } from './ui';

export type Scope = 'mine' | 'queue' | 'all';
const TABS: { scope: Scope; label: string }[] = [
  { scope: 'mine', label: 'Minhas' }, { scope: 'queue', label: 'Fila' }, { scope: 'all', label: 'Todas' },
];

export function ConversationList({ selectedId, onSelect }: { selectedId?: string; onSelect: (id: string) => void }) {
  const [scope, setScope] = useState<Scope>('mine');
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [showResolved, setShowResolved] = useState(false);
  const [starting, setStarting] = useState(false);
  const [tagId, setTagId] = useState('');
  const tags = useTags();

  const params = new URLSearchParams({ scope });
  if (q.trim()) params.set('q', q.trim());
  if (dept) params.set('departmentId', dept);
  if (tagId) params.set('tagId', tagId);
  if (showResolved) params.set('status', 'resolved');

  const list = useQuery({
    queryKey: ['conversations', scope, q.trim(), dept, tagId, showResolved],
    queryFn: () => api<Conversation[]>(`/conversations?${params}`),
    placeholderData: (prev) => prev,
  });
  const counts = useQuery({ queryKey: ['counts'], queryFn: () => api<Counts>('/conversations/counts') });
  const depts = useQuery({ queryKey: ['departments'], queryFn: () => api<Department[]>('/departments') });

  return (
    <aside className="flex w-80 shrink-0 flex-col border-r border-slate-200 bg-white">
      <div className="space-y-2 border-b border-slate-200 p-3">
        <Button variant="primary" className="w-full" onClick={() => setStarting(true)}>+ Nova conversa</Button>
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1" role="tablist">
          {TABS.map((t) => (
            <button key={t.scope} role="tab" aria-selected={scope === t.scope} onClick={() => setScope(t.scope)}
              className={`rounded-md px-2 py-1 text-sm font-medium ${scope === t.scope ? 'bg-white shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
              {t.label}
              {counts.data && counts.data[t.scope] > 0 && (
                <span className={`ml-1 text-xs ${t.scope === 'queue' ? 'text-amber-600' : 'text-slate-400'}`}>{counts.data[t.scope]}</span>
              )}
            </button>
          ))}
        </div>
        <input className={inputCls} placeholder="Buscar nome, telefone ou #protocolo" value={q}
               onChange={(e) => setQ(e.target.value)} />
        <div className="grid grid-cols-2 gap-2">
          <select className={`${inputCls} py-1.5`} value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Departamento">
            <option value="">Todos deptos.</option>
            {depts.data?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          <select className={`${inputCls} py-1.5`} value={tagId} onChange={(e) => setTagId(e.target.value)} aria-label="Etiqueta">
            <option value="">Etiquetas</option>
            {tags.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
        {scope !== 'queue' && (
          <label className="flex items-center gap-1.5 text-xs text-slate-500">
            <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />
            Mostrar encerradas
          </label>
        )}
      </div>

      <ul className="flex-1 overflow-y-auto">
        {list.data?.length === 0 && (
          <li className="p-6 text-center text-sm text-slate-400">
            {scope === 'mine' ? 'Nenhuma conversa com você. Veja a Fila.' : 'Nenhuma conversa aqui.'}
          </li>
        )}
        {list.data?.map((c) => (
          <li key={c.id}>
            <button onClick={() => onSelect(c.id)}
              className={`flex w-full gap-3 border-b border-slate-100 px-3 py-3 text-left hover:bg-slate-50 ${selectedId === c.id ? 'bg-brand-50 hover:bg-brand-50' : ''}`}>
              <Avatar name={c.contact.name} />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className={`truncate ${c.unread_count ? 'font-semibold' : 'font-medium'}`}>{c.contact.name}</span>
                  <span className={`shrink-0 text-xs ${c.unread_count ? 'text-brand-600' : 'text-slate-400'}`}>{shortTime(c.last_message_at)}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm text-slate-500">{c.last_message_preview}</span>
                  {c.unread_count > 0 && (
                    <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-brand-500 px-1 text-[11px] font-semibold text-white">
                      {c.unread_count}
                    </span>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {c.department_name && <Badge>{c.department_name}</Badge>}
                  {c.status === 'queued' && <Badge tone="amber">Na fila</Badge>}
                  {c.status === 'pending' && <Badge>Aguardando</Badge>}
                  {scope === 'all' && c.assignee_name && <Badge tone="brand">{c.assignee_name}</Badge>}
                  {!c.can_send_free_text && c.status !== 'resolved' && <Badge tone="red">Janela fechada</Badge>}
                  {[...c.contact_tags, ...c.tags].map((t) => <TagChip key={t.id} tag={t} />)}
                </div>
              </div>
            </button>
          </li>
        ))}
      </ul>
      {starting && <TemplateSendDialog onClose={() => setStarting(false)} onSent={(id) => onSelect(id)} />}
    </aside>
  );
}
