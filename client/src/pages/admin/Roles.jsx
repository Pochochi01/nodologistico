import { useMemo, useState } from 'react';
import { api } from '../../services/api';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import { Badge, ErrorBox, Field, Loading, Modal, PageHeader, Spinner, useToast } from '../../components/ui';

const AMBITOS = { TODOS: 'Todos', DEPOSITO: 'Depósito', PUNTO_VENTA: 'Punto de venta' };

/** Administración → Roles y permisos (RBAC configurable por complejo). */
export default function Roles() {
  const { can } = useAuth();
  const { data, loading, error, reload } = useApi('/roles');
  const perms = useApi('/permissions');
  const [editing, setEditing] = useState(null);
  const editable = can('roles.gestionar');

  return (
    <>
      <PageHeader title="Roles y permisos" subtitle="Definí qué puede hacer cada rol. Los cambios aplican de inmediato a los usuarios asignados."
        actions={editable && <button className="btn-primary" onClick={() => setEditing({})}><Icon name="plus" />Nuevo rol</button>} />
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data?.map((r) => (
            <article key={r.id} className={`card flex flex-col p-5 ${r.activo ? '' : 'opacity-60'}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate font-semibold text-white">{r.nombre}</h3>
                  <p className="mt-0.5 line-clamp-2 text-sm text-slate-400">{r.descripcion || '—'}</p>
                </div>
                {r.es_sistema ? <Badge tone="violet">Sistema</Badge> : <Badge>{AMBITOS[r.ambito]}</Badge>}
              </div>
              <p className="mt-4 text-xs text-slate-500">{r.permisos.length} permisos · {r.usuarios} usuario{r.usuarios === 1 ? '' : 's'}</p>
              <button className="btn-ghost mt-4" onClick={() => setEditing(r)}>{r.es_sistema || !editable ? 'Ver permisos' : 'Editar'}</button>
            </article>
          ))}
        </div>
      )}
      {editing && perms.data && (
        <RoleForm role={editing} catalog={perms.data} readOnly={!editable || Boolean(editing.es_sistema)}
          onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />
      )}
    </>
  );
}

function RoleForm({ role, catalog, readOnly, onClose, onSaved }) {
  const isNew = !role.id;
  const [f, setF] = useState({ nombre: '', descripcion: '', ambito: 'TODOS', activo: 1, ...role, permisos: new Set(role.permisos || []) });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();

  const modules = useMemo(() => {
    const m = new Map();
    for (const p of catalog) { if (!m.has(p.modulo)) m.set(p.modulo, []); m.get(p.modulo).push(p); }
    return [...m.entries()];
  }, [catalog]);

  const toggle = (codes, on) => {
    const s = new Set(f.permisos);
    for (const c of codes) (on ? s.add(c) : s.delete(c));
    setF({ ...f, permisos: s });
  };

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    const body = { nombre: f.nombre, descripcion: f.descripcion, ambito: f.ambito, activo: f.activo, permisos: [...f.permisos] };
    try {
      if (isNew) await api.post('/roles', body); else await api.put(`/roles/${role.id}`, body);
      toast('Rol guardado'); onSaved();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };

  const remove = async () => {
    if (!window.confirm(`¿Dar de baja el rol "${role.nombre}"?`)) return;
    try { await api.delete(`/roles/${role.id}`); toast('Rol dado de baja'); onSaved(); } catch (e) { setErr(e); }
  };

  return (
    <Modal open onClose={onClose} title={isNew ? 'Nuevo rol' : role.nombre} wide>
      <form onSubmit={submit} className="space-y-5">
        {readOnly && role.es_sistema ? (
          <p className="rounded-xl bg-violet-400/10 px-4 py-3 text-sm text-violet-200">Rol de sistema: tiene todos los permisos y no puede modificarse, para evitar que el complejo quede sin administrador.</p>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Nombre" className="sm:col-span-2"><input className="input" required disabled={readOnly} value={f.nombre} onChange={(e) => setF({ ...f, nombre: e.target.value })} /></Field>
          <Field label="Ámbito">
            <select className="input" disabled={readOnly} value={f.ambito} onChange={(e) => setF({ ...f, ambito: e.target.value })}>
              {Object.entries(AMBITOS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Descripción"><input className="input" disabled={readOnly} value={f.descripcion || ''} onChange={(e) => setF({ ...f, descripcion: e.target.value })} /></Field>

        <div className="space-y-4">
          {modules.map(([mod, list]) => {
            const all = list.every((p) => f.permisos.has(p.codigo));
            return (
              <fieldset key={mod} className="rounded-2xl border border-white/[0.07] p-4">
                <legend className="flex items-center gap-3 px-2">
                  <span className="text-sm font-semibold text-white">{mod}</span>
                  {!readOnly && (
                    <button type="button" className="text-xs text-brand-400 hover:text-brand-300" onClick={() => toggle(list.map((p) => p.codigo), !all)}>
                      {all ? 'Quitar todos' : 'Marcar todos'}
                    </button>
                  )}
                </legend>
                <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                  {list.map((p) => (
                    <label key={p.codigo} className={`flex min-h-[40px] items-center gap-3 rounded-lg px-2 text-sm ${readOnly ? '' : 'cursor-pointer hover:bg-white/[0.03]'}`}>
                      <input type="checkbox" className="h-4 w-4 shrink-0 accent-brand-400" disabled={readOnly}
                        checked={role.es_sistema ? true : f.permisos.has(p.codigo)} onChange={(e) => toggle([p.codigo], e.target.checked)} />
                      <span className="min-w-0">
                        <span className="block text-slate-200">{p.descripcion}</span>
                        <span className="num block text-[11px] text-slate-500">{p.codigo}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          })}
        </div>

        <ErrorBox error={err} />
        {!readOnly && (
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
            {!isNew ? <button type="button" className="btn-danger" onClick={remove}>Dar de baja</button> : <span />}
            <button className="btn-primary" disabled={busy}>{busy ? <Spinner /> : `Guardar · ${f.permisos.size} permisos`}</button>
          </div>
        )}
      </form>
    </Modal>
  );
}
