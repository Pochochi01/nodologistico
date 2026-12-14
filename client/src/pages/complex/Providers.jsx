import { useState } from 'react';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, Tabs, useToast } from '../../components/ui';
import { PHONE_PREFIX, fmtPhone, phoneDigits, phoneError, phoneLocal } from '../../utils/phone';


export default function Providers() {
  const { can } = useAuth();
  const { data, loading, error, reload } = useApi('/providers');
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [vista, setVista] = useState('ACTIVO');
  const [busyId, setBusyId] = useState(null);
  const toast = useToast();
  const admin = can('proveedores.gestionar');

  const setStatus = async (p, estado) => {
    setBusyId(p.id);
    try {
      await api.patch(`/providers/${p.id}/status`, { estado });
      toast(estado === 'ACTIVO' ? `${p.razon_social} reactivado` : `${p.razon_social} marcado como inactivo`);
      reload();
    } catch (e) { toast(e.message, 'rose'); } finally { setBusyId(null); }
  };

  const rows = (data || []).filter((p) => vista === 'TODOS' || p.estado === vista);
  const count = (e) => (data || []).filter((p) => p.estado === e).length;

  return (
    <>
      <PageHeader title="Proveedores" subtitle="Origen de la mercadería recibida en el complejo. Los inactivos no se ofrecen en recepciones nuevas, pero se conservan en el historial."
        actions={<button className="btn-primary" onClick={() => setEditing({})}><Icon name="plus" />Nuevo proveedor</button>} />
      <Tabs value={vista} onChange={setVista} tabs={[
        { key: 'ACTIVO', label: 'Activos', count: count('ACTIVO') },
        { key: 'INACTIVO', label: 'Inactivos', count: count('INACTIVO') },
        { key: 'TODOS', label: 'Todos' },
      ]} />
      <div className="mt-4" />
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : rows.length === 0 ? <Empty icon="store" title={vista === 'INACTIVO' ? 'Sin proveedores inactivos' : 'Sin proveedores'} /> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Razón social</th><th>CUIT/RIF</th><th>Teléfono</th><th>Contacto</th><th>Estado</th><th /></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className={p.estado === 'INACTIVO' ? 'opacity-70' : ''}>
                  <td className="font-medium text-white">{p.razon_social}</td>
                  <td className="num">{p.pendiente_datos ? <Badge tone="amber">CUIT pendiente</Badge> : p.cuit}</td>
                  <td className="num whitespace-nowrap text-slate-300">{fmtPhone(p.telefono)}</td>
                  <td className="text-slate-400">{p.contacto || '—'}</td>
                  <td><Badge tone={p.estado === 'ACTIVO' ? 'emerald' : 'slate'}>{p.estado === 'ACTIVO' ? 'Activo' : 'Inactivo'}</Badge></td>
                  <td className="space-x-2 whitespace-nowrap text-right">
                    <button className="btn-ghost min-h-[36px] px-3 text-xs" onClick={() => setEditing(p)}>Editar</button>
                    {admin && (p.estado === 'ACTIVO'
                      ? <button className="btn-ghost min-h-[36px] px-3 text-xs" disabled={busyId === p.id} onClick={() => setStatus(p, 'INACTIVO')}>Marcar como inactivo</button>
                      : <button className="btn-ghost min-h-[36px] px-3 text-xs" disabled={busyId === p.id} onClick={() => setStatus(p, 'ACTIVO')}>Reactivar</button>)}
                    {admin && <button className="btn-danger min-h-[36px] px-3 text-xs" onClick={() => setDeleting(p)}>Eliminar definitivamente</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <ProviderForm provider={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {deleting && (
        <PurgeProvider provider={deleting} onClose={() => setDeleting(null)}
          onDeactivate={() => { setStatus(deleting, 'INACTIVO'); setDeleting(null); }}
          onDone={() => { setDeleting(null); reload(); }} />
      )}
    </>
  );
}

/**
 * Double confirmation for permanent deletion: (1) irreversible warning, (2) type the exact business name.
 * If the server rejects it due to history (receptions), it offers marking it as inactive.
 */
function PurgeProvider({ provider: p, onClose, onDeactivate, onDone }) {
  const [step, setStep] = useState(1);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const { data } = await api.delete(`/providers/${p.id}/permanent`, { data: { confirmar: text } });
      toast(`${p.razon_social} eliminado definitivamente${data.relaciones_producto ? ` (${data.relaciones_producto} relaciones con productos)` : ''}`);
      onDone();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Eliminar proveedor definitivamente">
      <div className="space-y-4 text-sm">
        <p className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/[0.08] px-4 py-3 text-rose-200">
          <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>Esta operación es <b>irreversible</b>: el proveedor <b>{p.razon_social}</b> se borra de la base de datos junto con sus relaciones con productos.
            Si tiene recepciones registradas no se podrá eliminar (el historial se conserva): en ese caso márquelo como inactivo.</span>
        </p>
        {step === 1 ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            {p.estado === 'ACTIVO' && <button type="button" className="btn-ghost" onClick={onDeactivate}>Mejor marcar como inactivo</button>}
            <button type="button" className="btn-danger" onClick={() => setStep(2)}>Entiendo, continuar</button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-3">
            <Field label={`Para confirmar, escriba la razón social: ${p.razon_social}`}>
              <input className="input" autoFocus value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
            </Field>
            <ErrorBox error={err} />
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
              {err?.status === 409 && p.estado === 'ACTIVO' && <button type="button" className="btn-ghost" onClick={onDeactivate}>Marcar como inactivo</button>}
              <button type="button" className="btn-ghost" onClick={onClose}>Cancelar</button>
              <button className="btn-danger" disabled={busy || text.trim() !== p.razon_social}>{busy ? <Spinner /> : 'Eliminar definitivamente'}</button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}

function ProviderForm({ provider, onClose, onSaved }) {
  const isNew = !provider.id;
  const [f, setF] = useState({ razon_social: '', cuit: '', contacto: '', email: '', direccion: '', observaciones: '', ...provider, telefono: phoneLocal(provider.telefono) });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [touched, setTouched] = useState(false);
  const toast = useToast();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const telErr = phoneError(f.telefono);
  const submit = async (e) => {
    e.preventDefault(); setTouched(true);
    if (telErr) return;
    setBusy(true);
    try {
      const body = { razon_social: f.razon_social, cuit: f.cuit, contacto: f.contacto, telefono: phoneDigits(f.telefono) || null,
        email: f.email || '', direccion: f.direccion || '', observaciones: f.observaciones || '' };
      if (isNew) await api.post('/providers', body); else await api.put(`/providers/${f.id}`, body);
      toast('Proveedor guardado'); onSaved();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={isNew ? 'Nuevo proveedor' : 'Editar proveedor'}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Razón social"><input className="input" required value={f.razon_social} onChange={set('razon_social')} /></Field>
        {f.pendiente_datos ? <p className="rounded-xl border border-amber-400/30 bg-amber-400/[0.06] px-3 py-2 text-xs text-amber-200">Proveedor creado sin CUIT (importación o alta rápida desde Productos): complete el CUIT para dejarlo al día.</p> : null}
        <Field label="CUIT / RIF"><input className="input num" required value={f.cuit || ''} onChange={set('cuit')} /></Field>
        <Field label="Teléfono">
          {/* The +549 prefix is outside the input: it cannot be deleted or edited */}
          <div className={`flex items-stretch overflow-hidden rounded-xl border ${touched && telErr ? 'border-rose-400/60' : 'border-white/10'} bg-white/[0.03] focus-within:border-brand-400/60`}>
            <span className="num flex select-none items-center border-r border-white/10 bg-white/[0.04] px-3 text-slate-300" aria-hidden="true">{PHONE_PREFIX}</span>
            <input className="num min-w-0 flex-1 bg-transparent px-3 py-2.5 text-white outline-none placeholder:text-slate-600" inputMode="numeric"
              placeholder="11 2345 6789" value={f.telefono} maxLength={16} aria-label={`Teléfono: código de área y número (prefijo ${PHONE_PREFIX})`}
              aria-invalid={Boolean(touched && telErr)}
              onChange={(e) => setF({ ...f, telefono: e.target.value.replace(/[^\d\s\-()]/g, '') })} onBlur={() => setTouched(true)} />
          </div>
          {touched && telErr
            ? <p className="mt-1 text-xs text-rose-300">{telErr}</p>
            : <p className="mt-1 text-xs text-slate-500">Código de área sin 0 + número sin 15 (10 dígitos). Opcional.</p>}
        </Field>
        <Field label="Contacto"><input className="input" value={f.contacto || ''} onChange={set('contacto')} /></Field>
        <Field label="Email"><input className="input" type="email" inputMode="email" value={f.email || ''} onChange={set('email')} maxLength={160} /></Field>
        <Field label="Dirección"><input className="input" value={f.direccion || ''} onChange={set('direccion')} maxLength={200} /></Field>
        <Field label="Observaciones"><input className="input" value={f.observaciones || ''} onChange={set('observaciones')} maxLength={500} /></Field>
        <ErrorBox error={err} />
        <button className="btn-primary w-full" disabled={busy}>{busy ? <Spinner /> : 'Guardar'}</button>
      </form>
    </Modal>
  );
}
