import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../services/api';
import { useApi, useLiveEvents } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import SafeImage from '../../components/SafeImage';
import CustomerPicker from '../../components/CustomerPicker';
import { QUICK_QTY, keepFocus } from '../../components/InventorySelectionGrid';
import { Empty, ErrorBox, Field, Loading, Modal, PageHeader, QtyStepper, Spinner, Tabs, useToast } from '../../components/ui';
import { fmtMoney, fmtNum } from '../../utils/format';
import { smartFilter } from '../../utils/search';
import CashBalance, { CLOSING, closingState } from '../../components/CashBalance';
import ReceiptActions from '../../components/ReceiptActions';

const METODOS = ['EFECTIVO', 'TARJETA', 'TRANSFERENCIA', 'OTRO'];
const CONDICIONES = [{ key: 'CONTADO', label: 'Contado' }, { key: 'PARCIAL', label: 'Pago parcial' }, { key: 'CUENTA_CORRIENTE', label: 'Cuenta corriente' }];

/**
 * Ventas → POS. Terminal de mostrador: caja (apertura/cierre), catálogo con stock del PV, carrito,
 * cliente registrado o venta rápida, condición y pagos. Precios, IVA y validaciones los calcula el servidor (/sales/quote).
 */
export default function PosTerminal() {
  const { can } = useAuth();
  const regs = useApi('/registers');
  const [regId, setRegId] = useState(null);
  const reg = regs.data?.find((r) => r.id === regId) || regs.data?.find((r) => r.session_id) || regs.data?.[0];
  useLiveEvents(() => regs.reload(), 'sale');

  if (regs.loading && !regs.data) return <Loading />;
  if (!regs.data?.length) return <Empty icon="store" title="No hay cajas">Un administrador debe crear una caja para este punto de venta.</Empty>;

  return (
    <>
      <PageHeader title="Punto de venta" subtitle={`${reg.pos_codigo} · ${reg.punto_venta}`}
        actions={reg.session_id && can('caja.operar') && (
          <div className="flex flex-wrap gap-2"><MovementButton reg={reg} /><CloseButton reg={reg} onDone={regs.reload} /></div>
        )} />
      {regs.data.length > 1 && (
        <Tabs value={reg.id} onChange={setRegId} tabs={regs.data.map((r) => ({ key: r.id, label: `${r.pos_codigo} · ${r.nombre}${r.session_id ? '' : ' (cerrada)'}` }))} />
      )}
      {reg.session_id
        ? <Terminal key={reg.id} reg={reg} onSold={regs.reload} />
        : <OpenRegister reg={reg} canOpen={can('caja.operar')} onOpened={regs.reload} />}
    </>
  );
}

function OpenRegister({ reg, canOpen, onOpened }) {
  const [monto, setMonto] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const open = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await api.post(`/registers/${reg.id}/open`, { monto_inicial: Number(monto) }); onOpened(); } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={open} className="card mx-auto max-w-md p-6 text-center">
      <Icon name="store" className="mx-auto h-8 w-8 text-brand-400" />
      <h2 className="mt-3 text-lg font-semibold text-white">{reg.nombre} está cerrada</h2>
      <p className="mt-1 text-sm text-slate-400">Abrí la caja con el monto inicial para empezar a vender. Próximo comprobante: N.º {fmtNum(reg.ultimo_numero + 1)}.</p>
      {canOpen ? (
        <>
          <Field label="Monto inicial *" className="mt-5 text-left">
            <input className="input num text-lg" type="number" min="0" step="0.01" inputMode="decimal" required value={monto}
              onChange={(e) => setMonto(e.target.value)} placeholder="Ej.: 10000" aria-describedby="monto-inicial-hint" />
          </Field>
          <p id="monto-inicial-hint" className="mt-1 text-left text-xs text-slate-500">Dinero con el que comienza la caja. Se suma al saldo esperado del cierre. Si la caja arranca vacía, ingresá 0.</p>
          <ErrorBox error={err} />
          <button className="btn-primary btn-xl mt-4 w-full" disabled={busy || monto === ''}>{busy ? <Spinner /> : 'Abrir caja'}</button>
        </>
      ) : <p className="mt-4 text-sm text-amber-300">No tenés permiso para abrir caja.</p>}
    </form>
  );
}

