#!/usr/bin/env node
// Chrome Web Store screenshots for CalloutAPI, generated from the real extension.
//
// Loads the extension from this checkout (run `npm run build` first) into a
// throwaway profile of an UNBRANDED Chromium (Google Chrome >= 137 refuses
// --load-extension), serves a fake coffee-shop demo site, drives five scenes
// over the DevTools Protocol and writes 1280x800 JPEGs (no alpha channel):
//
//   store-assets/screenshots/1-hero.jpg     light overlay, JSON response open
//   store-assets/screenshots/2-trigger.jpg  row hover highlights the button that fired it
//   store-assets/screenshots/3-errors.jpg   dark theme, 4xx/5xx filter, 422 body open
//   store-assets/screenshots/4-stream.jpg   live server-sent-event thread
//   store-assets/screenshots/5-popup.jpg    popup: allowlist-only activation
//
// Every value on screen comes from the fixture below: no real hosts, people,
// tokens or signed URLs. The demo host `shop.juniper.test` (reserved .test TLD)
// is mapped to the local fixture with --host-resolver-rules; nothing leaves
// the machine.
//
// Usage:  npm run build && node scripts/store-screenshots.mjs
// env:    SHOTS_BROWSER=chromium   SHOTS_OUT=store-assets/screenshots   SHOTS_HEADED=1

import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BROWSER = process.env.SHOTS_BROWSER || 'chromium';
const OUT = path.resolve(ROOT, process.env.SHOTS_OUT || 'store-assets/screenshots');
const HEADED = process.env.SHOTS_HEADED === '1';
const HOST = 'shop.juniper.test';
const W = 1280, H = 800, BAND = 80, PAGE_H = H - BAND;   // store size; caption band on top
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── Demo site ────────────────────────────────────────────────────────────────

const PRODUCTS = [
  { sku: 'sku-1001', name: 'Yirgacheffe Natural', origin: 'Ethiopia · Gedeo', notes: 'blueberry, jasmine', price: 18.5, color: '#c9733f', code: 'ETH' },
  { sku: 'sku-1002', name: 'Huila Pink Bourbon', origin: 'Colombia · Huila', notes: 'red apple, cocoa nib', price: 21.0, color: '#b84a5a', code: 'COL' },
  { sku: 'sku-1003', name: 'Nyeri AA', origin: 'Kenya · Nyeri', notes: 'blackcurrant, grapefruit', price: 22.0, color: '#3f6aa8', code: 'KEN' },
  { sku: 'sku-1004', name: 'Gayo Wet-Hulled', origin: 'Sumatra · Aceh', notes: 'cedar, dark chocolate', price: 16.0, color: '#4d6b43', code: 'SUM' },
];

// Product art: a drawn coffee bag per product (kraft pouch, crimped top, colour
// label, bean mark). Served by the demo server, so no stock photos and no
// external requests. <img> loads are not fetch/XHR, so they add no overlay rows.
const bagSvg = p => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 144" width="108" height="144">
  <defs><linearGradient id="k" x1="0" x2="1"><stop offset="0" stop-color="#c9a77c"/><stop offset=".5" stop-color="#dcc29b"/><stop offset="1" stop-color="#bf9b6d"/></linearGradient></defs>
  <rect width="108" height="144" fill="#f1ece2"/>
  <ellipse cx="54" cy="136" rx="38" ry="4" fill="#000" opacity=".12"/>
  <path d="M22 26 L86 26 L92 132 Q54 138 16 132 Z" fill="url(#k)"/>
  <path d="M20 14 h68 v14 h-68 z" fill="#b89064"/>
  <path d="M20 14 l4 4 4-4 4 4 4-4 4 4 4-4 4 4 4-4 4 4 4-4 4 4 4-4 4 4 4-4 4 4 4-4 4 4" fill="none" stroke="#9c774f" stroke-width="1.5"/>
  <rect x="27" y="52" width="54" height="58" rx="4" fill="${p.color}"/>
  <text x="54" y="72" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-weight="700" font-size="13" fill="#fff" letter-spacing="1">${p.code}</text>
  <g transform="translate(54 90) rotate(-28)"><ellipse rx="7" ry="10" fill="#3b2516"/><path d="M0 -9 Q-3 0 0 9" stroke="#c9a77c" stroke-width="1.6" fill="none"/></g>
  <text x="54" y="124" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="8" fill="#6b5033">250 g</text>
