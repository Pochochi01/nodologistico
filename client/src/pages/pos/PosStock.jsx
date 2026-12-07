import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { scopeBase, useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Loading, PageHeader, Spinner, Tabs, useToast } from '../../components/ui';
import { fmtDateTime, fmtNum } from '../../utils/format';
import { smartFilter } from '../../utils/search';

const PAGE = 300;

/**
 * Stock de un punto de venta y edición de niveles de reposición (mínimo/óptimo).
 * Ruta propia del PV (/pv/stock) o vista del depósito (/app/puntos-venta/:id).
 * PV: el backend devuelve solo sus productos asignados. Depósito (con pos.manage): ve todo el catálogo con la
 * marca de asignación y puede asignar / quitar productos (lo que el PV puede ver, pedir y vender).
 */
export default function PosStock() {
  const { user, can } = useAuth();
  const base = scopeBase(user);
  const params = useParams();
  const posId = user.rol === 'PUNTO_VENTA' ? user.point_of_sale_id : Number(params.id);
  const { data, loading, error, reload } = useApi(`/points-of-sale/${posId}/stock`);
  const posList = useApi('/points-of-sale', { skip: user.rol === 'PUNTO_VENTA' });
  const pos = user.rol === 'PUNTO_VENTA' ? { codigo: user.pos_codigo, nombre: user.pos_nombre } : posList.data?.find((p) => p.id === posId);
  const [levels, setLevels] = useState({});
  const [onlyLow, setOnlyLow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [search, setSearch] = useState('');
  const [vista, setVista] = useState('asignados');
  const [sel, setSel] = useState(() => new Set());
  const [limit, setLimit] = useState(PAGE);
  const toast = useToast();
  const editable = can('pos.stock.levels');
  const isPv = user.rol === 'PUNTO_VENTA';
  const manage = !isPv && can('pos.manage');

  useEffect(() => {
    if (data) setLevels(Object.fromEntries(data.map((r) => [r.product_id, { min: r.stock_minimo ?? '', opt: r.stock_optimo ?? '' }])));
  }, [data]);

  const changed = useMemo(() => (data || []).filter((r) => {
    const l = levels[r.product_id];
    return l && (String(l.min) !== String(r.stock_minimo ?? '') || String(l.opt) !== String(r.stock_optimo ?? ''));
  }), [data, levels]);

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await api.put(`/points-of-sale/${posId}/stock-levels`, {
        items: changed.map((r) => ({ product_id: r.product_id, stock_minimo: levels[r.product_id].min, stock_optimo: levels[r.product_id].opt })),
      });
      toast('Niveles de reposición guardados'); reload();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  const assign = async (body, msg) => {
    setBusy(true); setErr(null);
    try {
      const { data: r } = await api.put(`/points-of-sale/${posId}/products`, body);
      toast(`${msg}: ${r.asignados} asignados · ${r.quitados} quitados${r.con_stock.length ? ` · ${r.con_stock.length} con stock no se quitaron` : ''}`);
      setSel(new Set()); reload();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  const counts = useMemo(() => ({
    asignados: (data || []).filter((r) => r.asignado).length,
    sin: (data || []).filter((r) => !r.asignado).length,
  }), [data]);
  const rows = useMemo(() => smartFilter(
    (data || []).filter((r) => (!onlyLow || r.bajo_minimo) && (isPv || vista === 'todos' || (vista === 'asignados' ? r.asignado : !r.asignado))),
    search, (r) => [r.nombre_producto, r.sku],
  ), [data, onlyLow, isPv, vista, search]);
  const toggle = (id) => setSel((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const shown = rows.slice(0, limit);
  const allShownSelected = shown.length > 0 && shown.every((r) => sel.has(r.product_id));
  const setL = (pid, k, v) => setLevels({ ...levels, [pid]: { ...levels[pid], [k]: v === '' ? '' : Math.max(0, Math.floor(Number(v))) } });

  return (
    <>
      {user.rol !== 'PUNTO_VENTA' && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <Link to={`${base}/puntos-venta`} className="inline-flex items-center gap-1 text-sm text-slate-400 hover:text-white"><Icon name="back" className="h-4 w-4" />Puntos de venta</Link>
          <Link to={`${base}/puntos-venta/${posId}/catalogo`} className="btn-ghost h-9 px-3 text-xs"><Icon name="cart" />Ver catálogo del PV</Link>
        </div>
      )}
      <PageHeader
        title={pos ? `Stock · ${pos.nombre}` : 'Stock del punto de venta'}
        subtitle="Mínimo y óptimo son opcionales: si se definen, el depósito recibe sugerencias de reposición cuando el stock cae por debajo del mínimo."
        actions={editable && <button className="btn-primary" disabled={!changed.length || busy} onClick={save}>{busy ? <Spinner /> : `Guardar niveles${changed.length ? ` (${changed.length})` : ''}`}</button>}
      />
      {!isPv && (
        <Tabs value={vista} onChange={(k) => { setVista(k); setSel(new Set()); setLimit(PAGE); }} tabs={[
          { key: 'asignados', label: 'Asignados al PV', count: counts.asignados },
          { key: 'sin', label: 'Sin asignar', count: counts.sin },
          { key: 'todos', label: 'Todos' },
        ]} />
      )}
      <div className="mb-4 mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <label className="relative block flex-1">
          <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input className="input pl-10" placeholder="Buscar producto o SKU" value={search} onChange={(e) => { setSearch(e.target.value); setLimit(PAGE); }} aria-label="Buscar producto" />
        </label>
        <label className="btn-ghost cursor-pointer">
          <input type="checkbox" className="accent-brand-400" checked={onlyLow} onChange={(e) => setOnlyLow(e.target.checked)} /> Solo bajo mínimo
        </label>
      </div>
      {manage && (
        <div className="card mb-4 flex flex-wrap items-center gap-2 p-3 text-sm">
          <span className="mr-auto text-slate-400">{sel.size ? `${fmtNum(sel.size)} seleccionados` : 'Seleccione productos para asignar o quitar de este punto de venta.'}</span>
          <button type="button" className="btn-primary" disabled={!sel.size || busy} onClick={() => assign({ asignar: [...sel] }, 'Asignación')}>Asignar seleccionados</button>
          <button type="button" className="btn-ghost" disabled={!sel.size || busy} onClick={() => assign({ quitar: [...sel] }, 'Quitar')}>Quitar seleccionados</button>
          <button type="button" className="btn-ghost" disabled={busy || !counts.sin}
            onClick={() => window.confirm(`¿Asignar los ${counts.sin} productos activos sin asignar a este punto de venta?`) && assign({ asignar: 'todos' }, 'Asignación')}>Asignar todos</button>
        </div>
      )}
      <ErrorBox error={error || err} />
      {loading && !data ? <Loading /> : !rows.length ? (
        <Empty icon="inbox" title={isPv ? 'No hay productos asignados' : 'Sin productos en esta vista'}>
          {isPv ? 'El depósito todavía no asignó productos a este punto de venta.' : search ? 'Pruebe con otra búsqueda.' : undefined}
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr>{manage && <th className="w-10"><input type="checkbox" className="accent-brand-400" checked={allShownSelected} aria-label="Seleccionar todos los visibles"
              onChange={() => setSel((prev) => { const n = new Set(prev); shown.forEach((r) => (allShownSelected ? n.delete(r.product_id) : n.add(r.product_id))); return n; })} /></th>}<th>Producto</th><th className="text-right">Stock</th><th className="w-28 text-right">Mínimo</th><th className="w-28 text-right">Óptimo</th><th>Estado</th><th>Actualizado</th></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.product_id}>
                  {manage && <td><input type="checkbox" className="accent-brand-400" checked={sel.has(r.product_id)} onChange={() => toggle(r.product_id)} aria-label={`Seleccionar ${r.nombre_producto}`} /></td>}
                  <td>
                    <span className="font-medium text-white">{r.nombre_producto}</span><span className="num ml-2 text-xs text-slate-500">{r.sku}</span>
                    {!isPv && !r.asignado && <Badge tone="slate" className="ml-2">Sin asignar</Badge>}
                  </td>
                  <td className="num text-right text-base font-semibold text-white">{fmtNum(r.stock_actual)} <span className="text-xs font-normal text-slate-500">{r.unidad_medida}</span></td>
                  {['min', 'opt'].map((k) => (
                    <td key={k} className="text-right">
                      {editable ? (
                        <input type="number" min="0" inputMode="numeric" className="input num ml-auto h-10 w-24 text-right" value={levels[r.product_id]?.[k] ?? ''}
                          onChange={(e) => setL(r.product_id, k, e.target.value)} aria-label={`${k === 'min' ? 'Mínimo' : 'Óptimo'} ${r.nombre_producto}`} />
                      ) : <span className="num text-slate-400">{(k === 'min' ? r.stock_minimo : r.stock_optimo) ?? '—'}</span>}
                    </td>
                  ))}
                  <td>{r.stock_minimo === null ? <span className="text-xs text-slate-500">Sin niveles</span> : r.bajo_minimo ? <Badge tone="amber">Bajo mínimo</Badge> : <Badge tone="emerald">OK</Badge>}</td>
                  <td className="text-xs text-slate-500">{fmtDateTime(r.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > limit && (
        <button type="button" className="btn-ghost mt-3 w-full" onClick={() => setLimit((l) => l + PAGE)}>Mostrar más ({fmtNum(rows.length - limit)} restantes)</button>
      )}
    </>
  );
}
