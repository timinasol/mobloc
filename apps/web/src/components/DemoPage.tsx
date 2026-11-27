import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { useDemoConfig } from '../demo';
import { Button, inputCls } from './ui';

type Attachment = 'none' | 'image' | 'document';
const SCENARIOS: { title: string; phone: string; name: string; text: string; attachment?: Attachment; hint: string }[] = [
  { title: 'Cliente novo pede orçamento', phone: '5531966660001', name: 'Marcos Vieira', hint: 'cai na fila de Vendas e é distribuído para quem está Disponível',
    text: 'Olá! Minha conta de luz vem uns R$ 450. Vale a pena colocar energia solar?' },
  { title: 'Cliente manda foto do telhado', phone: '5531988887777', name: 'Maria Oliveira', attachment: 'image', hint: 'entra na conversa da Maria, com a Ana',
    text: 'Esse é o outro telhado, da casa da praia. Dá para colocar também?' },
  { title: 'Cliente envia comprovante', phone: '5531977776666', name: 'João Pedro Santos', attachment: 'document', hint: 'conversa do João no Financeiro',
    text: 'Paguei agora, segue o comprovante' },
  { title: 'Cliente responde o template', phone: '5531944443333', name: 'Patrícia Gomes', hint: 'reabre a janela de 24h da Patrícia (estava fechada)',
    text: 'Sim, pode chamar! Tenho interesse.' },
  { title: 'Cliente responde aviso do ERP', phone: '5531911110000', name: 'Fernando Rocha', hint: 'aviso automático sem dono: a resposta entra na fila',
    text: 'Obrigado! Qual a previsão de entrega?' },
];

export function DemoPage() {
  const qc = useQueryClient();
  const { me } = useAuth();
  const cfg = useDemoConfig().data;
  const [phone, setPhone] = useState('5531988887777');
  const [name, setName] = useState('Maria Oliveira');
  const [text, setText] = useState('');
  const [attachment, setAttachment] = useState<Attachment>('none');
  const [sentInfo, setSentInfo] = useState('');

  const send = useMutation({
    mutationFn: (b: { phone: string; name: string; text: string; attachment: Attachment }) => api('/demo/customer-message', { body: b }),
    onSuccess: (_, b) => { setSentInfo(`Mensagem de ${b.name} enviada. Abra "Conversas" para ver chegando.`); setText(''); },
  });
  const reset = useMutation({
    mutationFn: () => api('/demo/reset', { body: {} }),
    onSuccess: () => { qc.invalidateQueries(); setSentInfo('Dados de demonstração restaurados.'); },
  });
  const known = cfg?.customers ?? [];

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-5xl space-y-8">
        <div>
          <h2 className="text-lg font-semibold">Painel de demonstração</h2>
          <p className="text-sm text-slate-500">Faça o papel do cliente no WhatsApp. A mensagem percorre o mesmo caminho de uma mensagem real
            (webhook assinado → fila → atendente em tempo real), mas nada sai para o WhatsApp. Dica: deixe esta tela numa aba e "Conversas" em outra.</p>
        </div>
        {sentInfo && <div className="rounded-md bg-brand-50 px-4 py-2 text-sm text-brand-700 ring-1 ring-brand-100">{sentInfo}</div>}

        <section className="space-y-3">
          <h3 className="font-semibold">Cenários prontos</h3>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {SCENARIOS.map((s) => (
              <button key={s.title} disabled={send.isPending}
                onClick={() => send.mutate({ phone: s.phone, name: s.name, text: s.text, attachment: s.attachment ?? 'none' })}
                className="rounded-lg bg-white p-4 text-left ring-1 ring-slate-200 hover:ring-brand-500">
                <div className="font-medium">{s.title}</div>
                <div className="mt-1 text-sm text-slate-600">"{s.text}"{s.attachment === 'image' ? ' 📷' : s.attachment === 'document' ? ' 📄' : ''}</div>
                <div className="mt-2 text-xs text-slate-400">{s.name} · {s.hint}</div>
              </button>
            ))}
          </div>
        </section>

        <section className="space-y-3 rounded-lg bg-white p-5 ring-1 ring-slate-200">
          <h3 className="font-semibold">Mensagem livre de cliente</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-sm font-medium">Cliente</span>
              <select className={inputCls} value={known.some((c) => c.phone === phone) ? phone : ''}
                      onChange={(e) => { const c = known.find((k) => k.phone === e.target.value); if (c) { setPhone(c.phone); setName(c.name); } else { setPhone(''); setName(''); } }}>
                {known.map((c) => <option key={c.phone} value={c.phone}>{c.name}</option>)}
                <option value="">Novo cliente…</option>
              </select>
            </label>
            {!known.some((c) => c.phone === phone) && (
              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1"><span className="text-sm font-medium">Nome</span>
                  <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></label>
                <label className="block space-y-1"><span className="text-sm font-medium">Telefone</span>
                  <input className={inputCls} placeholder="31 99999-0000" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
              </div>
            )}
          </div>
          <textarea className={inputCls} rows={3} placeholder="O que o cliente escreve…" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex flex-wrap items-center gap-3 text-sm">
            Anexo:
            {(['none', 'image', 'document'] as const).map((a) => (
              <label key={a} className="flex items-center gap-1">
                <input type="radio" checked={attachment === a} onChange={() => setAttachment(a)} />
                {{ none: 'nenhum', image: 'foto', document: 'PDF' }[a]}
              </label>
            ))}
            <Button variant="primary" className="ml-auto" disabled={send.isPending || !phone || (!text.trim() && attachment === 'none')}
                    onClick={() => send.mutate({ phone, name: name || 'Cliente', text, attachment })}>Enviar como cliente</Button>
          </div>
          {send.error && <p className="text-sm text-red-600">{(send.error as Error).message}</p>}
        </section>

        <section className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2 rounded-lg bg-white p-5 ring-1 ring-slate-200">
            <h3 className="font-semibold">Acessos de demonstração</h3>
            <table className="w-full text-sm">
              <tbody>
                {cfg?.accounts?.map((a) => (
                  <tr key={a.email} className="border-t border-slate-100 first:border-0">
                    <td className="py-1.5">{a.name}<div className="text-xs text-slate-500">{a.label}</div></td>
                    <td className="py-1.5 text-right font-mono text-xs">{a.email}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-slate-500">Senha de todos: <code className="rounded bg-slate-100 px-1">{cfg?.password}</code>.
              Abra uma janela anônima para entrar com outro perfil ao mesmo tempo.</p>
          </div>
          {me?.role === 'admin' && (
            <div className="space-y-2 rounded-lg bg-white p-5 ring-1 ring-slate-200">
              <h3 className="font-semibold">Restaurar dados</h3>
              <p className="text-sm text-slate-500">Apaga tudo o que foi feito na demonstração e volta ao estado inicial. Use antes de cada apresentação.</p>
              <Button variant="danger" disabled={reset.isPending}
                      onClick={() => confirm('Restaurar todos os dados de demonstração?') && reset.mutate()}>
                {reset.isPending ? 'Restaurando…' : 'Restaurar dados de demonstração'}
              </Button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
