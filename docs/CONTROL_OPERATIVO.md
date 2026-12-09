# Control operativo y rendición de puntos de venta

> **Versión 016 (2026-11-30):** la unidad de control es la **sesión de caja**. Cada caja cerrada se revisa por separado
> (varias por día se listan y revisan de forma independiente) y sus cifras salen solo de esa sesión: no se arrastran
> dinero, faltantes, sobrantes, gastos ni diferencias de otras cajas. Se agregan los **gastos de caja**.
> Acceso (019): por permiso — `rendiciones.ver` (ver) y `rendiciones.revisar` (registrar revisiones), asignables desde
> Roles y permisos → "Control operativo". La 019 los otorgó a todos los roles de administrador; también pueden
> asignarse a roles de depósito (el Encargado de Depósito lo ve en `/picking/control-operativo`).

## Caja activa: arqueo parcial (versión 017)

- La caja **abierta** se puede revisar: es un **arqueo parcial** con las cifras de ese momento. Exige la recaudación
  contada y se guarda con `pos_controls.sesion_abierta = 1`.
- Un arqueo parcial queda en el historial pero **nunca da por rendida la caja**: al cerrarse vuelve a quedar
  *Pendiente* (con la marca "arqueo parcial") hasta su revisión final (`sesion_abierta = 0`).
- Las cajas abiertas se listan **siempre**, sin importar el filtro de fechas (antes podían quedar fuera por el filtro
  "desde" o por diferencias de zona horaria entre el navegador y la base).
- El cliente envía `caja_abierta` (el estado que mostró); si la caja cambió mientras se revisaba, la API responde 409
  y no guarda nada sobre cifras que nadie vio.

## Cifras de una caja (servicio único `server/src/services/cashSession.js`)

| Cifra | Fórmula |
|---|---|
| Ventas | Σ total de las ventas de la sesión (anuladas totales excluidas) |
| Cobrado | Σ pagos de la sesión, todos los medios (ventas + cobranzas − devoluciones) |
| Gastos | Σ `cash_expenses` de la sesión |
| **Recaudación esperada** | Cobrado − Gastos (ventas 150.000 − gastos 10.000 = 140.000) |
| Efectivo esperado en caja | Saldo inicial + ventas en efectivo + ingresos − gastos − retiros (es lo que se compara al cerrar) |
| Recaudación declarada | Efectivo contado − monto inicial + cobros de otros medios |
| Diferencia | Efectivo contado − efectivo esperado (= declarada − esperada) |

Lo usan el resumen y el cierre de caja (POS), el control operativo, las revisiones (foto al revisar), los reportes y la API.
`cash_sessions.total_gastos` guarda los gastos al cerrar.

## Gastos de caja (`cash_expenses`, spec "caja_gastos")

- Menú del PV y del administrador: **Caja → Gastos** (permiso `gastos.gestionar`: Administrador General, Supervisor, Encargado PV, Cajero).
- Solo con la caja abierta: alta, edición y baja. Al cerrar quedan bloqueados (API + triggers `trg_exp_open_*` en la base).
- Campos: fecha y hora, concepto, importe, observaciones, comprobante (imagen opcional).
- Comprobante: mismo mecanismo que las imágenes del sistema (`services/media.js`): multer en memoria, `MAX_UPLOAD_SIZE`,
  validación del formato real, re-codificación con sharp sin EXIF, archivos en `PRODUCT_IMAGE_PATH/<complejo>/c<uuid>.*`.
  `images:cleanup` los reconoce como en uso.
- Auditoría: `audit_log` entidad `cash_expense` (CREACION, MODIFICACION, ELIMINACION con valores anterior/nuevo).

Endpoints: `GET/POST /api/registers/:id/expenses` (sesión abierta de la caja), `PUT/DELETE /api/cash-expenses/:id`.

## Control por sesión de caja

- `GET /api/controls/sessions?desde&hasta&point_of_sale_id&register_id&estado` — una fila por sesión (filtro por fecha de apertura).
- `GET /api/controls/sessions/:id` — cifras, cobros por método, gastos con comprobante, historial de revisiones de esa caja.
- `POST /api/controls { cash_session_id, resultado, ... }` — revisión de UNA caja cerrada (las abiertas devuelven 409).
- Estado de la caja = última revisión de esa caja: Pendiente, En revisión, Aprobada, Observada, Rechazada (o Abierta).
- Las revisiones por período anteriores a la 016 se conservan (`cash_session_id` NULL) y las aprobadas siguen dando por
  rendidas las cajas cerradas dentro de su período.
- Nuevo reporte **Cajas** (PDF/Excel/CSV): una fila por sesión.

---

## Versión anterior (015): definiciones que se mantienen

Consola del administrador para supervisar, auditar y aprobar la rendición de cada punto de venta (PV).
Menú: **Control operativo** (`/app/control-operativo`), visible solo con el permiso `rendiciones.ver`.

