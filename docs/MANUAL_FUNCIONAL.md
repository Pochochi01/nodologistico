# NodoLogístico — Manual funcional

Guía de uso por tarea. Se amplía con cada fase del [plan v3](PLAN_WMS_POS.md). Las secciones marcadas *(próximamente)* todavía no están implementadas.

---

## Administración

### Roles y permisos
*Menú: Roles y permisos · Requiere: `roles.gestionar`*

- Cada usuario tiene un **tipo** (Administrador, Operario, Punto de venta, Cliente), que define qué datos ve, y un **rol**, que define qué puede hacer.
- El rol **Administrador General** es de sistema: tiene todos los permisos y no se puede editar, para que el complejo nunca quede sin administrador.
- Para crear un rol: *Nuevo rol* → nombre, **ámbito** y permisos (agrupados por módulo, con "Marcar todos"). El ámbito limita a quién se asigna: un rol de *Punto de venta* no puede asignarse a un operario de depósito.
- Para asignar un rol: *Usuarios* → columna **Rol**. El cambio aplica al instante, sin que el usuario tenga que volver a ingresar.
- Un rol con usuarios asignados no puede darse de baja.

### Configuración logística
*Menú: Configuración · Ver: personal de depósito · Editar: `logistica.configurar`*

| Opción | Efecto |
|---|---|
| **FEFO** | Sale primero lo que vence antes. A igual vencimiento, lo que ingresó antes; luego, el orden de recorrido del depósito. |
| **FIFO** | Sale primero lo que ingresó antes, sin mirar el vencimiento. |
| **Bloquear productos vencidos** | Activo: lo vencido no se reserva ni se despacha y no cuenta como disponible. Inactivo: FEFO lo despacha primero. |
| **Validez de códigos de autorización** | Minutos de vigencia de los códigos para anular ventas en el POS. |

- El cambio aplica desde la próxima preparación de pedidos o transferencias. Lo ya asignado no se modifica.
- Si hay lotes vencidos con stock, la pantalla muestra una alerta con acceso directo a ellos.

---

## Depósito

### Racks y ubicaciones
*Menú: Racks · Gestionar: `racks.gestionar`*

- **Código de ubicación:** `PASILLO-MÓDULO-NIVEL-POSICIÓN`, por ejemplo `A-01-03-02` es pasillo A, módulo 1, nivel 3, posición 2.
- **Generar ubicaciones:** indicá el pasillo y los rangos de módulos, niveles y posiciones (hasta 2000 por vez). Las ubicaciones que ya existen se omiten, así que se puede repetir sin duplicar.
- **Mapa:** cada pasillo se muestra como se ve de frente: columnas = módulos, filas = niveles (el más alto arriba). Colores:

| Estado | Significado |
|---|---|
| Disponible (verde) | Habilitada y vacía |
| Ocupada (turquesa) | Habilitada con stock |
| Bloqueada (rojo) | Su stock **no participa del picking** (por ejemplo, cuarentena o daño) |
| Mantenimiento (ámbar) | Fuera de uso temporal; tampoco participa del picking |

- Tocá una celda para ver su contenido, cambiar el estado, la capacidad o el peso máximo, o darla de baja.
- No se puede dar de baja ni desactivar una ubicación con stock, ni fijarle una capacidad menor a lo que contiene.

### Recepción de mercadería
*Menú: Recepción · Requiere: `inventario.gestionar`*

1. Elegí el proveedor y cargá el número de remito.
2. Por cada línea: producto, lote, cantidad, fecha de elaboración, fecha de vencimiento y **ubicación**. Se puede escribir el código o escanearlo, y el autocompletado indica si la ubicación está libre u ocupada.
3. *Registrar recepción*. Si la ubicación no tiene capacidad suficiente, está bloqueada o la elaboración es posterior al vencimiento, la recepción se rechaza completa.

Un mismo lote puede ingresar en varias ubicaciones, o en varias entregas.

**Ubicación sugerida por slot dedicado.** Si el producto tiene un slot de picking asignado en *Racks*, al elegirlo:
- **✔ Slot dedicado:** la ubicación se completa sola y se muestra el código y su detalle (pasillo, módulo, nivel, posición, descripción y capacidad libre). Podés cambiarla; si lo hacés, el sistema lo indica y ofrece *Usar slot dedicado*.
- **⚠ Slot dedicado bloqueado / en mantenimiento / inactivo:** se advierte y no se asigna. Elegí otra ubicación como siempre.
- **⚠ Sin ubicación dedicada** (o slot dado de baja): comportamiento habitual. Una baja queda advertida en el log.
- Si la cantidad supera la capacidad libre del slot, se avisa antes de confirmar.
- Integraciones por API: una línea sin ubicación usa el slot dedicado si está habilitado. Cada recepción registra en el log y en la auditoría el resultado por línea: en slot, otra ubicación, sin slot, slot inactivo o eliminado.

