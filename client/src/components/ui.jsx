import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import Icon from './Icon';
import { ESTADOS, TRANSFER_ESTADOS } from '../utils/format';

const TONES = {
  amber: 'bg-amber-400/10 text-amber-300 ring-amber-400/20',
  sky: 'bg-sky-400/10 text-sky-300 ring-sky-400/20',
  violet: 'bg-violet-400/10 text-violet-300 ring-violet-400/20',
  emerald: 'bg-emerald-400/10 text-emerald-300 ring-emerald-400/20',
  rose: 'bg-rose-400/10 text-rose-300 ring-rose-400/20',
  slate: 'bg-white/5 text-slate-300 ring-white/10',
  brand: 'bg-brand-400/10 text-brand-300 ring-brand-400/20',
};

export function Badge({ tone = 'slate', children, className = '' }) {
  return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${TONES[tone]} ${className}`}>{children}</span>;
}

export const StatusBadge = ({ estado, map = ESTADOS }) => <Badge tone={map[estado]?.tone}>{map[estado]?.label || estado}</Badge>;
export const TransferBadge = ({ estado }) => <StatusBadge estado={estado} map={TRANSFER_ESTADOS} />;

/** Indicador de conexión en tiempo real (reutilizado en pedidos, picking y transferencias). */
export const LiveBadge = ({ live }) => (
  <Badge tone={live ? 'emerald' : 'slate'}>
    <span className={`h-1.5 w-1.5 rounded-full ${live ? 'animate-pulse-dot bg-emerald-400' : 'bg-slate-500'}`} />{live ? 'En vivo' : 'Reconectando…'}
  </Badge>
);

/** Selector de cantidad −/input/+ con objetivos táctiles de 44px. */
export function QtyStepper({ value, onChange, max = Infinity, label }) {
  const set = (v) => onChange(Math.max(0, Math.min(max, Number.isFinite(v) ? Math.floor(v) : 0)));
  return (
    <div className="flex items-center gap-2">
      <button type="button" className="btn-ghost h-11 w-11 shrink-0 p-0" onClick={() => set(value - 1)} disabled={!value} aria-label="Restar"><Icon name="minus" /></button>
      <input type="number" inputMode="numeric" min="0" className="input num h-11 text-center" value={value || ''} placeholder="0"
        onChange={(e) => set(Number(e.target.value))} aria-label={label} />
      <button type="button" className="btn-ghost h-11 w-11 shrink-0 p-0" onClick={() => set(value + 1)} disabled={value >= max} aria-label="Sumar"><Icon name="plus" /></button>
    </div>
  );
}

/** Pestañas tipo "pill" reutilizables. */
export function Tabs({ tabs, value, onChange }) {
  return (
    // Wraps onto several rows instead of scrolling sideways (every tab is visible on a phone)
    <div className="mb-4 flex flex-wrap gap-2" role="tablist">
      {tabs.map((t) => (
        <button key={t.key} role="tab" aria-selected={value === t.key} onClick={() => onChange(t.key)}
          className={`inline-flex min-h-[40px] shrink-0 items-center gap-2 rounded-xl px-4 text-sm font-medium transition-colors duration-150 ${value === t.key ? 'bg-white text-ink-950' : 'bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'}`}>
          {t.label}
          {t.count > 0 && <span className={`num rounded-md px-1.5 text-xs ${value === t.key ? 'bg-ink-950/10' : 'bg-white/10'}`}>{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="mb-4 flex flex-col gap-3 sm:mb-6 sm:flex-row sm:items-end sm:justify-between sm:gap-4">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-white sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-400">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Stat({ label, value, hint, accent = 'text-white' }) {
  return (
    // Two KPIs per row on phones: smaller padding/figure there, and long amounts wrap instead of widening the page
    <div className="card p-4 sm:p-5">
      <p className="text-xs font-medium uppercase tracking-wider text-slate-400">{label}</p>
      <p className={`num mt-2 break-words text-xl font-semibold sm:text-2xl ${accent}`}>{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

export function Field({ label, children, className = '' }) {
  return <label className={`block ${className}`}><span className="label">{label}</span>{children}</label>;
}

export function Spinner({ className = 'h-5 w-5' }) {
  return <span className={`inline-block animate-spin rounded-full border-2 border-current border-r-transparent ${className}`} style={{ animationDuration: '600ms' }} role="status" aria-label="Cargando" />;
}

export function Loading() {
  return <div className="flex justify-center py-16 text-brand-400"><Spinner className="h-7 w-7" /></div>;
}

export function Empty({ icon = 'inbox', title, children }) {
  return (
    <div className="card flex flex-col items-center px-6 py-14 text-center">
      <div className="mb-3 rounded-2xl bg-white/5 p-3 text-slate-400"><Icon name={icon} className="h-6 w-6" /></div>
      <p className="font-semibold text-white">{title}</p>
      {children && <div className="mt-1 max-w-sm text-sm text-slate-400">{children}</div>}
    </div>
  );
}

export function ErrorBox({ error }) {
  if (!error) return null;
  return <div className="rounded-xl border border-rose-500/20 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">{error.message || String(error)}</div>;
}

/**
 * Modal centrado; en móvil se comporta como hoja inferior acotada al área VISIBLE (--vvh: descuenta el teclado).
 *  - Cabecera fija, cuerpo con scroll propio (overscroll contenido) y `footer` opcional anclado abajo:
 *    las acciones principales quedan siempre a la vista, también con el teclado abierto.
 *  - `subtitle`: contexto que no debe perderse al hacer scroll (p. ej. el destino de una transferencia).
 *  - `full`: en móvil ocupa toda la altura visible (formularios de carga continua).
 */
const MODAL_STACK = [];
/** `panelStyle` (optional): extra inline style for the dialog panel, e.g. a background image (subscription notice). */
export function Modal({ open, onClose, title, subtitle, children, footer, wide = false, full = false, panelStyle }) {
  useEffect(() => {
    if (!open) return undefined;
    // Stacked modals (e.g. quick "create provider" over "new product"): Escape closes only the top one, and the page
    // scroll is unlocked only when the last one closes — the modal underneath keeps its data.
    const token = {};
    MODAL_STACK.push(token);
    const onKey = (e) => e.key === 'Escape' && MODAL_STACK[MODAL_STACK.length - 1] === token && onClose();
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      MODAL_STACK.splice(MODAL_STACK.indexOf(token), 1);
      if (!MODAL_STACK.length) document.body.style.overflow = '';
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-x-0 top-0 z-50 flex h-vv items-end justify-center sm:items-center sm:p-6" style={{ transform: 'translateY(var(--vvt))' }}
      role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-ink-950/70 backdrop-blur-sm animate-[fade-in_200ms_ease-out_both]" onClick={onClose} />
      <div className={`relative flex w-full flex-col overflow-hidden border border-white/10 bg-ink-900 shadow-2xl animate-scale-in sm:max-h-[92dvh] sm:rounded-3xl ${full ? 'h-full rounded-none sm:h-auto' : 'max-h-[calc(var(--vvh)-12px)] rounded-t-3xl'} ${wide ? 'sm:max-w-4xl' : 'sm:max-w-lg'}`} style={panelStyle}>
        <div className="flex shrink-0 items-center justify-between gap-3 px-4 pb-3 pt-4 sm:px-6 sm:pb-4 sm:pt-6" style={full ? { paddingTop: 'max(1rem, env(safe-area-inset-top))' } : undefined}>
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-white sm:text-lg">{title}</h2>
            {subtitle && <p className="truncate text-xs text-slate-400 sm:text-sm">{subtitle}</p>}
          </div>
          <button onClick={onClose} className="-m-2 shrink-0 rounded-lg p-2.5 text-slate-400 hover:bg-white/5 hover:text-white" aria-label="Cerrar"><Icon name="x" /></button>
        </div>
        <div className="scroll-area min-h-0 flex-1 px-4 pb-5 sm:px-6 sm:pb-6" data-modal-body>
          {children}
        </div>
        {footer && (
          <div className="shrink-0 border-t border-white/10 bg-ink-900 px-4 py-3 sm:px-6" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------- Toasts ----------------
const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const push = useCallback((message, tone = 'brand') => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t.slice(-3), { id, message, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3800);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div style={{ transform: 'translateY(calc(-1 * var(--kb)))' }} className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-4 sm:bottom-6 sm:right-6 sm:left-auto sm:items-end" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`pointer-events-auto flex max-w-sm items-center gap-3 rounded-2xl border border-white/10 bg-ink-800/95 px-4 py-3 text-sm shadow-2xl backdrop-blur animate-fade-up ${t.tone === 'rose' ? 'text-rose-200' : 'text-slate-100'}`} style={{ animationDuration: '250ms' }}>
            <span className={`h-2 w-2 shrink-0 rounded-full ${t.tone === 'rose' ? 'bg-rose-400' : 'bg-brand-400'}`} />
            {t.message}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
