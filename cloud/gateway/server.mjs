// A stand-in for Supabase's sign-in and API servers, for machines that cannot run the real ones.
// It speaks the few requests the lab makes, over the same schema. What it proves is the schema and the
// client; the real servers are proven by CI, which runs this same client against `supabase start`.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import pg from 'pg';

const [, , port, databaseUrl, secret] = process.argv;
const pool = new pg.Pool({ connectionString: databaseUrl, max: 20 });
const b64 = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
const sign = (head) => createHmac('sha256', secret).update(head).digest('base64url');
function token(user, session) {
  const now = Math.floor(Date.now() / 1000);
  const head = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user, role: 'authenticated', session_id: session.id, iat: now, exp: now + 3600, amr: [{ method: 'password', timestamp: Number(session.signed_in) }] })}`;
  return `${head}.${sign(head)}`;
}
function claims(header) {
  const parts = (header ?? '').replace(/^Bearer /, '').split('.');
  if (parts.length !== 3) return null;
  const want = Buffer.from(sign(`${parts[0]}.${parts[1]}`));
  const got = Buffer.from(parts[2]);
  if (want.length !== got.length || !timingSafeEqual(want, got)) throw Object.assign(new Error('bad token'), { status: 401 });
  const said = JSON.parse(Buffer.from(parts[1], 'base64url'));
  if (said.exp < Date.now() / 1000) throw Object.assign(new Error('expired'), { status: 401 });
  return said;
}
const answer = (user, session) => ({ access_token: token(user, session), refresh_token: session.refresh, user: { id: user } });
const newSession = async (user) => (await pool.query("insert into auth.sessions (user_id, signed_in, refresh) values ($1, extract(epoch from now())::bigint, encode(gen_random_bytes(16), 'hex')) returning *", [user])).rows[0];

async function handle(path, query, headers, body) {
  if (path === '/auth/v1/signup') {
    const { rows } = await pool.query("insert into auth.users (email, pass) values ($1, crypt($2, gen_salt('bf', 4))) returning id", [body.email, body.password]);
    return answer(rows[0].id, await newSession(rows[0].id));
  }
  if (path === '/auth/v1/token' && query.get('grant_type') === 'password') {
    const { rows } = await pool.query('select id from auth.users where email = $1 and pass = crypt($2, pass)', [body.email, body.password]);
    if (!rows.length) throw Object.assign(new Error('invalid login'), { status: 400 });
    return answer(rows[0].id, await newSession(rows[0].id));
  }
  if (path === '/auth/v1/token' && query.get('grant_type') === 'refresh_token') {
    const { rows } = await pool.query("update auth.sessions set refresh = encode(gen_random_bytes(16), 'hex') where refresh = $1 returning *", [body.refresh_token]);
    if (!rows.length) throw Object.assign(new Error('refresh token not found'), { status: 400 });
    return answer(rows[0].user_id, rows[0]);
  }
  if (path === '/auth/v1/logout') {
    await pool.query('delete from auth.sessions where id = $1', [claims(headers.authorization).session_id]);
    return {};
  }
  const name = /^\/rest\/v1\/rpc\/(vault_[a-z_]+)$/.exec(path)?.[1];
  if (!name) throw Object.assign(new Error('not found'), { status: 404 });
  const who = claims(headers.authorization);
  const db = await pool.connect();
  try {
    await db.query('begin');
    await db.query(`set local role ${who ? 'authenticated' : 'anon'}`);
    await db.query("select set_config('request.jwt.claims', $1, true)", [who ? JSON.stringify(who) : '']);
    const keys = Object.keys(body);
    const { rows } = await db.query(`select public.${name}(${keys.map((k, i) => `"${k.replaceAll('"', '')}" => $${i + 1}`).join(', ')}) as out`, keys.map((k) => (body[k] !== null && typeof body[k] === 'object' ? JSON.stringify(body[k]) : body[k])));
    await db.query('commit');
    return rows[0].out;
  } catch (error) {
    await db.query('rollback');
    throw Object.assign(error, { status: error.code === '28000' ? 403 : error.code === '42501' ? (who ? 403 : 401)
      // As PostgREST answers them: to a phone, 500 and up is a server that may not have done it.
      : /^(53)/.test(error.code) ? 503 : /^(54)/.test(error.code) ? 413 : /^(08|55|57|58|XX)/.test(error.code) ? 500 : 400 });
  } finally {
    db.release();
  }
}
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let text = '';
  // A client killed halfway through asking.
  try { for await (const chunk of req) text += chunk; } catch { return res.destroy(); }
  let status = 200, out;
  try { out = await handle(url.pathname, url.searchParams, req.headers, text ? JSON.parse(text) : {}); }
  catch (error) { status = error.status ?? 400; out = { code: error.code, message: error.message }; }
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(out));
}).listen(Number(port), '127.0.0.1', function () { console.log('ready', this.address().port); });
