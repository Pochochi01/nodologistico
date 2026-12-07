import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { scopeBase, useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import { ErrorBox, Field, Loading, PageHeader, Spinner, useToast } from '../../components/ui';
import { fmtNum } from '../../utils/format';

const POLICIES = [
  { key: 'FEFO', title: 'FEFO', subtitle: 'First Expired, First Out', text: 'Sale primero lo que vence antes. Desempata por fecha de ingreso y recorrido del depósito. Recomendado para perecederos.' },
  { key: 'FIFO', title: 'FIFO', subtitle: 'First In, First Out', text: 'Sale primero lo que ingresó antes, sin mirar el vencimiento. Desempata por recorrido del depósito.' },
];

/** Administración → Configuración → Logística: política de rotación de inventario por complejo. */
export default function LogisticsSettings() {
  const { can, user } = useAuth();
  const base = scopeBase(user);
  const { data, loading, error, reload } = useApi('/settings/logistics');
  const [f, setF] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  const editable = can('logistica.configurar');

  useEffect(() => { if (data) setF({ ...data }); }, [data]);
  if (loading && !data) return <Loading />;
  if (!f) return <ErrorBox error={error} />;

  const dirty = ['inventory_rotation_method', 'bloquear_productos_vencidos', 'auth_code_minutos'].some((k) => String(f[k]) !== String(data[k]));
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await api.put('/settings/logistics', {
        inventory_rotation_method: f.inventory_rotation_method,
        bloquear_productos_vencidos: f.bloquear_productos_vencidos,
        auth_code_minutos: Number(f.auth_code_minutos),
      });
      toast('Configuración guardada. Aplica desde la próxima preparación.'); reload();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Configuración logística" subtitle="Aplica a todo el complejo: picking de pedidos, despachos a puntos de venta y disponibilidad."
        actions={editable && <button className="btn-primary" disabled={!dirty || busy} onClick={save}>{busy ? <Spinner /> : 'Guardar cambios'}</button>} />
      <ErrorBox error={err} />

      {data.vencidos?.lotes > 0 && (
        <div className="mb-6 flex flex-col gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-start gap-2 text-sm text-rose-100">
            <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
            Hay {fmtNum(data.vencidos.lotes)} lote(s) vencidos con {fmtNum(data.vencidos.unidades)} unidades en el depósito.
          </p>
          <Link to={`${base}/stock?vencidos=1`} className="btn-ghost min-h-[40px] shrink-0">Ver vencidos</Link>
        </div>
      )}

      <section>
        <h2 className="mb-3 font-semibold text-white">Política de rotación de inventario</h2>
        <div className="grid gap-4 md:grid-cols-2" role="radiogroup" aria-label="Política de rotación">
          {POLICIES.map((p) => {
            const active = f.inventory_rotation_method === p.key;
            return (
              <button key={p.key} type="button" role="radio" aria-checked={active} disabled={!editable}
                onClick={() => setF({ ...f, inventory_rotation_method: p.key })}
                className={`card p-5 text-left transition-[border-color,background-color] duration-150 ${active ? 'border-brand-400/60 bg-brand-400/[0.06]' : 'hover:bg-ink-850'}`}>
                <div className="flex items-center justify-between">
                  <span className="text-2xl font-bold tracking-tight text-white">{p.title}</span>
                  <span className={`grid h-6 w-6 place-items-center rounded-full border ${active ? 'border-brand-400 bg-brand-400 text-ink-950' : 'border-white/20'}`}>
                    {active && <Icon name="check" className="h-4 w-4" strokeWidth={3} />}
                  </span>
                </div>
                <p className="text-sm text-brand-300">{p.subtitle}</p>
                <p className="mt-3 text-sm text-slate-400">{p.text}</p>
              </button>
            );
          })}
        </div>
      </section>

      <section className="card mt-6 divide-y divide-white/[0.06]">
        <label className="flex cursor-pointer items-start justify-between gap-6 p-5">
          <span>
            <span className="block font-medium text-white">Bloquear productos vencidos</span>
            <span className="mt-1 block text-sm text-slate-400">Si está activo, el stock vencido no se reserva, no se despacha y no figura como disponible. Si se desactiva, FEFO lo despachará primero.</span>
          </span>
          <input type="checkbox" className="mt-1 h-5 w-5 shrink-0 accent-brand-400" disabled={!editable}
            checked={Boolean(f.bloquear_productos_vencidos)} onChange={(e) => setF({ ...f, bloquear_productos_vencidos: e.target.checked })} />
        </label>
        <div className="flex flex-col gap-3 p-5 sm:flex-row sm:items-end sm:justify-between">
          <span>
            <span className="block font-medium text-white">Validez de códigos de autorización</span>
            <span className="mt-1 block text-sm text-slate-400">Minutos que dura un código administrativo para anular ventas (módulo POS).</span>
          </span>
          <Field label="Minutos" className="sm:w-32">
            <input className="input num" type="number" min="1" max="1440" disabled={!editable} value={f.auth_code_minutos}
              onChange={(e) => setF({ ...f, auth_code_minutos: e.target.value })} />
          </Field>
        </div>
      </section>
    </>
  );
}
