// ==UserScript==
// @name         StudentHub — автосинхронізація з UniHub
// @namespace    https://dvd345.github.io/student-hub/
// @version      1.0.1
// @description  Сам переносить твої оцінки, тиждень і сесію з UniHub у StudentHub. Пароль не читає й нікуди більше нічого не надсилає.
// @match        https://unihub.kart.edu.ua/*
// @match        https://dvd345.github.io/student-hub/*
// @require      https://dvd345.github.io/student-hub/unihub-bridge.js?v=1.0.0
// @updateURL    https://dvd345.github.io/student-hub/unihub-sync.user.js
// @downloadURL  https://dvd345.github.io/student-hub/unihub-sync.user.js
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.deleteValue
// @grant        GM.openInTab
// @noframes
// @run-at       document-idle
// ==/UserScript==

/* global GM, _unihubCollect */

// Скрипт працює на двох сайтах, і спілкуються вони лише через сховище
// самого розширення:
//   req    — StudentHub просить оновити;
//   status — що зараз відбувається у вкладці UniHub;
//   data   — зібране, чекає, поки StudentHub підтвердить отримання.
// Зібране стирається одразу після передачі, а непередане — за три дні.
//
// Той самий код працює і в розширенні StudentHub (тека extension): там GM
// підставляє bridge.js, а GM.quiet означає, що замість вкладки UniHub
// відкривається невидима сторінка.
(function () {
  'use strict';
  if (typeof GM === 'undefined') return;
  var QUIET = !!GM.quiet;
  var VER = '1.0.1';
  var MARK = '#sh-sync';
  var DAY = 86400000;
  var get = function (k) { return GM.getValue(k, null); };
  var set = function (k, v) { return GM.setValue(k, v); };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  if (location.hostname === 'unihub.kart.edu.ua') unihubSide(); else studentSide();

  // ───────── вкладка UniHub ─────────
  async function unihubSide() {
    // Вкладку, яку відкрив скрипт, позначаємо: без входу UniHub
    // перекидає на головну, і мітка в адресі губиться.
    var ours = false;
    try {
      if (location.hash === MARK) sessionStorage.setItem('sh-sync', '1');
      ours = sessionStorage.getItem('sh-sync') === '1';
    } catch (e) {}
    var isLogin = function () {
      var m = document.querySelector('main');
      return !!m && /Вхід у систему/.test(m.textContent);
    };
    var loggedIn = function () {
      return location.pathname !== '/' && !!document.querySelector('main') && !isLogin();
    };

    if (ours) {
      var req = await get('req');
      if (req && Date.now() - req.at < 120000) {
        // Сторінка спершу порожня, потім або малює вміст, або форму входу.
        var t0 = Date.now(), seen = 0;
        while (Date.now() - t0 < 30000) {
          if (isLogin()) {
            if (++seen > 2) { await set('status', { id: req.id, state: 'login', text: 'UniHub просить увійти.' }); break; }
          } else if (loggedIn()) {
            await collect(req.id);
            return;
          }
          await sleep(500);
        }
        if (!isLogin()) {
          await set('status', { id: req.id, state: 'error', text: 'UniHub не відповідає. Спробуй трохи згодом.' });
          return;
        }
      }
    }

    // Звичайна вкладка: людина сама зайшла в UniHub — забираємо свіже
    // заразом, але не частіше, ніж раз на пів години.
    for (;;) {
      if (loggedIn() && !document.hidden) {
        var last = (await get('last')) || 0;
        if (Date.now() - last > 30 * 60000) {
          await set('last', Date.now());
          await sleep(1500);
          if (await collect(0)) note('Оцінки, тиждень і сесію передано в StudentHub');
        }
      }
      await sleep(5000);
    }
  }

  async function collect(id) {
    var names = { grades: 'оцінки', week: 'тиждень', exams: 'сесія' };
    var say = function (state, text) { return id ? set('status', { id: id, state: state, text: text, at: Date.now() }) : null; };
    say('working', 'Збираю дані в UniHub…');
    var got;
    try {
      got = await _unihubCollect(2, function (st) {
        say('working', Object.keys(names).map(function (k) { return names[k] + ' ' + st[k]; }).join(' · '));
      });
    } catch (e) { got = { results: [] }; }
    if (got.loginNeeded) { await say('login', 'UniHub просить увійти.'); return false; }
    // Тиждень є в кожного, хто увійшов, тож сам по собі він нічого не
    // доводить: без журналу це, найпевніше, не студент або збій.
    var hasGrades = got.results.some(function (r) { return r.kind === 'grades'; });
    if (!got.results.length || (!id && !hasGrades)) {
      await say('error', 'Нічого не вдалося зібрати. Спробуй трохи згодом.');
      return false;
    }
    await set('last', Date.now());
    await set('data', { at: Date.now(), payloads: got.results });
    await say('done', 'Передаю в StudentHub…');
    return true;
  }

  function note(text) {
    var d = document.createElement('div');
    d.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:2147483647;padding:10px 14px;border-radius:12px;background:#0f0f1e;color:#eeeef5;border:1px solid #2a2a44;font:13px/1.5 system-ui,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.45)';
    d.textContent = '✓ ' + text;
    document.body.appendChild(d);
    setTimeout(function () { d.remove(); }, 4500);
  }

  // ───────── сторінка StudentHub ─────────
  async function studentSide() {
    var tell = function (m) { m.source = 'unihub-helper'; window.postMessage(m, location.origin); };
    var job = null;

    window.addEventListener('message', async function (e) {
      if (e.origin !== location.origin || !e.data || e.data.source !== 'studenthub') return;
      if (e.data.type === 'who') tell({ type: 'hello', v: VER, quiet: QUIET });
      else if (e.data.type === (QUIET ? 'sync-quiet' : 'sync')) start();
      else if (e.data.type === 'ack') {
        var d = await get('data');
        if (d && d.at === e.data.at) await GM.deleteValue('data');
      }
    });
    tell({ type: 'hello', v: VER, quiet: QUIET });

    async function start() {
      if (job) return;
      var id = Date.now();
      job = { id: id, at: id, tab: null, text: '' };
      await set('req', { id: id, at: id });
      tell({ type: 'status', state: 'working', text: QUIET ? 'З\'єднуюся з UniHub…' : 'Відкриваю UniHub у фоні…' });
      try {
        job.tab = await GM.openInTab('https://unihub.kart.edu.ua/dashboard' + MARK, { active: false, insert: true });
      } catch (e) {
        end('error', 'Браузер не дав відкрити UniHub у фоні.');
      }
    }

    function end(state, text) {
      var tab = job && job.tab;
      job = null;
      tell({ type: 'status', state: state, text: text });
      // Людина могла перейти в ту вкладку сама — тоді не закриваємо.
      if (tab && typeof tab.close === 'function' && (QUIET || !document.hidden)) { try { tab.close(); } catch (e) {} }
    }

    for (;;) {
      if (job) {
        var st = await get('status');
        if (job && st && st.id === job.id) {
          if (st.state === 'working') {
            if (st.text !== job.text) { job.text = st.text; tell({ type: 'status', state: 'working', text: st.text }); }
          } else end(st.state, st.text);
        }
        if (job && Date.now() - job.at > 120000) end('error', 'UniHub надто довго не відповідає. Спробуй трохи згодом.');
      }
      if (!document.hidden) {
        var d = await get('data');
        if (d && Date.now() - d.at > 3 * DAY) await GM.deleteValue('data');
        else if (d) tell({ type: 'data', at: d.at, payloads: d.payloads });
      }
      await sleep(1200);
    }
  }
})();
