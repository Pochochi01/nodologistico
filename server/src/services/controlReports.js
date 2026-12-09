import PDFDocument from 'pdfkit';
import { HttpError } from '../utils/http.js';
import { fmtMoneyPlain } from '../utils/money.js';
import { csvBuffer, xlsxBuffer } from '../utils/xlsx.js';
import { CLOSING_LABELS } from './cashSession.js';
import { controlHistory, filterRows, listSessions, posMetrics } from './controls.js';

/**
 * Exportable reports of the operational control: PDF (pdfkit), Excel (.xlsx) and CSV.
 * The rows come from the same functions as the screens (services/controls.js): figures always match.
 */
const RES = { APROBADO: 'Aprobado', OBSERVADO: 'Observado', RECHAZADO: 'Rechazado', PENDIENTE_REVISION: 'Pendiente de revisión', SIN_CONTROL: 'Sin control', PENDIENTE: 'Pendiente', ABIERTA: 'Abierta' };
const si = (b) => (b ? 'Sí' : 'No');

export const REPORTS = {
  rendiciones: {
    title: 'Rendiciones por período',
    columns: [
      { key: 'fecha', label: 'Fecha revisión', width: 18 }, { key: 'pv', label: 'Punto de venta', width: 22 }, { key: 'caja', label: 'Caja', width: 26 },
      { key: 'administrador', label: 'Administrador' }, { key: 'resultado', label: 'Resultado', width: 16 },
      { key: 'ventas', label: 'Ventas', type: 'number', width: 9 }, { key: 'ventas_total', label: 'Importe vendido', type: 'number' },
      { key: 'gastos', label: 'Gastos', type: 'number' },
      { key: 'esperada', label: 'Recaudación esperada', type: 'number' }, { key: 'informada', label: 'Recaudación informada', type: 'number' },
      { key: 'dif_monto', label: 'Dif. monetaria', type: 'number' }, { key: 'dif_stock', label: 'Dif. stock', type: 'number', width: 10 },
      { key: 'observaciones', label: 'Observaciones', width: 40 },
    ],
    money: ['ventas_total', 'gastos', 'esperada', 'informada', 'dif_monto'],
    async rows(db, complexId, f) {
      return (await controlHistory(db, complexId, { posId: f.posId, desde: f.desde, hasta: f.hasta })).map(ctrlRow);
    },
  },
  cajas: {
    title: 'Cajas (una fila por sesión)',
    columns: [
      { key: 'caja', label: 'Caja', width: 14 }, { key: 'pv', label: 'Punto de venta', width: 16 }, { key: 'apertura', label: 'Apertura', width: 13 },
      { key: 'cierre', label: 'Cierre', width: 13 }, { key: 'ventas', label: 'Ventas', type: 'number' },
      { key: 'saldo_inicial', label: 'Saldo inicial', type: 'number' }, { key: 'ventas_efectivo', label: 'Ventas efectivo', type: 'number' },
      { key: 'ingresos', label: 'Ingresos', type: 'number' }, { key: 'gastos', label: 'Gastos', type: 'number' }, { key: 'retiros', label: 'Retiros', type: 'number' },
      { key: 'esperado', label: 'Saldo esperado', type: 'number' }, { key: 'contado', label: 'Saldo contado', type: 'number' },
      { key: 'diferencia', label: 'Diferencia', type: 'number' }, { key: 'cierre_estado', label: 'Estado de cierre', width: 13 },
      { key: 'estado', label: 'Revisión', width: 12 }, { key: 'revisor', label: 'Revisor', width: 12 },
    ],
    money: ['ventas', 'saldo_inicial', 'ventas_efectivo', 'ingresos', 'gastos', 'retiros', 'esperado', 'contado', 'diferencia'],
    async rows(db, complexId, f) {
      return (await listSessions(db, complexId, { desde: f.desde, hasta: f.hasta, posId: f.posId })).map((c) => ({
        caja: `${c.caja} #${c.id}`, pv: `${c.pos_codigo} · ${c.punto_venta}`, apertura: c.abierta_at, cierre: c.cerrada_at || 'Abierta',
        ventas: c.ventas_total, saldo_inicial: c.monto_inicial, ventas_efectivo: c.cobrado_efectivo, ingresos: c.ingresos_total,
        gastos: c.gastos_total, retiros: c.retiros_total, esperado: c.efectivo_esperado, contado: c.efectivo_declarado,
        diferencia: c.diferencia, cierre_estado: CLOSING_LABELS[c.estado_cierre] || 'Caja abierta',
        estado: RES[c.estado] || c.estado, revisor: c.revisor || '',
      }));
    },
  },
  'diferencias-stock': {
    title: 'Diferencias de stock (conteos físicos)',
    columns: [
      { key: 'fecha', label: 'Fecha revisión', width: 18 }, { key: 'pv', label: 'Punto de venta', width: 26 }, { key: 'sku', label: 'Código', width: 14 },
      { key: 'producto', label: 'Producto', width: 32 }, { key: 'teorico', label: 'Stock teórico', type: 'number' },
      { key: 'fisico', label: 'Stock físico', type: 'number' }, { key: 'diferencia', label: 'Diferencia', type: 'number' }, { key: 'administrador', label: 'Administrador' },
    ],
    async rows(db, complexId, f) {
      const ctrls = await controlHistory(db, complexId, { posId: f.posId, desde: f.desde, hasta: f.hasta });
      return ctrls.flatMap((c) => c.items.filter((i) => i.diferencia !== 0).map((i) => ({
        fecha: c.fecha_revision, pv: `${c.pos_codigo} · ${c.punto_venta}`, sku: i.sku, producto: i.nombre_producto,
        teorico: i.stock_teorico, fisico: i.stock_fisico, diferencia: i.diferencia, administrador: c.administrador,
      })));
    },
  },
  'diferencias-monetarias': {
    title: 'Diferencias monetarias',
    columns: [
      { key: 'fecha', label: 'Fecha', width: 18 }, { key: 'origen', label: 'Origen', width: 16 }, { key: 'pv', label: 'Punto de venta', width: 26 },
      { key: 'detalle', label: 'Detalle', width: 24 }, { key: 'usuario', label: 'Usuario' },
      { key: 'saldo_inicial', label: 'Saldo inicial', type: 'number' },
      { key: 'esperado', label: 'Esperado', type: 'number' }, { key: 'informado', label: 'Contado / informado', type: 'number' }, { key: 'diferencia', label: 'Diferencia', type: 'number' },
      { key: 'cierre_estado', label: 'Estado de cierre', width: 16 },
    ],
    money: ['saldo_inicial', 'esperado', 'informado', 'diferencia'],
    async rows(db, complexId, f) {
      // Each closed session on its own (services/cashSession.js: expected already discounts its expenses)
      const cash = (await listSessions(db, complexId, { desde: f.desde, hasta: f.hasta, posId: f.posId, soloCerradas: true }))
        .filter((c) => Math.abs(c.diferencia) >= 0.01)
        .map((c) => ({ fecha: c.cerrada_at, codigo: c.pos_codigo, nombre: c.punto_venta, caja: `${c.caja} #${c.id}`, usuario: c.cerrada_por,
          efectivo_esperado: c.efectivo_esperado, efectivo_declarado: c.efectivo_declarado, diferencia: c.diferencia, saldo_inicial: c.monto_inicial, estado_cierre: c.estado_cierre }));
      const ctrls = (await controlHistory(db, complexId, { posId: f.posId, desde: f.desde, hasta: f.hasta })).filter((c) => Math.abs(c.diferencia_monto) >= 0.01);
      return [
        ...cash.map((c) => ({ fecha: c.fecha, origen: 'Cierre de caja', pv: `${c.codigo} · ${c.nombre}`, detalle: c.caja, usuario: c.usuario,
          saldo_inicial: c.saldo_inicial, esperado: c.efectivo_esperado, informado: c.efectivo_declarado, diferencia: c.diferencia,
          cierre_estado: CLOSING_LABELS[c.estado_cierre] || '' })),
        ...ctrls.map((c) => ({ fecha: c.fecha_revision, origen: 'Revisión', pv: `${c.pos_codigo} · ${c.punto_venta}`, detalle: `${c.periodo_desde} a ${c.periodo_hasta}`,
          usuario: c.administrador, saldo_inicial: null, esperado: c.recaudacion_esperada, informado: c.recaudacion_informada, diferencia: c.diferencia_monto,
          cierre_estado: '' })),
      ].sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
    },
  },
  pendientes: {
    title: 'Rendiciones pendientes',
    columns: [
      { key: 'pv', label: 'Punto de venta', width: 26 }, { key: 'responsables', label: 'Responsable', width: 24 },
      { key: 'ventas', label: 'Ventas sin rendir', type: 'number' }, { key: 'importe', label: 'Importe pendiente', type: 'number' },
      { key: 'unidades', label: 'Unidades pendientes', type: 'number' }, { key: 'ultimo_aprobado', label: 'Rendido hasta', width: 14 },
      { key: 'estado', label: 'Última revisión', width: 20 }, { key: 'dias', label: 'Días sin revisión', type: 'number' },
    ],
    money: ['importe'],
    async rows(db, complexId, f) {
      const rows = filterRows(await posMetrics(db, complexId, { desde: f.desde, hasta: f.hasta, posId: f.posId }), { estado_rendicion: 'PENDIENTE' });
      return rows.map((r) => ({ pv: `${r.codigo} · ${r.nombre}`, responsables: r.responsables || '—', ventas: r.pendiente_ventas, importe: r.pendiente_importe,
        unidades: r.pendiente_unidades, ultimo_aprobado: r.ultimo_aprobado || 'Nunca', estado: RES[r.estado_revision], dias: r.dias_sin_revision }));
    },
  },
  historial: {
    title: 'Historial de auditorías (revisiones)',
    columns: [
      { key: 'fecha', label: 'Fecha y hora', width: 18 }, { key: 'pv', label: 'Punto de venta', width: 22 }, { key: 'caja', label: 'Caja', width: 24 },
      { key: 'administrador', label: 'Administrador' }, { key: 'resultado', label: 'Estado', width: 16 }, { key: 'checks', label: 'Controles', width: 34 },
      { key: 'dif_monto', label: 'Dif. monetaria', type: 'number' }, { key: 'dif_stock', label: 'Dif. stock', type: 'number', width: 10 },
      { key: 'observaciones', label: 'Observaciones', width: 40 },
    ],
    money: ['dif_monto'],
    async rows(db, complexId, f) {
      // Whole history (not limited by the period), oldest first
      return (await controlHistory(db, complexId, { posId: f.posId })).reverse().map(ctrlRow);
    },
  },
};

