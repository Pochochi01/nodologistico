import { useState } from 'react';
import { api } from '../../services/api';
import Icon from '../../components/Icon';
import { Badge, ErrorBox, Modal, Spinner } from '../../components/ui';

/**
 * Shared pieces of the operational control module (dashboard + PV detail).
 * Server: server/src/services/controls.js (figures) and controlReports.js (reports).
 */

/** Review state of a PV (= result of its latest review). */
export const REVISION = {
  SIN_CONTROL: { label: 'Pendiente', tone: 'amber', hint: 'Sin revisiones registradas' },
  PENDIENTE_REVISION: { label: 'Revisado', tone: 'sky', hint: 'Revisado, pendiente de resolución' },
  OBSERVADO: { label: 'Observado', tone: 'amber', hint: 'Con observaciones a resolver' },
  RECHAZADO: { label: 'Rechazado', tone: 'rose', hint: 'Rendición rechazada' },
  APROBADO: { label: 'Aprobado', tone: 'emerald', hint: 'Rendición aprobada' },
};
/** Result options of a new review (server enum). */
export const RESULTADOS = [
  { key: 'APROBADO', label: 'Aprobado', tone: 'emerald' },
  { key: 'OBSERVADO', label: 'Observado', tone: 'amber' },
  { key: 'RECHAZADO', label: 'Rechazado', tone: 'rose' },
  { key: 'PENDIENTE_REVISION', label: 'Pendiente de revisión', tone: 'sky' },
];
export const RESULTADO_LABEL = Object.fromEntries(RESULTADOS.map((r) => [r.key, r]));
/** State of a CASH SESSION (the unit of control) = latest review of that session. */
export const SESSION_STATE = {
  PENDIENTE: { label: 'Pendiente', tone: 'amber' },
  PENDIENTE_REVISION: { label: 'En revisión', tone: 'sky' },
  APROBADO: { label: 'Aprobada', tone: 'emerald' },
  OBSERVADO: { label: 'Observada', tone: 'amber' },
  RECHAZADO: { label: 'Rechazada', tone: 'rose' },
  ABIERTA: { label: 'Abierta (activa)', tone: 'sky' },
};
export const SessionBadge = ({ estado, parcial = false }) => (
  <Badge tone={SESSION_STATE[estado]?.tone}>{SESSION_STATE[estado]?.label || estado}{parcial ? ' · arqueo parcial' : ''}</Badge>
);

/**
 * TEMPORARY debugging of the cash session selection / review. Enable in the browser console with
 *   localStorage.setItem('nl_debug_control', '1')   (and remove it to disable). Server side: DEBUG_CONTROL=1.
 */
export function debugControl(msg, data) {
  let on = false;
  try { on = localStorage.getItem('nl_debug_control') === '1'; } catch { /* storage blocked */ }
  // eslint-disable-next-line no-console
  if (on) console.debug(`[control] ${msg}`, data);
}
export const RENDICION = { PENDIENTE: { label: 'Pendiente de rendir', tone: 'amber' }, AL_DIA: { label: 'Al día', tone: 'emerald' } };
/** Traffic light: green = no differences, yellow = pending review, red = differences detected. */
export const SEMAFORO = {
  verde: { dot: 'bg-emerald-400', label: 'Sin diferencias', ring: 'ring-emerald-400/30' },
  amarillo: { dot: 'bg-amber-400', label: 'Pendiente de revisión', ring: 'ring-amber-400/30' },
  rojo: { dot: 'bg-rose-500', label: 'Diferencias detectadas', ring: 'ring-rose-500/30' },
};
export const ALERT_TONE = { alta: 'text-rose-300 bg-rose-500/10', media: 'text-amber-200 bg-amber-400/10', baja: 'text-slate-300 bg-white/[0.04]' };

