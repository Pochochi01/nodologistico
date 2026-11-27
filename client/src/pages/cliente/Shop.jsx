import { useNavigate } from 'react-router-dom';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import OrderBuilder from '../../components/OrderBuilder';
import { Empty, ErrorBox, Loading, PageHeader, useToast } from '../../components/ui';

export default function Shop() {
  const { user } = useAuth();
  const { data, loading, error } = useApi('/catalog');
  const toast = useToast();
  const nav = useNavigate();
  return (
    <>
      <PageHeader title="Catálogo" subtitle={`Precios de canal ${user.canal_nombre || ''}. Los descuentos por volumen se aplican automáticamente.`} />
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data?.length === 0 ? <Empty icon="box" title="Sin productos con precio vigente" /> : data && (
        <OrderBuilder catalog={data} origen="CATALOGO" onSubmitted={(id) => { toast(`Pedido #${id} enviado`); nav('/shop/pedidos'); }} />
      )}
    </>
  );
}