function ctrlRow(c) {
  return {
    fecha: c.fecha_revision, pv: `${c.pos_codigo} · ${c.punto_venta}`, administrador: c.administrador, periodo: `${c.periodo_desde} a ${c.periodo_hasta}`,
    caja: c.cash_session_id ? `${c.caja} #${c.cash_session_id}` : `Período ${c.periodo_desde} a ${c.periodo_hasta}`, gastos: c.total_gastos,
    resultado: RES[c.resultado], ventas: c.ventas_cantidad, ventas_total: c.ventas_total, esperada: c.recaudacion_esperada, informada: c.recaudacion_informada,
    dif_monto: c.diferencia_monto, dif_stock: c.diferencia_stock, observaciones: c.observaciones || '',
    checks: `Venta/stock ${si(c.coincide_venta_stock)} · Venta/dinero ${si(c.coincide_venta_dinero)} · Sobrante ${si(c.coincide_sobrante)}${c.diferencias_detectadas ? ' · CON DIFERENCIAS' : ''}`,
  };
}

/** Sends the report in the requested format. */
export async function sendReport(res, db, { tipo, format, complexId, complexName, user, filters }) {
  const def = REPORTS[tipo];
  if (!def) throw new HttpError(404, 'Reporte inexistente');
  if (!['pdf', 'xlsx', 'csv'].includes(format)) throw new HttpError(400, 'Formato inválido (pdf, xlsx o csv)');
  const rows = await def.rows(db, complexId, filters);
  const base = `${tipo}_${filters.desde}_${filters.hasta}`;
  if (format === 'csv') return sendFile(res, csvBuffer({ columns: def.columns, rows }), 'text/csv; charset=utf-8', `${base}.csv`);
  if (format === 'xlsx') {
    return sendFile(res, xlsxBuffer({ sheet: def.title, columns: def.columns, rows }),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${base}.xlsx`);
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${base}.pdf"`);
  pdfTable(res, { def, rows, complexName, user, filters, tipo });
}

function sendFile(res, buf, type, name) {
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Content-Length', buf.length);
  res.end(buf);
}

/** A4 landscape table with header, repeated column titles, zebra rows and page numbers. */
function pdfTable(res, { def, rows, complexName, user, filters, tipo }) {
  const M = 32;
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: M, bufferPages: true, info: { Title: def.title, Author: complexName } });
  doc.pipe(res);
  const W = doc.page.width - 2 * M;
  const totalW = def.columns.reduce((a, c) => a + (c.width || (c.type === 'number' ? 14 : 24)), 0);
  const cols = def.columns.map((c) => ({ ...c, w: ((c.width || (c.type === 'number' ? 14 : 24)) / totalW) * W }));
  const fmt = (c, v) => {
    if (v === null || v === undefined || v === '') return '—';
    if (def.money?.includes(c.key)) return fmtMoneyPlain(v);
    return String(v);
  };

  doc.font('Helvetica-Bold').fontSize(15).fillColor('#0f172a').text(def.title);
  const periodo = tipo === 'historial' ? 'Historial completo' : `Período: ${filters.desde} a ${filters.hasta}`;
  doc.font('Helvetica').fontSize(9).fillColor('#475569')
    .text(`${complexName} · ${periodo}${filters.posName ? ` · ${filters.posName}` : ' · Todos los puntos de venta'}`)
    .text(`Generado por ${user} el ${new Date().toLocaleString('es-AR')} · ${rows.length} registro${rows.length === 1 ? '' : 's'}`);
  doc.moveDown(0.6);

  const header = () => {
    const y = doc.y;
    doc.rect(M, y, W, 18).fill('#0f172a');
    let x = M;
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#ffffff');
    for (const c of cols) { doc.text(c.label, x + 3, y + 5, { width: c.w - 6, align: c.type === 'number' ? 'right' : 'left', lineBreak: false, ellipsis: true }); x += c.w; }
    doc.y = y + 18;
  };
  header();
  doc.font('Helvetica').fontSize(7.5);
  if (!rows.length) doc.fillColor('#64748b').text('Sin registros para el filtro seleccionado.', M, doc.y + 8);
  rows.forEach((r, i) => {
    const h = Math.max(16, ...cols.map((c) => doc.heightOfString(fmt(c, r[c.key]), { width: c.w - 6 }) + 6));
    if (doc.y + h > doc.page.height - M - 14) { doc.addPage(); header(); doc.font('Helvetica').fontSize(7.5); }
    const y = doc.y;
    if (i % 2) doc.rect(M, y, W, h).fill('#f1f5f9');
    let x = M;
    for (const c of cols) {
      const v = r[c.key];
      const neg = c.type === 'number' && Number(v) < 0;
      doc.fillColor(neg ? '#be123c' : '#0f172a').text(fmt(c, v), x + 3, y + 3, { width: c.w - 6, align: c.type === 'number' ? 'right' : 'left' });
      x += c.w;
    }
    doc.y = y + h;
  });

  const range = doc.bufferedPageRange();
  for (let p = range.start; p < range.start + range.count; p++) {
    doc.switchToPage(p);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // writing inside the bottom margin would otherwise add a blank page
    doc.font('Helvetica').fontSize(7).fillColor('#94a3b8')
      .text(`NodoLogístico · Control operativo · Página ${p + 1} de ${range.count}`, M, doc.page.height - M + 8, { width: W, align: 'right', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
  doc.end();
}
