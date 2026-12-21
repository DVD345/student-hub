// Тести Moodle просто на сайті.
//
// Працює через ті самі функції mod_quiz_*, що й офіційний застосунок
// Moodle: спроба, таймер, відповіді й оцінка живуть у Moodle, тут лише
// вікно. Тому почату тут спробу можна будь-якої миті продовжити в Moodle
// і навпаки.
//
// Тест впливає на оцінку, звідси правила файлу:
//  - нічого не стартує й не здається без окремого натискання;
//  - про відповідь кажемо «збережено» лише після відповіді Moodle;
//  - питання, якого не вміємо показати, не чіпаємо зовсім: ані рядка про
//    нього не надсилаємо, щоб не затерти відповідь, дану в Moodle;
//  - тест із захистом, розрахованим на браузер Moodle, сюди не пускаємо.
(function(){
'use strict';

var SITE = 'https://do.kart.edu.ua';

// Обмеження, які Moodle перевіряє сам або які ми вміємо виконати. Решта
// (Safe Exam Browser, захищене вікно, сторонні) — тільки в Moodle.
var OK_RULES = ['quizaccess_numattempts','quizaccess_openclosedate','quizaccess_timelimit',
  'quizaccess_delaybetweenattempts','quizaccess_password','quizaccess_ipaddress'];

// Типи, які сервер малює звичайними полями. Перетягування, мітки на
// зображенні тощо без скриптів Moodle не працюють.
var OK_TYPES = ['multichoice','truefalse','shortanswer','numerical','calculated','calculatedsimple',
  'calculatedmulti','match','randomsamatch','multianswer','gapselect','essay','description'];

var NEED_FNS = ['mod_quiz_get_quiz_access_information','mod_quiz_get_attempt_access_information',
  'mod_quiz_start_attempt','mod_quiz_get_attempt_data','mod_quiz_save_attempt','mod_quiz_process_attempt',
  'mod_quiz_get_attempt_summary'];

var S = null;            // стан відкритого тесту
var fnsPromise = null;   // які функції дозволено цьому токену
var skew = 0;            // годинник Moodle мінус годинник пристрою, мс

// ── ЗВ'ЯЗОК ──────────────────────────────────────────────
function fail(message, code) { var e = new Error(message); e.code = code || ''; return e; }

async function call(fn, params) {
  if(!token) throw fail('Сесія Moodle закінчилась. Вийди й увійди знову.', 'invalidtoken');
  var body = new URLSearchParams({ wstoken: token, wsfunction: fn, moodlewsrestformat: 'json' });
  Object.keys(params || {}).forEach(function(k){ body.append(k, params[k]); });
  var text;
  try {
    var r = await fetch(MOODLE + '/webservice/rest/server.php', { method: 'POST', body: body });
    text = await r.text();
  } catch(e) { throw fail('Немає зв\'язку з Moodle.', 'network'); }
  var data;
  try { data = JSON.parse(text); }
  catch(e) { throw fail('Moodle не відповів як слід. Спробуй ще раз.', 'network'); }
  if(data && data.exception) {
    if(data.errorcode === 'invalidtoken') throw fail('Сесія Moodle закінчилась. Вийди й увійди знову.', 'invalidtoken');
    throw fail(plain(data.message || data.errorcode), data.errorcode);
  }
  return data;
}

function allowedFns() {
  if(!fnsPromise) {
    fnsPromise = call('core_webservice_get_site_info').then(function(d){
      return new Set((d.functions || []).map(function(f){ return f.name; }));
    });
    fnsPromise.catch(function(){ fnsPromise = null; });
  }
  return fnsPromise;
}

function pre(extra) {
  var p = Object.assign({}, extra);
  if(S && S.password) { p['preflightdata[0][name]'] = 'quizpassword'; p['preflightdata[0][value]'] = S.password; }
  return p;
}

function answersToParams(list) {
  var p = {};
  list.forEach(function(a, i){ p['data[' + i + '][name]'] = a[0]; p['data[' + i + '][value]'] = a[1]; });
  return p;
}

// ── ДРІБНИЦІ ─────────────────────────────────────────────
function plain(html) {
  var d = new DOMParser().parseFromString(String(html || ''), 'text/html');
  return (d.body.textContent || '').replace(/\s+/g, ' ').trim();
}
function el(tag, cls, text) {
  var n = document.createElement(tag);
  if(cls) n.className = cls;
  if(text != null) n.textContent = text;
  return n;
}
function btn(text, cls, fn) {
  var b = el('button', 'btn' + (cls ? ' ' + cls : ''), text);
  b.type = 'button';
  if(fn) b.addEventListener('click', fn);
  return b;
}
function duration(sec) {
  var h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  if(sec < 60) return sec + ' с';
  return (h ? h + ' год ' : '') + (m ? m + ' хв' : '');
}
function clock(sec) {
  sec = Math.max(0, Math.floor(sec));
  var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  var two = function(n){ return String(n).padStart(2, '0'); };
  return (h ? h + ':' + two(m) : m) + ':' + two(s);
}
function when(ts) {
  return new Date(ts * 1000).toLocaleString('uk-UA', { day:'numeric', month:'long', hour:'2-digit', minute:'2-digit' });
}
function hhmm() { return new Date().toLocaleTimeString('uk-UA', { hour:'2-digit', minute:'2-digit' }); }

// Токен додаємо лише до файлів самого Moodle: чужій адресі, яку викладач
// вставив у питання, він не має дістатися.
function fileUrl(src) {
  var u = String(src || '');
  if(u.indexOf(SITE + '/') !== 0) return /^(https:|data:image\/)/i.test(u) ? u : '';
  if(u.indexOf('/tokenpluginfile.php/') !== -1) return u;
  if(u.indexOf('/pluginfile.php/') === -1) return u;
  if(u.indexOf('/webservice/pluginfile.php/') === -1) u = u.replace('/pluginfile.php/', '/webservice/pluginfile.php/');
  return _moodleFileUrl(u);
}

function renderMath(node) {
  if(!/\\\(|\\\[|\$\$/.test(node.textContent) || typeof _loadKaTeX !== 'function') return;
  _loadKaTeX().then(function(){
    if(!node.isConnected || !window.renderMathInElement) return;
    try {
      window.renderMathInElement(node, { throwOnError: false, delimiters: [
        { left:'$$', right:'$$', display:true }, { left:'\\[', right:'\\]', display:true }, { left:'\\(', right:'\\)', display:false }
      ]});
    } catch(e) {}
  });
}

// ── ПИТАННЯ ──────────────────────────────────────────────
// HTML питання пише викладач, тож будуємо копію з дозволених шматків, а
// не чистимо чуже: невідоме просто не потрапляє на сторінку.
var TAGS = ['b','strong','i','em','u','s','br','p','ul','ol','li','a','span','div','h3','h4','h5','h6','table','caption',
  'thead','tbody','tfoot','tr','td','th','code','pre','blockquote','sup','sub','hr','img','label','fieldset','legend',
  'audio','video','source','input','select','option','optgroup','textarea'];
var DROP = ['script','style','iframe','object','embed','noscript','svg','link','meta','template','button','form'];
var ATTRS = {
  a:['href'], img:['alt','width','height'], td:['colspan','rowspan'], th:['colspan','rowspan'],
  input:['name','value','type','size','maxlength'], select:['name'], option:['value'], optgroup:['label'],
  textarea:['name','rows'], ol:['start','type'], source:['type']
};
var KEEP = ['qtext','ablock','prompt','answer','answernumber','correct','incorrect','partiallycorrect','feedback',
  'specificfeedback','generalfeedback','rightanswer','outcome','subquestion','accesshide','sr-only','visually-hidden',
  'validationerror','im-controls','r0','r1'];
var INPUTS = ['radio','checkbox','text','hidden','number'];

function copyInto(src, dst, ctx) {
  Array.prototype.forEach.call(src.childNodes, function(ch){
    if(ch.nodeType === 3) { dst.appendChild(document.createTextNode(ch.nodeValue)); return; }
    if(ch.nodeType !== 1) return;
    var tag = ch.tagName.toLowerCase();
    var cls = Array.prototype.slice.call(ch.classList);

    // «Перевірити» в питаннях із миттєвим відгуком — єдині кнопки, які
    // щось означають для Moodle.
    var type = (ch.getAttribute('type') || (tag === 'button' ? 'submit' : 'text')).toLowerCase();
    if((tag === 'button' || tag === 'input') && type === 'submit') {
      var nm = ch.getAttribute('name') || '';
      if(!ctx.readonly && /_-(submit|tryagain|finish)$/.test(nm)) {
        dst.appendChild(btn(tag === 'input' ? ch.getAttribute('value') : ch.textContent.trim(), 'mq-act', function(){
          submitThenReload([[nm, ch.getAttribute('value') || '1']]);
        }));
      }
      return;
    }
    if(DROP.indexOf(tag) !== -1) return;
    if(cls.indexOf('questionflag') !== -1 || cls.indexOf('history') !== -1) return;
    if(cls.indexOf('feedbackspan') !== -1 && !ctx.readonly) return;

    // «Очистити вибір»: у Moodle це прихований перемикач зі значенням -1.
    if(cls.indexOf('qtype_multichoice_clearchoice') !== -1) {
      if(ctx.readonly) return;
      var none = ch.querySelector('input[type=radio]');
      if(!none || !none.name) return;
      var hid = document.createElement('input');
      hid.type = 'radio'; hid.name = none.name; hid.value = none.value; hid.hidden = true;
      hid.checked = none.hasAttribute('checked');
      dst.appendChild(hid);
      dst.appendChild(btn('Очистити вибір', 'mq-clear', function(){
        hid.checked = true;
        hid.dispatchEvent(new Event('change', { bubbles: true }));
      }));
      return;
    }

    if(TAGS.indexOf(tag) === -1) { copyInto(ch, dst, ctx); return; }
    if(tag === 'input' && INPUTS.indexOf(type) === -1) return;

    var n = document.createElement(tag);
    (ATTRS[tag] || []).forEach(function(a){ if(ch.hasAttribute(a)) n.setAttribute(a, ch.getAttribute(a)); });
    KEEP.forEach(function(c){ if(cls.indexOf(c) !== -1) n.classList.add('mq-' + c); });
    // Ідентифікатори — з префіксом, щоб не зіткнутися з елементами сайту.
    if(ch.id) n.id = 'mq-' + ch.id;
    if(tag === 'label' && ch.getAttribute('for')) n.htmlFor = 'mq-' + ch.getAttribute('for');
    if(ch.getAttribute('aria-labelledby')) {
      n.setAttribute('aria-labelledby', ch.getAttribute('aria-labelledby').split(/\s+/).map(function(i){ return 'mq-' + i; }).join(' '));
    }

    if(tag === 'a') {
      if(!/^https?:/i.test(n.getAttribute('href') || '')) n.removeAttribute('href');
      n.target = '_blank'; n.rel = 'noopener noreferrer';
    }
    if(tag === 'img' || tag === 'audio' || tag === 'video' || tag === 'source') {
      var src = fileUrl(ch.getAttribute('src'));
      if(src) n.setAttribute('src', src); else if(tag === 'img') return;
      if(tag === 'audio' || tag === 'video') { n.controls = true; n.preload = 'metadata'; }
    }
    if(tag === 'input') {
      if(ch.hasAttribute('checked')) { n.checked = true; n.defaultChecked = true; }
      if(type === 'text' || type === 'number') { n.autocomplete = 'off'; n.setAttribute('autocapitalize', 'off'); n.spellcheck = false; }
    }
    if((tag === 'input' || tag === 'select' || tag === 'textarea') &&
       (ctx.readonly || ch.hasAttribute('disabled') || ch.hasAttribute('readonly')) && type !== 'hidden') n.disabled = true;

    dst.appendChild(n);
    if(tag === 'textarea') fillTextarea(ch, n);
    else copyInto(ch, n, ctx);
    if(tag === 'option' && ch.hasAttribute('selected')) n.selected = true;
  });
}

// Відкрите питання. Якщо редактор у Moodle візуальний, відповідь — це
// HTML. Показуємо текстом, а назад HTML збираємо, лише коли текст справді
// змінили: інакше оформлення, зроблене в Moodle, зникло б від перегляду.
function fillTextarea(src, dst) {
  var value = src.value != null ? src.value : src.textContent;
  var scope = src.closest('.ablock, .answer, .formulation') || src.parentNode;
  var fmt = scope && Array.prototype.filter.call(scope.querySelectorAll('input[type=hidden]'), function(i){
    return i.name === (src.getAttribute('name') || '') + 'format';
  })[0];
  if(fmt && fmt.value === '1') {
    dst.dataset.html = '1';
    dst._orig = value;
    var d = new DOMParser().parseFromString(value, 'text/html');
    d.querySelectorAll('br').forEach(function(b){ b.replaceWith('\n'); });
    d.querySelectorAll('p,div,li').forEach(function(p){ p.append('\n'); });
    dst._text = (d.body.textContent || '').replace(/\u00a0/g, ' ').replace(/\n+$/, '');
    value = dst._text;
  }
  dst.value = value;
}
function textareaValue(t) {
  if(!t.dataset.html) return t.value;
  if(t.value === t._text) return t._orig;
  return t.value.split('\n').map(function(line){ return line.trim() ? '<p>' + escHtml(line) + '</p>' : ''; }).join('');
}

function attemptUrl(page) {
  return SITE + '/mod/quiz/attempt.php?attempt=' + S.attempt.id + (page ? '&page=' + page : '');
}

function buildQuestion(q, readonly) {
  var box = el('section', 'mq');
  box.dataset.slot = q.slot;
  var doc = new DOMParser().parseFromString(q.html || '', 'text/html');
  var root = doc.querySelector('.que') || doc.body;
  var isText = q.type === 'description';
  var supported = OK_TYPES.indexOf(q.type) !== -1 &&
    !(q.type === 'essay' && root.querySelector('.attachments, .filemanager, [data-fieldtype=filemanager]'));

  var head = el('div', 'mq-head');
  head.appendChild(el('b', '', isText ? 'Текст' : 'Питання ' + (q.questionnumber || q.number || q.slot)));
  if(readonly && q.mark != null && q.mark !== '' && !isText) head.appendChild(el('span', 'mq-mark', q.mark + ' з ' + q.maxmark));
  else if(!isText && q.maxmark != null) head.appendChild(el('span', 'mq-mark', 'балів: ' + q.maxmark));
  box.appendChild(head);

  if(!supported && !readonly) {
    box.dataset.skip = '1';
    var t = root.querySelector('.qtext');
    if(t) {
      var body = el('div', 'mq-body');
      t.querySelectorAll('input,select,textarea').forEach(function(i){ i.remove(); });
      copyInto(t, body, { readonly: true });
      box.appendChild(body);
    }
    var note = el('div', 'mq-unsup');
    note.appendChild(el('p', '', 'На це питання можна відповісти тільки в Moodle: там є потрібне перетягування або завантаження файлів. Спроба та сама, інші відповіді не зникнуть.'));
    var a = el('a', 'btn a', 'Відповісти в Moodle ↗');
    a.href = attemptUrl(S.page); a.target = '_blank'; a.rel = 'noopener';
    note.appendChild(a);
    box.appendChild(note);
    return box;
  }

  var content = el('div', 'mq-body');
  copyInto(root.querySelector('.content') || root, content, { readonly: readonly });
  // Уся стрічка варіанта — кнопка: у Moodle для цього окремий скрипт.
  content.querySelectorAll('input[type=radio]:not([hidden]),input[type=checkbox]').forEach(function(i){
    var row = i.parentNode;
    if(!row || row.querySelectorAll('input[type=radio],input[type=checkbox]').length !== 1) return;
    row.classList.add('mq-opt');
    row.addEventListener('click', function(e){
      if(i.disabled || e.target === i || e.target.closest('label,a,input,select,textarea')) return;
      i.click();
    });
  });
  box.appendChild(content);
  return box;
}

function collect() {
  var out = [];
  S.ui.body.querySelectorAll('.mq[data-slot]:not([data-skip])').forEach(function(box){
    box.querySelectorAll('input[name],select[name],textarea[name]').forEach(function(f){
      if(f.disabled) return;
      if((f.type === 'radio' || f.type === 'checkbox') && !f.checked) return;
      out.push([f.name, f.tagName === 'TEXTAREA' ? textareaValue(f) : f.value]);
    });
  });
  return out;
}

// ── ЗБЕРЕЖЕННЯ ───────────────────────────────────────────
// Усі записи йдуть чергою: автозбереження, що наздогнало перехід на
// іншу сторінку, інакше прийшло б «не в тій послідовності».
function queue(job) {
  var mine = S;
  var p = mine.queue.then(function(){ return S === mine ? job() : undefined; });
  mine.queue = p.catch(function(){});
  return p;
}

function status(text, bad) {
  if(!S || !S.ui) return;
  S.ui.save.textContent = text;
  S.ui.save.classList.toggle('bad', !!bad);
}

function markDirty() {
  if(!S || !S.live) return;
  S.dirty = true;
  paintChips();
  status('Зберігаю…');
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(autosave, 2500);
}

function autosave() {
  if(!S || !S.live || !S.dirty) return Promise.resolve(true);
  clearTimeout(S.saveTimer);
  return queue(async function(){
    if(!S.live || !S.dirty) return true;
    S.dirty = false;
    try {
      await call('mod_quiz_save_attempt', pre(Object.assign({ attemptid: S.attempt.id }, answersToParams(collect()))));
      if(!S.dirty) status('Збережено о ' + hhmm());
      return true;
    } catch(e) {
      // Повторювати має сенс лише те, що може вдатися.
      if(isStale(e) || isClosed(e)) { setTimeout(function(){ if(S) onError(e).catch(function(){}); }, 0); return false; }
      S.dirty = true;
      status(e.code === 'network' ? 'Не збережено: немає зв\'язку. Повторюю…' : 'Не збережено: ' + e.message, true);
      S.saveTimer = setTimeout(autosave, 8000);
      return false;
    }
  });
}

function process(extra, finish, timeup) {
  clearTimeout(S.saveTimer);
  return queue(async function(){
    var data = S.view === 'page' ? collect() : [];
    var r = await call('mod_quiz_process_attempt', pre(Object.assign(
      { attemptid: S.attempt.id, finishattempt: finish ? 1 : 0, timeup: timeup ? 1 : 0 },
      answersToParams(data.concat(extra || []))
    )));
    S.dirty = false;
    status('Збережено о ' + hhmm());
    return r;
  });
}

function isStale(e) { return /outofsequence/i.test(e.code || ''); }
function isClosed(e) { return /attemptalreadyclosed|attempterrorclosed|notyourattempt/i.test(e.code || ''); }

// Одна дія за раз: подвійний дотик не має ні перестрибнути сторінку, ні
// здати тест двічі.
async function busy(job) {
  if(!S || S.busy) return;
  var mine = S;
  mine.busy = true;
  mine.ui.box.classList.add('mq-busy');
  try { await job(); }
  catch(e) { if(S === mine) await onError(e); }
  finally { mine.busy = false; mine.ui.box.classList.remove('mq-busy'); }
}

async function onError(e) {
  if(S.live && isStale(e)) {
    await loadPage(S.page);
    status('Сторінку змінено в іншому вікні. Показую збережене в Moodle.', true);
    return;
  }
  if(S.live && isClosed(e)) { await showResult(S.attempt.id); return; }
  if(S.live) { status(e.message, true); return; }
  showMessage(e.message);
}

// ── ВІКНО ────────────────────────────────────────────────
function buildUi() {
  var ov = el('div', 'sheet-ov mq-ov');
  var box = el('div', 'sheet mq-sheet');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  var head = el('div', 'sheet-head');
  var title = el('div', 'sheet-title', 'Тест');
  var timer = el('div', 'mq-timer');
  timer.hidden = true;
  timer.setAttribute('role', 'timer');
  var x = el('button', 'sheet-x', '✕');
  x.type = 'button';
  x.setAttribute('aria-label', 'Закрити');
  x.addEventListener('click', close);
  head.append(title, timer, x);
  var chips = el('div', 'mq-chips');
  chips.hidden = true;
  var body = el('div', 'sheet-body');
  var foot = el('div', 'mq-foot');
  var save = el('div', 'mq-save');
  save.setAttribute('aria-live', 'polite');
  var acts = el('div', 'mq-acts');
  foot.append(save, acts);
  foot.hidden = true;
  var tally = el('div', 'mq-tally');
  tally.hidden = true;
  box.append(head, chips, tally, body, foot);
  ov.appendChild(box);
  ov.addEventListener('click', function(e){ if(e.target === ov && S && !S.live) close(); });
  body.addEventListener('input', markDirty);
  body.addEventListener('change', markDirty);
  document.body.appendChild(ov);
  ov.style.display = 'flex';
  return { ov: ov, box: box, title: title, timer: timer, chips: chips, tally: tally, body: body, foot: foot, save: save, acts: acts };
}

function clearBody() { S.ui.body.replaceChildren(); S.ui.body.scrollTop = 0; }
function loading() {
  clearBody();
  var l = el('div', 'loading');
  l.append(el('div', 'spinner'), 'Завантаження...');
  S.ui.body.appendChild(l);
}
function moodleLink(text, cls) {
  var a = el('a', 'btn ' + (cls || ''), text || 'Відкрити в Moodle ↗');
  a.href = S.url; a.target = '_blank'; a.rel = 'noopener';
  return a;
}
function setLive(on) {
  S.live = on;
  if(!on) {
    clearTimeout(S.saveTimer);
    clearInterval(S.tick);
    S.ui.timer.hidden = true;
    S.ui.chips.hidden = S.ui.tally.hidden = true;
  }
}
function showMessage(text) {
  setLive(false);
  S.view = 'message';
  clearBody();
  S.ui.foot.hidden = true;
  S.ui.body.appendChild(el('p', 'mq-msg', text));
  var row = el('div', 'mq-start');
  row.append(btn('Спробувати ще раз', '', function(){ open(S.cmid, S.url); }), moodleLink());
  S.ui.body.appendChild(row);
}

async function close() {
  if(!S) return;
  if(S.live) {
    var ok = !S.dirty || await autosave();
    if(!S) return;
    var msg = ok ? 'Вийти з тесту? Відповіді збережено, спроба лишається відкритою.' : 'Останні відповіді НЕ збережено: немає зв\'язку. Усе одно вийти?';
    if(ok && S.endsAt) msg += ' Час при цьому йде далі.';
    if(!window.confirm(msg)) return;
  }
  reset();
}
function reset() {
  if(!S) return;
  clearTimeout(S.saveTimer);
  clearInterval(S.tick);
  S.ui.ov.remove();
  document.body.classList.remove('mq-lock');
  S = null;
}

// ── ПЕРЕД СПРОБОЮ ────────────────────────────────────────
async function open(cmid, url) {
  if(S && S.live) return;
  reset();
  S = { cmid: cmid, url: url, live: false, dirty: false, page: 0, view: 'start', queue: Promise.resolve(), password: '' };
  S.ui = buildUi();
  document.body.classList.add('mq-lock');
  loading();
  var mine = S;
  try {
    var fns = await allowedFns();
    if(S !== mine) return;
    var missing = NEED_FNS.filter(function(f){ return !fns.has(f); });
    if(missing.length) {
      console.info('[quiz] Moodle не дозволяє:', missing.join(', '));
      showMessage('Moodle не дозволяє проходити тести поза своїм сайтом. Відкрий його там.');
      return;
    }
    var cm = (await call('core_course_get_course_module', { cmid: cmid })).cm;
    var list = await call('mod_quiz_get_quizzes_by_courses', { 'courseids[0]': cm.course });
    var quiz = (list.quizzes || []).filter(function(q){ return +q.coursemodule === +cmid; })[0];
    if(!quiz) throw fail('Moodle не показує цей тест. Можливо, його ще не відкрито.');
    var attemptsFn = fns.has('mod_quiz_get_user_quiz_attempts') ? 'mod_quiz_get_user_quiz_attempts' : 'mod_quiz_get_user_attempts';
    var got = await Promise.all([
      call('mod_quiz_get_quiz_access_information', { quizid: quiz.id }),
      call('mod_quiz_get_attempt_access_information', { quizid: quiz.id, attemptid: 0 }),
      call(attemptsFn, { quizid: quiz.id, status: 'all' })
    ]);
    if(S !== mine) return;
    S.quiz = quiz; S.access = got[0]; S.attAccess = got[1]; S.attempts = got[2].attempts || [];
    call('mod_quiz_view_quiz', { quizid: quiz.id }).catch(function(){});
    renderStart();
  } catch(e) { if(S === mine) showMessage(e.message); }
}

function gradeText(att) {
  var q = S.quiz;
  if(att.sumgrades == null || !q.sumgrades || !q.grade) return '';
  var dp = q.decimalpoints != null ? q.decimalpoints : 2;
  return (+(att.sumgrades / q.sumgrades * q.grade).toFixed(dp)) + ' з ' + (+q.grade);
}

function renderStart() {
  var q = S.quiz, acc = S.access;
  setLive(false);
  S.view = 'start';
  S.ui.title.textContent = q.name;
  S.ui.foot.hidden = true;
  clearBody();
  var body = S.ui.body;
  var openAtt = S.attempts.filter(function(a){ return a.state === 'inprogress' || a.state === 'overdue'; })[0];

  if(q.intro) {
    var intro = el('div', 'mq-body mq-intro');
    copyInto(new DOMParser().parseFromString(q.intro, 'text/html').body, intro, { readonly: true });
    if(intro.textContent.trim() || intro.querySelector('img')) { body.appendChild(intro); renderMath(intro); }
  }

  var facts = el('dl', 'mq-facts');
  var fact = function(k, v){ facts.append(el('dt', '', k), el('dd', '', v)); };
  if(q.timelimit) fact('Час на тест', duration(q.timelimit));
  fact('Спроби', q.attempts ? S.attempts.length + ' з ' + q.attempts + ' використано' : 'без обмежень');
  if(q.timeclose) fact('Закривається', when(q.timeclose));
  if(q.navmethod === 'sequential') fact('Порядок', 'тільки вперед, повернутися до питання не можна');
  body.appendChild(facts);

  var done = S.attempts.filter(function(a){ return a !== openAtt; });
  if(done.length) {
    var ul = el('div', 'mq-attempts');
    done.forEach(function(a){
      var row = el('div', 'mq-attempt');
      row.appendChild(el('span', '', 'Спроба ' + a.attempt + (a.timefinish ? ' · ' + when(a.timefinish) : '')));
      var g = gradeText(a);
      if(g) row.appendChild(el('b', '', g));
      if(acc.canreviewmyattempts && a.state === 'finished') row.appendChild(btn('Переглянути', '', function(){ busy(function(){ return showResult(a.id); }); }));
      ul.appendChild(row);
    });
    body.appendChild(ul);
  }

  var foreign = (acc.activerulenames || []).filter(function(r){ return OK_RULES.indexOf(r) === -1; });
  var stop = (acc.preventaccessreasons || []).slice();
  if(!openAtt) stop = stop.concat(S.attAccess.preventnewattemptreasons || []);
  var row = el('div', 'mq-start');
  if(foreign.length) {
    body.appendChild(el('p', 'mq-msg', 'Викладач увімкнув для цього тесту захист, який працює лише в самому Moodle. Пройди його там.'));
  } else if(!q.hasquestions && q.hasquestions != null) {
    body.appendChild(el('p', 'mq-msg', 'У тесті ще немає питань.'));
  } else if(stop.length || !acc.canattempt) {
    body.appendChild(el('p', 'mq-msg', stop.map(plain).filter(Boolean).join(' ') || 'Зараз цей тест пройти не можна.'));
  } else {
    var pass = null;
    if((acc.activerulenames || []).indexOf('quizaccess_password') !== -1) {
      var lab = el('label', 'mq-pass', 'Пароль тесту (дає викладач)');
      pass = el('input', 'tb-input');
      pass.type = 'text'; pass.autocomplete = 'off'; pass.setAttribute('autocapitalize', 'off'); pass.spellcheck = false;
      lab.appendChild(pass);
      body.appendChild(lab);
    }
    if(!openAtt && q.timelimit) body.appendChild(el('p', 'mq-warn', 'Час піде одразу після старту, зупинити його не можна.'));
    row.appendChild(btn(openAtt ? 'Продовжити спробу' : 'Почати спробу', 'a', function(){
      S.password = pass ? pass.value : '';
      busy(function(){ return begin(openAtt); });
    }));
  }
  row.appendChild(moodleLink());
  body.appendChild(row);
  S.ui.startError = el('p', 'mq-err');
  body.appendChild(S.ui.startError);
}

// ── СПРОБА ───────────────────────────────────────────────
async function begin(openAtt) {
  S.ui.startError.textContent = '';
  try {
    var att = openAtt;
    if(!att) {
      var r = await call('mod_quiz_start_attempt', pre({ quizid: S.quiz.id }));
      if(!r.attempt || !r.attempt.id) throw fail(plain((r.warnings || []).map(function(w){ return w.message; }).join(' ')) || 'Moodle не почав спробу.');
      att = r.attempt;
      if(att.timestart) skew = att.timestart * 1000 - Date.now();
    }
    S.attempt = att;
    S.pages = 0;
    S.slotPage = {};
    var page = 0;
    String(att.layout || '').split(',').forEach(function(x){
      if(x === '0' || x === '') { page++; return; }
      S.slotPage[x] = page;
      S.pages = page + 1;
    });
    var acc = await call('mod_quiz_get_attempt_access_information', { quizid: S.quiz.id, attemptid: att.id });
    S.endsAt = acc.endtime ? acc.endtime * 1000 : 0;
    // Першу сторінку читаємо ще до того, як оголосити спробу живою:
    // неправильний пароль виявиться саме тут.
    if(att.state === 'overdue') { setLive(true); await showSummary(); }
    else await loadPage(att.currentpage || 0);
    startTimer();
  } catch(e) {
    if(S.live) { await onError(e); return; }
    S.ui.startError.textContent = e.message;
  }
}

function startTimer() {
  clearInterval(S.tick);
  if(!S.endsAt) return;
  S.ui.timer.hidden = false;
  var step = function(){
    if(!S || !S.live) return;
    var left = (S.endsAt - (Date.now() + skew)) / 1000;
    S.ui.timer.textContent = clock(left);
    S.ui.timer.classList.toggle('low', left < 300);
    // Здаємо на три секунди раніше: частина тестів відповіді, що прийшли
    // після дзвінка, просто відкидає.
    if(left <= 3 && !S.timeup) { S.timeup = true; timeUp(); }
  };
  step();
  S.tick = setInterval(step, 1000);
}

async function timeUp() {
  status('Час вийшов. Здаю тест…');
  var mine = S;
  for(var i = 0; i < 5 && S === mine && S.live; i++) {
    try { await process([], true, true); await showResult(S.attempt.id); return; }
    catch(e) {
      if(S !== mine) return;
      if(isClosed(e)) { await showResult(S.attempt.id); return; }
      if(e.code !== 'network') { status(e.message, true); break; }
      status('Час вийшов, але немає зв\'язку. Пробую здати ще раз…', true);
      await new Promise(function(ok){ setTimeout(ok, 3000); });
    }
  }
  if(S === mine && S.live) await showSummary().catch(function(e){ status(e.message, true); });
}

async function loadPage(p) {
  var d = await call('mod_quiz_get_attempt_data', pre({ attemptid: S.attempt.id, page: p }));
  S.attempt = Object.assign({}, S.attempt, d.attempt);
  S.page = p;
  S.next = d.nextpage;
  S.view = 'page';
  S.dirty = false;
  setLive(true);
  S.ui.title.textContent = S.quiz.name;
  clearBody();
  (d.questions || []).forEach(function(q){ S.ui.body.appendChild(buildQuestion(q, false)); });
  renderMath(S.ui.body);
  S.ui.foot.hidden = false;
  if(S.endsAt) S.ui.timer.hidden = false;
  drawPageButtons();
  // Moodle запам'ятовує, де студент зупинився, а в тестах «тільки вперед»
  // за цим же записом не дає повернутися.
  await call('mod_quiz_view_attempt', pre({ attemptid: S.attempt.id, page: p })).catch(function(){});
  refreshChips();
}

function drawPageButtons() {
  var acts = S.ui.acts;
  acts.replaceChildren();
  var free = S.quiz.navmethod !== 'sequential';
  if(free && S.page > 0) acts.appendChild(btn('‹ Назад', '', function(){ goPage(S.page - 1); }));
  if(S.pages > 1) acts.appendChild(el('span', 'mq-pos', (S.page + 1) + ' / ' + S.pages));
  if(S.next != null && S.next > -1) acts.appendChild(btn('Далі ›', 'a', function(){ goPage(S.next); }));
  else acts.appendChild(btn('Завершити…', 'a', function(){ busy(async function(){ await process(); await showSummary(); }); }));
}

function goPage(p) { busy(async function(){ await process(); await loadPage(p); }); }
function submitThenReload(extra) { busy(async function(){ await process(extra); await loadPage(S.page); }); }

// Номери питань угорі: де відповідь уже є, де ще ні.
function refreshChips() {
  var mine = S;
  if(S.quiz.navmethod === 'sequential') return;
  call('mod_quiz_get_attempt_summary', pre({ attemptid: S.attempt.id })).then(function(r){
    if(S !== mine || !S.live || S.view !== 'page') return;
    var qs = (r.questions || []).filter(function(q){ return q.type !== 'description'; });
    if(qs.length < 2) return;
    S.ui.chips.replaceChildren();
    S.chipState = {};
    qs.forEach(function(q){
      var page = S.slotPage[q.slot];
      var num = String(q.questionnumber || q.number || q.slot);
      var b = el('button', 'mq-chip' + (page === S.page ? ' here' : ''), num);
      b.type = 'button';
      b.dataset.slot = q.slot;
      b.dataset.num = num;
      if(page === S.page) b.setAttribute('aria-current', 'true');
      b.appendChild(el('i'));
      S.chipState[q.slot] = stateOf(q);
      b.addEventListener('click', function(){ if(page !== S.page) goPage(page); });
      S.ui.chips.appendChild(b);
    });
    S.ui.chips.hidden = false;
    paintChips();
    var here = S.ui.chips.querySelector('.here');
    if(here) S.ui.chips.scrollLeft = here.offsetLeft - S.ui.chips.clientWidth / 2;
  }).catch(function(){});
}

// Чи є відповідь: 'yes', 'part' (дано не все) або 'no'. До здачі Moodle
// надсилає stateclass, а поле state — лише коли вже можна показувати
// правильність; спиратися тільки на state означало вважати всі питання
// порожніми.
function stateOf(q) {
  var st = String(q.stateclass || q.state || '');
  if(/^(invalidanswer|invalid)$/.test(st)) return 'part';
  if(!st || /^(notyetanswered|notanswered|todo|notstarted|unprocessed|gaveup|blocked)$/.test(st)) return 'no';
  return 'yes';
}
function answered(q) { return stateOf(q) === 'yes'; }

// Те саме для питання, що зараз на екрані, — просто з полів, щоб номер
// змінювався від дотику, а не після відповіді сервера.
function stateOnScreen(box) {
  var filled = 0, total = 0, groups = {};
  box.querySelectorAll('input[name],select[name],textarea[name]').forEach(function(f){
    if(f.type === 'hidden') return;
    if(f.type === 'radio' || f.type === 'checkbox') {
      var key = f.type === 'radio' ? f.name : 'checkbox';
      groups[key] = groups[key] || (f.checked && f.value !== '-1');
      return;
    }
    total++;
    if(f.tagName === 'SELECT' ? (f.value !== '' && f.value !== '0') : f.value.trim() !== '') filled++;
  });
  Object.keys(groups).forEach(function(k){ total++; if(groups[k]) filled++; });
  return !filled ? 'no' : (filled < total ? 'part' : 'yes');
}

var CHIP = { yes: ['ok', '✓', 'є відповідь'], part: ['part', '…', 'відповідь неповна'], no: ['', '', 'без відповіді'] };
function paintChips() {
  if(!S || !S.chipState) return;
  S.ui.body.querySelectorAll('.mq[data-slot]:not([data-skip])').forEach(function(box){
    if(S.chipState[box.dataset.slot]) S.chipState[box.dataset.slot] = stateOnScreen(box);
  });
  var count = { yes: 0, part: 0, no: 0 };
  S.ui.chips.querySelectorAll('.mq-chip').forEach(function(b){
    var st = S.chipState[b.dataset.slot], c = CHIP[st];
    count[st]++;
    b.classList.toggle('ok', st === 'yes');
    b.classList.toggle('part', st === 'part');
    b.querySelector('i').textContent = c[1];
    b.title = 'Питання ' + b.dataset.num + ': ' + c[2];
    b.setAttribute('aria-label', b.title);
  });
  S.ui.tally.replaceChildren(el('span', 'yes', '✓ Відповіли: ' + count.yes));
  if(count.part) S.ui.tally.appendChild(el('span', 'part', '… Неповні: ' + count.part));
  S.ui.tally.appendChild(el('span', '', count.no ? 'Без відповіді: ' + count.no : 'Усі питання пройдено'));
  S.ui.tally.hidden = false;
}

async function showSummary() {
  var r = await call('mod_quiz_get_attempt_summary', pre({ attemptid: S.attempt.id }));
  S.view = 'summary';
  clearBody();
  S.ui.chips.hidden = S.ui.tally.hidden = true;
  var qs = (r.questions || []).filter(function(q){ return q.type !== 'description'; });
  var empty = qs.filter(function(q){ return !answered(q); });
  var body = S.ui.body;
  body.appendChild(el('p', empty.length ? 'mq-warn' : 'mq-msg', empty.length
    ? 'Без відповіді або неповні: ' + empty.map(function(q){ return q.questionnumber || q.number || q.slot; }).join(', ')
    : 'На всі питання є відповідь.'));
  var list = el('div', 'mq-attempts');
  var free = S.quiz.navmethod !== 'sequential' && S.attempt.state !== 'overdue';
  qs.forEach(function(q){
    var row = el('div', 'mq-attempt');
    row.append(el('span', '', 'Питання ' + (q.questionnumber || q.number || q.slot)), el('span', answered(q) ? 'mq-yes' : 'mq-no', { yes: '✓ Є відповідь', part: '… Неповна', no: 'Без відповіді' }[stateOf(q)]));
    if(free) row.appendChild(btn('Відкрити', '', function(){ busy(function(){ return loadPage(S.slotPage[q.slot]); }); }));
    list.appendChild(row);
  });
  body.appendChild(list);
  S.ui.foot.hidden = false;
  drawFinish(free, false);
}

function drawFinish(free, sure) {
  var acts = S.ui.acts;
  acts.replaceChildren();
  if(!sure) {
    if(free) acts.appendChild(btn('‹ До питань', '', function(){ busy(function(){ return loadPage(S.page); }); }));
    acts.appendChild(btn('Здати тест', 'a', function(){ drawFinish(free, true); }));
    return;
  }
  acts.append(
    el('span', 'mq-sure', 'Здати остаточно? Змінити відповіді вже не вийде.'),
    btn('Ні', '', function(){ drawFinish(free, false); }),
    btn('Так, здати', 'a', function(){ busy(async function(){ await process([], true, false); await showResult(S.attempt.id); }); })
  );
}

// ── РЕЗУЛЬТАТ ────────────────────────────────────────────
async function showResult(attemptid) {
  var justDone = S.live;
  setLive(false);
  S.dirty = false;
  S.view = 'result';
  loading();
  S.ui.foot.hidden = true;
  var r = null, why = '';
  try { r = await call('mod_quiz_get_attempt_review', { attemptid: attemptid, page: -1 }); }
  catch(e) { why = e.message; }
  if(!S) return;
  clearBody();
  var body = S.ui.body;
  if(justDone) body.appendChild(el('p', 'mq-done', '✅ Тест здано'));
  if(!r) {
    body.appendChild(el('p', 'mq-msg', (justDone ? 'Результат поки закритий. ' : '') + why));
  } else {
    if(r.grade !== '' && r.grade != null && !isNaN(parseFloat(r.grade))) {
      var g = el('div', 'mq-grade');
      g.append(el('b', '', String(+parseFloat(r.grade).toFixed(S.quiz.decimalpoints != null ? S.quiz.decimalpoints : 2))), ' з ' + (+S.quiz.grade));
      body.appendChild(g);
    }
    (r.questions || []).forEach(function(q){ body.appendChild(buildQuestion(q, true)); });
    renderMath(body);
  }
  var row = el('div', 'mq-start');
  row.append(btn('До тесту', '', function(){ open(S.cmid, S.url); }), moodleLink());
  body.appendChild(row);
  // Зданий тест має зникнути з активних дедлайнів без ручного оновлення.
  if(justDone && typeof loadDeadlines === 'function') Promise.resolve(loadDeadlines()).catch(function(){});
}

// ── ПОДІЇ СТОРІНКИ ───────────────────────────────────────
// Телефон може закрити вкладку у фоні, тож зберігаємо, щойно її сховали.
document.addEventListener('visibilitychange', function(){ if(document.hidden && S && S.live && S.dirty) autosave(); });
window.addEventListener('beforeunload', function(e){ if(S && S.live && S.dirty) { e.preventDefault(); e.returnValue = ''; } });
document.addEventListener('keydown', function(e){ if(e.key === 'Escape' && S) { e.stopImmediatePropagation(); close(); } }, true);

window.StudentQuiz = { open: open, reset: function(){ reset(); fnsPromise = null; } };
})();
