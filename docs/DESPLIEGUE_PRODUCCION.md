# Despliegue en producción — NodoLogistico (www.nodologistico.net)

Ubuntu Server · Nginx · PM2 · MySQL. HTTPS posterior con `certbot --nginx`.

## Arquitectura detectada

| Pieza | Detalle (evidencia) |
|---|---|
| Frontend | React 18 + Vite, compilado a `client/dist` (`client/package.json`). Rutas con React Router: es una SPA y necesita *fallback* a `index.html`. |
| Llamadas a la API | Relativas: `baseURL: import.meta.env.VITE_API_URL \|\| '/api'` (`client/src/services/api.js:16`). Las imágenes se piden como `/uploads/...`. |
| Backend | Node + Express (`server/src/index.js`). Carga `.env` con dotenv (`index.js:1`). Rutas bajo `/api`, salud en `/api/health`. |
| Tiempo real | **Server-Sent Events**, no WebSockets: `GET /api/events/stream` y `/api/orders/stream`, que envían `: ping` cada 25 s (`controllers/orders.controller.js:182-195`). El token viaja en `?token=` (`client/src/services/api.js:51-58`). |
| Estado en memoria | Bus de eventos SSE (`services/events.js`), límites de pedidos por IP (`routes/index.js:40-41`) y micro-caché (`services/cache.js`). Por eso hay que correr **una sola instancia** de PM2. |
| Archivos subidos | multer en memoria + sharp, guardados en disco en `PRODUCT_IMAGE_PATH/<complex_id>/` (`config/uploads.js`, `services/media.js`), servidos por Express en `/uploads` (`index.js`). Imágenes de hasta 20 MB configurables y CSV de hasta 5 MB (`services/productImport.js:18`). |
| Base de datos | MySQL con `mysql2` (`config/db.js`). Migraciones con `npm run db:migrate` (`db/migrate.js`). Usuarios de mínimo privilegio en `db/create_app_users.sql`. |
| PWA / notificaciones | No hay: sin *service worker*, manifiesto ni Notification API. |
| Proxy | `app.set('trust proxy', 'loopback')` (`index.js`): con Nginx en 127.0.0.1, `req.ip` es la IP real del cliente (auditoría y límites por IP). |

## Variables encontradas

| Variable | Evidencia | Uso |
|---|---|---|
| `NODE_ENV` | `server/src/index.js:10` | `production` activa los controles de arranque. |
| `HOST` | `server/src/index.js:49` | Interfaz donde escucha la API (por defecto `127.0.0.1`). |
| `PORT` | `server/src/index.js:48` · `db/scripts/seed-reingresos.js:13` | Puerto interno de la API. |
| `CLIENT_ORIGIN` | `server/src/index.js:19,35` | Orígenes permitidos por CORS (separados por coma). |
| `DB_HOST` `DB_PORT` `DB_USER` `DB_PASSWORD` `DB_NAME` | `server/src/config/db.js:5-9` · `db/migrate.js:16-23` · `config/uploads.js:16` | Conexión a MySQL. `DB_NAME` también define la carpeta de imágenes por defecto. |
| `JWT_SECRET` | `server/src/index.js:11,18` · `middleware/auth.js:15,26` · `services/pos.js:202` | Firma de sesiones y de códigos de autorización. |
| `JWT_EXPIRES_IN` | `server/src/middleware/auth.js:16` | Duración de la sesión. |
| `PRODUCT_IMAGE_PATH` | `server/src/config/uploads.js:15` | Carpeta raíz de imágenes. |
| `MAX_UPLOAD_SIZE` | `server/src/services/media.js:28` | MB por imagen (1–20). |
| `MAX_IMAGES_PER_PRODUCT` | `server/src/services/media.js:30` | Imágenes por producto (principal + adicionales). |
| `BCRYPT_COST` | `server/src/utils/passwords.js:5` | Costo de bcrypt. |
| `CACHE_TTL_MS` | `server/src/services/cache.js:9` | Duración de la micro-caché (0 la desactiva). |
| `PUBLIC_ORDER_LIMIT` | `server/src/routes/index.js:40` | Pedidos públicos por IP cada 10 minutos. |
| `PUBLIC_PDF_LIMIT` | `server/src/routes/index.js:41` | Descargas de la revista PDF por IP por minuto. |
| `SMTP_HOST` `SMTP_PORT` `SMTP_SECURE` `SMTP_USER` `SMTP_PASS` `SMTP_FROM` | `server/src/services/mailer.js:10-28` | Correo para pedidos del catálogo (opcional). |
| `VITE_API_URL` (frontend, en el build) | `client/src/services/api.js:16,53` | Base de la API. **No definirla**, así queda `/api` relativo. |
| `TEST_PORT` | `server/tests/e2e.test.mjs` | Solo para pruebas. |

