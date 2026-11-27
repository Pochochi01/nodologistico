# Abastecimiento bidireccional Depósito ⇄ Puntos de Venta — Informe técnico

Fecha: 2026-11-20 · Migración: `server/db/migrations/001_abastecimiento_bidireccional.sql`

---

## 1. Arquitectura encontrada

| Área | Estado previo | Observación |
|---|---|---|
| Depósito | Cada `complex` (tenant) es un depósito central; stock por lote en `inventory_batches` | Correcto; se reutiliza como origen de transferencias. |
| Sucursales / puntos de venta | No existían. `CLIENTE` + `client_accounts` modelan **compradores externos** por canal | No son lo mismo que sucursales propias (no reciben stock, compran). |
| Stock | Se modificaba en 3 lugares sin registro: recepción, ajuste de lote, picking | Sin trazabilidad ni forma de auditar diferencias. |
| FEFO/FIFO | `services/allocation.js`, acoplado a pedidos | Lógica valiosa pero no reutilizable. |
| Pedidos | `orders` con máquina de estados en el controlador | Sin auditoría. |
| Transferencias / movimientos | No existían | — |
| Permisos | `authorize(...roles)` disperso en rutas | Sin fuente única; el frontend replicaba reglas por rol. |
| Tiempo real | SSE solo para pedidos (`orders:<id>`) | Extensible. |
| Migraciones | Solo `schema.sql` idempotente | Sin forma segura de alterar tablas existentes. |

**Inconsistencias detectadas** (corregidas, ver §9): rutas `/orders`, `/orders/:id` y `/catalog` sin restricción de rol; consultas N+1 en alta de pedidos, recepción y precios; import duplicado en `channels.controller`; `.sort()` que mutaba props en `OrderBuilder`; listas remontadas en cada render en `Picking`; la IP real no llegaba detrás del proxy.

## 2. Cambios propuestos (y aplicados)

1. **Entidad única `transfers`** con `tipo_origen` (`PEDIDO_PUNTO_VENTA` | `REPOSICION_DEPOSITO`). Un solo controlador con un motor de acciones declarativo: cada acción define estados origen, destino, permiso y efecto. Nada de módulos paralelos.
2. **`points_of_sale`** + rol **`PUNTO_VENTA`** (`users.point_of_sale_id`). No se reutilizó `CLIENTE` porque mezclaría ventas a terceros con movimientos internos de stock.
3. **`pos_stock`** por PV y producto, con `stock_minimo`/`stock_optimo` opcionales.
4. **`stock_movements`** como libro mayor de stock, conectado a **todos** los flujos existentes, no solo a los nuevos.
5. **`services/stock.js`**: único punto que modifica stock. Pedidos y transferencias comparten el mismo FEFO.
6. **`audit_log`** genérico + `services/audit.js`, dentro de la misma transacción que la operación.
7. **Matriz de permisos** central, expuesta al frontend.
8. **SSE generalizado** a eventos por complejo, filtrados por rol.
9. **Migraciones versionadas** con `schema_migrations`.

`transfers.complex_id` cumple el rol de `deposito_id` (un complejo = un depósito central), así no se crea una tabla `depositos` redundante. Si en el futuro un complejo tuviera varios depósitos, se agregaría `warehouses` y `transfers.warehouse_id` en una migración nueva.

## 3. Migraciones SQL

`001_abastecimiento_bidireccional.sql` (aplicada automáticamente por `npm run db:migrate`):

- `CREATE TABLE points_of_sale, pos_stock, transfers, transfer_items, stock_movements, audit_log`
- `ALTER TABLE users`: agrega `PUNTO_VENTA` al ENUM, `point_of_sale_id` (FK) y `CHECK (rol = 'PUNTO_VENTA') = (point_of_sale_id IS NOT NULL)`.
- **Compatibilidad histórica:** inserta un movimiento `AJUSTE "Saldo inicial (migración 001)"` por cada lote con stock, de modo que desde el primer día Σ movimientos = stock físico.

Verificado sobre la base existente (con respaldo previo): la migración aplicó sin pérdida de datos y el saldo inicial cuadró exacto (3942 = 3942 unidades).

## 4. Modelos modificados / nuevos

| Tabla | Cambio |
|---|---|
| `users` | + `PUNTO_VENTA`, + `point_of_sale_id`, + CHECK |
| `points_of_sale` | nueva |
| `pos_stock` | nueva; CHECK `stock_actual ≥ 0`, niveles ≥ 0, óptimo ≥ mínimo |
| `transfers` | nueva; campos pedidos: `numero`, `tipo_origen`, depósito (`complex_id`), `point_of_sale_id`, `estado`, 4 fechas, creador, aprobador, observaciones |
| `transfer_items` | nueva; CHECK escalonado solicitada ≥ aprobada ≥ despachada ≥ recibida ≥ 0 |
| `stock_movements` | nueva; cantidad con signo ≠ 0; FKs a lote, recepción, pedido, transferencia, usuario |
| `audit_log` | nueva; usuario, fecha, acción, IP, estado anterior/nuevo, detalle JSON |
| `schema_migrations` | nueva (infraestructura) |

