import { useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { useApi } from '../hooks/useApi';
import { useAuth } from '../context/AuthContext';
import { Loading } from '../components/ui';
import { fmtDate, fmtDateTime, fmtMoney, fmtNum } from '../utils/format';

/**
 * Documentos imprimibles (A4, fondo blanco): /imprimir/:tipo/:id/:doc
 *  - pedido/:id/picking        Lista de picking (lote + ubicación, en orden de recorrido, con casilla de control)
 *  - pedido/:id/remito         Remito de expedición
 *  - transferencia/:id/preparacion  Orden de preparación (plan FIFO/FEFO sugerido)
 *  - transferencia/:id/remito  Remito de transferencia (lo despachado, por lote)
 *  - caja/:id/cierre           Cierre de caja (saldo inicial, ventas efectivo, ingresos, gastos, retiros, esperado, contado, diferencia)
 */
const TITLES = {
  'pedido:picking': 'Lista de picking', 'pedido:remito': 'Remito',
  'transferencia:preparacion': 'Orden de preparación', 'transferencia:remito': 'Remito de transferencia',
  'venta:ticket': 'Comprobante de venta', 'caja:cierre': 'Cierre de caja',
};

export default function PrintDocument() {
  const { tipo, id, doc } = useParams();
  const { activeComplex } = useAuth();
  const isOrder = tipo === 'pedido';
  const isSale = tipo === 'venta';
  const isCash = tipo === 'caja';
  const main = useApi(isOrder ? `/orders/${id}` : isSale ? `/sales/${id}` : isCash ? `/cash-sessions/${id}/closing` : `/transfers/${id}`);
  const plan = useApi(`/transfers/${id}/picking-plan`, { skip: isOrder || isSale || isCash || doc !== 'preparacion' });
  const title = TITLES[`${tipo}:${doc}`];
  const ready = main.data && (isOrder || isSale || isCash || doc !== 'preparacion' || plan.data);

  useEffect(() => {
    document.title = `${title} ${main.data?.numero || `#${id}`}`;
    if (ready) { const t = setTimeout(() => window.print(), 300); return () => clearTimeout(t); }
    return undefined;
  }, [ready, title, id, main.data?.numero]);

  if (!title) return <p className="p-8">Documento inexistente.</p>;
  if (!ready) return <Loading />;
  const d = main.data;
  if (isSale) return <SaleTicket s={d} complejo={activeComplex?.nombre} />;
  if (isCash) return <CashClosingDoc s={d} complejo={activeComplex?.nombre} />;

  return (
    <div className="print-doc min-h-dvh bg-white text-[13px] text-slate-900">
      <div className="mx-auto max-w-[210mm] p-8 print:p-0">
        <div className="mb-6 flex items-center justify-between print:hidden">
          <button className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white" onClick={() => window.print()}>Imprimir / Guardar PDF</button>
          <button className="text-sm text-slate-500 underline" onClick={() => window.close()}>Cerrar</button>
        </div>

        <header className="flex items-start justify-between border-b-2 border-slate-900 pb-3">
          <div>
            <p className="text-xs uppercase tracking-widest text-slate-500">{activeComplex?.nombre || 'NodoLogístico'}</p>
            <h1 className="text-2xl font-bold">{title}</h1>
          </div>
          <div className="text-right">
            <p className="font-mono text-lg font-bold">{isOrder ? `${doc === 'remito' ? 'R' : 'P'}-${String(d.id).padStart(6, '0')}` : d.numero}</p>
            <p className="text-xs text-slate-500">Emitido {fmtDateTime(new Date().toISOString())}</p>
          </div>
        </header>

        <section className="my-4 grid grid-cols-2 gap-4 text-xs">
          {isOrder ? (
            <>
              <p><b>Cliente:</b> {d.razon_social || d.cliente}<br /><b>Canal:</b> {d.canal}</p>
              <p><b>Entrega:</b> {d.direccion_entrega || '—'}<br /><b>Pedido:</b> #{d.id} · {fmtDate(d.created_at)} · {d.estado}</p>
            </>
          ) : (
            <>
              <p><b>Destino:</b> {d.pos_codigo} · {d.punto_venta}<br /><b>Dirección:</b> {d.pos_direccion || '—'}
                {d.cliente && <><br /><b>Cliente:</b> {d.cliente.nombre}{d.cliente.documento ? ` · Doc. ${d.cliente.documento}` : ''}{d.cliente.telefono ? ` · Tel. ${d.cliente.telefono}` : ''}</>}</p>
              <p><b>Tipo:</b> {d.tipo_origen === 'PEDIDO_PUNTO_VENTA' ? 'Pedido de punto de venta' : 'Reposición del depósito'}<br /><b>Estado:</b> {d.estado}{plan.data ? ` · Política ${plan.data.politica}` : ''}</p>
            </>
          )}
        </section>

        {isOrder && doc === 'picking' && <OrderPicking order={d} />}
        {isOrder && doc === 'remito' && <OrderRemito order={d} />}
        {!isOrder && doc === 'preparacion' && <TransferPreparation plan={plan.data} />}
        {!isOrder && doc === 'remito' && <TransferRemito t={d} />}

        <footer className="mt-12 grid grid-cols-3 gap-8 text-center text-xs text-slate-500">
          {(doc === 'picking' || doc === 'preparacion' ? ['Preparó', 'Controló', 'Fecha y hora'] : ['Entregó', 'Recibió (firma y aclaración)', 'Fecha y hora']).map((l) => (
            <div key={l} className="border-t border-slate-400 pt-1">{l}</div>
          ))}
        </footer>
      </div>
    </div>
  );
}

const Th = ({ children, right }) => <th className={`border-b border-slate-300 py-1.5 text-left text-[11px] uppercase tracking-wider text-slate-500 ${right ? 'text-right' : ''}`}>{children}</th>;
const Td = ({ children, right, mono }) => <td className={`border-b border-slate-200 py-2 align-top ${right ? 'text-right' : ''} ${mono ? 'font-mono' : ''}`}>{children}</td>;

function OrderPicking({ order }) {
  const rows = order.items.flatMap((i) => i.asignaciones.map((a) => ({ ...a, producto: i.nombre_producto, sku: i.sku, um: i.unidad_medida })))
    .sort((a, b) => String(a.ubicacion_rack).localeCompare(String(b.ubicacion_rack)));
  return (
    <table className="w-full border-collapse">
      <thead><tr><Th>✓</Th><Th>Ubicación</Th><Th>Pasillo / Mód. / Niv. / Pos.</Th><Th>Producto</Th><Th>Lote · Vto.</Th><Th right>Cantidad</Th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <Td><span className="inline-block h-4 w-4 border border-slate-500" /></Td>
            <Td mono><b>{r.ubicacion_rack}</b></Td>
            <Td mono>{r.pasillo} / {r.modulo} / {r.nivel} / {r.posicion}</Td>
            <Td>{r.producto}<br /><span className="font-mono text-[11px] text-slate-500">{r.sku}</span></Td>
            <Td mono>{r.numero_lote}<br /><span className="text-[11px] text-slate-500">{fmtDate(r.fecha_vencimiento)}</span></Td>
            <Td right mono><b className="text-base">{fmtNum(r.cantidad)}</b> {r.um}</Td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function OrderRemito({ order }) {
  return (
    <table className="w-full border-collapse">
      <thead><tr><Th>Producto</Th><Th>Lotes</Th><Th right>Cantidad</Th><Th right>P. unit.</Th><Th right>Subtotal</Th></tr></thead>
      <tbody>
        {order.items.map((i) => (
          <tr key={i.id}>
            <Td>{i.nombre_producto}<br /><span className="font-mono text-[11px] text-slate-500">{i.sku}</span></Td>
            <Td mono>{i.asignaciones.map((a) => `${a.numero_lote} (${a.cantidad})`).join(', ') || '—'}</Td>
            <Td right mono>{fmtNum(i.cantidad_solicitada)} {i.unidad_medida}</Td>
            <Td right mono>{fmtMoney(i.precio_unitario)}</Td>
            <Td right mono>{fmtMoney(i.subtotal)}</Td>
          </tr>
        ))}
        <tr><td colSpan={4} className="pt-3 text-right font-semibold">Total</td><td className="pt-3 text-right font-mono text-base font-bold">{fmtMoney(order.total)}</td></tr>
      </tbody>
    </table>
  );
}

function TransferPreparation({ plan }) {
  const rows = plan.lineas.flatMap((l) => l.retiros.map((r, k) => ({ ...r, key: `${l.product_id}-${k}`, producto: l.nombre_producto, sku: l.sku, um: l.unidad_medida })))
    .sort((a, b) => a.codigo.localeCompare(b.codigo));
  const faltantes = plan.lineas.filter((l) => l.faltante > 0);
  return (
    <>
      <table className="w-full border-collapse">
        <thead><tr><Th>✓</Th><Th>Ubicación</Th><Th>Producto</Th><Th>Lote · Vto.</Th><Th right>Retirar</Th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <Td><span className="inline-block h-4 w-4 border border-slate-500" /></Td>
              <Td mono><b>{r.codigo}</b></Td>
              <Td>{r.producto}<br /><span className="font-mono text-[11px] text-slate-500">{r.sku}</span></Td>
              <Td mono>{r.numero_lote}<br /><span className="text-[11px] text-slate-500">{fmtDate(r.fecha_vencimiento)}</span></Td>
              <Td right mono><b className="text-base">{fmtNum(r.cantidad)}</b> {r.um}</Td>
            </tr>
          ))}
        </tbody>
      </table>
      {faltantes.length > 0 && (
        <p className="mt-4 border border-slate-900 p-2 text-xs"><b>Atención — sin stock suficiente:</b> {faltantes.map((f) => `${f.nombre_producto} (faltan ${f.faltante})`).join('; ')}</p>
      )}
      <p className="mt-3 text-[11px] text-slate-500">Plan sugerido al momento de imprimir. El sistema confirma los lotes definitivos al despachar.</p>
    </>
  );
}

