import { useState } from 'react';
import { api } from '../services/api';
import { useApi, useLiveEvents } from '../hooks/useApi';
import { useSmartSearch } from '../hooks/useSmartSearch';
import { useAuth } from '../context/AuthContext';
import Icon from './Icon';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, Spinner, useToast } from './ui';
import { MODALIDAD_REINGRESO, MOV_TIPOS, fmtDateTime, fmtNum } from '../utils/format';

/**
 * Re-entry history (PV → depot) with filters by date, product, point of sale, user and mode.
 * The point of sale only sees its own (filtered by the server).
 */
export default function ReturnsHistory({ refreshKey }) {
  const { user, can } = useAuth();
  const isPv = user.rol === 'PUNTO_VENTA';
  const [f, setF] = useState({ desde: '', hasta: '', point_of_sale_id: '', user_id: '', modalidad: '' });
  const search = useSmartSearch();
  const posList = useApi('/points-of-sale', { skip: isPv });
  const users = useApi('/users', { skip: isPv || !['SUPER_ADMIN', 'ADMIN_COMPLEJO'].includes(user.rol) });
  const params = Object.fromEntries(Object.entries({ ...f, q: search.query, _r: refreshKey }).filter(([, v]) => v));
  const { data, loading, error, reload } = useApi('/returns', { params });
  const [open, setOpen] = useState(null);
  const [reasonsOpen, setReasonsOpen] = useState(false);
  useLiveEvents(() => reload(), 'transfer');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  return (
    <>
      <div className="card mb-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-6">
        <Field label="Buscar" className="lg:col-span-2">
          <input className="input" placeholder="Producto, N.º, usuario o motivo" value={search.text} onChange={search.onChange} />
        </Field>
        <Field label="Desde"><input type="date" className="input" value={f.desde} onChange={set('desde')} /></Field>
        <Field label="Hasta"><input type="date" className="input" value={f.hasta} onChange={set('hasta')} /></Field>
        {!isPv && (
          <Field label="Punto de venta">
            <select className="input" value={f.point_of_sale_id} onChange={set('point_of_sale_id')}>
              <option value="">Todos</option>
              {posList.data?.map((p) => <option key={p.id} value={p.id}>{p.codigo} · {p.nombre}</option>)}
            </select>
          </Field>
        )}
        {users.data && (
          <Field label="Usuario">
            <select className="input" value={f.user_id} onChange={set('user_id')}>
              <option value="">Todos</option>
              {users.data.map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
            </select>
          </Field>
        )}
        <Field label="Modalidad">
          <select className="input" value={f.modalidad} onChange={set('modalidad')}>
            <option value="">Todas</option>
            {Object.entries(MODALIDAD_REINGRESO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
      </div>
      {can('reingresos.motivos') && (
        <button type="button" className="btn-ghost mb-4" onClick={() => setReasonsOpen(true)}><Icon name="tag" />Motivos de reingreso</button>
      )}

      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : !data?.length ? (
        <Empty icon="truck" title="Sin reingresos">No hay devoluciones al depósito con estos filtros.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Número</th><th>Fecha</th><th>Modalidad</th>{!isPv && <th>Punto de venta</th>}<th>Productos</th><th className="text-right">Unidades</th><th>Motivo</th><th>Usuario</th></tr></thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id} className="cursor-pointer" onClick={() => setOpen(r.id)}>
                  <td className="num font-medium text-white">{r.numero}</td>
                  <td className="whitespace-nowrap text-slate-400">{fmtDateTime(r.created_at)}</td>
                  <td><Badge tone={r.modalidad === 'REPOSICION' ? 'violet' : 'sky'}>{MODALIDAD_REINGRESO[r.modalidad]}</Badge>{r.transferencia && <span className="num ml-2 text-xs text-slate-500">{r.transferencia}</span>}</td>
                  {!isPv && <td className="text-slate-300"><span className="num text-slate-500">{r.pos_codigo}</span> {r.punto_venta}</td>}
                  <td className="max-w-[22rem] truncate text-slate-300" title={r.productos}>{r.productos}</td>
                  <td className="num text-right">{fmtNum(r.unidades)}</td>
                  <td>{r.motivo}</td>
                  <td className="text-slate-400">{r.usuario}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <ReturnDetail id={open} onClose={() => setOpen(null)} />}
      {reasonsOpen && <ReasonsManager onClose={() => setReasonsOpen(false)} />}
    </>
  );
}

function ReturnDetail({ id, onClose }) {
  const { data: r, loading, error } = useApi(`/returns/${id}`);
  return (
    <Modal open onClose={onClose} title={r ? `${r.numero} · ${MODALIDAD_REINGRESO[r.modalidad]}` : 'Reingreso'} wide>
      {loading && !r ? <Loading /> : <ErrorBox error={error} />}
      {r && (
        <div className="space-y-4 text-sm">
          <dl className="grid gap-2 sm:grid-cols-2">
            {[['Fecha', fmtDateTime(r.created_at)], ['Usuario', r.usuario], ['Origen', `${r.pos_codigo} · ${r.punto_venta}`], ['Reposición', r.transferencia || '—'],
              ['Motivo', r.motivo], ['Observaciones', r.observaciones || '—']].map(([k, v]) => (
              <div key={k} className="rounded-xl bg-white/[0.03] px-3 py-2"><dt className="text-[11px] uppercase tracking-wider text-slate-500">{k}</dt><dd className="text-slate-100">{v}</dd></div>
            ))}
          </dl>
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Producto</th><th className="text-right">Cantidad</th><th>Destino en depósito</th></tr></thead>
              <tbody>
                {r.items.map((i) => (
                  <tr key={i.product_id}>
                    <td><span className="font-medium text-white">{i.nombre_producto}</span><span className="num ml-2 text-xs text-slate-500">{i.sku}</span></td>
                    <td className="num text-right">{fmtNum(i.cantidad)} <span className="text-xs text-slate-500">{i.unidad_medida}</span></td>
                    <td className="num text-xs text-slate-400">{i.ubicacion} · lote {i.numero_lote}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-1.5">
            {r.movimientos.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-x-3 rounded-xl bg-white/[0.03] px-3 py-2">
                <Badge tone={MOV_TIPOS[m.tipo]?.tone}>{MOV_TIPOS[m.tipo]?.label}</Badge>
                <span className="num font-semibold text-white">{m.cantidad > 0 ? '+' : ''}{fmtNum(m.cantidad)}</span>
                <span className="text-slate-400">{m.point_of_sale_id ? 'Punto de venta' : `Depósito · ${m.ubicacion} · lote ${m.numero_lote}`}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}

/** Configurable reasons: system ones (fixed) + the complex's own (add / deactivate). */
function ReasonsManager({ onClose }) {
  const { data, loading, error, reload } = useApi('/return-reasons', { params: { todos: 1 } });
  const [nombre, setNombre] = useState('');
  const [reqObs, setReqObs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const act = async (fn, msg) => {
    setBusy(true); setErr(null);
    try { await fn(); toast(msg); reload(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Motivos de reingreso">
      {loading && !data ? <Loading /> : <ErrorBox error={error || err} />}
      <ul className="mb-4 space-y-1.5">
        {data?.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-3 py-2 text-sm">
            <span className={r.activo ? 'text-white' : 'text-slate-500 line-through'}>{r.nombre}{r.requiere_observacion ? <span className="ml-2 text-xs text-slate-500">pide observación</span> : null}</span>
            {r.sistema ? <Badge tone="slate">Sistema</Badge> : (
              <button type="button" className="btn-ghost h-8 px-3 text-xs" disabled={busy}
                onClick={() => act(() => api.put(`/return-reasons/${r.id}`, { activo: !r.activo }), r.activo ? 'Motivo desactivado' : 'Motivo activado')}>
                {r.activo ? 'Desactivar' : 'Activar'}
              </button>
            )}
          </li>
        ))}
      </ul>
      <form className="flex flex-col gap-2 sm:flex-row sm:items-center" onSubmit={(e) => { e.preventDefault(); act(() => api.post('/return-reasons', { nombre, requiere_observacion: reqObs }), 'Motivo agregado').then(() => setNombre('')); }}>
        <input className="input" placeholder="Nuevo motivo" value={nombre} onChange={(e) => setNombre(e.target.value)} maxLength={80} required />
        <label className="flex shrink-0 items-center gap-2 text-sm text-slate-300"><input type="checkbox" className="accent-brand-400" checked={reqObs} onChange={(e) => setReqObs(e.target.checked)} />Pide observación</label>
        <button className="btn-primary shrink-0" disabled={busy || !nombre.trim()}>{busy ? <Spinner /> : 'Agregar'}</button>
      </form>
    </Modal>
  );
}
