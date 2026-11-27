import { useState, type FormEvent } from 'react';
import { useAuth } from '../auth';
import { Button, inputCls } from './ui';
import { useDemoConfig } from '../demo';

export function Login() {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const demo = useDemoConfig().data;
  const quick = async (mail: string) => {
    setBusy(true); setError('');
    try { await login(mail, demo!.password!); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try { await login(email, password); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="grid min-h-full place-items-center p-4">
      <div className="w-full max-w-sm space-y-4">
      <form onSubmit={submit} className="space-y-4 rounded-xl bg-white p-8 shadow-sm ring-1 ring-slate-200">
        <div className="flex items-center gap-2">
          <div className="grid size-9 place-items-center rounded-lg bg-brand-600 text-lg text-white">💬</div>
          <h1 className="text-lg font-semibold">Atendimento</h1>
        </div>
        <label className="block space-y-1">
          <span className="text-sm font-medium">E-mail</span>
          <input className={inputCls} type="email" autoComplete="username" required value={email}
                 onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="block space-y-1">
          <span className="text-sm font-medium">Senha</span>
          <input className={inputCls} type="password" autoComplete="current-password" required value={password}
                 onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button variant="primary" className="w-full py-2" disabled={busy}>{busy ? 'Entrando…' : 'Entrar'}</Button>
      </form>
      {demo?.demo && (
        <div className="space-y-2 rounded-xl bg-white p-5 shadow-sm ring-1 ring-amber-200">
          <div className="text-sm font-semibold text-amber-800">Demonstração: entre com um clique</div>
          {demo.accounts!.map((a) => (
            <button key={a.email} onClick={() => quick(a.email)} disabled={busy}
                    className="flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm ring-1 ring-slate-200 hover:bg-slate-50">
              <span><span className="font-medium">{a.name}</span><span className="block text-xs text-slate-500">{a.label}</span></span>
              <span className="text-xs text-slate-400">{a.email}</span>
            </button>
          ))}
          <p className="text-xs text-slate-500">Senha de todos: <code className="rounded bg-slate-100 px-1">{demo.password}</code></p>
        </div>
      )}
      </div>
    </div>
  );
}
