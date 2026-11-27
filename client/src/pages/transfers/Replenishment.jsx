import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import TransferForm from '../../components/TransferForm';
import Icon from '../../components/Icon';
import { Empty, ErrorBox, Loading, PageHeader } from '../../components/ui';
import { fmtNum } from '../../utils/format';

/**
 * Sugerencias automáticas de reposición. Solo sugiere: el depósito revisa y convierte en
 * REPOSICION_DEPOSITO con el mismo formulario de alta (precargado).
 */
export default function Replenishment() {
  const { data, loading, error, reload } = useApi('/replenishment/suggestions');
  const [form, setForm] = useState(null);
  const nav = useNavigate();
  const { user } = useAuth();

  const groups = useMemo(() => {
    const m = new Map();
    for (const s of data || []) {
      if (!m.has(s.point_of_sale_id)) m.set(s.point_of_sale_id, { id: s.point_of_sale_id, codigo: s.pos_codigo, nombre: s.punto_venta, items: [] });
      m.get(s.point_of_sale_id).items.push(s);
    }
    return [...m.values()];
  }, [data]);

  const createFrom = (g) => setForm({
    point_of_sale_id: g.id,
    // Se propone lo que el depósito puede cubrir hoy; el usuario puede ajustar antes de confirmar
    items: Object.fromEntries(g.items.filter((s) => s.cubierto_por_deposito > 0).map((s) => [s.product_id, s.cubierto_por_deposito])),
  });

  return (
    <>
      <PageHeader
        title="Reposición sugerida"
        subtitle="Productos por debajo del stock mínimo en cada punto de venta. Sugerido = óptimo − actual − en camino. No genera movimientos hasta que confirmes."
        actions={<button className="btn-ghost" onClick={() => setForm({})}><Icon name="plus" />Reposición manual</button>}
      />
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : groups.length === 0 ? (
        <Empty icon="check" title="Todo en orden">Ningún punto de venta está por debajo de su stock mínimo.</Empty>
      ) : (
        <div className="space-y-6">
          {groups.map((g) => (
            <section key={g.id} className="card overflow-hidden">
              <header className="flex flex-col gap-3 border-b border-white/[0.06] p-5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="font-semibold text-white"><span className="num text-slate-500">{g.codigo}</span> {g.nombre}</h2>
                  <p className="text-sm text-slate-400">{g.items.length} producto{g.items.length > 1 ? 's' : ''} bajo mínimo</p>
                </div>
                <button className="btn-primary" onClick={() => createFrom(g)}>Crear reposición</button>
              </header>
              <div className="overflow-x-auto">
                <table className="tbl">
                  <thead><tr><th>Producto</th><th className="text-right">Actual</th><th className="text-right">Mín / Ópt</th><th className="text-right">En camino</th><th className="text-right">Sugerido</th><th className="text-right">Depósito</th></tr></thead>
                  <tbody>
                    {g.items.map((s) => (
                      <tr key={s.product_id}>
                        <td className="font-medium text-white">{s.nombre_producto}</td>
                        <td className={`num text-right ${s.stock_actual === 0 ? 'text-rose-300' : 'text-amber-300'}`}>{fmtNum(s.stock_actual)}</td>
                        <td className="num text-right text-slate-400">{s.stock_minimo} / {s.stock_optimo}</td>
                        <td className="num text-right text-slate-400">{fmtNum(s.en_camino)}</td>
                        <td className="num text-right text-lg font-semibold text-brand-300">{fmtNum(s.sugerido)}</td>
                        <td className={`num text-right ${s.disponible_deposito < s.sugerido ? 'text-rose-300' : 'text-slate-400'}`}>{fmtNum(s.disponible_deposito)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </div>
      )}
      {form && <TransferForm initial={form} onClose={() => setForm(null)} onCreated={() => { setForm(null); reload(); nav(`${user.rol === 'OPERARIO' ? '/picking' : '/app'}/transferencias?tab=reposiciones`); }} />}
    </>
  );
}