</svg>`;

const PAGE_HTML = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Juniper Roasters — Shop</title>
<style>
  *{box-sizing:border-box} body{margin:0;font:14px/1.45 "Noto Sans","DejaVu Sans",system-ui,sans-serif;color:#1d2430;background:#f6f4ef}
  nav{height:56px;display:flex;align-items:center;gap:28px;padding:0 28px;background:#fff;border-bottom:1px solid #e6e1d6}
  .logo{font-weight:700;font-size:17px;letter-spacing:.2px;color:#2f4a3a;display:flex;align-items:center;gap:8px}
  .logo i{width:22px;height:22px;border-radius:6px;background:#2f4a3a;display:inline-block}
  nav a{color:#5b6472;text-decoration:none;font-size:13px} nav a.on{color:#1d2430;font-weight:600}
  main{width:590px;padding:20px 28px}
  h1{font-size:22px;margin:0 0 2px} .sub{color:#6b7280;font-size:13px;margin:0 0 14px}
  .search{display:flex;gap:8px;margin-bottom:14px}
  .search input{flex:1;height:36px;border:1px solid #d9d3c5;border-radius:8px;padding:0 12px;font:inherit;background:#fff}
  button{font:inherit;cursor:pointer;border-radius:8px;border:1px solid #d9d3c5;background:#fff;height:34px;padding:0 12px}
  .btn-dark{background:#2f4a3a;color:#fff;border-color:#2f4a3a;font-weight:600}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
  .card{background:#fff;border:1px solid #e6e1d6;border-radius:12px;padding:12px;display:flex;gap:12px}
  .bag{width:54px;height:72px;border-radius:8px;flex:none;background:#f1ece2}
  .card h3{margin:0;font-size:14px} .card .o{color:#6b7280;font-size:12px} .card .n{color:#8a6a3b;font-size:12px}
  .row{display:flex;align-items:center;gap:6px;margin-top:8px} .price{font-weight:700;margin-right:auto}
  .cart{margin-top:14px;background:#fff;border:1px solid #e6e1d6;border-radius:12px;padding:12px 14px}
  .cart h2{font-size:14px;margin:0 0 8px} .line{display:flex;align-items:center;gap:8px;font-size:13px;padding:4px 0}
  .line span:first-child{margin-right:auto} .qty{width:30px;padding:0} .tot{display:flex;align-items:center;margin-top:8px;border-top:1px solid #eee;padding-top:10px}
  .tot b{margin-right:auto}
</style>
<nav><span class="logo"><i></i>Juniper Roasters</span><a class="on" href="#">Shop</a><a href="#">Subscriptions</a><a href="#">Brew guides</a><a href="#">Wholesale</a></nav>
<main>
  <h1>Single-origin coffee</h1>
  <p class="sub">Roasted Mondays, shipped Tuesdays.</p>
  <div class="search"><input id="q" value="ethiopia"><button id="btn-search" class="btn-dark">Search</button></div>
  <div class="grid">
    ${PRODUCTS.map((p, i) => `<div class="card"><img class="bag" src="/img/${p.sku}.svg" alt="${p.name} bag"><div style="flex:1;min-width:0">
      <h3>${p.name}</h3><div class="o">${p.origin}</div><div class="n">${p.notes}</div>
      <div class="row"><span class="price">$${p.price.toFixed(2)}</span><button id="save-${p.sku}" title="Save">♡</button><button id="add-${p.sku}" class="btn-dark">Add</button></div>
    </div></div>`).join('')}
  </div>
  <div class="cart"><h2>Your cart</h2>
    <div class="line"><span>Huila Pink Bourbon · 250 g</span><button id="qty-plus" class="qty">+</button><span>× 1</span><button id="remove-line">Remove</button></div>
    <div class="tot"><b>Subtotal $21.00</b><button id="btn-checkout" class="btn-dark">Checkout</button></div>
  </div>
</main>
<script src="/app.js"></script>`;

