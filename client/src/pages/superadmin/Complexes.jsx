import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, Stat, useToast } from '../../components/ui';
import { fmtDate, fmtMoney, fmtNum } from '../../utils/format';

const emptyForm = { nombre: '', ubicacion: '', admin: { nombre: '', email: '', password: '' } };

export default function Complexes() {
  const { data, loading, error, reload } = useApi('/admin/complexes');
  const kpis = useApi('/admin/kpis');
  const { selectComplex } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const [editing, setEditing] = useState(null); // null | 'new' | complex
  const [adminsOf, setAdminsOf] = useState(null);

  const toggle = async (c) => {
    try {
      if (c.activo) await api.delete(`/admin/complexes/${c.id}`);
      else await api.put(`/admin/complexes/${c.id}`, { activo: true });
      toast(c.activo ? `${c.nombre} dado de baja` : `${c.nombre} reactivado`);
      reload(); kpis.reload();
    } catch (e) { toast(e.message, 'rose'); }
  };

  const enter = (c) => { selectComplex({ id: c.id, nombre: c.nombre }); nav('/app'); };

  return (
    <>
      <PageHeader
        title="Complejos logísticos"
        subtitle="Cada complejo es un tenant aislado: su stock, precios, usuarios y pedidos no se mezclan."
        actions={<button className="btn-primary" onClick={() => setEditing('new')}><Icon name="plus" />Nuevo complejo</button>}
      />

      {kpis.data && (
        <div className="mb-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Complejos activos" value={`${kpis.data.complejos_activos} / ${kpis.data.complejos}`} />
          <Stat label="Usuarios" value={fmtNum(kpis.data.usuarios)} />
          <Stat label="Pedidos" value={fmtNum(kpis.data.pedidos)} />
          <Stat label="Facturación" value={fmtMoney(kpis.data.facturacion)} accent="text-brand-300" />
        </div>
      )}

      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data?.length === 0 ? (
        <Empty icon="building" title="Sin complejos">Creá el primer complejo logístico y asignale un administrador.</Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data?.map((c) => (
            <article key={c.id} className={`card flex flex-col p-5 ${c.activo ? '' : 'opacity-60'}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate text-lg font-semibold text-white">{c.nombre}</h3>
                  <p className="truncate text-sm text-slate-400">{c.ubicacion}</p>
                </div>
                <Badge tone={c.activo ? 'emerald' : 'rose'}>{c.activo ? 'Activo' : 'De baja'}</Badge>
              </div>
              <dl className="mt-5 grid grid-cols-3 gap-2 text-center">
                {[['Admins', c.admins], ['Pedidos', c.pedidos], ['Alta', fmtDate(c.created_at)]].map(([k, v]) => (
                  <div key={k} className="rounded-xl bg-white/[0.03] px-2 py-2.5">
                    <dt className="text-[11px] uppercase tracking-wider text-slate-500">{k}</dt>
                    <dd className="num mt-0.5 text-sm text-slate-100">{v}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-5 flex flex-wrap gap-2">
                <button className="btn-primary flex-1" disabled={!c.activo} onClick={() => enter(c)}>Gestionar</button>
                <button className="btn-ghost" onClick={() => setAdminsOf(c)}><Icon name="users" />Admins</button>
                <button className="btn-ghost" onClick={() => setEditing(c)} aria-label="Editar">Editar</button>
                <button className={c.activo ? 'btn-danger' : 'btn-ghost'} onClick={() => toggle(c)}>{c.activo ? 'Dar de baja' : 'Reactivar'}</button>
              </div>
            </article>
          ))}
        </div>
      )}

      {editing && <ComplexForm complex={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); kpis.reload(); }} />}
      {adminsOf && <AdminsModal complex={adminsOf} onClose={() => { setAdminsOf(null); reload(); }} />}
    </>
  );
}

function ComplexForm({ complex, onClose, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState(complex ? { nombre: complex.nombre, ubicacion: complex.ubicacion, importacion_articulos: Boolean(complex.importacion_articulos) } : emptyForm);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const setA = (k) => (e) => setForm({ ...form, admin: { ...form.admin, [k]: e.target.value } });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (complex) await api.put(`/admin/complexes/${complex.id}`, { nombre: form.nombre, ubicacion: form.ubicacion, importacion_articulos: form.importacion_articulos });
      else await api.post('/admin/complexes', { ...form, admin: form.admin.email ? form.admin : undefined });
      toast(complex ? 'Complejo actualizado' : 'Complejo creado con sus 5 canales de venta');
      onSaved();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={complex ? 'Editar complejo' : 'Nuevo complejo logístico'}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Nombre"><input className="input" required value={form.nombre} onChange={set('nombre')} /></Field>
        <Field label="Ubicación"><input className="input" required value={form.ubicacion} onChange={set('ubicacion')} /></Field>
        {complex && (
          <label className="flex items-start gap-3 rounded-xl border border-white/[0.07] p-3 text-sm text-slate-300">
            <input type="checkbox" className="mt-0.5 h-4 w-4" checked={form.importacion_articulos} onChange={(e) => setForm({ ...form, importacion_articulos: e.target.checked })} />
            <span>Importación de artículos por CSV<span className="block text-xs text-slate-500">Habilita la pantalla “Importar artículos” para este complejo.</span></span>
          </label>
        )}
        {!complex && (
          <fieldset className="space-y-4 rounded-2xl border border-white/[0.07] p-4">
            <legend className="px-2 text-xs font-medium uppercase tracking-wider text-slate-400">Administrador (opcional)</legend>
            <Field label="Nombre"><input className="input" value={form.admin.nombre} onChange={setA('nombre')} /></Field>
            <Field label="Email"><input className="input" type="email" value={form.admin.email} onChange={setA('email')} /></Field>
            <Field label="Contraseña inicial"><input className="input" type="password" minLength={8} value={form.admin.password} onChange={setA('password')} /></Field>
          </fieldset>
        )}
        <ErrorBox error={err} />
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancelar</button>
          <button className="btn-primary" disabled={busy}>{busy ? <Spinner /> : 'Guardar'}</button>
        </div>
      </form>
    </Modal>
  );
}

function AdminsModal({ complex, onClose }) {
  const { data, reload } = useApi(`/admin/complexes/${complex.id}/admins`);
  const toast = useToast();
  const [form, setForm] = useState({ nombre: '', email: '', password: '' });
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post(`/admin/complexes/${complex.id}/admins`, form);
      toast('Administrador asignado');
      setForm({ nombre: '', email: '', password: '' });
      setErr(null);
      reload();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={`Administradores · ${complex.nombre}`}>
      <ul className="mb-6 divide-y divide-white/[0.06] rounded-2xl border border-white/[0.07]">
        {data?.length === 0 && <li className="px-4 py-3 text-sm text-slate-400">Sin administradores asignados.</li>}
        {data?.map((a) => (
          <li key={a.id} className="flex items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0"><p className="truncate text-sm font-medium text-white">{a.nombre}</p><p className="truncate text-xs text-slate-400">{a.email}</p></div>
            <Badge tone={a.activo ? 'emerald' : 'rose'}>{a.activo ? 'Activo' : 'Inactivo'}</Badge>
          </li>
        ))}
      </ul>
      <form onSubmit={submit} className="space-y-3">
        <p className="label">Asignar nuevo administrador</p>
        <input className="input" placeholder="Nombre" required value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} />
        <input className="input" placeholder="Email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <input className="input" placeholder="Contraseña (mín. 8)" type="password" minLength={8} required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        <ErrorBox error={err} />
        <button className="btn-primary w-full" disabled={busy}>{busy ? <Spinner /> : 'Asignar administrador'}</button>
      </form>
    </Modal>
  );
}