export const RevisionBadge = ({ estado }) => <Badge tone={REVISION[estado]?.tone}>{REVISION[estado]?.label || estado}</Badge>;
export const Light = ({ value, withLabel = false }) => (
  <span className="inline-flex items-center gap-2" title={SEMAFORO[value]?.label}>
    <span className={`h-2.5 w-2.5 shrink-0 rounded-full ring-4 ${SEMAFORO[value]?.dot} ${SEMAFORO[value]?.ring}`} />
    {withLabel ? <span className="text-xs text-slate-300">{SEMAFORO[value]?.label}</span> : <span className="sr-only">{SEMAFORO[value]?.label}</span>}
  </span>
);

const REPORTES = [
  { key: 'cajas', label: 'Cajas (una fila por sesión)' },
  { key: 'rendiciones', label: 'Revisiones por período' },
  { key: 'diferencias-stock', label: 'Diferencias de stock' },
  { key: 'diferencias-monetarias', label: 'Diferencias monetarias' },
  { key: 'pendientes', label: 'Rendiciones pendientes' },
  { key: 'historial', label: 'Historial de auditorías' },
];
const FORMATS = [['pdf', 'PDF'], ['xlsx', 'Excel'], ['csv', 'CSV']];

/** Downloads a server file (authenticated request → blob → link). */
export async function downloadFile(url, params, fallbackName) {
  const res = await api.get(url, { params, responseType: 'blob', timeout: 120000 });
  const name = /filename="([^"]+)"/.exec(res.headers['content-disposition'] || '')?.[1] || fallbackName;
  const href = URL.createObjectURL(res.data);
  const a = Object.assign(document.createElement('a'), { href, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** "Reportes" button: report × format, with the current filters (period and optionally one PV). */
export function ReportsButton({ params }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const get = async (tipo, format) => {
    setBusy(`${tipo}.${format}`); setErr(null);
    try { await downloadFile(`/controls/reports/${tipo}`, { ...params, format }, `${tipo}.${format}`); } catch (e) { setErr(e); } finally { setBusy(null); }
  };
  return (
    <>
      <button type="button" className="btn-ghost" onClick={() => setOpen(true)}><Icon name="inbox" />Reportes</button>
      {open && (
        <Modal open onClose={() => setOpen(false)} title="Reportes" subtitle={`Período ${params.desde || ''} a ${params.hasta || ''}${params.point_of_sale_id ? ' · punto de venta seleccionado' : ' · todos los puntos de venta'}`}>
          <ul className="space-y-2">
            {REPORTES.map((r) => (
              <li key={r.key} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/[0.03] px-3 py-2">
                <span className="text-sm text-white">{r.label}{r.key === 'historial' && <span className="block text-xs text-slate-500">Completo, sin límite de fechas</span>}</span>
                <span className="flex gap-1.5">
                  {FORMATS.map(([f, l]) => (
                    <button key={f} type="button" className="btn-ghost h-9 min-h-0 px-3 text-xs" disabled={Boolean(busy)} onClick={() => get(r.key, f)}>
                      {busy === `${r.key}.${f}` ? <Spinner className="h-4 w-4" /> : l}
                    </button>
                  ))}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-3"><ErrorBox error={err} /></div>
        </Modal>
      )}
    </>
  );
}

/** Client-side CSV of what is on screen (sales / movements tabs). Same format as the server: BOM + ";". */
export function exportCsv(name, columns, rows) {
  const q = (v) => {
    if (v === null || v === undefined) return '';
    let s = typeof v === 'number' ? String(v).replace('.', ',') : String(v);
    if (typeof v !== 'number' && /^[=+\-@]/.test(s)) s = `'${s}`;
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const text = [columns.map((c) => q(c.label)).join(';'), ...rows.map((r) => columns.map((c) => q(typeof c.value === 'function' ? c.value(r) : r[c.key])).join(';'))].join('\r\n');
  const href = URL.createObjectURL(new Blob([`﻿${text}\r\n`], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href, download: `${name}.csv` });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** Default period: last 30 days (same as the server). */
export function defaultPeriod() {
  const iso = (d) => d.toLocaleDateString('sv-SE');
  const now = new Date();
  return { desde: iso(new Date(now.getTime() - 29 * 86400000)), hasta: iso(now) };
}
