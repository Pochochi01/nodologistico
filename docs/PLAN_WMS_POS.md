# NodoLogístico v3 — Auditoría y plan de implementación por fases (WMS + POS + Catálogo)

Fecha: 2026-11-20 · Estado: **aprobado** (D1, D2, D3, D4 según propuesta; avance fase por fase). **Plan completo: F0–F5** (37/37 tests, `npm audit` 0). Ver [ENDURECIMIENTO_F5.md](ENDURECIMIENTO_F5.md) para rendimiento, seguridad y checklist de producción.

---

## 1. Auditoría: qué existe hoy vs. los 22 módulos pedidos

| # | Módulo pedido | Existe hoy | Brecha real | Estrategia |
|---|---|---|---|---|
| 1 | Política FIFO/FEFO | FEFO fijo con FIFO de desempate en `services/stock.js → takeFromDepotFEFO` (único punto de salida, ya usado por pedidos y transferencias) | No es configurable | Columna `inventory_rotation_method` en `complexes` + parametrizar **la misma función** (renombrada `takeFromDepot`) |
| 2 | Racks | `inventory_batches.ubicacion_rack` es texto libre (16 valores tipo `A-01-1`) | No hay entidad ubicación, ni estados, ni capacidad | Tabla `storage_locations` (pasillo/módulo/nivel/posición) + migración que convierte los textos existentes |
| 3 | Producto-lote-ubicación | `inventory_batches` = lote con **una** ubicación y su stock | Un lote no puede repartirse entre ubicaciones; falta fecha de elaboración; no hay soft delete | Tabla `batch_locations` (= `producto_lote_ubicaciones`); `inventory_batches` pasa a ser el lote (ver decisión D2) |
| 4–5 | Lógica FEFO / FIFO | FEFO correcto; vencidos se excluyen siempre | Falta FIFO puro, orden por ubicación, alerta y bloqueo opcional de vencidos | Mismo servicio + `bloquear_productos_vencidos` en `complexes` |
| 6–7 | Picking inteligente y multilote | **Ya existe**: `order_item_allocations` reparte multilote y la UI muestra lote + rack | Falta desglose pasillo/nivel/posición, reserva al aprobar, documentos "remito/orden de preparación" | Extender asignaciones con `location_id`; lista de picking = vista existente `OrderDetail` enriquecida; reserva opcional |
| 8 | Reposición por ubicación | Existe reposición **a puntos de venta** (otra cosa) | Falta reposición interna reserva → picking por ubicación | Nuevo `replenishment_tasks` (mín/máx por ubicación); se reutiliza el patrón de sugerencias. Se nombra distinto para no confundir ("Reabastecimiento de ubicaciones") |
| 9 | Dashboard logístico | Dashboard de depósito con stock, vencimientos, abastecimiento | Faltan ocupación de posiciones, vencidos, picking pendiente, gráficos | Extender `GET /dashboard` + gráficos (siguiendo skill `dataviz`) |
| 10 | POS por punto de venta | **Ya existen** `points_of_sale`, `pos_stock`, rol `PUNTO_VENTA` | Faltan cajas, numeración, ventas | `cash_registers` por PV con numerador propio |
| 11–13 | Ventas, pagos parciales, cuenta corriente | Solo pedidos B2B (`orders`) | No hay venta mostrador, pagos ni cta. cte. | `sales`, `sale_items`, `sale_payments`, `customers`, `customer_ledger`. La venta descuenta `pos_stock` vía `stock.js` (EGRESO en PV) |
| 14 | Venta rápida | — | Permiso + cliente ocasional | Permiso `venta_rapida`; cliente ocasional = fila en `customers` con `tipo = OCASIONAL` |
| 15 | RBAC configurable | Roles fijos (ENUM) + matriz de permisos **en código** (`permissions.js`, ya expuesta al front con `can()`) | Roles y permisos no son configurables | Tablas `roles`, `permissions`, `role_permissions` (ver decisión D1) |
| 16 | Anulación con código | — | Todo | `authorization_codes` (hash, expiración, un solo uso) + endpoint de anulación total/parcial |
| 17 | Auditoría completa | **Ya existe** `audit_log` (usuario, IP, fecha, estados, detalle JSON) en transferencias, pedidos, lotes, recepciones | Falta valor anterior/nuevo explícito, cobertura de clientes/productos/racks/config, protección contra borrado | Columnas `valor_anterior`/`valor_nuevo` JSON + triggers que **impiden UPDATE/DELETE** en `audit_log` |
| 18–19 | Catálogo web + pedido | Existe `/catalog` (precio por canal, solo CLIENTE logueado) y `OrderBuilder` (carrito) | Sin fotos, descripción, categorías; sin acceso público; sin envío por WhatsApp/email/formulario | `categories`, `products.descripcion/categoria_id/destacado`, `product_images`; catálogo público reutiliza las cards de `OrderBuilder`; `catalog_requests` para pedidos no internos |
| 20 | Revista PDF | — | Todo | Ruta web de revista con CSS de impresión + PDF (ver decisión D3) |
| 21 | Seguridad | Transacciones, `FOR UPDATE`, CHECK de stock ≥ 0, FKs, rollback, tests de invariante | Soft delete, log de errores a archivo, locks a nivel ubicación | `deleted_at` donde aplica, logger estructurado, `FOR UPDATE` sobre `batch_locations` |
| 22 | Migraciones y docs | Sistema `schema_migrations` + README + informes | — | Una migración por fase (002…006) + docs funcional y técnica |

