# Control operativo y rendición de puntos de venta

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
