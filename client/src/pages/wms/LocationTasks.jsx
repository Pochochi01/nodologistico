import { useState } from 'react';
import { api } from '../../services/api';
import { useApi, useLiveEvents } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, LiveBadge, Loading, PageHeader, Spinner, Tabs, useToast } from '../../components/ui';
import { fmtDate, fmtDateTime, fmtNum } from '../../utils/format';

/**
 * Logística → Reabastecimiento de ubicaciones. Tareas generadas automáticamente cuando un slot de picking
 * cae bajo su mínimo. El origen se sugiere según FIFO/FEFO; el operario ejecuta con un toque.
 */
export default function LocationTasks() {
  const { can } = useAuth();
  const [tab, setTab] = useState('PENDIENTE');
  const { data, loading, error, reload } = useApi('/location-tasks', { params: { estado: tab === 'TODAS' ? '' : tab } });
  const [busy, setBusy] = useState(null);
  const toast = useToast();
  const live = useLiveEvents(() => reload());
  const canRun = can('reabastecimiento.ejecutar');

  const run = async (t) => {
    setBusy(t.id);
    try {
      const { data: r } = await api.post(`/location-tasks/${t.id}/execute`);
      toast(r.movido ? `${fmtNum(r.movido)} u. movidas a ${t.destino}` : 'La tarea ya no era necesaria');
      reload();
    } catch (e) { toast(e.message, 'rose'); } finally { setBusy(null); }
  };
  const cancel = async (t) => {
    try { await api.post(`/location-tasks/${t.id}/cancel`, { motivo: 'Cancelada por el usuario' }); reload(); } catch (e) { toast(e.message, 'rose'); }
  };
  const generate = async () => {
    try { const { data: r } = await api.post('/location-tasks/generate'); toast(r.creadas ? `${r.creadas} tareas nuevas` : 'No hay slots nuevos bajo mínimo'); reload(); } catch (e) { toast(e.message, 'rose'); }
  };

  return (
    <>
      <PageHeader title="Reabastecimiento de ubicaciones"
        subtitle="Cuando un slot de picking baja de su mínimo se crea una tarea: mover desde otras ubicaciones hasta el máximo. El origen respeta FIFO/FEFO."
        actions={(
          <>
            <LiveBadge live={live} />
            {canRun && <button className="btn-ghost" onClick={generate}><Icon name="refresh" />Revisar slots</button>}
          </>
        )} />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'PENDIENTE', label: 'Pendientes' }, { key: 'COMPLETADA', label: 'Completadas' }, { key: 'CANCELADA', label: 'Canceladas' }]} />
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data?.length === 0 ? (
        <Empty icon="check" title={tab === 'PENDIENTE' ? 'Todos los slots están sobre su mínimo' : 'Sin tareas'}>
          Configurá slots de picking (producto, mínimo y máximo) desde Racks.
        </Empty>
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {data?.map((t) => (
            <li key={t.id} className="card flex flex-col p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-semibold text-white">{t.nombre_producto}</p>
                  <p className="num text-xs text-slate-500">{t.sku} · tarea #{t.id} · {t.origen === 'MANUAL' ? 'manual' : 'automática'} · {fmtDateTime(t.created_at)}</p>
                </div>
                {t.estado === 'PENDIENTE'
                  ? <span className="num shrink-0 text-2xl font-bold text-brand-300">{fmtNum(t.cantidad_sugerida)}<span className="ml-1 text-xs font-normal text-slate-500">u.</span></span>
                  : <Badge tone={t.estado === 'COMPLETADA' ? 'emerald' : 'slate'}>{t.estado === 'COMPLETADA' ? `${fmtNum(t.cantidad_movida)} movidas` : 'Cancelada'}</Badge>}
              </div>

              <div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
                <div className="min-w-0 rounded-xl bg-white/[0.03] p-3">
                  <p className="text-[11px] uppercase tracking-wider text-slate-500">Origen</p>
                  {t.estado !== 'PENDIENTE' ? <p className="text-sm text-slate-500">—</p>
                    : t.origenes?.length ? t.origenes.map((o) => (
                      <p key={`${o.ubicacion}-${o.lote}`} className="num truncate text-sm text-slate-200">{o.ubicacion} <span className="text-xs text-slate-500">· {o.lote}{o.vencimiento ? ` · ${fmtDate(o.vencimiento)}` : ''} · {fmtNum(o.cantidad)}</span></p>
                    )) : <p className="text-sm text-rose-300">Sin stock en otras ubicaciones</p>}
                </div>
                <Icon name="arrow" className="h-5 w-5 text-slate-500" />
                <div className="rounded-xl bg-brand-400/10 p-3">
                  <p className="text-[11px] uppercase tracking-wider text-slate-500">Destino</p>
                  <p className="num text-base font-semibold text-brand-200">{t.destino}</p>
                  <p className="num text-xs text-slate-400">{fmtNum(t.actual)} / mín {t.stock_minimo} / máx {t.stock_maximo ?? '—'}</p>
                </div>
              </div>
              {t.observacion && <p className="mt-3 text-xs text-slate-400">{t.observacion}</p>}
              {t.estado === 'PENDIENTE' && t.cubre < t.cantidad_sugerida && t.cubre > 0 && (
                <p className="mt-3 text-xs text-amber-300">Solo hay {fmtNum(t.cubre)} u. disponibles en otras ubicaciones: se moverá parcialmente.</p>
              )}

              {t.estado === 'PENDIENTE' && canRun && (
                <div className="mt-4 flex gap-2">
                  <button className="btn-primary btn-xl flex-1" disabled={busy === t.id || !t.cubre} onClick={() => run(t)}>
                    {busy === t.id ? <Spinner /> : 'Reabastecer'}
                  </button>
                  <button className="btn-ghost btn-xl" onClick={() => cancel(t)} aria-label="Cancelar tarea"><Icon name="x" /></button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
