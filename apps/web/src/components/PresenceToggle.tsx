import { useMutation } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';

/** Disponível: recebe conversas da distribuição automática. Pausa: continua atendendo as suas, mas não recebe novas. */
export function PresenceToggle() {
  const { me } = useAuth();
  const [presence, setPresence] = useState<'online' | 'away'>(me?.presence === 'away' ? 'away' : 'online');
  useEffect(() => { if (me?.presence === 'away') setPresence('away'); }, [me?.presence]);
  const m = useMutation({
    mutationFn: (p: 'online' | 'away') => api<{ presence: 'online' | 'away' }>('/auth/presence', { method: 'PATCH', body: { presence: p } }),
    onSuccess: (r) => setPresence(r.presence),
  });
  const online = presence === 'online';
  return (
    <button onClick={() => m.mutate(online ? 'away' : 'online')} disabled={m.isPending}
      title={online ? 'Recebendo novas conversas. Clique para pausar.' : 'Em pausa: não recebe novas conversas. Clique para ficar disponível.'}
      className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ${
        online ? 'bg-brand-500/15 text-brand-100 ring-brand-500/40' : 'bg-amber-500/15 text-amber-200 ring-amber-500/40'}`}>
      <span className={`size-2 rounded-full ${online ? 'bg-brand-500' : 'bg-amber-400'}`} />
      {online ? 'Disponível' : 'Em pausa'}
    </button>
  );
}
