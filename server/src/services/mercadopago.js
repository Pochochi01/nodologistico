import crypto from 'node:crypto';
import { pool } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { logEvent } from '../utils/logger.js';

/**
 * Mercado Pago: OAuth (the platform owner links the account that RECEIVES the subscription payments), Checkout Pro
 * preferences (payment link of a period) and payment lookup (reconciliation). Official docs used (Argentina):
 *   OAuth:        https://www.mercadopago.com.ar/developers/es/docs/security/oauth/creation
 *   /oauth/token: https://www.mercadopago.com.ar/developers/es/reference/oauth/_oauth_token/post
 *   Renewal:      https://www.mercadopago.com.ar/developers/es/docs/security/oauth/renewal  (180 days, refresh once)
 *   Preferences:  https://www.mercadopago.com.ar/developers/es/reference/preferences/_checkout_preferences/post
 *   Payment:      https://www.mercadopago.com.ar/developers/es/reference/payments/_payments_id/get
 *   Webhooks:     https://www.mercadopago.com.ar/developers/es/docs/your-integrations/notifications/webhooks
 *
 * Security: tokens encrypted at rest (AES-256-GCM, key MP_TOKEN_KEY), never sent to the browser nor logged; the
 * OAuth state is random, single use and expires in 10 minutes (CSRF); optional PKCE (MP_PKCE=1, enable it in the app).
 * A notification is never trusted: the payment is always read again from the API with our token.
 *
 * .env: MP_CLIENT_ID, MP_CLIENT_SECRET, MP_REDIRECT_URI (exactly as configured in the Mercado Pago app),
 *       MP_TOKEN_KEY (32 bytes, hex or base64), MP_WEBHOOK_SECRET (optional, from "Webhooks → Configurar notificación"),
 *       PUBLIC_BASE_URL (https://… used for notification_url / back_urls), MP_PKCE (1 = send code_challenge).
 * MP_API_BASE / MP_AUTH_BASE only to point the tests to a local fake (default: the official hosts).
 */
const API = () => process.env.MP_API_BASE || 'https://api.mercadopago.com';
const AUTH = () => process.env.MP_AUTH_BASE || 'https://auth.mercadopago.com';
const REFRESH_BEFORE_DAYS = 15;

export const mpConfigured = () => Boolean(process.env.MP_CLIENT_ID && process.env.MP_CLIENT_SECRET && process.env.MP_REDIRECT_URI);

// ---------------------------------------------------------------- token encryption
function key() {
  const raw = process.env.MP_TOKEN_KEY;
  if (raw) {
    const k = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
    if (k.length !== 32) throw new Error('MP_TOKEN_KEY debe tener 32 bytes (64 hex o base64)');
    return k;
  }
  if (process.env.NODE_ENV === 'production') throw new HttpError(500, 'Falta MP_TOKEN_KEY en el servidor');
  return crypto.createHash('sha256').update(`mp-tokens:${process.env.JWT_SECRET}`).digest(); // development only
}
export function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}
export function decrypt(blob) {
  const [v, iv, tag, data] = String(blob).split(':');
  if (v !== 'v1') throw new Error('Formato de token cifrado desconocido');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}
/** "APP_USR-…abcd": enough to recognise a credential, never the whole one. */
export const mask = (s) => (s ? `${String(s).slice(0, 8)}…${String(s).slice(-4)}` : null);

// ---------------------------------------------------------------- HTTP
async function mpFetch(url, { method = 'GET', token, body } = {}) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(method === 'POST' ? { 'X-Idempotency-Key': crypto.randomUUID() } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new HttpError(res.status === 401 || res.status === 403 ? 502 : 502, `Mercado Pago respondió ${res.status}: ${data.message || data.error || 'error'}`);
    e.mpStatus = res.status; e.mpError = data.error || data.code || null;
    throw e;
  }
  return data;
}

// ---------------------------------------------------------------- OAuth
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Creates a single-use state (+ PKCE verifier) for the user and returns the authorization URL. */
export async function startOAuth(userId) {
  if (!mpConfigured()) throw new HttpError(503, 'Mercado Pago no está configurado en el servidor (MP_CLIENT_ID, MP_CLIENT_SECRET, MP_REDIRECT_URI)');
  const state = crypto.randomBytes(32).toString('hex');
  const verifier = b64url(crypto.randomBytes(48)); // 64 chars (43–128)
  await pool.query('DELETE FROM mp_oauth_states WHERE expires_at < NOW() OR user_id = ?', [userId]);
  await pool.query('INSERT INTO mp_oauth_states (state, user_id, code_verifier, expires_at) VALUES (?,?,?, NOW() + INTERVAL 10 MINUTE)', [state, userId, verifier]);
  const q = new URLSearchParams({ client_id: process.env.MP_CLIENT_ID, response_type: 'code', platform_id: 'mp', state, redirect_uri: process.env.MP_REDIRECT_URI });
  if (process.env.MP_PKCE === '1') {
    q.set('code_challenge', b64url(crypto.createHash('sha256').update(verifier).digest()));
    q.set('code_challenge_method', 'S256');
  }
  return `${AUTH()}/authorization?${q}`;
}

