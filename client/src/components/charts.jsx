import { useId, useMemo, useRef, useState } from 'react';
import { fmtNum } from '../utils/format';

/**
 * Gráficos SVG livianos (sin dependencias) según la guía dataviz del proyecto:
 *  - Paleta categórica validada para el modo oscuro sobre #0a0f1e (slots 1-3, ver tailwind `viz`), orden fijo.
 *  - Marcas finas, extremos de datos redondeados 4px anclados a la base, separación de 2px entre segmentos.
 *  - Leyenda siempre con ≥2 series; tooltip al pasar el mouse/dedo; vista de tabla accesible.
 *  - Texto siempre en tintas de texto, nunca en el color de la serie.
 */
export const SERIES = ['#3987e5', '#d95926', '#199e70']; // azul, naranja, aqua (validados: CVD ΔE 9.4, normal 26.5, contraste ≥3:1)
export const CRITICAL = '#e66767';

/** Contenedor común: título, leyenda, alternar gráfico/tabla. */
export function ChartCard({ title, subtitle, legend, table, children, className = '' }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <section className={`card p-5 ${className}`}>
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold text-white">{title}</h3>
          {subtitle && <p className="text-xs text-slate-500">{subtitle}</p>}
        </div>
        {table && (
          <button type="button" onClick={() => setAsTable((v) => !v)} className="rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-white/5 hover:text-slate-200"
            aria-pressed={asTable}>{asTable ? 'Ver gráfico' : 'Ver tabla'}</button>
        )}
      </header>
      {legend && legend.length > 1 && !asTable && (
        <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-300" aria-label="Leyenda">
          {legend.map((l) => (
            <li key={l.label} className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: l.color }} />{l.label}</li>
          ))}
        </ul>
      )}
      {asTable ? <DataTable {...table} /> : children}
    </section>
  );
}