const APP_JS = `
const api = (url, opts = {}) => fetch(url, { headers: { 'content-type': 'application/json', 'x-client': 'juniper-web/4.2' }, ...opts }).catch(() => {});
const handlers = {
  'btn-search': () => api('/api/v2/products/search?q=' + encodeURIComponent(document.getElementById('q').value)),
  'btn-checkout': () => api('/api/v2/checkout', { method: 'POST', body: JSON.stringify({ cart_id: 'cart_7Q2M', payment_method: 'card_demo' }) }),
  'qty-plus': () => api('/api/v2/cart/items/ci_8812', { method: 'PATCH', body: JSON.stringify({ quantity: 2 }) }),
  'remove-line': () => api('/api/v2/cart/items/ci_8810', { method: 'DELETE' }),
};
async function addToCart(sku) {
  await api('/api/v2/cart/items', { method: 'POST', body: JSON.stringify({ sku, quantity: 1, grind: 'whole-bean' }) });
  await api('/api/v2/cart');
}
for (const b of document.querySelectorAll('button[id]')) {
  b.addEventListener('click', () => act(b.id, false));
}
// act(id): what a click does. The screenshot driver calls it after a synthetic
// mousedown (that is what the page hook keys attribution on) so that no page
// click reaches the overlay's click-away handler and collapses the panel.
window.act = (id, press = true) => {
  const el = document.getElementById(id);
  if (press) el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  if (handlers[id]) return handlers[id]();
  if (id.startsWith('add-')) return addToCart(id.slice(4));
  if (id.startsWith('save-')) return api('/api/v2/wishlist', { method: 'POST', body: JSON.stringify({ sku: id.slice(5) }) });
};
(async () => {
  const hooked = () => !/native code/.test(String(window.fetch));
  for (let i = 0; i < 60 && !hooked(); i++) await new Promise(r => setTimeout(r, 50));
  await api('/api/v2/session');
  await Promise.all([api('/api/v2/products?category=single-origin&limit=4'), api('/api/v2/cart')]);
  api('/api/v2/recommendations?for=cust_demo&limit=6');
  navigator.sendBeacon('/api/v2/events', JSON.stringify({ type: 'page_view', path: '/shop' }));
  api('/api/v2/inventory/sku-1042');
  window.__stream = new EventSource('/api/v2/orders/stream');
  for (const t of ['order.created', 'order.paid', 'order.roasting', 'order.shipped']) window.__stream.addEventListener(t, () => {});
  window.__loaded = true;
})();
`;

const json = (res, code, body, delay = 0) => setTimeout(() => {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-request-id': 'req_' + Math.random().toString(36).slice(2, 10) });
  res.end(body === undefined ? '' : JSON.stringify(body, null, 0));
}, delay);

const product = p => ({
  sku: p.sku, name: p.name, origin: p.origin, tasting_notes: p.notes.split(', '),
  price: { amount: Math.round(p.price * 100), currency: 'USD' }, weight_g: 250, in_stock: true,
  image: `/img/${p.sku}.svg`,
});
const CART = {
  cart_id: 'cart_7Q2M', customer: { id: 'cust_demo', email: 'demo@example.com' },
  items: [{ id: 'ci_8812', sku: 'sku-1002', name: 'Huila Pink Bourbon', quantity: 1, unit_price: 2100 }],
  subtotal: 2100, currency: 'USD',
};
const ORDER_EVENTS = [
  ['order.created', 'ord_51A9', 'Nyeri AA ×2'], ['order.paid', 'ord_51A9', '$44.00'], ['order.created', 'ord_51B0', 'Yirgacheffe ×1'],
  ['order.roasting', 'ord_51A3', 'batch R-1207'], ['order.paid', 'ord_51B0', '$18.50'], ['order.shipped', 'ord_5198', 'UPS 1Z…4471'],
  ['order.created', 'ord_51B4', 'Gayo ×3'], ['order.paid', 'ord_51B4', '$48.00'], ['order.roasting', 'ord_51A9', 'batch R-1208'],
  ['order.shipped', 'ord_51A3', 'UPS 1Z…4502'],
];

