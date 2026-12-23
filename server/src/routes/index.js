import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { ah } from '../utils/http.js';
import { authenticate, authorize, resolveTenant, ROLES } from '../middleware/auth.js';
import * as auth from '../controllers/auth.controller.js';
import * as complexes from '../controllers/complexes.controller.js';
import * as subs from '../controllers/subscriptions.controller.js';
import * as users from '../controllers/users.controller.js';
import * as providers from '../controllers/providers.controller.js';
import * as products from '../controllers/products.controller.js';
import * as inventory from '../controllers/inventory.controller.js';
import * as channels from '../controllers/channels.controller.js';
import * as priceLists from '../controllers/priceLists.controller.js';
import * as orders from '../controllers/orders.controller.js';
import * as catalog from '../controllers/catalog.controller.js';
import * as dashboard from '../controllers/dashboard.controller.js';
import * as transfers from '../controllers/transfers.controller.js';
import * as pointsOfSale from '../controllers/pointsOfSale.controller.js';
import * as replenishment from '../controllers/replenishment.controller.js';
import * as movements from '../controllers/movements.controller.js';
import { attachPermissions, requirePerm, requirePermStaff } from '../middleware/permissions.js';
import { canAccessAssignedProducts as assigned } from '../middleware/productAccess.js';
import * as locations from '../controllers/locations.controller.js';
import * as settings from '../controllers/settings.controller.js';
import * as roles from '../controllers/roles.controller.js';
import * as locationTasks from '../controllers/locationTasks.controller.js';
import * as pos from '../controllers/pos.controller.js';
import * as catalogAdmin from '../controllers/catalogAdmin.controller.js';
import * as catalogPublic from '../controllers/catalogPublic.controller.js';
import * as receipts from '../controllers/receipts.controller.js';
import * as productImport from '../controllers/productImport.controller.js';
import * as returns from '../controllers/returns.controller.js';
import * as posCatalog from '../controllers/posCatalog.controller.js';
import * as controls from '../controllers/controls.controller.js';
import * as expenses from '../controllers/expenses.controller.js';
import { handleUpload } from '../services/media.js';

const { SUPER_ADMIN: SA, ADMIN_COMPLEJO: AC, OPERARIO: OP, CLIENTE: CL } = ROLES;
const r = Router();

// ---- Auth (público) ----
// Brute-force protection: attempts per IP every 15 min (LOGIN_RATE_LIMIT, default 20; the e2e suite raises it)
r.post('/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.LOGIN_RATE_LIMIT) || 20 }), ah(auth.login));
// ---- Catálogo y revista PÚBLICOS (sin login; solo si el complejo lo habilitó)
const publicOrderLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: Number(process.env.PUBLIC_ORDER_LIMIT) || 8, standardHeaders: true, legacyHeaders: false });
const pdfLimiter = rateLimit({ windowMs: 60 * 1000, limit: Number(process.env.PUBLIC_PDF_LIMIT) || 10, standardHeaders: true, legacyHeaders: false });
r.get('/public/catalog/:slug', ah(catalogPublic.getCatalog));
r.get('/public/catalog/:slug/revista.pdf', pdfLimiter, ah(catalogPublic.magazinePdf));
r.post('/public/catalog/:slug/requests', publicOrderLimiter, ah(catalogPublic.createRequest));
// Payment receipt shared by WhatsApp: signed + expiring link (services/receipts.js), rate limited like the magazine PDF
r.get('/public/receipts/:token', pdfLimiter, ah(receipts.publicPdf));
// Subscriptions (migration 028): Mercado Pago OAuth callback (state = CSRF), payment notifications (always re-read from
// the API) and the payment link of a complex blocked for debt (short single-purpose token, not a session)
const mpLimiter = rateLimit({ windowMs: 60 * 1000, limit: Number(process.env.MP_WEBHOOK_LIMIT) || 120, standardHeaders: true, legacyHeaders: false });
r.get('/public/mercadopago/oauth/callback', mpLimiter, ah(subs.mpCallback));
r.post('/public/mercadopago/webhook', mpLimiter, ah(subs.webhook));
r.post('/public/subscription/pay', rateLimit({ windowMs: 15 * 60 * 1000, limit: 20 }), ah(subs.publicPay));

r.use(authenticate, attachPermissions);
r.get('/auth/me', ah(auth.me));
r.post('/auth/password', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, keyGenerator: (req) => `pwd:${req.user?.id}`, standardHeaders: true, legacyHeaders: false }), ah(auth.changePassword));