Las restricciones de integridad se duplican a propósito en la BD (CHECK/FK) y en la API. La API da mensajes claros y la BD es la última barrera.

## 5. APIs

**Nuevas:** `/transfers` (CRUD + `submit|approve|prepare|dispatch|receive|close|cancel`), `/points-of-sale` (+ `/stock`, `/stock-levels`), `/replenishment/suggestions`, `/stock-movements`, `/pos/dashboard`, `/events/stream`.

**Modificadas (compatibles hacia atrás):**
- `GET /dashboard`: agrega `transferencias`, `faltantes` y `bajoStock`. Los campos previos no cambian.
- `GET /auth/me`: agrega `point_of_sale_id`, `pos_nombre`, `pos_codigo` y `permisos`.
- `PATCH /inventory/batches/:id`: acepta `motivo` opcional y registra AJUSTE.
- `POST /inventory/receptions`: registra INGRESO.
- `POST /orders/:id/advance`: registra EGRESO al iniciar picking y audita.
- `GET /orders/:id`: agrega `auditoria` para el personal del depósito.
- `POST /users`: acepta `rol: PUNTO_VENTA` + `point_of_sale_id`.
- `GET /orders/stream`: se conserva, ahora alias de `/events/stream`.

## 6. Componentes React

**Nuevos:**
- `TransferDetail`: detalle, acción siguiente según permisos, columnas editables, cancelación con motivo, movimientos por lote y línea de tiempo de auditoría.
- `TransferForm`: alta para ambas metodologías; botón "completar hasta óptimo".
- Páginas `transfers/Transfers` (bandeja única con pestañas por rol), `transfers/Replenishment`, `pos/PointsOfSale`, `pos/PosStock`, `pos/PosDashboard`, `complex/Movements`.

**Modificados:**
- `ui.jsx`: + `Tabs`, `QtyStepper`, `LiveBadge`, `TransferBadge`; `StatusBadge` acepta mapa de estados.
- `OrderBuilder`: usa `QtyStepper`.
- `Dashboard`: sección de abastecimiento.
- `Users`: rol PV.
- `AppLayout`: menús por rol.
- `App`: rutas.
- `AuthContext`: `can()` y home de PV.
- `useApi`: `useLiveEvents`.
- `api.js`: URL del stream.
- `Picking`: fix de remontaje.
- `Login`: usuario demo PV.

**Reutilizados sin cambios:** `Modal`, `Field`, `ErrorBox`, `Empty`, `PageHeader`, `Stat`, `useApi`, `Movements` (compartido depósito/PV) y `PosStock` (compartido entre la vista del PV y la del depósito).

## 7. Plan de pruebas

Automatizado en `server/tests/e2e.test.mjs` (`npm run db:reset && npm run test:e2e`). **Resultado: 9/9 suites OK.**

| # | Suite | Qué verifica |
|---|---|---|
| 1 | Auth y tenants | 401/403/400 previos; `/auth/me` devuelve permisos del PV |
| 2 | Regresión de pedidos | precio por canal, aislamiento, FEFO, EGRESO = −60, auditoría, bloqueo de expedición |
| 3 | Aislamiento PV | PV recibe 403 en `/orders`, `/orders/:id`, `/catalog` |
| 4 | Metodología 1 | borrador → edición → envío; PV ajeno y otro complejo reciben 404; PV no aprueba; aprobación parcial; aprobado > solicitado da 400; PV no cancela un aprobado; despacho descuenta exacto; no se cancela un despachado; operario no recibe; recibido > despachado da 400; diferencia registrada; stock PV +23; cierre; 8 acciones auditadas con IP; movimientos con lote |
| 5 | Metodología 2 | caso 6/20/50 → **44**; PV no ve sugerencias; sugerir no mueve stock; PV no puede crear reposición; lo "en camino" deja de sugerirse; reposición no admite `approve`; flujo hasta llegar al óptimo (50) |
| 6 | Validaciones | cantidades negativas, decimales, repetidas o vacías; producto inexistente o inactivo; PV de otro complejo o inactivo; stock insuficiente al preparar; stock consumido entre preparación y despacho da 409 **con rollback**; motivo obligatorio; niveles inválidos; PV ajeno; operario sin permiso de niveles |
| 7 | Ajuste de lote | movimiento −3 con motivo + auditoría |
| 8 | Dashboards | indicadores de depósito y PV; el PV solo ve sus movimientos |
| 9 | **Invariante del libro** | Σ movimientos = stock en cada lote y cada PV; ningún stock negativo |

**Pruebas manuales sugeridas (UI):** iniciar sesión como `pv1.norte@demo.com` → Nuevo pedido → enviar. Como `operario.norte@demo.com` → Transferencias → aprobar/preparar/despachar. Como PV → Recepciones pendientes → confirmar con una cantidad menor. Revisar Panel, Mi stock y Movimientos, y verificar en Reposición sugerida que el caso PV01/Agua muestre 44.

> No ejecuté pruebas en un navegador real. La UI se verificó por compilación (Vite) y lint de identificadores no definidos o sin usar, no visualmente.

