# NodoLogístico — Depósitos centrales y distribución multicanal

> **Fuente de verdad del proyecto.** Todo cambio de módulo, tabla, endpoint o componente debe registrarse en la [Bitácora de cambios](#5-bitácora-de-cambios-change-log). Claude Code: leé este archivo antes de modificar el sistema y respetá las convenciones de la sección 6.

---

## 1. Descripción general

Sistema web **multi-tenant** para gestionar complejos logísticos:

- **Inbound:** recepción de mercadería de múltiples proveedores por remito → genera **lotes** con vencimiento y ubicación en rack.
- **Almacén:** stock por lote con rotación **FEFO** (First Expired, First Out) y **FIFO** como desempate / para no perecederos.
- **Venta multicanal:** canales `MINORISTA`, `DRUGSTORE`, `SUPERMERCADO`, `MAYORISTA`, `HORECA`, cada uno con su lista de precios vigente y descuentos por volumen.
- **Outbound:** pedidos `PENDIENTE → APROBADO → EN_PICKING → EXPEDIDO` (o `CANCELADO`). Al **aprobar** se genera la lista de picking y se **reserva** el stock; al **expedir** se descuenta; al cancelar se libera. Confirmación de picking posición por posición; lista de picking, remito y orden de preparación imprimibles.
- **Abastecimiento bidireccional Depósito ⇄ Puntos de venta** (entidad única `transfers`):
  - `PEDIDO_PUNTO_VENTA`: `BORRADOR → PENDIENTE → APROBADO → EN_PREPARACION → DESPACHADO → RECIBIDO → CERRADO`
  - `REPOSICION_DEPOSITO`: `PENDIENTE → EN_PREPARACION → DESPACHADO → RECIBIDO → CERRADO`
  - `CANCELADO` desde cualquier estado previo al despacho. Sugerencias automáticas de reposición por stock mínimo/óptimo.
- **Libro de movimientos** (`stock_movements`): toda variación de stock (INGRESO, EGRESO, TRANSFERENCIA, AJUSTE) queda registrada con lote, documento y usuario. **Auditoría** genérica (`audit_log`) con usuario, IP y estado anterior/nuevo.

- **WMS por ubicaciones** (v3 · F1): racks pasillo-módulo-nivel-posición (`A-01-03-02`), stock por **lote × ubicación**, política **FIFO/FEFO configurable** por complejo, bloqueo opcional de vencidos, ubicaciones bloqueadas excluidas del picking, reubicación y ajustes por ubicación, lista de picking multilote/multiubicación en orden de recorrido.
- **Reabastecimiento de ubicaciones** (v3 · F2): slots de picking (ubicación con producto fijo, mínimo y máximo) generan tareas automáticas cuando bajan del mínimo; el origen respeta FIFO/FEFO y la capacidad del destino. **Panel logístico** con gráficos en vivo.
- **POS por punto de venta** (v3 · F3): cajas con numeración propia y arqueo (apertura/cierre), venta de mostrador con IVA discriminado, contado / pago parcial / cuenta corriente, venta rápida a cliente ocasional (permiso), cuenta corriente con saldo en tiempo real y límite de crédito, anulación total o parcial solo con permiso de administrador o **código de autorización** temporal de un uso.
- **Catálogo digital y revista** (v3 · F4): catálogo web público opcional en `/c/<slug>` (cards con foto, descripción, precio y stock opcional, categorías, destacados, banners), carrito y envío del pedido por WhatsApp, email, formulario o pedido interno (cliente B2B); historial de pedidos recibidos; revista navegable `/c/<slug>/revista` y PDF descargable generado con las mismas fichas.
- **RBAC configurable** (v3 · F0): roles y permisos editables por complejo; auditoría **inmutable** con valor anterior/nuevo; soft delete; log de errores en `server/logs/`.

> Informes: [docs/ABASTECIMIENTO.md](docs/ABASTECIMIENTO.md) · [docs/PLAN_WMS_POS.md](docs/PLAN_WMS_POS.md) (plan v3 por fases) · [docs/MANUAL_FUNCIONAL.md](docs/MANUAL_FUNCIONAL.md) · [docs/ENDURECIMIENTO_F5.md](docs/ENDURECIMIENTO_F5.md) (rendimiento, concurrencia, seguridad y **checklist de producción**).

### Modelo multi-tenant
- **Esquema compartido discriminado por `complex_id`** (un complejo = un tenant).
- `SUPER_ADMIN` (sin `complex_id`) crea/edita/da de baja complejos y les asigna administradores. Para operar dentro de un complejo, lo selecciona en la UI y el cliente envía el header `X-Complex-Id`.
- El resto de los roles siempre opera sobre el `complex_id` de su JWT; el header es ignorado para ellos (no pueden saltar de tenant).
- Toda consulta de negocio filtra por `req.complexId`, y todo ID recibido en el body se valida con `assertOwned()` antes de usarse.

### Roles (RBAC)
| Rol | Alcance |
|---|---|
| `SUPER_ADMIN` | Gestión de complejos y sus administradores; puede entrar a cualquier complejo. |
| `ADMIN_COMPLEJO` | Productos, proveedores, stock, recepción, listas de precios, canales, descuentos, usuarios y pedidos de su complejo. |
| `OPERARIO` | Recepción, stock (consulta/ajuste) y picking (iniciar, confirmar posiciones, expedir). No aprueba pedidos. |
| `CLIENTE` | Catálogo con precios de su canal, alta y seguimiento de sus propios pedidos. |
| `PUNTO_VENTA` | Sucursal propia: crea pedidos al depósito, confirma recepciones, ve y configura su stock (mín/óptimo). Sin acceso a pedidos de clientes. |

**Ámbito + rol configurable (v3, decisión D1):** `users.rol` (tabla de arriba) es el **ámbito** — qué datos ve el usuario. `users.role_id` → `roles` es el **rol configurable** — qué puede hacer (`role_permissions`). Plantillas de sistema: Administrador General (protegido), Supervisor, Encargado Depósito, Operario Picking, Repositor, Encargado Punto de Venta, Cajero, Vendedor; se copian a cada complejo y se editan en *Roles y permisos*. Cada rol tiene un ámbito (`DEPOSITO`, `PUNTO_VENTA`, `TODOS`) que limita a qué usuarios se asigna.
`attachPermissions` carga los permisos vigentes en cada request (cambios de rol y bajas aplican al instante); las rutas usan `requirePerm(...)` y el frontend `can(perm)` con la lista de `/auth/me → permisos`. Las rutas históricas siguen además filtradas por ámbito con `authorize(...)`.

> El prompt original nombra el rol `OPERARIO_DEPOSITO` / `CLIENTE_CANAL`; en la base se usan los valores del ENUM `OPERARIO` / `CLIENTE`.

---

## 2. Estructura de directorios

```
DepositosDistribucion/
├── assets/                      # Fotos originales (NO se sirven directamente)
├── .claude/skills/              # Skills de diseño/animación para Claude Code
├── server/                      # API REST — Node.js + Express + MySQL
│   ├── .env.example
│   ├── db/
│   │   ├── schema.sql           # DDL completo en 3FN
│   │   ├── migrations/          # 001 abastecimiento · 002 RBAC · 003 WMS · 004 reservas · 005 POS · 006 cajas · 007 catálogo · 008 índices
│   │   ├── create_app_users.sql # Plantilla de usuarios MySQL de mínimo privilegio (producción)
│   ├── scripts/bench.mjs        # Benchmark de volumen (npm run bench) sobre base aparte
├── server/uploads/              # Imágenes re-codificadas por complejo (no versionado; se borra con db:reset)
│   │   ├── migrate.js           # schema.sql + migraciones pendientes (tabla schema_migrations)
│   │   └── seed.js              # Datos demo (2 complejos, usuarios, productos, lotes, listas)
│   └── src/
│       ├── index.js             # App Express (helmet, cors, json, /api, errores)
│       ├── config/db.js         # Pool mysql2 + withTransaction()
│       ├── middleware/auth.js   # JWT (authenticate), RBAC (authorize), tenant (resolveTenant)
│       ├── middleware/permissions.js # attachPermissions, requirePerm, can, permissionsFor (permisos desde BD)
│       ├── routes/index.js      # Mapa completo de endpoints y permisos
│       ├── controllers/         # Un archivo por dominio (auth, complexes, users, providers,
│       │                        #   products, inventory, channels, priceLists, orders, catalog, dashboard,
│       │                        #   transfers, pointsOfSale, replenishment, movements, locations, settings, roles, locationTasks, pos,
│       │                        #   catalogAdmin, catalogPublic)
│   ├── tests/e2e.test.mjs       # Suite end-to-end (npm run test:e2e)
│       ├── services/
│       │   ├── pricing.js       # Resolución de precio por canal + descuento por volumen
│       │   ├── stock.js         # ÚNICO punto que modifica stock: FIFO/FEFO por ubicación, AVAILABLE_STOCK_SQL, PV, movimientos
│       │   ├── rbac.js          # Caché de permisos por rol, plantillas por complejo, rol por defecto
│       │   ├── allocation.js    # Pedidos: reservar (aprobar) / descontar (expedir) / liberar (cancelar)
│       │   ├── locationReplenishment.js # Tareas de reabastecimiento de slots (generar, planificar, ejecutar)
│       │   ├── pos.js           # Venta, precios/IVA, cuenta corriente, anulación, códigos de autorización
│       │   ├── media.js         # Subida y re-codificación de imágenes (multer + sharp)
│       │   ├── catalog.js       # Datos del catálogo (fuente única web/revista) y revista PDF (pdfkit)
│       │   ├── mailer.js        # Correo opcional por SMTP (nodemailer)
│       │   ├── cache.js         # Micro-caché de lecturas agregadas (invalidación por eventos)
│       │   ├── audit.js         # Registro y lectura de auditoría
│       │   └── events.js        # Bus de eventos por complejo (SSE pedidos + transferencias)
│       └── utils/
│           ├── http.js          # HttpError, ah() async wrapper, requireFields, errorHandler
│           ├── logger.js        # Log de errores JSON por día en server/logs/
│           ├── items.js         # Validación de líneas producto/cantidad (transferencias y ventas)
│           ├── passwords.js     # Política, hash (bcrypt 12) y verificación de contraseñas
│           └── tenant.js        # assertOwned(): valida pertenencia de IDs al complejo
└── client/                      # SPA — React 18 + Vite + TailwindCSS 3
    ├── scripts/process-images.mjs  # Genera /public/img/*.webp derivadas de /assets
    ├── public/img/              # Imágenes editadas (duotono, espejado, composición)
    └── src/
        ├── main.jsx / App.jsx   # Router y guardias por rol
        ├── services/api.js      # Axios + interceptores (JWT, X-Complex-Id, 401, errores)
        ├── context/AuthContext.jsx
        ├── hooks/               # useApi (GET + recarga), useOrderEvents (SSE), useReveal
        ├── utils/format.js      # Moneda, fechas, estados
        ├── components/          # AppLayout, ui (Badge, Modal, Toast, Tabs, QtyStepper, LiveBadge…), Icon, Logo, LocationPicker, CustomerPicker, CatalogCard (ficha única de producto), charts (StackedBars, Columns, Lines, ChartCard),
        │                        #   TiltCard, OrderDetail, OrderBuilder, NewOrderModal, TransferDetail, TransferForm
        └── pages/
            ├── Landing.jsx, Login.jsx
            ├── superadmin/Complexes.jsx
            ├── complex/         # Dashboard, Orders, Stock, Reception, Products, Pricing, Providers, Users
            ├── complex/Movements.jsx  # Libro de movimientos (depósito y PV)
            ├── transfers/       # Transfers (bandeja única depósito/PV), Replenishment (sugerencias)
            ├── pos/             # PointsOfSale, PosStock, PosDashboard, PosTerminal (caja), Sales (historial/anulación), Customers (cta. cte.)
            ├── wms/             # Racks (mapa + slots), LocationTasks (reabastecimiento), LogisticsDashboard (gráficos)
            ├── PrintDocument.jsx # Lista de picking, remito y orden de preparación (A4, /imprimir/...)
            ├── admin/           # Roles (RBAC), LogisticsSettings, AuthCodes, CatalogAdmin (catálogo, imágenes, pedidos, revista)
            ├── public/          # PublicCatalog (/c/:slug), Magazine (/c/:slug/revista) — sin login
            ├── operario/Picking.jsx
            └── cliente/         # Shop, MyOrders
```

---

## 3. Esquema de base de datos (3FN)

Todas las tablas son InnoDB, `utf8mb4`. Cada atributo no clave depende solo de la clave completa de su tabla; no hay dependencias transitivas (los nombres de canal, proveedor, producto, etc. se obtienen por JOIN, nunca se copian).

| Tabla | Clave / relaciones | Notas |
|---|---|---|
| `complexes` | PK `id` | Tenant. `activo` = baja lógica. |
| `users` | FK `complex_id → complexes` (NULL solo para SUPER_ADMIN, forzado por `CHECK`) | `email` único global. |
| `client_accounts` | PK/FK `user_id → users`, FK `sales_channel_id → sales_channels` | Datos comerciales 1:1 del CLIENTE y su canal. |
| `sales_channels` | FK `complex_id`; único (`complex_id`,`codigo`) | 5 canales creados automáticamente con cada complejo. |
| `providers` | FK `complex_id`; único (`complex_id`,`cuit`) | |
| `products` | FK `complex_id`; único (`complex_id`,`sku`) | `costo_base` para márgenes. |
| `receptions` | FK `complex_id`, `provider_id`, `recibido_por → users`; único (`provider_id`,`remito`) | Cabecera de inbound. |
| `inventory_batches` | FK `product_id`, `reception_id`; único (`product_id`,`numero_lote`) | `stock_fisico ≥ 0` (CHECK). Índice FEFO. |
| `price_lists` | FK `complex_id`; único (`complex_id`,`nombre`) | `es_base`, vigencia desde/hasta. |
| `channel_price_lists` | PK (`canal_id`,`price_list_id`) | N:M canal ↔ lista. |
| `product_prices` | FK `price_list_id`, `product_id`; único (lista, producto) | `margen_aplicado` informativo (% sobre costo al momento de fijarlo). |
| `volume_discounts` | FK `sales_channel_id`, `product_id`; único (canal, producto, cantidad_minima) | `PORCENTAJE` o `MONTO_FIJO`. |
| `orders` | FK `complex_id`, `cliente_id → users`, `sales_channel_id` | `total` = suma de subtotales (snapshot comercial). |
| `order_items` | FK `order_id`, `product_id`; único (pedido, producto) | `precio_unitario`/`subtotal` = snapshot al confirmar. |
| `order_item_allocations` | FK `order_item_id`, `batch_id` | Lotes tomados para cada línea; `pickeado` por posición. |

| `points_of_sale` | FK `complex_id`; único (`complex_id`,`codigo`) | Sucursal propia (destino de transferencias). |
| `users.point_of_sale_id` | FK → `points_of_sale`; `CHECK` rol PUNTO_VENTA ⇔ no nulo | Vincula el usuario PV a su sucursal. |
| `pos_stock` | PK (`point_of_sale_id`,`product_id`) | `stock_actual ≥ 0`; `stock_minimo`/`stock_optimo` opcionales (`CHECK` óptimo ≥ mínimo). |
| `transfers` | FK `complex_id` (= depósito origen), `point_of_sale_id`, `usuario_creador`, `usuario_aprobador`; único (`complex_id`,`numero`) | `tipo_origen` distingue pedido de PV y reposición. Fechas de cada hito. |
| `transfer_items` | FK `transfer_id`, `product_id`; único (transfer, producto) | `CHECK`: aprobada ≤ solicitada, despachada ≤ aprobada, recibida ≤ despachada. |
| `stock_movements` | FK a producto, lote, PV, recepción, pedido, transferencia, usuario | Cantidad con signo; PV NULL = depósito. Invariante: Σ por ubicación = stock. |
| `audit_log` | FK `complex_id`, `user_id` | Entidad genérica (`transfer`, `order`, `inventory_batch`, `reception`, `point_of_sale`) + IP + estados + detalle JSON. |
| `schema_migrations` | PK `nombre` | Control de migraciones aplicadas. |
| `complexes` (v3) | + `inventory_rotation_method` (FIFO/FEFO), `bloquear_productos_vencidos`, `auth_code_minutos` | Configuración 1:1 con el complejo. |
| `permissions` | PK `codigo` | Catálogo global de permisos (módulo + descripción). |
| `roles` | FK `complex_id` (NULL = plantilla); único (`complex_id`,`nombre`) | `ambito`, `es_sistema` (protegido), soft delete. |
| `role_permissions` | PK (`role_id`,`permission_code`) | N:M rol ↔ permiso. |
| `users.role_id` | FK → `roles` | Rol configurable del usuario. |
| `audit_log` (v3) | + `valor_anterior`, `valor_nuevo` JSON | **Inmutable**: triggers bloquean UPDATE y DELETE. |
| `providers.deleted_at` | — | Soft delete. |
| `storage_locations` | FK `complex_id`; único (`complex_id`,`codigo`) | `codigo` **generado** (`A-01-03-02`); capacidad, peso, `estado_operativo` (HABILITADA/BLOQUEADA/MANTENIMIENTO), mín/máx (F2). DISPONIBLE/OCUPADA se **derivan** del stock. |
| `batch_locations` | FK `batch_id`, `location_id`; único (lote, ubicación) | **Stock real** por lote × ubicación; `fecha_ingreso` (FIFO); nunca se borra (cantidad 0 / soft delete). |
| `inventory_batches` (v3) | + `fecha_elaboracion`; − `ubicacion_rack` | `stock_fisico` = **total cacheado** = Σ `batch_locations` (D2, verificado por test). La API sigue exponiendo `ubicacion_rack` calculado. |
| `order_item_allocations`, `stock_movements` (v3) | + `location_id` | Trazabilidad por ubicación. |
| `batch_locations.cantidad_reservada` (F2) | `CHECK 0 ≤ reservada ≤ cantidad` | Stock comprometido por pedidos aprobados; sigue en la ubicación. |
| `order_item_allocations.estado` (F2) | RESERVADA / DESCONTADA / LIBERADA | Ciclo de la asignación; las previas a 004 quedaron DESCONTADA. |
| `storage_locations.product_id` (F2) | FK → `products` | Slot de picking dedicado (habilita mín/máx). |
| `location_replenishment_tasks` (F2) | FK complejo, ubicación, producto, usuarios; `pendiente_key` generada + único | Una sola tarea PENDIENTE por slot; historial completo. |
| `stock_movements.task_id` (F2) | FK → tareas | Trazabilidad de los movimientos de reabastecimiento. |
| `products.alicuota_iva` (F3) | CHECK alícuotas válidas | Precios de lista finales (IVA incluido); el IVA se discrimina por alícuota. |
| `points_of_sale.sales_channel_id` (F3) | FK → canal | Lista de precios del mostrador (NULL = MINORISTA). |
| `cash_registers` | FK PV; único (PV, código) | Caja con `ultimo_numero` (numeración propia y atómica). |
| `cash_sessions` | FK caja/usuarios; `abierta_key` generada + único | Una sola sesión abierta por caja; arqueo: esperado vs declarado. |
| `customers` | FK complejo; único (complejo, DNI) | REGISTRADO (DNI obligatorio, límite de crédito opcional) u OCASIONAL (nombre + teléfono, sin crédito), por CHECK. |
| `sales` / `sale_items` | FK PV, caja, sesión, cliente, usuario; único (caja, número) | Neto, IVA, descuento, total; `cantidad_anulada` por línea; estados CERRADA / ANULADA_PARCIAL / ANULADA. |
| `payments` | FK sesión, cliente, venta | VENTA / COBRANZA / DEVOLUCION (negativa) por método; base del arqueo. |
| `customer_ledger` | FK cliente, venta, pago | Cuenta corriente: VENTA, PAGO, NOTA_CREDITO, AJUSTE; saldo = Σ(debe − haber). |
| `authorization_codes` | FK complejo, usuarios, venta | Solo **hash** del código; VIGENTE → USADO / EXPIRADO / REVOCADO. |
| `stock_movements.sale_id` (F3) | FK → ventas | EGRESO en PV por venta; INGRESO por anulación. |
| `categories` (F4) | FK complejo; único (complejo, slug) | Orden, visibilidad, baja lógica. |
| `products` (F4) | + `descripcion`, `category_id`, `destacado` | Datos de catálogo. |
| `product_images` | FK producto; `principal_key` generada + único | Una sola principal activa; soft delete; variantes `.webp`, `_t.webp`, `.jpg`. |
| `catalog_settings` | PK/FK complejo; `slug` único con CHECK de formato | Publicación, título, canal de precios, mostrar precios/stock, WhatsApp, email, logo. |
| `catalog_banners` | FK complejo | Banners 3:1 (soft delete). |
| `catalog_requests` / `catalog_request_items` | FK complejo, pedido, usuario | Historial de pedidos del catálogo por canal; INTERNO vinculado a `orders`. |
| vista `producto_lote_ubicaciones` | — | Forma pedida en el requerimiento (producto, lote, rack, cantidad, ingreso, vencimiento) sin duplicar datos. |

**Desnormalizaciones deliberadas (documentadas):** `orders.total`, `order_items.precio_unitario` y `order_items.subtotal` son *snapshots* históricos: deben conservar el precio pactado aunque la lista cambie luego. No son dependencias funcionales de datos vigentes.

### Reglas de negocio clave
- **Precio por canal** (`services/pricing.js`): lista vigente asignada al canal (`es_base = 0`) con fecha de inicio más reciente → si no hay, lista base vigente. Luego se aplica el descuento por volumen con mayor `cantidad_minima ≤ cantidad`. **El precio siempre se calcula en el servidor.**
- **FEFO/FIFO** (`services/allocation.js`): al pasar a `EN_PICKING`, se bloquean lotes (`FOR UPDATE`), se ignoran vencidos, se ordena por vencimiento ascendente (NULL al final) y luego por fecha de ingreso; se descuenta `stock_fisico` y se crean `order_item_allocations`. Si falta stock, la transacción se revierte (409).
- **Expedición:** solo si todas las posiciones de picking están confirmadas.
- **Tiempo real:** `GET /api/events/stream` (SSE; `/orders/stream` se mantiene por compatibilidad). Cada rol recibe solo sus eventos. El token viaja por query string porque `EventSource` no admite headers.
- **Transferencias:** el despacho descuenta lotes del depósito por FEFO y registra `TRANSFERENCIA` negativa por lote; la recepción suma a `pos_stock` y registra `TRANSFERENCIA` positiva. Diferencias en recepción quedan en observaciones y auditoría. No se puede cancelar algo despachado.
- **Rotación (v3):** `services/stock.js → takeFromDepot` ordena según la política del complejo. FEFO: vencimiento → ingreso → recorrido (pasillo, módulo, nivel, posición). FIFO: ingreso → alta del lote → recorrido. Solo ubicaciones habilitadas y activas; vencidos excluidos si `bloquear_productos_vencidos`. `AVAILABLE_STOCK_SQL` aplica exactamente la misma regla para "disponible", así lo que se ve disponible es lo que se puede retirar.
- **Reserva (F2):** disponible = cantidad − reservada (`AVAILABLE_STOCK_SQL`). Ajustes no pueden bajar de lo reservado; reubicaciones y despachos solo toman stock libre.
- **Reabastecimiento (F2):** tras cada expedición o despacho se revisan las ubicaciones afectadas; si un slot queda bajo mínimo se crea (o actualiza) su tarea con `máximo − actual`. La necesidad se recalcula al ejecutar; el movimiento se limita a la capacidad libre del destino.
- **POS (F3):** toda operación de dinero exige una sesión de caja abierta. Contado: pagos ≥ total (el excedente solo en efectivo = vuelto). Parcial / cuenta corriente: cliente registrado con límite; se valida `saldo + deuda ≤ límite`. Stock del PV bloqueado en orden de producto (sin deadlocks) y nunca negativo. Anulación: con `ventas.anular` directo; si no, código de 6 dígitos (hash SHA-256 con secreto del servidor), un uso, vencimiento configurable; límite de 10 intentos/15 min por usuario. Contado → devolución en efectivo; a cuenta → nota de crédito.
- **Catálogo (F4):** una sola consulta (`services/catalog.js → catalogData`) alimenta el catálogo público, la revista web y la PDF. Nunca expone costos; el precio es el del canal configurado (MINORISTA por defecto). Endpoints públicos con rate limit (pedidos 8/10 min, PDF 10/min por IP, configurable con `PUBLIC_ORDER_LIMIT` / `PUBLIC_PDF_LIMIT`), campo trampa anti-bots y validación de contacto. Imágenes: MIME permitido + decodificación real con sharp, sin EXIF, nombre aleatorio, máximo 5 MB, servidas en `/uploads` con caché inmutable.
- **Capacidad:** ingresos y reubicaciones validan la capacidad de la ubicación con bloqueo de fila.
- **Reposición sugerida:** si `actual + en_camino < mínimo` → `sugerido = óptimo − actual − en_camino`. Solo sugiere; nunca genera movimientos.

---

## 4. Configuración y ejecución

### Requisitos
Node.js ≥ 20, MySQL ≥ 8.0.16 (se usan `CHECK` constraints y `JSON_ARRAYAGG`).

### Variables de entorno (`server/.env`)
| Variable | Ejemplo | Descripción |
|---|---|---|
| `PORT` | `4000` | Puerto de la API |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Origen permitido por CORS |
| `DB_HOST` / `DB_PORT` | `localhost` / `3306` | |
| `DB_USER` / `DB_PASSWORD` | `root` / `***` | |
| `DB_NAME` | `depositos_distribucion` | Se crea automáticamente |
| `JWT_SECRET` | cadena aleatoria larga | **Obligatoria** |
| `JWT_EXPIRES_IN` | `8h` | |

Correo (opcional, para pedidos del catálogo por email): `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_SECURE`. Sin SMTP el pedido se guarda igual y el visitante lo envía desde su cliente de correo (`mailto`).

Cliente (opcional, `client/.env`): `VITE_API_URL` (por defecto `/api`, proxy de Vite a `localhost:4000`).

### Comandos
```bash
# Backend
cd server
cp .env.example .env        # completar DB_PASSWORD y JWT_SECRET
npm install
npm run db:migrate          # crea la BD, aplica schema.sql y las migraciones pendientes (seguro sobre BD existente)
npm run db:seed             # datos demo
npm run db:reset            # DROP + migrate + seed
npm run dev                 # API en http://localhost:4000/api
npm run db:reset && npm run test:e2e   # suite end-to-end (levanta su propia API en :4100)
npm run bench               # benchmark de volumen (base aparte `depositos_bench`, ~100k lotes)

# Frontend
cd client
npm install
npm run images              # regenera /public/img a partir de /assets (opcional)
npm run dev                 # http://localhost:5173
npm run build
```

### Usuarios demo (contraseña `Demo1234!`)
`super@demo.com` · `admin.norte@demo.com` · `operario.norte@demo.com` · `cliente1.norte@demo.com` (Minorista) · `cliente2.norte@demo.com` (Supermercado) · `cliente3.norte@demo.com` (HORECA) · `cliente4.norte@demo.com` (Mayorista) · `cliente5.norte@demo.com` (Drugstore). Catálogo público de demo: `/c/complejo-norte` (revista: `/c/complejo-norte/revista`). Puntos de venta: `pv1.norte@demo.com` (PV01), `pv2.norte@demo.com`, `pv3.norte@demo.com`. Igual para `.sur`.

### Endpoints principales (`/api`)
| Método | Ruta | Roles |
|---|---|---|
| POST | `/auth/login` | público (rate limit 20/15min) |
| GET | `/auth/me` | autenticado |
| GET/POST/PUT/DELETE | `/admin/complexes[/:id]` | SUPER_ADMIN |
| GET/POST | `/admin/complexes/:id/admins` | SUPER_ADMIN |
| GET | `/admin/kpis` | SUPER_ADMIN |
| GET | `/dashboard` | SA, ADMIN, OPERARIO |
| GET/POST, PATCH `/:id/active` | `/users` | SA, ADMIN |
| CRUD | `/providers`, `/products` | lectura staff, escritura SA/ADMIN |
| GET, PATCH `/:id` | `/inventory/batches` | staff |
| GET/POST | `/inventory/receptions` | staff |
| GET, PUT `/:id` | `/channels` | staff / SA, ADMIN |
| GET/POST/DELETE | `/volume-discounts` | SA, ADMIN |
| GET/POST/PUT | `/price-lists[/:id]`, `/price-lists/:id/prices` | SA, ADMIN |
| GET | `/catalog[?channel_id=]` | CLIENTE (su canal) / staff |
| GET | `/orders`, `/orders/:id`, `/orders/stream` | todos (CLIENTE solo los propios) |
| POST | `/orders/quote`, `/orders` | SA, ADMIN, CLIENTE |
| POST | `/orders/:id/advance` | staff (aprobar: solo SA/ADMIN) |
| PATCH | `/orders/:id/allocations/:allocId` | staff |
| GET | `/events/stream` | todos (filtrado por rol) |
| GET/POST, PUT `/:id` | `/points-of-sale` | ver: depósito y PV (solo el propio); escribir: `pos.manage` |
| GET, PUT | `/points-of-sale/:id/stock`, `/points-of-sale/:id/stock-levels` | `pos.stock.view` / `pos.stock.levels` |
| GET | `/pos/dashboard` | PV (propio) / depósito con `?point_of_sale_id=` |
| GET | `/replenishment/suggestions[?point_of_sale_id=]` | `replenishment.suggestions` |
| GET | `/stock-movements` | `movements.view` (PV solo los suyos) |
| GET/POST | `/transfers`, `GET /transfers/:id`, `PUT /transfers/:id` (borrador) | según permisos `transfers.*` |
| POST | `/transfers/:id/{submit,approve,prepare,dispatch,receive,close,cancel}` | permiso por acción |
| POST | `/auth/password` | autenticado (cambio propio, exige la actual) |
| POST | `/users/:id/password` | `usuarios.gestionar` (blanqueo) |
| POST | `/orders/:id/cancel` | `pedidos.cancelar` |
| GET | `/transfers/:id/picking-plan` | ver transferencias |
| GET · POST · POST · POST | `/location-tasks` · `/location-tasks/generate` · `/location-tasks/:id/execute` · `/location-tasks/:id/cancel` | staff · `reabastecimiento.ejecutar` |
| GET | `/dashboard/logistics` | staff |
| GET · POST · GET · POST · POST | `/registers` · `/registers` · `/registers/:id/session` · `/registers/:id/open` · `/registers/:id/close` | `ventas.ver` · `pos.manage` · `ventas.ver` · `caja.operar` |
| GET · POST · POST | `/pos-catalog?register_id=` · `/sales/quote` · `/sales` | `ventas.crear` |
| GET · GET · POST | `/sales` · `/sales/:id` · `/sales/:id/void` | `ventas.ver` · — · `ventas.anular` o código |
| GET · POST · POST | `/authorization-codes` · `/authorization-codes` · `/authorization-codes/:id/revoke` | `autorizacion.generar` |
| GET · POST · PUT | `/customers?q=` · `/customers` · `/customers/:id` | ventas/clientes · `clientes.crear` · `clientes.editar` |
| GET · POST · POST | `/customers/:id/account` · `/customers/:id/payments` · `/customers/:id/adjustments` | `pagos.gestionar` · `pagos.gestionar` · `ventas.anular` |
| GET | `/inventory/dedicated-slots[?product_ids=]` | staff (slot dedicado vigente por producto, una consulta) |
| GET · GET · POST · POST | `/product-import/config` · `/product-import/history` · `/product-import/preview` · `/product-import/confirm` | admin + `productos.importar` + complejo con `importacion_articulos` (multipart, campo `archivo`) |
| GET · GET · POST | `/public/catalog/:slug` · `/public/catalog/:slug/revista.pdf` · `/public/catalog/:slug/requests` | **público** (solo catálogos publicados) |
| GET/PUT · POST | `/catalog-admin/settings` · `/catalog-admin/logo` | `catalogo.gestionar` |
| CRUD | `/catalog-admin/categories`, `/catalog-admin/banners` | `catalogo.gestionar` |
| GET · PUT · POST · PATCH · DELETE | `/catalog-admin/products` · `/catalog-admin/products/:id` · `/catalog-admin/products/:id/images` · `/catalog-admin/images/:id/main` · `/catalog-admin/images/:id` | `catalogo.gestionar` |
| GET · PATCH · GET | `/catalog-admin/requests` · `/catalog-admin/requests/:id` · `/catalog-admin/preview` | `catalogo.gestionar` |
| GET/PUT | `/settings/logistics` | ver: staff · editar: `logistica.configurar` |
| GET | `/locations[?pasillo,estado,q]`, `/locations/summary`, `/locations/:id` | staff |
| POST/PUT/DELETE | `/locations[/:id]` (POST admite grilla de rangos) | `racks.gestionar` |
| GET | `/inventory/stock[?product_id,location_id,q,vencidos]` | staff |
| PATCH / POST | `/inventory/stock/:id` (ajuste) · `/inventory/stock/:id/relocate` | `inventario.gestionar` |
| GET/POST/PUT/DELETE | `/roles[/:id]` · GET `/permissions` | `roles.gestionar` |
| PATCH | `/users/:id/role` | `usuarios.gestionar` o `roles.gestionar` |

---

## 5. Bitácora de cambios (Change Log)

| Fecha | Tipo | Detalle |
|---|---|---|
| 2026-11-13 | Infra | Skills de `emilkowalski/skills` disponibles en `.claude/skills/` (animación, diseño, UI). |
| 2026-11-13 | BD | `schema.sql` inicial en 3FN: `complexes`, `users`, `client_accounts`, `sales_channels`, `providers`, `products`, `receptions`, `inventory_batches`, `price_lists`, `channel_price_lists`, `product_prices`, `volume_discounts`, `orders`, `order_items`, `order_item_allocations`. |
| 2026-11-13 | BD | Tablas añadidas al modelo del prompt: `client_accounts` (canal y datos fiscales del cliente), `receptions` (inbound por remito), `order_item_allocations` (trazabilidad de lotes por pedido). |
| 2026-11-13 | Backend | Express + mysql2, JWT, RBAC, resolución de tenant, rate limit en login, helmet. |
| 2026-11-13 | Backend | Módulos: auth, complexes, users, providers, products, inventory (lotes y recepciones), channels + volume discounts, price lists, catalog, orders (cotización, alta, avance de estado, picking, SSE), dashboard. |
| 2026-11-13 | Backend | Servicios `pricing` (precio por canal + descuento) y `allocation` (FEFO/FIFO). |
| 2026-11-13 | Backend | Scripts `db:migrate`, `db:seed`, `db:reset`. |
| 2026-11-13 | Frontend | Vite + React + Tailwind 3; Axios con interceptores; AuthContext; guardias por rol. |
| 2026-11-13 | Frontend | Landing con escena isométrica 3D en CSS, tarjetas con tilt 3D y revelado al hacer scroll; Login. |
| 2026-11-13 | Frontend | Panel SUPER_ADMIN (complejos y administradores). Panel de complejo: Dashboard, Pedidos en vivo, Stock, Recepción, Productos, Precios y canales, Proveedores, Usuarios. Operario: Picking táctil. Cliente: Catálogo y Mis pedidos. |
| 2026-11-13 | Assets | `client/scripts/process-images.mjs`: duotono de marca, espejado, recorte, trama y composición de las fotos de `/assets` → `client/public/img/*.webp`. |
| 2026-11-13 | Backend | Mensaje claro si el puerto de la API está ocupado (`EADDRINUSE`). |
| 2026-11-20 | BD | Migración `001_abastecimiento_bidireccional.sql`: `points_of_sale`, `pos_stock`, `transfers`, `transfer_items`, `stock_movements`, `audit_log`; rol `PUNTO_VENTA` + `users.point_of_sale_id`; saldo inicial de movimientos para el stock histórico. Sistema de migraciones versionadas (`schema_migrations`). |
| 2026-11-20 | Backend | Módulo de transferencias unificado (pedido PV / reposición depósito), sugerencias de reposición, stock por PV, libro de movimientos, auditoría, matriz de permisos, SSE generalizado (`/events/stream`). |
| 2026-11-20 | Backend | Refactor: `services/stock.js` centraliza FEFO y movimientos (lo usan pedidos y transferencias); recepción genera INGRESO; ajuste de lote genera AJUSTE auditado; picking genera EGRESO; pedidos auditados. |
| 2026-11-20 | Backend | Correcciones: `/orders`, `/orders/:id` y `/catalog` ahora restringidos por rol; N+1 eliminados en alta de pedidos, recepción y precios; import duplicado en canales; `trust proxy` para IP real en auditoría. |
| 2026-11-20 | Frontend | Vistas: Transferencias (bandeja única depósito/PV con pestañas), Reposición sugerida, Puntos de venta, Stock del PV (niveles mín/óptimo), Panel PV, Movimientos. Dashboard de depósito con indicadores de abastecimiento. Rol PV en Usuarios. |
| 2026-11-20 | Frontend | Componentes compartidos nuevos en `ui.jsx`: `Tabs`, `QtyStepper` (ahora también usado por `OrderBuilder`), `LiveBadge`, `TransferBadge`. `useLiveEvents` reemplaza a `useOrderEvents` (alias conservado). Fix: remontaje de listas en Picking. |
| 2026-11-20 | Tests | `server/tests/e2e.test.mjs`: 9 suites (regresión, ambos flujos, validaciones, permisos, auditoría, invariante del libro de stock). |
| 2026-11-20 | Plan | `docs/PLAN_WMS_POS.md`: auditoría y plan v3 en 6 fases (WMS, POS, catálogo). Decisiones D1–D4 aprobadas. |
| 2026-11-20 | BD | Migración 002: configuración logística por complejo, `permissions`/`roles`/`role_permissions`/`users.role_id` (usuarios existentes migrados con permisos equivalentes), `audit_log` con anterior/nuevo e inmutable por triggers, soft delete de proveedores. |
| 2026-11-20 | BD | Migración 003: `storage_locations`, `batch_locations`, `fecha_elaboracion`, `location_id` en asignaciones y movimientos, conversión de `ubicacion_rack` texto → entidades (verificada sin pérdida), vista `producto_lote_ubicaciones`. |
| 2026-11-20 | Backend | F0: RBAC desde BD (`services/rbac.js`, `attachPermissions`), controladores de roles y configuración, auditoría de productos/proveedores/usuarios/racks/configuración, logger de errores, deadlocks → 409. |
| 2026-11-20 | Backend | F1: `stock.js` con FIFO/FEFO configurable, multiubicación, capacidad, reubicación y ajuste por ubicación; `AVAILABLE_STOCK_SQL` reemplaza 6 subconsultas duplicadas; controlador de ubicaciones con generación en grilla; recepción por ubicación (compat por código). |
| 2026-11-20 | Frontend | Páginas Racks (mapa por pasillo), Configuración logística, Roles y permisos; Stock por ubicación con Ajustar/Reubicar; Recepción con `LocationPicker` y fecha de elaboración; rol editable en Usuarios; dashboard con ocupación y vencidos; lista de picking con pasillo/módulo/nivel/posición. |
| 2026-11-20 | BD | Migración 004: `cantidad_reservada`, estado de asignaciones, `CANCELADO` en pedidos, slots de picking, `location_replenishment_tasks`, `task_id` en movimientos, permisos `reabastecimiento.ejecutar` y `pedidos.cancelar`. |
| 2026-11-20 | Backend | F2: reserva al aprobar / egreso al expedir / liberación al cancelar; `planFromDepot` (plan reutilizable, con o sin bloqueo); tareas de reabastecimiento automáticas sin duplicados; orden de preparación de transferencias; dashboard logístico. |
| 2026-11-20 | Frontend | F2: Panel logístico (gráficos SVG propios, paleta validada, tabla accesible, tooltips), Reabastecer ubicaciones, slots en Racks, reservas visibles en Stock, cancelar pedido, documentos imprimibles. |
| 2026-11-20 | BD | Migraciones 005 (POS: IVA, canal del PV, cajas, sesiones, clientes, ventas, pagos, cuenta corriente, códigos de autorización, permisos `caja.operar`/`ventas.ver`) y 006 (Caja 1 para PV existentes). |
| 2026-11-20 | Backend | F3: `services/pos.js` y `pos.controller.js`; `utils/items.js` compartido con transferencias; SSE de ventas por PV; ventas del día en el panel del PV; PV nuevos nacen con caja. |
| 2026-11-20 | Frontend | F3: POS (apertura/cierre, catálogo con stock, carrito, IVA, pagos múltiples, vuelto, venta rápida), Ventas (historial, detalle, anulación con código), Clientes y cuenta corriente, Códigos de autorización, comprobante imprimible (80 mm / A4). |
| 2026-11-20 | BD | Migración 007: categorías, datos de catálogo del producto, imágenes, configuración del catálogo (privada por defecto para complejos existentes), banners, historial de pedidos del catálogo, permiso `catalogo.gestionar`. |
| 2026-11-20 | Backend | F4: `media.js` (sharp), `catalog.js` (datos únicos + PDF con pdfkit), `mailer.js` (SMTP opcional), endpoints públicos con rate limit y honeypot, pedido interno (`origen: CATALOGO` en `/orders`), `/catalog` del cliente con imagen/descripción/categoría, `db:reset` limpia `uploads/`. Fix: pie de página del PDF generaba páginas en blanco. |
| 2026-11-20 | Frontend | F4: `CatalogCard` única (catálogo público, revista y `OrderBuilder`), catálogo público responsive con carrito persistente y envío multicanal, revista web con índice y descarga PDF, administración del catálogo (configuración, logo, banners, imágenes, categorías, pedidos, generador de revista). |
| 2026-11-22 | Recepción | Slot dedicado en Recepción: `services/dedicatedSlots.js` (fuente única, una consulta, slot vigente determinístico, filtrado por complejo = depósito), `GET /inventory/dedicated-slots`, recepción sin ubicación usa el slot si está habilitado, `logEvent` (log operativo `app-*.log`) con resultado por línea y advertencia por slot eliminado, auditoría con el resultado. Frontend: "Ubicación sugerida" con badges; `LocationPicker` controlado y con lista compartida (antes una petición por línea). 6 pruebas nuevas (43 total). |
| 2026-11-23 | Productos | Importación de artículos por CSV, solo para complejos habilitados (`complexes.importacion_articulos`; la migración 009 habilita a MotoRepuestos Prieto —entonces llamado Gabriel Prieto, renombrado por la 024—; el SUPER_ADMIN puede cambiarlo). Migración 009: `product_providers` (N:M), `providers.cuit` NULL con `pendiente_datos` + CHECK, `product_imports`, permiso `productos.importar`. `services/productImport.js` (csv-parse; coma, punto y coma o tabulación; UTF-8 o Windows-1252; vista previa sin escrituras; confirmación recalculada en transacción por lotes de 500, con GET_LOCK por complejo). Precio de venta a la lista vigente del canal del PV (MINORISTA por defecto; crea Lista Base si no hay). No toca costo ni stock. `utils/text.js` (slugify compartido). Fix: margen global sobre productos sin costo dejaba precio 0. Proveedores con "CUIT pendiente". 5 pruebas nuevas (48 total). |
| 2026-11-23 | Búsqueda | Búsqueda inteligente por tokens en todo el sistema: palabras en cualquier orden, mínimo 3 caracteres por palabra, AND entre palabras, sin distinguir mayúsculas ni acentos, ranking por relevancia. Backend: `utils/search.js` (`tokenize`, `buildSearch`, `applySearch`) en stock, ubicaciones, ventas, clientes y transferencias. Frontend: `utils/search.js` (`smartFilter`, espejo del backend) para listas en memoria (POS, pedidos, transferencias, catálogo público) y hook `useSmartSearch` (debounce + solo re-consulta si cambian los tokens válidos); `useApi` cancela la solicitud anterior (AbortController). `npm run test:unit` (4 pruebas) + 1 e2e (49 total). |
| 2026-11-24 | Puntos de venta | Productos asignados por PV (migración 010: `pos_stock.asignado`; rollback en `db/rollback/`). El usuario PUNTO_VENTA solo ve y opera sus productos asignados (stock, catálogo POS, pedidos al depósito, ventas, movimientos, sugerencias y dashboard). `services/productScope.js` + middleware `canAccessAssignedProducts` (403 + audit_log ACCESO_DENEGADO). Asignación en Puntos de venta → Stock (`PUT /points-of-sale/:id/products`, permiso pos.manage); se asigna también al enviar una reposición o fijar niveles. Script idempotente `npm run stock:inicial -- --complejo "X" --cantidad N [--dry-run] [--rollback]`. 1 prueba nueva (50 total). |
| 2026-11-24 | Reingresos | Migración 011 (rollback en `db/rollback/`). Consulta de disponibilidad del depósito al armar pedidos (`GET /points-of-sale/:id/depot-availability`, solo lectura, permiso `deposito.stock.consultar`): disponible, reservado, comprometido, disponible para transferencia, último ingreso, última reposición, stock PV, sugerido (misma regla que las sugerencias: `SUGGESTED_SQL`) e indicador Disponible/Stock bajo/Sin stock. Reingreso PV → depósito por artículo o por reposición recibida (`POST /returns`, `GET /returns`, `GET /returns/:id`, `GET /returns/returnable-transfers`, `/return-reasons`), tablas `product_returns`/`product_return_items`/`return_reasons`, `transfer_items.cantidad_devuelta`, estados PARCIALMENTE_DEVUELTO/DEVUELTO, movimientos DEVOLUCION/REINGRESO con `return_id`. Permisos `reingresos.crear`, `reingresos.ver`, `reingresos.motivos`. Seed de prueba `npm run seed:reingresos`. 2 pruebas nuevas (52 total). |
| 2026-11-25 | Proveedores · Transferencias | Migración 012 (idempotente; rollback en `db/rollback/`): `providers.estado` ACTIVO/INACTIVO y `providers.telefono` normalizado `+549XXXXXXXXXX` (CHECK). `PATCH /providers/:id/status`, `DELETE /providers/:id/permanent` (confirmación con la razón social; bloquea si tiene recepciones; borra sus relaciones con productos; audita el registro completo). Recepción solo con proveedores activos (`/providers?activos=1` + validación backend). Componente `InventorySelectionGrid` (grilla temporal: agregar, editar, quitar, totales, sin duplicados) usado por pedidos y reposiciones; se guarda solo al confirmar. El pedido del PV busca en el catálogo del depósito con stock (`depot-availability?origen=deposito`: stock disponible, precio, unidad; pedir un producto lo asigna al PV) y el backend rechaza cantidades mayores al disponible del depósito (al crear y al enviar un borrador). Fix: id no numérico en acciones de transferencia → 404. 2 pruebas nuevas (54 total). |
| 2026-11-25 | Pedidos PV · Cliente | Migración 013 (rollback en `db/rollback/`): cliente opcional en los pedidos del PV (`transfers.customer_id` → customers, o `cliente_manual_nombre/telefono/documento/observaciones` solo para ese pedido; CHECKs: uno u otro, nunca ambos, y solo en PEDIDO_PUNTO_VENTA). `services/transferCustomer.js` (validación y sanitización únicas), `cliente` en `POST /transfers` y `PUT /transfers/:id`, nuevo `PATCH /transfers/:id/customer` (BORRADOR o PENDIENTE, auditado). Listado, búsqueda, detalle e impresión muestran el cliente sin importar su origen. Componente `OrderCustomerSelector` (reutiliza `CustomerPicker`). 1 prueba nueva (56 total). |
| 2026-11-25 | Productos · Imágenes · Catálogo PV | Migración 014 (idempotente; rollback en `db/rollback/`): `products.utilidad` (0), `marca`, `observaciones`. Edición avanzada de productos (datos, costo, IVA, utilidad, precio de venta en la lista vigente sin recálculo automático, imagen principal + 3 adicionales con reemplazo, orden y borrado físico). `services/productImages.js` (compartido con Catálogo digital), `services/media.js`: `.env` MAX_UPLOAD_SIZE / MAX_IMAGES_PER_PRODUCT / PRODUCT_IMAGE_PATH, `sharp.concurrency(2)`, formato real validado, 1400 px fit inside WEBP q80 effort 4, borrado de archivos con validación de ruta. Optimización previa en el navegador (`utils/imageOptimize.js`). Endpoints `GET /products/:id`, `POST /products/:id/images`, `PUT /products/:id/images/order`, `PATCH /products/:id/images/:imageId/principal`, `DELETE /products/:id/images/:imageId`, `GET /points-of-sale/:id/catalog[/:productId]`. Página **Nuestros productos** (`/pv/nuestros-productos`; depósito: `/app/puntos-venta/:id/catalogo`). `npm run images:cleanup [-- --dry-run]`. **Fix crítico:** `db:reset` de bases de prueba borraba `server/uploads` (compartido con la base real); ahora cada base usa su carpeta (`src/config/uploads.js`). 3 pruebas e2e + 3 unitarias nuevas. |
| 2026-11-27 | Producción | API escucha en `HOST` (por defecto 127.0.0.1), controles de arranque con `NODE_ENV=production` (JWT_SECRET fuerte, CLIENT_ORIGIN, DB_USER ≠ root), `CLIENT_ORIGIN` admite varios orígenes, apagado ordenado para PM2 (`wait_ready`). Proxy de Vite, pruebas y scripts usan 127.0.0.1. Nuevos: `server/.env.production` (en .gitignore), `deploy/nginx/nodologistico.net.conf` (listo para `certbot --nginx`), `deploy/ecosystem.config.cjs`, `docs/DESPLIEGUE_PRODUCCION.md`. |
| 2026-11-30 | UX móvil (modo operador) | Hook `useVisualViewport` (`--vvh`, `--kb`, `--vvt`, clase `kb-open`) + viewport `interactive-widget=resizes-content`. Modal acotado al área visible con cabecera fija, cuerpo con scroll propio y `footer` anclado. Grilla de selección: buscador sticky, +1/+5/+10 sin cerrar el teclado, tarjetas en móvil. POS: buscador sticky y carrito anclado sobre el teclado con total y Cobrar. Inputs de 16px en pantallas táctiles (sin zoom en iOS), hover solo en dispositivos con mouse. |
| 2026-11-30 | Control operativo | Consola de rendición de puntos de venta para el administrador (`/app/control-operativo`): KPIs, grilla con semáforo, alertas, detalle con solapas Ventas / Movimientos / Auditoría, revisiones formales append-only con conteo físico opcional y reportes PDF, Excel y CSV. Migración 015 (`pos_controls`, `pos_control_items`, permisos `rendiciones.ver` y `rendiciones.revisar`). Ver `docs/CONTROL_OPERATIVO.md`. |
| 2026-11-30 | Gastos de caja y control por sesión | **Caja → Gastos** (PV): gastos de la caja abierta con comprobante (sharp), editables solo con la caja abierta. Servicio único `services/cashSession.js`: recaudación esperada = cobrado − gastos en resumen, cierre, control, reportes y API. Control operativo por **sesión de caja** (una fila y una revisión por caja, sin arrastre entre cajas) y disponible para todos los administradores. Migración 016. |
| 2026-11-30 | Revisión de la caja activa | La caja abierta se puede revisar (arqueo parcial, `pos_controls.sesion_abierta`, migración 017) y nunca se da por rendida hasta su revisión final; las cajas abiertas se listan siempre; control optimista del estado (`caja_abierta`, 409); detalle de caja sin estado arrastrado entre sesiones; logs `DEBUG_CONTROL`. |
| 2026-12-01 | Permisos dinámicos | Menú y guards de rutas construidos solo desde `/auth/me` (`modulos`, registro único `server/src/services/modules.js`) con los permisos vigentes en la base; huella `X-Perm-Version` en cada respuesta → el cliente se resincroniza solo al cambiar un rol (sin re-login); `/auth/me` con `no-store`. Migración 018: permiso por módulo (`pedidos.ver`, `stock.ver`, `ubicaciones.ver`, `logistica.ver`, `productos.gestionar`, `precios.gestionar`, `proveedores.gestionar`) otorgado a los roles que ya tenían acceso; la API los exige. |
| 2026-12-04 | RBAC y codificación | Control operativo pasa a depender de `rendiciones.ver/revisar` (también para roles de depósito: `/picking/control-operativo`); migración 019 (preserva el acceso de administradores y elimina los permisos huérfanos `auditoria.ver`, `costos.ver`, `ventas.editar`). Herramientas `npm run rbac:audit` y `npm run db:fix-encoding` (reparación de texto `pol├¡tica`); charset utf8mb4 explícito en conexiones; Nginx `charset utf-8`; `LOGIN_RATE_LIMIT`. Logs temporales `DEBUG_CONTROL` eliminados. |
| 2026-12-04 | Productos: filtros avanzados | Búsqueda, proveedor (incl. "Sin proveedor"), categoría (incl. "Sin categoría") y estado combinables, resueltos en el servidor con paginación (`GET /products/search`, `GET /products/filters`, `services/productSearch.js`); filtros y página en la URL (se conservan al editar, guardar y recargar); tarjetas en celular. Migración 020: índices `ix_products_complex_nombre` y `ix_products_complex_categoria`. `GET /products` sin cambios (listas de consulta de otras pantallas). |
| 2026-12-04 | Productos: filtros dependientes | Facetas en el servidor: cada filtro (Artículo, Proveedor, Categoría, Estado) ofrece solo las opciones compatibles con los demás y su cantidad de productos (`GET /products/filters` con la selección actual); selector de Artículo con sugerencias filtradas (`GET /products/suggest`); un único constructor de condiciones para grilla, opciones y sugerencias. Migración 021: índice `ix_pp_provider_product` (reemplaza `ix_pp_provider`). |
| 2026-12-06 | Ventas auditadas no anulables | Una venta cuya caja tiene como última revisión final APROBADO (o un período aprobado anterior a 016) no se anula por UI, API ni código de autorización: 409 `{ success:false, message }`, intento auditado (`ANULACION_BLOQUEADA`). Errores de la API con forma uniforme `{ success, message, error }`. |
| 2026-12-06 | Usuarios y RBAC coherente | Edición completa (`PUT /users/:id`), borrado definitivo solo sin historial operativo (`DELETE /users/:id`, `GET /users/:id/dependencies`), anti escalada de privilegios, último Administrador General protegido. Causa del "permiso sí / menú no": los módulos de administración solo tenían ruta `/app` → el personal de depósito recibe `/picking/x` derivado y la API autoriza por permiso. Permisos de acción con su pantalla obligatoria; roles PV sin permisos sin efecto. Ámbito, complejo y PV se leen de la base en cada request; `sesion_version` revoca sesiones al cambiar clave/ámbito/estado. Accesos denegados auditados. Migración 022. Responsive: tablas apiladas en celular (`utils/stackTables.js`), pestañas que bajan de línea, sin scroll horizontal en 320–1440 px. |
| 2026-12-09 | Caja: saldo inicial e ingresos/retiros | Fórmula única `saldo esperado = saldo inicial + ventas en efectivo + ingresos − gastos − retiros` (`calculateExpectedClosingBalance` / `calculateCashBalance` en `services/cashSession.js`). Ingresos y retiros manuales (`/registers/:id/movements`, tabla `cash_movements`, auditados; un retiro no supera el efectivo disponible). Monto inicial obligatorio (0 permitido). Al cierre se guardan todas las partidas y la diferencia (sobrante / faltante / cuadrado); auditoría `APERTURA_CAJA` / `CIERRE_CAJA`. Resumen de cierre con diferencia en vivo, comprobante imprimible `/imprimir/caja/:id/cierre` y reportes con saldo inicial, esperado, contado y estado. Migración 023. |
| 2026-12-09 | Pedidos, imágenes, stock, comprobantes A4, WhatsApp | "Cargar pedido": autocomplete de clientes mayoristas activos (`GET /clients/lookup`: nombre, apellido, razón social, CUIT, teléfono, email; índice `ix_users_complex_rol`); pedidos de PV solo con clientes activos. Miniatura de producto uniforme 480×480 WebP (cover centrado) y cards con `object-fit: cover`; `npm run images:thumbs [-- --dry-run]` regenera las existentes. El POS solo ofrece productos con stock > 0 (carrito que se ajusta solo); pedidos, Nuestros productos y Productos los muestran con badge "Sin stock" y filtro Todos / Con stock / Sin stock. Comprobante de venta y recibo de cobranza en PDF A4 vertical generado en el servidor (`services/receipts.js`, logo, datos del complejo, número, observaciones); compartir por Web Share API (archivo) o `wa.me` con link firmado que vence (`/api/public/receipts/:token`, `RECEIPT_LINK_DAYS`). Complejo "Gabriel Prieto" → "MotoRepuestos Prieto" (nombre y título del catálogo; no el usuario persona ni el slug ni la auditoría). Migración 024. |
| 2026-12-09 | Imágenes de producto que no se veían | Causa en VPS: en Nginx la `location` regex de estáticos (`\.(…|webp|jpe?g…)# NodoLogístico — Depósitos centrales y distribución multicanal
| 2026-12-10 | Importar artículos → modo "Actualizar precios" | Mismo módulo y endpoints (`/product-import/preview` y `/confirm` con `modo=PRECIOS`). Solo cambia el precio de venta (lista del canal elegido) de artículos EXISTENTES cuya categoría, proveedor (cualquiera de los del artículo), código y artículo coinciden (sin distinguir mayúsculas, acentos ni espacios); nunca crea ni modifica otros datos. Estados: Actualizado / Sin cambios / No encontrado (con el campo que no coincide) / Registro incompleto / Error. Vista previa sin escritura + confirmación; resumen final, detalle filtrable (cards en móvil), exportación CSV (también de importaciones anteriores: `GET /product-import/:id`). CSV o Excel `.xlsx` (lector propio sin dependencias, `services/xlsx.js`). Auditoría `IMPORTACION_PRECIOS` + historial con id de importación. 10.000 filas: ~0,25 s vista previa, ~0,8 s confirmación. Migración 025 (columnas en `product_imports`; sin índices nuevos). |
| 2026-12-12 | Productos: eliminación definitiva | Botón Eliminar (papelera) en la grilla y en las cards móviles, solo con el permiso nuevo `productos.eliminar` (por defecto: Administrador General; asignable en Roles). `GET /products/:id/delete-check` + `DELETE /products/:id`: solo se elimina si el producto NO tiene historial (lotes, movimientos, ventas, pedidos, transferencias, reingresos, control operativo, solicitudes de catálogo, tareas de reposición o stock en PV); si lo tiene → 409 `PRODUCT_HAS_HISTORY` con el detalle y la opción de desactivarlo (`PATCH /products/:id/estado`). Se borran con él precios, proveedores asignados, descuentos, asignaciones a PV sin stock e imágenes (archivos incluidos); la ubicación dedicada se libera. Auditoría `ELIMINACION_DEFINITIVA` con usuario, fecha, IP y foto del producto; la auditoría previa se conserva. Migración 026 (solo permiso). |
| 2026-12-12 | Alta de producto: proveedor, categoría, stock y ubicación iniciales | Formulario de alta con buscadores (`SearchSelect`: `smartFilter`, teclado, máx. 50 resultados) para categoría, proveedor y ubicación, y alta rápida en modales apilados sin perder lo cargado (`QuickCreateModals`: mismos endpoints `POST /providers`, `POST /categories`, `POST /locations`). Proveedor nuevo sin CUIT solo en alta rápida (`pendiente_datos: true` → «pendiente de completar»); email, dirección y observaciones (migración 027, también en Proveedores). Stock inicial (entero 0–1.000.000, permiso `inventario.gestionar`) con la lógica oficial: lote STOCK-INICIAL + `addToDepot` (valida ubicación habilitada y capacidad) + movimiento AJUSTE «Alta inicial de producto» + auditoría STOCK_INICIAL, todo en la misma transacción que el producto. `GET/POST /categories` para quien gestiona productos. `Modal`: Escape cierra solo el modal superior. Corrige: el alta de producto no listaba categorías. |
| 2026-12-23 | Suscripciones de complejos + Mercado Pago | Suscripción mensual por complejo (`subscriptions`, un período por mes en `subscription_periods`, pagos en `subscription_payments`). Estados separados: complejo (`complexes.activo`, administrativo), suscripción (ACTIVA / PENDIENTE_PAGO / VENCIDA automáticos; SUSPENDIDA / CANCELADA manuales), pago y vinculación de Mercado Pago. Control automático cada hora (GET_LOCK) + al iniciar sesión; el acceso se bloquea en el login y en CADA pedido (sesiones abiertas incluidas) y se reactiva solo al confirmarse el pago, sin levantar bajas ni suspensiones administrativas. Login: modal «Suscripción pendiente» (o el motivo real) con imagen local y contacto configurado. Panel del súper administrador (`/super/suscripciones`): indicadores, listado con filtros, acciones auditadas, pagos manuales, links de pago y configuración de Mercado Pago (OAuth con state y PKCE opcional, tokens cifrados AES-256-GCM, renovación y desvinculación). Cobro con Checkout Pro y webhook que siempre vuelve a consultar el pago (idempotente; devoluciones y contracargos). «Mi suscripción» para el administrador de cada complejo. Migración 028. |

> **Fuente de verdad del proyecto.** Todo cambio de módulo, tabla, endpoint o componente debe registrarse en la [Bitácora de cambios](#5-bitácora-de-cambios-change-log). Claude Code: leé este archivo antes de modificar el sistema y respetá las convenciones de la sección 6.

---

## 1. Descripción general

Sistema web **multi-tenant** para gestionar complejos logísticos:

- **Inbound:** recepción de mercadería de múltiples proveedores por remito → genera **lotes** con vencimiento y ubicación en rack.
- **Almacén:** stock por lote con rotación **FEFO** (First Expired, First Out) y **FIFO** como desempate / para no perecederos.
- **Venta multicanal:** canales `MINORISTA`, `DRUGSTORE`, `SUPERMERCADO`, `MAYORISTA`, `HORECA`, cada uno con su lista de precios vigente y descuentos por volumen.
- **Outbound:** pedidos `PENDIENTE → APROBADO → EN_PICKING → EXPEDIDO` (o `CANCELADO`). Al **aprobar** se genera la lista de picking y se **reserva** el stock; al **expedir** se descuenta; al cancelar se libera. Confirmación de picking posición por posición; lista de picking, remito y orden de preparación imprimibles.
- **Abastecimiento bidireccional Depósito ⇄ Puntos de venta** (entidad única `transfers`):
  - `PEDIDO_PUNTO_VENTA`: `BORRADOR → PENDIENTE → APROBADO → EN_PREPARACION → DESPACHADO → RECIBIDO → CERRADO`
  - `REPOSICION_DEPOSITO`: `PENDIENTE → EN_PREPARACION → DESPACHADO → RECIBIDO → CERRADO`
  - `CANCELADO` desde cualquier estado previo al despacho. Sugerencias automáticas de reposición por stock mínimo/óptimo.
- **Libro de movimientos** (`stock_movements`): toda variación de stock (INGRESO, EGRESO, TRANSFERENCIA, AJUSTE) queda registrada con lote, documento y usuario. **Auditoría** genérica (`audit_log`) con usuario, IP y estado anterior/nuevo.

- **WMS por ubicaciones** (v3 · F1): racks pasillo-módulo-nivel-posición (`A-01-03-02`), stock por **lote × ubicación**, política **FIFO/FEFO configurable** por complejo, bloqueo opcional de vencidos, ubicaciones bloqueadas excluidas del picking, reubicación y ajustes por ubicación, lista de picking multilote/multiubicación en orden de recorrido.
- **Reabastecimiento de ubicaciones** (v3 · F2): slots de picking (ubicación con producto fijo, mínimo y máximo) generan tareas automáticas cuando bajan del mínimo; el origen respeta FIFO/FEFO y la capacidad del destino. **Panel logístico** con gráficos en vivo.
- **POS por punto de venta** (v3 · F3): cajas con numeración propia y arqueo (apertura/cierre), venta de mostrador con IVA discriminado, contado / pago parcial / cuenta corriente, venta rápida a cliente ocasional (permiso), cuenta corriente con saldo en tiempo real y límite de crédito, anulación total o parcial solo con permiso de administrador o **código de autorización** temporal de un uso.
- **Catálogo digital y revista** (v3 · F4): catálogo web público opcional en `/c/<slug>` (cards con foto, descripción, precio y stock opcional, categorías, destacados, banners), carrito y envío del pedido por WhatsApp, email, formulario o pedido interno (cliente B2B); historial de pedidos recibidos; revista navegable `/c/<slug>/revista` y PDF descargable generado con las mismas fichas.
- **RBAC configurable** (v3 · F0): roles y permisos editables por complejo; auditoría **inmutable** con valor anterior/nuevo; soft delete; log de errores en `server/logs/`.

> Informes: [docs/ABASTECIMIENTO.md](docs/ABASTECIMIENTO.md) · [docs/PLAN_WMS_POS.md](docs/PLAN_WMS_POS.md) (plan v3 por fases) · [docs/MANUAL_FUNCIONAL.md](docs/MANUAL_FUNCIONAL.md) · [docs/ENDURECIMIENTO_F5.md](docs/ENDURECIMIENTO_F5.md) (rendimiento, concurrencia, seguridad y **checklist de producción**).

### Modelo multi-tenant
- **Esquema compartido discriminado por `complex_id`** (un complejo = un tenant).
- `SUPER_ADMIN` (sin `complex_id`) crea/edita/da de baja complejos y les asigna administradores. Para operar dentro de un complejo, lo selecciona en la UI y el cliente envía el header `X-Complex-Id`.
- El resto de los roles siempre opera sobre el `complex_id` de su JWT; el header es ignorado para ellos (no pueden saltar de tenant).
- Toda consulta de negocio filtra por `req.complexId`, y todo ID recibido en el body se valida con `assertOwned()` antes de usarse.

### Roles (RBAC)
| Rol | Alcance |
|---|---|
| `SUPER_ADMIN` | Gestión de complejos y sus administradores; puede entrar a cualquier complejo. |
| `ADMIN_COMPLEJO` | Productos, proveedores, stock, recepción, listas de precios, canales, descuentos, usuarios y pedidos de su complejo. |
| `OPERARIO` | Recepción, stock (consulta/ajuste) y picking (iniciar, confirmar posiciones, expedir). No aprueba pedidos. |
| `CLIENTE` | Catálogo con precios de su canal, alta y seguimiento de sus propios pedidos. |
| `PUNTO_VENTA` | Sucursal propia: crea pedidos al depósito, confirma recepciones, ve y configura su stock (mín/óptimo). Sin acceso a pedidos de clientes. |

**Ámbito + rol configurable (v3, decisión D1):** `users.rol` (tabla de arriba) es el **ámbito** — qué datos ve el usuario. `users.role_id` → `roles` es el **rol configurable** — qué puede hacer (`role_permissions`). Plantillas de sistema: Administrador General (protegido), Supervisor, Encargado Depósito, Operario Picking, Repositor, Encargado Punto de Venta, Cajero, Vendedor; se copian a cada complejo y se editan en *Roles y permisos*. Cada rol tiene un ámbito (`DEPOSITO`, `PUNTO_VENTA`, `TODOS`) que limita a qué usuarios se asigna.
`attachPermissions` carga los permisos vigentes en cada request (cambios de rol y bajas aplican al instante); las rutas usan `requirePerm(...)` y el frontend `can(perm)` con la lista de `/auth/me → permisos`. Las rutas históricas siguen además filtradas por ámbito con `authorize(...)`.

> El prompt original nombra el rol `OPERARIO_DEPOSITO` / `CLIENTE_CANAL`; en la base se usan los valores del ENUM `OPERARIO` / `CLIENTE`.

---

## 2. Estructura de directorios

```
DepositosDistribucion/
├── assets/                      # Fotos originales (NO se sirven directamente)
├── .claude/skills/              # Skills de diseño/animación para Claude Code
├── server/                      # API REST — Node.js + Express + MySQL
│   ├── .env.example
│   ├── db/
│   │   ├── schema.sql           # DDL completo en 3FN
│   │   ├── migrations/          # 001 abastecimiento · 002 RBAC · 003 WMS · 004 reservas · 005 POS · 006 cajas · 007 catálogo · 008 índices
│   │   ├── create_app_users.sql # Plantilla de usuarios MySQL de mínimo privilegio (producción)
│   ├── scripts/bench.mjs        # Benchmark de volumen (npm run bench) sobre base aparte
├── server/uploads/              # Imágenes re-codificadas por complejo (no versionado; se borra con db:reset)
│   │   ├── migrate.js           # schema.sql + migraciones pendientes (tabla schema_migrations)
│   │   └── seed.js              # Datos demo (2 complejos, usuarios, productos, lotes, listas)
│   └── src/
│       ├── index.js             # App Express (helmet, cors, json, /api, errores)
│       ├── config/db.js         # Pool mysql2 + withTransaction()
│       ├── middleware/auth.js   # JWT (authenticate), RBAC (authorize), tenant (resolveTenant)
│       ├── middleware/permissions.js # attachPermissions, requirePerm, can, permissionsFor (permisos desde BD)
│       ├── routes/index.js      # Mapa completo de endpoints y permisos
│       ├── controllers/         # Un archivo por dominio (auth, complexes, users, providers,
│       │                        #   products, inventory, channels, priceLists, orders, catalog, dashboard,
│       │                        #   transfers, pointsOfSale, replenishment, movements, locations, settings, roles, locationTasks, pos,
│       │                        #   catalogAdmin, catalogPublic)
│   ├── tests/e2e.test.mjs       # Suite end-to-end (npm run test:e2e)
│       ├── services/
│       │   ├── pricing.js       # Resolución de precio por canal + descuento por volumen
│       │   ├── stock.js         # ÚNICO punto que modifica stock: FIFO/FEFO por ubicación, AVAILABLE_STOCK_SQL, PV, movimientos
│       │   ├── rbac.js          # Caché de permisos por rol, plantillas por complejo, rol por defecto
│       │   ├── allocation.js    # Pedidos: reservar (aprobar) / descontar (expedir) / liberar (cancelar)
│       │   ├── locationReplenishment.js # Tareas de reabastecimiento de slots (generar, planificar, ejecutar)
│       │   ├── pos.js           # Venta, precios/IVA, cuenta corriente, anulación, códigos de autorización
│       │   ├── media.js         # Subida y re-codificación de imágenes (multer + sharp)
│       │   ├── catalog.js       # Datos del catálogo (fuente única web/revista) y revista PDF (pdfkit)
│       │   ├── mailer.js        # Correo opcional por SMTP (nodemailer)
│       │   ├── cache.js         # Micro-caché de lecturas agregadas (invalidación por eventos)
│       │   ├── audit.js         # Registro y lectura de auditoría
│       │   └── events.js        # Bus de eventos por complejo (SSE pedidos + transferencias)
│       └── utils/
│           ├── http.js          # HttpError, ah() async wrapper, requireFields, errorHandler
│           ├── logger.js        # Log de errores JSON por día en server/logs/
│           ├── items.js         # Validación de líneas producto/cantidad (transferencias y ventas)
│           ├── passwords.js     # Política, hash (bcrypt 12) y verificación de contraseñas
│           └── tenant.js        # assertOwned(): valida pertenencia de IDs al complejo
└── client/                      # SPA — React 18 + Vite + TailwindCSS 3
    ├── scripts/process-images.mjs  # Genera /public/img/*.webp derivadas de /assets
    ├── public/img/              # Imágenes editadas (duotono, espejado, composición)
    └── src/
        ├── main.jsx / App.jsx   # Router y guardias por rol
        ├── services/api.js      # Axios + interceptores (JWT, X-Complex-Id, 401, errores)
        ├── context/AuthContext.jsx
        ├── hooks/               # useApi (GET + recarga), useOrderEvents (SSE), useReveal
        ├── utils/format.js      # Moneda, fechas, estados
        ├── components/          # AppLayout, ui (Badge, Modal, Toast, Tabs, QtyStepper, LiveBadge…), Icon, Logo, LocationPicker, CustomerPicker, CatalogCard (ficha única de producto), charts (StackedBars, Columns, Lines, ChartCard),
        │                        #   TiltCard, OrderDetail, OrderBuilder, NewOrderModal, TransferDetail, TransferForm
        └── pages/
            ├── Landing.jsx, Login.jsx
            ├── superadmin/Complexes.jsx
            ├── complex/         # Dashboard, Orders, Stock, Reception, Products, Pricing, Providers, Users
            ├── complex/Movements.jsx  # Libro de movimientos (depósito y PV)
            ├── transfers/       # Transfers (bandeja única depósito/PV), Replenishment (sugerencias)
            ├── pos/             # PointsOfSale, PosStock, PosDashboard, PosTerminal (caja), Sales (historial/anulación), Customers (cta. cte.)
            ├── wms/             # Racks (mapa + slots), LocationTasks (reabastecimiento), LogisticsDashboard (gráficos)
            ├── PrintDocument.jsx # Lista de picking, remito y orden de preparación (A4, /imprimir/...)
            ├── admin/           # Roles (RBAC), LogisticsSettings, AuthCodes, CatalogAdmin (catálogo, imágenes, pedidos, revista)
            ├── public/          # PublicCatalog (/c/:slug), Magazine (/c/:slug/revista) — sin login
            ├── operario/Picking.jsx
            └── cliente/         # Shop, MyOrders
```

---

## 3. Esquema de base de datos (3FN)

Todas las tablas son InnoDB, `utf8mb4`. Cada atributo no clave depende solo de la clave completa de su tabla; no hay dependencias transitivas (los nombres de canal, proveedor, producto, etc. se obtienen por JOIN, nunca se copian).

| Tabla | Clave / relaciones | Notas |
|---|---|---|
| `complexes` | PK `id` | Tenant. `activo` = baja lógica. |
| `users` | FK `complex_id → complexes` (NULL solo para SUPER_ADMIN, forzado por `CHECK`) | `email` único global. |
| `client_accounts` | PK/FK `user_id → users`, FK `sales_channel_id → sales_channels` | Datos comerciales 1:1 del CLIENTE y su canal. |
| `sales_channels` | FK `complex_id`; único (`complex_id`,`codigo`) | 5 canales creados automáticamente con cada complejo. |
| `providers` | FK `complex_id`; único (`complex_id`,`cuit`) | |
| `products` | FK `complex_id`; único (`complex_id`,`sku`) | `costo_base` para márgenes. |
| `receptions` | FK `complex_id`, `provider_id`, `recibido_por → users`; único (`provider_id`,`remito`) | Cabecera de inbound. |
| `inventory_batches` | FK `product_id`, `reception_id`; único (`product_id`,`numero_lote`) | `stock_fisico ≥ 0` (CHECK). Índice FEFO. |
| `price_lists` | FK `complex_id`; único (`complex_id`,`nombre`) | `es_base`, vigencia desde/hasta. |
| `channel_price_lists` | PK (`canal_id`,`price_list_id`) | N:M canal ↔ lista. |
| `product_prices` | FK `price_list_id`, `product_id`; único (lista, producto) | `margen_aplicado` informativo (% sobre costo al momento de fijarlo). |
| `volume_discounts` | FK `sales_channel_id`, `product_id`; único (canal, producto, cantidad_minima) | `PORCENTAJE` o `MONTO_FIJO`. |
| `orders` | FK `complex_id`, `cliente_id → users`, `sales_channel_id` | `total` = suma de subtotales (snapshot comercial). |
| `order_items` | FK `order_id`, `product_id`; único (pedido, producto) | `precio_unitario`/`subtotal` = snapshot al confirmar. |
| `order_item_allocations` | FK `order_item_id`, `batch_id` | Lotes tomados para cada línea; `pickeado` por posición. |

| `points_of_sale` | FK `complex_id`; único (`complex_id`,`codigo`) | Sucursal propia (destino de transferencias). |
| `users.point_of_sale_id` | FK → `points_of_sale`; `CHECK` rol PUNTO_VENTA ⇔ no nulo | Vincula el usuario PV a su sucursal. |
| `pos_stock` | PK (`point_of_sale_id`,`product_id`) | `stock_actual ≥ 0`; `stock_minimo`/`stock_optimo` opcionales (`CHECK` óptimo ≥ mínimo). |
| `transfers` | FK `complex_id` (= depósito origen), `point_of_sale_id`, `usuario_creador`, `usuario_aprobador`; único (`complex_id`,`numero`) | `tipo_origen` distingue pedido de PV y reposición. Fechas de cada hito. |
| `transfer_items` | FK `transfer_id`, `product_id`; único (transfer, producto) | `CHECK`: aprobada ≤ solicitada, despachada ≤ aprobada, recibida ≤ despachada. |
| `stock_movements` | FK a producto, lote, PV, recepción, pedido, transferencia, usuario | Cantidad con signo; PV NULL = depósito. Invariante: Σ por ubicación = stock. |
| `audit_log` | FK `complex_id`, `user_id` | Entidad genérica (`transfer`, `order`, `inventory_batch`, `reception`, `point_of_sale`) + IP + estados + detalle JSON. |
| `schema_migrations` | PK `nombre` | Control de migraciones aplicadas. |
| `complexes` (v3) | + `inventory_rotation_method` (FIFO/FEFO), `bloquear_productos_vencidos`, `auth_code_minutos` | Configuración 1:1 con el complejo. |
| `permissions` | PK `codigo` | Catálogo global de permisos (módulo + descripción). |
| `roles` | FK `complex_id` (NULL = plantilla); único (`complex_id`,`nombre`) | `ambito`, `es_sistema` (protegido), soft delete. |
| `role_permissions` | PK (`role_id`,`permission_code`) | N:M rol ↔ permiso. |
| `users.role_id` | FK → `roles` | Rol configurable del usuario. |
| `audit_log` (v3) | + `valor_anterior`, `valor_nuevo` JSON | **Inmutable**: triggers bloquean UPDATE y DELETE. |
| `providers.deleted_at` | — | Soft delete. |
| `storage_locations` | FK `complex_id`; único (`complex_id`,`codigo`) | `codigo` **generado** (`A-01-03-02`); capacidad, peso, `estado_operativo` (HABILITADA/BLOQUEADA/MANTENIMIENTO), mín/máx (F2). DISPONIBLE/OCUPADA se **derivan** del stock. |
| `batch_locations` | FK `batch_id`, `location_id`; único (lote, ubicación) | **Stock real** por lote × ubicación; `fecha_ingreso` (FIFO); nunca se borra (cantidad 0 / soft delete). |
| `inventory_batches` (v3) | + `fecha_elaboracion`; − `ubicacion_rack` | `stock_fisico` = **total cacheado** = Σ `batch_locations` (D2, verificado por test). La API sigue exponiendo `ubicacion_rack` calculado. |
| `order_item_allocations`, `stock_movements` (v3) | + `location_id` | Trazabilidad por ubicación. |
| `batch_locations.cantidad_reservada` (F2) | `CHECK 0 ≤ reservada ≤ cantidad` | Stock comprometido por pedidos aprobados; sigue en la ubicación. |
| `order_item_allocations.estado` (F2) | RESERVADA / DESCONTADA / LIBERADA | Ciclo de la asignación; las previas a 004 quedaron DESCONTADA. |
| `storage_locations.product_id` (F2) | FK → `products` | Slot de picking dedicado (habilita mín/máx). |
| `location_replenishment_tasks` (F2) | FK complejo, ubicación, producto, usuarios; `pendiente_key` generada + único | Una sola tarea PENDIENTE por slot; historial completo. |
| `stock_movements.task_id` (F2) | FK → tareas | Trazabilidad de los movimientos de reabastecimiento. |
| `products.alicuota_iva` (F3) | CHECK alícuotas válidas | Precios de lista finales (IVA incluido); el IVA se discrimina por alícuota. |
| `points_of_sale.sales_channel_id` (F3) | FK → canal | Lista de precios del mostrador (NULL = MINORISTA). |
| `cash_registers` | FK PV; único (PV, código) | Caja con `ultimo_numero` (numeración propia y atómica). |
| `cash_sessions` | FK caja/usuarios; `abierta_key` generada + único | Una sola sesión abierta por caja; arqueo: esperado vs declarado. |
| `customers` | FK complejo; único (complejo, DNI) | REGISTRADO (DNI obligatorio, límite de crédito opcional) u OCASIONAL (nombre + teléfono, sin crédito), por CHECK. |
| `sales` / `sale_items` | FK PV, caja, sesión, cliente, usuario; único (caja, número) | Neto, IVA, descuento, total; `cantidad_anulada` por línea; estados CERRADA / ANULADA_PARCIAL / ANULADA. |
| `payments` | FK sesión, cliente, venta | VENTA / COBRANZA / DEVOLUCION (negativa) por método; base del arqueo. |
| `customer_ledger` | FK cliente, venta, pago | Cuenta corriente: VENTA, PAGO, NOTA_CREDITO, AJUSTE; saldo = Σ(debe − haber). |
| `authorization_codes` | FK complejo, usuarios, venta | Solo **hash** del código; VIGENTE → USADO / EXPIRADO / REVOCADO. |
| `stock_movements.sale_id` (F3) | FK → ventas | EGRESO en PV por venta; INGRESO por anulación. |
| `categories` (F4) | FK complejo; único (complejo, slug) | Orden, visibilidad, baja lógica. |
| `products` (F4) | + `descripcion`, `category_id`, `destacado` | Datos de catálogo. |
| `product_images` | FK producto; `principal_key` generada + único | Una sola principal activa; soft delete; variantes `.webp`, `_t.webp`, `.jpg`. |
| `catalog_settings` | PK/FK complejo; `slug` único con CHECK de formato | Publicación, título, canal de precios, mostrar precios/stock, WhatsApp, email, logo. |
| `catalog_banners` | FK complejo | Banners 3:1 (soft delete). |
| `catalog_requests` / `catalog_request_items` | FK complejo, pedido, usuario | Historial de pedidos del catálogo por canal; INTERNO vinculado a `orders`. |
| vista `producto_lote_ubicaciones` | — | Forma pedida en el requerimiento (producto, lote, rack, cantidad, ingreso, vencimiento) sin duplicar datos. |

**Desnormalizaciones deliberadas (documentadas):** `orders.total`, `order_items.precio_unitario` y `order_items.subtotal` son *snapshots* históricos: deben conservar el precio pactado aunque la lista cambie luego. No son dependencias funcionales de datos vigentes.

### Reglas de negocio clave
- **Precio por canal** (`services/pricing.js`): lista vigente asignada al canal (`es_base = 0`) con fecha de inicio más reciente → si no hay, lista base vigente. Luego se aplica el descuento por volumen con mayor `cantidad_minima ≤ cantidad`. **El precio siempre se calcula en el servidor.**
- **FEFO/FIFO** (`services/allocation.js`): al pasar a `EN_PICKING`, se bloquean lotes (`FOR UPDATE`), se ignoran vencidos, se ordena por vencimiento ascendente (NULL al final) y luego por fecha de ingreso; se descuenta `stock_fisico` y se crean `order_item_allocations`. Si falta stock, la transacción se revierte (409).
- **Expedición:** solo si todas las posiciones de picking están confirmadas.
- **Tiempo real:** `GET /api/events/stream` (SSE; `/orders/stream` se mantiene por compatibilidad). Cada rol recibe solo sus eventos. El token viaja por query string porque `EventSource` no admite headers.
- **Transferencias:** el despacho descuenta lotes del depósito por FEFO y registra `TRANSFERENCIA` negativa por lote; la recepción suma a `pos_stock` y registra `TRANSFERENCIA` positiva. Diferencias en recepción quedan en observaciones y auditoría. No se puede cancelar algo despachado.
- **Rotación (v3):** `services/stock.js → takeFromDepot` ordena según la política del complejo. FEFO: vencimiento → ingreso → recorrido (pasillo, módulo, nivel, posición). FIFO: ingreso → alta del lote → recorrido. Solo ubicaciones habilitadas y activas; vencidos excluidos si `bloquear_productos_vencidos`. `AVAILABLE_STOCK_SQL` aplica exactamente la misma regla para "disponible", así lo que se ve disponible es lo que se puede retirar.
- **Reserva (F2):** disponible = cantidad − reservada (`AVAILABLE_STOCK_SQL`). Ajustes no pueden bajar de lo reservado; reubicaciones y despachos solo toman stock libre.
- **Reabastecimiento (F2):** tras cada expedición o despacho se revisan las ubicaciones afectadas; si un slot queda bajo mínimo se crea (o actualiza) su tarea con `máximo − actual`. La necesidad se recalcula al ejecutar; el movimiento se limita a la capacidad libre del destino.
- **POS (F3):** toda operación de dinero exige una sesión de caja abierta. Contado: pagos ≥ total (el excedente solo en efectivo = vuelto). Parcial / cuenta corriente: cliente registrado con límite; se valida `saldo + deuda ≤ límite`. Stock del PV bloqueado en orden de producto (sin deadlocks) y nunca negativo. Anulación: con `ventas.anular` directo; si no, código de 6 dígitos (hash SHA-256 con secreto del servidor), un uso, vencimiento configurable; límite de 10 intentos/15 min por usuario. Contado → devolución en efectivo; a cuenta → nota de crédito.
- **Catálogo (F4):** una sola consulta (`services/catalog.js → catalogData`) alimenta el catálogo público, la revista web y la PDF. Nunca expone costos; el precio es el del canal configurado (MINORISTA por defecto). Endpoints públicos con rate limit (pedidos 8/10 min, PDF 10/min por IP, configurable con `PUBLIC_ORDER_LIMIT` / `PUBLIC_PDF_LIMIT`), campo trampa anti-bots y validación de contacto. Imágenes: MIME permitido + decodificación real con sharp, sin EXIF, nombre aleatorio, máximo 5 MB, servidas en `/uploads` con caché inmutable.
- **Capacidad:** ingresos y reubicaciones validan la capacidad de la ubicación con bloqueo de fila.
- **Reposición sugerida:** si `actual + en_camino < mínimo` → `sugerido = óptimo − actual − en_camino`. Solo sugiere; nunca genera movimientos.

---

## 4. Configuración y ejecución

### Requisitos
Node.js ≥ 20, MySQL ≥ 8.0.16 (se usan `CHECK` constraints y `JSON_ARRAYAGG`).

### Variables de entorno (`server/.env`)
| Variable | Ejemplo | Descripción |
|---|---|---|
| `PORT` | `4000` | Puerto de la API |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Origen permitido por CORS |
| `DB_HOST` / `DB_PORT` | `localhost` / `3306` | |
| `DB_USER` / `DB_PASSWORD` | `root` / `***` | |
| `DB_NAME` | `depositos_distribucion` | Se crea automáticamente |
| `JWT_SECRET` | cadena aleatoria larga | **Obligatoria** |
| `JWT_EXPIRES_IN` | `8h` | |

Correo (opcional, para pedidos del catálogo por email): `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_SECURE`. Sin SMTP el pedido se guarda igual y el visitante lo envía desde su cliente de correo (`mailto`).

Cliente (opcional, `client/.env`): `VITE_API_URL` (por defecto `/api`, proxy de Vite a `localhost:4000`).

### Comandos
```bash
# Backend
cd server
cp .env.example .env        # completar DB_PASSWORD y JWT_SECRET
npm install
npm run db:migrate          # crea la BD, aplica schema.sql y las migraciones pendientes (seguro sobre BD existente)
npm run db:seed             # datos demo
npm run db:reset            # DROP + migrate + seed
npm run dev                 # API en http://localhost:4000/api
npm run db:reset && npm run test:e2e   # suite end-to-end (levanta su propia API en :4100)
npm run bench               # benchmark de volumen (base aparte `depositos_bench`, ~100k lotes)

# Frontend
cd client
npm install
npm run images              # regenera /public/img a partir de /assets (opcional)
npm run dev                 # http://localhost:5173
npm run build
```

### Usuarios demo (contraseña `Demo1234!`)
`super@demo.com` · `admin.norte@demo.com` · `operario.norte@demo.com` · `cliente1.norte@demo.com` (Minorista) · `cliente2.norte@demo.com` (Supermercado) · `cliente3.norte@demo.com` (HORECA) · `cliente4.norte@demo.com` (Mayorista) · `cliente5.norte@demo.com` (Drugstore). Catálogo público de demo: `/c/complejo-norte` (revista: `/c/complejo-norte/revista`). Puntos de venta: `pv1.norte@demo.com` (PV01), `pv2.norte@demo.com`, `pv3.norte@demo.com`. Igual para `.sur`.

### Endpoints principales (`/api`)
| Método | Ruta | Roles |
|---|---|---|
| POST | `/auth/login` | público (rate limit 20/15min) |
| GET | `/auth/me` | autenticado |
| GET/POST/PUT/DELETE | `/admin/complexes[/:id]` | SUPER_ADMIN |
| GET/POST | `/admin/complexes/:id/admins` | SUPER_ADMIN |
| GET | `/admin/kpis` | SUPER_ADMIN |
| GET | `/dashboard` | SA, ADMIN, OPERARIO |
| GET/POST, PATCH `/:id/active` | `/users` | SA, ADMIN |
| CRUD | `/providers`, `/products` | lectura staff, escritura SA/ADMIN |
| GET, PATCH `/:id` | `/inventory/batches` | staff |
| GET/POST | `/inventory/receptions` | staff |
| GET, PUT `/:id` | `/channels` | staff / SA, ADMIN |
| GET/POST/DELETE | `/volume-discounts` | SA, ADMIN |
| GET/POST/PUT | `/price-lists[/:id]`, `/price-lists/:id/prices` | SA, ADMIN |
| GET | `/catalog[?channel_id=]` | CLIENTE (su canal) / staff |
| GET | `/orders`, `/orders/:id`, `/orders/stream` | todos (CLIENTE solo los propios) |
| POST | `/orders/quote`, `/orders` | SA, ADMIN, CLIENTE |
| POST | `/orders/:id/advance` | staff (aprobar: solo SA/ADMIN) |
| PATCH | `/orders/:id/allocations/:allocId` | staff |
| GET | `/events/stream` | todos (filtrado por rol) |
| GET/POST, PUT `/:id` | `/points-of-sale` | ver: depósito y PV (solo el propio); escribir: `pos.manage` |
| GET, PUT | `/points-of-sale/:id/stock`, `/points-of-sale/:id/stock-levels` | `pos.stock.view` / `pos.stock.levels` |
| GET | `/pos/dashboard` | PV (propio) / depósito con `?point_of_sale_id=` |
| GET | `/replenishment/suggestions[?point_of_sale_id=]` | `replenishment.suggestions` |
| GET | `/stock-movements` | `movements.view` (PV solo los suyos) |
| GET/POST | `/transfers`, `GET /transfers/:id`, `PUT /transfers/:id` (borrador) | según permisos `transfers.*` |
| POST | `/transfers/:id/{submit,approve,prepare,dispatch,receive,close,cancel}` | permiso por acción |
| POST | `/auth/password` | autenticado (cambio propio, exige la actual) |
| POST | `/users/:id/password` | `usuarios.gestionar` (blanqueo) |
| POST | `/orders/:id/cancel` | `pedidos.cancelar` |
| GET | `/transfers/:id/picking-plan` | ver transferencias |
| GET · POST · POST · POST | `/location-tasks` · `/location-tasks/generate` · `/location-tasks/:id/execute` · `/location-tasks/:id/cancel` | staff · `reabastecimiento.ejecutar` |
| GET | `/dashboard/logistics` | staff |
| GET · POST · GET · POST · POST | `/registers` · `/registers` · `/registers/:id/session` · `/registers/:id/open` · `/registers/:id/close` | `ventas.ver` · `pos.manage` · `ventas.ver` · `caja.operar` |
| GET · POST · POST | `/pos-catalog?register_id=` · `/sales/quote` · `/sales` | `ventas.crear` |
| GET · GET · POST | `/sales` · `/sales/:id` · `/sales/:id/void` | `ventas.ver` · — · `ventas.anular` o código |
| GET · POST · POST | `/authorization-codes` · `/authorization-codes` · `/authorization-codes/:id/revoke` | `autorizacion.generar` |
| GET · POST · PUT | `/customers?q=` · `/customers` · `/customers/:id` | ventas/clientes · `clientes.crear` · `clientes.editar` |
| GET · POST · POST | `/customers/:id/account` · `/customers/:id/payments` · `/customers/:id/adjustments` | `pagos.gestionar` · `pagos.gestionar` · `ventas.anular` |
| GET | `/inventory/dedicated-slots[?product_ids=]` | staff (slot dedicado vigente por producto, una consulta) |
| GET · GET · POST · POST | `/product-import/config` · `/product-import/history` · `/product-import/preview` · `/product-import/confirm` | admin + `productos.importar` + complejo con `importacion_articulos` (multipart, campo `archivo`) |
| GET · GET · POST | `/public/catalog/:slug` · `/public/catalog/:slug/revista.pdf` · `/public/catalog/:slug/requests` | **público** (solo catálogos publicados) |
| GET/PUT · POST | `/catalog-admin/settings` · `/catalog-admin/logo` | `catalogo.gestionar` |
| CRUD | `/catalog-admin/categories`, `/catalog-admin/banners` | `catalogo.gestionar` |
| GET · PUT · POST · PATCH · DELETE | `/catalog-admin/products` · `/catalog-admin/products/:id` · `/catalog-admin/products/:id/images` · `/catalog-admin/images/:id/main` · `/catalog-admin/images/:id` | `catalogo.gestionar` |
| GET · PATCH · GET | `/catalog-admin/requests` · `/catalog-admin/requests/:id` · `/catalog-admin/preview` | `catalogo.gestionar` |
| GET/PUT | `/settings/logistics` | ver: staff · editar: `logistica.configurar` |
| GET | `/locations[?pasillo,estado,q]`, `/locations/summary`, `/locations/:id` | staff |
| POST/PUT/DELETE | `/locations[/:id]` (POST admite grilla de rangos) | `racks.gestionar` |
| GET | `/inventory/stock[?product_id,location_id,q,vencidos]` | staff |
| PATCH / POST | `/inventory/stock/:id` (ajuste) · `/inventory/stock/:id/relocate` | `inventario.gestionar` |
| GET/POST/PUT/DELETE | `/roles[/:id]` · GET `/permissions` | `roles.gestionar` |
| PATCH | `/users/:id/role` | `usuarios.gestionar` o `roles.gestionar` |

---

## 5. Bitácora de cambios (Change Log)

| Fecha | Tipo | Detalle |
|---|---|---|
| 2026-11-13 | Infra | Skills de `emilkowalski/skills` disponibles en `.claude/skills/` (animación, diseño, UI). |
| 2026-11-13 | BD | `schema.sql` inicial en 3FN: `complexes`, `users`, `client_accounts`, `sales_channels`, `providers`, `products`, `receptions`, `inventory_batches`, `price_lists`, `channel_price_lists`, `product_prices`, `volume_discounts`, `orders`, `order_items`, `order_item_allocations`. |
| 2026-11-13 | BD | Tablas añadidas al modelo del prompt: `client_accounts` (canal y datos fiscales del cliente), `receptions` (inbound por remito), `order_item_allocations` (trazabilidad de lotes por pedido). |
| 2026-11-13 | Backend | Express + mysql2, JWT, RBAC, resolución de tenant, rate limit en login, helmet. |
| 2026-11-13 | Backend | Módulos: auth, complexes, users, providers, products, inventory (lotes y recepciones), channels + volume discounts, price lists, catalog, orders (cotización, alta, avance de estado, picking, SSE), dashboard. |
| 2026-11-13 | Backend | Servicios `pricing` (precio por canal + descuento) y `allocation` (FEFO/FIFO). |
| 2026-11-13 | Backend | Scripts `db:migrate`, `db:seed`, `db:reset`. |
| 2026-11-13 | Frontend | Vite + React + Tailwind 3; Axios con interceptores; AuthContext; guardias por rol. |
| 2026-11-13 | Frontend | Landing con escena isométrica 3D en CSS, tarjetas con tilt 3D y revelado al hacer scroll; Login. |
| 2026-11-13 | Frontend | Panel SUPER_ADMIN (complejos y administradores). Panel de complejo: Dashboard, Pedidos en vivo, Stock, Recepción, Productos, Precios y canales, Proveedores, Usuarios. Operario: Picking táctil. Cliente: Catálogo y Mis pedidos. |
| 2026-11-13 | Assets | `client/scripts/process-images.mjs`: duotono de marca, espejado, recorte, trama y composición de las fotos de `/assets` → `client/public/img/*.webp`. |
| 2026-11-13 | Backend | Mensaje claro si el puerto de la API está ocupado (`EADDRINUSE`). |
| 2026-11-20 | BD | Migración `001_abastecimiento_bidireccional.sql`: `points_of_sale`, `pos_stock`, `transfers`, `transfer_items`, `stock_movements`, `audit_log`; rol `PUNTO_VENTA` + `users.point_of_sale_id`; saldo inicial de movimientos para el stock histórico. Sistema de migraciones versionadas (`schema_migrations`). |
| 2026-11-20 | Backend | Módulo de transferencias unificado (pedido PV / reposición depósito), sugerencias de reposición, stock por PV, libro de movimientos, auditoría, matriz de permisos, SSE generalizado (`/events/stream`). |
| 2026-11-20 | Backend | Refactor: `services/stock.js` centraliza FEFO y movimientos (lo usan pedidos y transferencias); recepción genera INGRESO; ajuste de lote genera AJUSTE auditado; picking genera EGRESO; pedidos auditados. |
| 2026-11-20 | Backend | Correcciones: `/orders`, `/orders/:id` y `/catalog` ahora restringidos por rol; N+1 eliminados en alta de pedidos, recepción y precios; import duplicado en canales; `trust proxy` para IP real en auditoría. |
| 2026-11-20 | Frontend | Vistas: Transferencias (bandeja única depósito/PV con pestañas), Reposición sugerida, Puntos de venta, Stock del PV (niveles mín/óptimo), Panel PV, Movimientos. Dashboard de depósito con indicadores de abastecimiento. Rol PV en Usuarios. |
| 2026-11-20 | Frontend | Componentes compartidos nuevos en `ui.jsx`: `Tabs`, `QtyStepper` (ahora también usado por `OrderBuilder`), `LiveBadge`, `TransferBadge`. `useLiveEvents` reemplaza a `useOrderEvents` (alias conservado). Fix: remontaje de listas en Picking. |
| 2026-11-20 | Tests | `server/tests/e2e.test.mjs`: 9 suites (regresión, ambos flujos, validaciones, permisos, auditoría, invariante del libro de stock). |
| 2026-11-20 | Plan | `docs/PLAN_WMS_POS.md`: auditoría y plan v3 en 6 fases (WMS, POS, catálogo). Decisiones D1–D4 aprobadas. |
| 2026-11-20 | BD | Migración 002: configuración logística por complejo, `permissions`/`roles`/`role_permissions`/`users.role_id` (usuarios existentes migrados con permisos equivalentes), `audit_log` con anterior/nuevo e inmutable por triggers, soft delete de proveedores. |
| 2026-11-20 | BD | Migración 003: `storage_locations`, `batch_locations`, `fecha_elaboracion`, `location_id` en asignaciones y movimientos, conversión de `ubicacion_rack` texto → entidades (verificada sin pérdida), vista `producto_lote_ubicaciones`. |
| 2026-11-20 | Backend | F0: RBAC desde BD (`services/rbac.js`, `attachPermissions`), controladores de roles y configuración, auditoría de productos/proveedores/usuarios/racks/configuración, logger de errores, deadlocks → 409. |
| 2026-11-20 | Backend | F1: `stock.js` con FIFO/FEFO configurable, multiubicación, capacidad, reubicación y ajuste por ubicación; `AVAILABLE_STOCK_SQL` reemplaza 6 subconsultas duplicadas; controlador de ubicaciones con generación en grilla; recepción por ubicación (compat por código). |
| 2026-11-20 | Frontend | Páginas Racks (mapa por pasillo), Configuración logística, Roles y permisos; Stock por ubicación con Ajustar/Reubicar; Recepción con `LocationPicker` y fecha de elaboración; rol editable en Usuarios; dashboard con ocupación y vencidos; lista de picking con pasillo/módulo/nivel/posición. |
| 2026-11-20 | BD | Migración 004: `cantidad_reservada`, estado de asignaciones, `CANCELADO` en pedidos, slots de picking, `location_replenishment_tasks`, `task_id` en movimientos, permisos `reabastecimiento.ejecutar` y `pedidos.cancelar`. |
| 2026-11-20 | Backend | F2: reserva al aprobar / egreso al expedir / liberación al cancelar; `planFromDepot` (plan reutilizable, con o sin bloqueo); tareas de reabastecimiento automáticas sin duplicados; orden de preparación de transferencias; dashboard logístico. |
| 2026-11-20 | Frontend | F2: Panel logístico (gráficos SVG propios, paleta validada, tabla accesible, tooltips), Reabastecer ubicaciones, slots en Racks, reservas visibles en Stock, cancelar pedido, documentos imprimibles. |
| 2026-11-20 | BD | Migraciones 005 (POS: IVA, canal del PV, cajas, sesiones, clientes, ventas, pagos, cuenta corriente, códigos de autorización, permisos `caja.operar`/`ventas.ver`) y 006 (Caja 1 para PV existentes). |
| 2026-11-20 | Backend | F3: `services/pos.js` y `pos.controller.js`; `utils/items.js` compartido con transferencias; SSE de ventas por PV; ventas del día en el panel del PV; PV nuevos nacen con caja. |
| 2026-11-20 | Frontend | F3: POS (apertura/cierre, catálogo con stock, carrito, IVA, pagos múltiples, vuelto, venta rápida), Ventas (historial, detalle, anulación con código), Clientes y cuenta corriente, Códigos de autorización, comprobante imprimible (80 mm / A4). |
| 2026-11-20 | BD | Migración 007: categorías, datos de catálogo del producto, imágenes, configuración del catálogo (privada por defecto para complejos existentes), banners, historial de pedidos del catálogo, permiso `catalogo.gestionar`. |
| 2026-11-20 | Backend | F4: `media.js` (sharp), `catalog.js` (datos únicos + PDF con pdfkit), `mailer.js` (SMTP opcional), endpoints públicos con rate limit y honeypot, pedido interno (`origen: CATALOGO` en `/orders`), `/catalog` del cliente con imagen/descripción/categoría, `db:reset` limpia `uploads/`. Fix: pie de página del PDF generaba páginas en blanco. |
| 2026-11-20 | Frontend | F4: `CatalogCard` única (catálogo público, revista y `OrderBuilder`), catálogo público responsive con carrito persistente y envío multicanal, revista web con índice y descarga PDF, administración del catálogo (configuración, logo, banners, imágenes, categorías, pedidos, generador de revista). |
| 2026-11-22 | Recepción | Slot dedicado en Recepción: `services/dedicatedSlots.js` (fuente única, una consulta, slot vigente determinístico, filtrado por complejo = depósito), `GET /inventory/dedicated-slots`, recepción sin ubicación usa el slot si está habilitado, `logEvent` (log operativo `app-*.log`) con resultado por línea y advertencia por slot eliminado, auditoría con el resultado. Frontend: "Ubicación sugerida" con badges; `LocationPicker` controlado y con lista compartida (antes una petición por línea). 6 pruebas nuevas (43 total). |
| 2026-11-23 | Productos | Importación de artículos por CSV, solo para complejos habilitados (`complexes.importacion_articulos`; la migración 009 habilita a MotoRepuestos Prieto —entonces llamado Gabriel Prieto, renombrado por la 024—; el SUPER_ADMIN puede cambiarlo). Migración 009: `product_providers` (N:M), `providers.cuit` NULL con `pendiente_datos` + CHECK, `product_imports`, permiso `productos.importar`. `services/productImport.js` (csv-parse; coma, punto y coma o tabulación; UTF-8 o Windows-1252; vista previa sin escrituras; confirmación recalculada en transacción por lotes de 500, con GET_LOCK por complejo). Precio de venta a la lista vigente del canal del PV (MINORISTA por defecto; crea Lista Base si no hay). No toca costo ni stock. `utils/text.js` (slugify compartido). Fix: margen global sobre productos sin costo dejaba precio 0. Proveedores con "CUIT pendiente". 5 pruebas nuevas (48 total). |
| 2026-11-23 | Búsqueda | Búsqueda inteligente por tokens en todo el sistema: palabras en cualquier orden, mínimo 3 caracteres por palabra, AND entre palabras, sin distinguir mayúsculas ni acentos, ranking por relevancia. Backend: `utils/search.js` (`tokenize`, `buildSearch`, `applySearch`) en stock, ubicaciones, ventas, clientes y transferencias. Frontend: `utils/search.js` (`smartFilter`, espejo del backend) para listas en memoria (POS, pedidos, transferencias, catálogo público) y hook `useSmartSearch` (debounce + solo re-consulta si cambian los tokens válidos); `useApi` cancela la solicitud anterior (AbortController). `npm run test:unit` (4 pruebas) + 1 e2e (49 total). |
| 2026-11-24 | Puntos de venta | Productos asignados por PV (migración 010: `pos_stock.asignado`; rollback en `db/rollback/`). El usuario PUNTO_VENTA solo ve y opera sus productos asignados (stock, catálogo POS, pedidos al depósito, ventas, movimientos, sugerencias y dashboard). `services/productScope.js` + middleware `canAccessAssignedProducts` (403 + audit_log ACCESO_DENEGADO). Asignación en Puntos de venta → Stock (`PUT /points-of-sale/:id/products`, permiso pos.manage); se asigna también al enviar una reposición o fijar niveles. Script idempotente `npm run stock:inicial -- --complejo "X" --cantidad N [--dry-run] [--rollback]`. 1 prueba nueva (50 total). |
| 2026-11-24 | Reingresos | Migración 011 (rollback en `db/rollback/`). Consulta de disponibilidad del depósito al armar pedidos (`GET /points-of-sale/:id/depot-availability`, solo lectura, permiso `deposito.stock.consultar`): disponible, reservado, comprometido, disponible para transferencia, último ingreso, última reposición, stock PV, sugerido (misma regla que las sugerencias: `SUGGESTED_SQL`) e indicador Disponible/Stock bajo/Sin stock. Reingreso PV → depósito por artículo o por reposición recibida (`POST /returns`, `GET /returns`, `GET /returns/:id`, `GET /returns/returnable-transfers`, `/return-reasons`), tablas `product_returns`/`product_return_items`/`return_reasons`, `transfer_items.cantidad_devuelta`, estados PARCIALMENTE_DEVUELTO/DEVUELTO, movimientos DEVOLUCION/REINGRESO con `return_id`. Permisos `reingresos.crear`, `reingresos.ver`, `reingresos.motivos`. Seed de prueba `npm run seed:reingresos`. 2 pruebas nuevas (52 total). |
| 2026-11-25 | Proveedores · Transferencias | Migración 012 (idempotente; rollback en `db/rollback/`): `providers.estado` ACTIVO/INACTIVO y `providers.telefono` normalizado `+549XXXXXXXXXX` (CHECK). `PATCH /providers/:id/status`, `DELETE /providers/:id/permanent` (confirmación con la razón social; bloquea si tiene recepciones; borra sus relaciones con productos; audita el registro completo). Recepción solo con proveedores activos (`/providers?activos=1` + validación backend). Componente `InventorySelectionGrid` (grilla temporal: agregar, editar, quitar, totales, sin duplicados) usado por pedidos y reposiciones; se guarda solo al confirmar. El pedido del PV busca en el catálogo del depósito con stock (`depot-availability?origen=deposito`: stock disponible, precio, unidad; pedir un producto lo asigna al PV) y el backend rechaza cantidades mayores al disponible del depósito (al crear y al enviar un borrador). Fix: id no numérico en acciones de transferencia → 404. 2 pruebas nuevas (54 total). |
| 2026-11-25 | Pedidos PV · Cliente | Migración 013 (rollback en `db/rollback/`): cliente opcional en los pedidos del PV (`transfers.customer_id` → customers, o `cliente_manual_nombre/telefono/documento/observaciones` solo para ese pedido; CHECKs: uno u otro, nunca ambos, y solo en PEDIDO_PUNTO_VENTA). `services/transferCustomer.js` (validación y sanitización únicas), `cliente` en `POST /transfers` y `PUT /transfers/:id`, nuevo `PATCH /transfers/:id/customer` (BORRADOR o PENDIENTE, auditado). Listado, búsqueda, detalle e impresión muestran el cliente sin importar su origen. Componente `OrderCustomerSelector` (reutiliza `CustomerPicker`). 1 prueba nueva (56 total). |
| 2026-11-25 | Productos · Imágenes · Catálogo PV | Migración 014 (idempotente; rollback en `db/rollback/`): `products.utilidad` (0), `marca`, `observaciones`. Edición avanzada de productos (datos, costo, IVA, utilidad, precio de venta en la lista vigente sin recálculo automático, imagen principal + 3 adicionales con reemplazo, orden y borrado físico). `services/productImages.js` (compartido con Catálogo digital), `services/media.js`: `.env` MAX_UPLOAD_SIZE / MAX_IMAGES_PER_PRODUCT / PRODUCT_IMAGE_PATH, `sharp.concurrency(2)`, formato real validado, 1400 px fit inside WEBP q80 effort 4, borrado de archivos con validación de ruta. Optimización previa en el navegador (`utils/imageOptimize.js`). Endpoints `GET /products/:id`, `POST /products/:id/images`, `PUT /products/:id/images/order`, `PATCH /products/:id/images/:imageId/principal`, `DELETE /products/:id/images/:imageId`, `GET /points-of-sale/:id/catalog[/:productId]`. Página **Nuestros productos** (`/pv/nuestros-productos`; depósito: `/app/puntos-venta/:id/catalogo`). `npm run images:cleanup [-- --dry-run]`. **Fix crítico:** `db:reset` de bases de prueba borraba `server/uploads` (compartido con la base real); ahora cada base usa su carpeta (`src/config/uploads.js`). 3 pruebas e2e + 3 unitarias nuevas. |
| 2026-11-27 | Producción | API escucha en `HOST` (por defecto 127.0.0.1), controles de arranque con `NODE_ENV=production` (JWT_SECRET fuerte, CLIENT_ORIGIN, DB_USER ≠ root), `CLIENT_ORIGIN` admite varios orígenes, apagado ordenado para PM2 (`wait_ready`). Proxy de Vite, pruebas y scripts usan 127.0.0.1. Nuevos: `server/.env.production` (en .gitignore), `deploy/nginx/nodologistico.net.conf` (listo para `certbot --nginx`), `deploy/ecosystem.config.cjs`, `docs/DESPLIEGUE_PRODUCCION.md`. |
| 2026-11-30 | UX móvil (modo operador) | Hook `useVisualViewport` (`--vvh`, `--kb`, `--vvt`, clase `kb-open`) + viewport `interactive-widget=resizes-content`. Modal acotado al área visible con cabecera fija, cuerpo con scroll propio y `footer` anclado. Grilla de selección: buscador sticky, +1/+5/+10 sin cerrar el teclado, tarjetas en móvil. POS: buscador sticky y carrito anclado sobre el teclado con total y Cobrar. Inputs de 16px en pantallas táctiles (sin zoom en iOS), hover solo en dispositivos con mouse. |
| 2026-11-30 | Control operativo | Consola de rendición de puntos de venta para el administrador (`/app/control-operativo`): KPIs, grilla con semáforo, alertas, detalle con solapas Ventas / Movimientos / Auditoría, revisiones formales append-only con conteo físico opcional y reportes PDF, Excel y CSV. Migración 015 (`pos_controls`, `pos_control_items`, permisos `rendiciones.ver` y `rendiciones.revisar`). Ver `docs/CONTROL_OPERATIVO.md`. |
| 2026-11-30 | Gastos de caja y control por sesión | **Caja → Gastos** (PV): gastos de la caja abierta con comprobante (sharp), editables solo con la caja abierta. Servicio único `services/cashSession.js`: recaudación esperada = cobrado − gastos en resumen, cierre, control, reportes y API. Control operativo por **sesión de caja** (una fila y una revisión por caja, sin arrastre entre cajas) y disponible para todos los administradores. Migración 016. |
| 2026-11-30 | Revisión de la caja activa | La caja abierta se puede revisar (arqueo parcial, `pos_controls.sesion_abierta`, migración 017) y nunca se da por rendida hasta su revisión final; las cajas abiertas se listan siempre; control optimista del estado (`caja_abierta`, 409); detalle de caja sin estado arrastrado entre sesiones; logs `DEBUG_CONTROL`. |
| 2026-12-01 | Permisos dinámicos | Menú y guards de rutas construidos solo desde `/auth/me` (`modulos`, registro único `server/src/services/modules.js`) con los permisos vigentes en la base; huella `X-Perm-Version` en cada respuesta → el cliente se resincroniza solo al cambiar un rol (sin re-login); `/auth/me` con `no-store`. Migración 018: permiso por módulo (`pedidos.ver`, `stock.ver`, `ubicaciones.ver`, `logistica.ver`, `productos.gestionar`, `precios.gestionar`, `proveedores.gestionar`) otorgado a los roles que ya tenían acceso; la API los exige. |
| 2026-12-04 | RBAC y codificación | Control operativo pasa a depender de `rendiciones.ver/revisar` (también para roles de depósito: `/picking/control-operativo`); migración 019 (preserva el acceso de administradores y elimina los permisos huérfanos `auditoria.ver`, `costos.ver`, `ventas.editar`). Herramientas `npm run rbac:audit` y `npm run db:fix-encoding` (reparación de texto `pol├¡tica`); charset utf8mb4 explícito en conexiones; Nginx `charset utf-8`; `LOGIN_RATE_LIMIT`. Logs temporales `DEBUG_CONTROL` eliminados. |
| 2026-12-04 | Productos: filtros avanzados | Búsqueda, proveedor (incl. "Sin proveedor"), categoría (incl. "Sin categoría") y estado combinables, resueltos en el servidor con paginación (`GET /products/search`, `GET /products/filters`, `services/productSearch.js`); filtros y página en la URL (se conservan al editar, guardar y recargar); tarjetas en celular. Migración 020: índices `ix_products_complex_nombre` y `ix_products_complex_categoria`. `GET /products` sin cambios (listas de consulta de otras pantallas). |
| 2026-12-04 | Productos: filtros dependientes | Facetas en el servidor: cada filtro (Artículo, Proveedor, Categoría, Estado) ofrece solo las opciones compatibles con los demás y su cantidad de productos (`GET /products/filters` con la selección actual); selector de Artículo con sugerencias filtradas (`GET /products/suggest`); un único constructor de condiciones para grilla, opciones y sugerencias. Migración 021: índice `ix_pp_provider_product` (reemplaza `ix_pp_provider`). |
| 2026-12-06 | Ventas auditadas no anulables | Una venta cuya caja tiene como última revisión final APROBADO (o un período aprobado anterior a 016) no se anula por UI, API ni código de autorización: 409 `{ success:false, message }`, intento auditado (`ANULACION_BLOQUEADA`). Errores de la API con forma uniforme `{ success, message, error }`. |
| 2026-12-06 | Usuarios y RBAC coherente | Edición completa (`PUT /users/:id`), borrado definitivo solo sin historial operativo (`DELETE /users/:id`, `GET /users/:id/dependencies`), anti escalada de privilegios, último Administrador General protegido. Causa del "permiso sí / menú no": los módulos de administración solo tenían ruta `/app` → el personal de depósito recibe `/picking/x` derivado y la API autoriza por permiso. Permisos de acción con su pantalla obligatoria; roles PV sin permisos sin efecto. Ámbito, complejo y PV se leen de la base en cada request; `sesion_version` revoca sesiones al cambiar clave/ámbito/estado. Accesos denegados auditados. Migración 022. Responsive: tablas apiladas en celular (`utils/stackTables.js`), pestañas que bajan de línea, sin scroll horizontal en 320–1440 px. |
| 2026-12-09 | Caja: saldo inicial e ingresos/retiros | Fórmula única `saldo esperado = saldo inicial + ventas en efectivo + ingresos − gastos − retiros` (`calculateExpectedClosingBalance` / `calculateCashBalance` en `services/cashSession.js`). Ingresos y retiros manuales (`/registers/:id/movements`, tabla `cash_movements`, auditados; un retiro no supera el efectivo disponible). Monto inicial obligatorio (0 permitido). Al cierre se guardan todas las partidas y la diferencia (sobrante / faltante / cuadrado); auditoría `APERTURA_CAJA` / `CIERRE_CAJA`. Resumen de cierre con diferencia en vivo, comprobante imprimible `/imprimir/caja/:id/cierre` y reportes con saldo inicial, esperado, contado y estado. Migración 023. |
) ganaba sobre el prefijo `/uploads/` y respondía 404 desde `client/dist`; ahora `location ^~ /uploads/`. Arranque: verifica que `PRODUCT_IMAGE_PATH` exista y sea escribible (en producción no arranca si no). `SafeImage`: placeholder si falta la imagen o falla la carga. `npm run images:verify [-- --fix]` detecta filas sin archivo en disco. Traza de subida con `IMAGE_DEBUG=1`. |
| 2026-11-20 | Rendimiento | F5: `EFFECTIVE_PRICES_SQL` (precio vigente de todo el complejo en una consulta; reemplaza 3 subconsultas correlacionadas duplicadas), `AVAILABLE_STOCK_BY_COMPLEX_SQL`, búsqueda de stock por prefijo, migración 008 (índices), micro-caché con invalidación por eventos, `scripts/bench.mjs`. |
| 2026-11-20 | Seguridad | F5: sharp 0.35.5 (CVE libvips/libheif/librsvg), nodemailer 10, vite 6, react-router-dom 7 → `npm audit` 0; redacción del JWT en logs; cambio/blanqueo de contraseña con política y bcrypt 12; `LIMIT` acotado; lista blanca de columnas; plantilla de usuarios MySQL de mínimo privilegio. |
| 2026-11-20 | Tests | Suite ampliada a 37: concurrencia (últimas unidades, código de un uso, despachos en carrera), invalidación de caché, búsqueda, contraseñas, redacción de logs (con mutation check). |
| 2026-11-20 | Fix | Fechas locales en vez de UTC (`toISOString`) en el dashboard logístico, el seed y la prueba FIFO/FEFO: después de las 21 h (UTC−3) la fecha UTC ya era la del día siguiente y la prueba de vencidos fallaba. |
| 2026-11-20 | Tests | Suite ampliada a 31: catálogo público (privacidad, costos, canal, visibilidad), pedidos por WhatsApp/email/formulario con validaciones y antispam, pedido interno, imágenes (no-imagen con MIME falso, principal única, permisos), categorías, revista PDF. |
| 2026-11-20 | Tests | Suite ampliada a 26: cajas y numeración, contado/IVA/vuelto, sin stock con rollback, venta rápida por permiso, parcial y cuenta corriente con límite, cobranza, anulación con código (inválido, un uso, vencido), nota de crédito, arqueo, historial por caja, invariantes de ventas. |
| 2026-11-20 | Tests | Suite ampliada a 20: reservas, cancelación, reabastecimiento (automático, idempotente, capacidad, parcial), plan de preparación = despacho, dashboard logístico, invariante de reservas. |
| 2026-11-20 | Tests | Suite ampliada a 16 (RBAC, desactivación inmediata, auditoría inmutable, soft delete, racks, capacidad, FIFO vs FEFO, vencidos, ubicaciones bloqueadas, multiubicación, invariantes por ubicación y del total cacheado). |

---

## 6. Convenciones para futuras iteraciones

1. **Tenant primero:** toda consulta nueva sobre datos de negocio debe filtrar por `req.complexId` (directo o vía JOIN a una tabla con `complex_id`). Todo ID que venga del cliente se valida con `assertOwned()`.
2. **Nada de precios en el cliente:** usar `/orders/quote`; el servidor recalcula al crear.
3. **Transacciones** (`withTransaction`) para cualquier operación que toque más de una tabla o stock.
4. **Errores:** lanzar `HttpError(status, mensaje)`; envolver handlers con `ah()`.
5. **Nuevas tablas:** agregarlas a `schema.sql` con `CREATE TABLE IF NOT EXISTS`, documentarlas en la sección 3 y en la bitácora. Para cambios sobre tablas existentes crear `server/db/migrations/NNN_descripcion.sql`.
6. **UI:** clases utilitarias de `index.css` (`card`, `input`, `btn-*`, `tbl`). Botones ≥ 44 px (≥ 64 px `btn-xl` en vistas de operario). Animaciones: solo `transform`/`opacity`, easing `ease-out` (`cubic-bezier(0.23,1,0.32,1)`), < 300 ms en UI, nada animado en acciones repetitivas; respetar `prefers-reduced-motion`.
7. **Stock:** nunca modificar `inventory_batches.stock_fisico` ni `pos_stock.stock_actual` fuera de `services/stock.js` (o sin registrar el movimiento equivalente). El test de invariante lo verifica.
8. **Permisos:** permisos nuevos se agregan en `middleware/permissions.js`; el frontend los consulta con `can()`.
9. **Auditoría:** toda transición de estado o modificación sensible llama a `audit()` dentro de la misma transacción.
10. **Disponibilidad:** para "stock disponible" usar siempre `AVAILABLE_STOCK_SQL`; nunca sumar `inventory_batches.stock_fisico` (es el total físico, incluye vencidos y ubicaciones bloqueadas).
11. **Permisos nuevos:** se agregan con una migración (`INSERT INTO permissions`) y se asignan a las plantillas que correspondan.
12. **Fechas:** para comparar con `CURDATE()` usar fechas locales, nunca `toISOString().slice(0,10)` (es UTC).
12b. **Esquema:** cambios de BD solo vía `server/db/migrations/NNN_*.sql` (nunca editar migraciones ya aplicadas).
13. **Pedidos:** nunca descontar stock al aprobar; usar `reserveOrder`/`shipOrder`/`releaseOrder`. El invariante de reservas lo verifica.
14. **Gráficos:** usar `components/charts.jsx` (paleta `SERIES` validada para el fondo oscuro). Nueva serie categórica → validar con el script de la skill `dataviz`.
15b. **Caché:** solo lecturas agregadas (`services/cache.js`). Toda escritura que cambie stock, precios o catálogo sin emitir evento debe llamar a `invalidate(\`complex:${id}:\`)`.
15c. **Contraseñas:** solo con `utils/passwords.js`; nunca registrar valores ni hashes en la auditoría o los logs.
15. **Dinero:** toda venta, cobranza o devolución pasa por `services/pos.js` y una sesión de caja abierta; la cuenta corriente solo se modifica con asientos en `customer_ledger` (nunca se guarda un saldo).
16. **Imágenes subidas:** siempre por `services/media.js` (nunca guardar el archivo original). La UI muestra productos con `CatalogCard`.
17. **Imágenes del sitio:** nunca referenciar `/assets` desde la UI; agregar transformaciones en `process-images.mjs`.
