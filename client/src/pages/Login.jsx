import { useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { Button, Field, inputCls, Spinner } from '../ui.jsx';

const DEMO = [
  ['super@crm.test', 'Super Admin'],
  ['admin1@crm.test', 'Admin (Sales team)'],
  ['member01@crm.test', 'Member'],
];

export default function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('super@crm.test');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email.trim(), password);
      navigate(location.state?.from?.pathname || '/', { replace: true });
    } catch (err) {
      setError(err.message || 'Login failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-900 p-4">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-600 text-3xl">
            💬
          </div>
          <h1 className="text-2xl font-bold text-white">WhatsApp CRM</h1>
          <p className="mt-1 text-sm text-slate-400">
            One WhatsApp Business number · 40 teammates · SLA escalation
          </p>
        </div>

        <form onSubmit={submit} className="space-y-4 rounded-2xl bg-white p-6 shadow-xl">
          <Field label="Email">
            <input
              className={inputCls}
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </Field>
          <Field label="Password">
            <input
              className={inputCls}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </Field>

          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>
          )}

          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? <Spinner /> : 'Sign in'}
          </Button>

          <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-500">
            <p className="mb-1 font-semibold text-slate-600">Demo accounts (after `npm run seed`)</p>
            {DEMO.map(([addr, label]) => (
              <button
                key={addr}
                type="button"
                onClick={() => setEmail(addr)}
                className="block w-full rounded px-1 py-0.5 text-left hover:bg-slate-100"
              >
                <span className="font-mono text-slate-600">{addr}</span> — {label}
              </button>
            ))}
            <p className="mt-1">Passwords printed by the seed script (env SEED_*).</p>
          </div>
        </form>
      </div>
    </div>
  );
}