function startServer() {
  const shots = new Map();   // id -> { caption, png, popup? } for the composer page
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    if (p === '/') { res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); return res.end(PAGE_HTML); }
    if (p === '/app.js') { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); return res.end(APP_JS); }
    const img = p.match(/^\/img\/(sku-\d+)\.svg$/);
    if (img) {
      const prod = PRODUCTS.find(x => x.sku === img[1]);
      if (prod) { res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=3600' }); return res.end(bagSvg(prod)); }
    }
    if (p === '/__compose') return compose(res, shots.get(u.searchParams.get('id')));
    if (p === '/api/v2/session') return json(res, 200, { authenticated: true, customer: { id: 'cust_demo', name: 'Demo Customer', tier: 'subscriber' }, flags: { new_checkout: true } }, 40);
    if (p === '/api/v2/products') return json(res, 200, { data: PRODUCTS.map(product), page: { limit: 4, next_cursor: 'cur_04' } }, 120);
    if (p === '/api/v2/products/search') return json(res, 200, { query: u.searchParams.get('q'), total: 1, data: [product(PRODUCTS[0])] }, 90);
    if (p === '/api/v2/cart') return json(res, 200, CART, 60);
    if (p === '/api/v2/recommendations') return json(res, 200, { data: [PRODUCTS[2], PRODUCTS[3]].map(product), model: 'similar-taste-v3' }, 1150);
    if (p === '/api/v2/inventory/sku-1042') return json(res, 404, { error: { code: 'sku_not_found', message: 'No inventory record for sku-1042' } }, 50);
    if (p === '/api/v2/events') return json(res, 204, undefined, 20);
    if (p === '/api/v2/wishlist') return json(res, 200, { saved: true, count: 3 }, 70);
    if (p === '/api/v2/cart/items' && req.method === 'POST') return json(res, 201, { id: 'ci_8813', added: true, cart_id: 'cart_7Q2M' }, 110);
    if (p === '/api/v2/cart/items/ci_8812') return json(res, 200, { id: 'ci_8812', quantity: 2, line_total: 4200 }, 80);
    if (p === '/api/v2/cart/items/ci_8810') return json(res, 500, { error: { code: 'internal', message: 'cart service unavailable', trace_id: 'tr_demo_6c1f' } }, 240);
    if (p === '/api/v2/checkout') return json(res, 422, {
      error: { code: 'validation_failed', message: 'Checkout could not be completed' },
      fields: [{ field: 'shipping_address.postal_code', issue: 'required' }, { field: 'shipping_method', issue: 'not_available_for_region' }],
    }, 180);
    if (p === '/api/v2/orders/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      let i = 0;
      const t = setInterval(() => {
        if (i >= ORDER_EVENTS.length) { res.write(': keep-alive\n\n'); return; }
        const [type, id, detail] = ORDER_EVENTS[i++];
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, order_id: id, detail, at: `2026-12-31T09:${String(14 + i).padStart(2, '0')}:00Z` })}\n\n`);
      }, 250);
      req.on('close', () => clearInterval(t));
      return;
    }
    res.writeHead(404); res.end('not found');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, shots, port: server.address().port })));
}

// The 1280x800 frame: a caption band over the 1280x720 page capture, 1:1 (no
// scaling, so the overlay text stays as sharp as it is on screen).
function compose(res, shot) {
  if (!shot) { res.writeHead(404); return res.end(); }
  const popup = shot.popup
    ? `<img class="popup" src="data:image/png;base64,${shot.popup}">` : '';
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
  res.end(`<!doctype html><meta charset="utf-8"><style>
    *{box-sizing:border-box} html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#0e1116}
    .band{height:${BAND}px;display:flex;align-items:center;gap:16px;padding:0 32px;color:#eef2f7;font:600 27px/1.2 "Noto Sans","DejaVu Sans",system-ui,sans-serif;
      background:linear-gradient(90deg,#0e1116 0%,#141b2b 60%,#1b1838 100%);border-bottom:1px solid #232c37}
    .mark{width:38px;height:38px;border-radius:9px;background:linear-gradient(135deg,#5b8cff,#8a5bff);color:#0a0c0f;display:grid;place-items:center;font:800 20px/1 "DejaVu Sans Mono",monospace;flex:none}
    .cap{flex:1} .cap em{font-style:normal;color:#8fb0ff}
    .brand{font:500 15px/1 "DejaVu Sans Mono",monospace;color:#8a97a6;letter-spacing:.5px}
    .page{display:block;width:${W}px;height:${PAGE_H}px}
    .stage{position:relative}
    .dim{position:absolute;inset:0;background:rgba(10,12,15,.28)}
    .popup{position:absolute;top:14px;right:44px;border-radius:10px;box-shadow:0 18px 50px rgba(0,0,0,.45),0 0 0 1px rgba(0,0,0,.25)}
  </style>
  <div class="band"><div class="mark">C</div><div class="cap">${shot.caption}</div><div class="brand">CalloutAPI</div></div>
  <div class="stage"><img class="page" src="data:image/png;base64,${shot.png}">${popup ? '<div class="dim"></div>' + popup : ''}</div>`);
}

// ── Browser + CDP (same approach as e2e/run.mjs) ────────────────────────────

class CDP {
  constructor(url) { this.ws = new WebSocket(url); this.seq = 0; this.pending = new Map(); }
  open() {
    return new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error('CDP websocket error'));
      this.ws.onmessage = ev => {
        const msg = JSON.parse(ev.data);
        const p = msg.id && this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        msg.error ? p.reject(new Error(`${p.method}: ${msg.error.message}`)) : p.resolve(msg.result);
      };
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
  }
  close() { try { this.ws.close(); } catch {} }
}

async function launchBrowser(profile, port) {
  const cdpPort = 9800 + Math.floor(Math.random() * 150);
  const args = [
    ...(HEADED ? [] : ['--headless=new']),
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--force-device-scale-factor=1',
    `--window-size=${W},${H}`, `--host-resolver-rules=MAP ${HOST}:80 127.0.0.1:${port}`,
    `--user-data-dir=${profile}`, `--remote-debugging-port=${cdpPort}`,
    `--load-extension=${ROOT}`, `--disable-extensions-except=${ROOT}`, 'about:blank',
  ];
  const proc = spawn(BROWSER, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = ''; proc.stderr.on('data', d => { stderr += d; });
  let version = null;
  for (let i = 0; i < 120 && !version; i++) {
    try { version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json(); } catch { await sleep(250); }
  }
  if (!version) { proc.kill('SIGKILL'); throw new Error(`browser did not expose CDP\n${stderr.slice(-1500)}`); }
  const cdp = new CDP(version.webSocketDebuggerUrl);
  await cdp.open();
  return { proc, cdp, version: version.Browser };
}

async function findExtensionId(cdp) {
  for (let i = 0; i < 40; i++) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const sw = targetInfos.find(t => t.type === 'service_worker' && t.url.includes('/dist/background.js'));
    if (sw) return new URL(sw.url).host;
    await sleep(250);
  }
  throw new Error('extension service worker never appeared — is this an unbranded Chromium, and was `npm run build` run?');
}

async function openTab(cdp, url, { background = false, width = W, height = PAGE_H } = {}) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', background });
  const { sessionId: session } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Runtime.enable', {}, session);
  await cdp.send('Page.enable', {}, session);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, session);
  await cdp.send('Page.navigate', { url }, session);
  return { targetId, session };
}

async function evaluate(cdp, session, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session);
  if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r.result.value;
}

async function waitFor(cdp, session, expression, { timeout = 10000, label = expression } = {}) {
  const t0 = Date.now();
  for (;;) {
    let v; try { v = await evaluate(cdp, session, expression); } catch { v = null; }
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`timeout waiting for ${label}`);
    await sleep(100);
  }
}

const click = (cdp, s, sel) => evaluate(cdp, s, `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);

async function hover(cdp, s, sel) {
  const box = await evaluate(cdp, s, `(() => { const r = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return r && { x: r.left + r.width * 0.35, y: r.top + r.height / 2 }; })()`);
  if (!box) throw new Error(`nothing to hover at ${sel}`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y }, s);
}

// The row (in #ov-list) whose path contains `fragment`, newest first.
const rowSel = async (cdp, s, fragment, method) => {
  const id = await waitFor(cdp, s, `(() => {
    for (const r of document.querySelectorAll('#ov-list .ov-row')) {
      if (r.querySelector('.ov-url-path')?.textContent.includes(${JSON.stringify(fragment)})
          && (!${JSON.stringify(method || '')} || r.querySelector('.ov-c-method')?.textContent.trim() === ${JSON.stringify(method || '')})) return r.dataset.id;
    }
    return null;
  })()`, { label: `row ${method || ''} ${fragment}` });
  return `#ov-list .ov-row[data-id="${id}"]`;
};

async function capture(cdp, session, params = {}) {
  await cdp.send('Target.activateTarget', { targetId: params.targetId }).catch(() => {});
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, ...params.shot }, session);
  return data;
}

// ── Scenes ───────────────────────────────────────────────────────────────────

const PANEL = { left: 612, top: 10, width: 656, height: PAGE_H - 20 };

async function main() {
  const profile = mkdtempSync(path.join(tmpdir(), 'callout-shots-'));
  const { server, shots, port } = await startServer();
  let browser;
  try {
    browser = await launchBrowser(profile, port);
    const { cdp } = browser;
    console.log(`browser: ${browser.version}   demo: http://${HOST} → 127.0.0.1:${port}`);
    const extId = await findExtensionId(cdp);
    const ext = await openTab(cdp, `chrome-extension://${extId}/popup.html`, { background: true });
    await waitFor(cdp, ext.session, `typeof chrome?.storage?.local?.set === 'function'`, { label: 'extension page' });
    const seed = obj => evaluate(cdp, ext.session, `chrome.storage.local.set(${JSON.stringify(obj)})`);
    await seed({ ovAllowedHosts: [HOST], ovFontSize: 'l', ovFontFamily: 'mono', ovPanelGeom: PANEL, ovDockState: 'panel', ovVisible: true, ovView: 'log' });

    // One fresh tab per scene: the panel builds from the seeded settings and the
    // tab's preserved log starts empty.
    async function scene(theme) {
      await seed({ ovTheme: theme });
      const tab = await openTab(cdp, `http://${HOST}/`);
      await cdp.send('Target.activateTarget', { targetId: tab.targetId });
      await waitFor(cdp, tab.session, `window.__loaded === true && !!document.querySelector('#ov-panel #ov-list') && [...document.images].every(i => i.complete && i.naturalWidth)`, { label: 'demo page + overlay' });
      await waitFor(cdp, tab.session, `!document.querySelector('#ov-list .ov-c-status.s-pending')`, { label: 'load requests settled' }).catch(() => {});
      return tab;
    }
    const act = async (tab, id) => { await evaluate(cdp, tab.session, `window.act(${JSON.stringify(id)})`); await sleep(260); };
    const settle = tab => sleep(1400).then(() => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: PAGE_H - 5 }, tab.session));
    const save = (id, caption, png, popup) => shots.set(id, { caption, png, popup });
    // Float badges live 6 s; shots that are not about them wait them out so
    // none is left half-hidden behind the panel.
    const noBadges = tab => waitFor(cdp, tab.session, `!document.querySelector('.ov-float-badge')`, { timeout: 9000, label: 'badges expired' });

    // 1 — hero: a busy log in the light theme, the product list response open.
    let tab = await scene('light');
    await act(tab, 'btn-search');
    await act(tab, 'add-sku-1003');
    await act(tab, 'save-sku-1001');
    await settle(tab);
    await noBadges(tab);
    await click(cdp, tab.session, await rowSel(cdp, tab.session, '/api/v2/products?category'));
    await sleep(600);
    save('1-hero', 'Every API call, <em>right on the page</em> — no DevTools', await capture(cdp, tab.session, tab));
    await cdp.send('Target.closeTarget', { targetId: tab.targetId });

    // 2 — trigger linking: fresh clicks leave float badges on their buttons;
    // hovering the POST row outlines the button that sent it.
    tab = await scene('light');
    await settle(tab);
    await act(tab, 'add-sku-1001');   // left column: the badge's list opens rightwards, clear of the panel
    await sleep(500);
    await click(cdp, tab.session, '.ov-float-badge .ov-fb-circle');   // open its request list
    await hover(cdp, tab.session, await rowSel(cdp, tab.session, '/api/v2/cart/items', 'POST'));
    await sleep(500);
    save('2-trigger', 'See <em>which button</em> fired which request', await capture(cdp, tab.session, tab));
    await cdp.send('Target.closeTarget', { targetId: tab.targetId });

    // 3 — errors: dark theme, 4xx + 5xx chips, the 422 validation body open.
    tab = await scene('dark');
    await act(tab, 'add-sku-1004');
    await act(tab, 'btn-checkout');
    await act(tab, 'remove-line');
    await settle(tab);
    await click(cdp, tab.session, '.ov-chip[data-s="4xx"]');
    await click(cdp, tab.session, '.ov-chip[data-s="5xx"]');
    await noBadges(tab);
    await click(cdp, tab.session, await rowSel(cdp, tab.session, '/api/v2/checkout'));
    await sleep(600);
    save('3-errors', 'Spot failures fast — <em>filter</em> by status, method or regex', await capture(cdp, tab.session, tab));
    await cdp.send('Target.closeTarget', { targetId: tab.targetId });
    await seed({ ovFilters: { status: [], methods: [], initiators: [] } });

    // 4 — streams: the live order feed (EventSource) with its message thread.
    tab = await scene('dark');
    await sleep(2600);   // let the feed deliver its events
    await click(cdp, tab.session, await rowSel(cdp, tab.session, '/api/v2/orders/stream'));
    await sleep(700);
    save('4-stream', '<em>WebSocket</em> and <em>server-sent event</em> threads, live', await capture(cdp, tab.session, tab));
    await cdp.send('Target.closeTarget', { targetId: tab.targetId });

    // 5 — popup: the page with the overlay minimised to its pill, and the real
    // popup.html rendered for that tab (it resolves the active tab itself).
    tab = await scene('light');
    await act(tab, 'add-sku-1001');
    await settle(tab);
    await click(cdp, tab.session, '#ov-collapse');
    await waitFor(cdp, tab.session, `!!document.querySelector('#ov-pill')`, { label: 'pill' });
    await sleep(400);
    const pagePng = await capture(cdp, tab.session, tab);
    await cdp.send('Target.activateTarget', { targetId: tab.targetId });
    const pop = await openTab(cdp, `chrome-extension://${extId}/popup.html`, { background: true, width: 340, height: 700 });
    await waitFor(cdp, pop.session, `document.getElementById('status-badge')?.textContent.trim() !== 'inactive' && document.getElementById('ext-version')?.textContent.startsWith('v')`, { label: 'popup sees the active tab' });
    await sleep(500);
    const ph = await evaluate(cdp, pop.session, `Math.ceil(document.body.getBoundingClientRect().height)`);
    const popPng = await capture(cdp, pop.session, { shot: { clip: { x: 0, y: 0, width: 340, height: Math.min(ph, PAGE_H - 28), scale: 1 } } });
    save('5-popup', 'Off everywhere until <em>you</em> allow a site', pagePng, popPng);
    await cdp.send('Target.closeTarget', { targetId: pop.targetId });
    await cdp.send('Target.closeTarget', { targetId: tab.targetId });

    // Compose each 1280x800 JPEG on a host that is NOT allowlisted (127.0.0.1),
    // so the overlay never draws over the frame.
    mkdirSync(OUT, { recursive: true });
    const comp = await openTab(cdp, 'about:blank', { width: W, height: H });
    for (const id of shots.keys()) {
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/__compose?id=${id}` }, comp.session);
      // Match on the URL too: the previous frame is also "complete", and a check
      // that lands before this navigation commits would capture it instead.
      await waitFor(cdp, comp.session, `new URLSearchParams(location.search).get('id') === ${JSON.stringify(id)} && document.readyState === 'complete' && [...document.images].every(i => i.complete && i.naturalWidth)`, { label: `compose ${id}` });
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 92, clip: { x: 0, y: 0, width: W, height: H, scale: 1 } }, comp.session);
      const file = path.join(OUT, `${id}.jpg`);
      writeFileSync(file, Buffer.from(data, 'base64'));
      console.log(`wrote ${path.relative(ROOT, file)}`);
    }
  } finally {
    if (browser) {
      browser.cdp.close();
      browser.proc.kill('SIGTERM');
      await new Promise(r => { const t = setTimeout(r, 4000); browser.proc.on('exit', () => { clearTimeout(t); r(); }); });
      if (browser.proc.exitCode === null) browser.proc.kill('SIGKILL');
    }
    rmSync(profile, { recursive: true, force: true });
    server.close();
  }
}

main().catch(e => { console.error('screenshots failed:', e); process.exitCode = 1; });