**Conclusión:** alrededor del 35 % de lo pedido ya existe y se **extiende** (no se duplica): FEFO y multilote, picking, PV, auditoría, permisos, catálogo y carrito, movimientos de stock. Lo realmente nuevo es el modelo de ubicaciones, el POS de mostrador con cobros y cuenta corriente, el RBAC configurable, los códigos de autorización y la revista.

---

## 2. Decisiones de diseño que requieren tu aprobación

**D1 · RBAC configurable.** Propuesta: mantener `users.rol` como **ámbito** (`SUPER_ADMIN` / personal del complejo / `CLIENTE` / `PUNTO_VENTA`), que define qué datos ve, y agregar `users.role_id` → `roles` configurables por complejo, que definen qué puede hacer. Los 7 roles sugeridos se crean como semilla. Los usuarios actuales migran automáticamente: ADMIN_COMPLEJO → "Administrador General", OPERARIO → "Operario Picking", y así con el resto. `permissions.js` deja de ser la fuente y pasa a leer de la BD (con caché), así que `requirePerm` y `can()` siguen funcionando igual.

**D2 · Stock por ubicación.** Propuesta: el stock real vive en `batch_locations` (lote × ubicación). `inventory_batches.stock_fisico` se mantiene como **total cacheado**, actualizado solo por `stock.js` en la misma transacción. Así siguen funcionando los reportes, pedidos y transferencias actuales sin reescribirlos, y el test de invariante pasa a verificar también Σ ubicaciones = total del lote.

**D3 · PDF de la revista.** Propuesta: generarlo en el servidor con una librería liviana (`pdfkit`) desde los mismos datos de las cards. La alternativa (Chromium headless) da una fidelidad visual idéntica a la web, pero suma unos 150 MB y es frágil en Windows.

**D4 · Clientes POS vs clientes B2B.** Propuesta: nueva tabla `customers` (DNI, nombre, teléfono, email, tipo REGISTRADO/OCASIONAL) para el mostrador. Los `CLIENTE` B2B existentes pueden vincularse opcionalmente (`customers.user_id`) para unificar la cuenta corriente.

---

## 3. Plan por fases

Cada fase termina con su migración, sus tests e2e (la suite actual de 9 se amplía en cada fase y debe seguir verde) y la actualización del README.

| Fase | Contenido | Migración | Depende de | Riesgo |
|---|---|---|---|---|
| **F0 · Cimientos** | Configuración por complejo (`inventory_rotation_method`, `bloquear_productos_vencidos`, minutos de validez de códigos); RBAC en BD (D1) con pantalla Administración → Roles; auditoría inmutable (triggers) con anterior/nuevo; logger de errores; soft delete base | 002 | — | **Alto**: toca la autorización de todo el sistema. Mitigación: la matriz actual se migra 1:1 y los tests de permisos deben pasar sin cambios |
| **F1 · WMS ubicaciones** | `storage_locations` (pasillo/módulo/nivel/posición, estado, capacidad, peso); conversión de los 16 racks actuales; `batch_locations` (D2); recepción con fecha de elaboración y ubicación seleccionable; FEFO/FIFO configurable en `stock.js`; bloqueo/alerta de vencidos; asignaciones con `location_id` | 003 | F0 | **Alto**: cambia el corazón del stock. Mitigación: un solo punto de cambio (`stock.js`) + invariante ampliado |
| **F2 · Picking y reabastecimiento** | Lista de picking imprimible (pasillo/nivel/posición, recorrido ordenado), reserva al aprobar, orden de preparación/remito; mín/máx por ubicación y `replenishment_tasks` con origen → destino; dashboard logístico con ocupación y gráficos | 004 | F1 | Medio |
| **F3 · POS** | Cajas por PV con numeración propia, apertura/cierre; ventas con impuestos y descuentos; pagos contado/parcial/cuenta corriente; `customers` (D4) y cuenta corriente con saldo en tiempo real; venta rápida; anulación total/parcial con código de autorización | 005 | F0 (permisos), PV existente | Medio–alto: dinero y stock en la misma transacción |
| **F4 · Catálogo y revista** | Categorías, descripción, imágenes (subida y miniaturas con `sharp`, ya instalado); catálogo público responsive reutilizando las cards; carrito → WhatsApp / email / formulario / pedido interno con historial; generador de revista web + PDF (D3) | 006 | F0 | Bajo–medio (email requiere SMTP configurable en `.env`) |
| **F5 · Endurecimiento** | Pruebas de carga sobre stock (índices, `EXPLAIN` de consultas FEFO con volumen sintético de unos 100 mil lotes), documentación funcional por rol, revisión de seguridad | — | todas | Bajo |

**Puntos de integración críticos:** `services/stock.js` (F1, F3), `middleware/permissions.js` (F0), `services/audit.js` (todas), `OrderBuilder` y las cards (F4), `OrderDetail` (F2).

**Lo que NO se rompe:** endpoints actuales (solo se agregan campos), roles actuales (se migran), datos históricos (migraciones aditivas con saldo inicial), suite e2e existente.

**Volumen estimado:** unas 6 migraciones, unas 12 tablas nuevas, unos 10 controladores y unas 15 vistas. Es trabajo para varias sesiones; propongo entregarlo **fase por fase**, cada una probada antes de pasar a la siguiente.
