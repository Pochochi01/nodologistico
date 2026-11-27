import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApi, useLiveEvents } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import TransferDetail from '../../components/TransferDetail';
import TransferForm from '../../components/TransferForm';
import ReturnForm from '../../components/ReturnForm';
import ReturnsHistory from '../../components/ReturnsHistory';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, LiveBadge, Loading, PageHeader, Tabs, TransferBadge, useToast } from '../../components/ui';
import { TIPO_ORIGEN, fmtDateTime, fmtNum } from '../../utils/format';
import { smartFilter } from '../../utils/search';

const PV_TABS = [
  { key: 'abiertos', label: 'Mis pedidos', test: (t) => ['BORRADOR', 'PENDIENTE', 'APROBADO', 'EN_PREPARACION'].includes(t.estado) },
  { key: 'recepciones', label: 'Recepciones pendientes', test: (t) => t.estado === 'DESPACHADO' },
  { key: 'historial', label: 'Historial', test: () => true },
  { key: 'reingresos', label: 'Reingresos', test: () => false, perm: ['reingresos.ver', 'reingresos.crear'] },
];
const DEPOT_TABS = [
  { key: 'recibidos', label: 'Pedidos recibidos', test: (t) => t.tipo_origen === 'PEDIDO_PUNTO_VENTA' && t.estado === 'PENDIENTE' },
  { key: 'reposiciones', label: 'Reposiciones creadas', test: (t) => t.tipo_origen === 'REPOSICION_DEPOSITO' && t.estado === 'PENDIENTE' },
  { key: 'preparacion', label: 'Preparación', test: (t) => t.estado === 'APROBADO' },
  { key: 'despachos', label: 'Despachos pendientes', test: (t) => t.estado === 'EN_PREPARACION' },
  { key: 'transito', label: 'Recepciones pendientes', test: (t) => t.estado === 'DESPACHADO' },
  { key: 'cerrar', label: 'Por cerrar', test: (t) => ['RECIBIDO', 'PARCIALMENTE_DEVUELTO', 'DEVUELTO'].includes(t.estado) },
  { key: 'historial', label: 'Historial', test: () => true },
  { key: 'reingresos', label: 'Reingresos', test: () => false, perm: ['reingresos.ver', 'reingresos.crear'] },
];

/**
 * Bandeja única de transferencias. Las pestañas cambian según el rol (depósito o punto de venta),
 * pero la fuente de datos, el detalle y el formulario son los mismos componentes.
 * Una sola petición: los contadores de cada pestaña se calculan en cliente.
 */
export default function Transfers() {
  const { user, can } = useAuth();
  const isPv = user.rol === 'PUNTO_VENTA';
  const tabs = (isPv ? PV_TABS : DEPOT_TABS).filter((t) => !t.perm || t.perm.some((p) => can(p)));
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || tabs[0].key;
  const { data, loading, error, reload } = useApi('/transfers');
  const [open, setOpen] = useState(null);
  const [creating, setCreating] = useState(false);
  const [returning, setReturning] = useState(false);
  const [returnsKey, setReturnsKey] = useState(0);
  const [search, setSearch] = useState('');
  const toast = useToast();

  const live = useLiveEvents((ev) => {
    if (ev.type === 'created' && !isPv) toast('Nueva transferencia recibida');
    reload();
  }, 'transfer');

  const current = tabs.find((t) => t.key === tab) || tabs[0];
  const counts = useMemo(() => Object.fromEntries(tabs.map((t) => [t.key, ['historial', 'reingresos'].includes(t.key) ? 0 : (data || []).filter(t.test).length])), [data, tabs]);
  const rows = smartFilter((data || []).filter(current.test), search, (t) => [t.numero, t.punto_venta, t.pos_codigo]);
  const canCreate = can(isPv ? 'transfers.request' : 'transfers.replenish');

  return (
    <>
      <PageHeader
        title={isPv ? 'Pedidos al depósito' : 'Transferencias'}
        subtitle={isPv ? 'Pedí mercadería, seguí su estado y confirmá la recepción.' : 'Pedidos de puntos de venta y reposiciones del depósito en un solo circuito.'}
        actions={(
          <>
            <LiveBadge live={live} />
            {can('reingresos.crear') && <button className="btn-ghost" onClick={() => setReturning(true)}><Icon name="back" />Reingresar mercadería</button>}
            {canCreate && <button className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" />{isPv ? 'Nuevo pedido' : 'Nueva reposición'}</button>}
          </>
        )}
      />
      <Tabs tabs={tabs.map((t) => ({ ...t, count: counts[t.key] }))} value={current.key} onChange={(k) => setParams({ tab: k })} />
      {current.key === 'historial' && (
        <label className="relative mb-4 block">
          <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input className="input pl-10" placeholder="Número, punto de venta o cliente" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Buscar" />
        </label>
      )}

      {current.key === 'reingresos' ? <ReturnsHistory refreshKey={returnsKey} /> : (<>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : rows.length === 0 ? (
        <Empty icon="truck" title="Nada por acá">{isPv ? 'Creá un pedido para abastecer tu punto de venta.' : 'No hay transferencias en esta etapa.'}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr><th>Número</th><th>Tipo</th>{!isPv && <th>Punto de venta</th>}<th>Cliente</th><th>Estado</th><th className="text-right">Ítems</th><th className="text-right">Unidades</th><th>Actualizado</th></tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id} className="cursor-pointer" onClick={() => setOpen(t.id)}>
                  <td className="num font-medium text-white">{t.numero}</td>
                  <td><Badge tone={t.tipo_origen === 'PEDIDO_PUNTO_VENTA' ? 'sky' : 'violet'}>{TIPO_ORIGEN[t.tipo_origen].short}</Badge></td>
                  {!isPv && <td className="text-slate-300"><span className="num text-slate-500">{t.pos_codigo}</span> {t.punto_venta}</td>}
                  <td className="max-w-[14rem] truncate text-slate-300">{t.cliente || <span className="text-slate-600">—</span>}</td>
                  <td><TransferBadge estado={t.estado} /></td>
                  <td className="num text-right">{t.items}</td>
                  <td className="num text-right">{fmtNum(t.unidades_recibidas ?? t.unidades_despachadas ?? t.unidades_solicitadas)}</td>
                  <td className="text-slate-400">{fmtDateTime(t.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      </>)}

      {open && <TransferDetail id={open} onClose={() => setOpen(null)} onChanged={reload} />}
      {returning && (
        <ReturnForm onClose={() => setReturning(false)}
          onCreated={() => { setReturning(false); reload(); setReturnsKey((k) => k + 1); setParams({ tab: 'reingresos' }); }} />
      )}
      {creating && <TransferForm onClose={() => setCreating(false)} onCreated={(t) => { setCreating(false); reload(); setOpen(t.id); }} />}
    </>
  );
}