/** Ingreso o retiro manual de efectivo de la caja abierta (append-only; se corrige con el movimiento opuesto). */
function MovementButton({ reg }) {
  const [open, setOpen] = useState(false);
  const [tipo, setTipo] = useState('INGRESO');
  const [monto, setMonto] = useState('');
  const [motivo, setMotivo] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const list = useApi(`/registers/${reg.id}/movements`, { skip: !open });
  const reset = () => { setTipo('INGRESO'); setMonto(''); setMotivo(''); setErr(null); };
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const r = (await api.post(`/registers/${reg.id}/movements`, { tipo, monto: Number(monto), motivo })).data;
      toast(`${tipo === 'INGRESO' ? 'Ingreso' : 'Retiro'} registrado · saldo disponible ${fmtMoney(r.saldo_disponible)}`);
      reset(); list.reload();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <>
      <button className="btn-ghost" onClick={() => { reset(); setOpen(true); }}>Ingreso / retiro</button>
      {open && (
        <Modal open onClose={() => setOpen(false)} title="Movimiento de efectivo" subtitle={reg.nombre}>
          <form onSubmit={save} className="space-y-3">
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Tipo de movimiento">
              {[['INGRESO', 'Ingreso', 'Suma al saldo'], ['RETIRO', 'Retiro', 'Resta del saldo']].map(([k, l, h]) => (
                <button key={k} type="button" role="radio" aria-checked={tipo === k} onClick={() => setTipo(k)}
                  className={`min-h-[52px] rounded-xl border px-3 py-2 text-left ${tipo === k ? (k === 'INGRESO' ? 'border-emerald-400/50 bg-emerald-400/10 text-emerald-200' : 'border-rose-400/50 bg-rose-500/10 text-rose-200') : 'border-white/10 text-slate-300'}`}>
                  <span className="block font-semibold">{l}</span><span className="block text-xs opacity-70">{h}</span>
                </button>
              ))}
            </div>
            <Field label="Monto"><input className="input num text-lg" type="number" min="0.01" step="0.01" inputMode="decimal" required value={monto} onChange={(e) => setMonto(e.target.value)} /></Field>
            <Field label="Motivo"><input className="input" maxLength={160} required value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder={tipo === 'INGRESO' ? 'Ej.: refuerzo de cambio' : 'Ej.: depósito en banco'} /></Field>
            <ErrorBox error={err} />
            <button className="btn-primary btn-xl w-full" disabled={busy}>{busy ? <Spinner /> : `Registrar ${tipo === 'INGRESO' ? 'ingreso' : 'retiro'}`}</button>
          </form>
          {list.data?.length > 0 && (
            <ul className="mt-5 space-y-1.5 border-t border-white/10 pt-4 text-sm">
              <li className="text-xs uppercase tracking-wide text-slate-500">Movimientos de esta caja</li>
              {list.data.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-slate-300">{m.motivo} <span className="text-xs text-slate-500">· {m.usuario}</span></span>
                  <span className={`num shrink-0 ${m.tipo === 'INGRESO' ? 'text-emerald-300' : 'text-rose-300'}`}>{m.tipo === 'INGRESO' ? '+' : '−'} {fmtMoney(m.monto)}</span>
                </li>
              ))}
            </ul>
          )}
        </Modal>
      )}
    </>
  );
}

