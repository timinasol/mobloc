import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError } from '../api';
import type { BusinessHours, DayKey, Department } from '../types';
import { Button, inputCls } from './ui';

const DAYS: { key: DayKey; label: string }[] = [
  { key: 'mon', label: 'Segunda' }, { key: 'tue', label: 'Terça' }, { key: 'wed', label: 'Quarta' }, { key: 'thu', label: 'Quinta' },
  { key: 'fri', label: 'Sexta' }, { key: 'sat', label: 'Sábado' }, { key: 'sun', label: 'Domingo' },
];

const toText = (ranges?: [string, string][]) => (ranges ?? []).map(([a, b]) => `${a}-${b}`).join(', ');
function parseRanges(text: string): [string, string][] | null {
  if (!text.trim()) return [];
  const out: [string, string][] = [];
  for (const part of text.split(/[,;]/)) {
    const m = /^\s*(\d{1,2}):?(\d{2})\s*(?:-|às|a)\s*(\d{1,2}):?(\d{2})\s*$/i.exec(part);
    if (!m) return null;
    out.push([`${m[1]!.padStart(2, '0')}:${m[2]}`, `${m[3]!.padStart(2, '0')}:${m[4]}`]);
  }
  return out;
}

export function DepartmentSettings({ dept, onDone }: { dept: Department; onDone: () => void }) {
  const qc = useQueryClient();
  const bh = dept.business_hours ?? {};
  const [autoAssign, setAuto] = useState(dept.auto_assign);
  const [max, setMax] = useState(dept.max_open_per_agent);
  const [always, setAlways] = useState(!bh.days);
  const [days, setDays] = useState<Record<DayKey, string>>(() =>
    Object.fromEntries(DAYS.map((d) => [d.key, bh.days ? toText(bh.days[d.key]) : ['sat', 'sun'].includes(d.key) ? '' : '08:00-18:00'])) as Record<DayKey, string>);
  const [holidays, setHolidays] = useState((bh.holidays ?? []).join(', '));
  const [msg, setMsg] = useState(dept.out_of_hours_msg ?? '');
  const [localError, setLocalError] = useState('');

  const save = useMutation({
    mutationFn: (body: unknown) => api(`/departments/${dept.id}`, { method: 'PATCH', body }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['departments'] }); onDone(); },
  });

  const submit = () => {
    setLocalError('');
    let businessHours: BusinessHours | null = null;
    if (!always) {
      const parsed: BusinessHours['days'] = {};
      for (const d of DAYS) {
        const r = parseRanges(days[d.key]);
        if (r === null) { setLocalError(`${d.label}: use o formato 08:00-12:00, 13:00-18:00`); return; }
        if (r.length) parsed[d.key] = r;
      }
      const hol = holidays.split(/[,\s]+/).filter(Boolean).map((h) => {
        const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(h);
        return m ? `${m[3]}-${m[2]}-${m[1]}` : h;
      });
      businessHours = { tz: 'America/Sao_Paulo', days: parsed, holidays: hol };
    }
    save.mutate({ autoAssign, maxOpenPerAgent: max, businessHours, outOfHoursMsg: msg });
  };
  const serverError = save.error instanceof ApiError
    ? save.error.issues?.map((i) => i.message).join(' · ') || save.error.message : (save.error as Error | null)?.message;

  return (
    <div className="space-y-5 rounded-lg bg-white p-5 ring-1 ring-slate-200">
      <h3 className="font-semibold">{dept.name}</h3>
      <section className="space-y-2">
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={autoAssign} onChange={(e) => setAuto(e.target.checked)} />
          <span>
            <span className="font-medium">Distribuição automática</span>
            <span className="block text-sm text-slate-500">Conversas novas vão direto para o atendente disponível com menos atendimentos, em rodízio. Quem está em pausa não recebe.</span>
          </span>
        </label>
        <label className="flex items-center gap-2 pl-6 text-sm">
          Limite por atendente:
          <input type="number" min={1} max={100} className={`${inputCls} w-20 py-1`} value={max} onChange={(e) => setMax(Number(e.target.value))} />
          conversas em atendimento ao mesmo tempo <span className="text-slate-400">("aguardando cliente" não conta)</span>
        </label>
      </section>

      <section className="space-y-2">
        <div className="font-medium">Horário de atendimento</div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} /> Atende 24 horas, todos os dias
        </label>
        {!always && (
          <div className="space-y-1.5">
            {DAYS.map((d) => (
              <label key={d.key} className="grid grid-cols-[6rem_1fr] items-center gap-2 text-sm">
                <span>{d.label}</span>
                <input className={`${inputCls} py-1`} placeholder="Fechado" value={days[d.key]}
                       onChange={(e) => setDays({ ...days, [d.key]: e.target.value })} />
              </label>
            ))}
            <p className="text-xs text-slate-400">Ex.: 08:00-12:00, 13:00-18:00 · deixe vazio para fechado · horário de Brasília</p>
            <label className="grid grid-cols-[6rem_1fr] items-center gap-2 text-sm">
              <span>Feriados</span>
              <input className={`${inputCls} py-1`} placeholder="25/12/2026, 01/01/2027" value={holidays} onChange={(e) => setHolidays(e.target.value)} />
            </label>
          </div>
        )}
        <label className="block space-y-1">
          <span className="text-sm font-medium">Resposta automática fora do horário <span className="font-normal text-slate-400">(opcional, enviada uma vez por conversa)</span></span>
          <textarea className={inputCls} rows={3} value={msg} onChange={(e) => setMsg(e.target.value)} disabled={always}
                    placeholder="Olá! Nosso horário de atendimento é de segunda a sexta, das 8h às 18h. Assim que abrirmos, respondemos você." />
        </label>
      </section>

      {(localError || serverError) && <p className="text-sm text-red-600">{localError || serverError}</p>}
      <div className="flex gap-2">
        <Button variant="primary" onClick={submit} disabled={save.isPending}>Salvar</Button>
        <Button variant="ghost" onClick={onDone}>Cancelar</Button>
      </div>
    </div>
  );
}
