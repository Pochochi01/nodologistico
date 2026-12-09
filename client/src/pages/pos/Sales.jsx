import { Fragment, useState } from 'react';
import { api } from '../../services/api';
import { useApi, useLiveEvents } from '../../hooks/useApi';
import { useSmartSearch } from '../../hooks/useSmartSearch';
import { useAuth } from '../../context/AuthContext';
import ReceiptActions from '../../components/ReceiptActions';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, useToast } from '../../components/ui';
import { fmtDateTime, fmtMoney, fmtNum } from '../../utils/format';

export const SALE_ESTADOS = { CERRADA: ['Cerrada', 'emerald'], ANULADA_PARCIAL: ['Anulada parcial', 'amber'], ANULADA: ['Anulada', 'rose'] };
export const CONDICION = { CONTADO: 'Contado', PARCIAL: 'Parcial', CUENTA_CORRIENTE: 'Cta. cte.' };

/** Ventas → Historial (propio de cada caja / PV). */
export default function Sales() {
  const [f, setF] = useState({ register_id: '', desde: '', hasta: '' });
  const search = useSmartSearch();
  const params = Object.fromEntries(Object.entries({ ...f, q: search.query }).filter(([, v]) => v));
  const { data, loading, error, reload } = useApi('/sales', { params });
  const regs = useApi('/registers');
  const [open, setOpen] = useState(null);
  useLiveEvents(() => reload(), 'sale');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  return (
    <>
      <PageHeader title="Ventas" subtitle="Historial por caja con su numeración propia." />
      <div className="card mb-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Buscar"><input className="input" placeholder="N.º, cliente o DNI" value={search.text} onChange={search.onChange} /></Field>
        <Field label="Caja">
          <select className="input" value={f.register_id} onChange={set('register_id')}>
            <option value="">Todas</option>
            {regs.data?.map((r) => <option key={r.id} value={r.id}>{r.pos_codigo} · {r.nombre}</option>)}
          </select>
        </Field>
        <Field label="Desde"><input className="input" type="date" value={f.desde} onChange={set('desde')} /></Field>
        <Field label="Hasta"><input className="input" type="date" value={f.hasta} onChange={set('hasta')} /></Field>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data?.length === 0 ? <Empty icon="cart" title="Sin ventas para el filtro" /> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Número</th><th>Fecha</th><th>Cliente</th><th>Condición</th><th>Estado</th><th className="text-right">Total</th><th className="text-right">Cobrado</th></tr></thead>
            <tbody>
              {data?.map((s) => (
                <tr key={s.id} className="cursor-pointer" onClick={() => setOpen(s.id)}>
                  <td className="num font-medium text-white">{s.numero}</td>
                  <td className="whitespace-nowrap text-slate-400">{fmtDateTime(s.created_at)}</td>
                  <td>{s.cliente}{s.tipo_cliente === 'OCASIONAL' && <span className="ml-2 text-xs text-slate-500">ocasional</span>}</td>
                  <td className="text-slate-300">{CONDICION[s.condicion]}</td>
                  <td><Badge tone={SALE_ESTADOS[s.estado][1]}>{SALE_ESTADOS[s.estado][0]}</Badge></td>
                  <td className="num text-right">{fmtMoney(s.total)}</td>
                  <td className="num text-right text-slate-400">{fmtMoney(s.pagado)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <SaleDetail id={open} onClose={() => setOpen(null)} onChanged={reload} />}
    </>
  );
}

/** Detalle con anulación total/parcial. Sin permiso ventas.anular se pide el código de autorización del administrador. */
export function SaleDetail({ id, onClose, onChanged }) {
  const { can } = useAuth();
  const { data: s, loading, reload } = useApi(`/sales/${id}`);
  const [voiding, setVoiding] = useState(false);
  const [qty, setQty] = useState({});
  const [motivo, setMotivo] = useState('');
  const [codigo, setCodigo] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const isAdmin = can('ventas.anular');

  const doVoid = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    const items = Object.entries(qty).filter(([, q]) => Number(q) > 0).map(([pid, q]) => ({ product_id: Number(pid), cantidad: Number(q) }));
    try {
      const { data } = await api.post(`/sales/${id}/void`, { motivo, ...(isAdmin ? {} : { codigo }), ...(items.length ? { items } : {}) });
      toast(data.devolucion ? `Anulada: devolver ${fmtMoney(data.devolucion)} en efectivo` : `Anulada: nota de crédito por ${fmtMoney(data.nota_credito)}`);
      setVoiding(false); setQty({}); setMotivo(''); setCodigo(''); await reload(); onChanged?.();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={s ? `Venta ${s.numero}` : 'Venta'} wide>
      {loading && !s ? <Loading /> : s && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
            <Badge tone={SALE_ESTADOS[s.estado][1]}>{SALE_ESTADOS[s.estado][0]}</Badge>
            <span className="text-slate-300">{s.cliente}{s.dni ? ` · DNI ${s.dni}` : ''}</span>
            <span className="text-slate-500">{CONDICION[s.condicion]} · {s.caja} · {s.usuario} · {fmtDateTime(s.created_at)}</span>
          </div>
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Producto</th><th className="text-right">Cant.</th><th className="text-right">Anulado</th><th className="text-right">P. unit.</th><th className="text-right">IVA</th><th className="text-right">Total</th>{voiding && <th className="w-28 text-right">Anular</th>}</tr></thead>
              <tbody>
                {s.items.map((i) => (
                  <tr key={i.id}>
                    <td className="text-white">{i.nombre_producto}</td>
                    <td className="num text-right">{fmtNum(i.cantidad)}</td>
                    <td className={`num text-right ${i.cantidad_anulada ? 'text-rose-300' : 'text-slate-600'}`}>{fmtNum(i.cantidad_anulada)}</td>
                    <td className="num text-right">{fmtMoney(i.precio_unitario)}</td>
                    <td className="num text-right text-slate-400">{Number(i.alicuota_iva)}%</td>
                    <td className="num text-right">{fmtMoney(i.total)}</td>
                    {voiding && (
                      <td className="text-right">
                        <input className="input num ml-auto h-9 w-20 text-right" type="number" min="0" max={i.cantidad - i.cantidad_anulada} placeholder="0"
                          value={qty[i.product_id] ?? ''} onChange={(e) => setQty({ ...qty, [i.product_id]: e.target.value })} aria-label={`Anular ${i.nombre_producto}`} />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <dl className="ml-auto grid max-w-xs grid-cols-2 gap-1 text-sm">
            <dt className="text-slate-400">Neto</dt><dd className="num text-right">{fmtMoney(s.subtotal)}</dd>
            {s.iva_vigente.map((v) => <Fragment key={v.alicuota}><dt className="text-slate-400">IVA {v.alicuota}% vigente</dt><dd className="num text-right">{fmtMoney(v.monto)}</dd></Fragment>)}
            {Number(s.descuento) > 0 && <><dt className="text-slate-400">Descuento</dt><dd className="num text-right">−{fmtMoney(s.descuento)}</dd></>}
            <dt className="font-semibold text-white">Total</dt><dd className="num text-right text-lg font-semibold text-white">{fmtMoney(s.total)}</dd>
          </dl>
          {(s.pagos.length > 0 || s.cuenta.length > 0) && (
            <ul className="space-y-1 text-sm">
              {s.pagos.map((p) => <li key={`p${p.id}`} className="flex justify-between rounded-lg bg-white/[0.03] px-3 py-1.5"><span>{p.concepto.toLowerCase()} · {p.metodo.toLowerCase()}</span><span className={`num ${p.monto < 0 ? 'text-rose-300' : ''}`}>{fmtMoney(p.monto)}</span></li>)}
              {s.cuenta.map((c) => <li key={`c${c.id}`} className="flex justify-between rounded-lg bg-white/[0.03] px-3 py-1.5"><span>Cta. cte. · {c.descripcion}</span><span className="num">{c.debe > 0 ? fmtMoney(c.debe) : `−${fmtMoney(c.haber)}`}</span></li>)}
            </ul>
          )}

          <div className="flex flex-wrap gap-2">
            <ReceiptActions tipo="venta" id={s.id} className="contents" />
            <a className="btn-ghost" href={`/imprimir/venta/${s.id}/ticket`} target="_blank" rel="noreferrer">Ticket 80 mm</a>
            {s.anulable && !voiding && (can('ventas.crear') || isAdmin) && <button className="btn-danger" onClick={() => setVoiding(true)}>Anular…</button>}
            {s.anulacion_bloqueada && (can('ventas.crear') || isAdmin) && (
              <button type="button" className="btn-danger cursor-not-allowed opacity-40" disabled aria-disabled="true"
                title={s.anulacion_bloqueada.mensaje} aria-describedby="void-locked">Anular…</button>
            )}
          </div>
          {s.anulacion_bloqueada && (
            // Visible text (not only a tooltip): on touch devices there is no hover
            <p id="void-locked" role="note" className="flex items-start gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-sm text-emerald-200">
              <span aria-hidden="true">🔒</span>
              <span>{s.anulacion_bloqueada.mensaje}<span className="block text-xs text-slate-400">{s.anulacion_bloqueada.motivo}{s.anulacion_bloqueada.fecha_revision ? ` · ${fmtDateTime(s.anulacion_bloqueada.fecha_revision)}` : ''}</span></span>
            </p>
          )}

          {voiding && s.anulable && (
            <form onSubmit={doVoid} className="space-y-3 rounded-2xl border border-rose-500/20 p-4">
              <p className="text-sm text-slate-300">Dejá las cantidades vacías para anular todo lo pendiente. {s.condicion === 'CONTADO' ? 'Se registra una devolución en efectivo en la caja.' : 'Se genera una nota de crédito en la cuenta corriente.'}</p>
              <Field label="Motivo"><input className="input" required value={motivo} onChange={(e) => setMotivo(e.target.value)} /></Field>
              {!isAdmin && (
                <Field label="Código de autorización del administrador">
                  <input className="input num text-center text-2xl tracking-[0.5em]" required inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="one-time-code"
                    value={codigo} onChange={(e) => setCodigo(e.target.value.replace(/\D/g, '').slice(0, 6))} />
                </Field>
              )}
              <ErrorBox error={err} />
              <div className="flex gap-2">
                <button className="btn-danger flex-1" disabled={busy}>{busy ? <Spinner /> : 'Confirmar anulación'}</button>
                <button type="button" className="btn-ghost" onClick={() => { setVoiding(false); setErr(null); }}>Volver</button>
              </div>
            </form>
          )}

          <section>
            <h3 className="mb-2 font-semibold text-white">Auditoría</h3>
            <ol className="space-y-1 text-xs text-slate-400">
              {s.auditoria.map((a) => <li key={a.id}>{fmtDateTime(a.created_at)} · {a.usuario} · <span className="text-slate-200">{a.accion.toLowerCase().replace('_', ' ')}</span>{a.detalle?.autorizado_por === 'codigo' ? ' · con código de autorización' : ''}{a.detalle?.motivo ? ` · ${a.detalle.motivo}` : ''}</li>)}
            </ol>
          </section>
        </div>
      )}
    </Modal>
  );
}
