import CustomerPicker from './CustomerPicker';
import { Field } from './ui';

/**
 * Customer of a PV order: registered (search with autocomplete, reuses CustomerPicker) or manual
 * (free data only for this order; no customer is created). Optional.
 *
 * value: { modo: 'REGISTRADO', customer: {...} | null } | { modo: 'MANUAL', nombre, telefono, documento, observaciones }
 * Use toCustomerPayload(value) to build the `cliente` the API expects.
 */
export const EMPTY_CUSTOMER = { modo: 'REGISTRADO', customer: null, nombre: '', telefono: '', documento: '', observaciones: '' };

/** From the detail (`cliente` of GET /transfers/:id) to the selector's value. */
export function customerToValue(c) {
  if (!c) return { ...EMPTY_CUSTOMER };
  if (c.tipo === 'REGISTRADO') {
    return { ...EMPTY_CUSTOMER, customer: { id: c.customer_id, nombre: c.nombre, dni: c.documento, telefono: c.telefono, email: c.email, direccion: c.direccion } };
  }
  return { ...EMPTY_CUSTOMER, modo: 'MANUAL', nombre: c.nombre || '', telefono: c.telefono || '', documento: c.documento || '', observaciones: c.observaciones || '' };
}

/** Value → `cliente` for the API (null = no customer). */
export function toCustomerPayload(v) {
  if (v.modo === 'REGISTRADO') return v.customer ? { tipo: 'REGISTRADO', customer_id: v.customer.id } : null;
  if (!v.nombre.trim()) return null;
  return { tipo: 'MANUAL', nombre: v.nombre, telefono: v.telefono || undefined, documento: v.documento || undefined, observaciones: v.observaciones || undefined };
}

/** Client-side error (the server validates it again), or null. */
export function customerError(v) {
  if (v.modo !== 'MANUAL') return null;
  const anyData = [v.telefono, v.documento, v.observaciones].some((x) => String(x || '').trim());
  if (anyData && !v.nombre.trim()) return 'Ingrese el nombre y apellido del cliente';
  if (v.telefono.trim() && !/^\+?[\d\s\-()]{6,40}$/.test(v.telefono.trim())) return 'Teléfono inválido: use solo números (puede incluir +, espacios o guiones)';
  return null;
}

export default function OrderCustomerSelector({ value, onChange }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  const err = customerError(value);
  return (
    <fieldset className="space-y-3 rounded-2xl border border-white/[0.07] p-3">
      <legend className="px-1 text-sm font-medium text-slate-300">Cliente <span className="text-xs font-normal text-slate-500">(opcional)</span></legend>
      <div className="flex flex-wrap gap-4 text-sm" role="radiogroup" aria-label="Tipo de cliente">
        {[['REGISTRADO', 'Cliente registrado'], ['MANUAL', 'Cliente manual']].map(([k, l]) => (
          <label key={k} className="flex cursor-pointer items-center gap-2 text-slate-200">
            <input type="radio" name="modo-cliente" className="accent-brand-400" checked={value.modo === k} onChange={() => onChange({ ...value, modo: k })} />{l}
          </label>
        ))}
      </div>
      {value.modo === 'REGISTRADO' ? (
        <CustomerPicker onlyActive value={value.customer} onSelect={(c) => onChange({ ...value, customer: c })} />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Nombre y apellido *"><input className="input" value={value.nombre} onChange={set('nombre')} maxLength={160} placeholder="Juan Pérez" /></Field>
          <Field label="Teléfono"><input className="input num" inputMode="tel" value={value.telefono} onChange={set('telefono')} maxLength={40} placeholder="3815551234" /></Field>
          <Field label="Documento"><input className="input num" value={value.documento} onChange={set('documento')} maxLength={20} placeholder="32123456" /></Field>
          <Field label="Observaciones"><input className="input" value={value.observaciones} onChange={set('observaciones')} maxLength={500} placeholder="Cliente ocasional" /></Field>
          <p className="text-xs text-slate-500 sm:col-span-2">Los datos quedan solo en este pedido: no se crea un cliente en la base.</p>
        </div>
      )}
      {err && <p className="text-xs text-rose-300">{err}</p>}
    </fieldset>
  );
}
