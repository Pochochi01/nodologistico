import { useMemo, useState } from 'react';
import { api } from '../services/api';
import { useApi, useLiveEvents } from '../hooks/useApi';
import { useAuth } from '../context/AuthContext';
import Icon from './Icon';
import InventorySelectionGrid, { selectionTotals } from './InventorySelectionGrid';
import { StockFilter } from './OrderBuilder';
import OrderCustomerSelector, { EMPTY_CUSTOMER, customerError, toCustomerPayload } from './OrderCustomerSelector';
import { Badge, ErrorBox, Field, Loading, Modal, Spinner, useToast } from './ui';
import { DISPONIBILIDAD, fmtDateTime, fmtMoney, fmtNum } from '../utils/format';

/**
 * Alta de transferencia (un solo formulario para ambas metodologías):
 *  - PUNTO_VENTA → PEDIDO_PUNTO_VENTA a su propio PV (puede guardarlo como borrador).
 *  - Depósito    → REPOSICION_DEPOSITO eligiendo PV destino.
 * Load is done in a temporary grid (InventorySelectionGrid): nothing is saved until "Confirm".
 * With deposito.stock.consultar the picker searches the DEPOT catalog with stock (available stock, price, unit),
 * limits each line to the depot's available stock and updates in real time; the PV stock is secondary info.
 * Products not yet assigned to the PV can be ordered: confirming assigns them. The server validates everything again.
 * `initial` permite precargar cantidades (p. ej. desde sugerencias): { point_of_sale_id, items: {product_id: cantidad} }
 */