## Variables obligatorias
`NODE_ENV=production`, `PORT`, `CLIENT_ORIGIN`, `DB_HOST`, `DB_PORT`, `DB_USER` (que no sea root), `DB_PASSWORD`, `DB_NAME`, `JWT_SECRET` (aleatoria, de 48 caracteres o más).

En producción, la API **no arranca** si falta `CLIENT_ORIGIN`, si `JWT_SECRET` es débil o contiene "cambia/CAMBIAR", o si `DB_USER` es `root`.

**Muy recomendable:** `PRODUCT_IMAGE_PATH` con una ruta absoluta fuera del código. Sin ella, las imágenes van a `server/uploads` solo si la base se llama `depositos_distribucion`; con cualquier otro nombre van a `server/uploads-<DB_NAME>`.

## Variables opcionales (valor por defecto)
`HOST` (127.0.0.1), `JWT_EXPIRES_IN` (8h), `MAX_UPLOAD_SIZE` (5), `MAX_IMAGES_PER_PRODUCT` (4), `BCRYPT_COST` (12), `CACHE_TTL_MS`, `PUBLIC_ORDER_LIMIT` (8), `PUBLIC_PDF_LIMIT` (10), `SMTP_*` (sin `SMTP_HOST` el correo queda desactivado), `VITE_API_URL` (vacía).

## Valores de ejemplo
Ver `server/.env.production`: `HOST=127.0.0.1`, `PORT=4000`, `CLIENT_ORIGIN=https://www.nodologistico.net`, `DB_HOST=127.0.0.1`, `DB_USER=nodo_app`, `PRODUCT_IMAGE_PATH=/var/lib/nodologistico/uploads`.

## Valores que deben completarse manualmente
- `DB_PASSWORD`: la clave de `nodo_app` creada con `db/create_app_users.sql`.
- `JWT_SECRET`: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`.
- `SMTP_*`: solo si se usará el correo, con los datos de la casilla en Hostinger.

## Configuración Nginx
Archivo listo: `deploy/nginx/nodologistico.net.conf`. Incluye:
- `nodologistico.net` → `www`;
- la SPA con *fallback*;
- `/api` con *proxy* y 300 s de espera (importación CSV);
- SSE sin *buffer* ni gzip y con el token fuera del log;
- `/uploads` servido por la API;
- caché inmutable para `/assets`;
- gzip;
- *headers* de seguridad con una CSP ajustada a lo que usa el frontend (Google Fonts, `blob:` para las vistas previas);
- logs separados;
- `client_max_body_size 21m`.

No tiene bloques SSL: `certbot --nginx` los agrega a los dos *server blocks*.

## Comandos de despliegue (Ubuntu, VPS Hostinger)

```bash
# 1. Sistema (Node 22 LTS, Nginx, MySQL, PM2)
sudo apt update && sudo apt install -y nginx mysql-server git
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
sudo npm i -g pm2
sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable   # el 4000 y el 3306 NO se abren

# 2. Código
sudo mkdir -p /var/www/nodologistico /var/lib/nodologistico/uploads
sudo chown -R $USER:$USER /var/www/nodologistico /var/lib/nodologistico
git clone <repo> /var/www/nodologistico      # o subir los archivos con rsync/scp
cd /var/www/nodologistico

# 3. Base de datos (como administrador de MySQL)
sudo mysql -e "CREATE DATABASE depositos_distribucion CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
sudo mysql < server/db/create_app_users.sql       # antes, editar las claves del archivo
#   Si se migra la base de desarrollo:  mysqldump --routines --triggers depositos_distribucion > dump.sql  (en origen)
#   y luego:  sudo mysql depositos_distribucion < dump.sql   (en el VPS)

