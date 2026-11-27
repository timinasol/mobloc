import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { STATUS_LABEL } from '../format';
import type { Conversation } from '../types';
import { Avatar } from './ui';
import { TagEditor } from './Tags';

interface HistoryItem { id: string; number: number; status: string; created_at: string; last_message_preview: string | null }
const date = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short' });

export function ContactPanel({ conversationId, onOpen }: { conversationId: string; onOpen: (id: string) => void }) {
  const conv = useQuery({ queryKey: ['conversation', conversationId], queryFn: () => api<Conversation>(`/conversations/${conversationId}`) });
  const history = useQuery({ queryKey: ['history', conversationId], queryFn: () => api<HistoryItem[]>(`/conversations/${conversationId}/history`) });
  const c = conv.data;
  if (!c) return null;

  return (
    <aside className="hidden w-72 shrink-0 overflow-y-auto border-l border-slate-200 bg-white xl:block">
      <div className="flex flex-col items-center gap-2 border-b border-slate-200 p-5 text-center">
        <Avatar name={c.contact.name} size="lg" />
        <div className="font-semibold">{c.contact.name}</div>
        <div className="text-sm text-slate-500">{c.contact.phone}</div>
        {c.contact.profile_name && c.contact.profile_name !== c.contact.name && (
          <div className="text-xs text-slate-400">Perfil no WhatsApp: {c.contact.profile_name}</div>
        )}
      </div>
      <div className="space-y-4 border-b border-slate-200 p-4">
        <TagEditor conversation={c} target="contact" label="Cliente" hint="Perfil do cliente: vale para todos os atendimentos (ex.: VIP, Revendedor)" />
        <TagEditor conversation={c} target="conversation" label="Este atendimento" hint="Assunto deste atendimento (ex.: Orçamento, Reclamação)" />
      </div>
      <dl className="space-y-2 border-b border-slate-200 p-4 text-sm">
        <div className="flex justify-between"><dt className="text-slate-500">Número</dt><dd>{c.whatsapp_number_name}</dd></div>
        <div className="flex justify-between"><dt className="text-slate-500">Protocolo</dt><dd>#{c.number}</dd></div>
        <div className="flex justify-between"><dt className="text-slate-500">Aberta em</dt><dd>{date.format(new Date(c.created_at))}</dd></div>
      </dl>
      <div className="p-4">
        <h3 className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">Atendimentos anteriores</h3>
        {history.data?.length === 0 && <p className="text-sm text-slate-400">Primeiro contato.</p>}
        <ul className="space-y-1">
          {history.data?.map((h) => (
            <li key={h.id}>
              <button onClick={() => onOpen(h.id)} className="w-full rounded-md p-2 text-left text-sm hover:bg-slate-50">
                <div className="flex justify-between text-xs text-slate-500">
                  <span>#{h.number} · {STATUS_LABEL[h.status]}</span><span>{date.format(new Date(h.created_at))}</span>
                </div>
                <div className="truncate">{h.last_message_preview}</div>
              </button>
            </li>
          ))}
        </ul>
        <p className="mt-4 rounded-md bg-slate-50 p-3 text-xs text-slate-400">Dados do ERP/CRM e pedidos aparecerão aqui na fase de integrações.</p>
      </div>
    </aside>
  );
}
