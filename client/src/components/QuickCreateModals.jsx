import { useState } from 'react';
import { api } from '../services/api';
import { ErrorBox, Field, Modal, Spinner, useToast } from './ui';
import { PHONE_PREFIX, phoneDigits, phoneError } from '../utils/phone';

/**
 * Quick creation from the product form, without leaving it: provider, category and storage location.
 * Each one calls the SAME endpoint as its own module (POST /providers, POST /categories, POST /locations) with its
 * own permission, and returns the created record through onCreated so the form selects it.
 * They are rendered OUTSIDE the product <form> (no nested forms) and stack over the product modal: Escape and the
 * backdrop close only this one, so nothing typed in the product is lost.
 */
function QuickModal({ title, subtitle, onClose, busy, onSave, children, err, saveLabel }) {
  const footer = (
    <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
      <button type="button" className="btn-ghost min-h-[48px]" onClick={onClose} disabled={busy}>Cancelar</button>
      <button type="button" className="btn-primary min-h-[48px]" onClick={onSave} disabled={busy}>{busy ? <Spinner /> : saveLabel}</button>
    </div>
  );
  // Enter in any field saves (there is no <form>: it would be nested inside the product form)
  const onKeyDown = (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); onSave(); } };
  return (
    <Modal open onClose={busy ? () => {} : onClose} title={title} subtitle={subtitle} footer={footer}>
      <div className="space-y-4" onKeyDown={onKeyDown}>{children}<ErrorBox error={err} /></div>
    </Modal>
  );
}

function useSave(fn) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const run = async () => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return { busy, err, setErr, run };
}