# 4. Backend
scp server/.env.production usuario@vps:/var/www/nodologistico/server/.env   # desde tu PC; completar los CAMBIAR
cd server && npm ci --omit=dev
DB_USER=nodo_migrator DB_PASSWORD='<clave-migrator>' npm run db:migrate
cd ..

# 5. Frontend (sin VITE_API_URL: usa /api relativo)
cd client && npm ci && npm run build && cd ..

# 6. PM2 (una instancia) + arranque con el sistema
pm2 start deploy/ecosystem.config.cjs --env production
pm2 save && pm2 startup systemd -u $USER --hp $HOME      # ejecutar la línea que imprime

# 7. Nginx
sudo cp deploy/nginx/nodologistico.net.conf /etc/nginx/sites-available/nodologistico.net
sudo ln -s /etc/nginx/sites-available/nodologistico.net /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
sudo chmod o+x /var/www /var/www/nodologistico /var/www/nodologistico/client   # Nginx (www-data) lee client/dist

# 8. Comprobaciones (deben funcionar ANTES del certificado)
curl -I  http://nodologistico.net                 # 301 → https://www.nodologistico.net/
curl -s  http://www.nodologistico.net/api/health  # {"ok":true}
curl -I  http://www.nodologistico.net/app/productos   # 200 (fallback SPA)

# 9. HTTPS (con el DNS de ambos nombres apuntando al VPS)
sudo certbot --nginx -d www.nodologistico.net -d nodologistico.net --redirect
```

**Actualizaciones posteriores:**
```bash
cd /var/www/nodologistico && git pull
cd server && npm ci --omit=dev && DB_USER=nodo_migrator DB_PASSWORD='…' npm run db:migrate && cd ..
cd client && npm ci && npm run build && cd ..
pm2 reload nodologistico-api
```

## Riesgos y recomendaciones
- **Una sola instancia de PM2** (`exec_mode: fork`). Para escalar horizontalmente habría que pasar el bus SSE y los límites por IP a Redis.
- **Imágenes:** `PRODUCT_IMAGE_PATH` fuera del código y con respaldo; `npm run db:reset` **nunca** en producción.
- **Respaldos:** `mysqldump` diario + copia de `/var/lib/nodologistico/uploads` (en Hostinger, sumar los snapshots del VPS).
- **Logs:** `server/logs` crece un archivo por día; instalar `pm2 install pm2-logrotate` y configurar logrotate (ya lo trae Nginx).
- **MySQL** escuchando solo en local (`bind-address = 127.0.0.1`, el valor por defecto en Ubuntu).
- **HSTS** ya está en la configuración y toma efecto al activar HTTPS. Si en el futuro se quiere `preload`, agregarlo recién después de validar HTTPS en ambos dominios.
- **Google Fonts** es la única dependencia externa del frontend; si se descargan las fuentes al proyecto, la CSP puede quedar en `'self'`.

## Codificación de caracteres (UTF-8)

Todo el sistema es UTF-8 de punta a punta: archivos fuente UTF-8 sin BOM, base `utf8mb4` / `utf8mb4_unicode_ci`,
conexiones de la API y del migrador con `charset: utf8mb4_unicode_ci`, JSON con `charset=utf-8` y Nginx con `charset utf-8`.

Si en producción aparecen textos como `pol├¡tica` (en vez de `política`), los datos se dañaron al **copiar la base
pasando por la consola de Windows** (redirección `>` de PowerShell/cmd: la página de códigos 437 reinterpreta UTF-8).
No es un problema del código. Para repararlo en el VPS:

```bash
mysqldump --single-transaction --default-character-set=utf8mb4 --result-file=respaldo_pre_encoding.sql depositos_distribucion
cd /var/www/nodologistico/server
npm run db:fix-encoding                                   # simulación: lista lo que corregiría
npm run db:fix-encoding -- --aplicar                      # corrige (transacción)
npm run db:fix-encoding -- --aplicar --incluir-inmutables # también auditoría/revisiones (recrea los triggers)
```

Para copiar la base entre equipos usar siempre `--result-file` (nunca `>` en Windows) y `--default-character-set=utf8mb4`.

## Diagnóstico de permisos

`npm run rbac:audit` (en cada entorno) muestra migraciones pendientes, permisos que el código usa y faltan en la base,
permisos huérfanos, textos dañados y el menú que obtiene cada rol. Si local y producción difieren, casi siempre hay
migraciones pendientes: `npm run db:migrate`.
