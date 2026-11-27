import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from '../api';
import type { Department, Role, User } from '../types';
import { Badge, Button, inputCls } from './ui';
import { DepartmentSettings } from './DepartmentSettings';

const ROLE_LABEL: Record<Role, string> = { admin: 'Administrador', supervisor: 'Supervisor', agent: 'Atendente' };

export function Admin() {
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const depts = useQuery({ queryKey: ['departments'], queryFn: () => api<Department[]>('/departments') });
  const deptName = (id: string) => depts.data?.find((d) => d.id === id)?.name ?? '?';

  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'agent' as Role, departmentIds: [] as string[] });
  const createUser = useMutation({
    mutationFn: () => api('/users', { body: form }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['users'] }); setForm({ ...form, name: '', email: '', password: '' }); },
  });
  const toggleActive = useMutation({
    mutationFn: (u: User) => api(`/users/${u.id}`, { method: 'PATCH', body: { isActive: !u.is_active } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
  const [deptNameInput, setDeptName] = useState('');
  const [editingDept, setEditingDept] = useState<string | null>(null);
  const createDept = useMutation({
    mutationFn: () => api('/departments', { body: { name: deptNameInput } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['departments'] }); setDeptName(''); },
  });

  const submitUser = (e: FormEvent) => { e.preventDefault(); createUser.mutate(); };
  const submitDept = (e: FormEvent) => { e.preventDefault(); createDept.mutate(); };

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="mx-auto max-w-5xl space-y-8">
        <section>
          <h2 className="mb-3 text-lg font-semibold">Equipe</h2>
          <div className="overflow-hidden rounded-lg bg-white ring-1 ring-slate-200">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500 uppercase">
                <tr><th className="px-4 py-2">Nome</th><th className="px-4 py-2">Perfil</th><th className="px-4 py-2">Departamentos</th>
                    <th className="px-4 py-2 text-right">Em atendimento</th><th className="px-4 py-2" /></tr>
              </thead>
              <tbody>
                {users.data?.map((u) => (
                  <tr key={u.id} className={`border-t border-slate-100 ${u.is_active ? '' : 'opacity-50'}`}>
                    <td className="px-4 py-2">
                      <div className="font-medium">{u.presence === 'online' ? '🟢' : '⚪'} {u.name}</div>
                      <div className="text-xs text-slate-500">{u.email}</div>
                    </td>
                    <td className="px-4 py-2">{ROLE_LABEL[u.role]}</td>
                    <td className="space-x-1 px-4 py-2">{u.department_ids.map((d) => <Badge key={d}>{deptName(d)}</Badge>)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{u.open_count}</td>
                    <td className="px-4 py-2 text-right">
                      <Button variant="ghost" onClick={() => toggleActive.mutate(u)}>{u.is_active ? 'Desativar' : 'Reativar'}</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <form onSubmit={submitUser} className="mt-4 grid gap-3 rounded-lg bg-white p-4 ring-1 ring-slate-200 sm:grid-cols-2">
            <h3 className="font-medium sm:col-span-2">Novo usuário</h3>
            <input className={inputCls} placeholder="Nome" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input className={inputCls} placeholder="E-mail" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            <input className={inputCls} placeholder="Senha inicial (mín. 8)" type="password" required minLength={8} value={form.password}
                   onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <select className={inputCls} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
              {Object.entries(ROLE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <fieldset className="flex flex-wrap gap-3 sm:col-span-2">
              <legend className="mb-1 text-sm text-slate-500">Departamentos</legend>
              {depts.data?.map((d) => (
                <label key={d.id} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" checked={form.departmentIds.includes(d.id)} onChange={(e) => setForm({
                    ...form, departmentIds: e.target.checked ? [...form.departmentIds, d.id] : form.departmentIds.filter((x) => x !== d.id) })} />
                  {d.name}
                </label>
              ))}
            </fieldset>
            {createUser.error && <p className="text-sm text-red-600 sm:col-span-2">{(createUser.error as Error).message}</p>}
            <div className="sm:col-span-2"><Button variant="primary" disabled={createUser.isPending}>Criar usuário</Button></div>
          </form>
        </section>

        <section>
          <h2 className="mb-3 text-lg font-semibold">Departamentos</h2>
          <div className="space-y-2">
            {depts.data?.map((d) => editingDept === d.id ? (
              <DepartmentSettings key={d.id} dept={d} onDone={() => setEditingDept(null)} />
            ) : (
              <div key={d.id} className="flex flex-wrap items-center gap-3 rounded-lg bg-white px-4 py-3 text-sm ring-1 ring-slate-200">
                <span className="font-medium">{d.name}</span>
                <span className="text-slate-400">{d.member_count} pessoas</span>
                <Badge tone={d.auto_assign ? 'brand' : 'slate'}>{d.auto_assign ? `Distribuição automática · até ${d.max_open_per_agent}` : 'Distribuição manual'}</Badge>
                <Badge>{d.business_hours?.days ? 'Com horário' : '24h'}</Badge>
                <Button variant="ghost" className="ml-auto" onClick={() => setEditingDept(d.id)}>Configurar</Button>
              </div>
            ))}
          </div>
          <form onSubmit={submitDept} className="mt-3 flex max-w-md gap-2">
            <input className={inputCls} placeholder="Novo departamento" required value={deptNameInput} onChange={(e) => setDeptName(e.target.value)} />
            <Button variant="primary" disabled={createDept.isPending}>Adicionar</Button>
          </form>
          {createDept.error && <p className="mt-1 text-sm text-red-600">{(createDept.error as Error).message}</p>}
        </section>
      </div>
    </div>
  );
}