// ---- Super Admin: gestión de tenants ----
r.get('/admin/kpis', authorize(SA), ah(dashboard.globalKpis));
r.get('/admin/complexes', authorize(SA), ah(complexes.list));
r.post('/admin/complexes', authorize(SA), ah(complexes.create));
r.put('/admin/complexes/:id', authorize(SA), ah(complexes.update));
r.delete('/admin/complexes/:id', authorize(SA), ah(complexes.deactivate));
r.get('/admin/complexes/:id/admins', authorize(SA), ah(complexes.listAdmins));
r.post('/admin/complexes/:id/admins', authorize(SA), ah(complexes.addAdmin));
// ---- Administración de suscripciones (only the platform owner) ----
r.get('/admin/subscriptions', authorize(SA), ah(subs.list));
r.post('/admin/subscriptions/run-check', authorize(SA), ah(subs.runCheck));
r.get('/admin/subscriptions/:id', authorize(SA), ah(subs.detail));
r.put('/admin/subscriptions/:id', authorize(SA), ah(subs.update));
r.patch('/admin/subscriptions/:id/estado', authorize(SA), ah(subs.setState));
r.post('/admin/subscriptions/:id/payments', authorize(SA), ah(subs.manualPayment));
r.post('/admin/subscriptions/:id/payment-link', authorize(SA), ah(subs.adminPaymentLink));
r.post('/admin/complexes/:id/subscription', authorize(SA), ah(subs.create));
r.patch('/admin/complexes/:id/activo', authorize(SA), ah(subs.setComplexActive));
r.get('/admin/mercadopago', authorize(SA), ah(subs.mpStatus));
r.post('/admin/mercadopago/connect', authorize(SA), ah(subs.mpConnect));
r.post('/admin/mercadopago/refresh', authorize(SA), ah(subs.mpRefresh));
r.delete('/admin/mercadopago', authorize(SA), ah(subs.mpUnlink));
r.get('/admin/platform-settings', authorize(SA), ah(subs.getSettings));
r.put('/admin/platform-settings', authorize(SA), ah(subs.putSettings));

// ---- Rutas con tenant resuelto ----
const t = Router();
t.use(resolveTenant);
// Complex staff (administrators AND depot staff): what each one can do is decided by its PERMISSIONS (requirePerm),
// never by the scope alone — a permission granted to a depot role must work in the API exactly as in the menu.
const staff = authorize(SA, AC, OP);

t.get('/dashboard', staff, ah(dashboard.complexKpis));
// Own subscription of the complex (its administrator only: never another complex's)
t.get('/subscription', authorize(AC), ah(subs.mine));
t.post('/subscription/pay', authorize(AC), ah(subs.payMine));

// Lookup of users (customers for a new order, authors in the returns history) + the Usuarios screen
t.get('/clients/lookup', staff, requirePerm('pedidos.ver', 'usuarios.gestionar'), ah(users.clientLookup));
t.get('/users', staff, requirePerm('usuarios.gestionar', 'pedidos.ver', 'reingresos.ver'), ah(users.list));
t.post('/users', staff, requirePerm('usuarios.gestionar'), ah(users.create));
t.put('/users/:id', staff, requirePerm('usuarios.gestionar'), ah(users.update));
t.get('/users/:id/dependencies', staff, requirePerm('usuarios.gestionar'), ah(users.deletionCheck));
t.delete('/users/:id', staff, requirePerm('usuarios.gestionar'), ah(users.remove));
t.patch('/users/:id/active', staff, requirePerm('usuarios.gestionar'), ah(users.setActive));
t.post('/users/:id/password', staff, requirePerm('usuarios.gestionar'), ah(users.resetPassword));
t.patch('/users/:id/role', staff, requirePerm('usuarios.gestionar', 'roles.gestionar'), ah(users.setRole));

t.get('/providers', staff, ah(providers.list));
t.post('/providers', staff, requirePerm('proveedores.gestionar'), ah(providers.create));
t.put('/providers/:id', staff, requirePerm('proveedores.gestionar'), ah(providers.update));
t.delete('/providers/:id', staff, requirePerm('proveedores.gestionar'), ah(providers.remove));
t.patch('/providers/:id/status', staff, requirePerm('proveedores.gestionar'), ah(providers.setStatus));
t.delete('/providers/:id/permanent', staff, requirePerm('proveedores.gestionar'), ah(providers.purge));

