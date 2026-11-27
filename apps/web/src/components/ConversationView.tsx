import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { clock, dayLabel, fileSize, STATUS_LABEL, windowLeft } from '../format';
import { MediaContent } from './MediaContent';
import { CannedMenu, fillCanned, filterCanned, slashQuery, useCanned } from './CannedMenu';
import { TemplatePreview } from './TemplatePreview';
import { TemplateSendDialog } from './TemplateSendDialog';
import { upsertMessage } from '../realtime';
import type { Conversation, Message } from '../types';
import { TransferDialog } from './TransferDialog';
import { Avatar, Badge, Button } from './ui';

const OTHER_LABEL: Record<string, string> = {
  location: '📍', contacts: '👤', reaction: 'Reagiu', unsupported: 'Mensagem não suportada',
};
const MAX_UPLOAD = 100 * 1024 * 1024;

function Ticks({ m }: { m: Message }) {
  if (m.direction !== 'outbound' || m.is_private) return null;
  if (m.status === 'failed') return <span className="font-semibold text-red-600" title={m.error_detail ?? 'Falha no envio'}>!</span>;
  if (m.status === 'queued') return <span className="text-slate-400" title="Enviando">🕓</span>;
  const label = { sent: 'Enviada', delivered: 'Entregue', read: 'Lida', received: '' }[m.status];
  return <span className={m.status === 'read' ? 'text-sky-500' : 'text-slate-400'} title={label}>{m.status === 'sent' ? '✓' : '✓✓'}</span>;
}

