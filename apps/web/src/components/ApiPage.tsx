import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { Badge, Button, inputCls } from './ui';

interface ApiKey { id: string; name: string; key_prefix: string; last_used_at: string | null; revoked_at: string | null;
                   created_at: string; created_by_name: string | null; notification_count: number }
interface Notification { id: string; phone: string; template: string; status: string; error: { message: string } | null;
                         createdAt: string; protocol: number | null; apiKeyName: string; idempotencyKey: string | null }

const dt = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const STATUS: Record<string, { label: string; tone: 'slate' | 'brand' | 'amber' | 'red' }> = {
  queued: { label: 'Na fila', tone: 'slate' }, sent: { label: 'Enviada', tone: 'slate' },
  delivered: { label: 'Entregue', tone: 'brand' }, read: { label: 'Lida', tone: 'brand' }, failed: { label: 'Falhou', tone: 'red' },
};

function Copy({ text }: { text: string }) {
  const [ok, setOk] = useState(false);
  return <Button variant="ghost" onClick={() => { navigator.clipboard?.writeText(text); setOk(true); setTimeout(() => setOk(false), 1500); }}>
    {ok ? 'Copiado ✓' : 'Copiar'}</Button>;
}

export function ApiPage() {
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ['api-keys'], queryFn: () => api<ApiKey[]>('/api-keys') });
  const notifications = useQuery({ queryKey: ['notifications'], queryFn: () => api<Notification[]>('/notifications?limit=50'),
                                   refetchInterval: 10_000 });
  const [name, setName] = useState('');
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const create = useMutation({
    mutationFn: () => api<{ name: string; key: string }>('/api-keys', { body: { name } }),
    onSuccess: (r) => { setCreated(r); setName(''); qc.invalidateQueries({ queryKey: ['api-keys'] }); },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/api-keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['api-keys'] }),
  });
  const origin = window.location.origin;
  const example = `curl -X POST ${origin}/api/v1/notifications \\
  -H "Authorization: Bearer ${created?.key ?? 'SUA_CHAVE'}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "phone": "31988887777",
    "name": "Maria Oliveira",
    "template": "pedido_enviado",
    "variables": ["Maria", "#8812", "BR123456789"],
    "idempotencyKey": "pedido-8812-enviado"
  }'`;

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-5xl space-y-8">
        <section className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold">API de notificações</h2>
            <p className="text-sm text-slate-500">Permite que o ERP, a loja ou o sistema de cobrança enviem avisos automáticos pelo WhatsApp usando templates aprovados.
              Se o cliente responder, a conversa cai na fila do departamento.</p>
          </div>
          {created && (
            <div className="space-y-2 rounded-lg bg-amber-50 p-4 ring-1 ring-amber-200">
              <p className="text-sm font-medium text-amber-900">Chave "{created.name}" criada. Copie agora: ela não será mostrada de novo.</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 overflow-x-auto rounded bg-white px-3 py-2 font-mono text-sm ring-1 ring-amber-200">{created.key}</code>
                <Copy text={created.key} />
                <Button variant="ghost" onClick={() => setCreated(null)}>Fechar</Button>
              </div>
            </div>
          )}
          <div className="overflow-hidden rounded-lg bg-white ring-1 ring-slate-200">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500 uppercase">
                <tr><th className="px-4 py-2">Nome</th><th className="px-4 py-2">Chave</th><th className="px-4 py-2">Último uso</th>
                    <th className="px-4 py-2 text-right">Avisos</th><th className="px-4 py-2" /></tr>
              </thead>
              <tbody>
                {keys.data?.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-400">Nenhuma chave criada.</td></tr>}
                {keys.data?.map((k) => (
                  <tr key={k.id} className={`border-t border-slate-100 ${k.revoked_at ? 'opacity-50' : ''}`}>
                    <td className="px-4 py-2 font-medium">{k.name}{k.revoked_at && <Badge tone="red">Revogada</Badge>}</td>
                    <td className="px-4 py-2 font-mono text-xs">{k.key_prefix}…</td>
                    <td className="px-4 py-2 text-slate-500">{k.last_used_at ? dt.format(new Date(k.last_used_at)) : 'nunca'}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{k.notification_count}</td>
                    <td className="px-4 py-2 text-right">
                      {!k.revoked_at && <Button variant="ghost" className="text-red-600"
                        onClick={() => confirm(`Revogar "${k.name}"? O sistema que usa esta chave para de enviar na hora.`) && revoke.mutate(k.id)}>Revogar</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
            <input className={`${inputCls} max-w-xs`} placeholder="Nome (ex.: ERP, Loja virtual)" value={name} onChange={(e) => setName(e.target.value)} />
            <Button variant="primary" disabled={name.trim().length < 2 || create.isPending}>Criar chave</Button>
          </form>
        </section>

        <section className="space-y-2">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold">Como enviar</h3>
            <span className="ml-auto"><Copy text={example} /></span>
          </div>
          <pre className="overflow-x-auto rounded-lg bg-slate-900 p-4 text-xs leading-relaxed text-slate-100">{example}</pre>
          <ul className="list-inside list-disc space-y-1 text-sm text-slate-600">
            <li><b>Resposta 202</b> com o <code>id</code> do aviso. Consulte o andamento em <code>GET /api/v1/notifications/&#123;id&#125;</code>: <code>queued</code> → <code>sent</code> → <code>delivered</code> → <code>read</code>, ou <code>failed</code> com o motivo.</li>
            <li><b>idempotencyKey</b>: se o sistema repetir a chamada com a mesma chave, o aviso não é enviado de novo (resposta 200 com o mesmo aviso).</li>
            <li><b>variables</b>: na ordem do template ({'{{1}}'}, {'{{2}}'}…). Use <code>headerVariables</code> se o cabeçalho tiver variável. Opcional: <code>department</code> (nome) e <code>metadata</code> (qualquer JSON seu, devolvido na consulta).</li>
            <li>Erros trazem um <code>code</code>: <code>TEMPLATE_NOT_FOUND</code>, <code>TEMPLATE_NOT_APPROVED</code>, <code>INVALID_VARIABLES</code>, <code>INVALID_PHONE</code>, <code>CONTACT_OPTED_OUT</code>, <code>RATE_LIMITED</code> (máx. 600/min por chave).</li>
          </ul>
        </section>

        <section className="space-y-2">
          <h3 className="font-semibold">Últimos avisos enviados</h3>
          <div className="overflow-hidden rounded-lg bg-white ring-1 ring-slate-200">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500 uppercase">
                <tr><th className="px-4 py-2">Quando</th><th className="px-4 py-2">Telefone</th><th className="px-4 py-2">Template</th>
                    <th className="px-4 py-2">Origem</th><th className="px-4 py-2">Status</th></tr>
              </thead>
              <tbody>
                {notifications.data?.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-400">Nenhum aviso ainda.</td></tr>}
                {notifications.data?.map((n) => (
                  <tr key={n.id} className="border-t border-slate-100">
                    <td className="px-4 py-2 text-slate-500">{dt.format(new Date(n.createdAt))}</td>
                    <td className="px-4 py-2 tabular-nums">+{n.phone}</td>
                    <td className="px-4 py-2 font-mono text-xs">{n.template}</td>
                    <td className="px-4 py-2">{n.apiKeyName}</td>
                    <td className="px-4 py-2">
                      <Badge tone={STATUS[n.status]?.tone ?? 'slate'}>{STATUS[n.status]?.label ?? n.status}</Badge>
                      {n.error && <div className="text-xs text-red-600">{n.error.message}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
