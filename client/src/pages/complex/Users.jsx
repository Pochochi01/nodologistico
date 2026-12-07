import { useMemo, useState } from 'react';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import PasswordModal from '../../components/PasswordModal';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, useToast } from '../../components/ui';
import { smartFilter } from '../../utils/search';

const ROL_LABEL = { ADMIN_COMPLEJO: 'Administrador', OPERARIO: 'Depósito', CLIENTE: 'Cliente', PUNTO_VENTA: 'Punto de venta' };
const ROL_TONE = { ADMIN_COMPLEJO: 'violet', OPERARIO: 'sky', CLIENTE: 'brand', PUNTO_VENTA: 'amber' };
const AMBITO_OK = { ADMIN_COMPLEJO: ['TODOS', 'DEPOSITO'], OPERARIO: ['TODOS', 'DEPOSITO'], PUNTO_VENTA: ['TODOS', 'PUNTO_VENTA'] };
const fullName = (u) => [u.nombre, u.apellido].filter(Boolean).join(' ');

/**
 * Usuarios del complejo: alta, edición completa, activación, blanqueo de clave y borrado definitivo.
 * The server decides what the current user may do with each row (`gestionable`, anti privilege escalation) and
 * enforces it on every endpoint; the screen only hides / disables what would be rejected.
 */
