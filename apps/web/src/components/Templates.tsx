import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError } from '../api';
import type { Template } from '../types';
import { TemplatePreview } from './TemplatePreview';
import { Badge, Button, inputCls } from './ui';

const STATUS: Record<Template['status'], { label: string; tone: 'brand' | 'amber' | 'red' | 'slate' }> = {
  APPROVED: { label: 'Aprovado', tone: 'brand' }, PENDING: { label: 'Em análise', tone: 'amber' },
  REJECTED: { label: 'Rejeitado', tone: 'red' }, PAUSED: { label: 'Pausado', tone: 'amber' },
  DISABLED: { label: 'Desativado', tone: 'red' }, DRAFT: { label: 'Rascunho', tone: 'slate' },
};
const CATEGORY = { MARKETING: 'Marketing', UTILITY: 'Utilidade', AUTHENTICATION: 'Autenticação' };

type Btn = { type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER'; text: string; url?: string; phone?: string };
const varsIn = (t: string) => [...new Set([...t.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);

function Editor({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', category: 'UTILITY', header: '', body: '', footer: '' });
  const [buttons, setButtons] = useState<Btn[]>([]);
  const [headerEx, setHeaderEx] = useState('');
  const [bodyEx, setBodyEx] = useState<Record<number, string>>({});
  const bodyVars = varsIn(f.body);
  const headerHasVar = varsIn(f.header).length > 0;

  const create = useMutation({
    mutationFn: () => api('/templates', { body: {
      ...f, buttons: buttons.map((b) => ({ ...b, text: b.text.trim() })),
      examples: { header: headerHasVar ? headerEx : undefined, body: bodyVars.map((n) => bodyEx[n] ?? '') },
    } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['templates'] }); onDone(); },
  });

  const addVar = () => setF({ ...f, body: `${f.body}{{${(bodyVars.at(-1) ?? 0) + 1}}}` });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const fillEx = (text: string, ex: (n: number) => string | undefined) =>
    text.replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n) => ex(Number(n)) || m);

  return (
    <div className="grid gap-6 rounded-lg bg-white p-5 ring-1 ring-slate-200 lg:grid-cols-[1fr_20rem]">
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1">
            <span className="text-sm font-medium">Nome</span>
            <input className={inputCls} placeholder="retorno_orcamento" value={f.name}
                   onChange={(e) => setF({ ...f, name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} />
            <span className="text-xs text-slate-400">Só minúsculas, números e _. Não aparece para o cliente.</span>
          </label>
          <label className="block space-y-1">
            <span className="text-sm font-medium">Categoria</span>
            <select className={inputCls} value={f.category} onChange={set('category')}>
              <option value="UTILITY">Utilidade — pedido, orçamento, cobrança, agendamento</option>
              <option value="MARKETING">Marketing — promoções, novidades</option>
            </select>
            <span className="text-xs text-slate-400">A Meta pode reclassificar. Marketing custa mais.</span>
          </label>
        </div>
        <label className="block space-y-1">
          <span className="text-sm font-medium">Cabeçalho <span className="font-normal text-slate-400">(opcional, até 60, aceita {'{{1}}'})</span></span>
          <input className={inputCls} maxLength={60} value={f.header} onChange={set('header')} />
        </label>
        <label className="block space-y-1">
          <span className="flex items-center justify-between text-sm font-medium">
            <span>Corpo</span>
            <button type="button" onClick={addVar} className="text-xs font-normal text-brand-700 hover:underline">+ adicionar variável</button>
          </span>
          <textarea className={inputCls} rows={5} maxLength={1024} value={f.body} onChange={set('body')}
                    placeholder="Olá {{1}}, seu pedido {{2}} saiu para entrega. Qualquer dúvida, é só responder." />
          <span className="text-xs text-slate-400">{f.body.length}/1024 · variáveis não podem ficar no início nem no fim do texto</span>
        </label>
        <label className="block space-y-1">
          <span className="text-sm font-medium">Rodapé <span className="font-normal text-slate-400">(opcional, até 60)</span></span>
          <input className={inputCls} maxLength={60} value={f.footer} onChange={set('footer')} />
        </label>

        {(headerHasVar || bodyVars.length > 0) && (
          <fieldset className="space-y-2 rounded-md bg-slate-50 p-3">
            <legend className="text-sm font-medium">Exemplos para a análise da Meta</legend>
            {headerHasVar && (
              <input className={inputCls} placeholder="Exemplo do cabeçalho {{1}}" value={headerEx} onChange={(e) => setHeaderEx(e.target.value)} />
            )}
            {bodyVars.map((n) => (
              <input key={n} className={inputCls} placeholder={`Exemplo de {{${n}}}`} value={bodyEx[n] ?? ''}
                     onChange={(e) => setBodyEx({ ...bodyEx, [n]: e.target.value })} />
            ))}
          </fieldset>
        )}

        <div className="space-y-2">
          <div className="flex items-center gap-2 text-sm font-medium">
            Botões <span className="font-normal text-slate-400">(opcional)</span>
            <div className="ml-auto flex gap-1">
              <Button type="button" variant="ghost" onClick={() => setButtons([...buttons, { type: 'QUICK_REPLY', text: '' }])}>+ Resposta rápida</Button>
              <Button type="button" variant="ghost" onClick={() => setButtons([...buttons, { type: 'URL', text: '', url: 'https://' }])}>+ Link</Button>
              <Button type="button" variant="ghost" onClick={() => setButtons([...buttons, { type: 'PHONE_NUMBER', text: '', phone: '+55' }])}>+ Ligar</Button>
            </div>
          </div>
          {buttons.map((b, i) => {
            const upd = (patch: Partial<Btn>) => setButtons(buttons.map((x, j) => (j === i ? { ...x, ...patch } : x)));
            return (
              <div key={i} className="flex gap-2">
                <input className={inputCls} maxLength={25} placeholder="Texto do botão" value={b.text} onChange={(e) => upd({ text: e.target.value })} />
                {b.type === 'URL' && <input className={inputCls} value={b.url} onChange={(e) => upd({ url: e.target.value })} />}
                {b.type === 'PHONE_NUMBER' && <input className={inputCls} value={b.phone} onChange={(e) => upd({ phone: e.target.value })} />}
                <Button type="button" variant="ghost" aria-label="Remover botão" onClick={() => setButtons(buttons.filter((_, j) => j !== i))}>✕</Button>
              </div>
            );
          })}
        </div>

        {create.error && (
          <div className="rounded-md bg-red-50 p-3 text-sm text-red-700">
            {(create.error as Error).message}
            <ErrorIssues error={create.error} />
          </div>
        )}
        <div className="flex gap-2">
          <Button variant="primary" disabled={!f.name || !f.body || create.isPending} onClick={() => create.mutate()}>
            {create.isPending ? 'Enviando…' : 'Enviar para aprovação'}
          </Button>
          <Button variant="ghost" onClick={onDone}>Cancelar</Button>
        </div>
      </div>
      <div className="rounded-lg bg-[#e7ddd3] p-4">
        <div className="mb-2 text-xs font-medium text-slate-600">Como o cliente vai ver</div>
        <TemplatePreview header={fillEx(f.header, () => headerEx)} body={fillEx(f.body, (n) => bodyEx[n])} footer={f.footer}
                         buttons={buttons} />
      </div>
    </div>
  );
}

function ErrorIssues({ error }: { error: unknown }) {
  const issues = error instanceof ApiError ? error.issues : undefined;
  if (!issues?.length) return null;
  return <ul className="mt-1 list-inside list-disc">{issues.map((i, k) => <li key={k}>{i.message}</li>)}</ul>;
}

export function Templates() {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const list = useQuery({ queryKey: ['templates', 'all'], queryFn: () => api<Template[]>('/templates') });
  const sync = useMutation({
    mutationFn: () => api<{ synced: number }>('/templates/sync', { body: {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['templates'] }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/templates/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['templates'] }),
  });

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <div>
            <h2 className="text-lg font-semibold">Templates</h2>
            <p className="text-sm text-slate-500">Mensagens pré-aprovadas pela Meta. São o único jeito de falar com o cliente fora da janela de 24h.</p>
          </div>
          <div className="ml-auto flex gap-2">
            <Button onClick={() => sync.mutate()} disabled={sync.isPending}>{sync.isPending ? 'Sincronizando…' : '↻ Sincronizar com a Meta'}</Button>
            {!editing && <Button variant="primary" onClick={() => setEditing(true)}>Novo template</Button>}
          </div>
        </div>
        {sync.data && <p className="text-sm text-slate-500">{sync.data.synced} templates sincronizados.</p>}
        {sync.error && <p className="text-sm text-red-600">{(sync.error as Error).message}</p>}
        {editing && <Editor onDone={() => setEditing(false)} />}

        {list.data?.length === 0 && !editing && (
          <div className="rounded-lg bg-white p-8 text-center text-slate-500 ring-1 ring-slate-200">
            Nenhum template ainda. Crie um aqui ou sincronize os que já existem no Gerenciador do WhatsApp.
          </div>
        )}
        <div className="grid gap-3 md:grid-cols-2">
          {list.data?.map((t) => (
            <article key={t.id} className="flex gap-4 rounded-lg bg-white p-4 ring-1 ring-slate-200">
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="truncate font-mono text-sm font-semibold">{t.name}</h3>
                  <Badge tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Badge>
                </div>
                <div className="text-xs text-slate-500">
                  {CATEGORY[t.category]} · {t.language}{t.quality_score ? ` · qualidade ${t.quality_score}` : ''}
                  {t.created_by_name ? ` · por ${t.created_by_name}` : ''}
                </div>
                {t.rejection_reason && <p className="text-xs text-red-600">Motivo: {t.rejection_reason}</p>}
                <div className="rounded-md bg-[#e7ddd3] p-2">
                  <TemplatePreview header={t.parts.header} body={t.parts.body} footer={t.parts.footer}
                                   buttons={t.parts.buttons} headerFormat={t.parts.headerFormat} />
                </div>
                <Button variant="ghost" className="text-red-600" disabled={remove.isPending}
                        onClick={() => confirm(`Excluir "${t.name}" na Meta? Não dá para desfazer, e o nome fica bloqueado por 30 dias.`) && remove.mutate(t.id)}>
                  Excluir
                </Button>
              </div>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}