t.get('/products', staff, ah(products.list));
// Productos screen: server-side search/filters/pagination (module permission; must be declared before /products/:id)
t.get('/products/search', staff, requirePerm('productos.gestionar'), ah(products.search));
t.get('/products/filters', staff, requirePerm('productos.gestionar'), ah(products.filters));
t.get('/products/suggest', staff, requirePerm('productos.gestionar'), ah(products.suggest));
// Categories for the product form (search + quick creation): same handlers as the digital catalog, allowed to whoever
// manages products too
t.get('/categories', staff, requirePerm('productos.gestionar', 'catalogo.gestionar'), ah(catalogAdmin.listCategories));
t.post('/categories', staff, requirePerm('productos.gestionar', 'catalogo.gestionar'), ah(catalogAdmin.createCategory));
t.post('/products', staff, requirePerm('productos.gestionar'), ah(products.create));
t.put('/products/:id', staff, requirePerm('productos.gestionar'), ah(products.update));
t.patch('/products/:id/estado', staff, requirePerm('productos.gestionar'), ah(products.setActive));
// Permanent deletion: own permission (irreversible); the backend checks it and the product history on every call
t.get('/products/:id/delete-check', staff, requirePerm('productos.eliminar'), ah(products.deleteCheck));
t.delete('/products/:id', staff, requirePerm('productos.eliminar'), ah(products.remove));
// Advanced product edit: main image + secondaries (limits in .env; physical deletion of the files)
t.get('/products/:id', staff, requirePerm('productos.gestionar'), ah(products.detail));
t.post('/products/:id/images', staff, requirePerm('productos.gestionar'), handleUpload, ah(products.uploadImage));
t.put('/products/:id/images/order', staff, requirePerm('productos.gestionar'), ah(products.reorderImages));
t.patch('/products/:id/images/:imageId/principal', staff, requirePerm('productos.gestionar'), ah(products.setPrincipalImage));
t.delete('/products/:id/images/:imageId', staff, requirePerm('productos.gestionar'), ah(products.deleteImage));
// Importación de artículos por CSV: solo complejos habilitados (complexes.importacion_articulos) + permiso productos.importar
const imp = [staff, requirePerm('productos.importar'), ah(productImport.requireEnabled)];
t.get('/product-import/config', ...imp, ah(productImport.config));
t.get('/product-import/history', ...imp, ah(productImport.history));
t.get('/product-import/:id', ...imp, ah(productImport.detail));
t.post('/product-import/preview', ...imp, productImport.upload, ah(productImport.preview));
t.post('/product-import/confirm', ...imp, productImport.upload, ah(productImport.confirm));

t.get('/inventory/batches', staff, requirePerm('stock.ver'), ah(inventory.listBatches));
t.patch('/inventory/batches/:id', staff, requirePerm('inventario.gestionar'), ah(inventory.updateBatch));
t.get('/inventory/stock', staff, requirePerm('stock.ver'), ah(inventory.listStock));
t.patch('/inventory/stock/:id', staff, requirePerm('inventario.gestionar'), ah(inventory.adjustStock));
t.post('/inventory/stock/:id/relocate', staff, requirePerm('inventario.gestionar'), ah(inventory.relocateStock));
t.get('/inventory/receptions', staff, ah(inventory.listReceptions));
t.get('/inventory/dedicated-slots', staff, ah(inventory.dedicatedSlots));
t.post('/inventory/receptions', staff, requirePerm('inventario.gestionar'), ah(inventory.createReception));

// ---- WMS: racks / ubicaciones y configuración logística
t.get('/locations', staff, ah(locations.list));
t.get('/locations/summary', staff, ah(locations.summary));
t.get('/locations/:id', staff, ah(locations.contents));
t.post('/locations', requirePerm('racks.gestionar'), ah(locations.create));
t.put('/locations/:id', requirePerm('racks.gestionar'), ah(locations.update));
t.delete('/locations/:id', requirePerm('racks.gestionar'), ah(locations.remove));
t.get('/settings/logistics', staff, ah(settings.getLogistics));
t.get('/location-tasks', staff, ah(locationTasks.list));
t.post('/location-tasks/generate', requirePerm('reabastecimiento.ejecutar', 'racks.gestionar'), ah(locationTasks.generate));
t.post('/location-tasks/:id/execute', requirePerm('reabastecimiento.ejecutar'), ah(locationTasks.execute));
t.post('/location-tasks/:id/cancel', requirePerm('reabastecimiento.ejecutar'), ah(locationTasks.cancel));
t.get('/dashboard/logistics', staff, requirePerm('logistica.ver'), ah(dashboard.logisticsKpis));
t.put('/settings/logistics', requirePerm('logistica.configurar'), ah(settings.updateLogistics));

