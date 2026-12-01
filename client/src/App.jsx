import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth, homeFor } from './context/AuthContext';
import { Loading } from './components/ui';
import AppLayout from './components/AppLayout';
import Landing from './pages/Landing';
import Login from './pages/Login';
import Complexes from './pages/superadmin/Complexes';
import Dashboard from './pages/complex/Dashboard';
import Orders from './pages/complex/Orders';
import Stock from './pages/complex/Stock';
import Reception from './pages/complex/Reception';
import Products from './pages/complex/Products';
import Pricing from './pages/complex/Pricing';
import Providers from './pages/complex/Providers';
import Users from './pages/complex/Users';
import Picking from './pages/operario/Picking';
import Shop from './pages/cliente/Shop';
import MyOrders from './pages/cliente/MyOrders';
import Transfers from './pages/transfers/Transfers';
import Replenishment from './pages/transfers/Replenishment';
import PointsOfSale from './pages/pos/PointsOfSale';
import PosStock from './pages/pos/PosStock';
import OurProducts from './pages/pos/OurProducts';
import PosDashboard from './pages/pos/PosDashboard';
import Movements from './pages/complex/Movements';
import Racks from './pages/wms/Racks';
import Roles from './pages/admin/Roles';
import LogisticsSettings from './pages/admin/LogisticsSettings';
import LogisticsDashboard from './pages/wms/LogisticsDashboard';
import LocationTasks from './pages/wms/LocationTasks';
import PrintDocument from './pages/PrintDocument';
import PosTerminal from './pages/pos/PosTerminal';
import Sales from './pages/pos/Sales';
import Customers from './pages/pos/Customers';
import AuthCodes from './pages/admin/AuthCodes';
import CatalogAdmin from './pages/admin/CatalogAdmin';
import ProductImport from './pages/admin/ProductImport';
import PublicCatalog from './pages/public/PublicCatalog';
import Magazine from './pages/public/Magazine';
import OperationalControl from './pages/admin/OperationalControl';
import PosControlDetail from './pages/admin/PosControlDetail';
import SessionControlDetail from './pages/admin/SessionControlDetail';
import CashExpenses from './pages/pos/CashExpenses';

/** Guardia de ruta por rol. `needsComplex`: el SUPER_ADMIN debe haber elegido un complejo. */
function Guard({ roles, needsComplex = false, children }) {
  const { user, loading, activeComplex } = useAuth();
  if (loading) return <Loading />;
  if (!user) return <Navigate to="/login" replace />;
  if (!roles.includes(user.rol)) return <Navigate to={homeFor(user)} replace />;
  if (needsComplex && !activeComplex?.id) return <Navigate to="/super" replace />;
  return children;
}

