// Responsive audit: every menu screen of several users at 8 widths, measuring REAL horizontal overflow in headless Chrome.
// Usage: node overflow-audit.mjs <outDir> [shots]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = process.argv[2]; const SHOTS = process.argv[3] === 'shots';
mkdirSync(OUT, { recursive: true });
const API = 'http://127.0.0.1:4000/api';
const APP = 'http://localhost:5173';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const WIDTHS = (process.env.W || '320,360,375,390,414,768,1024,1440').split(',').map(Number);
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const login = async (email) => (await (await fetch(API + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'Demo1234!' }) })).json()).token;
const me = async (t) => (await fetch(API + '/auth/me', { headers: { authorization: `Bearer ${t}` } })).json();

const USERS = { admin: 'admin.norte@demo.com', deposito: 'operario.norte@demo.com', pv: 'pv1.norte@demo.com' };
const already = await fetch('http://127.0.0.1:9334/json/version').then(() => true).catch(() => false);
const chrome = already ? null : spawn(CHROME, ['--headless=new', '--remote-debugging-port=9334', `--user-data-dir=${join(OUT, '..', 'chrome-prof-ov')}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let ver; for (let i = 0; i < 150 && !ver; i++) { await sleep(200); ver = await fetch('http://127.0.0.1:9334/json/version').then((r) => r.json()).catch(() => null); }
const tab = await fetch('http://127.0.0.1:9334/json/new?about:blank', { method: 'PUT' }).then((r) => r.json());
const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await Promise.race([send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true }), sleep(10000).then(() => null)]); return r?.result?.result?.value ?? { page: -1, out: ['TIMEOUT'], inner: [] }; };
const vp = (w) => send('Emulation.setDeviceMetricsOverride', { width: w, height: w < 800 ? 800 : 900, deviceScaleFactor: 1, mobile: w < 800 });

// Overflow probe: page-level horizontal scroll + elements sticking out of the viewport (outside a scroll container),
// + inner horizontal scrollers (tables in .table-wrap) that force a sideways swipe on the phone.
const PROBE = `
  await new Promise((r) => setTimeout(r, 50));
  if (document.querySelector('vite-error-overlay')) return { page: -1, out: ['VITE ERROR OVERLAY'], inner: [] };
  if (!document.querySelector('main, [role=main], #root > *')) return { page: -1, out: ['EMPTY PAGE'], inner: [] };
  const W = document.documentElement.clientWidth;
  const page = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - W;
  const desc = (el) => (el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).slice(0, 3).join('.') : '')).slice(0, 90);
  const scrollsX = (el) => { const s = getComputedStyle(el); return /(auto|scroll|hidden|clip)/.test(s.overflowX); };
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (!r.width || r.right <= W + 1) continue;
    let p = el.parentElement, clipped = false;
    while (p && p !== document.body) { if (scrollsX(p) && p.getBoundingClientRect().right <= W + 1) { clipped = true; break; } p = p.parentElement; }
    if (clipped) continue;
    if (getComputedStyle(el).position === 'fixed' && r.left >= W) continue; // off-canvas drawers
    out.push(desc(el) + ' +' + Math.round(r.right - W));
  }
  const inner = [...document.querySelectorAll('*')].filter((el) => scrollsX(el) && el.scrollWidth > el.clientWidth + 2 && el.offsetParent && el.getBoundingClientRect().height > 40
    && getComputedStyle(el).overflowX !== 'hidden' && getComputedStyle(el).overflowX !== 'clip').map((el) => desc(el) + ' ' + el.scrollWidth + '/' + el.clientWidth);
  return { page, out: [...new Set(out)].slice(0, 6), inner: inner.slice(0, 4) };`;

const report = [];
for (const [who, email] of Object.entries(USERS).filter(([k]) => !process.env.WHO || k === process.env.WHO)) {
  const token = await login(email);
  const m = await me(token);
  const paths = m.modulos.map((x) => x.to).filter((p) => !ONLY || ONLY.some((o) => p.includes(o)));
  await vp(1440);
  await send('Page.navigate', { url: APP + '/login' }); await sleep(1200);
  await ev(`localStorage.setItem('nl_token', ${JSON.stringify(token)}); return 1;`);
  await send('Page.navigate', { url: APP + paths[0] }); await sleep(5000);
  for (const w of WIDTHS) {
    await vp(w); await sleep(300);
    for (const p of paths) {
      await ev(`history.pushState({}, '', ${JSON.stringify(p)}); dispatchEvent(new PopStateEvent('popstate')); return 1;`);
      await sleep(1400);
      let r = (await ev(PROBE)) || { page: -1, out: ['TIMEOUT'], inner: [] };
      if (r.page !== 0 || r.out.length) { await sleep(1500); r = (await ev(PROBE)) || r; }
      const bad = r.page > 1 || r.page < 0 || r.out.length;
      report.push({ who, w, path: p, ...r });
      if (bad || (w < 768 && r.inner.length)) console.log(`${bad ? 'OVERFLOW' : 'inner   '} ${who.padEnd(8)} ${String(w).padStart(4)} ${p.padEnd(34)} page+${r.page} ${r.out.join(' | ')} ${w < 768 ? r.inner.join(' | ') : ''}`);
      if (SHOTS && [360, 1440].includes(w)) {
        const r2 = await send('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(OUT, `${who}${p.replace(/\//g, '_')}-${w}.png`), Buffer.from(r2.result.data, 'base64'));
      }
    }
  }
}
writeFileSync(join(OUT, 'overflow-report.json'), JSON.stringify(report, null, 1));
const pageBad = report.filter((r) => r.page > 1 || r.page < 0 || r.out.length);
const innerMobile = report.filter((r) => r.w < 768 && r.inner.length);
console.log(`\nchecks: ${report.length} · page overflow: ${pageBad.length} · inner horizontal scrollers on phones: ${innerMobile.length}`);
ws.close(); chrome?.kill();
process.exit(0);
