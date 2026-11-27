import { useMemo, useRef, useState } from 'react';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import Icon from '../../components/Icon';
import { Badge, Empty, ErrorBox, Field, Loading, PageHeader, Spinner, Stat, Tabs, useToast } from '../../components/ui';
import { fmtDateTime, fmtNum } from '../../utils/format';

const ESTADO = {
  CREAR: { tone: 'emerald', label: '✓ Crear' },
  ACTUALIZAR: { tone: 'sky', label: '✓ Actualizar' },
  SIN_CAMBIOS: { tone: 'slate', label: 'Sin cambios' },
  COMBINADA: { tone: 'violet', label: 'Combinada' },
  ERROR: { tone: 'rose', label: '⚠ Error' },
};
const PAGE = 200;

/** Plantilla con el encabezado esperado (UTF-8 con BOM para que Excel respete los acentos). */
function downloadTemplate() {
  const csv = '﻿Código,Artículo,Categoría,Proveedor,Precio\nABC-001,ARTICULO DE EJEMPLO,CATEGORIA,PROVEEDOR,1234.50\n';
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: 'plantilla_articulos.csv' });
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Importación de artículos por CSV (solo complejos habilitados). Flujo: elegir archivo → analizar (no guarda)
 * → revisar resumen y detalle por fila → confirmar. La confirmación reenvía el mismo archivo y el servidor
 * recalcula todo dentro de una transacción.
 */
