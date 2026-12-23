import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import Logo from '../components/Logo';
import { Spinner } from '../components/ui';
import SubscriptionBlockedModal from '../components/SubscriptionBlockedModal';
import { useAuth, homeFor } from '../context/AuthContext';

const DEMO = [
  ['Super Admin', 'super@demo.com'],
  ['Admin complejo', 'admin.norte@demo.com'],
  ['Operario', 'operario.norte@demo.com'],
  ['Cliente', 'cliente1.norte@demo.com'],
  ['Punto de venta', 'pv1.norte@demo.com'],
];

export default function Login() {
  const { login } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(params.get('expired') ? 'Tu sesión expiró. Ingresá nuevamente.' : '');
  const [busy, setBusy] = useState(false);
  // Complex blocked (debt, suspension, inactive): from this login, or from a session cut while it was open (?bloqueo=)
  const [blocked, setBlocked] = useState(() => (params.get('bloqueo') ? { motivo: params.get('bloqueo') } : null));

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const u = await login(email, password);
      nav(homeFor(u), { replace: true });
    } catch (err) {
      if (err.details?.code === 'COMPLEX_BLOCKED') { setBlocked(err.details); setError(err.message); } else setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <div className="relative hidden overflow-hidden lg:block">
        <img src="/img/login.webp" alt="" className="absolute inset-0 h-full w-full object-cover" />
        <div className="absolute inset-0 bg-gradient-to-tr from-ink-950 via-ink-950/50 to-transparent" />
        <div className="absolute bottom-12 left-12 right-12">
          <p className="max-w-md text-3xl font-bold leading-tight text-white">Cada lote, cada canal, cada complejo. En tiempo real.</p>
        </div>
      </div>

      <div className="flex flex-col justify-center px-6 py-12 sm:px-12">
        <div className="mx-auto w-full max-w-sm animate-fade-up">
          <Link to="/" aria-label="Inicio"><Logo /></Link>
          <h1 className="mt-10 text-2xl font-bold tracking-tight text-white">Ingresar</h1>
          <p className="mt-1 text-sm text-slate-400">Usá tus credenciales del complejo.</p>

          <form onSubmit={submit} className="mt-8 space-y-4">
            <label className="block">
              <span className="label">Email</span>
              <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            <label className="block">
              <span className="label">Contraseña</span>
              <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            {error && <p className="rounded-xl bg-rose-500/10 px-3 py-2.5 text-sm text-rose-200" role="alert">{error}</p>}
            <button className="btn-primary btn-xl w-full" disabled={busy}>{busy ? <Spinner /> : 'Ingresar'}</button>
          </form>

          {import.meta.env.DEV && (
            <div className="mt-10">
              <p className="label">Usuarios demo · contraseña Demo1234!</p>
              <div className="grid grid-cols-2 gap-2">
                {DEMO.map(([l, e]) => (
                  <button key={e} type="button" onClick={() => { setEmail(e); setPassword('Demo1234!'); }} className="btn-ghost min-h-[40px] text-xs">{l}</button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      {blocked && <SubscriptionBlockedModal info={blocked} onClose={() => setBlocked(null)} />}
    </div>
  );
}