export default function TransferForm({ onClose, onCreated, initial }) {
  const { user, can } = useAuth();
  const isPv = user.rol === 'PUNTO_VENTA';
  const withDepot = can('deposito.stock.consultar');
  const posList = useApi('/points-of-sale', { skip: isPv });
  const [posId, setPosId] = useState(String(isPv ? user.point_of_sale_id : initial?.point_of_sale_id || ''));
  const source = posId ? (withDepot ? `/points-of-sale/${posId}/depot-availability` : `/points-of-sale/${posId}/stock`) : null;
  // Picker = depot products with available stock (not the PV stock)
  const stock = useApi(source, { skip: !posId, params: withDepot ? { origen: 'deposito', incluir_sin_stock: '1' } : undefined });
  useLiveEvents(() => { if (withDepot && posId) stock.reload(); }, 'transfer');
  const [lines, setLines] = useState(initial?.items || {});
  const [obs, setObs] = useState('');
  const [cliente, setCliente] = useState(EMPTY_CUSTOMER);
  const clienteErr = isPv ? customerError(cliente) : null;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [info, setInfo] = useState(null);
  const toast = useToast();

  const pos = isPv ? { codigo: user.pos_codigo, nombre: user.pos_nombre } : posList.data?.find((p) => String(p.id) === posId);
  const destino = pos ? `${pos.codigo} · ${pos.nombre}` : '';

  // Products for the grid: depot stock as the main data; PV stock and levels as secondary info
  const products = useMemo(() => (stock.data || []).map((p) => {
    const pv = p.stock_pv ?? p.stock_actual;
    const niveles = p.stock_minimo !== null ? ` (mín ${p.stock_minimo} / ópt ${p.stock_optimo})` : '';
    return withDepot ? {
      ...p, stock: p.disponible, max: p.disponible, stock_pv: pv,
      hint: `PV ${fmtNum(pv)}${niveles}${p.comprometido ? ` · ${fmtNum(p.comprometido)} comprometidas en otros pedidos` : ''}${p.sugerido ? ` · sugerido ${fmtNum(p.sugerido)}` : ''}`,
      badge: <Badge tone={DISPONIBILIDAD[p.indicador].tone}>{DISPONIBILIDAD[p.indicador].label}</Badge>,
    } : { ...p, stock: pv, stock_pv: pv, hint: niveles ? `Niveles${niveles}` : undefined };
  }), [stock.data, withDepot]);
  // Stock filter (depot catalog): products without stock are listed with the "Sin stock" badge but cannot be ordered
  // (max 0, validated again by the server). Selected lines always stay in the grid.
  const [stockFilter, setStockFilter] = useState('');
  const sinStock = useMemo(() => (withDepot ? products.filter((p) => p.max <= 0).length : 0), [products, withDepot]);
  const gridProducts = useMemo(() => (!stockFilter ? products
    : products.filter((p) => lines[p.product_id] || (stockFilter === 'con' ? p.stock > 0 : p.stock <= 0))), [products, stockFilter, lines]);
  const items = useMemo(() => Object.entries(lines).filter(([, q]) => q > 0).map(([id, q]) => ({ product_id: Number(id), cantidad: q })), [lines]);
  const totals = selectionTotals(products, lines);
  const exceeds = withDepot ? products.filter((p) => lines[p.product_id] > p.max) : [];

  /** Fills the grid (capped at the available stock when known). */
  const fill = (pairs) => setLines(Object.fromEntries(pairs
    .map(([p, q]) => [p.product_id, p.max === undefined ? q : Math.min(q, p.max)]).filter(([, q]) => q > 0)));
  const fillToOptimal = () => fill(products.filter((p) => p.stock_optimo !== null && p.stock_pv < p.stock_optimo).map((p) => [p, p.stock_optimo - p.stock_pv]));
  const fillSuggested = () => fill(products.filter((p) => p.sugerido > 0).map((p) => [p, p.sugerido]));
  const conSugerido = products.filter((p) => p.sugerido > 0).length;

  const submit = async (enviar) => {
    setBusy(true); setErr(null);
    try {
      const { data: t } = await api.post('/transfers', isPv
        ? { items, enviar, observaciones: obs || undefined, cliente: toCustomerPayload(cliente) }
        : { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: Number(posId), items, observaciones: obs || undefined });
      toast(`${t.numero} ${t.estado === 'BORRADOR' ? 'guardado como borrador' : 'confirmado'}`);
      onCreated?.(t);
    } catch (e) { setErr(e); stock.reload(); } finally { setBusy(false); }
  };

  // Summary bar pinned to the bottom of the modal (above the keyboard): count, units, amount and the actions
  const footer = (
    <div className="space-y-2">
      <ErrorBox error={err} />
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 text-xs leading-tight text-slate-400 sm:text-sm" aria-live="polite">
          <p><span className="num text-base font-semibold text-white">{fmtNum(totals.productos)}</span> producto{totals.productos === 1 ? '' : 's'} · <span className="num text-white">{fmtNum(totals.unidades)}</span> u.</p>
          {totals.conPrecio && <p className="num text-slate-300">{fmtMoney(totals.importe)}</p>}
        </div>
        {isPv && (
          <button className="btn-ghost shrink-0 px-3 sm:btn-xl" disabled={!items.length || busy || Boolean(clienteErr)} onClick={() => submit(false)}>
            <span className="sm:hidden">Borrador</span><span className="hidden sm:inline">Guardar borrador</span>
          </button>
        )}
        <button className="btn-primary shrink-0 sm:btn-xl" disabled={!items.length || busy || exceeds.length > 0 || Boolean(clienteErr)} onClick={() => submit(true)}>
          {busy ? <Spinner /> : <><span className="sm:hidden">Confirmar</span><span className="hidden sm:inline">{isPv ? 'Confirmar Pedido' : 'Confirmar Reposición'}</span></>}
        </button>
      </div>
    </div>
  );

  return (
    <Modal open onClose={onClose} title={isPv ? 'Nuevo pedido al depósito' : 'Nueva reposición'} subtitle={destino ? `Destino: ${destino}` : undefined}
      wide full footer={footer}>
      <div className="space-y-3 sm:space-y-4">
        {!isPv && (
          <Field label="Punto de venta destino">
            <select className="input" value={posId} onChange={(e) => { setPosId(e.target.value); setLines({}); }}>
              <option value="">Seleccionar…</option>
              {posList.data?.filter((p) => p.activo).map((p) => <option key={p.id} value={p.id}>{p.codigo} · {p.nombre}</option>)}
            </select>
          </Field>
        )}

        {posId && (stock.loading && !stock.data ? <Loading /> : (
          <>
            <div className="-mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0 [.kb-open_&]:max-sm:hidden">
              {withDepot && conSugerido > 0 && <button type="button" className="btn-ghost shrink-0" onClick={fillSuggested}>Usar sugeridos ({conSugerido})</button>}
              <button type="button" className="btn-ghost shrink-0" onClick={fillToOptimal}>Completar hasta óptimo</button>
              {withDepot && <button type="button" className="btn-ghost shrink-0" onClick={() => stock.reload()}><Icon name="refresh" />Actualizar</button>}
            </div>
            {withDepot && <StockFilter value={stockFilter} onChange={setStockFilter} total={products.length} sin={sinStock} />}
            <InventorySelectionGrid products={gridProducts} value={lines} onChange={setLines} destino={destino}
              stockLabel={withDepot ? 'Stock depósito' : 'Stock PV'}
              rowAction={withDepot ? (p) => (
                <button type="button" className="btn-ghost mr-1 h-9 min-h-0 px-2.5 text-xs" onClick={() => setInfo(p)}>Consultar stock depósito</button>
              ) : undefined} />
            {isPv && <OrderCustomerSelector value={cliente} onChange={setCliente} />}
            <Field label="Observaciones"><input className="input" value={obs} onChange={(e) => setObs(e.target.value)} maxLength={500} /></Field>
          </>
        ))}

        {exceeds.length > 0 && (
          <p className="flex items-start gap-2 rounded-xl bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
            <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
            El stock del depósito cambió: {exceeds.map((p) => `${p.nombre_producto} (disponible ${fmtNum(p.max)})`).join(', ')}. Ajustá las cantidades para confirmar.
          </p>
        )}
      </div>
      {info && <DepotStockInfo row={info} onClose={() => setInfo(null)} />}
    </Modal>
  );
}

