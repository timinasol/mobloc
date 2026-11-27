import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import type { Conversation, Tag } from '../types';

export function useTags() {
  return useQuery({ queryKey: ['tags'], queryFn: () => api<Tag[]>('/tags'), staleTime: 60_000 });
}

export function TagChip({ tag, onRemove }: { tag: Pick<Tag, 'name' | 'color'>; onRemove?: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
          style={{ backgroundColor: `${tag.color}22`, color: tag.color, boxShadow: `inset 0 0 0 1px ${tag.color}55` }}>
      <span className="size-1.5 rounded-full" style={{ backgroundColor: tag.color }} />
      {tag.name}
      {onRemove && <button onClick={onRemove} aria-label={`Remover ${tag.name}`} className="ml-0.5 opacity-60 hover:opacity-100">✕</button>}
    </span>
  );
}

/** Etiquetas de uma conversa (assunto) ou do contato (perfil permanente). */
export function TagEditor({ conversation, target, label, hint }: {
  conversation: Conversation; target: 'conversation' | 'contact'; label: string; hint: string;
}) {
  const qc = useQueryClient();
  const all = useTags();
  const [adding, setAdding] = useState(false);
  const current = target === 'conversation' ? conversation.tags : conversation.contact_tags;
  const available = all.data?.filter((t) => !current.some((c) => c.id === t.id)) ?? [];

  const m = useMutation({
    mutationFn: ({ tagId, add }: { tagId: string; add: boolean }) => add
      ? api<Conversation>(`/conversations/${conversation.id}/tags`, { body: { tagId, target } })
      : api<Conversation>(`/conversations/${conversation.id}/tags/${tagId}?target=${target}`, { method: 'DELETE' }),
    onSuccess: (c) => {
      qc.setQueryData(['conversation', c.id], c);
      qc.invalidateQueries({ queryKey: ['conversations'] });
      qc.invalidateQueries({ queryKey: ['tags'] });
    },
  });

  return (
    <div>
      <h3 className="mb-1.5 text-xs font-semibold tracking-wide text-slate-500 uppercase" title={hint}>{label}</h3>
      <div className="flex flex-wrap items-center gap-1">
        {current.map((t) => <TagChip key={t.id} tag={t} onRemove={() => m.mutate({ tagId: t.id, add: false })} />)}
        {adding ? (
          <select autoFocus aria-label={`Adicionar etiqueta: ${label}`} className="rounded border border-slate-300 px-1 py-0.5 text-xs" defaultValue=""
                  onBlur={() => setAdding(false)}
                  onChange={(e) => { if (e.target.value) m.mutate({ tagId: e.target.value, add: true }); setAdding(false); }}>
            <option value="" disabled>{available.length ? 'Escolha…' : 'Nenhuma disponível'}</option>
            {available.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        ) : (
          <button onClick={() => setAdding(true)} className="rounded-full px-2 py-0.5 text-[11px] text-slate-500 ring-1 ring-slate-300 ring-dashed hover:bg-slate-50">
            + etiqueta
          </button>
        )}
      </div>
    </div>
  );
}
