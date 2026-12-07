import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { scopeBase, useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, useToast } from '../../components/ui';

export default function PointsOfSale() {
  const { data, loading, error, reload } = useApi('/points-of-sale');
  const [editing, setEditing] = useState(null);
  const { user, can } = useAuth();
  const manage = can('pos.manage');
  return (
    <>
      <PageHeader title="Puntos de venta" subtitle="Sucursales propias abastecidas por el depósito. Sus usuarios se crean en Usuarios con rol Punto de venta."
        actions={manage && <button className="btn-primary" onClick={() => setEditing({})}><Icon name="plus" />Nuevo punto de venta</button>} />
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data?.length === 0 ? <Empty icon="store" title="Sin puntos de venta" /> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data?.map((p) => (
            <article key={p.id} className={`card flex flex-col p-5 ${p.activo ? '' : 'opacity-60'}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="num text-xs text-slate-500">{p.codigo}</p>
                  <h3 className="truncate text-lg font-semibold text-white">{p.nombre}</h3>
                  <p className="truncate text-sm text-slate-400">{p.direccion || 'Sin dirección'}</p>
                </div>
                <Badge tone={p.activo ? 'emerald' : 'rose'}>{p.activo ? 'Activo' : 'Inactivo'}</Badge>
              </div>
              <dl className="mt-5 grid grid-cols-3 gap-2 text-center">
                {[['Bajo mín.', p.productos_bajo_minimo, p.productos_bajo_minimo > 0 ? 'text-amber-300' : ''], ['Abiertas', p.transferencias_abiertas, ''], ['Usuarios', p.usuarios, '']].map(([k, v, c]) => (
                  <div key={k} className="rounded-xl bg-white/[0.03] px-2 py-2.5">
                    <dt className="text-[11px] uppercase tracking-wider text-slate-500">{k}</dt>
                    <dd className={`num mt-0.5 text-sm text-slate-100 ${c}`}>{v}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-5 flex gap-2">
                <Link to={`${scopeBase(user)}/puntos-venta/${p.id}`} className="btn-primary flex-1">Stock y niveles</Link>
                {manage && <button className="btn-ghost" onClick={() => setEditing(p)}>Editar</button>}
              </div>
            </article>
          ))}
        </div>
      )}
      {editing && <PosForm pos={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </>
  );
}

function PosForm({ pos, onClose, onSaved }) {
  const isNew = !pos.id;
  const [f, setF] = useState({ codigo: '', nombre: '', direccion: '', activo: 1, ...pos });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? Number(e.target.checked) : e.target.value });
  const submit = async (e) => {
    e.preventDefault(); setBusy(true);
    try {
      if (isNew) await api.post('/points-of-sale', f); else await api.put(`/points-of-sale/${f.id}`, f);
      toast('Punto de venta guardado'); onSaved();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={isNew ? 'Nuevo punto de venta' : 'Editar punto de venta'}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-3 gap-4">
          <Field label="Código"><input className="input num" required maxLength={20} value={f.codigo} onChange={set('codigo')} /></Field>
          <Field label="Nombre" className="col-span-2"><input className="input" required value={f.nombre} onChange={set('nombre')} /></Field>
        </div>
        <Field label="Dirección"><input className="input" value={f.direccion || ''} onChange={set('direccion')} /></Field>
        {!isNew && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand-400" checked={Boolean(f.activo)} onChange={set('activo')} />Activo (puede pedir y recibir)</label>}
        <ErrorBox error={err} />
        <button className="btn-primary w-full" disabled={busy}>{busy ? <Spinner /> : 'Guardar'}</button>
      </form>
    </Modal>
  );
}