### Importar artículos (CSV)
*Menú: Importar artículos* — disponible solo en los complejos habilitados (MotoRepuestos Prieto).
1. Descargá la plantilla o usá tu archivo con las columnas **Código, Artículo, Categoría, Proveedor, Precio** (coma o punto y coma; el orden de las columnas no importa).
2. Elegí para qué punto de venta son los precios (por defecto, canal Minorista) y tocá **Analizar archivo**. Todavía no se guarda nada.
3. Revisá el resumen (productos a crear y actualizar, categorías y proveedores nuevos, relaciones, precios, errores) y el detalle por fila.
4. Tocá **Confirmar importación**. Las filas con error se omiten.
- El **código** identifica el artículo: si existe se actualiza, si no se crea. Sin código, se genera uno (`AUTO-…`) que se mantiene igual si volvés a importar el mismo artículo.
- Un mismo código con dos artículos distintos es un error; el mismo artículo repetido se combina (suma proveedores, vale el último precio).
- El **precio** es de venta, final con IVA. Vacío: no se cambia el precio. No se modifican costos ni stock (el stock entra solo por Recepción).
- Categorías y proveedores se reutilizan aunque cambien mayúsculas, acentos o espacios. Los proveedores nuevos quedan con **CUIT pendiente**: completalo desde *Proveedores → Editar*.

### Stock por ubicación
*Menú: Stock y lotes*

- Lista cada lote en cada ubicación, **en el orden en que va a salir** según la política activa.
- **Ajustar:** registra un conteo físico. El motivo es obligatorio y la diferencia queda como movimiento de ajuste auditado.
- **Reubicar:** mueve unidades a otra ubicación (valida capacidad y estado). El total del lote no cambia, y queda el movimiento de salida y el de entrada.
- El filtro *Solo vencidos* muestra lo que hay que retirar o gestionar.

### Pedidos: reserva, picking y expedición
1. **Aprobar y reservar stock:** el sistema reparte la cantidad entre lotes y ubicaciones según FIFO o FEFO y genera la **lista de picking**. Ese stock queda **reservado**: sigue en la estantería pero ya no se ofrece a otros pedidos ni transferencias. En *Stock* se ve como "N reservadas".
2. **Iniciar picking:** el operario recorre la lista **en orden de recorrido** (ubicación, pasillo, módulo, nivel, posición, lote, vencimiento, cantidad) y confirma cada posición. Ejemplo: pedido de 30 con lote A de 20 y lote B de 10 genera "retirar 20 del lote A" y "retirar 10 del lote B".
3. **Expedir:** solo con todas las posiciones confirmadas. Recién ahí el stock sale del depósito.
4. **Cancelar** (permiso `pedidos.cancelar`): en cualquier estado antes de expedir; libera la reserva. El motivo es obligatorio.

No se puede ajustar una ubicación por debajo de lo reservado ni reubicar unidades reservadas.

### Documentos imprimibles
Desde el detalle se abre una hoja A4 lista para imprimir o guardar como PDF:
- **Lista de picking** (pedidos aprobados o en picking): con casilla de control por posición.
- **Remito** (pedidos expedidos; transferencias despachadas): con lotes, y firma de entrega y de recepción.
- **Orden de preparación** (transferencias aprobadas o en preparación): plan sugerido según la política. Los lotes definitivos se confirman al despachar.

### Reabastecimiento de ubicaciones
*Menú: Reabastecer ubicaciones · Ejecutar: `reabastecimiento.ejecutar`*
- **Configurar un slot:** en *Racks*, tocá la ubicación → *Slot de picking* → producto dedicado, mínimo y máximo.
- Cuando el stock del producto en el slot baja del mínimo (por una expedición, un despacho o al configurarlo), se crea una **tarea**: llevar desde otras ubicaciones hasta el máximo. Nunca hay dos tareas abiertas para el mismo slot; si la necesidad cambia, la tarea se actualiza sola.
- Cada tarjeta muestra **origen** (ubicación, lote y vencimiento, según FIFO/FEFO), **destino** y **cantidad**. *Reabastecer* hace el movimiento en un toque.
- Si no hay suficiente stock en otras ubicaciones o el destino no tiene capacidad libre, se mueve lo posible y la tarea queda como *Parcial*.

