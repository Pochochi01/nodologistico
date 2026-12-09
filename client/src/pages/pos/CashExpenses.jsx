import { useEffect, useState } from 'react';
import { api } from '../../services/api';
import { useApi, useLiveEvents } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import { Empty, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, Tabs, useToast } from '../../components/ui';
import { fmtDateTime, fmtMoney, fmtNum } from '../../utils/format';
import { optimizeImage } from '../../utils/imageOptimize';

/**
 * Caja → Gastos. Operating expenses of the OPEN cash session (server: services/cashExpenses.js).
 * Only the current session is listed; editing and deleting are possible while it stays open.
 * Expenses reduce the expected cash of the session (shown at the top and in the closing).
 */
export default function CashExpenses() {
  const { can } = useAuth();
  const regs = useApi('/registers');
  const [regId, setRegId] = useState(null);
  const withSession = (regs.data || []).filter((r) => r.session_id);
  const reg = regs.data?.find((r) => r.id === regId) || withSession[0] || regs.data?.[0];
  const list = useApi(reg ? `/registers/${reg.id}/expenses` : null, { skip: !reg });
  const summary = useApi(reg?.session_id ? `/registers/${reg.id}/session` : null, { skip: !reg?.session_id });
  const [edit, setEdit] = useState(null); // null | 'new' | expense
  const [view, setView] = useState(null);
  const reload = () => { list.reload(); summary.reload(); regs.reload(); };
  useLiveEvents((ev) => { if (ev.type === 'expense' || ev.type === 'register') reload(); }, 'sale');
  const canEdit = can('gastos.gestionar');

  if (regs.loading && !regs.data) return <Loading />;
  if (!regs.data?.length) return <Empty icon="store" title="No hay cajas">Un administrador debe crear una caja para este punto de venta.</Empty>;
  const data = list.data;
  const open = Boolean(data?.session);

  return (
    <>
      <PageHeader title="Gastos de caja" subtitle="Gastos pagados con el efectivo de la caja abierta. Se descuentan de la recaudación esperada."
        actions={open && canEdit && <button type="button" className="btn-primary" onClick={() => setEdit('new')}><Icon name="plus" />Nuevo gasto</button>} />
      {regs.data.length > 1 && (
        <Tabs value={reg.id} onChange={setRegId} tabs={regs.data.map((r) => ({ key: r.id, label: `${r.pos_codigo} · ${r.nombre}${r.session_id ? '' : ' (cerrada)'}` }))} />
      )}
      <ErrorBox error={list.error} />
      {list.loading && !data ? <Loading /> : !open ? (
        <Empty icon="store" title={`${reg.nombre} está cerrada`}>Abrí la caja desde el POS para registrar gastos. Los gastos de cajas cerradas forman parte de su rendición y no se pueden modificar.</Empty>
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
            <Tile k="Caja abierta" v={`${data.session.caja} #${data.session.id}`} hint={`desde ${fmtDateTime(data.session.abierta_at)}`} />
            <Tile k="Gastos registrados" v={fmtNum(data.gastos.length)} />
            <Tile k="Total de gastos" v={fmtMoney(data.total)} tone="text-rose-300" />
            <Tile k="Efectivo esperado" v={summary.data ? fmtMoney(summary.data.efectivo_esperado) : '…'} hint="inicial + ventas efectivo + ingresos − gastos − retiros" tone="text-brand-300" />
          </div>
          {data.gastos.length === 0 ? (
            <Empty icon="tag" title="Sin gastos en esta caja">{canEdit ? 'Registrá cada gasto pagado con efectivo de la caja, con su comprobante si lo tenés.' : 'No tenés permiso para registrar gastos.'}</Empty>
          ) : (
            <ul className="space-y-2">
              {data.gastos.map((g) => (
                <li key={g.id} className="card flex items-center gap-3 p-3">
                  {g.comprobante_url ? (
                    <button type="button" onClick={() => setView(g)} className="h-14 w-14 shrink-0 overflow-hidden rounded-xl bg-white/5" aria-label={`Ver comprobante de ${g.concepto}`}>
                      <img src={g.comprobante_url.thumb} alt="" className="h-full w-full object-cover" loading="lazy" />
                    </button>
                  ) : <span className="grid h-14 w-14 shrink-0 place-items-center rounded-xl bg-white/[0.03] text-slate-600"><Icon name="tag" /></span>}
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 font-medium leading-snug text-white">{g.concepto}</p>
                    <p className="num font-semibold text-rose-300 sm:hidden">− {fmtMoney(g.monto)}</p>
                    <p className="truncate text-xs text-slate-500">{fmtDateTime(g.fecha)} · {g.usuario}{g.observaciones ? ` · ${g.observaciones}` : ''}</p>
                  </div>
                  <p className="num hidden shrink-0 font-semibold text-rose-300 sm:block">− {fmtMoney(g.monto)}</p>
                  {canEdit && <button type="button" className="btn-ghost h-10 shrink-0 px-3 text-xs" onClick={() => setEdit(g)} aria-label={`Editar ${g.concepto}`}>Editar</button>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {edit && <ExpenseForm registerId={reg.id} expense={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      {view && <ReceiptViewer expense={view} onClose={() => setView(null)} />}
    </>
  );
}

const Tile = ({ k, v, hint, tone = 'text-white' }) => (
  <div className="card p-3 sm:p-4">
    <p className="truncate text-[11px] uppercase tracking-wider text-slate-500">{k}</p>
    <p className={`num mt-1 break-words text-base font-semibold sm:text-lg ${tone}`}>{v}</p>
    {hint && <p className="truncate text-xs text-slate-500">{hint}</p>}
  </div>
);

const nowLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

/** New / edit expense, with optional receipt (camera on phones), preview and client-side optimization. */
function ExpenseForm({ registerId, expense, onClose, onSaved }) {
  const [f, setF] = useState({
    fecha: expense ? String(expense.fecha).replace(' ', 'T').slice(0, 16) : nowLocal(),
    concepto: expense?.concepto || '', monto: expense ? String(expense.monto) : '', observaciones: expense?.observaciones || '',
  });
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(expense?.comprobante_url?.url || null);
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const toast = useToast();
  useEffect(() => () => { if (preview?.startsWith('blob:')) URL.revokeObjectURL(preview); }, [preview]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const pick = async (e) => {
    const raw = e.target.files?.[0];
    e.target.value = '';
    if (!raw) return;
    if (!/^image\/(jpeg|png|webp)$/.test(raw.type)) { setErr(new Error('Formato no admitido: use JPG, PNG o WEBP')); return; }
    const opt = await optimizeImage(raw, { maxWidth: 1600, quality: 0.85 });
    setFile(opt); setRemove(false); setErr(null);
    setPreview(URL.createObjectURL(opt));
  };

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    const fd = new FormData();
    Object.entries(f).forEach(([k, v]) => fd.append(k, v));
    if (file) fd.append('imagen', file);
    if (remove) fd.append('quitar_comprobante', '1');
    try {
      if (expense) await api.put(`/cash-expenses/${expense.id}`, fd, { timeout: 60000 });
      else await api.post(`/registers/${registerId}/expenses`, fd, { timeout: 60000 });
      toast(expense ? 'Gasto actualizado' : 'Gasto registrado');
      onSaved();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  const del = async () => {
    setBusy(true); setErr(null);
    try { await api.delete(`/cash-expenses/${expense.id}`); toast('Gasto eliminado'); onSaved(); } catch (e2) { setErr(e2); setBusy(false); }
  };

  const footer = (
    <div className="space-y-2">
      <ErrorBox error={err} />
      <div className="flex items-center gap-2">
        {expense && (confirmDel
          ? <button type="button" className="btn-danger" disabled={busy} onClick={del}>Confirmar eliminación</button>
          : <button type="button" className="btn-ghost text-rose-300" onClick={() => setConfirmDel(true)}>Eliminar</button>)}
        <span className="flex-1" />
        <button type="button" className="btn-ghost" onClick={onClose}>Cancelar</button>
        <button type="submit" form="expense-form" className="btn-primary" disabled={busy}>{busy ? <Spinner /> : 'Guardar'}</button>
      </div>
    </div>
  );

  return (
    <Modal open onClose={onClose} title={expense ? 'Editar gasto' : 'Nuevo gasto'} footer={footer}>
      <form id="expense-form" onSubmit={submit} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Fecha y hora"><input className="input" type="datetime-local" required value={f.fecha} onChange={set('fecha')} /></Field>
          <Field label="Importe"><input className="input num" type="number" min="0.01" step="0.01" inputMode="decimal" required value={f.monto} onChange={set('monto')} placeholder="0,00" /></Field>
        </div>
        <Field label="Concepto"><input className="input" required maxLength={160} value={f.concepto} onChange={set('concepto')} placeholder="Ej.: flete, limpieza, insumos" /></Field>
        <Field label="Observaciones (opcional)"><textarea className="input min-h-[72px]" maxLength={500} value={f.observaciones} onChange={set('observaciones')} /></Field>
        <div>
          <span className="label">Comprobante (opcional)</span>
          {preview && !remove ? (
            <div className="relative overflow-hidden rounded-xl border border-white/10 bg-black/30">
              <img src={preview} alt="Vista previa del comprobante" className="max-h-64 w-full object-contain" />
              <button type="button" className="absolute right-2 top-2 rounded-lg bg-ink-950/80 p-2 text-slate-200" onClick={() => { setFile(null); setRemove(Boolean(expense?.comprobante)); setPreview(null); }} aria-label="Quitar comprobante"><Icon name="x" /></button>
            </div>
          ) : (
            <label className="flex min-h-[88px] cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-white/15 text-sm text-slate-400 hover:border-brand-400/40">
              <Icon name="inbox" />
              <span>Sacar foto o elegir imagen</span>
              <span className="text-xs text-slate-500">JPG, PNG o WEBP · se optimiza automáticamente</span>
              <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="sr-only" onChange={pick} />
            </label>
          )}
        </div>
      </form>
    </Modal>
  );
}

export function ReceiptViewer({ expense, onClose }) {
  return (
    <Modal open onClose={onClose} title={expense.concepto} subtitle={`${fmtMoney(expense.monto)} · ${fmtDateTime(expense.fecha)}`} wide>
      <a href={expense.comprobante_url.url} target="_blank" rel="noreferrer" className="block">
        <img src={expense.comprobante_url.url} alt={`Comprobante de ${expense.concepto}`} className="mx-auto max-h-[70dvh] w-auto rounded-xl object-contain" />
      </a>
      <p className="mt-2 text-center text-xs text-slate-500">Tocá la imagen para abrirla en tamaño completo.</p>
    </Modal>
  );
}
