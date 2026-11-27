import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import type { Canned, Department } from '../types';
import { CANNED_VARS, useCanned } from './CannedMenu';
import { TagChip, useTags } from './Tags';
import { Badge, Button, inputCls } from './ui';

const SCOPE_LABEL = { personal: 'Só eu', department: 'Departamento', global: 'Toda a empresa' };
const COLORS = ['#64748b', '#ef4444', '#f59e0b', '#10b981', '#0ea5e9', '#6366f1', '#a855f7', '#ec4899'];

function errText(e: unknown) {
  if (!e) return null;
  const issues = e instanceof ApiError ? e.issues : undefined;
  return issues?.length ? issues.map((i) => i.message).join(' · ') : (e as Error).message;
}

function CannedForm({ initial, onDone }: { initial?: Canned; onDone: () => void }) {
  const qc = useQueryClient();
  const { me } = useAuth();
  const depts = useQuery({ queryKey: ['departments'], queryFn: () => api<Department[]>('/departments') });
  const [shortcut, setShortcut] = useState(initial?.shortcut ?? '');
  const [content, setContent] = useState(initial?.content ?? '');
  const [scope, setScope] = useState<Canned['scope']>(initial?.scope ?? 'personal');
  const [departmentId, setDept] = useState(initial?.department_id ?? me?.departmentIds[0] ?? '');
  const save = useMutation({
    mutationFn: () => initial
      ? api(`/canned-responses/${initial.id}`, { method: 'PATCH', body: { shortcut, content } })
      : api('/canned-responses', { body: { shortcut, content, scope, departmentId: scope === 'department' ? departmentId : undefined } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['canned'] }); onDone(); },
  });
  const canShare = me?.role !== 'agent';
  return (
    <div className="space-y-3 rounded-lg bg-white p-4 ring-1 ring-slate-200">
      <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
        <label className="block space-y-1">
          <span className="text-sm font-medium">Atalho</span>
          <div className="flex items-center rounded-md border border-slate-300 focus-within:border-brand-500">
            <span className="pl-3 font-mono text-slate-400">/</span>
            <input className="w-full bg-transparent px-1 py-2 font-mono text-sm outline-none" placeholder="boleto" value={shortcut}
                   onChange={(e) => setShortcut(e.target.value.toLowerCase().replace(/\s/g, '-'))} />
          </div>
        </label>
        {!initial && (
          <label className="block space-y-1">
            <span className="text-sm font-medium">Quem pode usar</span>
            <div className="flex gap-2">
              <select className={inputCls} value={scope} onChange={(e) => setScope(e.target.value as Canned['scope'])} disabled={!canShare}>
                {Object.entries(SCOPE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              {scope === 'department' && (
                <select className={inputCls} value={departmentId} onChange={(e) => setDept(e.target.value)}>
                  {depts.data?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              )}
            </div>
          </label>
        )}
      </div>
      <label className="block space-y-1">
        <span className="text-sm font-medium">Texto</span>
        <textarea className={inputCls} rows={4} value={content} onChange={(e) => setContent(e.target.value)}
                  placeholder="Olá {nome}! Segue a 2ª via do seu boleto…" />
      </label>
      <div className="flex flex-wrap gap-1.5 text-xs text-slate-500">
        Variáveis:
        {CANNED_VARS.map((v) => (
          <button key={v.key} type="button" title={v.help} onClick={() => setContent(content + v.key)}
                  className="rounded bg-slate-100 px-1.5 py-0.5 font-mono hover:bg-slate-200">{v.key}</button>
        ))}
      </div>
      {save.error && <p className="text-sm text-red-600">{errText(save.error)}</p>}
      <div className="flex gap-2">
        <Button variant="primary" disabled={!shortcut || !content.trim() || save.isPending} onClick={() => save.mutate()}>Salvar</Button>
        <Button variant="ghost" onClick={onDone}>Cancelar</Button>
      </div>
    </div>
  );
}

function TagManager() {
  const qc = useQueryClient();
  const { me } = useAuth();
  const tags = useTags();
  const [name, setName] = useState('');
  const [color, setColor] = useState(COLORS[4]!);
  const create = useMutation({
    mutationFn: () => api('/tags', { body: { name, color } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['tags'] }); setName(''); },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/tags/${id}`, { method: 'DELETE' }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['tags'] }); qc.invalidateQueries({ queryKey: ['conversations'] }); },
  });
  const canManage = me?.role !== 'agent';
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">Etiquetas</h2>
        <p className="text-sm text-slate-500">Marque o cliente (VIP, Revendedor) ou o assunto do atendimento (Orçamento, Reclamação). Use para filtrar a lista.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {tags.data?.length === 0 && <p className="text-sm text-slate-400">Nenhuma etiqueta criada.</p>}
        {tags.data?.map((t) => (
          <div key={t.id} className="flex items-center gap-2 rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200">
            <TagChip tag={t} />
            <span className="text-xs text-slate-400">{t.contact_count} clientes · {t.conversation_count} atend.</span>
            {canManage && (
              <button className="text-xs text-slate-400 hover:text-red-600" aria-label={`Excluir ${t.name}`}
                      onClick={() => confirm(`Excluir a etiqueta "${t.name}"? Ela sai de todos os clientes e atendimentos.`) && remove.mutate(t.id)}>✕</button>
            )}
          </div>
        ))}
      </div>
      {canManage && (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <input className={`${inputCls} max-w-56`} placeholder="Nova etiqueta" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
          <div className="flex gap-1" role="radiogroup" aria-label="Cor">
            {COLORS.map((c) => (
              <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={c} onClick={() => setColor(c)}
                      className={`size-6 rounded-full ${color === c ? 'ring-2 ring-slate-800 ring-offset-2' : ''}`} style={{ backgroundColor: c }} />
            ))}
          </div>
          <Button variant="primary" disabled={!name.trim() || create.isPending}>Criar</Button>
          {create.error && <span className="text-sm text-red-600">{errText(create.error)}</span>}
        </form>
      )}
    </section>
  );
}

export function Library() {
  const qc = useQueryClient();
  const { me } = useAuth();
  const canned = useCanned();
  const [editing, setEditing] = useState<Canned | 'new' | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api(`/canned-responses/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['canned'] }),
  });
  const canEdit = (r: Canned) => (r.owner_user_id ? r.owner_user_id === me?.id : me?.role !== 'agent');

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-5xl space-y-10">
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <div>
              <h2 className="text-lg font-semibold">Respostas rápidas</h2>
              <p className="text-sm text-slate-500">Na conversa, digite <kbd className="rounded bg-slate-200 px-1 font-mono">/</kbd> e o atalho para inserir o texto.</p>
            </div>
            {editing === null && <Button variant="primary" className="ml-auto" onClick={() => setEditing('new')}>Nova resposta</Button>}
          </div>
          {editing && <CannedForm key={editing === 'new' ? 'new' : editing.id} initial={editing === 'new' ? undefined : editing} onDone={() => setEditing(null)} />}
          <div className="overflow-hidden rounded-lg bg-white ring-1 ring-slate-200">
            {canned.data?.length === 0 && <p className="p-6 text-center text-sm text-slate-400">Nenhuma resposta rápida ainda.</p>}
            <ul>
              {canned.data?.map((r) => (
                <li key={r.id} className="flex items-start gap-3 border-t border-slate-100 px-4 py-3 first:border-t-0">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-brand-700">/{r.shortcut}</span>
                      <Badge tone={r.scope === 'personal' ? 'slate' : 'brand'}>
                        {r.scope === 'department' ? r.department_name : SCOPE_LABEL[r.scope]}
                      </Badge>
                      {r.use_count > 0 && <span className="text-xs text-slate-400">usada {r.use_count}×</span>}
                    </div>
                    <p className="mt-0.5 text-sm whitespace-pre-wrap text-slate-600">{r.content}</p>
                  </div>
                  {canEdit(r) && (
                    <div className="flex shrink-0 gap-1">
                      <Button variant="ghost" onClick={() => setEditing(r)}>Editar</Button>
                      <Button variant="ghost" className="text-red-600" onClick={() => confirm(`Excluir /${r.shortcut}?`) && remove.mutate(r.id)}>Excluir</Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </section>
        <TagManager />
      </div>
    </div>
  );
}