/** Callback: validates and consumes the state, exchanges the code and stores the account (encrypted). */
export async function finishOAuth(state, code) {
  if (!/^[0-9a-f]{64}$/.test(String(state || ''))) throw new HttpError(400, 'Solicitud de vinculación inválida');
  const conn = await pool.getConnection();
  let row;
  try {
    [[row]] = await conn.query('SELECT * FROM mp_oauth_states WHERE state = ? AND expires_at >= NOW()', [state]);
    await conn.query('DELETE FROM mp_oauth_states WHERE state = ?', [state]); // single use, even if it fails later
  } finally { conn.release(); }
  if (!row) throw new HttpError(400, 'La vinculación expiró o ya fue usada: iníciela de nuevo');
  if (!code) throw new HttpError(400, 'Mercado Pago no devolvió la autorización');
  const body = { client_id: process.env.MP_CLIENT_ID, client_secret: process.env.MP_CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: process.env.MP_REDIRECT_URI };
  if (process.env.MP_PKCE === '1') body.code_verifier = row.code_verifier;
  const t = await mpFetch(`${API()}/oauth/token`, { method: 'POST', body });
  await saveTokens(t, row.user_id);
  return { userId: row.user_id, mpUserId: String(t.user_id) };
}

async function saveTokens(t, userId) {
  if (!t.access_token || !t.user_id) throw new HttpError(502, 'Respuesta de Mercado Pago sin credenciales');
  const expires = t.expires_in ? new Date(Date.now() + Number(t.expires_in) * 1000) : null;
  await pool.query(
    `INSERT INTO mp_accounts (id, mp_user_id, access_token_enc, refresh_token_enc, public_key, scope, live_mode, expires_at, estado, ultimo_error, linked_by, linked_at, refreshed_at)
     VALUES (1,?,?,?,?,?,?,?, 'CONECTADA', NULL, ?, CURRENT_TIMESTAMP, NULL)
     ON DUPLICATE KEY UPDATE mp_user_id = VALUES(mp_user_id), access_token_enc = VALUES(access_token_enc), refresh_token_enc = VALUES(refresh_token_enc),
       public_key = VALUES(public_key), scope = VALUES(scope), live_mode = VALUES(live_mode), expires_at = VALUES(expires_at),
       estado = 'CONECTADA', ultimo_error = NULL, linked_by = COALESCE(VALUES(linked_by), linked_by),
       linked_at = IF(VALUES(linked_by) IS NULL, linked_at, CURRENT_TIMESTAMP), refreshed_at = IF(VALUES(linked_by) IS NULL, CURRENT_TIMESTAMP, NULL)`,
    [String(t.user_id), encrypt(t.access_token), t.refresh_token ? encrypt(t.refresh_token) : null, t.public_key || null, t.scope || null,
      t.live_mode ? 1 : 0, expires, userId ?? null]);
}

/** Renews the token (each refresh_token is single use: a new one is stored). invalid_grant → REVOCADA. */
export async function refreshToken() {
  const [[acc]] = await pool.query('SELECT * FROM mp_accounts WHERE id = 1');
  if (!acc) throw new HttpError(409, 'No hay una cuenta de Mercado Pago vinculada');
  if (!acc.refresh_token_enc) throw new HttpError(409, 'La autorización no incluye renovación (offline_access): vuelva a vincular la cuenta');
  try {
    const t = await mpFetch(`${API()}/oauth/token`, { method: 'POST', body: {
      client_id: process.env.MP_CLIENT_ID, client_secret: process.env.MP_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: decrypt(acc.refresh_token_enc) } });
    await saveTokens(t, null);
    logEvent('info', 'Mercado Pago: token renovado', { mp_user_id: acc.mp_user_id });
  } catch (e) {
    const revoked = e.mpError === 'invalid_grant';
    await pool.query('UPDATE mp_accounts SET estado = ?, ultimo_error = ? WHERE id = 1', [revoked ? 'REVOCADA' : 'ERROR', String(e.message).slice(0, 300)]);
    logEvent('warn', 'Mercado Pago: no se pudo renovar el token', { revocada: revoked, error: e.message });
    throw e;
  }
}