## Fuente de los datos (no se duplica información)

| Dato | Tabla existente |
|---|---|
| Ventas, importe, unidades, vendedor | `sales`, `sale_items` (se excluyen las anuladas totales; unidades netas de anulaciones parciales) |
| Recaudación esperada / informada | `cash_sessions` cerradas: `efectivo_esperado` vs `efectivo_declarado` |
| Stock actual | `pos_stock` |
| Entradas, salidas, stock inicial y teórico | `stock_movements` del PV |
| Pedidos al depósito | `transfers` (sin borradores ni cancelados) |
| Auditoría | `audit_log` (inmutable), entidad `pos_control` |

## Tablas nuevas (migración 015, solo inserción)

- `pos_controls`: una revisión formal por PV y período. Guarda una **foto** de las cifras al momento de la revisión, los cuatro controles (coincide venta/stock, venta/dinero, sobrante, diferencias detectadas), el resultado (`APROBADO`, `OBSERVADO`, `RECHAZADO`, `PENDIENTE_REVISION`), el administrador y la fecha/hora del servidor.
- `pos_control_items`: conteo físico opcional por producto (stock teórico, físico y diferencia calculada).

Triggers de base de datos impiden `UPDATE` y `DELETE` en ambas tablas: las revisiones nunca se editan ni se borran; una nueva resolución es una nueva fila y el estado del PV es siempre la última. Un `CHECK` exige observaciones en las revisiones observadas o rechazadas.

Se eligieron dos tablas en lugar de `control_rendiciones` + `control_rendiciones_detalle` (1:1): los cuatro controles van en la revisión y el detalle se usa para lo que sí es 1:N, el conteo por producto.

## Definiciones

| Indicador | Cálculo |
|---|---|
| Stock asignado | Unidades recibidas del depósito en el período (movimientos positivos con transferencia) |
| Stock inicial | Stock actual − movimientos desde el inicio del período. Si da negativo, hubo stock cargado sin movimiento y se marca como inconsistente |
| Stock teórico | Stock actual − movimientos posteriores al fin del período |
| Diferencia de stock | Físico − teórico del último conteo registrado |
| Diferencia monetaria | Efectivo declarado − esperado de los cierres de caja del período |
| Pendiente de rendir | Ventas posteriores al período de la última revisión **aprobada** (acumulado, no depende del filtro) |
| Semáforo | Rojo: diferencias o última revisión observada/rechazada · Amarillo: sin aprobar, ventas sin rendir o más de 7 días sin revisión · Verde: el resto |

Alertas automáticas: diferencias de stock, diferencias de dinero, más de 7 días sin revisión (`ALERT_DAYS` en `services/controls.js`), ventas sin rendición aprobada y ventas en cajas todavía abiertas.

## Permisos

| Permiso | Asignado por defecto | Permite |
|---|---|---|
| `rendiciones.ver` | Administrador General, Supervisor | Tablero, detalle y reportes |
| `rendiciones.revisar` | Administrador General | Registrar revisiones (aprobar, observar, rechazar) |

Además del permiso, las rutas exigen ámbito de administrador (`SUPER_ADMIN` o `ADMIN_COMPLEJO`): usuarios de PV, operarios y clientes reciben 403 aunque se les asigne el permiso. Se pueden reasignar desde **Roles y permisos**.

## Endpoints

| Método | Ruta | Uso |
|---|---|---|
| GET | `/api/controls/overview?desde&hasta&point_of_sale_id&estado_rendicion&estado_revision&vendedor_id` | KPIs, grilla por PV, alertas y opciones de filtro |
| GET | `/api/controls/points-of-sale/:id?desde&hasta` | Detalle: resumen, stock por producto, cierres de caja, historial y vendedores |
| POST | `/api/controls` | Nueva revisión (append-only) |
| GET | `/api/controls/:id/audit` | Registro de auditoría de una revisión |
| GET | `/api/controls/reports/:tipo?format=pdf\|xlsx\|csv&desde&hasta&point_of_sale_id` | Reportes: `rendiciones`, `diferencias-stock`, `diferencias-monetarias`, `pendientes`, `historial` |

Reutilizados: `GET /api/sales` (se agregaron el filtro `user_id` y las columnas `productos` y `unidades`) y `GET /api/stock-movements`.

## Archivos

- Servidor: `db/migrations/015_control_rendiciones.sql`, `db/rollback/015_control_rendiciones.down.sql`, `src/services/controls.js`, `src/services/controlReports.js`, `src/utils/xlsx.js`, `src/controllers/controls.controller.js`, `src/routes/index.js`, `src/controllers/pos.controller.js`, `tests/e2e.test.mjs`.
- Cliente: `src/pages/admin/OperationalControl.jsx`, `src/pages/admin/PosControlDetail.jsx`, `src/pages/admin/controlShared.jsx`, `src/App.jsx`, `src/components/AppLayout.jsx`, `src/services/api.js`.
