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

/**
 * Route guard. `roles`: user scopes allowed. `module`: key of the menu module (server/src/services/modules.js) that
 * must be present in the CURRENT /auth/me → what is not in the menu cannot be opened by URL either (the API
 * enforces the same permissions). `needsComplex`: the SUPER_ADMIN must have selected a complex.
 */
function Guard({ roles, module, needsComplex = false, children }) {
  const { user, loading, activeComplex, hasModule } = useAuth();
  if (loading) return <Loading />;
  if (!user) return <Navigate to="/login" replace />;
  if (!roles.includes(user.rol)) return <Navigate to={homeFor(user)} replace />;
  if (needsComplex && !activeComplex?.id) return <Navigate to="/super" replace />;
  if (module && !hasModule(module)) return <Navigate to={homeFor(user)} replace />;
  return children;
}

const ADMIN = ['SUPER_ADMIN', 'ADMIN_COMPLEJO'];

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
        <Route path="/super" element={<Guard roles={['SUPER_ADMIN']} module="complejos"><Complexes /></Guard>} />

        <Route path="/app" element={<Guard roles={ADMIN} module="panel" needsComplex><Dashboard /></Guard>} />
        {[
          // [path, page, module key]
          ['pedidos', <Orders />, 'pedidos'], ['stock', <Stock />, 'stock'], ['recepcion', <Reception />, 'recepcion'],
          ['productos', <Products />, 'productos'], ['precios', <Pricing />, 'precios'], ['proveedores', <Providers />, 'proveedores'],
          ['usuarios', <Users />, 'usuarios'], ['transferencias', <Transfers />, 'transferencias'], ['reposicion', <Replenishment />, 'reposicion'],
          ['puntos-venta', <PointsOfSale />, 'puntos-venta'], ['puntos-venta/:id', <PosStock />, 'puntos-venta'],
          ['puntos-venta/:id/catalogo', <OurProducts />, 'puntos-venta'], ['movimientos', <Movements />, 'movimientos'],
          ['racks', <Racks />, 'racks'], ['roles', <Roles />, 'roles'], ['configuracion', <LogisticsSettings />, 'configuracion'],
          ['logistica', <LogisticsDashboard />, 'logistica'], ['reabastecimiento', <LocationTasks />, 'reabastecimiento'],
          ['pos', <PosTerminal />, 'pos'], ['ventas', <Sales />, 'ventas'], ['clientes-pos', <Customers />, 'clientes-pos'],
          ['autorizaciones', <AuthCodes />, 'autorizaciones'], ['catalogo', <CatalogAdmin />, 'catalogo'],
          ['importar-articulos', <ProductImport />, 'importar-articulos'],
          ['control-operativo', <OperationalControl />, 'control-operativo'], ['control-operativo/:id', <PosControlDetail />, 'control-operativo'],
          ['control-operativo/caja/:id', <SessionControlDetail />, 'control-operativo'], ['gastos', <CashExpenses />, 'gastos'],
        ].map(([p, el, mod]) => (
          <Route key={p} path={`/app/${p}`} element={<Guard roles={ADMIN} module={mod} needsComplex>{el}</Guard>} />
        ))}

        {[
          ['/picking', <Picking />, 'picking'], ['/picking/recepcion', <Reception />, 'recepcion'], ['/picking/stock', <Stock />, 'stock'],
          ['/picking/transferencias', <Transfers />, 'transferencias'], ['/picking/reposicion', <Replenishment />, 'reposicion'],
          ['/picking/racks', <Racks />, 'racks'], ['/picking/reabastecimiento', <LocationTasks />, 'reabastecimiento'],
          ['/picking/logistica', <LogisticsDashboard />, 'logistica'],
          ['/picking/control-operativo', <OperationalControl />, 'control-operativo'], ['/picking/control-operativo/:id', <PosControlDetail />, 'control-operativo'],
          ['/picking/control-operativo/caja/:id', <SessionControlDetail />, 'control-operativo'],
        ].map(([p, el, mod]) => <Route key={p} path={p} element={<Guard roles={['OPERARIO']} module={mod}>{el}</Guard>} />)}

        {[
          ['/pv', <PosDashboard />, 'panel'], ['/pv/pedidos', <Transfers />, 'pv-pedidos'], ['/pv/stock', <PosStock />, 'pv-stock'],
          ['/pv/nuestros-productos', <OurProducts />, 'nuestros-productos'], ['/pv/movimientos', <Movements />, 'movimientos'],
          ['/pv/pos', <PosTerminal />, 'pos'], ['/pv/gastos', <CashExpenses />, 'gastos'], ['/pv/ventas', <Sales />, 'ventas'],
          ['/pv/clientes', <Customers />, 'clientes-pos'],
        ].map(([p, el, mod]) => <Route key={p} path={p} element={<Guard roles={['PUNTO_VENTA']} module={mod}>{el}</Guard>} />)}
        {/* Alias de la ruta pedida en el requerimiento */}
        <Route path="/app/pv/nuestros-productos" element={<Navigate to="/pv/nuestros-productos" replace />} />

        <Route path="/shop" element={<Guard roles={['CLIENTE']} module="shop"><Shop /></Guard>} />
        <Route path="/shop/pedidos" element={<Guard roles={['CLIENTE']} module="mis-pedidos"><MyOrders /></Guard>} />
      </Route>

      {/* Documentos imprimibles: fuera del layout para una hoja limpia */}
      <Route path="/imprimir/:tipo/:id/:doc" element={<Guard roles={['SUPER_ADMIN', 'ADMIN_COMPLEJO', 'OPERARIO', 'PUNTO_VENTA']}><PrintDocument /></Guard>} />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
