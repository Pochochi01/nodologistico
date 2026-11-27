import { Link } from 'react-router-dom';
import { useApi, useLiveEvents } from '../../hooks/useApi';
import { Badge, ErrorBox, LiveBadge, Loading, PageHeader, Stat, StatusBadge } from '../../components/ui';
import { ESTADOS, fmtDate, fmtMoney, fmtNum } from '../../utils/format';

export default function Dashboard() {
  const { data, loading, error, reload } = useApi('/dashboard');
  const live = useLiveEvents(() => reload());

  if (loading && !data) return <Loading />;
  const byState = Object.fromEntries((data?.estados || []).map((e) => [e.estado, e]));
  const maxCanal = Math.max(1, ...(data?.porCanal || []).map((c) => c.monto));

  return (
    <>
      <PageHeader
        title="Panel del complejo"
        subtitle="Visión general de stock, pedidos y vencimientos."
        actions={<LiveBadge live={live} />}
      />
      <ErrorBox error={error} />
      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Productos" value={fmtNum(data.stock.productos)} />
            <Stat label="Unidades en stock" value={fmtNum(data.stock.unidades)} />
            <Stat label="Valor al costo" value={fmtMoney(data.stock.valor_costo)} accent="text-brand-300" />
            <Stat label="Pedidos pendientes" value={fmtNum(byState.PENDIENTE?.cantidad)} accent="text-amber-300" />
          </div>

          <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Link to="/app/racks" className="block"><Stat label="Posiciones ocupadas" value={`${fmtNum(data.ubicaciones.ocupadas)} / ${fmtNum(data.ubicaciones.total)}`}
              hint={data.ubicaciones.total ? `${Math.round((data.ubicaciones.ocupadas / data.ubicaciones.total) * 100)}% de ocupación` : null} /></Link>
            <Link to="/app/racks" className="block"><Stat label="Posiciones libres" value={fmtNum(data.ubicaciones.libres)} accent="text-emerald-300"
              hint={data.ubicaciones.no_operativas ? `${data.ubicaciones.no_operativas} bloqueadas/mantenimiento` : null} /></Link>
            <Link to="/app/stock?vencidos=1" className="block"><Stat label="Productos vencidos" value={`${fmtNum(data.vencidos.lotes)} lotes`}
              hint={`${fmtNum(data.vencidos.unidades)} unidades en depósito`} accent={data.vencidos.lotes ? 'text-rose-300' : 'text-white'} /></Link>
            <Stat label="Por vencer (30 días)" value={`${fmtNum(data.vencimientos.filter((v) => v.dias >= 0).length)} lotes`} accent="text-amber-300" />
          </div>

          {/* Abastecimiento a puntos de venta */}
          <section className="mt-6">
            <h2 className="mb-3 font-semibold text-white">Abastecimiento a puntos de venta</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
              {[
                ['Pedidos pendientes', data.transferencias.pedidos_pendientes, 'recibidos', 'text-amber-300'],
                ['Reposiciones pendientes', data.transferencias.reposiciones_pendientes, 'reposiciones', 'text-violet-300'],
                ['Para despachar', data.transferencias.en_preparacion, 'despachos', 'text-white'],
                ['En tránsito', data.transferencias.en_transito, 'transito', 'text-brand-300'],
                ['Por cerrar', data.transferencias.por_cerrar, 'cerrar', 'text-white'],
              ].map(([l, v, tab, c]) => (
                <Link key={tab} to={`/app/transferencias?tab=${tab}`} className="card block p-5 transition-colors duration-150 hover:bg-ink-850">
                  <p className="text-xs font-medium uppercase tracking-wider text-slate-400">{l}</p>
                  <p className={`num mt-2 text-2xl font-semibold ${c}`}>{fmtNum(v)}</p>
                </Link>
              ))}
            </div>
            <div className="mt-4 grid gap-6 lg:grid-cols-2">
              <div className="card p-5">
                <h3 className="font-semibold text-white">Productos faltantes <span className="text-sm font-normal text-slate-500">· demanda comprometida mayor al disponible</span></h3>
                {data.faltantes.length === 0 ? <p className="mt-3 text-sm text-slate-400">El depósito cubre toda la demanda pendiente.</p> : (
                  <ul className="mt-3 space-y-2 text-sm">
                    {data.faltantes.map((f) => (
                      <li key={f.id} className="flex justify-between gap-3">
                        <span className="min-w-0 truncate text-slate-200">{f.nombre_producto}</span>
                        <span className="num shrink-0 text-rose-300">faltan {fmtNum(f.faltante)} <span className="text-slate-500">({fmtNum(f.disponible)}/{fmtNum(f.demanda)})</span></span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="card p-5">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-white">Bajo stock en puntos de venta</h3>
                  <Link to="/app/reposicion" className="text-sm text-brand-400 hover:text-brand-300">Ver sugerencias →</Link>
                </div>
                {data.bajoStock.length === 0 ? <p className="mt-3 text-sm text-slate-400">Ningún punto de venta bajo mínimo.</p> : (
                  <ul className="mt-3 space-y-2 text-sm">
                    {data.bajoStock.map((b) => (
                      <li key={`${b.pos_codigo}-${b.nombre_producto}`} className="flex justify-between gap-3">
                        <span className="min-w-0 truncate text-slate-200"><span className="num text-slate-500">{b.pos_codigo}</span> {b.nombre_producto}</span>
                        <span className="num shrink-0 text-amber-300">{b.stock_actual} <span className="text-slate-500">/ mín {b.stock_minimo}</span></span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>

          <div className="mt-6 grid gap-6 lg:grid-cols-5">
            <section className="card p-5 lg:col-span-2">
              <h2 className="font-semibold text-white">Pipeline de pedidos</h2>
              <ol className="mt-4 space-y-2">
                {Object.keys(ESTADOS).map((k) => (
                  <li key={k}>
                    <Link to={`/app/pedidos?estado=${k}`} className="flex min-h-[48px] items-center justify-between rounded-xl bg-white/[0.03] px-4 transition-colors duration-150 hover:bg-white/[0.06]">
                      <StatusBadge estado={k} />
                      <span className="num text-sm text-slate-300">{fmtNum(byState[k]?.cantidad)} · {fmtMoney(byState[k]?.monto)}</span>
                    </Link>
                  </li>
                ))}
              </ol>
            </section>

            <section className="card p-5 lg:col-span-3">
              <h2 className="font-semibold text-white">Ventas por canal <span className="text-sm font-normal text-slate-500">· últimos 30 días</span></h2>
              <ul className="mt-4 space-y-3">
                {data.porCanal.map((c) => (
                  <li key={c.codigo}>
                    <div className="flex justify-between text-sm"><span className="text-slate-300">{c.nombre}</span><span className="num text-slate-400">{fmtMoney(c.monto)}</span></div>
                    <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-white/5">
                      <div className="h-full rounded-full bg-gradient-to-r from-brand-500 to-brand-300 transition-[width] duration-700 ease-out" style={{ width: `${(c.monto / maxCanal) * 100}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          </div>

          <section className="mt-6">
            <h2 className="mb-3 font-semibold text-white">Lotes por vencer <span className="text-sm font-normal text-slate-500">· próximos 30 días</span></h2>
            {data.vencimientos.length === 0 ? (
              <p className="card px-5 py-4 text-sm text-slate-400">No hay lotes con vencimiento próximo.</p>
            ) : (
              <div className="table-wrap">
                <table className="tbl">
                  <thead><tr><th>Producto</th><th>Lote</th><th>Rack</th><th className="text-right">Stock</th><th>Vence</th></tr></thead>
                  <tbody>
                    {data.vencimientos.map((b) => (
                      <tr key={b.id}>
                        <td className="font-medium text-white">{b.nombre_producto}</td>
                        <td className="num">{b.numero_lote}</td>
                        <td className="num">{b.ubicacion_rack}</td>
                        <td className="num text-right">{fmtNum(b.stock_fisico)}</td>
                        <td><Badge tone={b.dias < 0 ? 'rose' : b.dias <= 7 ? 'amber' : 'slate'}>{fmtDate(b.fecha_vencimiento)} · {b.dias < 0 ? 'vencido' : `${b.dias} d`}</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}
