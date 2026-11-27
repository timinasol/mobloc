import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { api } from '../api';
import type { Canned, Conversation, Me } from '../types';

export const CANNED_VARS = [
  { key: '{nome}', help: 'primeiro nome do cliente' },
  { key: '{nome_completo}', help: 'nome completo do cliente' },
  { key: '{atendente}', help: 'seu nome' },
  { key: '{protocolo}', help: 'número do atendimento' },
];

export function fillCanned(text: string, c: Conversation, me: Me): string {
  const first = c.contact.name.split(' ')[0] ?? '';
  return text
    .replaceAll('{nome}', first).replaceAll('{nome_completo}', c.contact.name)
    .replaceAll('{atendente}', me.name.split(' ')[0] ?? me.name).replaceAll('{protocolo}', `#${c.number}`);
}

/** A busca é o que vem depois da "/" no começo do campo. Ex.: "/bol" → "bol". */
export function slashQuery(text: string): string | null {
  const m = /^\/([\p{L}\d_-]*)$/u.exec(text);
  return m ? m[1]!.toLowerCase() : null;
}

export function useCanned() {
  return useQuery({ queryKey: ['canned'], queryFn: () => api<Canned[]>('/canned-responses'), staleTime: 60_000 });
}

export function filterCanned(list: Canned[] | undefined, query: string): Canned[] {
  if (!list) return [];
  const q = query.normalize('NFD').replace(/\p{M}/gu, '');
  const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  const starts = list.filter((r) => r.shortcut.startsWith(q));
  const rest = list.filter((r) => !r.shortcut.startsWith(q) && (norm(r.shortcut).includes(q) || norm(r.content).includes(q)));
  return [...starts, ...rest].slice(0, 8);
}

const SCOPE = { personal: 'Minha', department: 'Depto.', global: 'Empresa' };

export function CannedMenu({ items, active, onPick, onHover }: {
  items: Canned[]; active: number; onPick: (r: Canned) => void; onHover: (i: number) => void;
}) {
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => { ref.current?.children[active]?.scrollIntoView({ block: 'nearest' }); }, [active]);
  return (
    <div className="absolute right-0 bottom-full left-0 z-20 mb-2 overflow-hidden rounded-lg bg-white shadow-lg ring-1 ring-slate-200">
      <div className="border-b border-slate-100 px-3 py-1.5 text-xs text-slate-500">
        Respostas rápidas · ↑↓ para escolher, Enter ou Tab para inserir, Esc para fechar
      </div>
      {items.length === 0 ? (
        <div className="px-3 py-3 text-sm text-slate-500">Nenhum atalho encontrado. Crie em <a className="text-brand-700 underline" href="#atalhos">Atalhos</a>.</div>
      ) : (
        <ul ref={ref} role="listbox" className="max-h-64 overflow-y-auto">
          {items.map((r, i) => (
            <li key={r.id} role="option" aria-selected={i === active}
                onMouseDown={(e) => { e.preventDefault(); onPick(r); }} onMouseEnter={() => onHover(i)}
                className={`cursor-pointer px-3 py-2 ${i === active ? 'bg-brand-50' : ''}`}>
              <div className="flex items-center gap-2">
                <span className="font-mono text-sm font-semibold text-brand-700">/{r.shortcut}</span>
                <span className="text-[11px] text-slate-400">{SCOPE[r.scope]}{r.department_name ? ` · ${r.department_name}` : ''}</span>
              </div>
              <div className="truncate text-sm text-slate-600">{r.content}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
