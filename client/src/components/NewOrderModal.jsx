import { useState } from 'react';
import { useApi } from '../hooks/useApi';
import OrderBuilder from './OrderBuilder';
import { Field, Loading, Modal, useToast } from './ui';

/** Carga de pedido por el administrador en nombre de un cliente (precio según el canal del cliente). */
export default function NewOrderModal({ onClose, onCreated }) {
  const clients = useApi('/users', { params: { rol: 'CLIENTE' } });
  const [clientId, setClientId] = useState('');
  const client = clients.data?.find((c) => String(c.id) === clientId);
  const catalog = useApi('/catalog', { params: { channel_id: client?.sales_channel_id }, skip: !client });
  const toast = useToast();

  return (
    <Modal open onClose={onClose} title="Cargar pedido" wide>
      <Field label="Cliente" className="mb-5">
        <select className="input" value={clientId} onChange={(e) => setClientId(e.target.value)}>
          <option value="">Seleccioná un cliente…</option>
          {clients.data?.filter((c) => c.activo).map((c) => <option key={c.id} value={c.id}>{c.razon_social} — {c.canal_nombre}</option>)}
        </select>
      </Field>
      {client && (catalog.loading && !catalog.data ? <Loading /> : catalog.data && (
        <OrderBuilder key={client.id} compact catalog={catalog.data} clienteId={client.id}
          onSubmitted={(id) => { toast(`Pedido #${id} creado`); onCreated(); }} />
      ))}
    </Modal>
  );
}