/** Access token of the receiving account (renewed automatically when it is about to expire). */
export async function accessToken() {
  const [[acc]] = await pool.query('SELECT * FROM mp_accounts WHERE id = 1');
  if (!acc) throw new HttpError(409, 'El administrador general todavía no vinculó Mercado Pago');
  if (acc.estado === 'REVOCADA') throw new HttpError(409, 'La autorización de Mercado Pago fue revocada: vuelva a vincular la cuenta');
  if (acc.expires_at && new Date(acc.expires_at).getTime() - Date.now() < REFRESH_BEFORE_DAYS * 864e5 && acc.refresh_token_enc) {
    await refreshToken();
    return accessToken();
  }
  return decrypt(acc.access_token_enc);
}

/** Link state for the dashboard: never the tokens. */
export async function accountStatus() {
  const [[acc]] = await pool.query(
    `SELECT a.mp_user_id, a.public_key, a.scope, a.live_mode, a.expires_at, a.estado, a.ultimo_error, a.linked_at, a.refreshed_at, u.nombre AS vinculada_por
       FROM mp_accounts a LEFT JOIN users u ON u.id = a.linked_by WHERE a.id = 1`);
  return {
    configurado: mpConfigured(),
    redirect_uri: process.env.MP_REDIRECT_URI || null,
    notification_url: notificationUrl(),
    firma_webhook: Boolean(process.env.MP_WEBHOOK_SECRET),
    cuenta: acc ? { ...acc, public_key: mask(acc.public_key), live_mode: Boolean(acc.live_mode), renovable: acc.scope ? /offline_access/.test(acc.scope) : null } : null,
  };
}

/** Unlink: the tokens are deleted here (Mercado Pago has no documented revoke endpoint; the seller can also revoke
 *  the app from their account). */
export async function unlink() {
  const [r] = await pool.query('DELETE FROM mp_accounts WHERE id = 1');
  return r.affectedRows > 0;
}

// ---------------------------------------------------------------- payments
const base = () => String(process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
export const notificationUrl = () => (base() ? `${base()}/api/public/mercadopago/webhook` : null);

/** Checkout Pro preference for one period. notification_url / back_urls only when PUBLIC_BASE_URL is https. */
export async function createPreference({ title, amount, currency, externalReference, expiresAt }) {
  const token = await accessToken();
  const https = base().startsWith('https://');
  const body = {
    items: [{ id: externalReference, title, quantity: 1, unit_price: Number(amount), currency_id: currency }],
    external_reference: externalReference,
    ...(https ? {
      notification_url: notificationUrl(),
      back_urls: { success: `${base()}/app/mi-suscripcion?pago=ok`, pending: `${base()}/app/mi-suscripcion?pago=pendiente`, failure: `${base()}/app/mi-suscripcion?pago=error` },
      auto_return: 'approved',
    } : {}),
    ...(expiresAt ? { expires: true, expiration_date_to: expiresAt } : {}),
  };
  const p = await mpFetch(`${API()}/checkout/preferences`, { method: 'POST', token, body });
  return { preference_id: p.id, init_point: p.init_point };
}

export async function getPayment(id) {
  if (!/^\d{1,30}$/.test(String(id))) throw new HttpError(400, 'Id de pago inválido');
  return mpFetch(`${API()}/v1/payments/${id}`, { token: await accessToken() });
}

/**
 * x-signature validation ("ts=…,v1=…", HMAC with the secret of the app's webhook configuration). The official pages
 * fetched did not spell the manifest template; this uses the one of Mercado Pago's own SDK examples
 * (id:<data.id>;request-id:<x-request-id>;ts:<ts>; HMAC-SHA256 hex) — CONFIRM WITH TEST NOTIFICATIONS. Either way the
 * payment is re-read from the API, so a forged notification cannot register anything.
 * Returns true / false, or null when no secret is configured.
 */
export function verifySignature(headers, dataId) {
  const secret = process.env.MP_WEBHOOK_SECRET;
  if (!secret) return null;
  const parts = Object.fromEntries(String(headers['x-signature'] || '').split(',').map((p) => p.trim().split('=')));
  if (!parts.ts || !parts.v1) return false;
  let manifest = '';
  if (dataId) manifest += `id:${String(dataId).toLowerCase()};`;
  if (headers['x-request-id']) manifest += `request-id:${headers['x-request-id']};`;
  manifest += `ts:${parts.ts};`;
  const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  const a = Buffer.from(expected); const b = Buffer.from(String(parts.v1));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Mercado Pago payment status → our payment state. */
export const MP_STATUS = {
  approved: 'APROBADO', authorized: 'PENDIENTE', pending: 'PENDIENTE', in_process: 'PENDIENTE', in_mediation: 'EN_MEDIACION',
  rejected: 'RECHAZADO', cancelled: 'CANCELADO', refunded: 'DEVUELTO', charged_back: 'CONTRACARGO',
};
