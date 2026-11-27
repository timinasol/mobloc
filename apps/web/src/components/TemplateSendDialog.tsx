import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api } from '../api';
import type { Conversation, Message, Template, WhatsappNumber } from '../types';
import { TemplatePreview } from './TemplatePreview';
import { Button, inputCls, Modal } from './ui';

const fill = (text: string | undefined, values: string[]) =>
  text?.replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n) => values[Number(n) - 1]?.trim() || m);

/**
 * Escolher e preencher um template. Com `conversation`, envia nela;
 * sem, abre uma nova conversa com o telefone informado.
 */
export function TemplateSendDialog({ conversation, onClose, onSent, initialPhone = '', initialName = '' }: {
  conversation?: Conversation;
  initialPhone?: string;
  initialName?: string;
  onClose: () => void;
  onSent: (conversationId: string, message?: Message) => void;
}) {
  const qc = useQueryClient();
  const templates = useQuery({ queryKey: ['templates', 'approved'], queryFn: () => api<Template[]>('/templates?approved=1') });
  const numbers = useQuery({ queryKey: ['whatsapp-numbers'], queryFn: () => api<WhatsappNumber[]>('/whatsapp-numbers'),
                             enabled: !conversation });
  const [templateId, setTemplateId] = useState('');
  const [header, setHeader] = useState<string[]>([]);
  const [body, setBody] = useState<string[]>([]);
  const [phone, setPhone] = useState(initialPhone);
  const [name, setName] = useState(initialName);
  const [numberId, setNumberId] = useState('');

  const usable = useMemo(() => templates.data?.filter((t) => !t.parts.headerFormat || t.parts.headerFormat === 'TEXT') ?? [], [templates.data]);
  const t = usable.find((x) => x.id === templateId);
  const firstName = (conversation?.contact.name ?? name).split(' ')[0] ?? '';

  const choose = (id: string) => {
    const next = usable.find((x) => x.id === id);
    setTemplateId(id);
    setHeader(Array(next?.parts.headerVars ?? 0).fill(''));
    // a 1ª variável do corpo costuma ser o nome do cliente
    setBody(Array.from({ length: next?.parts.bodyVars ?? 0 }, (_, i) => (i === 0 ? firstName : '')));
  };

  const send = useMutation({
    mutationFn: async () => {
      if (conversation) {
        const m = await api<Message>(`/conversations/${conversation.id}/template`, { body: { templateId, header, body } });
        return { id: conversation.id, m };
      }
      const c = await api<Conversation>('/conversations/start', {
        body: { templateId, header, body, phone, name: name || undefined, whatsappNumberId: numberId || numbers.data?.[0]?.id } });
      return { id: c.id, m: undefined };
    },
    onSuccess: ({ id, m }) => {
      qc.invalidateQueries({ queryKey: ['conversations'] });
      qc.invalidateQueries({ queryKey: ['counts'] });
      onSent(id, m);
      onClose();
    },
  });

  const filled = t && [...header, ...body].every((v) => v.trim()) && (conversation || phone.trim());

  return (
    <Modal title={conversation ? 'Enviar template' : 'Nova conversa'} onClose={onClose} wide>
      <div className="grid gap-5 md:grid-cols-[1fr_auto]">
        <div className="space-y-3">
          {!conversation && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-sm font-medium">Telefone</span>
                  <input className={inputCls} placeholder="(31) 98888-7777" value={phone} onChange={(e) => setPhone(e.target.value)} autoFocus />
                </label>
                <label className="block space-y-1">
                  <span className="text-sm font-medium">Nome <span className="font-normal text-slate-400">(opcional)</span></span>
                  <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
                </label>
              </div>
              {(numbers.data?.length ?? 0) > 1 && (
                <label className="block space-y-1">
                  <span className="text-sm font-medium">Enviar pelo número</span>
                  <select className={inputCls} value={numberId} onChange={(e) => setNumberId(e.target.value)}>
                    {numbers.data!.map((n) => <option key={n.id} value={n.id}>{n.display_name} ({n.phone_e164})</option>)}
                  </select>
                </label>
              )}
            </>
          )}
          <label className="block space-y-1">
            <span className="text-sm font-medium">Template</span>
            <select className={inputCls} value={templateId} onChange={(e) => choose(e.target.value)}>
              <option value="" disabled>{templates.isLoading ? 'Carregando…' : usable.length ? 'Escolha…' : 'Nenhum template aprovado'}</option>
              {usable.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.category === 'MARKETING' ? 'Marketing' : 'Utilidade'}</option>)}
            </select>
          </label>
          {header.map((v, i) => (
            <label key={`h${i}`} className="block space-y-1">
              <span className="text-sm font-medium">Cabeçalho {'{{1}}'}</span>
              <input className={inputCls} value={v} onChange={(e) => setHeader([e.target.value])} />
            </label>
          ))}
          {body.map((v, i) => (
            <label key={`b${i}`} className="block space-y-1">
              <span className="text-sm font-medium">Variável {`{{${i + 1}}}`}</span>
              <input className={inputCls} value={v} onChange={(e) => setBody(body.map((x, j) => (j === i ? e.target.value : x)))} />
            </label>
          ))}
          {t?.category === 'MARKETING' && (
            <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-800">
              Template de marketing: a Meta cobra mais caro e só entrega para quem aceitou receber esse tipo de mensagem.
            </p>
          )}
          {send.error && <p className="text-sm text-red-600">{(send.error as Error).message}</p>}
        </div>
        <div className="rounded-lg bg-[#e7ddd3] p-3 md:w-72">
          {t ? <TemplatePreview header={fill(t.parts.header, header)} body={fill(t.parts.body, body)!} footer={t.parts.footer}
                                buttons={t.parts.buttons} />
             : <div className="grid h-full min-h-32 place-items-center text-sm text-slate-600">Pré-visualização</div>}
        </div>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>Cancelar</Button>
        <Button variant="primary" disabled={!filled || send.isPending} onClick={() => send.mutate()}>
          {send.isPending ? 'Enviando…' : 'Enviar template'}
        </Button>
      </div>
    </Modal>
  );
}