// ---- RBAC configurable
t.get('/permissions', requirePerm('roles.gestionar', 'usuarios.gestionar'), ah(roles.listPermissions));
t.get('/roles', staff, requirePerm('roles.gestionar', 'usuarios.gestionar'), ah(roles.list));
t.post('/roles', requirePerm('roles.gestionar'), ah(roles.create));
t.put('/roles/:id', requirePerm('roles.gestionar'), ah(roles.update));
t.delete('/roles/:id', requirePerm('roles.gestionar'), ah(roles.remove));

t.get('/channels', authorize(SA, AC, OP), ah(channels.list));
t.put('/channels/:id', staff, requirePerm('precios.gestionar'), ah(channels.rename));
t.get('/volume-discounts', staff, requirePerm('precios.gestionar'), ah(channels.listDiscounts));
t.post('/volume-discounts', staff, requirePerm('precios.gestionar'), ah(channels.createDiscount));
t.delete('/volume-discounts/:id', staff, requirePerm('precios.gestionar'), ah(channels.removeDiscount));

t.get('/price-lists', staff, requirePerm('precios.gestionar'), ah(priceLists.list));
t.post('/price-lists', staff, requirePerm('precios.gestionar'), ah(priceLists.create));
t.put('/price-lists/:id', staff, requirePerm('precios.gestionar'), ah(priceLists.update));
t.get('/price-lists/:id/prices', staff, requirePerm('precios.gestionar'), ah(priceLists.prices));
t.put('/price-lists/:id/prices', staff, requirePerm('precios.gestionar'), ah(priceLists.upsertPrices));

// Pedidos de clientes (canales de venta). PUNTO_VENTA excluido explícitamente.
const orderRoles = authorize(SA, AC, OP, CL);
t.get('/catalog', orderRoles, requirePermStaff('pedidos.ver'), ah(catalog.catalog));

// SSE unificado (pedidos + transferencias), filtrado por rol en el controlador. /orders/stream se mantiene por compatibilidad.
t.get('/events/stream', orders.stream);
t.get('/orders/stream', orders.stream);
t.get('/orders', orderRoles, requirePermStaff('pedidos.ver'), ah(orders.list));
t.post('/orders/quote', authorize(SA, AC, OP, CL), requirePermStaff('pedidos.ver'), ah(orders.quote));
t.post('/orders', authorize(SA, AC, OP, CL), requirePermStaff('pedidos.ver'), ah(orders.create));
t.get('/orders/:id', orderRoles, requirePermStaff('pedidos.ver'), ah(orders.detail));
t.post('/orders/:id/advance', staff, requirePerm('pedidos.ver'), ah(orders.advance));
t.post('/orders/:id/cancel', staff, requirePerm('pedidos.cancelar'), ah(orders.cancel));
t.patch('/orders/:id/allocations/:allocId', staff, requirePerm('pedidos.ver'), ah(orders.togglePick));

// ---- Abastecimiento Depósito ⇄ Puntos de Venta ----
t.get('/pos/dashboard', requirePerm('transfers.view_own', 'transfers.view_all'), ah(dashboard.posKpis));

t.get('/points-of-sale', requirePerm('pos.stock.view', 'usuarios.gestionar'), ah(pointsOfSale.list)); // also the POS selector of Usuarios
t.post('/points-of-sale', requirePerm('pos.manage'), ah(pointsOfSale.create));
t.put('/points-of-sale/:id', requirePerm('pos.manage'), ah(pointsOfSale.update));
// `assigned`: a PUNTO_VENTA user only references products assigned to its PV (403 + audit otherwise)
t.get('/points-of-sale/:id/stock', requirePerm('pos.stock.view'), assigned, ah(pointsOfSale.stock));
t.put('/points-of-sale/:id/stock-levels', requirePerm('pos.stock.levels'), assigned, ah(pointsOfSale.setLevels));
t.put('/points-of-sale/:id/products', requirePerm('pos.manage'), ah(pointsOfSale.setAssignments));
// "Nuestros productos": e-commerce catalog of the PV (assigned products, PV price and stock)
t.get('/points-of-sale/:id/catalog', requirePerm('pos.stock.view'), assigned, ah(posCatalog.list));
t.get('/points-of-sale/:id/catalog/:productId', requirePerm('pos.stock.view'), assigned, ah(posCatalog.detail));
// Depot availability for orders: read-only, without movements or adjustments (deposito.stock.consultar)
t.get('/points-of-sale/:id/depot-availability', requirePerm('deposito.stock.consultar'), assigned, ah(pointsOfSale.depotAvailability));