function DataTable({ columns, rows }) {
  return (
    <div className="max-h-72 overflow-auto">
      <table className="w-full text-left text-sm">
        <thead><tr>{columns.map((c) => <th key={c.key} className={`pb-2 text-xs font-medium uppercase tracking-wider text-slate-500 ${c.num ? 'text-right' : ''}`}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-white/[0.05]">
              {columns.map((c) => <td key={c.key} className={`py-1.5 ${c.num ? 'num text-right text-slate-200' : 'text-slate-300'}`}>{c.num ? fmtNum(r[c.key]) : r[c.key]}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Tooltip flotante posicionado dentro del contenedor del gráfico. */
function Tooltip({ tip }) {
  if (!tip) return null;
  return (
    <div className="pointer-events-none absolute z-10 min-w-[8rem] -translate-x-1/2 -translate-y-full rounded-xl border border-white/10 bg-ink-800/95 px-3 py-2 text-xs shadow-xl backdrop-blur"
      style={{ left: tip.x, top: tip.y - 8 }} role="status">
      <p className="mb-1 font-medium text-white">{tip.title}</p>
      {tip.rows.map((r) => (
        <p key={r.label} className="flex items-center justify-between gap-4 text-slate-300">
          <span className="flex items-center gap-1.5">{r.color && <span className="h-2 w-2 rounded-sm" style={{ background: r.color }} />}{r.label}</span>
          <span className="num text-slate-100">{fmtNum(r.value)}</span>
        </p>
      ))}
    </div>
  );
}

/** Ruta de barra con extremo de datos redondeado (4px) y base recta, horizontal o vertical. */
function barPath(x, y, w, h, r, horizontal) {
  r = Math.max(0, Math.min(r, horizontal ? h / 2 : w / 2, horizontal ? w : h));
  if (w <= 0 || h <= 0) return '';
  return horizontal
    ? `M${x},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h - r} Q${x + w},${y + h} ${x + w - r},${y + h} H${x} Z`
    : `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

/**
 * Barras horizontales apiladas (o simples con una serie). data: [{ label, values: { key: n } }]
 * series: [{ key, label, color }]. Una fila por categoría, ancho relativo al máximo total.
 */
export function StackedBars({ data, series, unit = '' }) {
  const ref = useRef(null);
  const [tip, setTip] = useState(null);
  const max = Math.max(1, ...data.map((d) => series.reduce((a, s) => a + (d.values[s.key] || 0), 0)));
  return (
    <div ref={ref} className="relative space-y-2.5" onPointerLeave={() => setTip(null)} role="img" aria-label="Gráfico de barras">
      {data.map((d) => {
        const total = series.reduce((a, s) => a + (d.values[s.key] || 0), 0);
        const segs = series.filter((s) => (d.values[s.key] || 0) > 0);
        return (
          <div key={d.label} className="grid grid-cols-[minmax(5rem,9rem)_1fr_auto] items-center gap-3 py-0.5"
            onPointerMove={(e) => {
              const box = ref.current.getBoundingClientRect();
              setTip({ x: e.clientX - box.left, y: e.currentTarget.offsetTop, title: d.label, rows: series.map((s) => ({ label: s.label, value: d.values[s.key] || 0, color: s.color })) });
            }}>
            <span className="truncate text-xs text-slate-300">{d.label}</span>
            <div className="flex h-5 gap-[2px]" style={{ width: `${(total / max) * 100}%` }}>
              {segs.map((s, i) => (
                <span key={s.key} className={i === segs.length - 1 ? 'rounded-r' : ''}
                  style={{ background: s.color, flexGrow: d.values[s.key], flexBasis: 0, minWidth: 2 }} />
              ))}
            </div>
            <span className="num text-xs text-slate-400">{fmtNum(total)}{unit}</span>
          </div>
        );
      })}
      <Tooltip tip={tip} />
    </div>
  );
}

/** Columnas verticales de una serie con eje de valores recesivo. data: [{ label, value, color? }] */
export function Columns({ data, height = 180, color = SERIES[0], valueLabel = 'Unidades' }) {
  const ref = useRef(null);
  const [tip, setTip] = useState(null);
  const max = Math.max(1, ...data.map((d) => d.value));
  const ticks = niceTicks(max);
  const W = 600; const H = height; const padB = 22; const padL = 36;
  const bw = (W - padL) / data.length;
  return (
    <div ref={ref} className="relative" onPointerLeave={() => setTip(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Gráfico de columnas">
        {ticks.map((t) => {
          const y = H - padB - (t / ticks.at(-1)) * (H - padB - 14);
          return (
            <g key={t}>
              <line x1={padL} x2={W} y1={y} y2={y} stroke="rgba(255,255,255,0.06)" />
              <text x={padL - 6} y={y + 4} textAnchor="end" className="num fill-slate-500 text-[10px]">{fmtNum(t)}</text>
            </g>
          );
        })}
        {data.map((d, i) => {
          const h = (d.value / ticks.at(-1)) * (H - padB - 14);
          const w = Math.max(2, Math.min(28, bw * 0.55)); // marca fina: ≤55% del slot, máx. 28
          const x = padL + i * bw + (bw - w) / 2;
          return (
            <g key={d.label}
              onPointerMove={(e) => {
                const box = ref.current.getBoundingClientRect();
                setTip({ x: e.clientX - box.left, y: (H - padB - h) * (box.width / W), title: d.label, rows: [{ label: valueLabel, value: d.value, color: d.color || color }] });
              }}>
              <rect x={padL + i * bw} y="0" width={bw} height={H - padB} fill="transparent" />
              <path d={barPath(x, H - padB - h, w, h, 4, false)} fill={d.color || color} />
              <text x={x + w / 2} y={H - 6} textAnchor="middle" className="fill-slate-400 text-[10px]">{d.short || d.label}</text>
            </g>
          );
        })}
      </svg>
      <Tooltip tip={tip} />
    </div>
  );
}

/** Líneas de 2px con marcadores de 8px, cruz vertical y tooltip conjunto. series: [{ key, label, color }] */
export function Lines({ data, series, xKey, xFormat = (v) => v, height = 200 }) {
  const ref = useRef(null);
  const clip = useId();
  const [hover, setHover] = useState(null);
  const W = 600; const H = height; const padB = 22; const padL = 36; const padR = 14;
  const max = Math.max(1, ...data.flatMap((d) => series.map((s) => d[s.key])));
  const ticks = niceTicks(max);
  const top = ticks.at(-1);
  const x = (i) => padL + (data.length === 1 ? 0 : (i / (data.length - 1)) * (W - padL - padR));
  const y = (v) => H - padB - (v / top) * (H - padB - 14);
  const paths = useMemo(() => series.map((s) => data.map((d, i) => `${i ? 'L' : 'M'}${x(i)},${y(d[s.key])}`).join(' ')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, series, top]);

  const onMove = (e) => {
    const box = ref.current.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const i = Math.max(0, Math.min(data.length - 1, Math.round(((px - padL) / (W - padL - padR)) * (data.length - 1))));
    setHover({ i, left: (x(i) / W) * box.width });
  };

  return (
    <div ref={ref} className="relative touch-pan-y" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Gráfico de líneas">
        <clipPath id={clip}><rect x={padL} y="0" width={W - padL} height={H - padB + 6} /></clipPath>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} stroke="rgba(255,255,255,0.06)" />
            <text x={padL - 6} y={y(t) + 4} textAnchor="end" className="num fill-slate-500 text-[10px]">{fmtNum(t)}</text>
          </g>
        ))}
        {data.map((d, i) => (i % Math.ceil(data.length / 7) === 0 || i === data.length - 1) && (
          <text key={i} x={x(i)} y={H - 6} textAnchor="middle" className="fill-slate-400 text-[10px]">{xFormat(d[xKey])}</text>
        ))}
        {hover && <line x1={x(hover.i)} x2={x(hover.i)} y1="4" y2={H - padB} stroke="rgba(255,255,255,0.25)" strokeDasharray="3 3" />}
        <g clipPath={`url(#${clip})`}>
          {series.map((s, si) => <path key={s.key} d={paths[si]} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />)}
          {hover && series.map((s) => (
            <circle key={s.key} cx={x(hover.i)} cy={y(data[hover.i][s.key])} r="4" fill={s.color} stroke="#0a0f1e" strokeWidth="2" />
          ))}
        </g>
      </svg>
      {hover && (
        <Tooltip tip={{ x: hover.left, y: 12, title: xFormat(data[hover.i][xKey], true),
          rows: series.map((s) => ({ label: s.label, value: data[hover.i][s.key], color: s.color })) }} />
      )}
    </div>
  );
}

/** Divisiones "redondas" del eje (1-2-5 × 10^n), 3-5 líneas. */
function niceTicks(max) {
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw || 1));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw) || pow * 10;
  const out = [];
  for (let v = 0; v <= max + step * 0.001; v += step) out.push(v);
  if (out.at(-1) < max) out.push(out.at(-1) + step);
  return out;
}
