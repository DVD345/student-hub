// Збирач даних з UniHub. Виконується на сторінці UniHub і нічого не знає
// про решту сайту. Один на двох: його бере закладка «→ StudentHub» (текст
// функцій стає її адресою, тож коментарів усередині немає) і скрипт
// автосинхронізації unihub-sync.user.js (через @require).
//
// Міняєш щось тут — підніми UNIHUB_BRIDGE_VERSION в app.js, а в
// unihub-sync.user.js — @version і ?v= біля @require: інакше в людей
// лишиться стара копія.
//
// Збирає журнал оцінок, тиждень із посиланнями й розклад сесії. Потрібні
// сторінки відкриваються в прихованих вкладених вікнах того ж сайту — це
// та сама сесія, тож читаються так само, як відкрита сторінка. Групу для
// розкладу сесії бере з журналу, а її програму й курс — із відкритого
// списку груп UniHub.
function _unihubCollect(VER, onState) {
  var txt = function (el) { return el ? el.textContent.replace(/\s+/g, ' ').trim() : ''; };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var selTxt = function (s) { return s && s.options[s.selectedIndex] ? s.options[s.selectedIndex].text.trim() : ''; };
  var waitFor = async function (fn, ms) {
    var t0 = Date.now();
    while (Date.now() - t0 < ms) { var v = fn(); if (v) return v; await sleep(250); }
    return null;
  };

  var state = { grades: '…', week: '…', exams: '…' };
  var draw = function () { if (onState) onState(state); };

  var isLogin = function (d) { return /Вхід у систему/.test(txt(d.querySelector('main') || d.body)); };

  var parseGrades = function (d) {
    var main = d.querySelector('main') || d.body;
    var all = txt(main);
    var nums = function (td) {
      return [].map.call(td ? td.querySelectorAll('.badge') : [], txt)
        .filter(function (s) { return /^\d+([.,]\d+)?$/.test(s); });
    };
    var capped = function (td) {
      var els = td ? td.querySelectorAll('*') : [];
      for (var i = 0; i < els.length; i++) {
        if (els[i].children.length) continue;
        var m = txt(els[i]).match(/^(\d+(?:[.,]\d+)?)\s*\/\s*60$/);
        if (m) return m[1];
      }
      return '';
    };
    var sels = main.querySelectorAll('select');
    var gm = all.match(/Група\s*(\d{3}-[А-ЯІЇЄҐA-Z]+-[А-ЯІЇЄҐA-Z]+\d{2})/);
    var am = all.match(/Середній підсумковий бал:\s*([\d.,]+)/);
    var out = { v: VER, at: Date.now(), kind: 'grades', items: [],
      meta: { group: gm ? gm[1] : '', year: selTxt(sels[0]), semester: selTxt(sels[1]), module: selTxt(sels[2]), average: am ? am[1] : '' } };
    [].forEach.call(main.querySelectorAll('table tbody tr'), function (tr) {
      var c = tr.children;
      if (c.length < 16) return;
      out.items.push({
        subject: txt(c[1]), teachers: txt(c[2]), control: txt(c[3]),
        m1: { marks: nums(c[4]), current: capped(c[4]), mk: txt(c[5]), total: txt(c[6]), ects: txt(c[7]) },
        m2: { marks: nums(c[8]), current: capped(c[8]), mk: txt(c[9]), total: txt(c[10]), ects: txt(c[11]) },
        avg: txt(c[12]), exam: txt(c[13]), final: txt(c[14]), status: txt(c[15])
      });
    });
    return out;
  };

  var parseWeek = function (d) {
    var main = d.querySelector('main') || d.body;
    var out = { v: VER, at: Date.now(), kind: 'week', items: [], meta: { header: txt(main.querySelector('.sw-header')) } };
    [].forEach.call(main.querySelectorAll('.sw-day-column'), function (day) {
      var head = txt(day.querySelector('.sw-day-header'));
      [].forEach.call(day.querySelectorAll('.sw-card-body'), function (card) {
        var t = txt(card.querySelector('.sw-time')).match(/^(\d+)\.?\s*(\d{1,2}:\d{2})\D+(\d{1,2}:\d{2})/);
        var who = card.querySelector('.sw-meta-person');
        var join = card.querySelector('a.sw-join, a[href*="zoom.us"], a[href*="meet.google"], a[href*="teams.microsoft"]');
        out.items.push({
          day: head, num: t ? t[1] : '', start: t ? t[2] : '', end: t ? t[3] : '',
          kind: txt(card.querySelector('.sw-type')), subject: txt(card.querySelector('.sw-subject')),
          teacher: who ? (who.getAttribute('title') || txt(who)) : '',
          place: txt(card.querySelector('.sw-meta-loc')),
          url: join ? String(join.getAttribute('href') || '').trim() : ''
        });
      });
    });
    return out;
  };

  var parseExams = function (d, group, semester) {
    var main = d.querySelector('main') || d.body;
    var out = { v: VER, at: Date.now(), kind: 'exams', items: [], meta: { group: group, semester: semester } };
    [].forEach.call(main.querySelectorAll('h3'), function (h) {
      var card = h.parentElement && h.parentElement.parentElement;
      if (!card) return;
      var when = txt(card.querySelector('[title="Дата проведення"]'));
      if (!when) return;
      out.items.push({
        type: txt(card.querySelector('.badge')), subject: txt(h), when: when,
        teacher: txt(card.querySelector('[title="Викладач"]')),
        room: txt(card.querySelector('[title="Аудиторія"]')),
        max: (txt(card.querySelector('[title="Максимальний бал"]')).match(/\d+/) || [''])[0]
      });
    });
    return out;
  };

  var frames = [];
  var openFrame = function (path, ready, ms) {
    return new Promise(function (res) {
      var f = document.createElement('iframe');
      f.setAttribute('aria-hidden', 'true');
      f.style.cssText = 'position:fixed;left:-12000px;top:0;width:1280px;height:900px;border:0;opacity:0;pointer-events:none;';
      f.src = path;
      document.body.appendChild(f);
      frames.push(f);
      var t0 = Date.now();
      (function tick() {
        var d = null;
        try { d = f.contentDocument; } catch (e) {}
        if (d && d.body && (isLogin(d) || ready(d))) return res(d);
        if (Date.now() - t0 > ms) return res(null);
        setTimeout(tick, 350);
      })();
    });
  };
  var here = function (p) { return location.pathname.indexOf(p) === 0; };
  var page = async function (p, ready, ms) {
    if (here(p) && ready(document)) return document;
    var d = await openFrame(p, ready, ms);
    if (!d) throw new Error('timeout');
    if (isLogin(d)) throw new Error('login');
    return d;
  };

  var getExams = async function (groupName) {
    var groups = await (await fetch('/api/groups', { credentials: 'include' })).json();
    var g = groups.filter(function (x) { return x.name === groupName; })[0];
    if (!g) throw new Error('group');
    var d = await page('/schedules/exam-schedule-group-view', function (dd) { return dd.querySelectorAll('main select').length >= 4; }, 30000);
    var Ev = (d.defaultView || window).Event;
    var sel = function (i) { return d.querySelectorAll('main select')[i]; };
    var setv = function (s, v) { s.value = String(v); s.dispatchEvent(new Ev('change', { bubbles: true })); };
    var sig = function (s) { return s ? [].map.call(s.options, function (o) { return o.value; }).join(',') : ''; };
    var has = function (s, v) { return s && [].some.call(s.options, function (o) { return o.value === String(v); }); };
    var facs = [].map.call(sel(0).options, function (o) { return o.value; }).filter(function (v) { return v && v !== '0'; });
    var ok = false;
    for (var i = 0; i < facs.length && !ok; i++) {
      var before = sig(sel(1));
      setv(sel(0), facs[i]);
      await waitFor(function () { return sig(sel(1)) !== before; }, 4000);
      ok = has(sel(1), g.educationProgramId);
    }
    if (!ok) throw new Error('faculty');
    setv(sel(1), g.educationProgramId);
    if (!await waitFor(function () { return has(sel(2), g.course); }, 5000)) throw new Error('course');
    setv(sel(2), g.course);
    if (!await waitFor(function () { return has(sel(3), g.id); }, 6000)) throw new Error('group-select');
    var month = new Date().getMonth() + 1;
    var semester = (month >= 2 && month <= 7) ? '2' : '1';
    if (has(sel(4), semester)) setv(sel(4), semester);
    setv(sel(3), g.id);
    await waitFor(function () { return d.querySelector('main [title="Дата проведення"]'); }, 7000);
    await sleep(600);
    return parseExams(d, g.name, selTxt(sel(4)));
  };

  var why = function (e) {
    var m = String(e && e.message || e);
    return m === 'login' ? 'потрібен вхід' : m === 'group' ? 'групу не знайдено' : 'не вдалося';
  };

  return (async function () {
    var results = [], loginNeeded = false, group = '';
    var fail = function (k, e) {
      state[k] = '✕ ' + why(e);
      if (String(e && e.message) === 'login') loginNeeded = true;
      draw();
    };
    await Promise.all([
      (async function () {
        try {
          var gd = await page('/student/grades', function (d) {
            return d.querySelector('main table tbody tr') || /немає|не знайдено/i.test(txt(d.querySelector('main')));
          }, 35000);
          var gr = parseGrades(gd);
          group = gr.meta.group;
          if (gr.items.length) { results.push(gr); state.grades = '✓ ' + gr.items.length; }
          else state.grades = '— порожньо';
          draw();
        } catch (e) { fail('grades', e); }
      })(),
      (async function () {
        try {
          var wd = await page('/dashboard', function (d) { return d.querySelector('.sw-day-column') || d.querySelector('.sw-root'); }, 35000);
          await sleep(800);
          var wk = parseWeek(wd);
          results.push(wk); state.week = '✓ ' + wk.items.length;
          draw();
        } catch (e) { fail('week', e); }
      })()
    ]);
    if (group) {
      try {
        var ex = await getExams(group);
        results.push(ex); state.exams = ex.items.length ? '✓ ' + ex.items.length : '— ще не розклали';
        draw();
      } catch (e) { fail('exams', e); }
    } else { state.exams = loginNeeded ? '✕ потрібен вхід' : '✕ групу не визначено'; draw(); }
    frames.forEach(function (f) { if (f.parentNode) f.parentNode.removeChild(f); });
    return { results: results, loginNeeded: loginNeeded && !results.length, group: group };
  })();
}