function CloseButton({ reg, onDone }) {
  const [open, setOpen] = useState(false);
  const summary = useApi(`/registers/${reg.id}/session`, { skip: !open });
  const [declarado, setDeclarado] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const close = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { setResult((await api.post(`/registers/${reg.id}/close`, { efectivo_declarado: Number(declarado) })).data); } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  const s = result || summary.data;
  const st = result && CLOSING[result.estado_cierre || closingState(result.diferencia)];
  return (
    <>
      <button className="btn-ghost" onClick={() => { setOpen(true); setResult(null); setDeclarado(''); }}>Cerrar caja</button>
      {open && (
        <Modal open onClose={() => { setOpen(false); if (result) onDone(); }} title={`Cierre de ${reg.nombre}`}
          subtitle={s ? `${fmtNum(s.ventas.cantidad)} ventas · ${fmtMoney(s.ventas.total)} vendido (todos los medios)` : undefined}>
          {!s ? <Loading /> : (
            <div className="space-y-4">
              <CashBalance session={s} contado={result ? result.efectivo_declarado : declarado} />
              {s.porMetodo?.some((p) => p.metodo !== 'EFECTIVO') && (
                <details className="text-sm">
                  <summary className="cursor-pointer text-slate-400">Cobros por medio de pago (no se cuentan en caja)</summary>
                  <dl className="mt-2 grid grid-cols-2 gap-1.5">
                    {s.porMetodo.map((p) => (
                      <Fragment key={`${p.metodo}-${p.concepto}`}><dt className="text-slate-400">{p.metodo.toLowerCase()} · {p.concepto.toLowerCase()}</dt>
                        <dd className="num text-right text-white">{fmtMoney(p.monto)}</dd></Fragment>
                    ))}
                  </dl>
                </details>
              )}
              {result ? (
                <div className="space-y-2">
                  <p className={`rounded-xl px-4 py-3 text-sm ${st?.box || ''} ${st?.text || ''}`}>Caja cerrada · {st?.label}.</p>
                  <a className="btn-ghost w-full justify-center" href={`/imprimir/caja/${s.id}/cierre`} target="_blank" rel="noreferrer">Imprimir cierre</a>
                </div>
              ) : (
                <form onSubmit={close} className="space-y-3">
                  <Field label="Efectivo contado"><input className="input num text-lg" type="number" min="0" step="0.01" inputMode="decimal" required value={declarado} onChange={(e) => setDeclarado(e.target.value)} /></Field>
                  <ErrorBox error={err} />
                  <button className="btn-primary btn-xl w-full" disabled={busy}>{busy ? <Spinner /> : 'Confirmar cierre'}</button>
                </form>
              )}
            </div>
          )}
        </Modal>
      )}
    </>
  );
}