/** Read-only detail of a product's depot availability (only what is needed to order). */
function DepotStockInfo({ row: p, onClose }) {
  const cells = [
    ['Disponible en depósito', fmtNum(p.disponible), 'Sin reservas, en ubicaciones habilitadas'],
    ['Reservado', fmtNum(p.reservado), 'Para pedidos de clientes'],
    ['Comprometido', fmtNum(p.comprometido), 'Pedidos de puntos de venta aún no despachados'],
    ['Disponible para transferencia', fmtNum(p.disponible_transferencia), 'Disponible − comprometido'],
    ['Última fecha de ingreso', p.ultimo_ingreso ? fmtDateTime(p.ultimo_ingreso) : '—', 'Recepción o reingreso al depósito'],
    ['Última reposición recibida', p.ultima_reposicion ? `${fmtDateTime(p.ultima_reposicion)} · ${fmtNum(p.ultima_reposicion_cantidad)} u.` : '—', 'En este punto de venta'],
  ];
  return (
    <Modal open onClose={onClose} title={p.nombre_producto}>
      <div className="mb-4 flex flex-wrap items-center gap-3 text-sm">
        <Badge tone={DISPONIBILIDAD[p.indicador].tone}>{DISPONIBILIDAD[p.indicador].label}</Badge>
        <span className="text-slate-400">Stock en el punto de venta: <span className="num text-white">{fmtNum(p.stock_pv)}</span></span>
        <span className="text-slate-400">En camino: <span className="num text-white">{fmtNum(p.en_camino)}</span></span>
        <span className="text-slate-400">Sugerido: <span className="num text-white">{fmtNum(p.sugerido)}</span></span>
      </div>
      <dl className="grid gap-2 sm:grid-cols-2">
        {cells.map(([k, v, hint]) => (
          <div key={k} className="rounded-xl bg-white/[0.03] px-3 py-2.5">
            <dt className="text-[11px] uppercase tracking-wider text-slate-500">{k}</dt>
            <dd className="num text-base text-white">{v}</dd>
            <p className="text-[11px] text-slate-500">{hint}</p>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-xs text-slate-500">Consulta de solo lectura para armar el pedido. El stock del depósito se modifica únicamente desde el depósito.</p>
    </Modal>
  );
}
