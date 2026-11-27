import { Link } from 'react-router-dom';
import { useApi, useLiveEvents } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import { Badge, ErrorBox, LiveBadge, Loading, PageHeader, Stat } from '../../components/ui';
import { MOV_TIPOS, fmtDateTime, fmtMoney, fmtNum } from '../../utils/format';

/** Panel del punto de venta: stock bajo, pedidos abiertos, recepciones pendientes, últimos movimientos. */
export default function PosDashboard() {
  const { user } = useAuth();
  const { data, loading, error, reload } = useApi('/pos/dashboard');
  const live = useLiveEvents(() => reload(), 'transfer');
  if (loading && !data) return <Loading />;

  return (
    <>
      <PageHeader title={user.pos_nombre || 'Mi punto de venta'} subtitle={data?.pos?.direccion} actions={<LiveBadge live={live} />} />
      <ErrorBox error={error} />
      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Productos bajo mínimo" value={fmtNum(data.bajoStock.length)} accent={data.bajoStock.length ? 'text-amber-300' : 'text-white'} />
            <Stat label="Pedidos abiertos" value={fmtNum(data.pedidos_abiertos)} hint={data.borradores ? `${data.borradores} en borrador` : null} />
            <Stat label="Recepciones pendientes" value={fmtNum(data.recepciones_pendientes)} accent={data.recepciones_pendientes ? 'text-brand-300' : 'text-white'} />
            <Link to="/pv/ventas" className="block"><Stat label="Ventas de hoy" value={fmtMoney(data.ventas_hoy?.total)} hint={`${fmtNum(data.ventas_hoy?.cantidad)} comprobantes`} accent="text-brand-300" /></Link>
          </div>

          {data.recepciones.length > 0 && (
            <section className="mt-6 rounded-2xl border border-brand-400/30 bg-brand-400/[0.06] p-5">
              <h2 className="font-semibold text-white">Mercadería en camino</h2>
              <ul className="mt-3 space-y-2">
                {data.recepciones.map((r) => (
                  <li key={r.id}>
                    <Link to="/pv/pedidos?tab=recepciones" className="flex min-h-[56px] items-center justify-between rounded-xl bg-ink-900/70 px-4 text-sm hover:bg-ink-850">
                      <span className="num font-medium text-white">{r.numero}</span>
                      <span className="text-slate-400">Despachado {fmtDateTime(r.fecha_despacho)} · Confirmar recepción →</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <section className="card p-5">
              <h2 className="font-semibold text-white">Stock bajo</h2>
              {data.bajoStock.length === 0 ? <p className="mt-3 text-sm text-slate-400">Todo por encima del mínimo.</p> : (
                <ul className="mt-3 space-y-2">
                  {data.bajoStock.map((p) => (
                    <li key={p.product_id} className="flex items-center justify-between gap-3 text-sm">
                      <span className="min-w-0 truncate text-slate-200">{p.nombre_producto}</span>
                      <span className="num shrink-0 text-amber-300">{p.stock_actual} <span className="text-slate-500">/ mín {p.stock_minimo}</span></span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="card p-5">
              <h2 className="font-semibold text-white">Últimos movimientos</h2>
              <ul className="mt-3 space-y-2">
                {data.movimientos.map((m) => (
                  <li key={m.id} className="flex items-center gap-3 text-sm">
                    <Badge tone={MOV_TIPOS[m.tipo]?.tone}>{MOV_TIPOS[m.tipo]?.label}</Badge>
                    <span className="min-w-0 flex-1 truncate text-slate-300">{m.nombre_producto}{m.transferencia ? ` · ${m.transferencia}` : ''}</span>
                    <span className={`num shrink-0 ${m.cantidad > 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{m.cantidad > 0 ? '+' : ''}{fmtNum(m.cantidad)}</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </>
      )}
    </>
  );
}