function TransferRemito({ t }) {
  const out = t.movimientos.filter((m) => m.cantidad < 0);
  const byProduct = Object.fromEntries(t.items.map((i) => [i.product_id, i]));
  return (
    <table className="w-full border-collapse">
      <thead><tr><Th>Producto</Th><Th>Lote · Vto.</Th><Th>Ubicación origen</Th><Th right>Cantidad</Th></tr></thead>
      <tbody>
        {out.map((m) => (
          <tr key={m.id}>
            <Td>{byProduct[m.product_id]?.nombre_producto}<br /><span className="font-mono text-[11px] text-slate-500">{byProduct[m.product_id]?.sku}</span></Td>
            <Td mono>{m.numero_lote} · {fmtDate(m.fecha_vencimiento)}</Td>
            <Td mono>{m.ubicacion_rack}</Td>
            <Td right mono><b>{fmtNum(-m.cantidad)}</b></Td>
          </tr>
        ))}
        <tr><td colSpan={3} className="pt-3 text-right font-semibold">Total unidades</td><td className="pt-3 text-right font-mono font-bold">{fmtNum(out.reduce((a, m) => a - m.cantidad, 0))}</td></tr>
      </tbody>
    </table>
  );
}

/** Comprobante de venta (formato angosto, apto impresora térmica de 80 mm o A4). IVA discriminado vigente. */
function SaleTicket({ s, complejo }) {
  const vigentes = s.items.filter((i) => i.cantidad > i.cantidad_anulada);
  return (
    <div className="min-h-dvh bg-white text-[12px] text-slate-900">
      <div className="mx-auto max-w-[80mm] p-4 font-mono print:p-0">
        <div className="mb-3 flex justify-between print:hidden">
          <button className="rounded bg-slate-900 px-3 py-1 text-xs font-semibold text-white" onClick={() => window.print()}>Imprimir</button>
          <button className="text-xs underline" onClick={() => window.close()}>Cerrar</button>
        </div>
        <p className="text-center font-bold">{complejo || 'NodoLogístico'}</p>
        <p className="text-center">{s.pos_codigo} · {s.punto_venta}</p>
        {s.pos_direccion && <p className="text-center">{s.pos_direccion}</p>}
        <p className="mt-2 text-center font-bold">COMPROBANTE {s.numero}</p>
        <p className="text-center">{fmtDateTime(s.created_at)} · {s.caja} · {s.usuario}</p>
        <p className="mt-1">Cliente: {s.cliente}{s.dni ? ` (DNI ${s.dni})` : ''}</p>
        {s.estado !== 'CERRADA' && <p className="mt-1 text-center font-bold">*** {s.estado.replace('_', ' ')} ***</p>}
        <hr className="my-2 border-dashed border-slate-400" />
        {vigentes.map((i) => (
          <div key={i.id} className="mb-1">
            <p>{i.nombre_producto}</p>
            <p className="flex justify-between"><span>{i.cantidad - i.cantidad_anulada} x {fmtMoney(i.precio_unitario)} (IVA {Number(i.alicuota_iva)}%)</span><span>{fmtMoney(i.precio_unitario * (i.cantidad - i.cantidad_anulada))}</span></p>
          </div>
        ))}
        <hr className="my-2 border-dashed border-slate-400" />
        {Number(s.descuento) > 0 && <p className="flex justify-between"><span>Descuento</span><span>-{fmtMoney(s.descuento)}</span></p>}
        {s.iva_vigente.map((v) => <p key={v.alicuota} className="flex justify-between"><span>IVA contenido {v.alicuota}%</span><span>{fmtMoney(v.monto)}</span></p>)}
        <p className="flex justify-between text-base font-bold"><span>TOTAL</span><span>{fmtMoney(s.total)}</span></p>
        <p className="mt-1">Condición: {s.condicion.replace('_', ' ').toLowerCase()}</p>
        {s.pagos.map((p) => <p key={p.id} className="flex justify-between"><span>{p.concepto === 'DEVOLUCION' ? 'Devolución' : 'Pago'} {p.metodo.toLowerCase()}</span><span>{fmtMoney(p.monto)}</span></p>)}
        <p className="mt-3 text-center">Gracias por su compra</p>
      </div>
    </div>
  );
}

