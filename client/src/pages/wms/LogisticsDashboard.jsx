import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useApi, useLiveEvents } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import { ErrorBox, LiveBadge, Loading, PageHeader, Stat } from '../../components/ui';
import { CRITICAL, ChartCard, Columns, Lines, SERIES, StackedBars } from '../../components/charts';
import { fmtNum } from '../../utils/format';

const OCC_SERIES = [
  { key: 'ocupadas', label: 'Ocupadas', color: SERIES[0] },
  { key: 'no_operativas', label: 'Bloqueadas / mant.', color: SERIES[1] },
  { key: 'libres', label: 'Libres', color: SERIES[2] },
];
const FLOW_SERIES = [
  { key: 'entradas', label: 'Entradas', color: SERIES[0] },
  { key: 'salidas', label: 'Salidas', color: SERIES[1] },
];
const dayFmt = (iso, long) => new Date(`${iso}T12:00:00`).toLocaleDateString('es-AR', long ? { weekday: 'long', day: 'numeric', month: 'short' } : { day: 'numeric', month: 'numeric' });
const weekLabel = (s) => (s < 0 ? 'Vencido' : s === 0 ? 'Esta sem.' : `+${s} sem.`);

/** Dashboard logístico (Módulo 9): se actualiza con eventos en vivo y cada 30 s. */
export default function LogisticsDashboard() {
  const { user } = useAuth();
  const base = user.rol === 'OPERARIO' ? '/picking' : '/app';
  const { data, loading, error, reload } = useApi('/dashboard/logistics');
  const live = useLiveEvents(() => reload());
  useEffect(() => { const t = setInterval(reload, 30_000); return () => clearInterval(t); }, [reload]);

  if (loading && !data) return <Loading />;
  if (!data) return <ErrorBox error={error} />;
  const ocupPct = data.ubicaciones.total ? Math.round((data.ubicaciones.ocupadas / data.ubicaciones.total) * 100) : 0;

  return (
    <>
      <PageHeader title="Panel logístico" subtitle="Stock, ocupación, vencimientos y trabajo pendiente del depósito." actions={<LiveBadge live={live} />} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Stock total" value={fmtNum(data.stock.total)} hint={`${fmtNum(data.stock.reservado)} reservadas · ${fmtNum(data.stock.disponible)} libres`} />
        <Stat label="Posiciones ocupadas" value={`${ocupPct}%`} hint={`${fmtNum(data.ubicaciones.ocupadas)} ocupadas · ${fmtNum(data.ubicaciones.libres)} libres`} />
        <Link to={`${base}/stock`} className="block"><Stat label="Por vencer (30 d)" value={fmtNum(data.vencimientos.unidades_por_vencer)} hint={`${fmtNum(data.vencimientos.lotes_por_vencer)} lotes`} accent="text-amber-300" /></Link>
        <Link to={`${base}/stock?vencidos=1`} className="block"><Stat label="Vencidos" value={fmtNum(data.vencimientos.unidades_vencidas)} hint={`${fmtNum(data.vencimientos.lotes_vencidos)} lotes`} accent={data.vencimientos.lotes_vencidos ? 'text-rose-300' : 'text-white'} /></Link>
        <Link to={`${base}/reabastecimiento`} className="block"><Stat label="Reabastecimientos pendientes" value={fmtNum(data.reposiciones.ubicaciones)} hint="Tareas de ubicación" /></Link>
        <Link to={`${base}/transferencias`} className="block"><Stat label="Reposiciones a PV" value={fmtNum(data.reposiciones.puntos_venta)} hint="Pendientes / aprobadas" /></Link>
        <Link to={user.rol === 'OPERARIO' ? '/picking' : '/app/pedidos'} className="block"><Stat label="Picking de pedidos" value={fmtNum(data.picking.pedidos)} hint="Aprobados o en picking" /></Link>
        <Link to={`${base}/transferencias?tab=despachos`} className="block"><Stat label="Picking de transferencias" value={fmtNum(data.picking.transferencias)} hint="En preparación" /></Link>
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <ChartCard title="Ocupación por pasillo" subtitle="Posiciones activas" legend={OCC_SERIES}
          table={{ columns: [{ key: 'label', label: 'Pasillo' }, ...OCC_SERIES.map((s) => ({ key: s.key, label: s.label, num: true }))],
            rows: data.porPasillo.map((p) => ({ label: `Pasillo ${p.pasillo}`, ...p })) }}>
          <StackedBars series={OCC_SERIES} data={data.porPasillo.map((p) => ({ label: `Pasillo ${p.pasillo}`, values: p }))} />
        </ChartCard>

        <ChartCard title="Stock por ubicación física" subtitle="Unidades en depósito y en cada punto de venta"
          table={{ columns: [{ key: 'nombre', label: 'Ubicación' }, { key: 'unidades', label: 'Unidades', num: true }], rows: data.porUbicacion }}>
          <StackedBars series={[{ key: 'unidades', label: 'Unidades', color: SERIES[0] }]}
            data={data.porUbicacion.map((u) => ({ label: u.nombre, values: { unidades: u.unidades } }))} />
        </ChartCard>

        <ChartCard title="Flujo del depósito" subtitle="Últimos 14 días (excluye movimientos internos)" legend={FLOW_SERIES}
          table={{ columns: [{ key: 'dia', label: 'Día' }, { key: 'entradas', label: 'Entradas', num: true }, { key: 'salidas', label: 'Salidas', num: true }],
            rows: data.flujoDiario.map((d) => ({ ...d, dia: dayFmt(d.dia, true) })) }}>
          <Lines data={data.flujoDiario} series={FLOW_SERIES} xKey="dia" xFormat={dayFmt} />
        </ChartCard>

        <ChartCard title="Vencimientos próximos" subtitle="Unidades en depósito por semana de vencimiento"
          table={{ columns: [{ key: 'label', label: 'Semana' }, { key: 'unidades', label: 'Unidades', num: true }],
            rows: data.vencimientosPorSemana.map((v) => ({ label: weekLabel(v.semana), unidades: v.unidades })) }}>
          <Columns valueLabel="Unidades" data={data.vencimientosPorSemana.map((v) => ({
            label: v.semana < 0 ? 'Vencido' : v.semana === 0 ? 'Vence esta semana' : `Vence en ${v.semana} semana${v.semana > 1 ? 's' : ''}`,
            short: weekLabel(v.semana), value: v.unidades, color: v.semana < 0 ? CRITICAL : undefined,
          }))} />
          {data.vencimientosPorSemana[0].unidades > 0 && (
            <p className="mt-2 flex items-center gap-1.5 text-xs text-rose-300"><span aria-hidden>⚠</span> La primera columna (roja) es stock ya vencido.</p>
          )}
        </ChartCard>
      </div>
    </>
  );
}
