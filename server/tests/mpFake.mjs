// Local fake of the Mercado Pago API for the e2e tests (MP_API_BASE / MP_AUTH_BASE point here): no real account,
// no real money. It answers the same shapes as the official endpoints used by services/mercadopago.js.
import http from 'node:http';

export function startMpFake() {
  const state = { payments: new Map(), preferences: [], tokens: [], refreshCount: 0 };
  const send = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const tokens = (n) => ({ access_token: `APP_USR-fake-access-${n}`, token_type: 'bearer', expires_in: 15552000, scope: 'read write offline_access',
    user_id: 999001, refresh_token: `TG-fake-refresh-${n}`, public_key: 'APP_USR-fake-public-key', live_mode: false });
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      const url = new URL(req.url, 'http://x');
      if (req.method === 'POST' && url.pathname === '/oauth/token') {
        state.tokens.push(body);
        if (body.grant_type === 'authorization_code') return body.code === 'good-code' ? send(res, 200, tokens(1)) : send(res, 400, { error: 'invalid_grant', message: 'invalid code' });
        if (body.grant_type === 'refresh_token') {
          if (state.revoked) return send(res, 400, { error: 'invalid_grant', message: 'revoked' });
          state.refreshCount++;
          return send(res, 200, tokens(state.refreshCount + 1));
        }
        return send(res, 400, { error: 'unsupported_grant_type' });
      }
      const auth = req.headers.authorization || '';
      if (!auth.startsWith('Bearer APP_USR-fake-access')) return send(res, 401, { message: 'invalid access token' });
      if (req.method === 'POST' && url.pathname === '/checkout/preferences') {
        const id = `pref-${state.preferences.length + 1}`;
        state.preferences.push({ id, body, token: auth });
        return send(res, 201, { id, init_point: `https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=${id}`, collector_id: 999001 });
      }
      const m = url.pathname.match(/^\/v1\/payments\/(\d+)$/);
      if (req.method === 'GET' && m) {
        const p = state.payments.get(m[1]);
        return p ? send(res, 200, p) : send(res, 404, { message: 'Payment not found.', status: 404, error: 'not_found' });
      }
      send(res, 404, { message: 'not found' });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ state, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}
