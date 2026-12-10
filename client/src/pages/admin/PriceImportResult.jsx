import { useMemo, useState } from 'react';
import Icon from '../../components/Icon';
import { Badge, Empty, Stat, Tabs } from '../../components/ui';
import { fmtMoney, fmtNum } from '../../utils/format';
import { smartFilter } from '../../utils/search';

/**
 * "Actualizar precios" mode of Importar artículos: summary + filterable detail (cards on phones, table from md up)
 * + CSV export. Used for the preview (before confirming), the final result and past imports (history).
 */
export const PRICE_ESTADO = {
  ACTUALIZADO: { tone: 'emerald', label: 'Actualizado', preview: 'Se actualizará' },
  SIN_CAMBIOS: { tone: 'slate', label: 'Sin cambios' },
  NO_ENCONTRADO: { tone: 'amber', label: 'No encontrado' },
  INCOMPLETO: { tone: 'violet', label: 'Registro incompleto' },
  ERROR: { tone: 'rose', label: 'Error' },
};
const PAGE = 100;
const money = (v) => (v === null || v === undefined ? '—' : fmtMoney(v));

/** CSV (UTF-8 with BOM, ";" separator: opens directly in Excel in Spanish). */
export function exportPriceResult(filas, nombre, preview = false) {
  const cols = ['estado', 'categoria', 'proveedor', 'codigo', 'articulo', 'precio_anterior', 'precio_nuevo', 'observacion'];
  const cell = (v) => {
    const s = v === null || v === undefined ? '' : typeof v === 'number' ? String(v).replace('.', ',') : String(v);
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const label = (e) => (preview && PRICE_ESTADO[e]?.preview) || PRICE_ESTADO[e]?.label || e;
  const lines = [cols.join(';'), ...filas.map((f) => cols.map((c) => cell(c === 'estado' ? label(f.estado) : f[c])).join(';'))];
  const url = URL.createObjectURL(new Blob([`﻿${lines.join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' }));
  const base = String(nombre || 'importacion').replace(/\.(csv|xlsx)$/i, '').replace(/[^\w.-]+/g, '_');
  const a = Object.assign(document.createElement('a'), { href: url, download: `resultado_${base}.csv` });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function PriceSummary({ r, final }) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
      <Stat label={final ? 'Registros procesados' : 'Registros leídos'} value={fmtNum(r.total)} />
      <Stat label="Coincidencias válidas" value={fmtNum(r.coincidencias)} accent="text-sky-300" />
      <Stat label={final ? 'Precios actualizados' : 'Precios a actualizar'} value={fmtNum(r.actualizar)} accent="text-emerald-300" />
      <Stat label="Sin cambios" value={fmtNum(r.sin_cambios)} hint="Mismo precio" />
      <Stat label="No encontrados" value={fmtNum(r.no_encontrados)} accent={r.no_encontrados ? 'text-amber-300' : 'text-white'} />
      <Stat label="Incompletos / errores" value={`${fmtNum(r.incompletos)} / ${fmtNum(r.errores)}`} accent={r.incompletos + r.errores ? 'text-rose-300' : 'text-white'} />
    </div>
  );
}

export function PriceDetail({ filas, archivo, preview }) {
  const [tab, setTab] = useState('todas');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const counts = useMemo(() => {
    const c = { todas: filas.length };
    filas.forEach((f) => { c[f.estado] = (c[f.estado] || 0) + 1; });
    return c;
  }, [filas]);
  const shown = useMemo(() => smartFilter(filas.filter((f) => tab === 'todas' || f.estado === tab), q,
    (f) => [f.codigo, f.articulo, f.categoria, f.proveedor, f.observacion]), [filas, tab, q]);
  const label = (e) => (preview && PRICE_ESTADO[e].preview) || PRICE_ESTADO[e].label;
  const change = (k) => { setTab(k); setLimit(PAGE); };

  return (
    <div>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h3 className="font-semibold text-white">Detalle por registro</h3>
        <button type="button" className="btn-ghost min-h-[44px] w-full sm:w-auto" onClick={() => exportPriceResult(filas, archivo, preview)}>
          <Icon name="download" />Exportar resultado
        </button>
      </div>
      <Tabs value={tab} onChange={change} tabs={[
        { key: 'todas', label: 'Todos', count: counts.todas },
        ...Object.keys(PRICE_ESTADO).map((k) => ({ key: k, label: label(k), count: counts[k] || 0 })),
      ]} />
      <label className="relative mb-3 block">
        <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
        <input className="input pl-10" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} placeholder="Buscar código, artículo, categoría, proveedor…" aria-label="Buscar en el detalle" />
      </label>
      {shown.length === 0 ? <Empty icon="check" title="Sin registros en esta vista" /> : (
        <>
          {/* Phones, tablets and laptops: cards in a grid (no horizontal scroll) */}
          <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3 2xl:hidden">
            {shown.slice(0, limit).map((f) => (
              <li key={f.fila} className="card p-3">
                <div className="flex items-start justify-between gap-2">
                  <Badge tone={PRICE_ESTADO[f.estado].tone}>{label(f.estado)}</Badge>
                  <span className="num text-xs text-slate-500">Fila {f.fila}</span>
                </div>
                <p className="mt-2 break-words font-medium text-white">{f.articulo || <span className="text-slate-500">Sin artículo</span>}</p>
                <p className="num break-words text-xs text-slate-400">{f.codigo || 'Sin código'} · {f.categoria || 'Sin categoría'} · {f.proveedor || 'Sin proveedor'}</p>
                {(f.precio_anterior !== null || f.precio_nuevo !== null) && (
                  <p className="num mt-2 text-sm text-slate-300">{money(f.precio_anterior)} <span className="text-slate-500">→</span> <span className="font-semibold text-white">{money(f.precio_nuevo)}</span></p>
                )}
                {f.observacion && <p className="mt-1 break-words text-xs text-slate-400">{f.observacion}</p>}
              </li>
            ))}
          </ul>
          {/* Wide screens (≥1536 px): table with every column */}
          <div className="table-wrap hidden 2xl:block">
            <table className="tbl">
              <thead><tr><th>Estado</th><th>Categoría</th><th>Proveedor</th><th>Código</th><th>Artículo</th><th className="text-right">Precio ant.</th><th className="text-right">Precio nuevo</th><th>Observación</th></tr></thead>
              <tbody>
                {shown.slice(0, limit).map((f) => (
                  <tr key={f.fila}>
                    <td><Badge tone={PRICE_ESTADO[f.estado].tone}>{label(f.estado)}</Badge><span className="num mt-1 block text-[11px] text-slate-500">Fila {f.fila}</span></td>
                    <td>{f.categoria || '—'}</td>
                    <td>{f.proveedor || '—'}</td>
                    <td className="num whitespace-nowrap text-white">{f.codigo || '—'}</td>
                    <td className="min-w-[10rem]">{f.articulo || '—'}</td>
                    <td className="num whitespace-nowrap text-right text-slate-400">{money(f.precio_anterior)}</td>
                    <td className="num whitespace-nowrap text-right text-white">{money(f.precio_nuevo)}</td>
                    <td className="min-w-[9rem] max-w-[16rem] break-words text-xs text-slate-400">{f.observacion || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {shown.length > limit && (
            <button type="button" className="btn-ghost mt-3 min-h-[44px] w-full" onClick={() => setLimit((l) => l + PAGE)}>
              Mostrar {fmtNum(Math.min(PAGE, shown.length - limit))} más ({fmtNum(shown.length - limit)} restantes)
            </button>
          )}
        </>
      )}
    </div>
  );
}
