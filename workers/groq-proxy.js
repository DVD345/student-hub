// Cloudflare Worker «groq-proxy»: пускає до ШІ лише студентів StudentHub.
// Ключ Groq лежить у налаштуваннях воркера (секрет GROQ_API_KEY), не тут.
//
// Це копія для історії: сам воркер оновлюється вручну в Cloudflare.

const PROJECT = 'student-hub-ukrdust';
const ORIGINS = ['https://dvd345.github.io', 'http://localhost:8842'];
const MODELS = ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'groq/compound-mini'];
const MAX_TOKENS = 4000;     // відповідь
const MAX_CHARS = 200000;    // увесь запит разом з документом та історією
const PER_MINUTE = 30;       // запитів на студента (одне питання — від 1 до 4)

const KEYS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let keys = {}, keysAt = 0;
const recent = new Map();

class Refuse extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function fromB64url(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
const parsePart = (s) => JSON.parse(new TextDecoder().decode(fromB64url(s)));

// Google міняє ключі підпису, тож незнайомий — привід перечитати список,
// але не частіше, ніж раз на хвилину.
async function publicKey(kid) {
  const age = Date.now() - keysAt;
  if (age > 3600000 || (!Object.hasOwn(keys, kid) && age > 60000)) {
    const r = await fetch(KEYS_URL);
    if (!r.ok) throw new Refuse(503, 'auth_unavailable', 'Не вдалося перевірити вхід. Спробуй за хвилину.');
    keys = Object.fromEntries((await r.json()).keys.map((k) => [k.kid, k]));
    keysAt = Date.now();
  }
  return Object.hasOwn(keys, kid) ? keys[kid] : null;
}

// Повертає номер студента або відмовляє. Токен видає Firebase, підписує
// Google; «custom» означає, що вхід підтвердив Moodle, а не гість.
async function student(req) {
  const bad = () => new Refuse(401, 'login_required', 'Увійди через Moodle, щоб користуватися ШІ.');
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const parts = token.split('.');
  if (parts.length !== 3) throw bad();

  let head, body, sign;
  try { head = parsePart(parts[0]); body = parsePart(parts[1]); sign = fromB64url(parts[2]); } catch { throw bad(); }
  if (head.alg !== 'RS256' || typeof head.kid !== 'string') throw bad();

  const jwk = await publicKey(head.kid);
  if (!jwk) throw bad();
  const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, alg, false, ['verify']);
  if (!await crypto.subtle.verify(alg, key, sign, new TextEncoder().encode(parts[0] + '.' + parts[1]))) throw bad();

  const now = Date.now() / 1000;
  if (body.aud !== PROJECT || body.iss !== 'https://securetoken.google.com/' + PROJECT) throw bad();
  if (!(body.exp > now) || !(body.iat < now + 300) || !body.sub) throw bad();
  if (!body.firebase || body.firebase.sign_in_provider !== 'custom') {
    throw new Refuse(403, 'login_required', 'Гостям ШІ недоступний. Увійди через Moodle.');
  }
  return body.sub;
}

function checkRate(uid) {
  const now = Date.now();
  const list = (recent.get(uid) || []).filter((t) => now - t < 60000);
  if (list.length >= PER_MINUTE) throw new Refuse(429, 'too_many_requests', 'Забагато запитів. Зачекай хвилину.');
  list.push(now);
  recent.set(uid, list);
  if (recent.size > 5000) recent.clear();
}

// До Groq іде лише те, що справді шле сайт, — решту полів відкидаємо.
function cleanBody(raw) {
  const wrong = (m) => new Refuse(400, 'bad_request', m);
  if (raw.length > MAX_CHARS) throw new Refuse(413, 'too_large', 'Запит завеликий. Скороти документ або почни новий чат.');
  let b;
  try { b = JSON.parse(raw); } catch { throw wrong('Некоректний запит.'); }
  if (!b || !MODELS.includes(b.model)) throw wrong('Ця модель не дозволена.');
  if (!Array.isArray(b.messages) || !b.messages.length || b.messages.length > 40) throw wrong('Некоректні повідомлення.');
  const messages = b.messages.map((m) => {
    if (!m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string') throw wrong('Некоректні повідомлення.');
    return { role: m.role, content: m.content };
  });
  const temp = Number(b.temperature);
  return {
    model: b.model,
    messages,
    max_tokens: Math.min(Math.max(Math.floor(Number(b.max_tokens)) || 1000, 1), MAX_TOKENS),
    temperature: temp >= 0 && temp <= 1 ? temp : 0.35
  };
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin');
    const headers = {
      'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0],
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin'
    };
    if (req.method === 'OPTIONS') return new Response(null, { headers });
    if (req.method !== 'POST') return new Response('OK', { headers });

    headers['Content-Type'] = 'application/json';
    try {
      const uid = await student(req);
      checkRate(uid);
      const body = cleanBody(await req.text());
      const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + env.GROQ_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      return new Response(await resp.text(), { status: resp.status, headers });
    } catch (e) {
      const known = e instanceof Refuse;
      if (!known) console.error(e);
      return new Response(JSON.stringify({ error: {
        code: known ? e.code : 'proxy_error',
        message: known ? e.message : 'Помилка проксі. Спробуй ще раз.'
      } }), { status: known ? e.status : 500, headers });
    }
  }
};
