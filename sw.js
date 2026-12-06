// Service worker StudentHub.
//
// Раніше його код створювався з blob:-адреси прямо в index.html, а такі
// адреси браузери для service worker не приймають — реєстрація щоразу
// мовчки падала, і кешу чи офлайну не було ніколи. Тепер це окремий файл.
//
// Версію бере з адреси реєстрації (sw.js?v=244): нова збірка — новий
// кеш, старі прибираються при активації.
const VERSION = new URL(self.location).searchParams.get('v') || '0';
const CACHE = 'sh-' + VERSION;

// Сторонні хости, де лежать лише незмінні файли: Firebase SDK з версією в
// шляху й шрифти. Решту чужих запитів (Moodle, Firestore, Groq, наші
// проксі) service worker не чіпає взагалі — це живі дані.
const IMMUTABLE_HOSTS = ['www.gstatic.com', 'fonts.gstatic.com', 'cdnjs.cloudflare.com', 'cdn.jsdelivr.net'];

self.addEventListener('install', (e) => {
  // Одразу кладемо в кеш сторінку й файли цієї збірки, щоб наступне
  // відкриття, навіть без мережі, не залежало від того, що встигло
  // закешуватися під час першого.
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(['./', 'app.js?v=' + VERSION, 'style.css?v=' + VERSION]))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('sh-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function putInCache(req, res) {
  if (res && (res.ok || res.type === 'opaque')) {
    const c = await caches.open(CACHE);
    await c.put(req, res.clone());
  }
  return res;
}

// Спершу мережа: свіже, коли є зв'язок; кеш — коли немає.
async function networkFirst(req, fallbackUrl) {
  try {
    return await putInCache(req, await fetch(req));
  } catch (err) {
    const hit = await caches.match(req, { ignoreSearch: req.mode === 'navigate' });
    if (hit) return hit;
    if (fallbackUrl) { const fb = await caches.match(fallbackUrl); if (fb) return fb; }
    throw err;
  }
}

// Спершу кеш: для файлів, які за цією адресою вже ніколи не зміняться.
async function cacheFirst(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  return putInCache(req, await fetch(req));
}

// Кеш одразу, а свіже — у фоні до наступного разу.
async function staleWhileRevalidate(req) {
  const hit = await caches.match(req);
  const fresh = fetch(req).then((res) => putInCache(req, res)).catch(() => hit);
  return hit || fresh;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Сама сторінка — завжди спершу з мережі: інакше оновлення сайту
  // доходили б лише з другого відкриття.
  if (req.mode === 'navigate') {
    e.respondWith(networkFirst(req, './'));
    return;
  }

  if (url.origin === self.location.origin) {
    // Дані (розклад, база знань) бот оновлює без нової збірки, тож навіть
    // з ?v= вони мають іти з мережі.
    if (url.pathname.endsWith('.json')) { e.respondWith(networkFirst(req)); return; }
    // Код і стилі з ?v= та картинки за адресою незмінні.
    if (url.searchParams.has('v') || /\.(png|jpe?g|svg|ico|webp|woff2?)$/i.test(url.pathname)) {
      e.respondWith(cacheFirst(req));
      return;
    }
    e.respondWith(staleWhileRevalidate(req));
    return;
  }

  if (IMMUTABLE_HOSTS.indexOf(url.hostname) !== -1) { e.respondWith(cacheFirst(req)); return; }
  if (url.hostname === 'fonts.googleapis.com') { e.respondWith(staleWhileRevalidate(req)); return; }
  // Решта — повз service worker.
});
