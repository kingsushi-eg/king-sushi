import { getDatabase } from '@netlify/database';

const H = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const out = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: H });
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && a === b;

let ready;
async function db() {
  const sql = getDatabase().sql;
  if (!ready) ready = sql`CREATE TABLE IF NOT EXISTS ks_state (id int PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz DEFAULT now())`;
  await ready;
  return sql;
}

export default async (req) => {
  const path = new URL(req.url).pathname;
  const pass = process.env.ADMIN_PASSWORD || '';
  try {
    if (path === '/api/login' && req.method === 'POST') {
      const b = await req.json().catch(() => ({}));
      const ok = pass && b.email === 'admin@kingsushi.eg' && same(b.password, pass);
      return out({ ok: !!ok }, ok ? 200 : 401);
    }
    if (path === '/api/state' && req.method === 'GET') {
      const sql = await db();
      const rows = await sql`SELECT data FROM ks_state WHERE id = 1`;
      return out({ data: rows.length ? rows[0].data : null });
    }
    if (path === '/api/state' && req.method === 'PUT') {
      if (!pass || !same(req.headers.get('x-admin-pass'), pass)) return out({ error: 'unauthorized' }, 401);
      const body = await req.json();
      const sql = await db();
      await sql`INSERT INTO ks_state (id, data, updated_at) VALUES (1, ${JSON.stringify(body)}::jsonb, now()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`;
      return out({ ok: true });
    }
    return out({ error: 'not found' }, 404);
  } catch (e) {
    return out({ error: 'server error' }, 500);
  }
};

export const config = { path: ['/api/state', '/api/login'] };
