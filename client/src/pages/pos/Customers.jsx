import { useState } from 'react';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { useSmartSearch } from '../../hooks/useSmartSearch';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import ReceiptActions from '../../components/ReceiptActions';
import { Badge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, useToast } from '../../components/ui';
import { fmtDateTime, fmtMoney } from '../../utils/format';

const TIPO_MOV = { VENTA: ['Venta', 'amber'], PAGO: ['Pago', 'emerald'], NOTA_CREDITO: ['Nota de crédito', 'sky'], AJUSTE: ['Ajuste', 'violet'] };

/** Clientes → Cuenta corriente: búsqueda, alta/edición, estado de cuenta, cobranzas y ajustes. */
export default function Customers() {
  const { can } = useAuth();
  const search = useSmartSearch();
  const [conSaldo, setConSaldo] = useState(false);
  const { data, loading, error, reload } = useApi('/customers', { params: { q: search.query || undefined, con_saldo: conSaldo ? 1 : undefined } });
  const [editing, setEditing] = useState(null);
  const [account, setAccount] = useState(null);

  return (
    <>
      <PageHeader title="Clientes" subtitle="Clientes de mostrador y su cuenta corriente."
        actions={can('clientes.crear') && <button className="btn-primary" onClick={() => setEditing({})}><Icon name="plus" />Nuevo cliente</button>} />
      <div className="mb-4 flex flex-col gap-3 sm:flex-row">
        <label className="relative flex-1">
          <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input className="input pl-10" placeholder="DNI, nombre, teléfono o email" value={search.text} onChange={search.onChange} aria-label="Buscar" />
        </label>
        <label className="btn-ghost cursor-pointer"><input type="checkbox" className="accent-brand-400" checked={conSaldo} onChange={(e) => setConSaldo(e.target.checked)} /> Con saldo</label>
      </div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data?.length === 0 ? <Empty icon="users" title="Sin clientes para el filtro" /> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Cliente</th><th>DNI / CUIT</th><th>Contacto</th><th className="text-right">Límite</th><th className="text-right">Saldo</th><th /></tr></thead>
            <tbody>
              {data?.map((c) => (
                <tr key={c.id}>
                  <td className="text-white">{c.nombre}{c.tipo === 'OCASIONAL' && <Badge className="ml-2">ocasional</Badge>}</td>
                  <td className="num">{c.dni || '—'}</td>
                  <td className="text-slate-400">{[c.telefono, c.email].filter(Boolean).join(' · ') || '—'}</td>
                  <td className="num text-right text-slate-400">{c.limite_credito === null ? 'Sin cta. cte.' : fmtMoney(c.limite_credito)}</td>
                  <td className={`num text-right ${c.saldo > 0 ? 'text-amber-300' : c.saldo < 0 ? 'text-emerald-300' : 'text-slate-500'}`}>{fmtMoney(c.saldo)}</td>
                  <td className="space-x-2 whitespace-nowrap text-right">
                    {(can('pagos.gestionar') || can('ventas.ver')) && <button className="btn-ghost min-h-[36px] px-3 text-xs" onClick={() => setAccount(c.id)}>Cuenta</button>}
                    {can('clientes.editar') && <button className="btn-ghost min-h-[36px] px-3 text-xs" onClick={() => setEditing(c)}>{c.tipo === 'OCASIONAL' ? 'Registrar' : 'Editar'}</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <CustomerForm customer={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {account && <AccountModal id={account} onClose={() => { setAccount(null); reload(); }} />}
    </>
  );
}

function CustomerForm({ customer, onClose, onSaved }) {
  const isNew = !customer.id;
  const [f, setF] = useState({ nombre: '', dni: '', telefono: '', email: '', direccion: '', ...customer, limite_credito: customer.limite_credito ?? '' });
  const [ctaCte, setCtaCte] = useState(customer.limite_credito !== null && customer.limite_credito !== undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    const body = { ...f, limite_credito: ctaCte ? Number(f.limite_credito || 0) : null };
    try {
      if (isNew) await api.post('/customers', body); else await api.put(`/customers/${customer.id}`, body);
      toast('Cliente guardado'); onSaved();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={isNew ? 'Nuevo cliente' : customer.tipo === 'OCASIONAL' ? 'Registrar cliente ocasional' : 'Editar cliente'}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Nombre / Razón social"><input className="input" required value={f.nombre} onChange={set('nombre')} /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="DNI / CUIT"><input className="input num" required inputMode="numeric" value={f.dni || ''} onChange={set('dni')} /></Field>
          <Field label="Teléfono"><input className="input num" inputMode="tel" value={f.telefono || ''} onChange={set('telefono')} /></Field>
        </div>
        <Field label="Email"><input className="input" type="email" value={f.email || ''} onChange={set('email')} /></Field>
        <Field label="Dirección"><input className="input" value={f.direccion || ''} onChange={set('direccion')} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand-400" checked={ctaCte} onChange={(e) => setCtaCte(e.target.checked)} />Habilitar cuenta corriente</label>
        {ctaCte && <Field label="Límite de crédito"><input className="input num" type="number" min="0" step="0.01" required value={f.limite_credito} onChange={set('limite_credito')} /></Field>}
        <ErrorBox error={err} />
        <button className="btn-primary w-full" disabled={busy}>{busy ? <Spinner /> : 'Guardar'}</button>
      </form>
    </Modal>
  );
}

function AccountModal({ id, onClose }) {
  const { can } = useAuth();
  const { data: a, loading, reload } = useApi(`/customers/${id}/account`);
  const regs = useApi('/registers', { skip: !can('pagos.gestionar') });
  const openRegs = (regs.data || []).filter((r) => r.session_id);
  const [pay, setPay] = useState({ register_id: '', metodo: 'EFECTIVO', monto: '', observaciones: '' });
  const [receipt, setReceipt] = useState(null); // { id, numero } of the payment whose receipt is shown
  const [adj, setAdj] = useState({ lado: 'HABER', monto: '', motivo: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();

  const doPay = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const { data } = await api.post(`/customers/${id}/payments`, { ...pay, register_id: Number(pay.register_id || openRegs[0]?.id), monto: Number(pay.monto) });
      toast(`Cobranza registrada (${data.recibo}). Saldo: ${fmtMoney(data.saldo)}`); setPay({ ...pay, monto: '', observaciones: '' }); reload();
      setReceipt({ id: data.payment_id, numero: data.recibo });
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  const doAdj = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await api.post(`/customers/${id}/adjustments`, { ...adj, monto: Number(adj.monto) }); toast('Ajuste registrado'); setAdj({ lado: 'HABER', monto: '', motivo: '' }); reload(); }
    catch (e2) { setErr(e2); } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={a ? `Cuenta corriente · ${a.nombre}` : 'Cuenta corriente'} wide>
      {loading && !a ? <Loading /> : a && (
        <div className="space-y-5">
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-xl bg-white/[0.03] p-3"><p className="text-xs text-slate-500">Saldo</p><p className={`num text-xl font-semibold ${a.saldo > 0 ? 'text-amber-300' : 'text-emerald-300'}`}>{fmtMoney(a.saldo)}</p></div>
            <div className="rounded-xl bg-white/[0.03] p-3"><p className="text-xs text-slate-500">Límite</p><p className="num text-xl font-semibold text-white">{a.limite_credito === null ? '—' : fmtMoney(a.limite_credito)}</p></div>
            <div className="rounded-xl bg-white/[0.03] p-3"><p className="text-xs text-slate-500">Disponible</p><p className="num text-xl font-semibold text-white">{a.disponible === null ? '—' : fmtMoney(a.disponible)}</p></div>
          </div>

          {can('pagos.gestionar') && a.saldo > 0 && (
            openRegs.length ? (
              <form onSubmit={doPay} className="flex flex-col gap-2 rounded-2xl border border-white/[0.07] p-4 sm:flex-row sm:items-end">
                {openRegs.length > 1 && (
                  <Field label="Caja"><select className="input" value={pay.register_id} onChange={(e) => setPay({ ...pay, register_id: e.target.value })}>{openRegs.map((r) => <option key={r.id} value={r.id}>{r.pos_codigo} · {r.nombre}</option>)}</select></Field>
                )}
                <Field label="Método"><select className="input" value={pay.metodo} onChange={(e) => setPay({ ...pay, metodo: e.target.value })}>{['EFECTIVO', 'TARJETA', 'TRANSFERENCIA', 'OTRO'].map((m) => <option key={m}>{m}</option>)}</select></Field>
                <Field label="Monto" className="flex-1"><input className="input num" type="number" min="0.01" max={a.saldo} step="0.01" required value={pay.monto} onChange={(e) => setPay({ ...pay, monto: e.target.value })} /></Field>
                <Field label="Observaciones" className="flex-1"><input className="input" maxLength={255} value={pay.observaciones} onChange={(e) => setPay({ ...pay, observaciones: e.target.value })} placeholder="Opcional: sale en el recibo" /></Field>
                <button className="btn-primary" disabled={busy}>{busy ? <Spinner /> : 'Registrar cobranza'}</button>
              </form>
            ) : <p className="text-sm text-slate-400">Para cobrar, abrí una caja en el POS.</p>
          )}
          {can('ventas.anular') && (
            <form onSubmit={doAdj} className="flex flex-col gap-2 rounded-2xl border border-violet-400/20 p-4 sm:flex-row sm:items-end">
              <Field label="Ajuste"><select className="input" value={adj.lado} onChange={(e) => setAdj({ ...adj, lado: e.target.value })}><option value="HABER">A favor (reduce saldo)</option><option value="DEBE">En contra (aumenta saldo)</option></select></Field>
              <Field label="Monto"><input className="input num" type="number" min="0.01" step="0.01" required value={adj.monto} onChange={(e) => setAdj({ ...adj, monto: e.target.value })} /></Field>
              <Field label="Motivo" className="flex-1"><input className="input" required value={adj.motivo} onChange={(e) => setAdj({ ...adj, motivo: e.target.value })} /></Field>
              <button className="btn-ghost" disabled={busy}>Ajustar</button>
            </form>
          )}
          <ErrorBox error={err} />
          {receipt && (
            <div className="flex flex-col gap-2 rounded-2xl border border-emerald-400/30 bg-emerald-400/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-emerald-200">Recibo {receipt.numero}</p>
              <ReceiptActions tipo="pago" id={receipt.id} compact />
            </div>
          )}

          <div className="table-wrap max-h-[45vh]">
            <table className="tbl">
              <thead><tr><th>Fecha</th><th>Movimiento</th><th>Detalle</th><th className="text-right">Debe</th><th className="text-right">Haber</th><th className="text-right">Saldo</th></tr></thead>
              <tbody>
                {a.movimientos.map((m) => (
                  <tr key={m.id}>
                    <td className="whitespace-nowrap text-slate-400">{fmtDateTime(m.created_at)}</td>
                    <td><Badge tone={TIPO_MOV[m.tipo][1]}>{TIPO_MOV[m.tipo][0]}</Badge></td>
                    <td className="text-slate-300">{m.descripcion}
                      {m.tipo === 'PAGO' && m.payment_id && (
                        <button type="button" className="ml-2 text-xs text-brand-300 underline hover:text-brand-200"
                          onClick={() => setReceipt({ id: m.payment_id, numero: `R-${String(m.payment_id).padStart(8, '0')}` })}>Recibo</button>
                      )}
                    </td>
                    <td className="num text-right">{m.debe > 0 ? fmtMoney(m.debe) : ''}</td>
                    <td className="num text-right">{m.haber > 0 ? fmtMoney(m.haber) : ''}</td>
                    <td className="num text-right text-white">{fmtMoney(m.saldo)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}