### Panel logístico
*Menú: Panel logístico* — stock total (libre/reservado), ocupación de posiciones, por vencer, vencidos, reabastecimientos y reposiciones pendientes, picking pendiente. Gráficos: ocupación por pasillo, stock por ubicación física (depósito y cada punto de venta), flujo de entradas y salidas de 14 días, y vencimientos por semana. Cada gráfico tiene **Ver tabla**. Se actualiza en vivo y cada 30 segundos.

---

## Ventas (POS)

### Caja
*Menú: POS · Requiere: `caja.operar` para abrir/cerrar*
- Cada punto de venta tiene una o más **cajas** con numeración propia (`PV01-C1-00000001`). Todo cobro pasa por una caja **abierta**.
- **Abrir:** indicá el efectivo inicial.
- **Cerrar (arqueo):** el sistema muestra lo cobrado por medio de pago y el **efectivo esperado** (inicial + cobros en efectivo − devoluciones). Ingresá lo contado y queda registrada la diferencia (sobrante o faltante).

### Vender
1. Tocá productos o escribí y presioná Enter (sirve con lector de códigos por SKU). Se ve el stock del punto de venta.
2. **Cliente:** buscalo por DNI, nombre, teléfono o email. Con el permiso **Venta rápida** podés cargar solo nombre y teléfono (cliente ocasional, solo contado).
3. **Condición:**
   - *Contado:* el pago debe cubrir el total. Si pagan de más en efectivo, se calcula el vuelto.
   - *Pago parcial:* el cliente paga una parte y el resto va a su cuenta corriente.
   - *Cuenta corriente:* todo a cuenta.
   Las dos últimas requieren un cliente registrado con **límite de crédito**, y no pueden superarlo.
4. Se pueden combinar medios de pago (efectivo + tarjeta…). El total, el neto y el **IVA por alícuota** los calcula el sistema, incluidos los descuentos por volumen del canal.
5. *Cobrar* → comprobante imprimible.

### Anular una venta
*Menú: Ventas → abrir la venta → Anular…*
- Total o **parcial** (indicando cantidades por producto). El motivo es obligatorio.
- **Solo el administrador** (permiso `ventas.anular`) anula directamente. Un cajero necesita un **código de autorización**:
  1. El cajero pide la anulación y el sistema le solicita el código.
  2. El administrador lo genera en *Códigos de autorización*: 6 dígitos, se muestra **una sola vez**.
  3. El código vence según *Configuración → Validez de códigos* y **se invalida al usarse**.
- **Efecto:** el stock vuelve al punto de venta. En una venta de contado se registra la **devolución en efectivo** en la caja; en una venta a cuenta se genera una **nota de crédito**.
- Todo queda en la auditoría de la venta: quién, cuándo, motivo y si se usó código.

### Clientes y cuenta corriente
*Menú: Clientes y cta. cte.*
- Alta con DNI/CUIT obligatorio. Para habilitar la cuenta corriente, definí un límite de crédito.
- Un cliente ocasional puede **registrarse** completando su DNI.
- **Cuenta:** movimientos (ventas, pagos, notas de crédito, ajustes) con el saldo acumulado.
- **Cobranza:** se registra en una caja abierta. No se puede cobrar más que el saldo.
- **Ajustes manuales:** solo el administrador, con motivo.

## Catálogo digital y revista
*Menú: Catálogo digital · Requiere: `catalogo.gestionar`*

### Configurar y publicar
- **Configuración:**
  - *Publicar catálogo* lo hace visible sin login en `https://<tu-dominio>/c/<dirección>`.
  - Definí título, subtítulo, el **canal** cuyos precios se muestran (minorista por defecto) y si se muestran precios y stock.
  - Para recibir pedidos, cargá el número de **WhatsApp** (con código de país) y el **email**.
- **Logo y banners:** los banners son de formato 3:1; el primero se usa en la portada de la revista.
- **Productos:** descripción breve, categoría, marca de **destacado** e imágenes (hasta 8; elegí la principal). Se aceptan JPG, PNG o WEBP de hasta 5 MB: el sistema las optimiza y les quita los metadatos (ubicación GPS, cámara, etc.).
- **Categorías:** orden con ▲▼, visibilidad, baja.

### Pedidos desde el catálogo
El visitante agrega productos al carrito (se conserva si cierra la página) y elige cómo enviarlo:
- **WhatsApp:** se abre WhatsApp con el pedido ya escrito, listo para enviar.
- **Email:** se envía al correo de pedidos si el servidor tiene SMTP configurado. Si no, se abre el correo del visitante con el texto armado.
- **Formulario:** queda registrado para que lo contacten.
- **Pedido interno:** los clientes B2B, desde su *Catálogo* con sesión iniciada, generan un pedido real con sus precios de canal.

