import { useState } from 'react';
import { useApi } from '../hooks/useApi';
import OrderBuilder from './OrderBuilder';
import WholesaleClientPicker from './WholesaleClientPicker';
import { Field, Loading, Modal, useToast } from './ui';

/**
 * Carga de pedido por el administrador en nombre de un cliente mayorista (precio según el canal del cliente).
 * El cliente se elige con un autocomplete (WholesaleClientPicker); el pedido se asocia por su id (cliente_id).
 */
export default function NewOrderModal({ onClose, onCreated }) {
  const [client, setClient] = useState(null);
  const catalog = useApi('/catalog', { params: { channel_id: client?.sales_channel_id }, skip: !client });
  const toast = useToast();

  return (
    <Modal open onClose={onClose} title="Cargar pedido" wide>
      <Field label="Cliente" className="mb-5">
        <WholesaleClientPicker value={client} onSelect={setClient} />
      </Field>
      {client && (catalog.loading && !catalog.data ? <Loading /> : catalog.data && (
        <OrderBuilder key={client.id} compact catalog={catalog.data} clienteId={client.id}
          onSubmitted={(id) => { toast(`Pedido #${id} creado`); onCreated(); }} />
      ))}
    </Modal>
  );
}
