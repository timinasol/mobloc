import { useCallback, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useAuth } from './auth';
import { useRealtime } from './realtime';
import type { Conversation, Counts, Message } from './types';
import { PresenceToggle } from './components/PresenceToggle';
import { Admin } from './components/Admin';
import { Templates } from './components/Templates';
import { Library } from './components/Library';
import { ApiPage } from './components/ApiPage';
import { DemoPage } from './components/DemoPage';
import { useDemoConfig } from './demo';
import { ContactPanel } from './components/ContactPanel';
import { ConversationList } from './components/ConversationList';
import { ConversationView } from './components/ConversationView';
import { Login } from './components/Login';
import { Avatar } from './components/ui';

function readHash() {
  const h = location.hash.slice(1);
  if (h === 'admin') return { page: 'admin' as const };
  if (h === 'templates') return { page: 'templates' as const };
  if (h === 'atalhos') return { page: 'library' as const };
  if (h === 'api') return { page: 'api' as const };
  if (h === 'demo') return { page: 'demo' as const };
  return { page: 'inbox' as const, id: h.startsWith('c/') ? h.slice(2) : undefined };
}

function Shell() {
  const { me, logout } = useAuth();
  const [route, setRoute] = useState(readHash);
  const [showContact, setShowContact] = useState(true);
  useEffect(() => {
    const on = () => setRoute(readHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  const onIncoming = useCallback((m: Message) => {
    if (document.visibilityState !== 'visible' && 'Notification' in window && Notification.permission === 'granted') {
      new Notification('Nova mensagem', { body: m.body ?? 'Mídia recebida', tag: m.conversation_id });
    }
  }, []);
  const [assignedToast, setAssignedToast] = useState<Conversation | null>(null);
  const onAssigned = useCallback((c: Conversation) => {
    if (location.hash === `#c/${c.id}`) return; // foi a própria pessoa que assumiu ou respondeu
    setAssignedToast(c);
    setTimeout(() => setAssignedToast((t) => (t?.id === c.id ? null : t)), 8000);
    if (document.visibilityState !== 'visible' && 'Notification' in window && Notification.permission === 'granted') {
      new Notification('Nova conversa para você', { body: `${c.contact.name}: ${c.last_message_preview ?? ''}`, tag: c.id });
    }
  }, []);
  const connected = useRealtime(onIncoming, me?.id, onAssigned);
  useEffect(() => { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); }, []);

  const counts = useQuery({ queryKey: ['counts'], queryFn: () => api<Counts>('/conversations/counts') });
  useEffect(() => {
    const n = counts.data?.queue ?? 0;
    document.title = n > 0 ? `(${n}) Atendimento` : 'Atendimento';
  }, [counts.data?.queue]);

  const open = (id: string) => { location.hash = `c/${id}`; };
  const isAdmin = me?.role === 'admin';
  const canManage = me?.role === 'admin' || me?.role === 'supervisor';
  const demo = useDemoConfig().data?.demo;

  return (
    <div className="flex h-full flex-col">
      <nav className="flex h-12 shrink-0 items-center gap-4 bg-slate-900 px-4 text-sm text-slate-300">
        <span className="font-semibold text-white">💬 Atendimento</span>
        <a href="#" className={route.page === 'inbox' ? 'text-white' : 'hover:text-white'}>Conversas</a>
        {demo && canManage && <a href="#demo" className={`rounded bg-amber-400/20 px-2 py-0.5 text-amber-200 ${route.page === 'demo' ? 'ring-1 ring-amber-300' : 'hover:bg-amber-400/30'}`}>▶ Demonstração</a>}
        <a href="#atalhos" className={route.page === 'library' ? 'text-white' : 'hover:text-white'}>Atalhos e etiquetas</a>
        {canManage && <a href="#templates" className={route.page === 'templates' ? 'text-white' : 'hover:text-white'}>Templates</a>}
        {isAdmin && <a href="#api" className={route.page === 'api' ? 'text-white' : 'hover:text-white'}>API</a>}
        {isAdmin && <a href="#admin" className={route.page === 'admin' ? 'text-white' : 'hover:text-white'}>Administração</a>}
        <div className="ml-auto flex items-center gap-3">
          {!connected && <span className="rounded bg-red-500/20 px-2 py-0.5 text-xs text-red-200">Reconectando…</span>}
          <PresenceToggle />
          <Avatar name={me!.name} size="sm" />
          <span className="hidden sm:inline">{me!.name}</span>
          <button onClick={logout} className="hover:text-white">Sair</button>
        </div>
      </nav>
      {demo && (
        <div className="bg-amber-100 px-4 py-1 text-center text-xs text-amber-900">
          Ambiente de demonstração: dados fictícios, nenhuma mensagem é enviada ao WhatsApp real.
        </div>
      )}
      {assignedToast && (
        <button onClick={() => { open(assignedToast.id); setAssignedToast(null); }}
          className="fixed right-4 bottom-4 z-50 flex max-w-sm items-center gap-3 rounded-lg bg-slate-900 px-4 py-3 text-left text-sm text-white shadow-xl">
          <span className="text-lg">📥</span>
          <span><b>Nova conversa para você:</b> {assignedToast.contact.name}<br />
            <span className="text-slate-300">{assignedToast.last_message_preview}</span></span>
        </button>
      )}
      {route.page === 'admin' && isAdmin ? <Admin /> : route.page === 'templates' && canManage ? <Templates /> : route.page === 'library' ? <Library /> : route.page === 'api' && isAdmin ? <ApiPage /> : route.page === 'demo' && demo && canManage ? <DemoPage /> : (
        <div className="flex min-h-0 flex-1">
          <ConversationList selectedId={route.id} onSelect={open} />
          {route.id ? (
            <>
              <ConversationView key={route.id} id={route.id} onToggleContact={() => setShowContact((v) => !v)} />
              {showContact && <ContactPanel conversationId={route.id} onOpen={open} />}
            </>
          ) : (
            <div className="grid flex-1 place-items-center text-slate-400">Selecione uma conversa</div>
          )}
        </div>
      )}
    </div>
  );
}

export function App() {
  const { me, loading } = useAuth();
  if (loading) return <div className="grid h-full place-items-center text-slate-400">Carregando…</div>;
  return me ? <Shell /> : <Login />;
}