// Оболонка закладки: показує хід збору й передає результат у StudentHub.
function _unihubBridge(COLLECT, TARGET, TARGET_URL, VER) {
  if (location.hostname !== 'unihub.kart.edu.ua') {
    alert('Ця закладка працює на сайті UniHub. Відкрий unihub.kart.edu.ua і натисни її там.');
    return;
  }
  if (window.__shBridgeBusy) return;
  window.__shBridgeBusy = true;

  var box = document.createElement('div');
  box.style.cssText = 'position:fixed;top:14px;right:14px;z-index:2147483647;width:290px;padding:14px 16px;border-radius:14px;background:#0f0f1e;color:#eeeef5;font:13px/1.55 system-ui,-apple-system,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.55);border:1px solid #2a2a44;';
  document.body.appendChild(box);
  var labels = { grades: 'Оцінки', week: 'Розклад тижня', exams: 'Сесія' };
  var state = { grades: '…', week: '…', exams: '…' };
  var foot = 'Збираю дані з UniHub…';
  var draw = function () {
    box.textContent = '';
    var h = document.createElement('div');
    h.style.cssText = 'font-weight:700;color:#f0c040;margin-bottom:6px;';
    h.textContent = 'StudentHub · синхронізація';
    box.appendChild(h);
    Object.keys(labels).forEach(function (k) {
      var r = document.createElement('div');
      r.textContent = state[k] + '  ' + labels[k];
      box.appendChild(r);
    });
    var f = document.createElement('div');
    f.style.cssText = 'margin-top:8px;font-size:12px;color:#a0a0c8;';
    f.textContent = foot;
    box.appendChild(f);
  };
  var finish = function (msg) {
    foot = msg; draw();
    window.__shBridgeBusy = false;
    setTimeout(function () { if (box.parentNode) box.parentNode.removeChild(box); }, 9000);
  };
  draw();

  var target = null, pending = null;
  var post = function () {
    if (target && pending) { target.postMessage(pending, TARGET); pending = null; }
  };
  window.addEventListener('message', function onMsg(e) {
    if (e.origin !== TARGET || !e.data) return;
    if (e.data.type === 'unihub-ready' && !target) {
      target = e.source;
      target.postMessage({ type: 'unihub-start', v: VER }, TARGET);
      post();
    } else if (e.data.type === 'unihub-ok') {
      window.removeEventListener('message', onMsg);
      finish('Готово — дані вже в StudentHub. Це повідомлення зникне саме.');
    }
  });
  if (window.opener && !window.opener.closed) {
    try { window.opener.postMessage({ type: 'unihub-ping' }, TARGET); } catch (e) {}
  } else {
    var w = window.open(TARGET_URL + '#unihub-sync', 'studenthub');
    if (!w) {
      finish('Браузер не дав відкрити StudentHub. Дозволь спливаючі вікна для unihub.kart.edu.ua і натисни закладку ще раз.');
      return;
    }
  }

  COLLECT(VER, function (st) { state = st; draw(); }).then(function (got) {
    if (got.loginNeeded) { finish('Спершу увійди в UniHub, потім натисни закладку ще раз.'); return; }
    if (!got.results.length) { finish('Нічого не вдалося зібрати. Онови сторінку UniHub і спробуй ще раз.'); return; }

    pending = { source: 'unihub-bridge', v: VER, payloads: got.results };
    foot = 'Передаю в StudentHub…'; draw();
    post();
    setTimeout(function () {
      if (pending) finish('StudentHub не відповідає. Відкрий StudentHub, натисни там «Синхронізувати з UniHub» і потім знову закладку.');
    }, 8000);
  });
}
