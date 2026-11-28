// King Sushi server: static site + /api/state + /api/login (TiDB) + PWA assets
import http from 'node:http';
import fs from 'node:fs';
import zlib from 'node:zlib';
import mysql from 'mysql2/promise';

const PORT = process.env.PORT || 3000;
const ADMIN = process.env.ADMIN_PASSWORD || '';

// ---- icon: black disc, gold ring, gold K (drawn in code, no image files) ----
function crcTable() { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; }
const CT = crcTable();
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = CT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
const segDist = (px, py, ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay; let t = ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy); t = Math.max(0, Math.min(1, t)); return Math.hypot(px - ax - t * dx, py - ay - t * dy); };
function makeIcon(s) {
  const raw = Buffer.alloc((s * 4 + 1) * s);
  const gold = [0xed, 0xb9, 0x4b];
  const half = 0.035 * s;
  for (let y = 0; y < s; y++) {
    raw[y * (s * 4 + 1)] = 0;
    for (let x = 0; x < s; x++) {
      const cx = x + 0.5, cy = y + 0.5, r = Math.hypot(cx - s / 2, cy - s / 2);
      let g = false;
      if (r > 0.36 * s && r < 0.42 * s) g = true;
      if (!g) {
        const d = Math.min(
          segDist(cx, cy, 0.38 * s, 0.3 * s, 0.38 * s, 0.7 * s),
          segDist(cx, cy, 0.38 * s, 0.5 * s, 0.64 * s, 0.3 * s),
          segDist(cx, cy, 0.38 * s, 0.5 * s, 0.64 * s, 0.7 * s));
        g = d < half;
      }
      const o = y * (s * 4 + 1) + 1 + x * 4;
      raw[o] = g ? gold[0] : 0; raw[o + 1] = g ? gold[1] : 0; raw[o + 2] = g ? gold[2] : 0; raw[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(s, 0); ihdr.writeUInt32BE(s, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const ICON192 = makeIcon(192);
const ICON512 = makeIcon(512);

const MANIFEST = JSON.stringify({
  name: 'King Sushi', short_name: 'King Sushi', lang: 'ar', dir: 'rtl',
  start_url: '/', scope: '/', display: 'standalone',
  background_color: '#000000', theme_color: '#000000',
  icons: [
    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }
  ]
});
const SW = `const C='ks-v1';
self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(C).then(c=>c.addAll(['/'])).catch(()=>{}))});
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET'||new URL(r.url).pathname.startsWith('/api/'))return;
e.respondWith(fetch(r).then(x=>{const k=x.clone();caches.open(C).then(c=>c.put(r,k)).catch(()=>{});return x}).catch(()=>caches.match(r).then(m=>m||caches.match('/'))))});`;
const HEAD_TAGS = '<link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="#000000"><link rel="icon" href="/icons/icon-192.png"><link rel="apple-touch-icon" href="/icons/icon-192.png"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="King Sushi">';
const BODY_TAGS = '<script>if("serviceWorker"in navigator)addEventListener("load",()=>navigator.serviceWorker.register("/sw.js").catch(()=>{}))</script>';

let pool;
let ready;
function db() {
  if (!pool) {
    pool = mysql.createPool({
      host: process.env.TIDB_HOST, port: Number(process.env.TIDB_PORT || 4000),
      user: process.env.TIDB_USER, password: process.env.TIDB_PASSWORD,
      database: process.env.TIDB_DATABASE || 'test',
      ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
      connectionLimit: 4
    });
  }
  if (!ready) ready = pool.query('CREATE TABLE IF NOT EXISTS ks_state (id INT PRIMARY KEY, data LONGTEXT NOT NULL, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)').catch((e) => { ready = null; throw e; });
  return ready.then(() => pool);
}

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && a === b;
function send(res, code, body, type = 'application/json', extra = {}) {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...extra });
  res.end(body);
}
function readBody(req, max = 30 * 1024 * 1024) {
  return new Promise((ok, no) => {
    let n = 0; const ch = [];
    req.on('data', (d) => { n += d.length; if (n > max) { no(new Error('big')); req.destroy(); } else ch.push(d); });
    req.on('end', () => ok(Buffer.concat(ch).toString('utf8')));
    req.on('error', no);
  });
}

http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  try {
    if (path === '/api/login' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse(await readBody(req)); } catch {}
      const ok = ADMIN && b.email === 'admin@kingsushi.eg' && same(b.password, ADMIN);
      return send(res, ok ? 200 : 401, JSON.stringify({ ok: !!ok }));
    }
    if (path === '/api/state' && req.method === 'GET') {
      const [rows] = await (await db()).query('SELECT data FROM ks_state WHERE id = 1');
      return send(res, 200, '{"data":' + (rows.length ? rows[0].data : 'null') + '}');
    }
    if (path === '/api/state' && req.method === 'PUT') {
      if (!ADMIN || !same(req.headers['x-admin-pass'], ADMIN)) return send(res, 401, '{"error":"unauthorized"}');
      const body = await readBody(req);
      JSON.parse(body);
      await (await db()).query('INSERT INTO ks_state (id, data) VALUES (1, ?) ON DUPLICATE KEY UPDATE data = VALUES(data)', [body]);
      return send(res, 200, '{"ok":true}');
    }
    if (path === '/api/health') return send(res, 200, '{"ok":true}');
    if (path === '/manifest.webmanifest') return send(res, 200, MANIFEST, 'application/manifest+json', { 'cache-control': 'public, max-age=3600' });
    if (path === '/sw.js') return send(res, 200, SW, 'text/javascript', { 'service-worker-allowed': '/' });
    if (path === '/icons/icon-192.png') return send(res, 200, ICON192, 'image/png', { 'cache-control': 'public, max-age=86400' });
    if (path === '/icons/icon-512.png') return send(res, 200, ICON512, 'image/png', { 'cache-control': 'public, max-age=86400' });
    if (req.method === 'GET') {
      let html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');
      html = html.replace('</head>', HEAD_TAGS + '</head>').replace('</body>', BODY_TAGS + '</body>');
      return send(res, 200, html, 'text/html; charset=utf-8', { 'cache-control': 'no-cache' });
    }
    send(res, 404, '{"error":"not found"}');
  } catch (e) {
    send(res, 500, '{"error":"server error"}');
  }
}).listen(PORT, '0.0.0.0', () => console.log('King Sushi on ' + PORT));
