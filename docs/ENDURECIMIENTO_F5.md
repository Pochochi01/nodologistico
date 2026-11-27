# F5 — Endurecimiento: rendimiento, concurrencia y seguridad

Fecha: 2026-11-20 · Estado del plan v3: **F0–F5 completas** · Suite e2e: **37/37** · `npm audit`: **0 vulnerabilidades** (server y client)

---

## 1. Rendimiento con volumen

Reproducible con `npm run bench` (usa una base aparte, `depositos_bench`; no toca la de trabajo).
**Volumen:** 2.016 productos · 10.196 ubicaciones · 100.032 lotes · 100.034 filas lote×ubicación · 100.076 movimientos · 6.000 filas de stock en PV. Las mediciones son p95 sobre 15 corridas, contra los endpoints HTTP reales, en una PC de desarrollo con Windows y MySQL 9.7 local.

| Endpoint | Antes | Después | Qué se hizo |
|---|---:|---:|---|
| Picking FEFO / despacho (crear+preparar+despachar) | 20 ms | 18 ms | Ya usaba índices (`EXPLAIN` sin table scans) |
| Venta POS | 9 ms | 10 ms | — |
| Stock de un producto | 4 ms | 5 ms | — |
| Catálogo POS | 44 ms | 28 ms | Precio vigente con una sola consulta (window function) en vez de una subconsulta por producto |
| Búsqueda de stock `?q=` | 665 ms | 439 ms | Nombre "contiene"; SKU, lote y ubicación "empieza con" (usan índices); índice `ix_batch_lote` (migración 008) |
| Catálogo público | 592 ms | **6 ms** en caché, ~450 ms al recalcular | Precio en una consulta + disponible acotado al complejo + micro-caché de 30 s |
| Revista PDF | 482 ms | **13 ms** en caché | Usa los mismos datos cacheados |
| Dashboard de depósito | 466 ms | **4 ms** en caché | Micro-caché de 10 s |
| Dashboard logístico | 781 ms | **3 ms** en caché, ~700 ms al recalcular | Micro-caché de 10 s |
| Catálogo B2B (`/catalog`) | 537 ms | 538 ms | Siempre en vivo (ver §1.2) |
| Sugerencias de reposición a PV | 514 ms | 594 ms | Siempre en vivo; respuesta de 681 KB (ver §1.2) |

### 1.1 Micro-caché (`services/cache.js`)
- Solo para **lecturas agregadas**: catálogo público, revista y dashboards. **Nunca** para operaciones transaccionales: stock al vender o despachar, precio al cotizar, validaciones.
- Se **invalida** ante cualquier evento del complejo (pedido, transferencia, venta, tarea de reabastecimiento) y ante escrituras que no emiten evento: recepción, ajuste, ubicaciones, precios, productos, configuración y catálogo. La prueba *F5 caché* verifica que un despacho y un ajuste se reflejan al instante.
- Si llegan varios pedidos a la vez para la misma clave, se resuelven con una sola consulta (deduplicación). `CACHE_TTL_MS=0` la desactiva.
- Con varias instancias de la API, reemplazarla por Redis, igual que el bus de eventos.

### 1.2 Límites conocidos y remedio recomendado
- Con 100 mil lotes activos, recalcular el disponible de **todo** un complejo cuesta ~400 ms. Es inherente a calcularlo en vivo: `EXPLAIN ANALYZE` muestra que el plan usa índices y visita solo las ~100 mil filas del complejo.
- Si el volumen crece un orden de magnitud, el siguiente paso es una **tabla de disponible por producto mantenida por `services/stock.js`** (único punto que modifica stock, así que es viable), con una tarea nocturna que la verifique contra los lotes.
- Las **sugerencias** devuelven todas las filas bajo mínimo (6.000 en el benchmark sintético). Si un complejo real llega a ese orden, conviene paginarlas por punto de venta.

## 2. Concurrencia (pruebas *F5 concurrencia*)

| Escenario | Resultado verificado |
|---|---|
| 8 ventas simultáneas por las 3 últimas unidades de un PV | Exactamente 3 OK, 5 rechazadas con 409, stock final 0, numeración sin duplicados |
| El mismo código de autorización en dos anulaciones simultáneas | Una 200 y una 403: el código es de un solo uso aun en carrera |
| Dos despachos preparados compiten por el mismo stock del depósito | Una 200 y una 409; ninguna ubicación queda negativa ni con reservado mayor al físico |

**Mecanismos:**
- Bloqueo de filas (`FOR UPDATE`) en orden determinístico (por producto) para evitar deadlocks.
- Segunda barrera en cada `UPDATE … WHERE cantidad - reservada >= ?`.
- Restricciones `CHECK` de stock ≥ 0 en la base.
- Los deadlocks o esperas de bloqueo se traducen en 409 "reintente" y quedan en el log.

