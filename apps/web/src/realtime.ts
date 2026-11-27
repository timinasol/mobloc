import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { getToken } from './api';
import type { Conversation, Message } from './types';

export function upsertMessage(qc: QueryClient, m: Message) {
  qc.setQueryData<Message[]>(['messages', m.conversation_id], (old) => {
    if (!old) return old;
    const i = old.findIndex((x) => x.id === m.id);
    if (i === -1) return [...old, m];
    const copy = old.slice();
    copy[i] = m;
    return copy;
  });
}

/** Conecta ao Socket.IO e mantém o cache do React Query em dia. */
export function useRealtime(onIncoming?: (m: Message) => void, meId?: string, onAssigned?: (c: Conversation) => void) {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);
  const notified = useRef(new Set<string>());

  useEffect(() => {
    const socket = io({ auth: { token: getToken() }, transports: ['websocket'] });
    let pending: ReturnType<typeof setTimeout> | undefined;
    const refreshLists = () => {
      clearTimeout(pending);
      pending = setTimeout(() => {
        qc.invalidateQueries({ queryKey: ['conversations'] });
        qc.invalidateQueries({ queryKey: ['counts'] });
      }, 150);
    };

    socket.on('connect', () => { setConnected(true); refreshLists(); });
    socket.on('disconnect', () => setConnected(false));
    socket.on('auth_error', () => window.dispatchEvent(new Event('auth:logout')));
    socket.on('conversation.updated', (c: Conversation) => {
      const prev = qc.getQueryData<Conversation>(['conversation', c.id]);
      if (meId && c.assignee_id === meId && prev?.assignee_id !== meId && !notified.current.has(c.id)) {
        notified.current.add(c.id);
        onAssigned?.(c);
      }
      if (c.assignee_id !== meId) notified.current.delete(c.id);
      qc.setQueryData(['conversation', c.id], c);
      refreshLists();
    });
    socket.on('message.created', (m: Message) => {
      upsertMessage(qc, m);
      if (m.direction === 'inbound') onIncoming?.(m);
    });
    socket.on('message.updated', (m: Message) => upsertMessage(qc, m));

    return () => { clearTimeout(pending); socket.close(); };
  }, [qc, onIncoming, meId, onAssigned]);

  return connected;
}