const CLOSING_LABEL = { CUADRADO: 'Cierre cuadrado', SOBRANTE: 'Sobrante de caja', FALTANTE: 'Faltante de caja' };

/** Cierre de caja imprimible (A4/ticket). Cifras del servidor: services/cashSession.js (misma fórmula que pantalla y reportes). */
function CashClosingDoc({ s, complejo }) {
  const rows = [
    ['Saldo inicial', s.monto_inicial, '+'], ['Ventas en efectivo', s.cobrado_efectivo, '+'], ['Ingresos de caja', s.ingresos_total, '+'],
    ['Gastos', s.gastos_total, '−'], ['Retiros', s.retiros_total, '−'],
  ];
  const cerrada = s.efectivo_declarado !== null && s.efectivo_declarado !== undefined;
  return (
    <div className="print-doc min-h-dvh bg-white text-[13px] text-slate-900">
      <div className="mx-auto max-w-[150mm] p-8 print:p-0">
        <div className="mb-6 flex items-center justify-between print:hidden">
          <button className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white" onClick={() => window.print()}>Imprimir / Guardar PDF</button>
          <button className="text-sm text-slate-500 underline" onClick={() => window.close()}>Cerrar</button>
        </div>
        <header className="border-b-2 border-slate-900 pb-3">
          <p className="text-xs uppercase tracking-widest text-slate-500">{complejo || 'NodoLogístico'} · {s.pos_codigo} · {s.punto_venta}</p>
          <h1 className="text-2xl font-bold">Cierre de caja · {s.caja} #{s.id}</h1>
          <p className="mt-1 text-xs text-slate-600">Apertura {fmtDateTime(s.abierta_at)} por {s.abierta_por}{s.cerrada_at ? ` · Cierre ${fmtDateTime(s.cerrada_at)} por ${s.cerrada_por}` : ' · Caja abierta'}</p>
        </header>
        <table className="mt-4 w-full border-collapse">
          <tbody>
            {rows.map(([k, v, sign]) => (
              <tr key={k} className="border-b border-slate-200"><td className="py-1.5">{sign} {k}</td><td className="py-1.5 text-right tabular-nums">{fmtMoney(v)}</td></tr>
            ))}
            <tr className="border-b-2 border-slate-900 font-bold"><td className="py-2">= Saldo esperado</td><td className="py-2 text-right tabular-nums">{fmtMoney(s.efectivo_esperado)}</td></tr>
            <tr className="border-b border-slate-200"><td className="py-1.5">Saldo contado</td><td className="py-1.5 text-right tabular-nums">{cerrada ? fmtMoney(s.efectivo_declarado) : '—'}</td></tr>
            <tr className="font-bold"><td className="py-2">Diferencia {s.estado_cierre ? `· ${CLOSING_LABEL[s.estado_cierre]}` : ''}</td>
              <td className="py-2 text-right tabular-nums">{cerrada ? `${s.diferencia > 0 ? '+' : ''}${fmtMoney(s.diferencia)}` : '—'}</td></tr>
          </tbody>
        </table>
        <p className="mt-3 text-xs text-slate-500">Ventas: {fmtNum(s.ventas_cantidad)} · {fmtMoney(s.ventas_total)} (todos los medios) · cobrado en otros medios {fmtMoney(s.cobrado_otros)}</p>
        {s.movimientos?.length > 0 && (
          <>
            <h2 className="mt-5 text-sm font-semibold">Ingresos y retiros</h2>
            <table className="mt-1 w-full border-collapse text-xs">
              <tbody>
                {s.movimientos.map((m) => (
                  <tr key={m.id} className="border-b border-slate-200"><td className="py-1">{fmtDateTime(m.created_at)}</td><td className="py-1">{m.tipo === 'INGRESO' ? 'Ingreso' : 'Retiro'} · {m.motivo}</td>
                    <td className="py-1">{m.usuario}</td><td className="py-1 text-right tabular-nums">{m.tipo === 'INGRESO' ? '+' : '−'} {fmtMoney(m.monto)}</td></tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        <div className="mt-12 grid grid-cols-2 gap-8 text-center text-xs text-slate-500">
          <p className="border-t border-slate-400 pt-1">Firma cajero</p><p className="border-t border-slate-400 pt-1">Firma responsable</p>
        </div>
      </div>
    </div>
  );
}
