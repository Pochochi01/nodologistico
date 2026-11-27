import { Fragment, useEffect, useMemo, useState } from 'react';
import { api } from '../../services/api';
import { useApi, useLiveEvents } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import CustomerPicker from '../../components/CustomerPicker';
import { Empty, ErrorBox, Field, Loading, Modal, PageHeader, QtyStepper, Spinner, Tabs, useToast } from '../../components/ui';
import { fmtMoney, fmtNum } from '../../utils/format';
import { smartFilter } from '../../utils/search';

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
        actions={reg.session_id && can('caja.operar') && <CloseButton reg={reg} onDone={regs.reload} />} />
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
    try { await api.post(`/registers/${reg.id}/open`, { monto_inicial: Number(monto || 0) }); onOpened(); } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={open} className="card mx-auto max-w-md p-6 text-center">
      <Icon name="store" className="mx-auto h-8 w-8 text-brand-400" />
      <h2 className="mt-3 text-lg font-semibold text-white">{reg.nombre} está cerrada</h2>
      <p className="mt-1 text-sm text-slate-400">Abrí la caja con el efectivo inicial para empezar a vender. Próximo comprobante: N.º {fmtNum(reg.ultimo_numero + 1)}.</p>
      {canOpen ? (
        <>
          <Field label="Efectivo inicial" className="mt-5 text-left"><input className="input num text-lg" type="number" min="0" step="0.01" inputMode="decimal" value={monto} onChange={(e) => setMonto(e.target.value)} placeholder="0" /></Field>
          <ErrorBox error={err} />
          <button className="btn-primary btn-xl mt-4 w-full" disabled={busy}>{busy ? <Spinner /> : 'Abrir caja'}</button>
        </>
      ) : <p className="mt-4 text-sm text-amber-300">No tenés permiso para abrir caja.</p>}
    </form>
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
  return (
    <>
      <button className="btn-ghost" onClick={() => { setOpen(true); setResult(null); setDeclarado(''); }}>Cerrar caja</button>
      {open && (
        <Modal open onClose={() => { setOpen(false); if (result) onDone(); }} title={`Cierre de ${reg.nombre}`}>
          {!s ? <Loading /> : (
            <div className="space-y-4">
              <dl className="grid grid-cols-2 gap-2 text-sm">
                <dt className="text-slate-400">Ventas</dt><dd className="num text-right text-white">{fmtNum(s.ventas.cantidad)} · {fmtMoney(s.ventas.total)}</dd>
                <dt className="text-slate-400">Efectivo inicial</dt><dd className="num text-right text-white">{fmtMoney(s.monto_inicial)}</dd>
                {s.porMetodo.map((p) => (
                  <Fragment key={`${p.metodo}-${p.concepto}`}><dt className="text-slate-400">{p.metodo.toLowerCase()} · {p.concepto.toLowerCase()}</dt>
                    <dd className="num text-right text-white">{fmtMoney(p.monto)}</dd></Fragment>
                ))}
                <dt className="font-semibold text-white">Efectivo esperado</dt><dd className="num text-right text-lg font-semibold text-brand-300">{fmtMoney(s.efectivo_esperado)}</dd>
              </dl>
              {result ? (
                <p className={`rounded-xl px-4 py-3 text-sm ${result.diferencia === 0 ? 'bg-emerald-400/10 text-emerald-200' : 'bg-amber-400/10 text-amber-200'}`}>
                  Caja cerrada. {result.diferencia === 0 ? 'Sin diferencias.' : `Diferencia: ${fmtMoney(result.diferencia)} (${result.diferencia > 0 ? 'sobrante' : 'faltante'}).`}
                </p>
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
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  const canSubmit = items.length && quote && (quick ? ocasional.nombre && ocasional.telefono : customer)
    && (condicion === 'CONTADO' ? pagado >= total : condicion === 'PARCIAL' ? pagado > 0 && pagado < total : true);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
      <section>
        <label className="relative mb-4 block">
          <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input className="input pl-10 text-base" autoFocus placeholder="Buscar producto o escanear SKU" value={search} onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              const hit = rows.length === 1 ? rows[0] : rows.find((p) => p.sku.toLowerCase() === search.trim().toLowerCase());
              if (hit && hit.stock > (cart[hit.id] || 0)) { setCart({ ...cart, [hit.id]: (cart[hit.id] || 0) + 1 }); setSearch(''); }
            }} aria-label="Buscar producto" />
        </label>
        {catalog.loading && !catalog.data ? <Loading /> : (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {rows.map((p) => {
              const q = cart[p.id] || 0;
              return (
                <li key={p.id} className={`card flex flex-col p-4 ${q ? 'border-brand-400/40' : ''} ${p.stock === 0 ? 'opacity-50' : ''}`}>
                  <button type="button" disabled={p.stock <= q} onClick={() => setCart({ ...cart, [p.id]: q + 1 })} className="text-left">
                    <p className="font-medium text-white">{p.nombre_producto}</p>
                    <p className="num text-xs text-slate-500">{p.sku} · stock {fmtNum(p.stock)} · IVA {Number(p.alicuota_iva)}%</p>
                    <p className="num mt-2 text-lg font-semibold text-white">{fmtMoney(p.precio)}</p>
                  </button>
                  {q > 0 && <div className="mt-3"><QtyStepper value={q} max={p.stock} onChange={(v) => setCart({ ...cart, [p.id]: v })} label={`Cantidad ${p.nombre_producto}`} /></div>}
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

        <div className="card space-y-3 p-4">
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

      {ticket && (
        <Modal open onClose={() => setTicket(null)} title={`Venta ${ticket.numero}`}>
          <div className="space-y-3 text-center">
            <p className="num text-3xl font-bold text-white">{fmtMoney(ticket.total)}</p>
            {ticket.vuelto > 0 && <p className="num text-xl text-emerald-300">Vuelto: {fmtMoney(ticket.vuelto)}</p>}
            {ticket.saldo_venta > 0 && <p className="num text-amber-300">Saldo a cuenta corriente: {fmtMoney(ticket.saldo_venta)}</p>}
            <div className="flex gap-2 pt-2">
              <a className="btn-ghost flex-1" href={`/imprimir/venta/${ticket.id}/ticket`} target="_blank" rel="noreferrer">Imprimir comprobante</a>
              <button className="btn-primary flex-1" onClick={() => setTicket(null)}>Nueva venta</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