Todo queda en **Pedidos recibidos**, con el detalle y un estado (Nuevo, Contactado, Convertido, Descartado).

### Revista
*Catálogo digital → Revista:* elegí portada, banner, destacados y categorías.
- **Ver versión web:** revista navegable con índice, ideal para compartir el enlace.
- **Descargar catálogo PDF:** A4, con las mismas fichas y los precios vigentes al momento de generarla.

## Cómo buscar

Todos los buscadores (stock, ubicaciones, punto de venta, ventas, clientes, transferencias, pedidos y catálogo) funcionan igual:

- Escriba las palabras **en cualquier orden** y solo el comienzo o una parte de cada una: `110 car bak` encuentra "BAKELITA CARBURADOR 110".
- Cada palabra empieza a filtrar desde **3 caracteres**: `bak c` todavía filtra solo por "bak".
- Se muestran los resultados que contienen **todas** las palabras, primero los más parecidos (coincidencia exacta, luego los que empiezan con lo escrito).
- No importan mayúsculas, acentos ni espacios de más. Los signos sueltos (`%`, `*`, `,`) se ignoran; en códigos se respetan guiones y puntos (`054-02`).

## Productos de cada punto de venta

Cada punto de venta trabaja solo con los productos que el depósito le asignó: son los únicos que sus usuarios ven en el stock, en la caja, al pedir mercadería y en los movimientos.

- **Asignar:** Puntos de venta → abrir el punto → pestaña *Sin asignar* → marcar productos → **Asignar seleccionados** (o **Asignar todos**). Requiere el permiso "Puntos de venta" (pos.manage).
- **Quitar:** pestaña *Asignados al PV* → marcar → **Quitar seleccionados**. Un producto con stock en el punto de venta no se puede quitar hasta que su stock sea 0.
- También queda asignado automáticamente cuando el depósito le envía una reposición de ese producto o cuando se le definen niveles mínimo/óptimo.
- Si un usuario del punto de venta intenta usar otro producto (por ejemplo, desde la API), se rechaza y queda registrado en la auditoría.

## Stock inicial del depósito (técnico)

`npm run stock:inicial -- --complejo "Nombre" --cantidad 100` deja cada producto activo con esa cantidad total en el depósito (lote `STOCK-INICIAL` en la ubicación `INI-01-01-01`). Se puede repetir sin duplicar; `--dry-run` simula y `--rollback` revierte solo ese lote. Cada cambio queda como movimiento de ajuste.

## Stock del depósito al armar un pedido

En **Nuevo pedido** cada producto muestra cuánto tiene el punto de venta, cuánto hay disponible para transferir en el depósito y un indicador: **Disponible**, **Stock bajo** (no alcanza a cubrir lo sugerido o el mínimo del punto de venta) o **Sin stock**. La cantidad **sugerida** se calcula con el mínimo y el óptimo definidos para el punto de venta, descontando lo que ya está en camino; **Usar sugeridos** la carga en todos los productos.

**Consultar stock depósito** abre el detalle: disponible, reservado para clientes, comprometido en pedidos de otros puntos de venta, disponible para transferencia, última fecha de ingreso al depósito y última reposición recibida. Es solo consulta: el stock del depósito no se puede modificar desde el punto de venta. Se actualiza solo cuando cambian las transferencias.

## Reingreso de mercadería al depósito

Desde **Transferencias / Pedidos → Reingresar mercadería**:

- **Por artículo:** elegir productos del stock del punto de venta, cantidad y motivo.
- **Por reposición recibida:** elegir una reposición o pedido ya recibido y devolver todo o una parte. Por ejemplo, de 20 unidades recibidas se vendieron 8: se pueden devolver hasta 12. No se puede devolver más de lo enviado ni más de lo que hay en el punto de venta.

Al confirmar, se descuenta del punto de venta y se suma al depósito en el mismo momento. La reposición pasa a **Parcialmente devuelto** o **Devuelto**; una ya cerrada sigue cerrada, pero se registra lo devuelto. Los motivos se configuran en la pestaña **Reingresos → Motivos de reingreso**. "Otro" pide una observación.

En el depósito, la mercadería vuelve al lote que se había enviado y entra en el slot dedicado del producto, o si no tiene, en la ubicación de donde salió. Si ninguna está habilitada, alguien del depósito debe hacer el reingreso indicando la ubicación.

La pestaña **Reingresos** muestra el historial con filtros por fecha, producto, punto de venta, usuario y modalidad.

## Proveedores: estado, teléfono y eliminación

