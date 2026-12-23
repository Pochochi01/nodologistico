import 'dotenv/config';
import fs from 'node:fs';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import routes from './routes/index.js';
import { errorHandler } from './utils/http.js';
import { pool } from './config/db.js';
import { UPLOAD_ROOT } from './services/media.js';
import { startSubscriptionJob, stopSubscriptionJob } from './services/subscriptions.js';

const isProd = process.env.NODE_ENV === 'production';
if (!process.env.JWT_SECRET) {
  console.error('Falta JWT_SECRET en .env');
  process.exit(1);
}
// Production: refuse to start with insecure configuration (template secret, short secret, root user)
if (isProd) {
  const problems = [];
  if (process.env.JWT_SECRET.length < 48 || /cambia|CAMBIAR/i.test(process.env.JWT_SECRET)) problems.push('JWT_SECRET debe ser aleatorio y de 48+ caracteres');
  if (!process.env.CLIENT_ORIGIN) problems.push('CLIENT_ORIGIN es obligatorio (p. ej. https://www.nodologistico.net)');
  if ((process.env.DB_USER || 'root') === 'root') problems.push('DB_USER no debe ser root (ver db/create_app_users.sql)');
  if (problems.length) {
    console.error(['Configuración de producción inválida:', ...problems.map((p) => ` - ${p}`)].join('\n'));
    process.exit(1);
  }
}

// Images folder: it must exist and be writable by the process user (VPS: chown to the PM2 user). Without this,
// uploads fail with a 500 and the static route answers 404 for every image.
try {
  fs.mkdirSync(UPLOAD_ROOT, { recursive: true });
  fs.accessSync(UPLOAD_ROOT, fs.constants.R_OK | fs.constants.W_OK);
  console.log(`Imágenes: ${UPLOAD_ROOT}`);
} catch (e) {
  console.error(`La carpeta de imágenes no es accesible (${UPLOAD_ROOT}): ${e.code || e.message}. Revise PRODUCT_IMAGE_PATH y permisos.`);
  if (isProd) process.exit(1);
}

const app = express();
// Confía en el proxy local (Vite / reverse proxy) para que req.ip refleje la IP real en la auditoría
app.set('trust proxy', 'loopback');
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
// Imágenes re-codificadas por el servidor (nombres aleatorios, inmutables): caché larga, sin listado de directorios
app.use('/uploads', express.static(UPLOAD_ROOT, { maxAge: '30d', immutable: true, index: false, dotfiles: 'deny', fallthrough: false }));
// In production the frontend and the API share the origin (Nginx); CORS only matters for other allowed origins.
// CLIENT_ORIGIN accepts several, separated by commas.
const origins = (process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',').map((o) => o.trim()).filter(Boolean);
// exposedHeaders: readable by the client when it is on another allowed origin (permissions fingerprint, file names of downloads)
app.use(cors({ origin: origins.length === 1 ? origins[0] : origins, exposedHeaders: ['X-Perm-Version', 'Content-Disposition'] }));
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', async (_req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true });
});
app.use('/api', routes);
app.use((_req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));
app.use(errorHandler);

// Production: listen ONLY on loopback (127.0.0.1) behind Nginx. HOST=0.0.0.0 only if needed (e.g. a container).
const port = Number(process.env.PORT || 4000);
const host = process.env.HOST || '127.0.0.1';
const server = app.listen(port, host, () => {
  console.log(`API escuchando en http://${host}:${port}/api`);
  process.send?.('ready'); // PM2 wait_ready: marks the process as available once it really listens
  startSubscriptionJob(); // hourly subscription due-date control (GET_LOCK: one instance at a time)
});
// Graceful shutdown (PM2 reload/stop, systemd): stops accepting connections, closes SSE and the DB pool
let closing = false;
const shutdown = (signal) => {
  if (closing) return;
  closing = true;
  stopSubscriptionJob();
  console.log(`${signal}: cerrando API…`);
  server.close(() => pool.end().finally(() => process.exit(0)));
  server.closeAllConnections?.(); // the SSE are long-lived connections: without this, close() would wait for them
  setTimeout(() => process.exit(1), 10000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`El puerto ${port} ya está en uso: otra instancia de la API (u otro programa) lo ocupa.`);
    console.error(`Cerrala o cambiá PORT en server/.env. Para ver el proceso: netstat -ano | findstr :${port}`);
  } else {
    console.error(err);
  }
  process.exit(1);
});