t.get('/replenishment/suggestions', requirePerm('replenishment.suggestions'), ah(replenishment.suggestions));
t.get('/stock-movements', requirePerm('movements.view'), assigned, ah(movements.list));

const viewTransfers = requirePerm('transfers.view_all', 'transfers.view_own');
t.get('/transfers', viewTransfers, ah(transfers.list));
// Orders/replenishments are built from the depot catalog: ordering a product assigns it to the PV (no `assigned`)
t.post('/transfers', requirePerm('transfers.request', 'transfers.replenish'), ah(transfers.create));
t.get('/transfers/:id', viewTransfers, ah(transfers.detail));
t.get('/transfers/:id/picking-plan', viewTransfers, ah(transfers.pickingPlan));
t.put('/transfers/:id', requirePerm('transfers.request'), ah(transfers.updateDraft));
t.patch('/transfers/:id/customer', requirePerm('transfers.request'), ah(transfers.setCustomer));
// Permiso fino por acción validado en transfers.runAction
for (const action of ['submit', 'approve', 'prepare', 'dispatch', 'receive', 'close', 'cancel']) {
  t.post(`/transfers/:id/${action}`, viewTransfers, ah(transfers.runAction(action)));
}

// ---- Goods re-entry PV → Depot (by article or against a received replenishment)
const viewReturns = requirePerm('reingresos.ver', 'reingresos.crear');
t.get('/returns', viewReturns, assigned, ah(returns.list));
t.get('/returns/returnable-transfers', requirePerm('reingresos.crear'), ah(returns.returnableTransfers));
t.get('/returns/:id', viewReturns, ah(returns.detail));
t.post('/returns', requirePerm('reingresos.crear'), assigned, ah(returns.create));
t.get('/return-reasons', requirePerm('reingresos.crear', 'reingresos.ver', 'reingresos.motivos'), ah(returns.listReasons));
t.post('/return-reasons', requirePerm('reingresos.motivos'), ah(returns.createReason));
t.put('/return-reasons/:id', requirePerm('reingresos.motivos'), ah(returns.updateReason));

// ---- Control operativo y rendición de puntos de venta
// Staff scope (SUPER_ADMIN / ADMIN_COMPLEJO / OPERARIO) + configurable permission (migration 019):
//   rendiciones.ver or rendiciones.revisar → view; rendiciones.revisar → register reviews. Each review stores its user.
const ctrlView = [staff, requirePerm('rendiciones.ver', 'rendiciones.revisar')];
t.get('/controls/overview', ...ctrlView, ah(controls.overview));
t.get('/controls/sessions', ...ctrlView, ah(controls.sessions));
t.get('/controls/sessions/:id', ...ctrlView, ah(controls.sessionDetail));
t.get('/controls/points-of-sale/:id', ...ctrlView, ah(controls.detail));
t.get('/controls/reports/:tipo', ...ctrlView, ah(controls.report));
t.get('/controls/:id/audit', ...ctrlView, ah(controls.audit));
t.post('/controls', staff, requirePerm('rendiciones.revisar'), ah(controls.create));

// ---- Caja → Gastos (operating expenses of the OPEN cash session; locked once closed)
t.get('/registers/:id/expenses', requirePerm('gastos.gestionar', 'ventas.ver'), ah(expenses.list));
t.post('/registers/:id/expenses', requirePerm('gastos.gestionar'), handleUpload, ah(expenses.create));
t.put('/cash-expenses/:id', requirePerm('gastos.gestionar'), handleUpload, ah(expenses.update));
t.delete('/cash-expenses/:id', requirePerm('gastos.gestionar'), ah(expenses.remove));
t.get('/registers/:id/movements', requirePerm('caja.operar', 'gastos.gestionar', 'ventas.ver'), ah(expenses.listMovs));
t.post('/registers/:id/movements', requirePerm('caja.operar'), ah(expenses.createMov));

// ---- POS: cajas, ventas, clientes, cuenta corriente, autorizaciones (F3)
// Sales history: POS users, and the operational control (it shows the sales of each cash session)
const posView = requirePerm('ventas.ver', 'ventas.crear', 'rendiciones.ver', 'rendiciones.revisar');
// Límite contra fuerza bruta de códigos de autorización (6 dígitos)
const voidLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, keyGenerator: (req) => `void:${req.user?.id}`, standardHeaders: true, legacyHeaders: false });