- **Teléfono:** el prefijo **+549** es fijo; se escribe solo el código de área sin 0 y el número sin 15 (10 dígitos en total, por ejemplo 11 2345 6789).
- **Marcar como inactivo / Reactivar:** el proveedor deja de aparecer al registrar recepciones, pero sigue en el historial. Se puede reactivar cuando se quiera.
- **Eliminar definitivamente** (solo administradores): pide dos confirmaciones (aviso de operación irreversible y escribir la razón social). No se permite si el proveedor tiene recepciones registradas; en ese caso, márquelo como inactivo.

## Cargar un pedido o una reposición

1. Buscar el producto por nombre o código y elegirlo.
2. Indicar la cantidad y pulsar **Agregar** (o Enter).
3. Repetir. Si se agrega otra vez un producto que ya está en la grilla, se suma a su cantidad.

En la grilla se puede cambiar cada cantidad o quitar la fila, y se ven los totales. Nada se guarda hasta pulsar **Confirmar Pedido** o **Confirmar Reposición**.

El stock que se muestra es el **disponible del depósito**, que se actualiza en tiempo real. No se puede pedir más de ese disponible. El stock del punto de venta aparece como dato secundario. El buscador muestra **todos los productos con stock en el depósito**, aunque el punto de venta todavía no los tenga asignados: al confirmar el pedido quedan asignados a ese punto de venta, para poder recibirlos y venderlos.

## Cliente en los pedidos del punto de venta

Al crear un pedido en **Pedidos al depósito** se puede indicar, opcionalmente, para qué cliente es:

- **Cliente registrado** (opción por defecto): buscarlo por nombre, documento, teléfono o email y elegirlo.
- **Cliente manual:** escribir nombre y apellido (obligatorio) y, si se quiere, teléfono, documento y observaciones. Esos datos quedan solo en el pedido: no se crea un cliente en la base.

Mientras el pedido está en borrador o pendiente, en su detalle se puede **Cambiar** o **Agregar** el cliente: elegir otro registrado, pasar de registrado a manual o al revés, o quitarlo. El nombre del cliente se ve igual en el listado, el detalle y los documentos impresos, sea registrado o manual, y también se puede buscar por cliente.

## Productos: edición avanzada

Desde **Productos → Editar** (o **Nuevo producto**) se abre un editor con dos pestañas:

- **Datos y precios:** nombre, código, unidad, marca, categoría, descripción y observaciones.
  - Precios: **costo**, **IVA %**, **utilidad %** y **precio de venta** (final, con IVA).
  - El **precio sugerido** (costo × (1 + utilidad) × (1 + IVA)) es solo informativo: el precio de venta cambia únicamente si se edita o se pulsa *Usar sugerido*.
  - El precio se guarda en la lista vigente del canal minorista, que es la que usa el POS.
- **Imágenes:** una **principal** y hasta **3 adicionales**. Se puede agregar, reemplazar, eliminar, reordenar con las flechas o marcar como principal.
  - Al eliminar o reemplazar una imagen, el archivo se borra del servidor.
  - Las fotos se achican en el navegador antes de subirlas y el servidor las vuelve a procesar.

En un producto nuevo, primero se guardan los datos; después se habilita la pestaña de imágenes.

## Nuestros productos (punto de venta)

Catálogo con fotos de los productos asignados al punto de venta, con precio y stock del punto de venta.

- Búsqueda por nombre, código, marca o descripción, con palabras parciales y en cualquier orden.
- Filtros combinables: categoría, marca y estado (con stock, sin stock, bajo mínimo).
- **Ver detalle** abre la galería, que se recorre con flechas, miniaturas o deslizando en el celular, junto con la descripción, la marca y las observaciones.
- El depósito puede ver el catálogo de cada punto de venta desde **Puntos de venta → (punto) → Ver catálogo del PV**.

## Contraseñas
- **Cambiar la propia:** ícono de llave junto a tu nombre (abajo a la izquierda). Pide la contraseña actual.
- **Blanquear la de otro usuario** (permiso `usuarios.gestionar`): *Usuarios → Blanquear clave*. Comunicá la nueva por un canal seguro.
- **Política:** 8 caracteres o más, con letras y números, distinta del email. Queda auditado, sin registrar el valor.

## Auditoría
Toda alta, modificación, cambio de estado, ajuste, reubicación, cambio de configuración, de rol o de usuario queda registrado con usuario, fecha y hora, IP, valor anterior y valor nuevo. Los registros de auditoría **no pueden modificarse ni borrarse**: la base de datos lo impide.

## Bajas
Proveedores, ubicaciones y roles se dan de **baja lógica**: dejan de mostrarse, pero se conservan con todo su historial.

---