export default function Users() {
  const { data, loading, error, reload } = useApi('/users');
  const roles = useApi('/roles');
  const [q, setQ] = useState('');
  const [scope, setScope] = useState('');
  const [editing, setEditing] = useState(null); // {} = new
  const [resetting, setResetting] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const toast = useToast();
  const { can } = useAuth();
  const manage = can('usuarios.gestionar');

  const rows = useMemo(() => {
    const base = (data || []).filter((u) => !scope || u.rol === scope);
    return q.trim() ? smartFilter(base, q, (u) => [fullName(u), u.email, u.razon_social, u.role_nombre, u.pos_nombre, u.telefono]) : base;
  }, [data, q, scope]);

  const toggle = async (u) => {
    setBusyId(u.id);
    try { await api.patch(`/users/${u.id}/active`, { activo: !u.activo }); toast(u.activo ? `${fullName(u)} desactivado` : `${fullName(u)} activado`); reload(); }
    catch (e) { toast(e.message, 'rose'); } finally { setBusyId(null); }
  };

  return (
    <>
      <PageHeader title="Usuarios del complejo" subtitle="Personal de administración, depósito y puntos de venta, y clientes mayoristas."
        actions={manage && <button className="btn-primary" onClick={() => setEditing({})}><Icon name="plus" />Nuevo usuario</button>} />
      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <input className="input sm:max-w-sm" type="search" placeholder="Buscar por nombre, correo, rol…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar usuarios" />
        <select className="input sm:w-56" value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Tipo de usuario">
          <option value="">Todos los tipos</option>
          {Object.entries(ROL_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : !rows.length ? <Empty icon="users" title="No hay usuarios con ese criterio" /> : (
        <>
          {/* Mobile: cards (no horizontal scroll) */}
          <ul className="space-y-3 md:hidden">
            {rows.map((u) => (
              <li key={u.id} className="card p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-white">{u.razon_social || fullName(u)}{u.es_yo && <span className="ml-1 text-xs text-slate-500">(usted)</span>}</p>
                    <p className="break-all text-sm text-slate-400">{u.email}</p>
                    {u.telefono && <p className="text-sm text-slate-500">{u.telefono}</p>}
                  </div>
                  <Badge tone={u.activo ? 'emerald' : 'rose'}>{u.activo ? 'Activo' : 'Inactivo'}</Badge>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
                  <Badge tone={ROL_TONE[u.rol]}>{ROL_LABEL[u.rol]}</Badge>
                  {u.role_nombre && <Badge>{u.role_nombre}</Badge>}
                  {(u.canal_nombre || u.pos_nombre) && <Badge>{u.canal_nombre || u.pos_nombre}</Badge>}
                </div>
                <RowActions u={u} manage={manage} busy={busyId === u.id} onEdit={setEditing} onReset={setResetting} onToggle={toggle} onDelete={setDeleting} mobile />
              </li>
            ))}
          </ul>
          {/* Desktop: table */}
          <div className="table-wrap hidden md:block">
            <table className="tbl">
              <thead><tr><th>Nombre</th><th>Correo</th><th>Tipo</th><th>Rol</th><th>Canal / PV</th><th>Estado</th><th /></tr></thead>
              <tbody>
                {rows.map((u) => (
                  <tr key={u.id}>
                    <td className="font-medium text-white">{u.razon_social || fullName(u)}{u.es_yo && <span className="ml-1 text-xs text-slate-500">(usted)</span>}</td>
                    <td className="max-w-[16rem] truncate text-slate-400" title={u.email}>{u.email}</td>
                    <td><Badge tone={ROL_TONE[u.rol]}>{ROL_LABEL[u.rol]}</Badge></td>
                    <td className="text-slate-300">{u.role_nombre || '—'}</td>
                    <td className="text-slate-300">{u.canal_nombre || u.pos_nombre || '—'}</td>
                    <td><Badge tone={u.activo ? 'emerald' : 'rose'}>{u.activo ? 'Activo' : 'Inactivo'}</Badge></td>
                    <td className="text-right"><RowActions u={u} manage={manage} busy={busyId === u.id} onEdit={setEditing} onReset={setResetting} onToggle={toggle} onDelete={setDeleting} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {resetting && <PasswordModal user={resetting} onClose={() => setResetting(null)} />}
      {editing && <UserForm user={editing} roles={roles.data || []} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {deleting && <DeleteUser user={deleting} onClose={() => setDeleting(null)} onDeleted={() => { setDeleting(null); reload(); }} />}
    </>
  );
}

function RowActions({ u, manage, busy, onEdit, onReset, onToggle, onDelete, mobile = false }) {
  if (!manage) return null;
  const blocked = !u.gestionable;
  const cls = `btn-ghost min-h-[40px] px-3 text-xs ${mobile ? 'flex-1' : ''}`;
  return (
    <div className={`flex flex-wrap gap-2 ${mobile ? 'mt-3' : 'justify-end'}`}>
      {/* Own user: personal data only (access and password have their own flows) */}
      {(!blocked || u.es_yo) && <button className={cls} onClick={() => onEdit(u)}>Editar</button>}
      {!blocked && (
        <>
          <button className={cls} onClick={() => onReset(u)}>Blanquear clave</button>
          <button className={cls} onClick={() => onToggle(u)} disabled={busy}>{busy ? <Spinner className="h-4 w-4" /> : u.activo ? 'Desactivar' : 'Activar'}</button>
          <button className={`btn-danger min-h-[40px] px-3 text-xs ${mobile ? 'flex-1' : ''}`} onClick={() => onDelete(u)}>Eliminar</button>
        </>
      )}
      {blocked && !u.es_yo && <span className="self-center text-xs text-slate-500" title={u.motivo_no_gestionable}>🔒 {u.motivo_no_gestionable}</span>}
    </div>
  );
}

/** Create / edit (same form). Only changed fields are sent on edit; the server validates everything again. */
function UserForm({ user, roles, onClose, onSaved }) {
  const isNew = !user.id;
  const self = Boolean(user.es_yo);
  const channels = useApi('/channels');
  const posList = useApi('/points-of-sale');
  const [f, setF] = useState(() => ({
    rol: user.rol || 'OPERARIO', nombre: user.nombre || '', apellido: user.apellido || '', email: user.email || '', telefono: user.telefono || '',
    password: '', role_id: user.role_id ? String(user.role_id) : '', point_of_sale_id: user.point_of_sale_id ? String(user.point_of_sale_id) : '',
    activo: user.activo === undefined ? true : Boolean(user.activo),
    sales_channel_id: user.sales_channel_id ? String(user.sales_channel_id) : '', razon_social: user.razon_social || '', cuit: user.cuit || '', direccion_entrega: user.direccion_entrega || '',
  }));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const roleOptions = roles.filter((r) => (r.activo || String(r.id) === f.role_id) && AMBITO_OK[f.rol]?.includes(r.ambito));
  const scopes = isNew ? Object.keys(ROL_LABEL) : user.rol === 'CLIENTE' ? ['CLIENTE'] : ['ADMIN_COMPLEJO', 'OPERARIO', 'PUNTO_VENTA'];

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      if (isNew) {
        await api.post('/users', { ...f, role_id: f.role_id || undefined });
        toast('Usuario creado');
      } else {
        const body = { nombre: f.nombre, apellido: f.apellido, email: f.email, telefono: f.telefono };
        if (!self) Object.assign(body, { activo: f.activo, rol: f.rol, role_id: f.role_id || null, point_of_sale_id: f.rol === 'PUNTO_VENTA' ? f.point_of_sale_id : null, ...(f.password ? { password: f.password } : {}) });
        if (user.rol === 'CLIENTE') Object.assign(body, { razon_social: f.razon_social, cuit: f.cuit, sales_channel_id: f.sales_channel_id, direccion_entrega: f.direccion_entrega });
        const { data } = await api.put(`/users/${user.id}`, body);
        toast(!data.cambios ? 'Sin cambios' : data.sesiones_cerradas ? 'Usuario actualizado · se cerraron sus sesiones abiertas' : 'Usuario actualizado');
      }
      onSaved();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={isNew ? 'Nuevo usuario' : `Editar · ${fullName(user)}`}
      subtitle={self ? 'Su propio usuario: rol, estado y contraseña se gestionan por separado' : undefined}>
      <form onSubmit={submit} className="space-y-4">
        {!self && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Tipo de usuario">
            {scopes.map((k) => (
              <button type="button" key={k} role="radio" aria-checked={f.rol === k} onClick={() => setF({ ...f, rol: k, role_id: '' })}
                className={`min-h-[44px] rounded-xl text-sm font-medium transition-colors duration-150 ${f.rol === k ? 'bg-white text-ink-950' : 'bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'}`}>{ROL_LABEL[k]}</button>
            ))}
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nombre"><input className="input" required maxLength={120} value={f.nombre} onChange={set('nombre')} autoComplete="given-name" /></Field>
          <Field label="Apellido"><input className="input" maxLength={120} value={f.apellido} onChange={set('apellido')} autoComplete="family-name" /></Field>
          <Field label="Correo (usuario de ingreso)"><input className="input" type="email" required maxLength={160} value={f.email} onChange={set('email')} autoComplete="off" /></Field>
          <Field label="Teléfono"><input className="input" type="tel" inputMode="tel" maxLength={40} value={f.telefono} onChange={set('telefono')} /></Field>
        </div>
        {!self && f.rol !== 'CLIENTE' && (
          <Field label="Rol (permisos)">
            <select className="input" value={f.role_id} onChange={set('role_id')}>
              <option value="">{isNew || f.rol !== user.rol ? 'Rol predeterminado del tipo' : 'Sin cambios'}</option>
              {roleOptions.map((r) => <option key={r.id} value={r.id}>{r.nombre}{!r.activo ? ' (inactivo)' : ''}</option>)}
            </select>
          </Field>
        )}
        {!self && f.rol === 'PUNTO_VENTA' && (
          <Field label="Punto de venta asignado">
            <select className="input" required value={f.point_of_sale_id} onChange={set('point_of_sale_id')}>
              <option value="">Seleccionar…</option>
              {posList.data?.filter((p) => p.activo || String(p.id) === f.point_of_sale_id).map((p) => <option key={p.id} value={p.id}>{p.codigo} · {p.nombre}</option>)}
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
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Razón social"><input className="input" required value={f.razon_social} onChange={set('razon_social')} /></Field>
              <Field label="CUIT / RIF"><input className="input num" required value={f.cuit} onChange={set('cuit')} /></Field>
            </div>
            <Field label="Dirección de entrega"><input className="input" value={f.direccion_entrega} onChange={set('direccion_entrega')} /></Field>
          </>
        )}
        {!self && (
          <Field label={isNew ? 'Contraseña inicial' : 'Nueva contraseña (opcional)'}>
            <input className="input" type="password" minLength={8} required={isNew} autoComplete="new-password" value={f.password} onChange={set('password')}
              placeholder={isNew ? '' : 'Dejar vacío para no cambiarla'} />
          </Field>
        )}
        {!isNew && !self && (
          <label className="flex min-h-[44px] items-center gap-3 text-sm text-slate-300">
            <input type="checkbox" className="h-5 w-5" checked={f.activo} onChange={set('activo')} />Usuario activo
          </label>
        )}
        {!isNew && !self && (f.password || f.rol !== user.rol || !f.activo) && (
          <p className="text-xs text-amber-300">Al guardar se cerrarán las sesiones abiertas de este usuario.</p>
        )}
        <ErrorBox error={err} />
        <button className="btn-primary w-full" disabled={busy}>{busy ? <Spinner /> : isNew ? 'Crear usuario' : 'Guardar cambios'}</button>
      </form>
    </Modal>
  );
}

/** Definitive deletion: shows the dependencies first; with operational history the user can only be deactivated. */
function DeleteUser({ user, onClose, onDeleted }) {
  const check = useApi(`/users/${user.id}/dependencies`);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const word = 'ELIMINAR';
  const del = async () => {
    setBusy(true); setErr(null);
    try { await api.delete(`/users/${user.id}`); toast(`${fullName(user)} eliminado definitivamente`); onDeleted(); }
    catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Eliminar usuario" subtitle={`${fullName(user)} · ${user.email}`}>
      {check.loading && !check.data ? <Loading /> : (
        <div className="space-y-4">
          <ErrorBox error={check.error} />
          {check.data && !check.data.eliminable ? (
            <>
              <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">
                No se puede eliminar: el usuario figura como autor de registros operativos que deben conservarse. Desactívelo para impedir su acceso manteniendo el historial.
              </p>
              <ul className="space-y-1 text-sm">
                {check.data.dependencias.map((d) => (
                  <li key={d.tabla} className="flex justify-between gap-3 rounded-lg bg-white/[0.03] px-3 py-1.5"><span>{d.descripcion}</span><span className="num text-slate-300">{d.registros}</span></li>
                ))}
              </ul>
              <button className="btn-ghost w-full" onClick={onClose}>Cerrar</button>
            </>
          ) : check.data && (
            <>
              <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">
                <strong>Esta acción eliminará permanentemente el usuario y no podrá recuperarse.</strong> Quedará constancia en la auditoría.
              </p>
              <Field label={`Escriba ${word} para confirmar`}>
                <input className="input" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" autoCapitalize="characters" />
              </Field>
              <ErrorBox error={err} />
              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                <button className="btn-ghost flex-1" onClick={onClose}>Cancelar</button>
                <button className="btn-danger flex-1" disabled={busy || confirm.trim().toUpperCase() !== word} onClick={del}>{busy ? <Spinner /> : 'Eliminar definitivamente'}</button>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