export function ProviderQuickModal({ initial = '', onClose, onCreated }) {
  const [f, setF] = useState({ razon_social: initial, contacto: '', cuit: '', telefono: '', email: '', direccion: '', observaciones: '' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const toast = useToast();
  const s = useSave(async () => {
    if (!f.razon_social.trim()) throw new Error('Ingrese la razón social');
    const telErr = phoneError(f.telefono);
    if (telErr) throw new Error(`Teléfono: ${telErr}`);
    const { data } = await api.post('/providers', { ...f, telefono: phoneDigits(f.telefono) || null, pendiente_datos: !f.cuit.trim() });
    toast(`Proveedor «${f.razon_social.trim()}» creado${f.cuit.trim() ? '' : ' (CUIT pendiente)'}`);
    onCreated({ id: data.id, razon_social: f.razon_social.trim(), contacto: f.contacto || null, cuit: f.cuit || null, telefono: f.telefono || null, estado: 'ACTIVO', pendiente_datos: f.cuit.trim() ? 0 : 1 });
  });
  return (
    <QuickModal title="Nuevo proveedor" subtitle="Se selecciona en el producto al guardarlo" onClose={onClose} busy={s.busy} err={s.err} onSave={s.run} saveLabel="Crear proveedor">
      <Field label="Razón social *"><input className="input" autoFocus value={f.razon_social} onChange={set('razon_social')} maxLength={160} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nombre de contacto"><input className="input" value={f.contacto} onChange={set('contacto')} maxLength={120} /></Field>
        <Field label="CUIT"><input className="input num" value={f.cuit} onChange={set('cuit')} inputMode="numeric" placeholder="Opcional" maxLength={20} /></Field>
        <Field label={`Teléfono (${PHONE_PREFIX})`}><input className="input num" type="tel" inputMode="numeric" placeholder="11 2345 6789" value={f.telefono}
          onChange={(e) => setF({ ...f, telefono: e.target.value.replace(/[^\d\s\-()]/g, '') })} maxLength={16} /></Field>
        <Field label="Email"><input className="input" type="email" inputMode="email" value={f.email} onChange={set('email')} maxLength={160} /></Field>
      </div>
      <Field label="Dirección"><input className="input" value={f.direccion} onChange={set('direccion')} maxLength={200} /></Field>
      <Field label="Observaciones"><input className="input" value={f.observaciones} onChange={set('observaciones')} maxLength={500} /></Field>
      {!f.cuit.trim() && <p className="text-xs text-slate-400">Sin CUIT el proveedor queda «pendiente de completar»: se completa después desde Proveedores.</p>}
    </QuickModal>
  );
}

export function CategoryQuickModal({ initial = '', onClose, onCreated }) {
  const [nombre, setNombre] = useState(initial);
  const toast = useToast();
  const s = useSave(async () => {
    const n = nombre.trim();
    if (!n) throw new Error('Ingrese el nombre de la categoría');
    try {
      const { data } = await api.post('/categories', { nombre: n });
      toast(`Categoría «${n}» creada`);
      onCreated({ id: data.id, nombre: n });
    } catch (e) {
      if (e.status === 409) throw new Error(`Ya existe una categoría «${n}» (o una con el mismo nombre sin acentos): búsquela en la lista`);
      throw e;
    }
  });
  return (
    <QuickModal title="Nueva categoría" subtitle="Se selecciona en el producto al guardarla" onClose={onClose} busy={s.busy} err={s.err} onSave={s.run} saveLabel="Crear categoría">
      <Field label="Nombre *"><input className="input" autoFocus value={nombre} onChange={(e) => setNombre(e.target.value)} maxLength={80} /></Field>
    </QuickModal>
  );
}

const pad = (n) => String(n).padStart(2, '0');
/** Location code as the server derives it (storage_locations.codigo): pasillo-MM-NN-PP. */
export const locationCode = (f) => `${String(f.pasillo).trim().toUpperCase()}-${pad(f.modulo)}-${pad(f.nivel)}-${pad(f.posicion)}`;

/** One location (same endpoint as Racks: POST /locations). Calls onCreated(codigo); the parent reloads and selects it. */
export function LocationQuickModal({ onClose, onCreated }) {
  const [f, setF] = useState({ pasillo: '', modulo: 1, nivel: 1, posicion: 1, descripcion: '', capacidad: '' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const toast = useToast();
  const valid = /^[A-Za-z]{1,4}$/.test(f.pasillo.trim()) && [f.modulo, f.nivel, f.posicion].every((v) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 99);
  const s = useSave(async () => {
    if (!valid) throw new Error('Pasillo: 1 a 4 letras. Módulo, nivel y posición: números del 1 al 99');
    const codigo = locationCode(f);
    const { data } = await api.post('/locations', {
      pasillo: f.pasillo.trim().toUpperCase(), modulo: Number(f.modulo), nivel: Number(f.nivel), posicion: Number(f.posicion),
      descripcion: f.descripcion.trim() || null, capacidad: f.capacidad === '' ? null : Number(f.capacidad),
    });
    toast(data.creadas ? `Ubicación ${codigo} creada` : `La ubicación ${codigo} ya existía: se seleccionó`);
    await onCreated(codigo);
  });
  return (
    <QuickModal title="Nueva ubicación" subtitle={valid ? `Código: ${locationCode(f)}` : 'Pasillo · módulo · nivel · posición'} onClose={onClose} busy={s.busy} err={s.err} onSave={s.run} saveLabel="Crear ubicación">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Pasillo *"><input className="input num uppercase" autoFocus value={f.pasillo} onChange={set('pasillo')} maxLength={4} placeholder="A" autoCapitalize="characters" /></Field>
        <Field label="Módulo (rack) *"><input className="input num" type="number" inputMode="numeric" min="1" max="99" value={f.modulo} onChange={set('modulo')} /></Field>
        <Field label="Nivel *"><input className="input num" type="number" inputMode="numeric" min="1" max="99" value={f.nivel} onChange={set('nivel')} /></Field>
        <Field label="Posición *"><input className="input num" type="number" inputMode="numeric" min="1" max="99" value={f.posicion} onChange={set('posicion')} /></Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Descripción"><input className="input" value={f.descripcion} onChange={set('descripcion')} maxLength={160} placeholder="Ej.: Rack bebidas, nivel 2" /></Field>
        <Field label="Capacidad (unidades)"><input className="input num" type="number" inputMode="numeric" min="1" value={f.capacidad} onChange={set('capacidad')} placeholder="Sin límite" /></Field>
      </div>
    </QuickModal>
  );
}