function Bubble({ m }: { m: Message }) {
  const mine = m.direction === 'outbound';
  if (m.type === 'template') {
    return (
      <div className="flex justify-end">
        <div className="flex max-w-[70%] flex-col items-end">
          <div className="mb-0.5 text-[11px] text-slate-500">
            📋 Template <span className="font-mono">{m.payload?.template?.name}</span>
            {m.sender_name ? ` · ${m.sender_name}` : (m.payload?.source as { api_key?: string } | undefined)?.api_key ? ` · automático (${(m.payload.source as { api_key: string }).api_key})` : ''}
          </div>
          <TemplatePreview header={m.payload?.header} body={m.body ?? ''} footer={m.payload?.footer} buttons={m.payload?.buttons ?? []} />
          <div className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-400">{clock(m.created_at)} <Ticks m={m} /></div>
          {m.status === 'failed' && <div className="text-xs text-red-600">{m.error_detail ?? 'Não foi possível enviar'}</div>}
        </div>
      </div>
    );
  }
  const tone = m.is_private ? 'bg-amber-50 ring-1 ring-amber-200' : mine ? 'bg-brand-100' : 'bg-white ring-1 ring-slate-200';
  const label = OTHER_LABEL[m.type];
  // documento recebido sem legenda: o "body" é o próprio nome do arquivo, que já aparece no cartão
  const showBody = m.body && !(m.type === 'document' && m.body === m.media?.name);
  return (
    <div className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[70%] rounded-lg px-3 py-2 text-sm shadow-xs ${tone}`}>
        {m.is_private && <div className="mb-0.5 text-[11px] font-semibold text-amber-700">Nota interna · {m.sender_name}</div>}
        {m.sender_type === 'bot' && <div className="mb-0.5 text-[11px] font-semibold text-slate-500">🤖 Resposta automática</div>}
        {!m.is_private && mine && m.sender_name && <div className="mb-0.5 text-[11px] font-semibold text-brand-700">{m.sender_name}</div>}
        {label && <div className="text-slate-500">{label}</div>}
        <MediaContent m={m} />
        {showBody && <div className={`whitespace-pre-wrap break-words ${m.media ? 'mt-1' : ''}`}>{m.body}</div>}
        <div className="mt-0.5 flex items-center justify-end gap-1 text-[11px] text-slate-400">
          {clock(m.created_at)} <Ticks m={m} />
        </div>
        {m.status === 'failed' && <div className="mt-1 text-xs text-red-600">{m.error_detail ?? 'Não foi possível enviar'}</div>}
      </div>
    </div>
  );
}

export function ConversationView({ id, onToggleContact }: { id: string; onToggleContact: () => void }) {
  const qc = useQueryClient();
  const { me } = useAuth();
  const conv = useQuery({ queryKey: ['conversation', id], queryFn: () => api<Conversation>(`/conversations/${id}`) });
  const msgs = useQuery({ queryKey: ['messages', id], queryFn: () => api<Message[]>(`/conversations/${id}/messages`) });
  const [text, setText] = useState('');
  const [isNote, setIsNote] = useState(false);
  const [error, setError] = useState('');
  const [transfer, setTransfer] = useState(false);
  const canned = useCanned();
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuClosed, setMenuClosed] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [templateDialog, setTemplateDialog] = useState<'here' | 'new' | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const c = conv.data;

  // marca como lida ao abrir e quando chegam novas mensagens com a conversa aberta
  useEffect(() => {
    if (c && c.unread_count > 0 && c.status !== 'resolved' && document.visibilityState === 'visible') {
      api(`/conversations/${id}/read`, { body: {} }).catch(() => {});
    }
  }, [id, c?.unread_count, c?.status]);

  useLayoutEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); }, [msgs.data?.length, id]);
  useEffect(() => { setText(''); setError(''); setIsNote(false); setFile(null); }, [id]);

  const onConv = (updated: Conversation) => {
    qc.setQueryData(['conversation', id], updated);
    qc.invalidateQueries({ queryKey: ['conversations'] });
    qc.invalidateQueries({ queryKey: ['counts'] });
  };
  const fail = (e: Error) => setError(e.message);

  const send = useMutation({
    mutationFn: (body: string) => api<Message>(`/conversations/${id}/messages`, { body: { body, isPrivate: isNote } }),
    onSuccess: (m) => { upsertMessage(qc, m); setText(''); setError(''); },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'WINDOW_CLOSED') qc.invalidateQueries({ queryKey: ['conversation', id] });
      fail(e);
    },
  });
  const sendFile = useMutation({
    mutationFn: ({ f, caption }: { f: File; caption: string }) => {
      const form = new FormData();
      form.set('file', f);
      if (caption) form.set('caption', caption);
      return api<Message>(`/conversations/${id}/attachments`, { body: form });
    },
    onSuccess: (m) => { upsertMessage(qc, m); setText(''); setFile(null); setError(''); },
    onError: fail,
  });
  const assign = useMutation({
    mutationFn: (assigneeId: string | null) => api<Conversation>(`/conversations/${id}/assign`, { body: { assigneeId } }),
    onSuccess: onConv, onError: fail,
  });
  const setStatus = useMutation({
    mutationFn: (status: string) => api<Conversation>(`/conversations/${id}/status`, { body: { status } }),
    onSuccess: onConv, onError: fail,
  });

  if (!c) return <div className="grid flex-1 place-items-center text-slate-400">{conv.isError ? 'Conversa não encontrada' : 'Carregando…'}</div>;

  const closed = c.status === 'resolved';
  const windowOpen = c.can_send_free_text;
  const canType = !closed && (isNote || windowOpen);
  const left = windowLeft(c.window_expires_at);

  const busy = send.isPending || sendFile.isPending;
  const submit = () => {
    const t = text.trim();
    if (!canType || busy) return;
    if (file && !isNote) sendFile.mutate({ f: file, caption: t });
    else if (t) send.mutate(t);
  };
  const pick = (f: File | undefined | null) => {
    if (!f) return;
    if (f.size > MAX_UPLOAD) { setError('Arquivo acima de 100 MB, limite do WhatsApp'); return; }
    setIsNote(false);
    setError('');
    setFile(f);
  };
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const f = e.clipboardData.files[0];
    if (f) { e.preventDefault(); pick(f); }
  };
  const canAttach = !closed && windowOpen;
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (canAttach) pick(e.dataTransfer.files[0]);
  };
  const query = !menuClosed && canType ? slashQuery(text) : null;
  const matches = query === null ? [] : filterCanned(canned.data, query);
  const pickCanned = (r: { id: string; content: string }) => {
    setText(fillCanned(r.content, c, me!));
    setMenuIndex(0);
    api(`/canned-responses/${r.id}/used`, { body: {} }).catch(() => {});
    requestAnimationFrame(() => { const el = textRef.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (query !== null) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setMenuIndex((i) => Math.min(i + 1, matches.length - 1)); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setMenuIndex((i) => Math.max(i - 1, 0)); return; }
      if (e.key === 'Escape') { e.preventDefault(); setMenuClosed(true); return; }
      if ((e.key === 'Enter' || e.key === 'Tab') && matches[menuIndex]) { e.preventDefault(); pickCanned(matches[menuIndex]!); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
  };
  const onText = (v: string) => { setText(v); setMenuIndex(0); if (!v.startsWith('/')) setMenuClosed(false); };

  let lastDay = '';
  return (
    <section className="relative flex min-w-0 flex-1 flex-col"
      onDragOver={(e) => { if (canAttach && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
      onDrop={onDrop}>
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center border-2 border-dashed border-brand-500 bg-brand-50/80 text-brand-700">
          Solte o arquivo para anexar
        </div>
      )}
      <header className="flex items-center gap-3 border-b border-slate-200 bg-white px-4 py-2.5">
        <button onClick={onToggleContact} className="flex min-w-0 items-center gap-3 text-left" title="Dados do contato">
          <Avatar name={c.contact.name} />
          <div className="min-w-0">
            <div className="truncate font-semibold">{c.contact.name}</div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
              <span>#{c.number}</span>·<span>{c.contact.phone}</span>·<span>{c.department_name ?? 'Sem departamento'}</span>
              {c.assignee_name && <>·<span>com {c.assignee_name}</span></>}
            </div>
          </div>
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Badge tone={closed ? 'slate' : c.status === 'queued' ? 'amber' : 'brand'}>{STATUS_LABEL[c.status]}</Badge>
          {!closed && c.assignee_id !== me?.id && (
            <Button variant="primary" onClick={() => assign.mutate(me!.id)} disabled={assign.isPending}>Assumir</Button>
          )}
          {!closed && <Button onClick={() => setTransfer(true)}>Transferir</Button>}
          {!closed && c.status !== 'pending' && c.assignee_id && (
            <Button variant="ghost" onClick={() => setStatus.mutate('pending')} title="Aguardando retorno do cliente">Pendente</Button>
          )}
          {!closed && <Button variant="danger" onClick={() => setStatus.mutate('resolved')}>Encerrar</Button>}
        </div>
      </header>

      <div className="flex-1 space-y-2 overflow-y-auto bg-slate-50 px-6 py-4">
        {msgs.data?.map((m) => {
          const d = dayLabel(m.created_at);
          const sep = d !== lastDay; lastDay = d;
          return (
            <div key={m.id}>
              {sep && <div className="my-3 text-center"><span className="rounded-full bg-white px-3 py-1 text-xs text-slate-500 ring-1 ring-slate-200">{d}</span></div>}
              <Bubble m={m} />
            </div>
          );
        })}
        <div ref={bottom} />
      </div>

      <footer className="border-t border-slate-200 bg-white p-3">
        {!closed && !windowOpen && !isNote && (
          <div className="mb-2 flex items-center gap-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 ring-1 ring-amber-200">
            <span className="flex-1">A janela de 24h está fechada. Para falar com o cliente, envie um <b>template aprovado</b>; a conversa livre volta quando ele responder.</span>
            <Button variant="primary" onClick={() => setTemplateDialog('here')}>Enviar template</Button>
          </div>
        )}
        {closed && (
          <div className="mb-2 flex items-center gap-3 text-sm text-slate-500">
            <span className="flex-1">Conversa encerrada. Uma nova mensagem do cliente abre outro atendimento.</span>
            <Button onClick={() => setTemplateDialog('new')}>Chamar o cliente de novo</Button>
          </div>
        )}
        {error && <div className="mb-2 text-sm text-red-600">{error}</div>}
        <div className="mb-2 flex items-center gap-3 text-xs">
          <div className="inline-flex rounded-md bg-slate-100 p-0.5">
            <button onClick={() => setIsNote(false)} className={`rounded px-2 py-1 ${!isNote ? 'bg-white shadow-sm' : 'text-slate-500'}`}>Responder</button>
            <button onClick={() => { setIsNote(true); setFile(null); }} className={`rounded px-2 py-1 ${isNote ? 'bg-amber-100 text-amber-800 shadow-sm' : 'text-slate-500'}`}>Nota interna</button>
          </div>
          {windowOpen && left && !closed && <span className="text-slate-400">Janela de 24h: {left} restantes</span>}
          {!closed && (
            <button onClick={() => setTemplateDialog('here')} className="ml-auto text-slate-500 hover:text-slate-800">📋 Template</button>
          )}
        </div>
        {file && (
          <div className="mb-2 flex items-center gap-2 rounded-md bg-slate-50 px-3 py-2 text-sm ring-1 ring-slate-200">
            <span aria-hidden>📎</span>
            <span className="truncate font-medium">{file.name}</span>
            <span className="shrink-0 text-xs text-slate-500">{fileSize(file.size)}</span>
            <button className="ml-auto text-slate-400 hover:text-slate-600" onClick={() => setFile(null)} aria-label="Remover anexo">✕</button>
          </div>
        )}
        <div className="relative flex items-end gap-2">
          {query !== null && <CannedMenu items={matches} active={menuIndex} onPick={pickCanned} onHover={setMenuIndex} />}
          <input ref={fileInput} type="file" className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
          <Button variant="ghost" className="py-2" title="Anexar arquivo (ou cole/arraste)" aria-label="Anexar arquivo"
                  disabled={!canAttach || isNote} onClick={() => fileInput.current?.click()}>📎</Button>
          <textarea ref={textRef} rows={2} value={text} onChange={(e) => onText(e.target.value)} onKeyDown={onKey} onPaste={onPaste} disabled={!canType}
            placeholder={isNote ? 'Nota visível só para a equipe…' : file ? 'Legenda (opcional)' : 'Digite a mensagem ou / para respostas rápidas (Enter envia)'}
            className={`flex-1 resize-none rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 disabled:bg-slate-50
              ${isNote ? 'border-amber-300 bg-amber-50/50 focus:ring-amber-300/40' : 'border-slate-300 focus:border-brand-500 focus:ring-brand-500/20'}`} />
          <Button variant="primary" className="py-2" onClick={submit} disabled={!canType || (!text.trim() && !file) || busy}>
            {busy ? 'Enviando…' : isNote ? 'Salvar nota' : 'Enviar'}
          </Button>
        </div>
      </footer>
      {templateDialog && (
        <TemplateSendDialog conversation={templateDialog === 'here' ? c : undefined}
          initialPhone={c.contact.phone ?? ''} initialName={c.contact.name}
          onClose={() => setTemplateDialog(null)}
          onSent={(convId, m) => { if (m) upsertMessage(qc, m); if (convId !== id) location.hash = `c/${convId}`; }} />
      )}
      {transfer && <TransferDialog conversation={c} onClose={() => setTransfer(false)} onDone={onConv} />}
    </section>
  );
}