## 8. Validaciones implementadas

- **Cantidades:** enteros > 0 al crear; 0 ≤ aprobada ≤ solicitada; 0 ≤ despachada ≤ aprobada; 0 ≤ recibida ≤ despachada (API + CHECK).
- **Productos:** existen, pertenecen al complejo, activos y sin repetir.
- **Puntos de venta:** pertenecen al complejo y activos; el PV solo opera sobre sí mismo.
- **Stock:** chequeo de disponibilidad no vencida al preparar; al despachar, FEFO con `FOR UPDATE` + `UPDATE … WHERE stock_fisico >= ?` como segunda barrera; CHECK `stock ≥ 0` en lotes y PV. **Nunca negativo.**
- **Estados:** transición válida según tipo y estado (409 si no). No se cancela después del despacho (el stock ya se movió). El PV solo cancela en BORRADOR/PENDIENTE. La cancelación exige motivo.
- **Concurrencia:** bloqueo de la fila de la transferencia y sus ítems durante cada acción. Todo en una transacción (stock, movimientos, estado y auditoría se confirman o revierten juntos).
- **Niveles:** enteros ≥ 0; óptimo ≥ mínimo; si hay mínimo, también debe haber óptimo.

## 9. Mejoras sobre código existente

- `allocation.js` ahora delega en `stock.js` (FEFO único) y usa INSERT multi-fila para asignaciones y movimientos.
- **Seguridad:** `/orders`, `/orders/:id` y `/catalog` restringidos por rol (antes cualquier rol autenticado del complejo, que con el nuevo rol PV habría expuesto pedidos de clientes).
- **N+1 eliminados:** validación de productos en alta de pedidos (1 consulta en vez de N), recepción (ídem) y carga masiva de precios (costos en 1 consulta).
- Trazabilidad retroactiva: recepción → INGRESO, ajuste → AJUSTE con delta y motivo, picking → EGRESO.
- Pedidos auditados (creación y cada cambio de estado).
- `trust proxy` (loopback) para que la auditoría registre la IP real.
- Frontend: `QtyStepper` compartido (antes duplicado en `OrderBuilder`), fix de mutación de props, fix de remontaje en `Picking`, `LiveBadge` reutilizable.
- Limpieza: import duplicado en canales; destructuring confuso en `globalKpis`.

## 10. Justificación de decisiones

| Decisión | Por qué |
|---|---|
| Una entidad `transfers` con `tipo_origen` | Ambos flujos comparten datos, despacho, recepción, historial y auditoría. Solo difieren en el punto de entrada y en el paso de aprobación, que el motor resuelve con `tipos`/`from`. Dos módulos duplicarían el 90 % de la lógica. |
| Reposición nace aprobada | La decide el propio depósito; un paso de autoaprobación agregaría fricción sin control real. Queda auditado igual (`usuario_aprobador` = creador). |
| Nuevo rol `PUNTO_VENTA` en vez de reutilizar `CLIENTE` | Un cliente compra (genera EGRESO y facturación); un PV propio recibe stock interno (TRANSFERENCIA). Mezclarlos rompería precios, permisos y reportes. |
| `pos_stock` por producto, no por lote | En el PV se vende por producto. La trazabilidad de lote se conserva en el movimiento de salida del depósito (`batch_id`), que está ligado a la transferencia. |
| Movimiento con cantidad con signo y ubicación | Permite verificar el invariante Σ = stock con una sola consulta y modela TRANSFERENCIA como dos asientos (−depósito, +PV), con la diferencia en tránsito implícita mientras está DESPACHADO. |
| Faltantes en recepción no vuelven al depósito | Lo despachado salió físicamente. La diferencia queda registrada (observaciones + auditoría) para su gestión. Reingresarla automáticamente falsearía el stock. |
| Sugerencias calculadas al vuelo (sin tabla) | Son derivables de `pos_stock` + transferencias abiertas. Persistirlas crearía datos redundantes que se desactualizan. Se descuenta lo "en camino" para no sugerir dos veces. |
| `audit_log` genérico | Una sola tabla sirve para transferencias, pedidos, lotes, recepciones y niveles. Se escribe en la misma transacción, así nunca queda un registro de algo que no ocurrió. |
| Permisos en matriz + `/auth/me` | Una única fuente de verdad: el backend aplica y el frontend solo consulta `can()`. |
| Migraciones versionadas | `schema.sql` idempotente no permite `ALTER`. Con `schema_migrations` cada cambio corre una vez y las bases existentes se actualizan sin perder datos. |
| SSE generalizado en vez de un segundo stream | Una conexión por pestaña, filtrada por rol en el servidor (el PV solo recibe lo suyo). |

**Limitaciones conocidas:**
- El bus de eventos es en memoria: con varias instancias de la API hay que pasar a Redis pub/sub.
- Los pedidos de clientes descuentan stock al iniciar picking, no al aprobar: la demanda aprobada no se reserva (comportamiento previo, sin cambios).
- Las migraciones con DDL en MySQL hacen commit implícito: si una falla a mitad, hay que revisarla manualmente.
