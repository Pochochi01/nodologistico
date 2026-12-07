import { useState } from 'react';
import { api, session } from '../services/api';
import { ErrorBox, Field, Modal, Spinner, useToast } from './ui';

/**
 * Cambio de contraseña. Sin `user`: cambio propio (pide la actual). Con `user`: blanqueo por un administrador.
 * Política (validada también en el servidor): 8+ caracteres con letras y números.
 */
export default function PasswordModal({ user, onClose }) {
  const own = !user;
  const [actual, setActual] = useState('');
  const [nueva, setNueva] = useState('');
  const [repetir, setRepetir] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const policyOk = nueva.length >= 8 && /[A-Za-z]/.test(nueva) && /\d/.test(nueva);

  const submit = async (e) => {
    e.preventDefault();
    if (nueva !== repetir) { setErr(new Error('Las contraseñas no coinciden')); return; }
    setBusy(true); setErr(null);
    try {
      if (own) { const { data } = await api.post('/auth/password', { actual, nueva }); if (data?.token) session.setToken(data.token); }
      else await api.post(`/users/${user.id}/password`, { password: nueva });
      toast(own ? 'Contraseña actualizada' : `Contraseña de ${user.nombre} blanqueada`); onClose();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={own ? 'Cambiar mi contraseña' : `Blanquear contraseña · ${user.nombre}`}>
      <form onSubmit={submit} className="space-y-4">
        {own && <Field label="Contraseña actual"><input className="input" type="password" autoComplete="current-password" required value={actual} onChange={(e) => setActual(e.target.value)} /></Field>}
        <Field label="Nueva contraseña"><input className="input" type="password" autoComplete="new-password" required minLength={8} value={nueva} onChange={(e) => setNueva(e.target.value)} /></Field>
        <Field label="Repetir"><input className="input" type="password" autoComplete="new-password" required value={repetir} onChange={(e) => setRepetir(e.target.value)} /></Field>
        <p className={`text-xs ${policyOk ? 'text-emerald-300' : 'text-slate-500'}`}>Mínimo 8 caracteres, con letras y números.</p>
        {!own && <p className="text-xs text-slate-400">Comunicá la nueva contraseña al usuario por un canal seguro; queda registrado en la auditoría (sin el valor).</p>}
        <ErrorBox error={err} />
        <button className="btn-primary w-full" disabled={busy || !policyOk}>{busy ? <Spinner /> : 'Guardar'}</button>
      </form>
    </Modal>
  );
}
