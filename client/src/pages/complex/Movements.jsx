import { useState } from 'react';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import { Badge, Empty, ErrorBox, Field, Loading, PageHeader } from '../../components/ui';
import { MOV_TIPOS, fmtDateTime, fmtNum } from '../../utils/format';

/** Libro de movimientos de stock (trazabilidad completa). Compartido por depósito y punto de venta. */
export default function Movements() {
  const { user } = useAuth();
  const isPv = user.rol === 'PUNTO_VENTA';
  const [f, setF] = useState({ tipo: '', point_of_sale_id: '', desde: '', hasta: '' });
  const params = Object.fromEntries(Object.entries(f).filter(([, v]) => v));
  const { data, loading, error } = useApi('/stock-movements', { params });
  const pos = useApi('/points-of-sale', { skip: isPv });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  return (
    <>
      <PageHeader title="Movimientos de stock" subtitle="Cada ingreso, egreso, transferencia y ajuste con su lote, documento de origen y usuario." />
      <div className="card mb-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Tipo">
          <select className="input" value={f.tipo} onChange={set('tipo')}>
            <option value="">Todos</option>
            {Object.entries(MOV_TIPOS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
        </Field>
        {!isPv && (
          <Field label="Ubicación">
            <select className="input" value={f.point_of_sale_id} onChange={set('point_of_sale_id')}>
              <option value="">Todas</option>
              <option value="deposito">Depósito</option>
              {pos.data?.map((p) => <option key={p.id} value={p.id}>{p.codigo} · {p.nombre}</option>)}
            </select>
          </Field>
        )}
        <Field label="Desde"><input className="input" type="date" value={f.desde} onChange={set('desde')} /></Field>
        <Field label="Hasta"><input className="input" type="date" value={f.hasta} onChange={set('hasta')} /></Field>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data?.length === 0 ? <Empty icon="layers" title="Sin movimientos para el filtro" /> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Fecha</th><th>Tipo</th><th>Producto</th><th className="text-right">Cantidad</th><th>Ubicación</th><th>Lote</th><th>Origen</th><th>Usuario</th></tr></thead>
            <tbody>
              {data?.map((m) => (
                <tr key={m.id}>
                  <td className="whitespace-nowrap text-slate-400">{fmtDateTime(m.created_at)}</td>
                  <td><Badge tone={MOV_TIPOS[m.tipo]?.tone}>{MOV_TIPOS[m.tipo]?.label}</Badge></td>
                  <td className="text-white">{m.nombre_producto}</td>
                  <td className={`num text-right font-semibold ${m.cantidad > 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{m.cantidad > 0 ? '+' : ''}{fmtNum(m.cantidad)}</td>
                  <td className="text-slate-300">{m.ubicacion}</td>
                  <td className="num text-xs text-slate-400">{m.numero_lote ? `${m.numero_lote} · ${m.ubicacion_rack}` : '—'}</td>
                  <td className="num text-xs text-slate-400">{m.transferencia || (m.remito && `Remito ${m.remito}`) || (m.order_id && `Pedido #${m.order_id}`) || m.observacion || '—'}</td>
                  <td className="text-slate-400">{m.usuario || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