t.get('/registers', posView, ah(pos.listRegisters));
t.post('/registers', requirePerm('pos.manage'), ah(pos.createRegister));
t.get('/registers/:id/session', posView, ah(pos.currentSession));
t.post('/registers/:id/open', requirePerm('caja.operar'), ah(pos.openRegister));
t.post('/registers/:id/close', requirePerm('caja.operar'), ah(pos.closeRegister));
t.get('/cash-sessions/:id/closing', posView, ah(pos.sessionClosing));
// Payment receipts: A4 PDF (print / download / share by WhatsApp)
const receiptView = requirePerm('ventas.ver', 'ventas.crear', 'pagos.gestionar', 'rendiciones.ver', 'rendiciones.revisar');
t.get('/receipts/:tipo/:id/pdf', receiptView, ah(receipts.pdf));
t.get('/receipts/:tipo/:id/share', receiptView, ah(receipts.share));

t.get('/pos-catalog', requirePerm('ventas.crear'), assigned, ah(pos.posCatalog));
t.post('/sales/quote', requirePerm('ventas.crear'), assigned, ah(pos.quote));
t.post('/sales', requirePerm('ventas.crear'), assigned, ah(pos.create));
t.get('/sales', posView, ah(pos.list));
t.get('/sales/:id', posView, ah(pos.detail));
t.post('/sales/:id/void', requirePerm('ventas.crear', 'ventas.anular'), voidLimiter, ah(pos.voidSaleHandler));

t.get('/authorization-codes', requirePerm('autorizacion.generar'), ah(pos.listAuthCodes));
t.post('/authorization-codes', requirePerm('autorizacion.generar'), ah(pos.createAuthCode));
t.post('/authorization-codes/:id/revoke', requirePerm('autorizacion.generar'), ah(pos.revokeAuthCode));

t.get('/customers', requirePerm('ventas.crear', 'clientes.crear', 'pagos.gestionar', 'ventas.ver'), ah(pos.searchCustomers));
t.post('/customers', requirePerm('clientes.crear'), ah(pos.createCustomer));
t.put('/customers/:id', requirePerm('clientes.editar'), ah(pos.updateCustomer));
t.get('/customers/:id/account', requirePerm('pagos.gestionar', 'ventas.ver'), ah(pos.account));
t.post('/customers/:id/payments', requirePerm('pagos.gestionar'), ah(pos.receivePayment));
t.post('/customers/:id/adjustments', requirePerm('ventas.anular'), ah(pos.adjustAccount));

// ---- Catálogo digital (F4)
const cat = requirePerm('catalogo.gestionar');
t.get('/catalog-admin/settings', cat, ah(catalogAdmin.getSettings));
t.put('/catalog-admin/settings', cat, ah(catalogAdmin.updateSettings));
t.post('/catalog-admin/logo', cat, handleUpload, ah(catalogAdmin.uploadLogo));
t.get('/catalog-admin/preview', cat, ah(catalogAdmin.preview));
t.get('/catalog-admin/categories', cat, ah(catalogAdmin.listCategories));
t.post('/catalog-admin/categories', cat, ah(catalogAdmin.createCategory));
t.put('/catalog-admin/categories/:id', cat, ah(catalogAdmin.updateCategory));
t.delete('/catalog-admin/categories/:id', cat, ah(catalogAdmin.removeCategory));
t.get('/catalog-admin/products', cat, ah(catalogAdmin.listProducts));
t.put('/catalog-admin/products/:id', cat, ah(catalogAdmin.updateProductCatalog));
t.post('/catalog-admin/products/:id/images', cat, handleUpload, ah(catalogAdmin.uploadProductImage));
t.patch('/catalog-admin/images/:id/main', cat, ah(catalogAdmin.setMainImage));
t.delete('/catalog-admin/images/:id', cat, ah(catalogAdmin.removeImage));
t.get('/catalog-admin/banners', cat, ah(catalogAdmin.listBanners));
t.post('/catalog-admin/banners', cat, handleUpload, ah(catalogAdmin.uploadBanner));
t.delete('/catalog-admin/banners/:id', cat, ah(catalogAdmin.removeBanner));
t.get('/catalog-admin/requests', cat, ah(catalogAdmin.listRequests));
t.patch('/catalog-admin/requests/:id', cat, ah(catalogAdmin.updateRequest));

r.use(t);
export default r;