function Terminal({ reg, onSold }) {
  const { can } = useAuth();
  const catalog = useApi('/pos-catalog', { params: { register_id: reg.id } });
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState({});
  const [customer, setCustomer] = useState(null);
  const [quick, setQuick] = useState(false);
  const [ocasional, setOcasional] = useState({ nombre: '', telefono: '' });
  const [condicion, setCondicion] = useState('CONTADO');
  const [descuento, setDescuento] = useState('');
  const [pagos, setPagos] = useState([{ metodo: 'EFECTIVO', monto: '' }]);
  const [quote, setQuote] = useState(null);
  const [quoteErr, setQuoteErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [ticket, setTicket] = useState(null);
  const toast = useToast();

  const items = useMemo(() => Object.entries(cart).filter(([, q]) => q > 0).map(([id, q]) => ({ product_id: Number(id), cantidad: q })), [cart]);
  const key = JSON.stringify([items, descuento]);
  useEffect(() => {
    if (!items.length) { setQuote(null); setQuoteErr(null); return undefined; }
    const t = setTimeout(async () => {
      try { setQuote((await api.post('/sales/quote', { register_id: reg.id, items, descuento: Number(descuento || 0) })).data); setQuoteErr(null); }
      catch (e) { setQuoteErr(e); }
    }, 200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, reg.id]);

  const pagado = pagos.reduce((a, p) => a + (Number(p.monto) || 0), 0);
  const total = quote?.total || 0;
  const vuelto = condicion === 'CONTADO' ? Math.max(0, pagado - total) : 0;
  const hasCredit = customer && customer.limite_credito !== null && customer.limite_credito !== undefined;
  const rows = useMemo(() => smartFilter(catalog.data, search, (p) => [p.nombre_producto, p.sku]), [catalog.data, search]);

  const reset = () => { setCart({}); setCustomer(null); setQuick(false); setOcasional({ nombre: '', telefono: '' }); setCondicion('CONTADO'); setDescuento(''); setPagos([{ metodo: 'EFECTIVO', monto: '' }]); setErr(null); };

  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const { data } = await api.post('/sales', {
        register_id: reg.id, items, descuento: Number(descuento || 0), condicion,
        ...(quick ? { ocasional } : { customer_id: customer?.id }),
        pagos: condicion === 'CUENTA_CORRIENTE' ? [] : pagos.filter((p) => Number(p.monto) > 0).map((p) => ({ metodo: p.metodo, monto: Number(p.monto) })),
      });
      setTicket(data); toast(`Venta ${data.numero} registrada`); reset(); catalog.reload(); onSold();
    } catch (e) { setErr(e); if (e.status === 409) catalog.reload(); } finally { setBusy(false); }
  };

  const canSubmit = items.length && quote && (quick ? ocasional.nombre && ocasional.telefono : customer)
    && (condicion === 'CONTADO' ? pagado >= total : condicion === 'PARCIAL' ? pagado > 0 && pagado < total : true);

  const byId = useMemo(() => new Map((catalog.data || []).map((p) => [p.id, p])), [catalog.data]);
  // The catalog only lists products with stock: when it reloads (after a sale or a stock error), drop the cart lines
  // that ran out and cap the rest to the stock left, so the quote never asks for what is no longer there.
  useEffect(() => {
    if (!catalog.data) return;
    let changed = false; const next = {};
    for (const [id, q] of Object.entries(cart)) {
      const p = byId.get(Number(id));
      const v = p ? Math.min(q, p.stock) : 0;
      if (v !== q) changed = true;
      if (v > 0) next[id] = v;
    }
    if (changed) { setCart(next); toast('Se ajustó el carrito: hay productos que se quedaron sin stock'); }
  }, [byId]); // eslint-disable-line react-hooks/exhaustive-deps
  const quoteBy = useMemo(() => new Map((quote?.lines || []).map((l) => [l.product_id, l])), [quote]);
  const unidades = items.reduce((a, it) => a + it.cantidad, 0);
  const setQ = (p, v) => setCart((c) => ({ ...c, [p.id]: Math.max(0, Math.min(p.stock, v)) }));
  const searchRef = useRef(null);
  const goCheckout = () => { document.activeElement?.blur(); document.getElementById('pos-checkout')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px] lg:gap-6">
      <section>
        {/* Sticky search on phones/tablets (below the app header). Tapping a product keeps the keyboard open. */}
        <div className="sticky z-10 -mx-4 mb-2 bg-ink-950/95 px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6 lg:static lg:mx-0 lg:mb-4 lg:bg-transparent lg:p-0 lg:backdrop-blur-none"
          style={{ top: 'calc(3.5rem + env(safe-area-inset-top))' }}>
          <label className="relative block">
            <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input ref={searchRef} className="input pl-10 pr-10 text-base" autoFocus autoComplete="off" enterKeyHint="search" placeholder="Buscar producto o escanear SKU" value={search} onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                const hit = rows.length === 1 ? rows[0] : rows.find((p) => p.sku.toLowerCase() === search.trim().toLowerCase());
                if (hit && hit.stock > (cart[hit.id] || 0)) { setCart({ ...cart, [hit.id]: (cart[hit.id] || 0) + 1 }); setSearch(''); }
              }} aria-label="Buscar producto" />
            {search && (
              <button type="button" onPointerDown={keepFocus} onClick={() => { setSearch(''); searchRef.current?.focus(); }}
                className="absolute right-1 top-1/2 -translate-y-1/2 rounded-lg p-2 text-slate-500 hover:text-white" aria-label="Limpiar búsqueda"><Icon name="x" className="h-4 w-4" /></button>
            )}
          </label>
        </div>
        {catalog.loading && !catalog.data ? <Loading /> : !rows.length ? (
          <Empty icon="box" title={search ? 'Sin resultados' : 'No hay productos con stock'}>
            {search ? 'Los productos sin stock no se venden en el POS: consultalos en Nuestros productos.' : 'Pedí reposición al depósito para empezar a vender.'}
          </Empty>
        ) : (
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 2xl:grid-cols-4">
            {rows.map((p) => {
              const q = cart[p.id] || 0;
              return (
                <li key={p.id} className={`card flex flex-col overflow-hidden ${q ? 'border-brand-400/60 ring-1 ring-brand-400/40' : ''}`}>
                  {/* pointerdown keeps the focus in the search: "search → tap → search next" without closing the keyboard */}
                  <button type="button" disabled={p.stock <= q} onPointerDown={keepFocus} onClick={() => setCart({ ...cart, [p.id]: q + 1 })}
                    className="flex flex-1 flex-col text-left transition-transform duration-100 active:scale-[0.98] disabled:opacity-60">
                    <span className="relative block aspect-square w-full bg-white">
                      <SafeImage src={p.imagen} alt={p.nombre_producto} width="480" height="480" label="Sin imagen" className="h-full w-full object-cover object-center" />
                      {q > 0 && <span className="num absolute right-2 top-2 rounded-full bg-brand-400 px-2 py-0.5 text-xs font-bold text-ink-950 shadow">× {fmtNum(q)}</span>}
                    </span>
                    <span className="flex flex-1 flex-col p-2.5 sm:p-3">
                      <span className="line-clamp-2 text-sm font-medium text-white">{p.nombre_producto}</span>
                      <span className="num mt-0.5 block truncate text-[11px] text-slate-500">{p.sku} · stock {fmtNum(p.stock)}</span>
                      <span className="num mt-auto block pt-1.5 font-semibold text-white sm:text-lg">{fmtMoney(p.precio)}</span>
                    </span>
                  </button>
                  {q > 0 && <div className="hidden px-3 pb-3 sm:block"><QtyStepper value={q} max={p.stock} onChange={(v) => setCart({ ...cart, [p.id]: v })} label={`Cantidad ${p.nombre_producto}`} /></div>}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
        <div className="card space-y-3 p-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-white">Cliente</h3>
            {can('ventas.rapida') && (
              <button type="button" className="text-xs text-brand-400 hover:text-brand-300" onClick={() => { setQuick(!quick); setCustomer(null); setCondicion('CONTADO'); }}>
                {quick ? 'Buscar registrado' : 'Venta rápida'}
              </button>
            )}
          </div>
          {quick ? (
            <div className="grid grid-cols-2 gap-2">
              <input className="input" placeholder="Nombre" value={ocasional.nombre} onChange={(e) => setOcasional({ ...ocasional, nombre: e.target.value })} aria-label="Nombre" />
              <input className="input num" placeholder="Teléfono" inputMode="tel" value={ocasional.telefono} onChange={(e) => setOcasional({ ...ocasional, telefono: e.target.value })} aria-label="Teléfono" />
            </div>
          ) : <CustomerPicker value={customer} onSelect={(c) => { setCustomer(c); if (!c?.limite_credito && c?.limite_credito !== 0) setCondicion('CONTADO'); }} />}
        </div>

        <div className="card space-y-3 p-4">
          <h3 className="font-semibold text-white">Venta</h3>
          {!items.length ? <p className="text-sm text-slate-400">Tocá un producto para agregarlo.</p> : (
            <ul className="space-y-1.5 text-sm">
              {quote?.lines.map((l) => (
                <li key={l.product_id} className="flex justify-between gap-3">
                  <span className="min-w-0 truncate text-slate-300">{l.cantidad} × {l.nombre_producto}{l.precio_unitario < l.precio_lista && <span className="ml-1 text-xs text-brand-300">desc. vol.</span>}</span>
                  <span className="num shrink-0 text-slate-200">{fmtMoney(l.total)}</span>
                </li>
              ))}
            </ul>
          )}
          <Field label="Descuento ($)"><input className="input num" type="number" min="0" step="0.01" inputMode="decimal" value={descuento} onChange={(e) => setDescuento(e.target.value)} /></Field>
          {quote && (
            <dl className="grid grid-cols-2 gap-1 border-t border-white/[0.07] pt-3 text-sm">
              <dt className="text-slate-400">Neto</dt><dd className="num text-right text-slate-300">{fmtMoney(quote.subtotal)}</dd>
              {quote.iva.map((i) => (<Fragment key={i.alicuota}><dt className="text-slate-400">IVA {i.alicuota}%</dt><dd className="num text-right text-slate-300">{fmtMoney(i.monto)}</dd></Fragment>))}
              <dt className="text-base font-semibold text-white">Total</dt><dd className="num text-right text-xl font-semibold text-white">{fmtMoney(quote.total)}</dd>
            </dl>
          )}
          <ErrorBox error={quoteErr} />
        </div>

        <div id="pos-checkout" className="card scroll-mt-20 space-y-3 p-4">
          <h3 className="font-semibold text-white">Pago</h3>
          <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Condición">
            {CONDICIONES.map((c) => {
              const disabled = c.key !== 'CONTADO' && (quick || !hasCredit);
              return (
                <button key={c.key} type="button" role="radio" aria-checked={condicion === c.key} disabled={disabled} onClick={() => setCondicion(c.key)}
                  title={disabled ? 'Requiere cliente registrado con cuenta corriente' : undefined}
                  className={`min-h-[44px] rounded-xl px-2 text-xs font-medium transition-colors duration-150 disabled:opacity-40 ${condicion === c.key ? 'bg-white text-ink-950' : 'bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'}`}>{c.label}</button>
              );
            })}
          </div>
          {condicion !== 'CUENTA_CORRIENTE' && pagos.map((p, i) => (
            <div key={i} className="flex gap-2">
              <select className="input w-36 shrink-0" value={p.metodo} onChange={(e) => setPagos(pagos.map((x, j) => (j === i ? { ...x, metodo: e.target.value } : x)))} aria-label="Método">
                {METODOS.map((m) => <option key={m} value={m}>{m.charAt(0) + m.slice(1).toLowerCase()}</option>)}
              </select>
              <input className="input num" type="number" min="0" step="0.01" inputMode="decimal" placeholder="Monto" value={p.monto}
                onChange={(e) => setPagos(pagos.map((x, j) => (j === i ? { ...x, monto: e.target.value } : x)))} aria-label="Monto" />
              {pagos.length > 1 && <button type="button" className="btn-ghost w-11 shrink-0 p-0" onClick={() => setPagos(pagos.filter((_, j) => j !== i))} aria-label="Quitar pago"><Icon name="x" /></button>}
            </div>
          ))}
          {condicion !== 'CUENTA_CORRIENTE' && (
            <div className="flex justify-between text-xs">
              <button type="button" className="text-brand-400 hover:text-brand-300" onClick={() => setPagos([...pagos, { metodo: 'TARJETA', monto: '' }])}>+ Otro medio</button>
              {quote && condicion === 'CONTADO' && <button type="button" className="text-brand-400 hover:text-brand-300" onClick={() => setPagos([{ ...pagos[0], monto: String(total) }, ...pagos.slice(1)])}>Monto exacto</button>}
            </div>
          )}
          {quote && condicion === 'CONTADO' && vuelto > 0 && <p className="num text-right text-lg text-emerald-300">Vuelto {fmtMoney(vuelto)}</p>}
          {quote && condicion !== 'CONTADO' && <p className="num text-right text-sm text-amber-300">A cuenta corriente: {fmtMoney(Math.max(0, total - pagado))}</p>}
          <ErrorBox error={err} />
          <button className="btn-primary btn-xl w-full" disabled={!canSubmit || busy} onClick={submit}>{busy ? <Spinner /> : `Cobrar ${quote ? fmtMoney(total) : ''}`}</button>
          {items.length > 0 && <button type="button" className="w-full text-xs text-slate-500 hover:text-slate-300" onClick={reset}>Vaciar venta</button>}
        </div>
      </aside>

      <CartDock items={items} byId={byId} quoteBy={quoteBy} unidades={unidades} total={quote?.total} setQ={setQ} onCheckout={goCheckout} />

      {ticket && (
        <Modal open onClose={() => setTicket(null)} title={`Venta ${ticket.numero}`}>
          <div className="space-y-3 text-center">
            <p className="num text-3xl font-bold text-white">{fmtMoney(ticket.total)}</p>
            {ticket.vuelto > 0 && <p className="num text-xl text-emerald-300">Vuelto: {fmtMoney(ticket.vuelto)}</p>}
            {ticket.saldo_venta > 0 && <p className="num text-amber-300">Saldo a cuenta corriente: {fmtMoney(ticket.saldo_venta)}</p>}
            <ReceiptActions tipo="venta" id={ticket.id} className="justify-center pt-2" />
            <div className="flex gap-2">
              <a className="btn-ghost flex-1" href={`/imprimir/venta/${ticket.id}/ticket`} target="_blank" rel="noreferrer">Ticket 80 mm</a>
              <button className="btn-primary flex-1" onClick={() => setTicket(null)}>Nueva venta</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/**
 * Phones / tablets (< lg): cart docked at the bottom of the VISIBLE area (above the keyboard, .dock-bottom).
 * Lines with their own scroll (independent of the product list), quantities, quick +5/+10, total and "Cobrar".
 * A spacer of the same height at the end of the page keeps it from covering the last content.
 */
function CartDock({ items, byId, quoteBy, unidades, total, setQ, onCheckout }) {
  const [open, setOpen] = useState(true);
  const ref = useRef(null);
  const [h, setH] = useState(0);
  const has = items.length > 0;
  useLayoutEffect(() => {
    if (!has || !ref.current) return undefined;
    const ro = new ResizeObserver(([e]) => setH(e.target.offsetHeight));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [has]);
  if (!has) return null;
  return (
    <>
      <div className="lg:hidden" style={{ height: h }} aria-hidden="true" />
      <div ref={ref} className="dock-bottom lg:hidden" role="region" aria-label="Carrito">
        {open && (
          <ul className="scroll-area max-h-[calc(var(--vvh)*0.3)] divide-y divide-white/[0.05] px-3">
            {[...items].reverse().map((it) => {
              const p = byId.get(it.product_id);
              if (!p) return null;
              const l = quoteBy.get(it.product_id);
              return (
                <li key={it.product_id} className="flex items-center gap-1.5 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-white">{p.nombre_producto}</p>
                    <p className="num truncate text-xs text-slate-500">{p.sku} · {fmtMoney(l ? l.total : p.precio * it.cantidad)}</p>
                  </div>
                  <button type="button" className="btn-ghost h-9 min-h-0 w-9 shrink-0 p-0" onPointerDown={keepFocus} onClick={() => setQ(p, it.cantidad - 1)} aria-label={`Restar ${p.nombre_producto}`}><Icon name="minus" /></button>
                  <span className="num w-8 shrink-0 text-center text-sm font-semibold text-white" aria-label={`Cantidad ${p.nombre_producto}`}>{fmtNum(it.cantidad)}</span>
                  <button type="button" className="btn-ghost h-9 min-h-0 w-9 shrink-0 p-0" disabled={it.cantidad >= p.stock} onPointerDown={keepFocus} onClick={() => setQ(p, it.cantidad + 1)} aria-label={`Sumar ${p.nombre_producto}`}><Icon name="plus" /></button>
                  {QUICK_QTY.slice(1).map((k) => (
                    <button key={k} type="button" className="chip-qty hidden h-9 min-[400px]:inline-flex" disabled={it.cantidad >= p.stock} onPointerDown={keepFocus} onClick={() => setQ(p, it.cantidad + k)} aria-label={`Sumar ${k} de ${p.nombre_producto}`}>+{k}</button>
                  ))}
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex items-center gap-2 px-3 py-2">
          <button type="button" onPointerDown={keepFocus} onClick={() => setOpen(!open)} aria-expanded={open}
            className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 rounded-xl text-left">
            <Icon name="cart" className="h-5 w-5 shrink-0 text-brand-400" />
            <span className="min-w-0 text-xs leading-tight text-slate-400">
              <span className="num block text-base font-semibold text-white">{total != null ? fmtMoney(total) : '…'}</span>
              {fmtNum(items.length)} prod. · {fmtNum(unidades)} u.
            </span>
            <Icon name="arrow" className={`ml-auto h-4 w-4 shrink-0 text-slate-500 transition-transform duration-150 ${open ? 'rotate-90' : '-rotate-90'}`} />
            <span className="sr-only">{open ? 'Ocultar carrito' : 'Ver carrito'}</span>
          </button>
          <button type="button" className="btn-primary shrink-0 px-5" onClick={onCheckout}>Cobrar</button>
        </div>
      </div>
    </>
  );
}
