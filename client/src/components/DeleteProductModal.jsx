import { useEffect, useState } from 'react';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import Icon from './Icon';
import { ErrorBox, Modal, Spinner, useToast } from './ui';
import { fmtNum } from '../utils/format';

const CONFIRM_MSG = 'Esta acción eliminará definitivamente el producto y no podrá recuperarse. ¿Desea continuar?';

/**
 * Permanent deletion of a product (permission productos.eliminar). On open it asks the server whether the product
 * has history (GET /products/:id/delete-check): with history the deletion is blocked and, with productos.gestionar,
 * it offers to deactivate it instead. The server re-checks everything on DELETE (409 if history appeared meanwhile).
 */
export default function DeleteProductModal({ product, onClose, onDone }) {
  const { can } = useAuth();
  const toast = useToast();
  const [check, setCheck] = useState(null);
  const [busy, setBusy] = useState(null); // 'delete' | 'deactivate'
  const [err, setErr] = useState(null);

  useEffect(() => {
    let alive = true;
    api.get(`/products/${product.id}/delete-check`)
      .then(({ data }) => alive && setCheck(data))
      .catch((e) => alive && setErr(e));
    return () => { alive = false; };
  }, [product.id]);

  const remove = async () => {
    setBusy('delete'); setErr(null);
    try {
      await api.delete(`/products/${product.id}`);
      toast(`Producto ${product.sku} eliminado definitivamente`);
      onDone();
    } catch (e) {
      // history appeared between the check and the confirmation: switch to the blocked view
      if (e.status === 409 && e.details?.code === 'PRODUCT_HAS_HISTORY') setCheck((c) => ({ ...c, eliminable: false, referencias: e.details.referencias, activo: e.details.activo }));
      else setErr(e);
    } finally { setBusy(null); }
  };
  const deactivate = async () => {
    setBusy('deactivate'); setErr(null);
    try {
      await api.patch(`/products/${product.id}/estado`, { activo: false });
      toast(`Producto ${product.sku} desactivado`);
      onDone();
    } catch (e) { setErr(e); } finally { setBusy(null); }
  };

  const blocked = check && !check.eliminable;
  const footer = !check ? null : blocked ? (
    <div className="grid gap-2 sm:flex sm:justify-end">
      <button type="button" className="btn-ghost min-h-[48px]" onClick={onClose} disabled={Boolean(busy)}>Cerrar</button>
      {check.activo && can('productos.gestionar') && (
        <button type="button" className="btn-primary min-h-[48px]" onClick={deactivate} disabled={Boolean(busy)}>{busy === 'deactivate' ? <Spinner /> : 'Desactivar producto'}</button>
      )}
    </div>
  ) : (
    <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
      <button type="button" className="btn-ghost min-h-[48px]" onClick={onClose} disabled={Boolean(busy)}>Cancelar</button>
      <button type="button" className="min-h-[48px] rounded-xl bg-rose-600 px-4 font-semibold text-white transition-colors hover:bg-rose-500 disabled:opacity-60" onClick={remove} disabled={Boolean(busy)}>
        {busy === 'delete' ? <Spinner /> : 'Eliminar definitivamente'}
      </button>
    </div>
  );

  return (
    <Modal open onClose={busy ? () => {} : onClose} title="Eliminar producto" subtitle={`${product.sku} · ${product.nombre_producto}`} footer={footer}>
      {!check && !err && <div className="flex items-center gap-3 py-6 text-sm text-slate-400"><Spinner />Verificando historial del producto…</div>}
      {check && !blocked && (
        <div className="flex gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4">
          <Icon name="alert" className="mt-0.5 h-5 w-5 shrink-0 text-rose-300" />
          <div className="min-w-0 text-sm">
            <p className="font-medium text-white">{CONFIRM_MSG}</p>
            <p className="mt-2 break-words text-slate-300">Se eliminan también sus precios, proveedores asignados, descuentos e imágenes. El registro de auditoría se conserva.</p>
          </div>
        </div>
      )}
      {blocked && (
        <div className="space-y-3">
          <div className="flex gap-3 rounded-2xl border border-amber-400/30 bg-amber-400/10 p-4">
            <Icon name="alert" className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" />
            <p className="min-w-0 text-sm font-medium text-white">No es posible eliminar este producto porque posee información histórica asociada.</p>
          </div>
          <ul className="divide-y divide-white/[0.06] rounded-2xl border border-white/[0.07]" aria-label="Información histórica">
            {check.referencias.map((r) => (
              <li key={r.clave} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0 text-slate-300">{r.modulo}</span>
                <span className="num shrink-0 text-white">{fmtNum(r.cantidad)}</span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-slate-400">
            {check.activo
              ? (can('productos.gestionar') ? 'Puede desactivarlo: deja de ofrecerse en catálogos y pedidos y conserva todo su historial.' : 'Un usuario con permiso de gestión de productos puede desactivarlo.')
              : 'El producto ya está inactivo: no se ofrece en catálogos ni pedidos y conserva su historial.'}
          </p>
        </div>
      )}
      <ErrorBox error={err} />
    </Modal>
  );
}