export default function ProductImport() {
  const cfg = useApi('/product-import/config');
  const history = useApi('/product-import/history');
  const toast = useToast();
  const inputRef = useRef(null);
  const [file, setFile] = useState(null);
  const [posId, setPosId] = useState('');
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(null); // 'preview' | 'confirm'
  const [err, setErr] = useState(null);
  const [tab, setTab] = useState('todas');
  const [limit, setLimit] = useState(PAGE);

  const form = (extra = {}) => {
    const fd = new FormData();
    fd.append('archivo', file);
    if (posId) fd.append('point_of_sale_id', posId);
    Object.entries(extra).forEach(([k, v]) => fd.append(k, v));
    return fd;
  };

  const analyze = async (e) => {
    e.preventDefault(); if (!file) return;
    setBusy('preview'); setErr(null); setPreview(null);
    try {
      const { data } = await api.post('/product-import/preview', form(), { timeout: 120000 });
      setPreview(data); setTab('todas'); setLimit(PAGE);
    } catch (e2) { setErr(e2); } finally { setBusy(null); }
  };

  const confirm = async () => {
    setBusy('confirm'); setErr(null);
    try {
      const { data } = await api.post('/product-import/confirm', form({ sha256: preview.sha256 }), { timeout: 300000 });
      const r = data.resumen;
      toast(`Importación aplicada: ${r.productos_crear} creados · ${r.productos_actualizar} actualizados${r.errores ? ` · ${r.errores} filas omitidas` : ''}`);
      setPreview(null); setFile(null);
      if (inputRef.current) inputRef.current.value = '';
      history.reload(); cfg.reload();
    } catch (e2) { setErr(e2); } finally { setBusy(null); }
  };

  const filas = preview?.filas;
  const counts = useMemo(() => {
    const c = { todas: filas?.length || 0, CREAR: 0, ACTUALIZAR: 0, warn: 0, ERROR: 0, SIN_CAMBIOS: 0 };
    filas?.forEach((f) => { c[f.estado] = (c[f.estado] || 0) + 1; if (f.obs.some((o) => o.tipo === 'warn')) c.warn++; });
    return c;
  }, [filas]);
  const shown = useMemo(() => (filas || []).filter((f) => tab === 'todas' || (tab === 'warn' ? f.obs.some((o) => o.tipo === 'warn') : f.estado === tab)), [filas, tab]);

  if (cfg.error?.status === 404) {
    return <Empty icon="alert" title="Función no disponible">La importación de artículos no está habilitada para este complejo.</Empty>;
  }
  if (cfg.loading && !cfg.data) return <Loading />;

  const destino = preview?.destino || cfg.data?.destino;
  const r = preview?.resumen;
  const nothingToDo = r && !r.productos_crear && !r.productos_actualizar;

  return (
    <>
      <PageHeader title="Importar artículos" subtitle="Carga masiva desde CSV: código, artículo, categoría, proveedor y precio de venta. No modifica stock ni costos."
        actions={<button type="button" className="btn-ghost" onClick={downloadTemplate}><Icon name="inbox" />Descargar plantilla</button>} />
      <ErrorBox error={cfg.error} />

      <form onSubmit={analyze} className="card space-y-4 p-5 sm:p-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Archivo CSV">
            <input ref={inputRef} type="file" accept=".csv,text/csv" required className="input file:mr-3 file:rounded-lg file:border-0 file:bg-white/10 file:px-3 file:py-1.5 file:text-sm file:text-white"
              onChange={(e) => { setFile(e.target.files?.[0] || null); setPreview(null); }} />
          </Field>
          <Field label="Precios para">
            <select className="input" value={posId} onChange={(e) => { setPosId(e.target.value); setPreview(null); }}>
              <option value="">Canal Minorista (por defecto)</option>
              {cfg.data?.puntos_venta.map((p) => <option key={p.id} value={p.id}>{p.nombre} · {p.canal || 'Minorista'}</option>)}
            </select>
          </Field>
        </div>
        <p className="text-xs text-slate-400">
          Columnas: <span className="num text-slate-300">Código, Artículo, Categoría, Proveedor, Precio</span> (separadas por coma o punto y coma; UTF-8).
          Máximo {cfg.data?.limites.max_mb} MB y {fmtNum(cfg.data?.limites.max_filas)} filas. Los precios son finales con IVA.
          {destino && (destino.lista_nueva
            ? <> Se creará la lista <b className="text-white">Lista Base</b> para cargar los precios.</>
            : <> Se cargan en la lista <b className="text-white">{destino.lista.nombre}</b>{destino.canal ? ` (canal ${destino.canal.nombre})` : ''}.</>)}
        </p>
        <ErrorBox error={err} />
        <button className="btn-primary btn-xl w-full sm:w-auto" disabled={!file || Boolean(busy)}>{busy === 'preview' ? <Spinner /> : 'Analizar archivo'}</button>
      </form>

      {r && (
        <section className="mt-8 space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Productos a crear" value={fmtNum(r.productos_crear)} accent="text-emerald-300" />
            <Stat label="Productos a actualizar" value={fmtNum(r.productos_actualizar)} accent="text-sky-300" hint={`${fmtNum(r.sin_cambios)} sin cambios`} />
            <Stat label="Categorías nuevas" value={fmtNum(r.categorias_crear)} />
            <Stat label="Proveedores nuevos" value={fmtNum(r.proveedores_crear)} hint="Quedan con CUIT pendiente" />
            <Stat label="Relaciones prod.-proveedor" value={fmtNum(r.relaciones_crear)} />
            <Stat label="Precios a cargar" value={fmtNum(r.precios_actualizar)} />
            <Stat label="Filas con advertencia" value={fmtNum(r.advertencias)} accent="text-amber-300" />
            <Stat label="Filas con error" value={fmtNum(r.errores)} accent={r.errores ? 'text-rose-300' : 'text-white'} hint={r.errores ? 'Se omitirán' : undefined} />
          </div>

          <div className="card flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-slate-300">
              <span className="num text-white">{preview.archivo}</span> · {fmtNum(r.filas)} filas.
              {r.errores > 0 && <span className="text-rose-300"> Las {fmtNum(r.errores)} filas con error no se importarán.</span>}
              {nothingToDo && <span className="text-amber-200"> No hay cambios para aplicar.</span>}
            </p>
            <div className="flex gap-2">
              <button type="button" className="btn-ghost" onClick={() => setPreview(null)} disabled={Boolean(busy)}>Descartar</button>
              <button type="button" className="btn-primary" onClick={confirm} disabled={Boolean(busy) || nothingToDo}>{busy === 'confirm' ? <Spinner /> : 'Confirmar importación'}</button>
            </div>
          </div>

          <Tabs value={tab} onChange={(k) => { setTab(k); setLimit(PAGE); }} tabs={[
            { key: 'todas', label: 'Todas', count: counts.todas },
            { key: 'CREAR', label: 'Crear', count: counts.CREAR },
            { key: 'ACTUALIZAR', label: 'Actualizar', count: counts.ACTUALIZAR },
            { key: 'warn', label: 'Advertencias', count: counts.warn },
            { key: 'ERROR', label: 'Errores', count: counts.ERROR },
            { key: 'SIN_CAMBIOS', label: 'Sin cambios', count: counts.SIN_CAMBIOS },
          ]} />
          {shown.length === 0 ? <Empty icon="check" title="Sin filas en esta vista" /> : (
            <div className="table-wrap">
              <table className="tbl">
                <thead><tr><th>Fila</th><th>SKU</th><th>Artículo</th><th>Resultado</th><th>Observaciones</th></tr></thead>
                <tbody>
                  {shown.slice(0, limit).map((f) => (
                    <tr key={f.fila}>
                      <td className="num text-slate-400">{f.fila}</td>
                      <td className="num whitespace-nowrap text-white">{f.sku || '—'}</td>
                      <td className="min-w-[14rem]">{f.articulo || '—'}</td>
                      <td><Badge tone={ESTADO[f.estado].tone}>{ESTADO[f.estado].label}</Badge></td>
                      <td className="min-w-[16rem]">
                        <ul className="space-y-0.5 text-xs">
                          {f.obs.map((o, i) => (
                            <li key={i} className={o.tipo === 'error' ? 'text-rose-300' : o.tipo === 'warn' ? 'text-amber-200' : 'text-slate-400'}>
                              {o.tipo === 'ok' ? '✓' : '⚠'} {o.msg}
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {shown.length > limit && (
            <button type="button" className="btn-ghost w-full" onClick={() => setLimit((l) => l + PAGE)}>Mostrar {Math.min(PAGE, shown.length - limit)} filas más ({fmtNum(shown.length - limit)} restantes)</button>
          )}
        </section>
      )}

      <h2 className="mb-3 mt-10 font-semibold text-white">Últimas importaciones</h2>
      {history.data?.length === 0 ? <Empty icon="inbox" title="Todavía no hay importaciones" /> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Fecha</th><th>Archivo</th><th>Usuario</th><th className="text-right">Filas</th><th className="text-right">Creados</th><th className="text-right">Actualizados</th><th className="text-right">Errores</th><th>Lista</th></tr></thead>
            <tbody>
              {history.data?.map((h) => (
                <tr key={h.id}>
                  <td className="whitespace-nowrap text-slate-400">{fmtDateTime(h.created_at)}</td>
                  <td className="num text-white">{h.archivo}</td>
                  <td>{h.usuario}</td>
                  <td className="num text-right">{fmtNum(h.filas)}</td>
                  <td className="num text-right">{fmtNum(h.creados)}</td>
                  <td className="num text-right">{fmtNum(h.actualizados)}</td>
                  <td className={`num text-right ${h.errores ? 'text-rose-300' : ''}`}>{fmtNum(h.errores)}</td>
                  <td className="text-slate-400">{h.lista || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