export default function App() {
  const { user, loading } = useAuth();
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      {/* Catálogo y revista públicos (sin login) */}
      <Route path="/c/:slug" element={<PublicCatalog />} />
      <Route path="/c/:slug/revista" element={<Magazine />} />
      <Route path="/login" element={!loading && user ? <Navigate to={homeFor(user)} replace /> : <Login />} />

      <Route element={<Guard roles={['SUPER_ADMIN', 'ADMIN_COMPLEJO', 'OPERARIO', 'CLIENTE', 'PUNTO_VENTA']}><AppLayout /></Guard>}>
        <Route path="/super" element={<Guard roles={['SUPER_ADMIN']}><Complexes /></Guard>} />

        <Route path="/app" element={<Guard roles={['SUPER_ADMIN', 'ADMIN_COMPLEJO']} needsComplex><Dashboard /></Guard>} />
        {[
          ['pedidos', <Orders />], ['stock', <Stock />], ['recepcion', <Reception />], ['productos', <Products />],
          ['precios', <Pricing />], ['proveedores', <Providers />], ['usuarios', <Users />],
          ['transferencias', <Transfers />], ['reposicion', <Replenishment />], ['puntos-venta', <PointsOfSale />],
          ['puntos-venta/:id', <PosStock />], ['puntos-venta/:id/catalogo', <OurProducts />], ['movimientos', <Movements />],
          ['racks', <Racks />], ['roles', <Roles />], ['configuracion', <LogisticsSettings />],
          ['logistica', <LogisticsDashboard />], ['reabastecimiento', <LocationTasks />],
          ['pos', <PosTerminal />], ['ventas', <Sales />], ['clientes-pos', <Customers />], ['autorizaciones', <AuthCodes />],
          ['catalogo', <CatalogAdmin />], ['importar-articulos', <ProductImport />],
          ['control-operativo', <OperationalControl />], ['control-operativo/:id', <PosControlDetail />],
          ['control-operativo/caja/:id', <SessionControlDetail />], ['gastos', <CashExpenses />],
        ].map(([p, el]) => (
          <Route key={p} path={`/app/${p}`} element={<Guard roles={['SUPER_ADMIN', 'ADMIN_COMPLEJO']} needsComplex>{el}</Guard>} />
        ))}

        <Route path="/picking" element={<Guard roles={['OPERARIO']}><Picking /></Guard>} />
        <Route path="/picking/recepcion" element={<Guard roles={['OPERARIO']}><Reception /></Guard>} />
        <Route path="/picking/stock" element={<Guard roles={['OPERARIO']}><Stock /></Guard>} />
        <Route path="/picking/transferencias" element={<Guard roles={['OPERARIO']}><Transfers /></Guard>} />
        <Route path="/picking/reposicion" element={<Guard roles={['OPERARIO']}><Replenishment /></Guard>} />
        <Route path="/picking/racks" element={<Guard roles={['OPERARIO']}><Racks /></Guard>} />
        <Route path="/picking/reabastecimiento" element={<Guard roles={['OPERARIO']}><LocationTasks /></Guard>} />
        <Route path="/picking/logistica" element={<Guard roles={['OPERARIO']}><LogisticsDashboard /></Guard>} />

        <Route path="/pv" element={<Guard roles={['PUNTO_VENTA']}><PosDashboard /></Guard>} />
        <Route path="/pv/pedidos" element={<Guard roles={['PUNTO_VENTA']}><Transfers /></Guard>} />
        <Route path="/pv/stock" element={<Guard roles={['PUNTO_VENTA']}><PosStock /></Guard>} />
        <Route path="/pv/nuestros-productos" element={<Guard roles={['PUNTO_VENTA']}><OurProducts /></Guard>} />
        {/* Alias de la ruta pedida en el requerimiento */}
        <Route path="/app/pv/nuestros-productos" element={<Navigate to="/pv/nuestros-productos" replace />} />
        <Route path="/pv/movimientos" element={<Guard roles={['PUNTO_VENTA']}><Movements /></Guard>} />
        <Route path="/pv/pos" element={<Guard roles={['PUNTO_VENTA']}><PosTerminal /></Guard>} />
        <Route path="/pv/gastos" element={<Guard roles={['PUNTO_VENTA']}><CashExpenses /></Guard>} />
        <Route path="/pv/ventas" element={<Guard roles={['PUNTO_VENTA']}><Sales /></Guard>} />
        <Route path="/pv/clientes" element={<Guard roles={['PUNTO_VENTA']}><Customers /></Guard>} />

        <Route path="/shop" element={<Guard roles={['CLIENTE']}><Shop /></Guard>} />
        <Route path="/shop/pedidos" element={<Guard roles={['CLIENTE']}><MyOrders /></Guard>} />
      </Route>

      {/* Documentos imprimibles: fuera del layout para una hoja limpia */}
      <Route path="/imprimir/:tipo/:id/:doc" element={<Guard roles={['SUPER_ADMIN', 'ADMIN_COMPLEJO', 'OPERARIO', 'PUNTO_VENTA']}><PrintDocument /></Guard>} />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
