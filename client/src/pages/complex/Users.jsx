import { useState } from 'react';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import PasswordModal from '../../components/PasswordModal';
import Icon from '../../components/Icon';
import { Badge, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, useToast } from '../../components/ui';

const ROL_LABEL = { ADMIN_COMPLEJO: 'Administrador', OPERARIO: 'Operario', CLIENTE: 'Cliente', PUNTO_VENTA: 'Punto de venta' };
const ROL_TONE = { ADMIN_COMPLEJO: 'violet', OPERARIO: 'sky', CLIENTE: 'brand', PUNTO_VENTA: 'amber' };

export default function Users() {
  const { data, loading, error, reload } = useApi('/users');
  const [creating, setCreating] = useState(false);
  const [resetting, setResetting] = useState(null);
  const toast = useToast();
  const { can } = useAuth();
  const roles = useApi('/roles');
  const AMBITO_OK = { ADMIN_COMPLEJO: ['TODOS', 'DEPOSITO'], OPERARIO: ['TODOS', 'DEPOSITO'], PUNTO_VENTA: ['TODOS', 'PUNTO_VENTA'] };
  const rolesFor = (scope) => (roles.data || []).filter((r) => r.activo && AMBITO_OK[scope]?.includes(r.ambito));
  const changeRole = async (u, roleId) => {
    try { await api.patch(`/users/${u.id}/role`, { role_id: Number(roleId) }); toast('Rol actualizado'); reload(); } catch (e) { toast(e.message, 'rose'); }
  };
  const toggle = async (u) => {
    try { await api.patch(`/users/${u.id}/active`, { activo: !u.activo }); reload(); } catch (e) { toast(e.message, 'rose'); }
  };
  return (
    <>
      <PageHeader title="Usuarios del complejo" subtitle="Operarios de depósito y clientes asignados a un canal de venta."
        actions={<button className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" />Nuevo usuario</button>} />
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Nombre</th><th>Email</th><th>Tipo</th><th>Rol</th><th>Canal / PV</th><th>Estado</th><th /></tr></thead>
            <tbody>
              {data?.map((u) => (
                <tr key={u.id}>
                  <td className="font-medium text-white">{u.razon_social || u.nombre}</td>
                  <td className="text-slate-400">{u.email}</td>
                  <td><Badge tone={ROL_TONE[u.rol]}>{ROL_LABEL[u.rol]}</Badge></td>
                  <td>
                    {u.rol === 'CLIENTE' ? <span className="text-slate-500">—</span> : (
                      <select className="input h-9 min-w-[11rem] py-1 text-sm" value={u.role_id || ''} disabled={!can('roles.gestionar') && !can('usuarios.gestionar')}
                        onChange={(e) => changeRole(u, e.target.value)} aria-label={`Rol de ${u.nombre}`}>
                        {!u.role_id && <option value="">Sin rol</option>}
                        {rolesFor(u.rol).map((r) => <option key={r.id} value={r.id}>{r.nombre}</option>)}
                      </select>
                    )}
                  </td>
                  <td className="text-slate-300">{u.canal_nombre || u.pos_nombre || '—'}</td>
                  <td><Badge tone={u.activo ? 'emerald' : 'rose'}>{u.activo ? 'Activo' : 'Inactivo'}</Badge></td>
                  <td className="space-x-2 whitespace-nowrap text-right">
                    {can('usuarios.gestionar') && <button className="btn-ghost min-h-[36px] px-3 text-xs" onClick={() => setResetting(u)}>Blanquear clave</button>}
                    <button className="btn-ghost min-h-[36px] px-3 text-xs" onClick={() => toggle(u)}>{u.activo ? 'Desactivar' : 'Activar'}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {resetting && <PasswordModal user={resetting} onClose={() => setResetting(null)} />}
      {creating && <UserForm onClose={() => setCreating(false)} onSaved={() => { setCreating(false); reload(); }} />}
    </>
  );
}

function UserForm({ onClose, onSaved }) {
  const channels = useApi('/channels');
  const posList = useApi('/points-of-sale');
  const [f, setF] = useState({ rol: 'OPERARIO', nombre: '', email: '', password: '', sales_channel_id: '', point_of_sale_id: '', razon_social: '', cuit: '', direccion_entrega: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault(); setBusy(true);
    try { await api.post('/users', f); toast('Usuario creado'); onSaved(); } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Nuevo usuario">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Rol">
          {Object.entries(ROL_LABEL).map(([k, l]) => (
            <button type="button" key={k} role="radio" aria-checked={f.rol === k} onClick={() => setF({ ...f, rol: k })}
              className={`min-h-[44px] rounded-xl text-sm font-medium transition-colors duration-150 ${f.rol === k ? 'bg-white text-ink-950' : 'bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'}`}>{l}</button>
          ))}
        </div>
        <Field label="Nombre de contacto"><input className="input" required value={f.nombre} onChange={set('nombre')} /></Field>
        <Field label="Email"><input className="input" type="email" required value={f.email} onChange={set('email')} /></Field>
        <Field label="Contraseña inicial"><input className="input" type="password" minLength={8} required value={f.password} onChange={set('password')} /></Field>
        {f.rol === 'PUNTO_VENTA' && (
          <Field label="Punto de venta">
            <select className="input" required value={f.point_of_sale_id} onChange={set('point_of_sale_id')}>
              <option value="">Seleccionar…</option>
              {posList.data?.filter((p) => p.activo).map((p) => <option key={p.id} value={p.id}>{p.codigo} · {p.nombre}</option>)}
            </select>
          </Field>
        )}
        {f.rol === 'CLIENTE' && (
          <>
            <Field label="Canal de venta">
              <select className="input" required value={f.sales_channel_id} onChange={set('sales_channel_id')}>
                <option value="">Seleccionar…</option>
                {channels.data?.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
              </select>
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Razón social"><input className="input" required value={f.razon_social} onChange={set('razon_social')} /></Field>
              <Field label="CUIT / RIF"><input className="input num" required value={f.cuit} onChange={set('cuit')} /></Field>
            </div>
            <Field label="Dirección de entrega"><input className="input" value={f.direccion_entrega} onChange={set('direccion_entrega')} /></Field>
          </>
        )}
        <ErrorBox error={err} />
        <button className="btn-primary w-full" disabled={busy}>{busy ? <Spinner /> : 'Crear usuario'}</button>
      </form>
    </Modal>
  );
}
