import { useEffect, useState } from 'react';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { Badge, ErrorBox, Field, Loading, PageHeader, Spinner, useToast } from '../../components/ui';
import { fmtDateTime } from '../../utils/format';

const ESTADO = { VIGENTE: 'emerald', USADO: 'sky', EXPIRADO: 'slate', REVOCADO: 'rose' };

/**
 * Administración → Códigos de autorización. El código se muestra UNA vez (solo se guarda su hash),
 * vence según Configuración y se invalida al usarse.
 */
export default function AuthCodes() {
  const { data, loading, error, reload } = useApi('/authorization-codes');
  const [motivo, setMotivo] = useState('');
  const [code, setCode] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();

  useEffect(() => { if (!code) return undefined; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [code]);
  const left = code ? Math.max(0, Math.floor((new Date(String(code.fecha_expiracion).replace(' ', 'T')).getTime() - now) / 1000)) : 0;

  const generate = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { setCode((await api.post('/authorization-codes', { motivo })).data); setNow(Date.now()); setMotivo(''); reload(); } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  const revoke = async (id) => { try { await api.post(`/authorization-codes/${id}/revoke`); toast('Código revocado'); if (code?.id === id) setCode(null); reload(); } catch (e) { toast(e.message, 'rose'); } };

  return (
    <>
      <PageHeader title="Códigos de autorización" subtitle="Para que un cajero anule o modifique una venta cerrada. Un solo uso, con vencimiento." />
      <div className="grid gap-6 lg:grid-cols-[360px_minmax(0,1fr)]">
        {/* minmax(0,1fr) + min-w-0: a grid track never grows to the min-content of its table (page overflow) */}
        <section className="card min-w-0 p-5">
          {code && left > 0 ? (
            <div className="text-center">
              <p className="text-xs uppercase tracking-widest text-slate-500">Código</p>
              <p className="num my-3 select-all text-5xl font-bold tracking-[0.25em] text-white">{code.codigo}</p>
              <p className="num text-sm text-amber-300">Vence en {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</p>
              <p className="mt-2 text-xs text-slate-500">Dictáselo al cajero. No se vuelve a mostrar.</p>
              <button className="btn-ghost mt-4 w-full" onClick={() => setCode(null)}>Generar otro</button>
            </div>
          ) : (
            <form onSubmit={generate} className="space-y-3">
              <Field label="Motivo (opcional)"><input className="input" value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej.: anulación venta caja 2" /></Field>
              <ErrorBox error={err} />
              <button className="btn-primary btn-xl w-full" disabled={busy}>{busy ? <Spinner /> : 'Generar código'}</button>
            </form>
          )}
        </section>
        <section className="min-w-0">
          <ErrorBox error={error} />
          {loading && !data ? <Loading /> : (
            <div className="table-wrap">
              <table className="tbl">
                <thead><tr><th>Generado</th><th>Por</th><th>Motivo</th><th>Estado</th><th>Uso</th><th /></tr></thead>
                <tbody>
                  {data?.map((c) => (
                    <tr key={c.id}>
                      <td className="whitespace-nowrap text-slate-400">{fmtDateTime(c.fecha_generacion)}</td>
                      <td>{c.generado_por}</td>
                      <td className="text-slate-400">{c.motivo || '—'}</td>
                      <td><Badge tone={ESTADO[c.estado]}>{c.estado.toLowerCase()}</Badge></td>
                      <td className="text-slate-400">{c.usado_por ? `${c.usado_por} · ${c.venta}` : '—'}</td>
                      <td className="text-right">{c.estado === 'VIGENTE' && <button className="btn-danger min-h-[36px] px-3 text-xs" onClick={() => revoke(c.id)}>Revocar</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