## 3. Revisión de seguridad

### 3.1 Hallazgos corregidos en F5

| Hallazgo | Riesgo | Corrección |
|---|---|---|
| **sharp 0.33** con CVE en libvips, libheif y librsvg | **Alto**: decodifica imágenes subidas por usuarios | sharp 0.35.5 (server y client) |
| nodemailer 6 (inyección SMTP, dominio no deseado) | Medio (no se pasa entrada de usuario al envelope) | nodemailer 10 |
| vite 5 (path traversal en el servidor de desarrollo) | Bajo (solo desarrollo) | vite 6.4 |
| react-router-dom 6 (open redirect con `\`) | Bajo (los enlaces son constantes) | react-router-dom 7.18 (API compatible) |
| El JWT de SSE (`?token=`) podía quedar en el log de errores | Medio | Se redacta como `token=[REDACTADO]`. Prueba con *mutation check*: sin la redacción, la prueba falla |
| No existía cambio ni blanqueo de contraseña | Funcional y de seguridad | `POST /auth/password` (exige la actual) y `POST /users/:id/password` (administrador), auditados **sin el valor** y con rate limit |
| Política de contraseña débil (solo largo ≥ 8) | Medio | 8–128 caracteres, letras y números, distinta del email; bcrypt costo 12 (los hashes previos siguen validando) |
| `LIMIT` interpolado aceptaba decimales (error 500) | Bajo | Entero acotado |
| Nombre de columna interpolado en transferencias | Bajo (venía de una constante) | Lista blanca explícita |

**Revisión de inyección SQL:** se auditaron todas las interpolaciones `${…}` en SQL. Todas son constantes del servidor (fragmentos, `ORDER BY` de la política, nombres de columna fijos) o condicionales que agregan solo `?`. Los valores de usuario van siempre como parámetros.

### 3.2 Controles existentes, verificados por la suite
- **Aislamiento entre complejos:** cada consulta se filtra por `complex_id` y los IDs recibidos se validan con `assertOwned`.
- **Permisos:** RBAC configurable con efecto inmediato; un usuario desactivado pierde el acceso en el siguiente request.
- **Auditoría inmutable:** triggers en la base impiden modificarla o borrarla.
- **Imágenes:** se re-codifican y pierden los metadatos; nombre aleatorio; el contenido falso con MIME de imagen se rechaza.
- **Endpoints públicos:** solo para catálogos publicados, sin costos ni campos internos, con rate limit y campo trampa anti-bots.
- **Códigos de autorización:** solo se guarda el hash, un solo uso, vencimiento; 10 intentos cada 15 minutos.
- **Errores 500:** mensaje genérico hacia afuera y detalle completo en el log JSON.

### 3.3 Recomendaciones pendientes (no implementadas, por orden de prioridad)
1. **No usar `root` en producción:** crear los usuarios con [`server/db/create_app_users.sql`](../server/db/create_app_users.sql) (uno para la aplicación, solo DML, y otro para migraciones).
2. **HTTPS obligatorio** detrás de un proxy (nginx/Caddy), con HSTS. Ajustar `trust proxy` según la topología.
3. **CSP** en el servidor que sirva el frontend compilado. Las únicas fuentes externas son Google Fonts.
4. Token en `localStorage`: un XSS podría leerlo. Mejora: cookie `httpOnly` + `SameSite` y, para SSE, un ticket de un solo uso en vez del JWT en la URL.
5. 2FA para Administrador General y Supervisor.
6. Respaldos automáticos de la base **y** de `server/uploads/`, con prueba periódica de restauración.

## 4. Checklist de despliegue a producción
- [ ] `.env` de producción: `JWT_SECRET` aleatorio de 48+ bytes, usuario `nodo_app` (no root), `CLIENT_ORIGIN` con el dominio real, SMTP si se usarán pedidos por email.
- [ ] `npm ci --omit=dev` en `server/`; `npm ci && npm run build` en `client/` (servir `client/dist` como estáticos).
- [ ] Migrar con el usuario `nodo_migrator`: `npm run db:migrate` (**nunca** `--reset`).
- [ ] Proxy inverso: `/api` y `/uploads` → API (puerto 4000); el resto → `client/dist` con *fallback* a `index.html` (rutas de la SPA, incluidas `/c/:slug`).
- [ ] HTTPS + HSTS + CSP; `client_max_body_size` ≥ 6 MB (subida de imágenes).
- [ ] Para SSE: desactivar el buffering del proxy (`proxy_buffering off` en `/api/events/stream`).
- [ ] Persistencia y respaldo de `server/uploads/` y `server/logs/` (rotación).
- [ ] Una sola instancia de la API, o Redis para el bus de eventos y la caché si se escala horizontalmente.
- [ ] Ejecutar `npm run test:e2e` contra un *staging* con la base recién migrada.
