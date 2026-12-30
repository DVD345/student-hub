
var MOODLE = 'https://moodle-proxy.dvdkunec.workers.dev';
let token='', userData={}, allDl=[], courses=[], group={}, userRole='student';
let unsubs=[], cachedFiles=[], cachedMats=[], currentChatRoom=null, chatUnsub=null;
let cvMode='grid', csMode='name';
var _chatUsers = [];
var _chatDmRooms = [];
var _pingAudioCtx = null;
(function _unlockPingAudio(){
  function unlock(){
    if(!_pingAudioCtx){
      try{ _pingAudioCtx = new (window.AudioContext||window.webkitAudioContext)(); }catch(e){ return; }
    }
    if(_pingAudioCtx.state==='suspended') _pingAudioCtx.resume().catch(function(){});
  }
  ['pointerdown','keydown','touchstart'].forEach(function(evt){
    document.addEventListener(evt, unlock, {passive:true});
  });
})();
var _offlineMode = false;
var _guestMode = false;
var GUEST_RESTRICTED = ['deadlines','courses','grades','files','materials','chat','notes','assistant','notifications','admin'];
var GUEST_SECTION_INFO = {
  deadlines: { ico:'<i class=ic-alarm-clock></i>', title:'Дедлайни', text:'Тут ви побачите всі актуальні завдання та терміни здачі, підтягнуті прямо з Moodle.' },
  courses: { ico:'<i class=ic-book-open></i>', title:'Курси', text:'Список ваших курсів з Moodle з матеріалами та посиланнями на кожен.' },
  grades: { ico:'<i class=ic-graduation-cap></i>', title:'Оцінки', text:'Всі ваші оцінки за курсами, зведені в одну зручну таблицю.' },
  files: { ico:'<i class=ic-folder></i>', title:'Файли', text:'Спільні файли вашої групи — можна завантажувати й ділитися своїми.' },
  materials: { ico:'<i class=ic-file-text></i>', title:'Матеріали', text:'Конспекти, шпаргалки та інші матеріали, якими поділилась група.' },
  chat: { ico:'<i class=ic-message-circle></i>', title:'Чати', text:'Спілкування з групою та факультетом у реальному часі.' },
  notes: { ico:'<i class=ic-notebook-pen></i>', title:'Нотатки', text:'Ваші особисті нотатки — доступні лише вам після входу.' },
  assistant: { ico:'<i class=ic-bot></i>', title:'Асистент', text:'AI-асистент, який допоможе розібратися з навчальними питаннями.' },
  notifications: { ico:'<i class=ic-bell></i>', title:'Сповіщення', text:'Сповіщення про нові дедлайни, файли та повідомлення в чатах.' },
  admin: { ico:'<i class=ic-settings></i>', title:'Адмін-панель', text:'Керування групами та користувачами — доступно лише адміністраторам.' }
};

// ── XSS PROTECTION ──
// Для тексту всередині onclick="fn('…')". escHtml тут не рятує: браузер
// спершу перетворює &#039; назад на лапку, а вже потім виконує код, тож
// чужий текст з лапкою ставав частиною коду. Тут усе небезпечне
// записується як \uXXXX і лишається просто текстом.
function escJs(t) {
  return (t == null ? '' : String(t)).replace(/[^\p{L}\p{N} _.,:;!?@()\/=+*%#-]/gu, function(ch) {
    return Array.from({ length: ch.length }, function(_, i) {
      return '\\u' + ch.charCodeAt(i).toString(16).padStart(4, '0');
    }).join('');
  });
}
function escHtml(t) { return (t==null?'':String(t)).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#039;'); }

// ══════════════════════════════════════════════
// ✅ IMPROVEMENT 1: Debounced batch renderer
// Replaces multiple sequential applyDlFilter() + renderDashDl() + renderDashWidgets() + renderCalendar() calls
// ══════════════════════════════════════════════
var _renderTimer = null;
function scheduleRender() {
  clearTimeout(_renderTimer);
  _renderTimer = setTimeout(function() {
    applyDlFilter();
    renderDashDl();
    renderDashWidgets();
    _renderDeadlineSmartPanels();
    renderCalendar();
    _renderCalNotesInDeadlines();
  }, 50);
}

// ✅ IMPROVEMENT 3: Generic debounce utility
function debounce(fn, ms) {
  var t;
  return function() {
    var args = arguments;
    clearTimeout(t);
    t = setTimeout(function(){ fn.apply(null, args); }, ms);
  };
}

function openSafeUrl(url) {
  if(!url || url === '#') return;
  var raw = String(url).trim();
  if(!/^(https?:|mailto:|tel:)/i.test(raw)) return;
  if(openQuizLink(raw)) return;
  window.open(raw, '_blank', 'noopener,noreferrer');
}

// Тест Moodle відкриваємо у себе (quiz.js). Файл великий і потрібен
// рідко, тож вантажиться з першим відкритим тестом. Не вийшло — звичайне
// посилання на Moodle, як і було.
var _quizScript = null;
function openQuizLink(url) {
  var m = /^https:\/\/do\.kart\.edu\.ua\/mod\/quiz\/view\.php\?(?:[^#]*&)?id=(\d+)/.exec(String(url || ''));
  if(!m || !token || _guestMode) return false;
  if(!_quizScript) {
    _quizScript = new Promise(function(ok, fail){
      var s = document.createElement('script');
      s.src = 'quiz.js?v=' + (typeof APP_BUILD !== 'undefined' ? APP_BUILD : '1');
      s.onload = ok; s.onerror = fail;
      document.head.appendChild(s);
    });
  }
  _quizScript.then(function(){ StudentQuiz.open(+m[1], url); }, function(){
    _quizScript = null;
    window.open(url, '_blank', 'noopener,noreferrer');
  });
  return true;
}

const SAFE_UPLOAD_EXTS = new Set(['png','jpg','jpeg','gif','webp','pdf','doc','docx','xls','xlsx','ppt','pptx','txt','zip']);
function isSafeUploadFile(file) {
  if(!file || !file.name) return false;
  var ext = String(file.name).split('.').pop().toLowerCase();
  return SAFE_UPLOAD_EXTS.has(ext);
}

// ── COURSE CALC ──
function calcCourse(entryYear) {
  const now = new Date();
  const acadYear = now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
  return Math.min(Math.max(acadYear - entryYear + 1, 1), 6);
}
function getGroupCourse(g) {
  if(g.manualCourse) return g.manualCourse;
  if(g.entryYear) return calcCourse(g.entryYear);
  return g.course || '?';
}

// ── ROLES ──
var ROLES = { superadmin:'Супер-адмін', admin:'Адмін', moderator:'Модератор', student:'Студент' };
var ROLE_COLORS = { superadmin:'#e05050', admin:'#f0a030', moderator:'#f0c040', student:'#40d080' };
function canAdmin() { return ['superadmin','admin'].includes(userRole); }
function canMod() { return ['superadmin','admin','moderator'].includes(userRole); }

// ── AUDIT LOG ──
var ADMIN_ACTION_LABELS = {
  set_role: 'Змінив(ла) роль',
  delete_group: 'Видалив(ла) групу',
  ban_user: 'Заблокував(ла) користувача',
  unban_user: 'Розблокував(ла) користувача',
  delete_message: 'Видалив(ла) повідомлення',
  delete_file: 'Видалив(ла) файл',
  publish_announcement: 'Опублікував(ла) оголошення',
  clear_announcement: 'Зняв(ла) оголошення',
  login: 'Зайшов(ла) на сайт',
  upload_file: 'Завантажив(ла) файл',
  add_material: 'Додав(ла) матеріал',
  create_group: 'Створив(ла) групу'
};
// Icons make the log skimmable once logins are mixed in with the rarer
// administrative actions.
var ADMIN_ACTION_ICONS = {
  set_role: '<i class=ic-sliders-horizontal></i>', delete_group: '<i class=ic-trash-2></i>', ban_user: '<i class=ic-ban></i>', unban_user: '<i class=ic-circle-check></i>',
  delete_message: '<i class=ic-trash-2></i>', delete_file: '<i class=ic-trash-2></i>', publish_announcement: '<i class=ic-megaphone></i>',
  clear_announcement: '<i class=ic-bell-off></i>', login: '<i class=ic-log-in></i>', upload_file: '<i class=ic-folder></i>',
  add_material: '<i class=ic-file-text></i>', create_group: '<i class=ic-school></i>'
};
function _rememberedUser(key) {
  try { return localStorage.getItem(key) || ''; } catch(e) { return ''; }
}
async function logAdminAction(action, detail) {
  if(!window._db) return;
  try {
    const {collection,addDoc}=window._fb;
    await addDoc(collection(window._db,'auditLog'), {
      action, detail: detail||'',
      actorId: String((userData&&userData.userid)||_rememberedUser('sh_uid')||''),
      // Falls back to the remembered name so a degraded start does not
      // write an anonymous "?" into the log.
      actorName: (userData&&userData.fullname)||_rememberedUser('sh_name')||'?',
      ts: Date.now()
    });
  } catch(e) {
    // Swallowing this meant admin actions could silently never reach the
    // log while the panel looked fine. Failing to log must not break the
    // action itself, but it must not be invisible either.
    console.error('[admin] could not write auditLog entry:', (e && e.code) || '', e && e.message);
  }
}
var _adminGroups = [];
var _allAdminUsers = [];

// ── AUTH ──
async function doLogin() {
  const username = document.getElementById('li').value.trim();
  const password = document.getElementById('lp').value;
  const btn = document.getElementById('login-btn');
  const err = document.getElementById('lerr');
  err.style.display='none';
  if (!username||!password) { showErr('Введіть логін та пароль'); return; }
  // Whoever used this browser last may have closed the tab instead of
  // signing out. Drop their identity before a different account signs in,
  // so nothing of theirs can be inherited.
  try { ['sh_uid','sh_role','sh_role_uid','sh_name'].forEach(function(k){ localStorage.removeItem(k); }); } catch(e) {}
  try { sessionStorage.removeItem('sh_login_logged'); } catch(e) {}
  userRole = 'student';
  btn.disabled=true; btn.textContent='Входимо...';
  let loginTimeout = null;
  try {
    const ctrl = new AbortController();
    loginTimeout = setTimeout(function(){ ctrl.abort(); }, 12000);
    const r = await fetch(MOODLE+'/login/token.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username, password, service: 'moodle_mobile_app' }),
      signal: ctrl.signal
    });
    clearTimeout(loginTimeout);
    const d = await r.json();
    if (!d.token) {
      if(_isTransientMoodleLoginError(d) && await _tryCachedLogin(username)) return;
      showErr(d.error || 'Невірний логін або пароль'); btn.disabled=false; btn.textContent='Увійти'; return;
    }
    _offlineMode = false;
    token = d.token;

    btn.textContent='Визначаємо групу...';
    const siteData = await moodleCall('core_webservice_get_site_info');

    const roles = Array.isArray(siteData.roles) ? siteData.roles : [];
    const teacherShortnames = ['teacher','editingteacher','coursecreator','manager'];
    const isTeacher = roles.some(r =>
      teacherShortnames.includes((r.shortname||'').toLowerCase()) || [1,2,3,4].includes(Number(r.roleid))
    );
    if (isTeacher) {
      token = '';
      showErr('Цей портал лише для студентів. Викладачі не можуть увійти.');
      btn.disabled=false; btn.textContent='Увійти'; return;
    }

    await _upgradeToMoodleAuth(token);

    const userId = siteData.userid;
    let moodleGroupName = null;
    let moodleFaculty = null;
    // The cohort id is the only stable handle Moodle gives us. Names get
    // retyped and reformatted, and every variation used to become another
    // group; the id does not change, so everyone in one Moodle cohort
    // lands in one group here regardless of how it is written.
    let moodleCohortId = null;

    try {
      const cohorts = await moodleCall('core_cohort_get_user_cohorts', { userid: userId });
      if(Array.isArray(cohorts) && cohorts.length) {
        moodleGroupName = cohorts[0].name || cohorts[0].idnumber;
        moodleCohortId = cohorts[0].id != null ? String(cohorts[0].id) : null;
        moodleFaculty = cohorts[0].description || cohorts[0].theme || null;
        if(moodleFaculty) moodleFaculty = moodleFaculty.replace(/<[^>]*>/g,'').trim() || null;
        console.info('[group] Moodle cohort: "' + moodleGroupName + '" (id ' + moodleCohortId + ')');
      }
    } catch(e) { console.warn('[group] could not read Moodle cohorts:', e && e.message); }

    if(!moodleGroupName) {
      try {
        const enrolledCourses = await moodleCall('core_enrol_get_users_courses', { userid: userId });
        if(Array.isArray(enrolledCourses) && enrolledCourses.length) {
          for(const course of enrolledCourses.slice(0,5)) {
            try {
              const grps = await moodleCall('core_group_get_course_user_groups', { courseid: course.id, userid: userId });
              if(grps && Array.isArray(grps.groups) && grps.groups.length) {
                moodleGroupName = grps.groups[0].name;
                break;
              }
            } catch(e2) {}
          }
        }
      } catch(e) {}
    }

    if(!moodleGroupName) {
      try {
        const enrolledCourses = await moodleCall('core_enrol_get_users_courses', { userid: userId });
        if(Array.isArray(enrolledCourses) && enrolledCourses.length) {
          for(const c of enrolledCourses) {
            const match = (c.fullname||'').match(/\b([А-ЯІЇЄA-Z]{1,5}-?\d{2,4}[А-ЯA-Z]?\d{0,2})\b/i);
            if(match) { moodleGroupName = match[1]; break; }
          }
        }
      } catch(e) {}
    }

    if(!moodleGroupName) {
      await showGroupFallback(token, siteData);
      btn.disabled=false; btn.textContent='Увійти';
      return;
    }

    btn.textContent='Синхронізація...';
    group = await findOrCreateGroup(moodleGroupName, moodleFaculty, moodleCohortId);
    localStorage.setItem('sh_token', token);
    localStorage.removeItem('sh_creds');
    localStorage.setItem('sh_gid', group.id);
    await initApp();

  } catch(e) {
    if(loginTimeout) clearTimeout(loginTimeout);
    console.error('Login error:', e);
    if(await _tryCachedLogin(username)) return;
    showErr('Moodle зараз не відповідає. Кешу для офлайн-входу на цьому пристрої немає.');
  }
  btn.disabled=false; btn.textContent='Увійти';
}

function enterGuestMode() {
  _guestMode = true;
  token = '';
  userData = { fullname: 'Гість' };
  group = { id: null, name: 'Гість' };

  const loginScreen = document.getElementById('screen-login');
  const appScreen = document.getElementById('screen-app');
  loginScreen.classList.remove('active');
  appScreen.classList.add('active');

  document.getElementById('uname').textContent = 'Гість';
  document.getElementById('uav').textContent = 'Г';
  const urole = document.getElementById('urole');
  if(urole) urole.textContent = 'Гість';
  document.getElementById('gpill').textContent = 'Гостьовий перегляд';
  const dashSubHome = document.getElementById('dash-sub-home');
  if(dashSubHome) dashSubHome.textContent = 'Перегляд без входу в акаунт';
  const dashSub = document.getElementById('dash-sub');
  if(dashSub) dashSub.textContent = 'Перегляд без входу в акаунт';
  const dashDlHome = document.getElementById('dash-dl-home');
  if(dashDlHome) dashDlHome.innerHTML = '<div class="empty"><div class="emo"><i class=ic-lock></i></div><p>Увійдіть, щоб побачити дедлайни</p></div>';
  const loginBtn = document.getElementById('guest-login-btn');
  if(loginBtn) loginBtn.style.display = 'inline-flex';

  _applyUiFontScale();
  _applySidebarWidth();
  _initSidebarResizer();
  setupNav();
  _initMovingSliders();
  renderDashboardMiniCalendar();
}

// Swap the anonymous Firebase session for one tied to the real, Moodle-verified uid.
// Safe to fail: on any error we just stay on the anonymous session (same as before).
async function _upgradeToMoodleAuth(moodleToken) {
  // Every outcome is logged under one prefix. While this stayed anonymous
  // the Firebase uid was a random anonymous id, but every document the
  // app writes is keyed by the Moodle userid - so any rule of the shape
  // `request.auth.uid == userId` could never pass. That is one root cause
  // behind auditLog, userSettings and grades all returning
  // permission-denied at once. Two branches used to fail in silence.
  try {
    let resp;
    try {
      resp = await fetch(MOODLE + '/mint-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: moodleToken })
      });
    } catch (netErr) {
      console.error('[auth] mint-token unreachable (network or CORS):', netErr && netErr.message);
      return false;
    }
    let data = null;
    try { data = await resp.json(); } catch (e) { data = null; }
    if (!resp.ok) {
      console.error('[auth] mint-token refused: HTTP ' + resp.status, (data && (data.error || data.message)) || '');
      return false;
    }
    if (!data || !data.token) {
      console.error('[auth] mint-token returned no token:', data);
      return false;
    }
    if (!window._signInWithMoodleCustomToken) {
      console.error('[auth] Firebase auth bridge not ready — the module script has not exposed _signInWithMoodleCustomToken yet.');
      return false;
    }
    const ok = await window._signInWithMoodleCustomToken(data.token);
    if (ok) console.info('[auth] upgraded to Moodle-verified Firebase session');
    else console.error('[auth] signInWithCustomToken did not take effect — session is still anonymous');
    return ok;
  } catch (e) {
    console.error('[auth] upgrade failed, staying anonymous:', (e && e.code) || '', e && e.message);
    return false;
  }
}

function _isTransientMoodleLoginError(data) {
  const msg = String((data && (data.error || data.errorcode || data.message)) || '').toLowerCase();
  return /maintenance|temporar|unavailable|service|тех|обслугов|недоступ|не доступ|відповіда|не відпов|обслуж|сервис/i.test(msg);
}

function _getCachedLoginState(username) {
  try {
    const cachedUserRaw = localStorage.getItem('sh_cache_user');
    const cachedGroupRaw = localStorage.getItem('sh_cache_group');
    if(!cachedUserRaw || !cachedGroupRaw) return null;
    const cachedUser = JSON.parse(cachedUserRaw);
    const cachedGroup = JSON.parse(cachedGroupRaw);
    const cachedUsername = String(cachedUser.username || cachedUser.user || cachedUser.login || '').toLowerCase();
    if(cachedUsername && username && cachedUsername !== String(username).toLowerCase()) return null;
    if(!cachedGroup || !cachedGroup.id) return null;
    return { user: cachedUser, group: cachedGroup };
  } catch(e) {
    return null;
  }
}

async function _tryCachedLogin(username) {
  const cached = _getCachedLoginState(username);
  if(!cached) return false;
  try {
    _offlineMode = true;
    userData = cached.user;
    group = cached.group;
    token = localStorage.getItem('sh_token') || '';
    localStorage.setItem('sh_gid', group.id);
    localStorage.removeItem('sh_creds');
    await initApp();
    _showOfflineBanner('Moodle тимчасово недоступний — відкрито збережені дані', 'refresh');
    return true;
  } catch(e) {
    console.warn('Cached login failed:', e);
    _offlineMode = false;
    return false;
  }
}

// Matching used to be an exact compare after lowercase+trim, so the same
// group written slightly differently became a second group - and a
// duplicate splits the year in two: files, chat and materials are scoped
// by group id, so the two halves stop seeing each other. The groups
// already in the database show exactly this drift: "102-ВРС-Д23",
// "102-ВРС-д25", "Група 103-ОПУТ-Д24".
// Normalisation is for comparison only; whatever the user or Moodle
// actually wrote is what gets stored.
function _normalizeGroupName(name) {
  var s = String(name || '').toLowerCase();
  s = s.replace(/[‐-―−]/g, '-');            // – — ‒ … → -
  s = s.replace(/^\s*(?:група|группа|гр\.?)\s+/, '');      // a leading "Група "
  // Latin lookalikes typed instead of Cyrillic (BPC-24 vs ВРС-24)
  var look = { a:'а', b:'в', c:'с', e:'е', h:'н', i:'і', k:'к',
               m:'м', o:'о', p:'р', t:'т', x:'х', y:'у' };
  s = s.replace(/[abcehikmoptxy]/g, function(ch){ return look[ch] || ch; });
  s = s.replace(/\s+/g, '-');                              // "103 ОПУТ Д24" == "103-ОПУТ-Д24"
  // Latin letters with no Cyrillic lookalike are kept rather than
  // dropped: deleting them would make unrelated names collide.
  s = s.replace(/[^0-9a-zа-яіїєґ-]/g, '');                 // dots, quotes, brackets
  return s.replace(/-+/g, '-').replace(/^-|-$/g, '');
}

async function findOrCreateGroup(name, faculty, cohortId) {
  const { collection, getDocs, addDoc, doc, setDoc } = window._fb;
  const snap = await getDocs(collection(window._db, 'groups'));
  const all = snap.docs.map(d=>({id:d.id,...d.data()}));
  const wanted = _normalizeGroupName(name);
  // Cohort id first - it survives renames. Falls back to the name for
  // groups created before the id was recorded, or when Moodle gave none.
  const existing =
    (cohortId ? all.find(g => g.cohortId != null && String(g.cohortId) === String(cohortId)) : null)
    || all.find(g => (g.name||'').toLowerCase().trim() === name.toLowerCase().trim())
    || (wanted ? all.find(g => _normalizeGroupName(g.name) === wanted) : null);
  if(existing) {
    if((existing.name||'').trim() !== String(name).trim()) {
      console.info('[group] "' + name + '" matched the existing "' + existing.name + '" — not creating a duplicate');
    }
    // Backfill the id so the next login matches on it rather than on the
    // name, and the group stops depending on spelling entirely.
    if(cohortId && existing.cohortId == null) {
      try {
        await setDoc(doc(window._db,'groups',existing.id), { cohortId: String(cohortId) }, { merge: true });
        console.info('[group] linked "' + existing.name + '" to Moodle cohort ' + cohortId);
      } catch(e) { console.warn('[group] could not link the cohort id:', (e && e.code) || '', e && e.message); }
    }
    return existing;
  }

  const now2 = new Date();
  const acadYear = now2.getMonth() >= 7 ? now2.getFullYear() : now2.getFullYear() - 1;
  let course = 1, entryYear = null, manualCourse = null;
  const yearMatch = name.match(/[ДД]?(\d{2})$/i) || name.match(/(\d{4})/);
  if(yearMatch) {
    let yr = parseInt(yearMatch[1]);
    if(yr < 100) yr += 2000;
    course = Math.min(Math.max(acadYear - yr + 1, 1), 6);
    entryYear = yr;
  }
  const newDoc = await addDoc(collection(window._db,'groups'), {
    name, faculty: faculty || '', course, entryYear, manualCourse,
    cohortId: cohortId != null ? String(cohortId) : null,
    createdAt: Date.now(), autoCreated: true
  });
  console.info('[group] created "' + name + '"' + (cohortId ? ' for Moodle cohort ' + cohortId : ' (no Moodle cohort)'));
  if(window._loadGroupsForLogin) window._loadGroupsForLogin();
  return { id: newDoc.id, name, faculty: faculty||'', course, entryYear, cohortId: cohortId != null ? String(cohortId) : null };
}

async function showGroupFallback(tok, siteData) {
  showErr('Не вдалося визначити групу автоматично. Оберіть групу вручну:');
  let sel = document.getElementById('lg-fallback');
  if(!sel) {
    sel = document.createElement('select');
    sel.id = 'lg-fallback';
    sel.className = 'field';
    sel.style.cssText = 'width:100%;background:var(--bg3);border:1px solid var(--border);border-radius:var(--r);padding:11px 13px;color:var(--text);font-family:Inter,sans-serif;font-size:13px;outline:none;margin-top:8px;-webkit-appearance:none;';
    sel.innerHTML = '<option value="">— Оберіть групу —</option>';
    const { collection, getDocs } = window._fb;
    const gsnap = await getDocs(collection(window._db,'groups'));
    const groups = gsnap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(a.name||'').localeCompare(b.name||''));
    groups.forEach(g => { sel.innerHTML += '<option value="'+escHtml(g.id)+'">'+escHtml(g.name)+'</option>'; });
    // A first-year in early September is in no cohort and enrolled in no
    // courses yet, so all three detection strategies come up empty - and
    // this list only ever held groups that already existed, which left
    // them with nothing to pick and no way forward. The automatic path
    // has always created missing groups; this one can too.
    sel.innerHTML += '<option value="__new__">Моєї групи немає — створити</option>';
    document.getElementById('lerr').after(sel);

    const newBox = document.createElement('div');
    newBox.style.cssText = 'display:none;margin-top:8px;';
    const fieldCss = 'width:100%;background:var(--bg3);border:1px solid var(--border);border-radius:var(--r);padding:11px 13px;color:var(--text);font-family:Inter,sans-serif;font-size:13px;outline:none;-webkit-appearance:none;';
    const nameInp = document.createElement('input');
    nameInp.type = 'text';
    nameInp.placeholder = 'Назва групи, напр. 103-ОПУТ-Д24';
    nameInp.setAttribute('autocomplete','off');
    nameInp.style.cssText = fieldCss;
    const facSel = document.createElement('select');
    facSel.style.cssText = fieldCss + 'margin-top:8px;';
    const faculties = [];
    groups.forEach(g => { if(g.faculty && faculties.indexOf(g.faculty) === -1) faculties.push(g.faculty); });
    facSel.innerHTML = '<option value="">— Факультет (необов\'язково) —</option>' +
      faculties.sort().map(f => '<option value="'+escHtml(f)+'">'+escHtml(f)+'</option>').join('');
    newBox.appendChild(nameInp);
    newBox.appendChild(facSel);
    sel.after(newBox);

    sel.onchange = function(){
      newBox.style.display = sel.value === '__new__' ? 'block' : 'none';
      if(sel.value === '__new__') nameInp.focus();
    };

    const confirmBtn = document.createElement('button');
    confirmBtn.className = 'btn-primary';
    confirmBtn.style.marginTop = '8px';
    confirmBtn.textContent = 'Продовжити';
    const finish = async (gid) => {
      sel.remove(); newBox.remove(); confirmBtn.remove();
      localStorage.setItem('sh_token', tok);
      localStorage.setItem('sh_gid', gid);
      await initApp();
    };
    const reset = () => { confirmBtn.disabled = false; confirmBtn.textContent = 'Продовжити'; };
    confirmBtn.onclick = async () => {
      const gid = sel.value;
      if(!gid) { showErr('Оберіть групу'); return; }
      confirmBtn.disabled = true; confirmBtn.textContent = 'Входимо...';
      try {
        if(gid === '__new__') {
          const name = nameInp.value.trim().replace(/\s+/g,' ');
          // Now that students may create groups themselves, the shape is
          // checked before anything reaches the database: a real group is
          // something like 103-ОПУТ-Д24 - digits for the number and the
          // year, letters for the speciality. This stops most of the
          // junk without being clever about it.
          if(name.length < 3 || name.length > 40 || !/\d/.test(name) || (name.match(/[а-яіїєґa-z]/gi) || []).length < 2) {
            showErr('Назва не схожа на групу. Введіть її так, як в універі — наприклад 103-ОПУТ-Д24');
            reset(); nameInp.focus(); return;
          }
          // findOrCreateGroup matches an existing name first, so two
          // people typing the same group still land in one.
          group = await findOrCreateGroup(name, facSel.value || '');
          await finish(group.id);
          return;
        }
        const { doc, getDoc } = window._fb;
        const gSnap = await getDoc(doc(window._db,'groups',gid));
        if(!gSnap.exists()) { showErr('Групу не знайдено'); reset(); return; }
        group = { id: gid, ...gSnap.data() };
        await finish(gid);
      } catch(e) {
        console.error('[login] group fallback failed:', (e && e.code) || '', e);
        // Creating the group is the step Firestore rules are most likely
        // to refuse, and the raw English message told the student nothing
        // they could act on.
        if(e && e.code === 'permission-denied') {
          showErr('Створити групу не вдалося — це заборонено налаштуваннями бази. ' +
                  'Попросіть адміністратора додати групу «' + nameInp.value.trim() + '», ' +
                  'після цього вона зʼявиться у списку вище.');
        } else {
          showErr('Не вдалося увійти: ' + (e && e.message ? e.message : 'помилка'));
        }
        reset();
      }
    };
    newBox.after(confirmBtn);
  }
}

function showErr(msg) { const e=document.getElementById('lerr'); e.textContent=msg; e.style.display='block'; }
document.getElementById('lp').addEventListener('keydown', e => { if(e.key==='Enter') doLogin(); });
document.getElementById('li').addEventListener('keydown', e => { if(e.key==='Enter') document.getElementById('lp').focus(); });
function toggleLoginPassword() {
  var input = document.getElementById('lp');
  var btn = document.getElementById('pass-toggle');
  if(!input || !btn) return;
  var show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  btn.classList.toggle('active', show);
  btn.setAttribute('aria-pressed', show ? 'true' : 'false');
  btn.setAttribute('aria-label', show ? 'Сховати пароль' : 'Показати пароль');
  btn.innerHTML = show ? '<i class=ic-eye-off></i>' : '<i class=ic-eye></i>';
  input.focus();
}

// ══════════════════════════════════════════════
// LOGIN CANVAS ANIMATION
// ══════════════════════════════════════════════
// Фон екрана входу. Раніше він з'їдав близько 770 мс процесора за перші
// секунди — більше, ніж усе інше разом, — бо щокадру наново малював
// статичні рейки зі шпалами, сімдесят частинок по одній і світіння через
// shadowBlur, шістдесят разів на секунду. І запускався для всіх, навіть
// для тих, хто входить автоматично й форми не бачить, тож забирав
// процесор саме тоді, коли запускався сайт.
// Тепер: рейки малюються один раз у запасне полотно, частинки — пачками
// за яскравістю, світіння — звичайним напівпрозорим колом, тридцять
// кадрів на секунду, старт після першого показу сторінки й лише коли
// форму справді видно. Без анімації взагалі — якщо так налаштовано в
// системі (prefers-reduced-motion).
var _loginRafId = null;
var _loginAnimStarted = false;
function _startLoginAnim() {
  if (_loginAnimStarted || window._loginAnimStop) return;
  var canvas = document.getElementById('login-canvas');
  if (!canvas || !canvas.getContext) return;
  _loginAnimStarted = true;
  var ctx = canvas.getContext('2d');
  var W = 0, H = 0, particles = [], rails = [], trains = [];
  var railLayer = document.createElement('canvas');
  var COLORS = ['#f0c040', '#3a7fff', '#38c870', '#cccccc'];
  var LEVELS = 6;
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function lerp(a, b, t) { return a + (b - a) * t; }

  function drawRails() {
    railLayer.width = W; railLayer.height = H;
    var rc = railLayer.getContext('2d');
    rails.forEach(function (r) {
      var dx = r.y2 - r.y1, dy = r.x1 - r.x2;
      var len = Math.sqrt(dx * dx + dy * dy) || 1;
      var ox = (dx / len) * 5, oy = (dy / len) * 5;
      rc.strokeStyle = 'rgba(255,255,255,.035)'; rc.lineWidth = 1;
      rc.beginPath(); rc.moveTo(r.x1, r.y1); rc.lineTo(r.x2, r.y2);
      rc.moveTo(r.x1 + ox, r.y1 + oy); rc.lineTo(r.x2 + ox, r.y2 + oy); rc.stroke();
      var steps = Math.floor(Math.sqrt(Math.pow(r.x2 - r.x1, 2) + Math.pow(r.y2 - r.y1, 2)) / 30);
      rc.strokeStyle = 'rgba(255,255,255,.02)'; rc.lineWidth = 1.5;
      rc.beginPath();
      for (var i = 0; i <= steps; i++) {
        var t = i / steps, sx = lerp(r.x1, r.x2, t), sy = lerp(r.y1, r.y2, t);
        rc.moveTo(sx - oy * 1.2, sy - ox * 1.2);
        rc.lineTo(sx + oy * 1.2 + ox, sy + ox * 1.2 + oy);
      }
      rc.stroke();
    });
  }

  function resize() {
    W = canvas.width = window.innerWidth;
    H = canvas.height = window.innerHeight;
    rails = [
      { x1: 0, y1: H * .15, x2: W, y2: H * .15 },
      { x1: 0, y1: H * .38, x2: W, y2: H * .38 },
      { x1: 0, y1: H * .6, x2: W, y2: H * .6 },
      { x1: 0, y1: H * .82, x2: W, y2: H * .82 },
      { x1: 0, y1: H * .7, x2: W, y2: H * .05 },
      { x1: 0, y1: H, x2: W * .65, y2: 0 }
    ];
    trains = rails.map(function (r, i) {
      return { rail: r, t: Math.random(), speed: (.0006 + Math.random() * .001) * (Math.random() > .5 ? 1 : -1),
        color: COLORS[i % COLORS.length], len: .07 + Math.random() * .1 };
    });
    particles = [];
    for (var i = 0; i < 70; i++) {
      particles.push({ x: Math.random() * W, y: Math.random() * H, r: .4 + Math.random() * 1.2,
        phase: Math.random() * Math.PI * 2, speed: .01 + Math.random() * .02, dy: -.03 - Math.random() * .08 });
    }
    drawRails();
  }

  function drawTrain(tr) {
    var r = tr.rail;
    var t0 = ((tr.t % 1) + 1) % 1, t1 = ((tr.t + tr.len) % 1 + 1) % 1;
    var x0 = lerp(r.x1, r.x2, t0), y0 = lerp(r.y1, r.y2, t0);
    var x1 = lerp(r.x1, r.x2, t1), y1 = lerp(r.y1, r.y2, t1);
    var g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, 'transparent'); g.addColorStop(.5, tr.color + '44'); g.addColorStop(1, tr.color + 'bb');
    ctx.beginPath(); ctx.strokeStyle = g; ctx.lineWidth = 2; ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    ctx.fillStyle = tr.color + '22'; ctx.beginPath(); ctx.arc(x1, y1, 9, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = tr.color; ctx.beginPath(); ctx.arc(x1, y1, 2.5, 0, Math.PI * 2); ctx.fill();
  }

  function frame() {
    ctx.clearRect(0, 0, W, H);
    // Частинки однієї яскравості — одним шляхом: шість заливок замість сімдесяти.
    var buckets = [];
    for (var b = 0; b < LEVELS; b++) buckets.push([]);
    particles.forEach(function (p) {
      p.phase += p.speed; p.y += p.dy;
      if (p.y < 0) { p.y = H; p.x = Math.random() * W; }
      var a = Math.abs(Math.sin(p.phase));
      buckets[Math.min(LEVELS - 1, Math.floor(a * LEVELS))].push(p);
    });
    buckets.forEach(function (list, b) {
      if (!list.length) return;
      ctx.fillStyle = 'rgba(255,255,255,' + (((b + .5) / LEVELS) * .35).toFixed(3) + ')';
      ctx.beginPath();
      list.forEach(function (p) { ctx.moveTo(p.x + p.r, p.y); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); });
      ctx.fill();
    });
    ctx.drawImage(railLayer, 0, 0);
    trains.forEach(function (tr) { tr.t += tr.speed; drawTrain(tr); });
    var sy = (Date.now() * .00004 % 1) * H;
    var sg = ctx.createLinearGradient(0, sy - 80, 0, sy + 80);
    sg.addColorStop(0, 'transparent'); sg.addColorStop(.5, 'rgba(240,192,64,.018)'); sg.addColorStop(1, 'transparent');
    ctx.fillStyle = sg; ctx.fillRect(0, sy - 80, W, 160);
  }

  var last = 0;
  function tick(now) {
    if (window._loginAnimStop) { _loginRafId = null; return; }
    _loginRafId = requestAnimationFrame(tick);
    // Тридцять кадрів на секунду: для повільного фону різниці не видно,
    // а роботи вдвічі менше.
    if (now - last < 33) return;
    last = now;
    frame();
  }

  window.addEventListener('resize', function () { resize(); if (reduced) frame(); });
  resize();
  if (reduced) { frame(); return; }
  _loginRafId = requestAnimationFrame(tick);
}

// Стартуємо, коли сторінку вже показано, — не забираючи процесор у
// першого малювання. І лише якщо форму видно: при автовході її немає.
(function () {
  function go() {
    if (document.documentElement.classList.contains('auto-login')) return;
    _startLoginAnim();
  }
  if (document.readyState === 'complete') setTimeout(go, 0);
  else window.addEventListener('load', function () { setTimeout(go, 0); }, { once: true });
})();

// Автовхід не вдався (або вихід з акаунта) — повертаємо форму й фон.
function _autoLoginDone() {
  document.documentElement.classList.remove('auto-login');
  var login = document.getElementById('screen-login');
  if (login && login.classList.contains('active')) {
    window._loginAnimStop = false;
    _loginAnimStarted = false;
    _startLoginAnim();
  }
}

// The upgrade used to be attempted at exactly two points - fresh login
// and the happy path of auto-login. Every other way into the app (an
// aborted Moodle check falling through to _offlineLogin, a restored
// cached session) skipped it entirely and left the session anonymous
// with no trace in the console. Since every document is keyed by the
// Moodle userid, that quietly breaks every per-user Firestore rule.
// Check the actual session state instead of trusting the entry path.
var _offlineReason = '';
async function _ensureMoodleAuth() {
  if (!token) return false;
  if (_offlineReason === 'expired') {
    console.warn('[auth] skipping upgrade — the stored Moodle token is expired; sign in again');
    return false;
  }
  try {
    const info = window._authInfo ? window._authInfo() : null;
    if (info && info.signedIn && info.isAnonymous === false) return true;
  } catch (e) {}
  console.info('[auth] session is anonymous — upgrading to the Moodle-verified one');
  return await _upgradeToMoodleAuth(token);
}

// Чи знає база, хто саме увійшов. Анонімна сесія теж «увійшла», але її
// ідентифікатор випадковий, тож до особистих документів її не пустять.
function _authIsMine() {
  try {
    var info = window._authInfo ? window._authInfo() : null;
    return !!(info && info.signedIn && userData && userData.userid && String(info.uid) === String(userData.userid));
  } catch(e) { return false; }
}

// Підтвердити вхід вдається лише тоді, коли відповідає Moodle. Раніше
// спроба була одна: не відповів вчасно — і до перезавантаження сторінки
// нічого особистого не зберігалося. Тепер пробуємо ще, дедалі рідше.
var _authRetryTimer = null;
var _authRetryCount = 0;
var _AUTH_RETRY_MS = [4000, 15000, 45000, 120000, 300000, 600000];
function _authRetryStop() {
  clearTimeout(_authRetryTimer);
  _authRetryTimer = null;
  _authRetryCount = 0;
}
function _authRetryStart() {
  if(_authRetryTimer || !token || _offlineReason === 'expired') return;
  if(_authRetryCount >= _AUTH_RETRY_MS.length) return;
  var uid = String(userData && userData.userid || '');
  if(!uid) return;
  _authRetryTimer = setTimeout(async function() {
    var same = function(){ return token && String(userData && userData.userid || '') === uid; };
    if(!same()) { _authRetryStop(); return; }
    _authRetryCount++;
    if(!_authIsMine()) await _upgradeToMoodleAuth(token);
    // Поки чекали відповіді, людина могла вийти або змінити акаунт.
    if(!same()) { _authRetryStop(); return; }
    _authRetryTimer = null;
    if(!_authIsMine()) {
      if(_authRetryCount === 3) _unihubToast('Moodle не підтвердив вхід, тому оцінки й налаштування поки зберігаються лише на цьому пристрої. Пробуємо ще раз самі.', 9000);
      _authRetryStart();
      return;
    }
    _authRetryStop();
    // Налаштування — першими й обов'язково: вони пишуться цілим
    // документом, і непрочитані стерлися б порожніми при збереженні.
    await startUserSettingsSync();
    if(!same()) return;
    _startUnihubSync();
    _startPrivateSync();
    // Без підтвердженого входу база не віддає нічого, крім оголошень і
    // списку груп, тож решту підписуємо заново.
    if(await loadUserRole()) return;
    listenFiles(); listenMats();
    _startGlobalMessageListener(); _startIncomingDmListener();
    _startOnlineWidget();
    if(canAdmin()) listenAdminData();
    if(currentChatRoom) {
      var t = document.getElementById('chat-room-title');
      openChatRoom(currentChatRoom, t && t.childNodes[0] ? t.childNodes[0].nodeValue : '');
    }
  }, _AUTH_RETRY_MS[_authRetryCount]);
}

// One entry per browser session, not per page load: initApp runs again on
// every reload and on the cached-session path, and a line per refresh
// would bury everything else in the log.
function _logLoginOnce() {
  try {
    if(sessionStorage.getItem('sh_login_logged')) return;
    sessionStorage.setItem('sh_login_logged', '1');
  } catch(e) { return; }
  var where = (typeof group !== 'undefined' && group && group.name) ? group.name : '';
  logAdminAction('login', where);
}

// Five different paths call initApp, and more than one can fire in a
// single load - the console showed the role being read twice. Every run
// re-subscribes chat, notifications, presence and admin listeners, so
// overlapping runs pile up duplicates. Collapse anything that starts
// while a run is still in flight onto that run.
var _initAppInFlight = null;
var _initAppRuns = 0;
async function initApp() {
  if(_initAppInFlight) {
    console.warn('[init] initApp called again while the previous run is still going — reusing it');
    return _initAppInFlight;
  }
  _initAppInFlight = (async function(){
    try { await _initAppOnce(); }
    finally { _initAppInFlight = null; }
  })();
  return _initAppInFlight;
}

async function _initAppOnce() {
  _initAppRuns++;
  if(_initAppRuns > 1) console.info('[init] initApp run #' + _initAppRuns);
  await _ensureMoodleAuth();
  // ✅ IMPROVEMENT 4: cancel canvas RAF immediately
  window._loginAnimStop = true;
  if(_loginRafId) { cancelAnimationFrame(_loginRafId); _loginRafId = null; }

  // Fix black gap under bottom nav on iPhone
  setTimeout(function() {
    var nav = document.getElementById('bottom-nav');
    if(!nav) return;
    // Force re-apply padding with !important via inline style
    nav.style.setProperty('padding-bottom', 'max(20px, env(safe-area-inset-bottom, 20px))', 'important');
  }, 300);

  const loginScreen = document.getElementById('screen-login');
  const appScreen = document.getElementById('screen-app');
  loginScreen.style.transition = 'opacity .35s ease, transform .35s ease';
  loginScreen.style.opacity = '0';
  loginScreen.style.transform = 'scale(.97)';
  setTimeout(() => {
    loginScreen.classList.remove('active');
    loginScreen.style.cssText = '';
    appScreen.style.opacity = '0';
    appScreen.style.transform = 'translateY(16px)';
    appScreen.classList.add('active');
    appScreen.style.transition = 'opacity .35s ease, transform .35s ease';
    requestAnimationFrame(() => { appScreen.style.opacity='1'; appScreen.style.transform='translateY(0)'; });
    setTimeout(() => { appScreen.style.cssText = ''; }, 400);
  }, 320);

  document.getElementById('gpill').textContent = group.name;
  document.getElementById('files-lbl').textContent = group.name;
  document.getElementById('mats-lbl').textContent = group.name;

  _loadCachedData();
  _setupDebouncedInputs();
  _enableAdminCardResize();
  _applyUiFontScale();
  _applySidebarWidth();
  _initSidebarResizer();
  _initDeadlinesWidthResizer();
  _setupDeadlinesToolbar();
  _applyDeadlinesWidth();
  _installScheduleUi();
  _initScheduleUi();
  // Clear any browser-restored input values
  var chatInp = document.getElementById('chat-inp');
  if(chatInp) chatInp.value = '';
  var aiInp = document.getElementById('ai-inp');
  if(aiInp) aiInp.value = '';

  if(!_offlineMode && token) await loadUserInfo();
  if(await loadUserRole()) return;
  // Only now is the name known. Logging the login any earlier - as it was
  // - recorded it as "?", because loadUserInfo is what fills userData.
  _logLoginOnce();
  _startPrivateSync();
  setupNav();
  _initMovingSliders();
  await startUserSettingsSync();

  // ✅ IMPROVEMENT 2: load courses and deadlines in PARALLEL
  if(!_offlineMode && token) await syncMoodle();

  listenFiles(); listenMats(); setupChatRooms(); _startGlobalMessageListener(); _startIncomingDmListener();
  // Оцінки й сесія з UniHub — живим стеженням, незалежно від того, чи
  // відповів Moodle.
  _startUnihubSync();
  if (canAdmin()) listenAdminData();
  loadNotes();
  loadNotifications();
  renderCalendar();
  _applyDynamicLayouts();
  scheduleDeadlineNotifs();
  updateBellCount();
  _startPresence();
  _startOnlineWidget();
}

// ── Viewport / on-screen-keyboard sync ────────────────────────────────
// A single function owns every measurement that depends on how much of
// the screen is actually visible, so the numbers can never disagree:
//
//   --vh     height of the app shell (.screen and .main)
//   --nav-h  the bottom nav's REAL measured height, which .content
//            reserves as bottom padding.
//
// --nav-h is why the dead strip above the nav existed: the reservation
// used to be a hard-coded 88px + safe-area-inset while the nav is only
// ~84px tall in total (its padding already includes the inset), so ~35px
// of empty page was reserved for nothing. Measuring the element removes
// the guess entirely.
//
// Keyboard detection deliberately does NOT compare visualViewport.height
// against window.innerHeight. In an iOS "Add to Home Screen" standalone
// PWA both values shrink together when the keyboard opens, so that
// comparison is always false - the nav stayed visible, .content kept its
// nav-sized padding, and iOS scrolled the focused composer to a random
// offset in the leftover space. Instead we remember the viewport height
// last seen while no text field was focused and compare against that,
// with focus/blur as an independent second signal.
var _kbFocused = false;
var _vpBaseH = 0;
var _vpSig = '';

function _isTextEntry(el) {
  if(!el) return false;
  if(el.isContentEditable) return true;
  if(el.tagName === 'TEXTAREA') return true;
  if(el.tagName !== 'INPUT') return false;
  return !/^(button|submit|reset|checkbox|radio|range|color|file|image|hidden)$/i.test(el.type || 'text');
}

var _lastShellH = 0;

function _syncViewport(force) {
  var vv = window.visualViewport;
  var h = (vv && vv.height) || window.innerHeight;
  var mobile = window.innerWidth <= 899;

  // While the user is pinch-zoomed every viewport number describes the
  // zoomed view, not the layout - resizing the shell from those values
  // would fight the gesture. Leave the last good layout in place.
  if(vv && vv.scale && vv.scale > 1.05 && !force) return;

  // Baseline = the viewport with no keyboard in the way. Re-taken on
  // every sync while nothing is focused, so rotation and the Safari
  // toolbar sliding in/out update it for free.
  if(!_kbFocused) _vpBaseH = h;
  var shrank = h < _vpBaseH - 100;
  var keyboardOpen = mobile && (_kbFocused || shrank);

  // visualViewport.offsetTop is ONLY trustworthy as a keyboard signal.
  // iOS also reports one during rubber-band overscroll and pinch, and
  // repositioning the shell from those values yanks the whole UI around
  // under the user's finger - which is what stopped taps on the chat
  // room chips from registering. So outside of an actually-open keyboard
  // the offset is pinned to 0 and the shell simply fills the viewport.
  var offTop = keyboardOpen ? Math.round((vv && vv.offsetTop) || 0) : 0;

  // If the viewport height did NOT shrink but the page got pushed up to
  // reveal the focused field (iOS does exactly this), then the bottom
  // `offTop` pixels of the shell are sitting behind the keyboard - so
  // drop them from the shell height instead of letting the composer
  // hide under it.
  var shellH = Math.max(1, Math.round(h - ((keyboardOpen && !shrank) ? offTop : 0)));
  // iOS hands back fractional, slightly drifting heights. Ignore sub-2px
  // wobble so the shell isn't rewritten mid-gesture for nothing.
  if(!force && Math.abs(shellH - _lastShellH) < 2) shellH = _lastShellH;

  var bottomNav = document.getElementById('bottom-nav');
  // Assign only on a real change: this runs on every poll tick, and
  // touching .style at all invalidates the element's style in WebKit.
  var wantDisplay = keyboardOpen ? 'none' : '';
  if(bottomNav && bottomNav.style.display !== wantDisplay) bottomNav.style.display = wantDisplay;
  // offsetHeight is 0 while the nav is hidden - by the keyboard, by the
  // >=900px media query, or because the app shell isn't shown yet -
  // which is exactly the reservation .content should make in each of
  // those cases. It has to be part of the signature below, otherwise the
  // poll never notices the nav appearing after login.
  var navH = bottomNav ? bottomNav.offsetHeight : 0;

  var sig = shellH + '|' + offTop + '|' + keyboardOpen + '|' + mobile + '|' + navH;
  if(!force && sig === _vpSig) return;
  _vpSig = sig;
  _lastShellH = shellH;

  document.documentElement.style.setProperty('--nav-h', navH + 'px');
  document.documentElement.style.setProperty('--vh', shellH * 0.01 + 'px');
  // .screen is position:fixed, i.e. pinned to the LAYOUT viewport. When
  // the keyboard has pushed the visible area away from it, the shell has
  // to be pushed down by the same amount to stay on screen.
  document.querySelectorAll('.screen').forEach(function(s) {
    s.style.top = offTop + 'px';
    s.style.bottom = 'auto';
    s.style.height = shellH + 'px';
  });

  document.body.classList.toggle('keyboard-open', keyboardOpen);
}

function _scrollChatToBottom() {
  if(_currentPage !== 'chat') return;
  var m = document.getElementById('chat-msgs');
  if(m) m.scrollTop = m.scrollHeight;
}

// Called from the chat composer's inline onfocus/onblur, and from the
// global focusin/focusout listeners below for every other text field.
function _setChatKeyboardOpen(open) {
  open = !!open;
  if(open === _kbFocused) { _syncViewport(); return; }
  _kbFocused = open;
  _syncViewport(true);
  if(!open) window.scrollTo(0, 0);
  // The keyboard animates in over ~250-400ms and the viewport metrics
  // only settle at the end of it, so re-measure twice on the way.
  setTimeout(function(){ _syncViewport(true); if(open) _scrollChatToBottom(); }, 180);
  setTimeout(function(){ _syncViewport(true); if(open) _scrollChatToBottom(); }, 450);
}

function _initViewportSync() {
  if(_initViewportSync.done) return;
  _initViewportSync.done = true;

  _syncViewport(true);

  document.addEventListener('focusin', function(e) {
    if(_isTextEntry(e.target)) _setChatKeyboardOpen(true);
  });
  document.addEventListener('focusout', function(e) {
    if(!_isTextEntry(e.target)) return;
    // Tabbing straight from one field to another must not flash the nav.
    setTimeout(function(){ if(!_isTextEntry(document.activeElement)) _setChatKeyboardOpen(false); }, 0);
  });

  if(window.visualViewport) {
    window.visualViewport.addEventListener('resize', function(){ _syncViewport(); });
    window.visualViewport.addEventListener('scroll', function(){ _syncViewport(); });
  }
  var _wasMobile = window.innerWidth <= 899;
  window.addEventListener('resize', function(){
    _syncViewport();
    _scrollChatToBottom();
    // The chat page's layout is built imperatively per breakpoint, and
    // .content's bottom padding differs between the two, so it has to be
    // rebuilt when the breakpoint is actually crossed.
    var isMobile = window.innerWidth <= 899;
    if(isMobile !== _wasMobile) {
      _wasMobile = isMobile;
      try { _applyDynamicLayouts(); } catch(e) {}
    }
  });
  window.addEventListener('orientationchange', function(){
    _kbFocused = false;
    setTimeout(function(){ _syncViewport(true); }, 250);
  });

  // The nav's height changes with the UI font scale; keep --nav-h honest.
  var bottomNav = document.getElementById('bottom-nav');
  if(bottomNav && window.ResizeObserver) {
    new ResizeObserver(function(){ _syncViewport(true); }).observe(bottomNav);
  }

  // Last resort: iOS does not reliably fire either resize event when its
  // own toolbar auto-hides on scroll. Cheap poll that self-corrects if
  // the metrics drifted from what we last wrote - _syncViewport bails
  // out immediately when nothing changed.
  setInterval(function(){ _syncViewport(); }, 300);
}

if(document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _initViewportSync);
} else {
  _initViewportSync();
}

// ✅ IMPROVEMENT 3: Wire up all debounced search inputs
function _setupDebouncedInputs() {
  // Viewport/keyboard tracking lives in _initViewportSync() (see above);
  // it self-installs on DOMContentLoaded. Re-measure here because the
  // shell has just been populated and the nav's real height is only
  // knowable now.
  _initViewportSync();
  _syncViewport(true);

  const dlQ = document.getElementById('dl-q');
  if(dlQ) dlQ.oninput = debounce(applyDlFilter, 200);

  const cQ = document.getElementById('c-q');
  if(cQ) cQ.oninput = debounce(filterCourses, 200);

  const filesInp = document.getElementById('files-search-inp');
  if(filesInp) filesInp.oninput = debounce(function(){ filesSearchQuery=filesInp.value; renderFilesWithSearch(cachedFiles, filesInp.value); }, 200);

  const matsInp = document.getElementById('mats-search-inp');
  if(matsInp) matsInp.oninput = debounce(function(){ filterMats(matsInp.value); }, 200);

  const notesInp = document.getElementById('notes-search-inp');
  if(notesInp) notesInp.oninput = debounce(function(){ searchNotes(notesInp.value); }, 200);

  const usersSearch = document.getElementById('users-search');
  if(usersSearch) usersSearch.oninput = debounce(function(){ filterAdminUsers(usersSearch.value); }, 200);
}

function _applyDynamicLayouts() {
  var content = document.querySelector('.content');
  var pageChat = document.getElementById('page-chat');
  var chatWrap = pageChat ? pageChat.querySelector('.chat-wrap') : null;
  var chatSidebar = document.getElementById('chat-rooms');
  var chatSection = chatSidebar ? chatSidebar.firstElementChild : null;
  var chatMain = pageChat ? pageChat.querySelector('.chat-main') : null;
  var chatMsgs = document.getElementById('chat-msgs');
  var chatHeader = pageChat ? pageChat.querySelector('.page-header') : null;
  var isChat = _currentPage === 'chat' && pageChat;
  var mobile = window.innerWidth <= 899;

  if(content) content.style.overflow = isChat ? 'hidden' : '';
  // Every other page keeps a 12px breathing gap above the nav; the chat
  // card is meant to run flush into it, so it reserves exactly the nav's
  // measured height and nothing more. Done with a class rather than an
  // inline style because the value is a var() reference, and those are
  // not reliably settable through the CSSOM.
  document.body.classList.toggle('mobile-chat', !!(isChat && mobile));
  if(!isChat || !chatWrap || !chatSidebar || !chatMain) return;

  if(mobile) {
    if(chatHeader) chatHeader.style.display = 'none';
    chatWrap.style.cssText = 'display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;border:none;background:transparent;border-radius:0;';
    chatSidebar.style.cssText = 'display:block;width:100%;overflow-x:auto;overflow-y:hidden;padding:8px 0 10px;background:transparent;border:none;flex:0 0 auto;';
    if(chatSection) {
      chatSection.style.cssText = 'display:flex;flex-direction:row;align-items:stretch;gap:8px;width:max-content;min-width:max-content;padding:0 10px;';
    }
    chatSidebar.querySelectorAll('.chat-sidebar-divider,.chat-sidebar-caption').forEach(function(el){
      el.style.display = 'none';
    });
    chatSidebar.querySelectorAll('.chat-room,.chat-add-btn').forEach(function(el){
      el.style.minWidth = '210px';
      el.style.maxWidth = '210px';
      el.style.width = '210px';
      el.style.flexShrink = '0';
    });
    chatMain.style.cssText = 'display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;background:var(--card);border-top:1px solid var(--border);border-radius:16px 16px 0 0;';
    if(chatMsgs) chatMsgs.style.cssText += ';flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;';
  } else {
    if(chatHeader) chatHeader.style.display = '';
    chatWrap.style.cssText = 'display:flex;flex-direction:row;align-items:stretch;gap:0;flex:1;min-height:0;overflow:hidden;background:var(--card);border:1px solid var(--border);border-radius:16px;';
    chatSidebar.style.cssText = 'display:flex;flex-direction:column;width:280px;flex:0 0 280px;overflow-y:auto;overflow-x:hidden;padding:12px 10px;background:var(--card);border-right:1px solid var(--border);border-bottom:none;';
    if(chatSection) {
      chatSection.style.cssText = 'display:flex;flex-direction:column;gap:6px;width:100%;min-width:0;padding:0;';
    }
    chatSidebar.querySelectorAll('.chat-sidebar-divider').forEach(function(el){
      el.style.display = '';
    });
    chatSidebar.querySelectorAll('.chat-sidebar-caption').forEach(function(el){
      el.style.display = '';
    });
    chatSidebar.querySelectorAll('.chat-room,.chat-add-btn').forEach(function(el){
      el.style.minWidth = '';
      el.style.maxWidth = '';
      el.style.width = '100%';
      el.style.flexShrink = '';
    });
    chatMain.style.cssText = 'display:flex;flex-direction:column;flex:1;min-width:0;min-height:calc(100vh - 220px);overflow:hidden;background:var(--card);border:none;border-radius:0;';
    if(chatMsgs) chatMsgs.style.cssText += ';flex:1;min-height:0;overflow-y:auto;';
  }
}

function _enableAdminCardResize() {
  var grid = document.querySelector('#page-admin .admin-grid');
  if(!grid) return;
  document.querySelectorAll('#page-admin .admin-card').forEach(function(card){
    card.style.resize = 'none';
    card.style.minWidth = '260px';
    card.style.minHeight = '180px';
    card.style.maxWidth = '';
    _restoreAdminCardLayout(card);
    if(card.dataset.resizeReady === '1') return;
    card.dataset.resizeReady = '1';

    var head = card.querySelector('h3');
    if(head) head.addEventListener('mousedown', function(e){ _startAdminDrag(e, card); });

    ['n','e','s','w','ne','nw','se','sw'].forEach(function(dir){
      var h = document.createElement('div');
      h.className = 'admin-resize-handle';
      h.dataset.dir = dir;
      h.addEventListener('mousedown', function(e){ _startAdminResize(e, card, dir); });
      card.appendChild(h);
    });
  });
  _applyAdminDesktopLayout();
}
function _getAdminGrid() {
  return document.querySelector('#page-admin .admin-grid');
}
function _adminResizeStorageKey(card) {
  var key = card && card.dataset ? card.dataset.resizeKey : '';
  return key ? 'sh_admin_card_v3_' + key : '';
}
function _defaultAdminCardLayout(card, gridWidth) {
  var key = card && card.dataset ? card.dataset.resizeKey : '';
  var width = Math.max(960, gridWidth || (_getAdminGrid() ? _getAdminGrid().clientWidth : 1400) || 1400);
  var groupsW = Math.max(320, Math.min(360, Math.round(width * 0.24)));
  // The right-hand column carries both the stats and the audit log, and
  // at 270px log entries like "Змінив(ла) роль: … → Адмін" broke across
  // three lines. Wider column, same arrangement.
  var statsW = Math.max(260, Math.min(340, Math.round(width * 0.21)));
  var usersW = Math.max(520, width - groupsW - statsW - 80);
  if(key === 'groups') return { x: 20, y: 20, w: groupsW, h: 430 };
  if(key === 'users') return { x: groupsW + 40, y: 20, w: usersW, h: 560 };
  if(key === 'stats') return { x: groupsW + usersW + 60, y: 20, w: statsW, h: 300 };
  // Announcements and the audit log had no case of their own and fell
  // through to the same {x:20,y:20} as the groups card, so all three
  // landed on top of each other in the default desktop layout. Give them
  // the places they are meant to occupy: announcements under groups, the
  // log under the stats column.
  if(key === 'announcement') return { x: 20, y: 470, w: groupsW, h: 320 };
  if(key === 'auditlog') return { x: groupsW + usersW + 60, y: 340, w: statsW, h: 440 };
  return { x: 20, y: 810, w: 320, h: 260 };
}
function _restoreAdminCardLayout(card) {
  var storageKey = _adminResizeStorageKey(card);
  var layout = _defaultAdminCardLayout(card);
  if(!storageKey) {
    _applyAdminCardLayout(card, layout);
    return;
  }
  try {
    var raw = localStorage.getItem(storageKey);
    if(raw) {
      var saved = JSON.parse(raw);
      if(saved && typeof saved === 'object') layout = Object.assign(layout, saved);
    }
  } catch(e) {}
  _applyAdminCardLayout(card, layout);
}
function _readAdminCardLayout(card, gridWidth) {
  var storageKey = _adminResizeStorageKey(card);
  var layout = _defaultAdminCardLayout(card, gridWidth);
  if(storageKey) {
    try {
      var raw = localStorage.getItem(storageKey);
      if(raw) {
        var saved = JSON.parse(raw);
        if(saved && typeof saved === 'object') layout = Object.assign(layout, saved);
      }
    } catch(e) {}
  }
  return _clampAdminCard(card, layout);
}
function _saveAdminCardSize(card) {
  var storageKey = _adminResizeStorageKey(card);
  if(!storageKey) return;
  try {
    localStorage.setItem(storageKey, JSON.stringify({
      x: Math.round(parseFloat(card.style.left) || 0),
      y: Math.round(parseFloat(card.style.top) || 0),
      w: Math.round(card.offsetWidth),
      h: Math.round(card.offsetHeight)
    }));
  } catch(e) {}
}
function _applyAdminCardLayout(card, layout) {
  if(!card || !layout) return;
  card.style.width = Math.max(260, layout.w || 320) + 'px';
  card.style.height = Math.max(180, layout.h || 260) + 'px';
  card.style.left = Math.max(0, layout.x || 0) + 'px';
  card.style.top = Math.max(0, layout.y || 0) + 'px';
}
function _rectOverlapArea(a, b) {
  var x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  var y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return x * y;
}
function _adminHasSavedLayout() {
  var has = false;
  document.querySelectorAll('#page-admin .admin-card').forEach(function(card){
    if(localStorage.getItem(_adminResizeStorageKey(card))) has = true;
  });
  return has;
}
function _adminLayoutsLookBroken(gridWidth) {
  var cards = Array.from(document.querySelectorAll('#page-admin .admin-card'));
  var layouts = cards.map(function(card){
    return {
      key: card.dataset.resizeKey || '',
      x: parseFloat(card.style.left) || 0,
      y: parseFloat(card.style.top) || 0,
      w: parseFloat(card.style.width) || card.offsetWidth || _defaultAdminCardLayout(card, gridWidth).w,
      h: parseFloat(card.style.height) || card.offsetHeight || _defaultAdminCardLayout(card, gridWidth).h
    };
  });
  for(var i=0;i<layouts.length;i++) {
    var l = layouts[i];
    if(l.x < -20 || l.y < -20 || l.w < 240 || l.h < 160 || l.x > gridWidth - 80) return true;
    for(var j=i+1;j<layouts.length;j++) {
      var overlap = _rectOverlapArea(l, layouts[j]);
      if(overlap > Math.min(l.w * l.h, layouts[j].w * layouts[j].h) * 0.75) return true;
    }
  }
  return false;
}
function resetAdminCardLayout() {
  var grid = _getAdminGrid();
  if(!grid) return;
  var width = grid.clientWidth || 1400;
  document.querySelectorAll('#page-admin .admin-card').forEach(function(card){
    var next = _clampAdminCard(card, _defaultAdminCardLayout(card, width));
    _applyAdminCardLayout(card, next);
    _saveAdminCardSize(card);
  });
  _updateAdminGridHeight();
}
function _clampAdminCard(card, next) {
  var grid = _getAdminGrid();
  if(!grid) return next;
  var minW = 260, minH = 180;
  var maxW = Math.max(minW, grid.clientWidth - 20);
  var w = Math.max(minW, Math.min(maxW, next.w || card.offsetWidth || minW));
  var h = Math.max(minH, next.h || card.offsetHeight || minH);
  var maxX = Math.max(0, grid.clientWidth - w);
  var x = Math.max(0, Math.min(maxX, next.x || 0));
  var y = Math.max(0, next.y || 0);
  return { x:x, y:y, w:w, h:h };
}
function _updateAdminGridHeight() {
  var grid = _getAdminGrid();
  if(!grid || window.innerWidth < 900) return;
  var maxBottom = 0;
  grid.querySelectorAll('.admin-card').forEach(function(card){
    maxBottom = Math.max(maxBottom, card.offsetTop + card.offsetHeight);
  });
  grid.style.height = Math.max(720, maxBottom + 28) + 'px';
}
function _applyAdminDesktopLayout() {
  var grid = _getAdminGrid();
  if(!grid) return;
  if(window.innerWidth < 900) {
    grid.style.height = '';
    grid.querySelectorAll('.admin-card').forEach(function(card){
      card.style.left = '';
      card.style.top = '';
      card.style.width = '';
      card.style.height = '';
    });
    return;
  }
  var width = grid.clientWidth || 1400;
  if(!_adminHasSavedLayout()) {
    resetAdminCardLayout();
    return;
  }
  grid.querySelectorAll('.admin-card').forEach(function(card){
    _applyAdminCardLayout(card, _readAdminCardLayout(card, width));
  });
  _updateAdminGridHeight();
}

function _refreshAdminLayoutOnOpen() {
  if(window.innerWidth < 900) return;
  _enableAdminCardResize();
  requestAnimationFrame(function(){
    _applyAdminDesktopLayout();
    setTimeout(function(){
      _applyAdminDesktopLayout();
      _updateAdminGridHeight();
    }, 80);
  });
}

function _deadlinesWidthStorageKey() {
  return 'sh_deadlines_page_width';
}
function _deadlinesFontStorageKey() {
  return 'sh_deadlines_font_multiplier';
}
function _uiFontStorageKey() {
  return 'sh_ui_font_scale';
}
function _sidebarWidthStorageKey() {
  return 'sh_sidebar_width';
}
function _defaultSidebarWidth() {
  return 256;
}
function _defaultDeadlinesWidth() {
  return 1280;
}
function _defaultDeadlinesFontScale() {
  return 1;
}
function _defaultUiFontScale() {
  return 1;
}
function _applyUiFontScale() {
  var root = document.documentElement;
  var appScreen = document.getElementById('screen-app');
  var loginScreen = document.getElementById('screen-login');
  var body = document.body;
  if(!root) return;
  var raw = parseFloat(localStorage.getItem(_uiFontStorageKey()) || _defaultUiFontScale());
  var scale = Math.max(0.82, Math.min(1.36, isNaN(raw) ? _defaultUiFontScale() : raw));
  root.dataset.uiScaleMode = 'css';
  root.style.setProperty('--ui-raw-scale', scale.toFixed(3));
  root.style.setProperty('--ui-font-scale', scale.toFixed(3));

  [appScreen, loginScreen, body].forEach(function(el){
    if(!el) return;
    el.style.zoom = '';
    el.style.transform = '';
    el.style.transformOrigin = '';
    el.style.width = '';
    el.style.height = '';
  });

  requestAnimationFrame(function(){
    _applyDynamicLayouts();
    try { renderCalendar(); } catch(e) {}
    try { _updateAdminGridHeight(); } catch(e) {}
  });
}
function adjustUiFontScale(delta) {
  var current = parseFloat(localStorage.getItem(_uiFontStorageKey()) || _defaultUiFontScale());
  var next = Math.max(0.82, Math.min(1.36, (isNaN(current) ? _defaultUiFontScale() : current) + delta * 0.08));
  localStorage.setItem(_uiFontStorageKey(), String(next));
  _applyUiFontScale();
}
function resetUiFontScale() {
  localStorage.setItem(_uiFontStorageKey(), String(_defaultUiFontScale()));
  _applyUiFontScale();
}
function _applySidebarWidth() {
  var root = document.documentElement;
  if(!root) return;
  if(window.innerWidth < 900) {
    root.style.setProperty('--sidebar', '0px');
    return;
  }
  var raw = parseInt(localStorage.getItem(_sidebarWidthStorageKey()) || _defaultSidebarWidth(), 10);
  var width = Math.max(220, Math.min(360, isNaN(raw) ? _defaultSidebarWidth() : raw));
  root.style.setProperty('--sidebar', width + 'px');
}
function _applyDeadlinesWidth() {
  var page = document.getElementById('page-deadlines');
  if(!page) return;
  if(window.innerWidth < 900) {
    page.style.removeProperty('--deadlines-page-width');
    page.style.removeProperty('--dl-auto-scale');
    page.style.removeProperty('--dl-user-scale');
    page.style.removeProperty('--dl-item-pad-y');
    page.style.removeProperty('--dl-item-pad-x');
    return;
  }
  var raw = parseInt(localStorage.getItem(_deadlinesWidthStorageKey()) || _defaultDeadlinesWidth(), 10);
  var width = Math.max(980, Math.min(1500, isNaN(raw) ? _defaultDeadlinesWidth() : raw));
  var fontRaw = parseFloat(localStorage.getItem(_deadlinesFontStorageKey()) || _defaultDeadlinesFontScale());
  var fontScale = Math.max(0.82, Math.min(1.35, isNaN(fontRaw) ? _defaultDeadlinesFontScale() : fontRaw));
  var ratio = (width - 980) / (1500 - 980);
  var autoScale = 0.9 + ratio * 0.3;
  var padY = 10 + ratio * 6;
  var padX = 11 + ratio * 8;
  page.style.setProperty('--deadlines-page-width', width + 'px');
  page.style.setProperty('--dl-auto-scale', autoScale.toFixed(3));
  page.style.setProperty('--dl-user-scale', fontScale.toFixed(3));
  page.style.setProperty('--dl-item-pad-y', padY.toFixed(2) + 'px');
  page.style.setProperty('--dl-item-pad-x', padX.toFixed(2) + 'px');
}
function _setupDeadlinesToolbar() {
  var page = document.getElementById('page-deadlines');
  if(!page) return;

  var toolbar = page.querySelector('.tb-right');
  if(toolbar) {
    var settingsBtn = toolbar.querySelector('button[onclick="toggleDlSettings()"]');
    if(settingsBtn) {
      settingsBtn.innerHTML = 'Налаштування';
      settingsBtn.title = 'Налаштування';
    }
  }

  var settings = document.getElementById('dl-settings');
  if(!settings) return;

  var title = settings.firstElementChild;
  if(title) title.textContent = 'Налаштування дедлайнів';

  if(settings.querySelector('.dl-settings-tools')) return;

  var colorsBlock = settings.children[1] || null;
  var wrap = document.createElement('div');
  wrap.className = 'dl-settings-tools';
  wrap.innerHTML =
    '<div class="dl-settings-block">' +
      '<div class="dl-settings-subtitle">Розмір тексту</div>' +
      '<div class="dl-settings-actions">' +
        '<button class="btn" type="button" onclick="adjustDeadlinesFontSize(-1)" title="Менший шрифт">−</button>' +
        '<button class="btn" type="button" onclick="resetDeadlinesFontSize()" title="Стандартний шрифт">⟲</button>' +
        '<button class="btn" type="button" onclick="adjustDeadlinesFontSize(1)" title="Більший шрифт">+</button>' +
      '</div>' +
    '</div>' +
    '<div class="dl-settings-block">' +
      '<div class="dl-settings-subtitle">Ширина списку</div>' +
      '<div class="dl-settings-actions">' +
        '<button class="btn" type="button" onclick="adjustDeadlinesWidth(-80)" title="Вужче">−</button>' +
        '<button class="btn" type="button" onclick="resetDeadlinesWidth()" title="Стандартна ширина">Стандарт</button>' +
        '<button class="btn" type="button" onclick="adjustDeadlinesWidth(80)" title="Ширше">+</button>' +
      '</div>' +
    '</div>' +
    '<div class="dl-settings-block">' +
      '<div class="dl-settings-subtitle">Модульний тиждень</div>' +
      '<div class="dl-settings-actions">' +
        '<button class="btn" type="button" id="module-week-toggle" onclick="toggleModuleWeekMode()">Увімкнути режим</button>' +
        '<span id="module-week-state" class="tag">Неактивний</span>' +
      '</div>' +
      '<div id="module-week-auto" class="acad-note"></div>' +
      '<div class="dl-settings-subtitle">Свої дати, якщо відрізняються</div>' +
      '<div class="dl-settings-dates">' +
        '<label class="dl-settings-date"><span>Початок</span><input type="date" id="module-week-start" onchange="saveModuleWeekSettings()"></label>' +
        '<label class="dl-settings-date"><span>Кінець</span><input type="date" id="module-week-end" onchange="saveModuleWeekSettings()"></label>' +
      '</div>' +
    '</div>' +
    '<div class="dl-settings-subtitle">Кольорові пороги</div>';

  if(colorsBlock) settings.insertBefore(wrap, colorsBlock);
  else settings.appendChild(wrap);
  _refreshDeadlineSettingsUi();
}
function adjustDeadlinesWidth(delta) {
  var current = parseInt(localStorage.getItem(_deadlinesWidthStorageKey()) || _defaultDeadlinesWidth(), 10);
  var next = Math.max(980, Math.min(1500, (isNaN(current) ? _defaultDeadlinesWidth() : current) + delta));
  localStorage.setItem(_deadlinesWidthStorageKey(), String(next));
  _applyDeadlinesWidth();
}
function resetDeadlinesWidth() {
  localStorage.setItem(_deadlinesWidthStorageKey(), String(_defaultDeadlinesWidth()));
  _applyDeadlinesWidth();
}
function adjustDeadlinesFontSize(delta) {
  var current = parseFloat(localStorage.getItem(_deadlinesFontStorageKey()) || _defaultDeadlinesFontScale());
  var next = Math.max(0.82, Math.min(1.35, (isNaN(current) ? _defaultDeadlinesFontScale() : current) + delta * 0.08));
  localStorage.setItem(_deadlinesFontStorageKey(), String(next));
  _applyDeadlinesWidth();
}
function resetDeadlinesFontSize() {
  localStorage.setItem(_deadlinesFontStorageKey(), String(_defaultDeadlinesFontScale()));
  _applyDeadlinesWidth();
}
var _sidebarResizeState = null;
function _initSidebarResizer() {
  var handle = document.getElementById('sidebar-resizer');
  if(!handle || handle.dataset.bound === '1') return;
  handle.dataset.bound = '1';
  handle.addEventListener('mousedown', function(e){
    if(window.innerWidth < 900) return;
    e.preventDefault();
    document.body.classList.add('sidebar-resizing');
    var current = parseInt(localStorage.getItem(_sidebarWidthStorageKey()) || _defaultSidebarWidth(), 10);
    _sidebarResizeState = {
      startX: e.clientX,
      startWidth: isNaN(current) ? _defaultSidebarWidth() : current
    };
    document.addEventListener('mousemove', _onSidebarResizeMove);
    document.addEventListener('mouseup', _stopSidebarResize);
  });
}
function _onSidebarResizeMove(e) {
  if(!_sidebarResizeState) return;
  var next = Math.max(220, Math.min(360, _sidebarResizeState.startWidth + (e.clientX - _sidebarResizeState.startX)));
  localStorage.setItem(_sidebarWidthStorageKey(), String(next));
  _applySidebarWidth();
}
function _stopSidebarResize() {
  document.body.classList.remove('sidebar-resizing');
  document.removeEventListener('mousemove', _onSidebarResizeMove);
  document.removeEventListener('mouseup', _stopSidebarResize);
  _sidebarResizeState = null;
}
var _deadlinesResizeState = null;
function _initDeadlinesWidthResizer() {
  var handle = document.getElementById('dl-width-resizer');
  var page = document.getElementById('page-deadlines');
  if(!handle || !page || handle.dataset.bound === '1') return;
  handle.dataset.bound = '1';
  handle.addEventListener('mousedown', function(e){
    if(window.innerWidth < 900) return;
    e.preventDefault();
    document.body.classList.add('deadlines-resizing');
    var current = parseInt(localStorage.getItem(_deadlinesWidthStorageKey()) || _defaultDeadlinesWidth(), 10);
    _deadlinesResizeState = {
      startX: e.clientX,
      startWidth: isNaN(current) ? _defaultDeadlinesWidth() : current
    };
    document.addEventListener('mousemove', _onDeadlinesResizeMove);
    document.addEventListener('mouseup', _stopDeadlinesResize);
  });
}
function _onDeadlinesResizeMove(e) {
  if(!_deadlinesResizeState) return;
  var next = Math.max(980, Math.min(1500, _deadlinesResizeState.startWidth + (e.clientX - _deadlinesResizeState.startX)));
  localStorage.setItem(_deadlinesWidthStorageKey(), String(next));
  _applyDeadlinesWidth();
}
function _stopDeadlinesResize() {
  document.body.classList.remove('deadlines-resizing');
  document.removeEventListener('mousemove', _onDeadlinesResizeMove);
  document.removeEventListener('mouseup', _stopDeadlinesResize);
  _deadlinesResizeState = null;
}

var _adminResizeState = null;
var _adminDragState = null;
function _startAdminDrag(e, card) {
  if(window.innerWidth < 900) return;
  if(e.target && e.target.closest('.admin-resize-handle')) return;
  e.preventDefault();
  e.stopPropagation();
  card.classList.add('dragging');
  _adminDragState = {
    card: card,
    startX: e.clientX,
    startY: e.clientY,
    startLeft: parseFloat(card.style.left) || card.offsetLeft,
    startTop: parseFloat(card.style.top) || card.offsetTop
  };
  document.addEventListener('mousemove', _onAdminDragMove);
  document.addEventListener('mouseup', _stopAdminDrag);
}
function _onAdminDragMove(e) {
  if(!_adminDragState) return;
  var s = _adminDragState;
  var next = _clampAdminCard(s.card, {
    x: s.startLeft + (e.clientX - s.startX),
    y: s.startTop + (e.clientY - s.startY),
    w: s.card.offsetWidth,
    h: s.card.offsetHeight
  });
  _applyAdminCardLayout(s.card, next);
  _updateAdminGridHeight();
}
function _stopAdminDrag() {
  if(_adminDragState && _adminDragState.card) {
    _adminDragState.card.classList.remove('dragging');
    _saveAdminCardSize(_adminDragState.card);
  }
  document.removeEventListener('mousemove', _onAdminDragMove);
  document.removeEventListener('mouseup', _stopAdminDrag);
  _adminDragState = null;
}
function _startAdminResize(e, card, dir) {
  if(window.innerWidth < 900) return;
  e.preventDefault();
  e.stopPropagation();
  _adminResizeState = {
    card: card,
    dir: dir,
    startX: e.clientX,
    startY: e.clientY,
    startW: card.offsetWidth,
    startH: card.offsetHeight,
    startLeft: parseFloat(card.style.left) || card.offsetLeft,
    startTop: parseFloat(card.style.top) || card.offsetTop
  };
  document.addEventListener('mousemove', _onAdminResizeMove);
  document.addEventListener('mouseup', _stopAdminResize);
}
function _onAdminResizeMove(e) {
  if(!_adminResizeState) return;
  var s = _adminResizeState;
  var dx = e.clientX - s.startX;
  var dy = e.clientY - s.startY;
  var minW = 260, minH = 180;
  var x = s.startLeft;
  var y = s.startTop;
  var w = s.startW;
  var h = s.startH;
  if(s.dir.indexOf('e') !== -1) w = s.startW + dx;
  if(s.dir.indexOf('w') !== -1) { w = s.startW - dx; x = s.startLeft + dx; }
  if(s.dir.indexOf('s') !== -1) h = s.startH + dy;
  if(s.dir.indexOf('n') !== -1) { h = s.startH - dy; y = s.startTop + dy; }
  var next = _clampAdminCard(s.card, {
    x: x,
    y: y,
    w: Math.max(minW, w),
    h: Math.max(minH, h)
  });
  _applyAdminCardLayout(s.card, next);
  _updateAdminGridHeight();
}
function _stopAdminResize() {
  if(_adminResizeState && _adminResizeState.card) _saveAdminCardSize(_adminResizeState.card);
  document.removeEventListener('mousemove', _onAdminResizeMove);
  document.removeEventListener('mouseup', _stopAdminResize);
  _adminResizeState = null;
}

function _saveCache() {
  try {
    if(userData && userData.userid) localStorage.setItem('sh_cache_user', JSON.stringify(userData));
    if(group && group.id) localStorage.setItem('sh_cache_group', JSON.stringify(group));
    if(courses && courses.length) localStorage.setItem('sh_cache_courses', JSON.stringify(courses));
    if(allDl && allDl.length) localStorage.setItem('sh_cache_dl', JSON.stringify(allDl));
    localStorage.setItem('sh_cache_ts', Date.now());
  } catch(e) {}
}

function _loadCachedData() {
  try {
    const cachedUser = localStorage.getItem('sh_cache_user');
    const cachedGroup = localStorage.getItem('sh_cache_group');
    const cachedCourses = localStorage.getItem('sh_cache_courses');
    const cachedDl = localStorage.getItem('sh_cache_dl');
    const cacheTs = localStorage.getItem('sh_cache_ts');

    if(cachedUser) {
      userData = JSON.parse(cachedUser);
      const name = userData.fullname || 'Студент';
      document.getElementById('uname').textContent = name;
      document.getElementById('uav').textContent = name[0].toUpperCase();
      const today = new Date().toLocaleDateString('uk-UA',{weekday:'long',day:'numeric',month:'long'});
      document.getElementById('dash-sub').textContent = today + ' • ' + name;
      var dashSubHome = document.getElementById('dash-sub-home');
      if(dashSubHome) dashSubHome.textContent = today + ' • ' + name + ' • ' + (group.name || 'Група');
      // ── Передзавантажуємо overrides/settings з localStorage ──
      // щоб перший рендер (до відповіді Firebase) вже мав правильні дані
      // і завдання не "мигали" (з'являлись/пропадали)
      try {
        const localSettings = localStorage.getItem('ush_'+userData.userid);
        if(localSettings) {
          const ls = JSON.parse(localSettings);
          if(ls.dlOverrides && typeof ls.dlOverrides==='object') _dlOverrides = ls.dlOverrides;
          if(Array.isArray(ls.dlDeleted)) _dlDeleted = ls.dlDeleted;
          if(ls.dlUrgentH) _dlUrgentH = ls.dlUrgentH;
          if(ls.dlWarnD)   _dlWarnD   = ls.dlWarnD;
          if(ls.calNotes && typeof ls.calNotes==='object') _calNotes = ls.calNotes;
          if(ls.dlPriorityMap && typeof ls.dlPriorityMap==='object') _dlPriorityMap = ls.dlPriorityMap;
          if(Array.isArray(ls.dlFocusToday)) _dlFocusToday = ls.dlFocusToday;
          _moduleWeekManual = !!ls.moduleWeekManual;
          _moduleWeekStart = ls.moduleWeekStart || '';
          _moduleWeekEnd = ls.moduleWeekEnd || '';
        }
      } catch(e2) {}
    }
    if(cachedGroup) { const cg = JSON.parse(cachedGroup); if(!group.id) group = cg; }
    if(cachedCourses) { courses = JSON.parse(cachedCourses); renderCourses(); }
    if(cachedDl) {
      allDl = JSON.parse(cachedDl);
      scheduleRender();
    }
    // Cache is a normal fast-start path. Do not show warnings until a real Moodle request fails.
  } catch(e) {}
}


async function loadUserInfo() {
  try {
    const d = await moodleCall('core_webservice_get_site_info');
    if(!d) return;
    userData = d;
    // Remembered so loadUserRole still has an id to read on a later
    // offline start, when this function never runs.
    try {
      if(d.userid != null) localStorage.setItem('sh_uid', String(d.userid));
      if(d.fullname) localStorage.setItem('sh_name', d.fullname);
    } catch(e) {}
    const name = d.fullname || 'Студент';
    document.getElementById('uname').textContent = name;
    const avatarUrl = d.userpictureurl || null;
    const uav = document.getElementById('uav');
    if(avatarUrl && !avatarUrl.includes('/f/default')) {
      const img = document.createElement('img');
      img.src = avatarUrl;
      img.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:50%;';
      img.onerror = function(){ uav.textContent = name[0].toUpperCase(); uav.style.padding=''; };
      uav.style.padding = '0';
      uav.textContent = '';
      uav.appendChild(img);
    } else {
      uav.textContent = name[0].toUpperCase();
    }
    const today = new Date().toLocaleDateString('uk-UA',{weekday:'long',day:'numeric',month:'long'});
    document.getElementById('dash-sub').textContent = today + ' • ' + name;
    var dashSubHome = document.getElementById('dash-sub-home');
    if(dashSubHome) dashSubHome.textContent = today + ' • ' + name + ' • ' + (group.name || 'Група');
    if (window._db && userData.userid) {
      const { doc, setDoc } = window._fb;
      await setDoc(doc(window._db,'users',String(userData.userid)), {
        name, groupId: group.id, groupName: group.name,
        moodleId: userData.userid, lastSeen: Date.now()
      }, { merge: true });
    }
    _saveCache();
  } catch(e) {}
}

// Every branch reports itself. A role that silently falls back to
// "student" is indistinguishable from one that was never set, from one
// the read failed on, and from one this function overwrote itself - and
// the old version could do the last of those: it wrote role:'student'
// whenever the field looked falsy, which destroys an admin role set by
// hand. It now only fills the field in when it is genuinely absent, and
// never touches a document whose role it could not read.
// initApp skips loadUserInfo() whenever the session is offline or the
// Moodle token is empty, and that is where userData.userid comes from -
// so every degraded entry used to arrive here with no id, bail out on the
// first line and silently leave an administrator as a student. The id is
// remembered from the last successful login so the role can still be read
// from Firestore, which does not depend on Moodle being reachable.
// The remembered role is tied to the account it belongs to, never to the
// device. An earlier version of this remembered only the role and, worse,
// adopted a remembered Moodle id when the current session had none - so
// on a shared browser the next person to sign in inherited whoever last
// used it, superadmin included. A cached role is now only ever applied to
// the same user id that produced it, and an unknown id gets student.
function _cachedRoleFor(uid) {
  try {
    if (!uid) return null;
    if (localStorage.getItem('sh_role_uid') !== String(uid)) return null;
    const cached = localStorage.getItem('sh_role');
    return (cached && ROLES[cached]) ? cached : null;
  } catch(e) { return null; }
}

async function loadUserRole() {
  if (!window._db || !userData.userid) {
    const cached = _cachedRoleFor(userData.userid);
    if (cached) {
      userRole = cached;
      console.warn('[role] cannot reach Firestore — keeping this account\'s last known role "' + cached + '"');
    } else {
      userRole = 'student';
      console.warn('[role] no Firestore or no userid, and no cached role for this account — student');
    }
    document.getElementById('urole').textContent = ROLES[userRole] || 'Студент';
    document.getElementById('uav').style.background = ROLE_COLORS[userRole] || '#f0c040';
    _applyProfileDisplay();
    return false;
  }
  const uid = String(userData.userid);
  const { doc, getDoc, updateDoc } = window._fb;
  try {
    const snap = await getDoc(doc(window._db,'users',uid));
    if (!snap.exists()) {
      userRole = 'student';
      console.warn('[role] users/' + uid + ' does not exist — nothing to read a role from');
    } else {
      const data = snap.data();
      if (data.banned) {
        doLogout();
        showErr('Ваш акаунт заблоковано адміністратором.');
        return true;
      }
      const raw = data.role;
      if (typeof raw === 'string' && ROLES[raw.trim()]) {
        userRole = raw.trim();
        console.info('[role] users/' + uid + ' → ' + userRole);
      } else {
        // Treated as a student, but nothing is written back. This used to
        // initialise the field to 'student', and that is what kept erasing
        // a hand-set role: loadUserRole runs more than once per session,
        // and a pass that read the document before the field was there
        // would persist 'student' over it moments later. A missing role
        // simply means student; only an administrator writes this field.
        userRole = 'student';
        console.warn('[role] users/' + uid + ' has no usable role field (got ' +
          JSON.stringify(raw) + ') — treating as student, not writing anything. Valid values: ' +
          Object.keys(ROLES).join(', '));
      }
      userData.nickname = data.nickname || '';
      userData.avatarUrl = data.avatarUrl || '';
    }
  } catch(e) {
    // A failed read is not evidence of a lower role, so keep the last one
    // we actually resolved instead of dropping to student.
    var lastKnown = null;
    lastKnown = _cachedRoleFor(uid);
    userRole = lastKnown || 'student';
    console.error('[role] could not read users/' + uid + ':', (e && e.code) || '', e && e.message,
      lastKnown ? '— keeping this account\'s last known role "' + lastKnown + '"' : '');
  }
  // Stored with the id it belongs to, so it can never be handed to a
  // different account on the same device.
  try {
    localStorage.setItem('sh_role', userRole);
    localStorage.setItem('sh_role_uid', uid);
  } catch(e) {}
  document.getElementById('urole').textContent = ROLES[userRole] || 'Студент';
  document.getElementById('uav').style.background = ROLE_COLORS[userRole] || '#f0c040';
  _applyProfileDisplay();
  return false;
}

// ── PROFILE (nickname + custom avatar) ──
function _applyProfileDisplay() {
  var displayName = userData.nickname || userData.fullname || 'Студент';
  var uname = document.getElementById('uname');
  if (uname) uname.textContent = displayName;
  var uav = document.getElementById('uav');
  if (uav) {
    if (userData.avatarUrl) {
      uav.style.padding = '0';
      uav.innerHTML = '<img src="'+escHtml(userData.avatarUrl)+'" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">';
    } else if (!uav.querySelector('img')) {
      uav.textContent = displayName[0].toUpperCase();
    }
  }
}
function openProfileModal() {
  var preview = document.getElementById('profile-avatar-preview');
  if (userData.avatarUrl) {
    preview.style.padding = '0';
    preview.innerHTML = '<img src="'+escHtml(userData.avatarUrl)+'" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">';
  } else {
    preview.innerHTML = '';
    preview.style.padding = '';
    preview.textContent = (userData.fullname||'?')[0].toUpperCase();
  }
  document.getElementById('profile-nickname').value = userData.nickname || '';
  document.getElementById('profile-real-name').textContent = userData.fullname || '';
  _profilePendingAvatar = null;
  showModal('profile');
}
var _profilePendingAvatar = null;
function handleProfileAvatarSelect(input) {
  var file = input.files && input.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { alert('Оберіть зображення'); return; }
  var reader = new FileReader();
  reader.onload = function(e) {
    var img = new Image();
    img.onload = function() {
      var maxSize = 160;
      var scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      var ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      _profilePendingAvatar = canvas.toDataURL('image/jpeg', 0.85);
      var preview = document.getElementById('profile-avatar-preview');
      preview.style.padding = '0';
      preview.innerHTML = '<img src="'+_profilePendingAvatar+'" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">';
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
  input.value = '';
}
async function saveProfileSettings() {
  if (!window._db || !userData.userid) return;
  var nickname = document.getElementById('profile-nickname').value.trim();
  var update = { nickname: nickname };
  if (_profilePendingAvatar) update.avatarUrl = _profilePendingAvatar;
  try {
    const { doc, updateDoc } = window._fb;
    await updateDoc(doc(window._db,'users',String(userData.userid)), update);
    userData.nickname = nickname;
    if (_profilePendingAvatar) userData.avatarUrl = _profilePendingAvatar;
    _applyProfileDisplay();
    _profilePendingAvatar = null;
    closeModal('profile');
  } catch(e) {
    alert('Не вдалося зберегти: ' + (e.message||e));
  }
}

function setupNav() {
  const show = canAdmin() && !_guestMode;
  document.getElementById('admin-section').style.display = show ? '' : 'none';
  document.getElementById('nav-admin').style.display = show ? '' : 'none';
}

var SCHEDULE_BASE_URL = 'http://rasp.kart.edu.ua';
var SCHEDULE_FACULTY_URL = SCHEDULE_BASE_URL + '/faculty';
var SCHEDULE_PROXY_URL = 'https://schedule-proxy.dvdkunec.workers.dev';
var SCHEDULE_FILTERS_KEY = 'sh_schedule_filters_v1';
var SCHEDULE_VIEW_GROUP_KEY = 'sh_schedule_view_group_v1';
var SCHEDULE_CACHE_KEY = 'sh_schedule_cache_v1';
var _scheduleUiReady = false;
var _scheduleState = { loaded:false, loading:false, header:null, rows:null, filters:null, caption:'' };
var _scheduleKnownGroups = [];

var SCHEDULE_YEARS = [
  { id:'87', label:'Навчальний рік 2025-2026 денний' },
  { id:'85', label:'Навчальний рік 2025-2026 заочний' },
  { id:'81', label:'Навчальний рік 2024-2025 денна форма здобуття освіти' },
  { id:'83', label:'Навчальний рік 2024-2025 заочна форма здобуття освіти' },
  { id:'75', label:'Навчальний рік 2023-2024' },
  { id:'76', label:'Навчальний рік 2023-2024 заочний' },
  { id:'62', label:'Навчальний рік 2022-2023' },
  { id:'65', label:'Навчальний рік 2022-2023 заочний' },
  { id:'53', label:'Навчальний рік 2021-2022' },
  { id:'63', label:'Навчальний рік 2020-2021' },
  { id:'36', label:'Навчальний рік 2019-2020' },
  { id:'37', label:'Навчальний рік 2019-2020 заочний' },
  { id:'32', label:'Навчальний рік 2018-2019' },
  { id:'33', label:'Навчальний рік 2018-2019 заочний' },
  { id:'20', label:'Навчальний рік 2017-2018' },
  { id:'17', label:'Навчальний рік 2016-2017' },
  { id:'9', label:'Навчальний рік 2015-2016' },
  { id:'8', label:'Навчальний рік 2014-2015' }
];
var SCHEDULE_SEMESTERS = [
  { id:'1', label:'осінній (1 семестр)' },
  { id:'2', label:'весняний (2 семестр)' }
];
var SCHEDULE_WEEK_TYPES = [
  { id:'0', label:'За обома тижнями' },
  { id:'1', label:'Парний тиждень' },
  { id:'2', label:'Непарний тиждень' }
];
var SCHEDULE_FACULTIES = [
  { id:'2', label:'Інформаційно-керуючі системи і технології' },
  { id:'5', label:'Будівельний' },
  { id:'11', label:'Навчально-науковий центр гуманітарної освіти' },
  { id:'3', label:'Економічний' },
  { id:'4', label:'Механіко-енергетичний' },
  { id:'1', label:'Управління процесами перевезень' }
];
var SCHEDULE_COURSE_OPTIONS = [
  { id:'1', label:'1 курс' }, { id:'2', label:'2 курс' }, { id:'3', label:'3 курс' },
  { id:'4', label:'4 курс' }, { id:'5', label:'5 курс' }, { id:'6', label:'6 курс' }
];
var SCHEDULE_WEEKDAY_OPTIONS = [
  { id:'1', label:'Пн' }, { id:'2', label:'Вт' }, { id:'3', label:'Ср' }, { id:'4', label:'Чт' },
  { id:'5', label:'Пт' }, { id:'6', label:'Сб' }, { id:'7', label:'Нд' }
];
var SCHEDULE_PAIR_OPTIONS = [
  { id:'1', label:'1 пара' }, { id:'2', label:'2 пара' }, { id:'3', label:'3 пара' }, { id:'4', label:'4 пара' },
  { id:'5', label:'5 пара' }, { id:'6', label:'6 пара' }, { id:'7', label:'7 пара' }, { id:'8', label:'8 пара' }
];

function _installScheduleUi() {
  var nav = document.getElementById('nav');
  if(nav) {
    var filesItem = nav.querySelector('.nav-item[onclick="go(\'files\')"]');
    var chatItem = nav.querySelector('.nav-item[onclick="go(\'chat\')"]');
    var materialsItem = nav.querySelector('.nav-item[onclick="go(\'materials\')"]');
    var notesItem = nav.querySelector('.nav-item[onclick="go(\'notes\')"]');
    if(chatItem) { chatItem.dataset.page = 'chat'; }
    if(filesItem) { filesItem.dataset.page = 'files'; }
    if(materialsItem) { materialsItem.dataset.page = 'materials'; }
    if(notesItem) { notesItem.dataset.page = 'notes'; }
    var scheduleItem = nav.querySelector('.nav-item[data-page="schedule"]');
    if(!scheduleItem) {
      scheduleItem = document.createElement('div');
      scheduleItem.className = 'nav-item';
      scheduleItem.dataset.page = 'schedule';
      scheduleItem.innerHTML = '<span class="ni"><i class=ic-calendar-range></i></span>Розклад';
      scheduleItem.onclick = function(){ go('schedule'); };
    }
    // The order used to be a side effect of two insertBefore calls, so it
    // depended on how many times this block had run: the first pass gave
    // Чати/Розклад, a second one flipped them. State the order instead of
    // deriving it - this reads the same and lands the same every time.
    var groupHeader = Array.prototype.slice.call(nav.querySelectorAll('.nav-section'))
      .filter(function(s){ return /груп/i.test(s.textContent || ''); })[0];
    if(groupHeader) {
      var anchor = groupHeader;
      [chatItem, scheduleItem, filesItem, materialsItem, notesItem].forEach(function(item){
        if(!item) return;
        anchor.after(item);
        anchor = item;
      });
    } else if(!scheduleItem.parentNode) {
      nav.appendChild(scheduleItem);
    }
  }

  if(document.getElementById('page-schedule')) return;
  var pageChat = document.getElementById('page-chat');
  if(!pageChat || !pageChat.parentNode) return;
  var page = document.createElement('div');
  page.className = 'page';
  page.id = 'page-schedule';
  page.innerHTML = [
    '<div class="page-header"><h2><i class=ic-calendar-range></i> Розклад</h2><p>Офіційний розклад з сайту універу прямо всередині StudentHub</p></div>',
    // Розклад і посилання збираються з чужих сайтів, тож похибки тут
    // неминучі — а помітити їх може лише той, хто знає свої пари.
    '<div class="schedule-bugnote">',
      '<span>Помітив помилку в розкладі чи не те посилання на пару? ',
      '<a href="https://www.patreon.com/cw/Student_Hub" target="_blank" rel="noopener">Напиши на Patreon</a></span>',
    '</div>',
    '<div class="schedule-shell">',
      '<div class="schedule-filter-card">',
        '<div class="schedule-filter-head">',
          '<div>',
            '<div class="schedule-filter-title">Параметри пошуку</div>',
            '<div class="schedule-filter-sub">Ті самі фільтри, що на сайті розкладу, але в інтерфейсі твого порталу.</div>',
          '</div>',
          '<div class="schedule-filter-actions">',
            '<button class="btn" onclick="resetScheduleFilters()">Скинути</button>',
            '<button class="btn a" onclick="loadFacultySchedule(true)">Пошук</button>',
          '</div>',
        '</div>',
        '<div class="schedule-filter-grid">',
          '<label class="schedule-field"><span>Рік</span><select id="sch-year"></select></label>',
          '<label class="schedule-field"><span>Семестр</span><select id="sch-semester"></select></label>',
          '<label class="schedule-field"><span>Тип тижня</span><select id="sch-week-type"></select></label>',
          '<label class="schedule-field"><span>Факультет</span><select id="sch-faculty"></select></label>',
        '</div>',
        '<div class="schedule-check-wrap">',
          '<div class="schedule-check-block"><div class="schedule-check-label">Курси</div><div class="schedule-chip-group" id="sch-courses"></div></div>',
          '<div class="schedule-check-block"><div class="schedule-check-label">Дні тижня</div><div class="schedule-chip-group" id="sch-weekdays"></div></div>',
          '<div class="schedule-check-block"><div class="schedule-check-label">Пари</div><div class="schedule-chip-group" id="sch-pairs"></div></div>',
        '</div>',
      '</div>',
      '<div class="schedule-meta">',
        '<div class="schedule-status" id="sch-status">Готово до пошуку. Параметри вже підлаштовані під твою групу.</div>',
        '<div class="schedule-meta-actions">',
          '<button class="btn social-btn" style="--social-open-width:112px;" onclick="loadFacultySchedule(true)" title="Оновити"><span class="social-ico">&#8635;</span><span class="social-label">Оновити</span></button>',
          '<a class="btn social-btn" style="--social-open-width:132px;" href="https://rasp.kart.edu.ua/faculty" target="_blank" rel="noopener" title="Сайт універу"><span class="social-ico">&#8599;</span><span class="social-label">Сайт універу</span></a>',
        '</div>',
      '</div>',
      '<div id="schedule-results" class="schedule-results"><div class="empty"><div class="emo"><i class=ic-calendar-range></i></div><p>Натисни «Пошук», щоб підтягнути розклад.</p></div></div>',
    '</div>',
    // Сесія — під розкладом, а не над ним: тижневий розклад потрібен щодня,
    // а екзамени раз на семестр, тож нагорі вони лише заважали.
    '<div id="unihub-exams" class="unihub-exams-below"></div>'
  ].join('');
  pageChat.insertAdjacentElement('afterend', page);
}

// The four dropdowns above are a hand-copied snapshot of the selects on
// the university's schedule page, so a new academic year could never
// show up on its own - 2026-2027 had been live upstream for a while
// with no way for it to reach here. Read the real lists instead and keep
// the built-in ones only as the offline fallback.
function _parseScheduleSelect(html, name) {
  var block = html.match(new RegExp('<select[^>]*name="' + name + '"[\\s\\S]*?<\\/select>', 'i'));
  if(!block) return [];
  var out = [], seen = {}, re = /<option[^>]*value="([^"]*)"[^>]*>([^<]*)</g, m;
  while((m = re.exec(block[0]))) {
    var id = m[1].trim();
    var label = m[2].replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
    if(!id || !label) continue;
    // The site lists the same заочний year under several ids; keep the
    // first, which is what its own dropdown resolves to.
    var key = label.toLowerCase();
    if(seen[key]) continue;
    seen[key] = 1;
    out.push({ id: id, label: label });
  }
  return out;
}

var _scheduleOptionsLive = false;
async function _refreshScheduleOptions() {
  if(_scheduleOptionsLive) return false;
  try {
    var resp = await fetch(SCHEDULE_PROXY_URL + '/faculty', { method: 'GET' });
    if(!resp.ok) throw new Error('HTTP ' + resp.status);
    var html = await resp.text();
    var years = _parseScheduleSelect(html, 'year_id');
    var semesters = _parseScheduleSelect(html, 'semester_id');
    var weekTypes = _parseScheduleSelect(html, 'week_type_id');
    var faculties = _parseScheduleSelect(html, 'faculty_id');
    if(!years.length) throw new Error('year_id select not found');
    SCHEDULE_YEARS = years;
    if(semesters.length) SCHEDULE_SEMESTERS = semesters;
    if(weekTypes.length) SCHEDULE_WEEK_TYPES = weekTypes;
    if(faculties.length) SCHEDULE_FACULTIES = faculties;
    _scheduleOptionsLive = true;
    console.info('[schedule] option lists refreshed from the university site:',
      years.length + ' years, ' + faculties.length + ' faculties');
    return true;
  } catch(e) {
    console.warn('[schedule] could not refresh option lists, using the built-in ones:', e && e.message);
    return false;
  }
}

function _refreshScheduleOptionsAndRefill() {
  return _refreshScheduleOptions().then(function(changed){
    if(!changed) return;
    var current = _collectScheduleFilters();
    _fillScheduleSelects();
    _applyScheduleFilters(current);
  });
}

function _fillScheduleSelects() {
  _fillScheduleSelect('sch-year', SCHEDULE_YEARS);
  _fillScheduleSelect('sch-semester', SCHEDULE_SEMESTERS);
  _fillScheduleSelect('sch-week-type', SCHEDULE_WEEK_TYPES);
  _fillScheduleSelect('sch-faculty', SCHEDULE_FACULTIES);
}

function _initScheduleUi() {
  if(_scheduleUiReady) return;
  if(!document.getElementById('page-schedule')) return;
  _scheduleUiReady = true;
  _installScheduleGroupPicker();
  _installScheduleSourceUi();
  renderUnihubExams();
  // true, а не false: UniHub тепер джерело за замовчуванням, тож при
  // відкритті сторінки його вміст треба одразу завантажити, інакше
  // користувач бачить порожню картку.
  setScheduleSource(_scheduleSource, true);

  // Fill from the built-ins first so the form is never empty, then swap
  // in the live lists and re-apply whatever the user had selected.
  _fillScheduleSelects();

  var saved = _readScheduleFilters();
  var defaults = _getDefaultScheduleFilters();
  _applyScheduleFilters(saved || defaults);

  // Списки років і факультетів тягнуться зі старого сайту, а той лежить
  // і віддає 523 по три секунди. Відколи UniHub став джерелом за
  // замовчуванням, цей запит на кожному відкритті сторінки нікому не
  // потрібен — робимо його лише тоді, коли старе джерело справді обрали.
  if(_scheduleSource === 'legacy') _refreshScheduleOptionsAndRefill();

  ['sch-year','sch-semester','sch-week-type','sch-faculty'].forEach(function(id){
    var el = document.getElementById(id);
    if(el) el.addEventListener('change', saveScheduleFilters);
  });
  var openBtn = document.querySelector('#page-schedule .schedule-meta-actions a.btn');
  if(openBtn) {
    openBtn.setAttribute('href', SCHEDULE_FACULTY_URL);
    openBtn.addEventListener('click', function(ev){
      ev.preventDefault();
      openScheduleSource();
    });
  }

  try {
    var rawCache = localStorage.getItem(SCHEDULE_CACHE_KEY);
    if(rawCache) {
      var cache = JSON.parse(rawCache);
      if(cache && cache.header && cache.rows) {
        _scheduleState.loaded = false;
        _scheduleState.header = cache.header;
        _scheduleState.rows = cache.rows;
        _scheduleState.caption = cache.caption || '';
        _scheduleState.filters = cache.filters || null;
      }
    }
  } catch(e) {}
}

// ── Where the schedule comes from ────────────────────────────────────
// The university moved the schedule to unihub.kart.edu.ua, which is a
// Blazor Server app: its pages talk to the server over a SignalR circuit
// instead of fetching JSON, so the lessons are not reachable as an API.
// It does expose /api/groups and /api/departments openly, but sends no
// CORS headers, so even those have to go through the proxy worker.
// Meanwhile the old site still answers but returns an empty grid for
// 2026-2027. Neither source is complete, so the choice is left to the
// user rather than guessed - and the moment unihub publishes lessons,
// only _loadUnihubSchedule below needs filling in.
var SCHEDULE_SOURCE_KEY = 'sh_schedule_source_v1';
var UNIHUB_URL = 'https://unihub.kart.edu.ua/';
var UNIHUB_API = SCHEDULE_PROXY_URL + '/unihub';   // worker route, see README
var _scheduleSource = (function(){
  // UniHub — тепер основне джерело: саме там університет веде розклад.
  // Старий сайт лишається другою вкладкою, бо на 2026-2027 він порожній.
  try { return localStorage.getItem(SCHEDULE_SOURCE_KEY) === 'legacy' ? 'legacy' : 'unihub'; }
  catch(e) { return 'unihub'; }
})();

function setScheduleSource(source, reload) {
  _scheduleSource = source === 'unihub' ? 'unihub' : 'legacy';
  try { localStorage.setItem(SCHEDULE_SOURCE_KEY, _scheduleSource); } catch(e) {}
  document.querySelectorAll('#schedule-source-tabs .schedule-mode-tab').forEach(function(b){
    b.classList.toggle('active', b.dataset.source === _scheduleSource);
  });
  var unihubCard = document.getElementById('schedule-unihub-card');
  // Everything in the shell except the switcher and the UniHub card is
  // the old source's UI. Selecting it by role rather than by a fixed list
  // of ids, because those ids are assigned by code paths that do not all
  // run.
  var shell = document.querySelector('#page-schedule .schedule-shell');
  if(shell) {
    Array.prototype.slice.call(shell.children).forEach(function(el){
      if(el.id === 'schedule-source-tabs' || el.id === 'schedule-unihub-card') return;
      el.style.display = _scheduleSource === 'legacy' ? '' : 'none';
    });
  }
  if(_scheduleSource === 'legacy') {
    // Списки підтягуємо тут, а не при відкритті сторінки: тепер це
    // єдине місце, де вони справді знадобляться.
    _refreshScheduleOptionsAndRefill();
    if(typeof setScheduleMode === 'function' && typeof _scheduleMode !== 'undefined' && _scheduleMode) {
      setScheduleMode(_scheduleMode, false);
    }
    if(unihubCard) unihubCard.style.display = 'none';
  } else if(unihubCard) {
    unihubCard.style.display = '';
    if(reload !== false) _loadUnihubSchedule();
  }
}

async function _loadUnihubSchedule() {
  var body = document.getElementById('unihub-body');
  if(!body) return;
  body.innerHTML = '<div class="loading"><div class="spinner"></div>Завантажуємо розклад…</div>';

  // Зібраний розклад лежить у самому репозиторії — той самий домен, тож
  // ані проксі, ані CORS тут не потрібні, і працює навіть офлайн.
  var collected = null;
  try {
    var r = await fetch('schedule/unihub.json?v=' + (typeof APP_BUILD !== 'undefined' ? APP_BUILD : '1'));
    if(r.ok) collected = await r.json();
  } catch(e) { console.warn('[unihub] no collected schedule yet:', e && e.message); }

  // Список груп — живий, з UniHub через проксі. Він ширший за зібраний
  // розклад, тому групу видно навіть тоді, коли пар для неї ще не зібрано.
  var live = null;
  try {
    var r2 = await fetch(UNIHUB_API + '/api/groups');
    if(r2.ok) live = await r2.json();
  } catch(e) { console.warn('[unihub] groups request failed:', e && e.message); }

  var openBtn = '<button class="btn a" type="button" onclick="openSafeUrl(UNIHUB_URL)">Відкрити UniHub <i class=ic-arrow-up-right></i></button>';
  var collectedGroups = (collected && collected.groups) || {};
  var names = Object.keys(collectedGroups);

  if(!names.length && !Array.isArray(live)) {
    body.innerHTML =
      '<div class="schedule-fallback-card">' +
        '<div class="schedule-fallback-emo"><i class=ic-construction></i></div>' +
        '<div class="schedule-fallback-title">Розклад ще не зібрано</div>' +
        '<p class="schedule-fallback-copy">UniHub не віддає розклад як дані, тому його збирають окремо — ' +
        'запуском Actions у репозиторії. Поки що можна відкрити сайт напряму.</p>' +
        '<div class="schedule-fallback-actions">' + openBtn + '</div>' +
      '</div>';
    return;
  }

  var all = {};
  (Array.isArray(live) ? live : []).forEach(function(g){
    if(g && g.name) all[g.name] = { name:g.name, sub:(g.educationProgramName || ''), course:g.course, has:false };
  });
  names.forEach(function(n){
    var c = collectedGroups[n];
    all[n] = { name:n, sub:(all[n] && all[n].sub) || c.faculty || '', course:(all[n] && all[n].course) || c.course, has:true };
  });
  var list = Object.keys(all).map(function(k){ return all[k]; })
    .sort(function(a,b){ return (b.has?1:0)-(a.has?1:0) || a.name.localeCompare(b.name); });

  var built = collected && collected.builtAt ? new Date(collected.builtAt).toLocaleDateString('uk-UA') : null;
  body.innerHTML =
    '<div class="schedule-fallback-card is-plain">' +
      '<div class="schedule-fallback-title">Розклад з UniHub' +
        (names.length ? ' <span class="online-count">' + names.length + '</span>' : '') + '</div>' +
      '<p class="schedule-fallback-copy">' +
        (built ? 'Зібрано ' + escHtml(built) + (collected.year ? ', ' + escHtml(collected.year) : '') + '. ' : '') +
        'Обери групу, щоб побачити пари.</p>' +
      '<div id="unihub-recent" class="unihub-recent"></div>' +
      '<input class="tb-input" id="unihub-q" placeholder="Знайти групу…" style="width:100%;margin:10px 0;">' +
      // Розклад іде одразу під пошуком, а список груп — під ним: коли
      // групу обрано, гортати до пар не треба. Поки нічого не обрано,
      // цей блок порожній і не займає місця, тож вигляд той самий.
      '<div id="unihub-result"></div>' +
      '<div id="unihub-groups" class="unihub-groups"></div>' +
      '<div class="schedule-fallback-actions" style="margin-top:10px;">' + openBtn +
        '<button class="btn" type="button" onclick="refreshZoomLinks(this)"><i class=ic-video></i> Зібрати посилання на Zoom</button>' +
      '</div>' +
      '<div id="zoom-status" class="unihub-zoom-status"></div>' +
    '</div>';

  _zoomLoadCache();
  _zoomRenderStatus();
  window._unihubCollected = collectedGroups;
  var render = function(q){
    var needle = String(q||'').trim().toLowerCase();
    var rows = list.filter(function(g){
      return !needle || g.name.toLowerCase().indexOf(needle) !== -1 || (g.sub||'').toLowerCase().indexOf(needle) !== -1;
    }).slice(0, 60);
    document.getElementById('unihub-groups').innerHTML = rows.length
      ? rows.map(function(g){
          return '<div class="unihub-group' + (g.has ? ' has-schedule' : '') + '"' +
            (g.has ? ' onclick="showUnihubGroup(this.dataset.g)" data-g="' + escHtml(g.name) + '"' : '') + '>' +
            '<div class="unihub-group-name">' + escHtml(g.name) +
              (g.has ? '<span class="unihub-badge">розклад є</span>' : '') + '</div>' +
            '<div class="unihub-group-sub">' + escHtml(g.sub || '') +
              (g.course ? ' • ' + escHtml(String(g.course)) + ' курс' : '') + '</div>' +
          '</div>';
        }).join('')
      : '<div class="online-empty">Нічого не знайдено</div>';
  };
  render('');
  // Історія малювалася лише у відповідь на клік, тож після перезавантаження
  // сторінки кнопки зникали, хоча самі записи в сховищі лишалися.
  _renderUnihubRecent();
  var q = document.getElementById('unihub-q');
  if(q) q.oninput = debounce(function(){ render(q.value); }, 150);
}

// Дві останні відкриті групи — щоб не шукати щоразу ту саму. Двох
// вистачає: своя група і та, з ким ділиш пари.
var UNIHUB_RECENT_KEY = 'sh_unihub_recent_v1';
function _unihubRecent() {
  try {
    var raw = JSON.parse(localStorage.getItem(UNIHUB_RECENT_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter(function(x){ return typeof x === 'string'; }).slice(0, 2) : [];
  } catch(e) { return []; }
}
function _rememberUnihubGroup(name) {
  if(!name) return;
  var list = _unihubRecent().filter(function(n){ return n !== name; });
  list.unshift(name);
  list = list.slice(0, 2);
  try { localStorage.setItem(UNIHUB_RECENT_KEY, JSON.stringify(list)); } catch(e) {}
  _renderUnihubRecent();
}
function _renderUnihubRecent() {
  var box = document.getElementById('unihub-recent');
  if(!box) return;
  var collected = window._unihubCollected || {};
  // Показуємо лише ті, для яких розклад справді є: інакше кнопка
  // обіцяє те, чого немає.
  var list = _unihubRecent().filter(function(n){ return collected[n]; });
  if(!list.length) { box.innerHTML = ''; return; }
  box.innerHTML = '<span class="unihub-recent-label">Останні:</span>' +
    list.map(function(n){
      return '<button class="unihub-recent-btn" type="button" data-g="' + escHtml(n) + '" ' +
        'onclick="showUnihubGroup(this.dataset.g)">' + escHtml(n) + '</button>';
    }).join('');
}

// Обрана чверть тижня: '' = показувати все, інакше 'парний' / 'непарний'.
var _uhParity = '';
var _uhGroupName = '';

function setUnihubParity(p) {
  _uhParity = (_uhParity === p) ? '' : p;
  _renderUnihubGroup();
}

function closeUnihubGroup() {
  var root = document.getElementById('unihub-result');
  if(root) root.innerHTML = '';
  _uhGroupName = '';
  _uhParity = '';
}

function showUnihubGroup(name) {
  _uhGroupName = name;
  _uhParity = '';
  _rememberUnihubGroup(name);
  _renderUnihubGroup();
}

function _renderUnihubGroup() {
  var name = _uhGroupName;
  var data = (window._unihubCollected || {})[name];
  var root = document.getElementById('unihub-result');
  if(!root) return;
  if(!data) { root.innerHTML = '<div class="online-empty">Для цієї групи розклад ще не зібрано</div>'; return; }

  var head = '<div class="unihub-schedule-head">' +
      '<span>' + escHtml(name) + '<span class="unihub-head-sub">' + escHtml(data.faculty || '') +
        (data.course ? ' • ' + escHtml(String(data.course)) : '') + '</span></span>' +
      '<div class="uh-parity-switch">' +
        '<button class="uh-parity-btn' + (_uhParity === 'парний' ? ' on' : '') + '" type="button" ' +
          'onclick="setUnihubParity(\'парний\')">Парний</button>' +
        '<button class="uh-parity-btn' + (_uhParity === 'непарний' ? ' on' : '') + '" type="button" ' +
          'onclick="setUnihubParity(\'непарний\')">Непарний</button>' +
        '<button class="btn" type="button" onclick="closeUnihubGroup()">✕</button>' +
      '</div>' +
    '</div>';

  var week = (data.days || []).map(function(d){
    // Пара без позначки чверті йде щотижня, тому потрапляє в обидва фільтри.
    var lessons = (d.lessons || []).filter(function(l){
      if(!_uhParity) return true;
      var p = (l.parity || '').toLowerCase();
      return !p || p === _uhParity;
    });

    // Варіанти однієї пари (той самий номер) склеюємо в один блок: інакше
    // між "3. ... ПАРНИЙ" і "3. ... НЕПАРНИЙ" зяє такий самий проміжок, як
    // між різними парами, і вони читаються як дві окремі.
    var slots = [];
    lessons.forEach(function(l){
      var last = slots[slots.length - 1];
      if(last && last.num === l.num) last.items.push(l);
      else slots.push({ num: l.num, items: [l] });
    });

    var body = slots.map(function(slot){
      return '<div class="uh-slot">' + slot.items.map(function(l){
        var parity = (l.parity || '').toLowerCase();
        var z = _zoomForLesson(l, name);
        return '<div class="uh-lesson">' +
          '<div class="uh-lesson-title">' +
            '<b>' + escHtml(l.num) + '.</b> ' + escHtml(l.subject) +
            (l.kind ? ', <span class="uh-kind" data-kind="' + escHtml(l.kind) + '">' + escHtml(l.kind) + '</span>' : '') +
          '</div>' +
          (l.teacher ? '<div class="uh-teacher"><span class="uh-ico"><i class=ic-user></i></span>' + escHtml(l.teacher) + '</div>' : '') +
          '<div class="uh-badges">' +
            (l.time ? '<span class="uh-badge">' + escHtml(l.time) + '</span>' : '') +
            (parity ? '<span class="uh-badge uh-parity" data-parity="' + escHtml(parity) + '">' +
              escHtml(l.parity.toUpperCase()) + '</span>' : '') +
            _zoomBadgeHtml(z) +
            _courseBtnHtml(l) +
          '</div>' +
        '</div>';
      }).join('') + '</div>';
    }).join('');

    return '<div class="uh-day">' +
      '<div class="uh-day-head">' + escHtml(d.day) + '</div>' +
      '<div class="uh-day-body">' + (body || '<div class="uh-free">Пар немає</div>') + '</div>' +
    '</div>';
  }).join('');

  root.innerHTML = '<div class="unihub-schedule">' + head + '<div class="uh-week">' + week + '</div></div>';
}

// ===== Посилання на Zoom =====
// У Moodle пара в Zoom — це не окремий модуль, а текстова врізка на
// сторінці курсу («Час проведення on-line занять», «Лектори»), тому
// жодна функція API її як дані не віддає: доводиться розбирати HTML.
// Прив'язуємо посилання до пари за ПІБ викладача — в розкладі UniHub
// воно записане так само повно, як у Moodle («Сіроклин Іван Миколайович»).
// Розкладок врізки дві, і обидві трапляються в реальних курсах:
//   1) <a>Посилання на Zoom</a> Прізвище <a>Ім'я По-батькові</a>
//      Ідентифікатор конференції: 920 580 9295 Пароль: 0
//   2) 4 курс <a>Прізвище Ім'я По-батькові</a> … Zoom ID: … passcode: …
//      <a>ZOOM Ім'я Прізвище</a>
// Тобто ім'я стоїть то після посилання, то перед ним. Тому врізку
// спершу ріжемо на абзаци, і вже всередині абзацу шукаємо в обидва боки:
// інакше до посилання чіпляється прізвище наступного викладача.

var ZOOM_CACHE_KEY = 'sh_zoom_v1';
var ZOOM_TTL_MS = 7 * 24 * 3600 * 1000;
// Піднімати щоразу, коли міняється розбір врізок. Записи, зібрані
// старішою версією, доводиться саме викидати, а не правити: інакше
// виправлений парсер нічого не змінює, бо поруч лежать старі хибні
// записи й підставляються замість нових.
var ZOOM_PARSE_VERSION = 4;
var _zoomSharedStale = false;
var _zoomLinks = [];
// Підсумок останнього збору: скільки курсів переглянули, скільки знайшли
// і які Moodle не віддав. Без цього незрозуміло, чому кнопок менше, ніж пар.
var _zoomLastRun = null;

function _zoomNorm(s) {
  return String(s || '').toLowerCase()
    .replace(/[’`ʼ]/g, "'")
    .replace(/[^0-9a-zа-яіїєґ' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function _zoomClean(s) {
  return String(s || '')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ПІБ — це два-три слова з великої літери поспіль. Службові слова теж
// пишуться з великої («Посилання», «Ідентифікатор»), але в такий ланцюжок
// не стають, а ті, що могли б, відсіюємо окремо.
var _ZOOM_PIB = /[А-ЯІЇЄҐ][а-яіїєґ'’-]+(?:\s+[А-ЯІЇЄҐ][а-яіїєґ'’-]+){1,2}/g;
// Межу слова тут не можна писати через \b: у JS вона рахується за
// латиницею, тож між пробілом і «Л» ніякої межі немає і шаблон не
// спрацьовує зовсім. Замість неї — явна перевірка на не-літеру.
var _ZOOM_NL = '[^А-Яа-яІіЇїЄєҐґA-Za-z]';
var _ZOOM_NOT_NAME = new RegExp('^(Посилання|Ідентифікатор|Конференція|Час|Лектор|Лектори|Викладач|Викладачі|Пароль|Зустріч|Підключитися|Перенесення)(' + _ZOOM_NL + '|$)', 'i');

// Титули й підписи стоять упритул до ПІБ («Лектор Кім Катерина
// Володимирівна»), і ланцюжок слів із великої літери захоплює їх разом з
// іменем. Викидаємо їх із тексту до пошуку, а не відсіюємо знайдене:
// інакше «Лектор Кім Катерина» відпадає цілком — разом із прізвищем.
var _ZOOM_TITLES = new RegExp(
  '(^|' + _ZOOM_NL + ')(Провідний|Лектори|Лектора|Лектор|Керівник|Викладачі|Викладач|Доцент|Професор|' +
  'Асистент|Старший|Кандидат|Онлайн|Заняття|Посилання|Конференції|Конференція|Конференцію|Пароль|Час|' +
  'Зустріч|Перенесення|Підключитися)(?=' + _ZOOM_NL + '|$)', 'gi');

// last=true бере ОСТАННЄ входження замість першого. Це потрібно, коли
// опис стоїть перед посиланням: у довгій врізці перед ним лежить хвіст
// попереднього запису, і найближчий до посилання — саме останній.
function _matchPick(text, re, last) {
  var g = new RegExp(re.source, re.flags.indexOf('g') === -1 ? re.flags + 'g' : re.flags);
  var m, found = null;
  while((m = g.exec(text))) {
    found = m;
    if(!last) break;
    if(m.index === g.lastIndex) g.lastIndex++;
  }
  return found;
}

function _zoomPib(text, last) {
  var t = _zoomClean(text)
    .split(/Ідентифікатор|Zoom\s*ID|Meeting\s*ID|Пароль|passcode|password|e-?mail|тел[.:]/i)[0]
    .replace(_ZOOM_TITLES, '$1 ');
  var found = (t.match(_ZOOM_PIB) || []).filter(function(n){ return !_ZOOM_NOT_NAME.test(n); });
  if(!found.length) return '';
  return last ? found[found.length - 1] : found[0];
}

// Спільні посилання пише будь-який студент, тож адресу перевіряємо за
// самим сайтом, а не за словом «zoom.us» десь усередині: інакше під
// кнопкою «Zoom» могла б опинитися підробна сторінка входу.
function _isMeetUrl(url) {
  try {
    var u = new URL(String(url));
    return /^https?:$/.test(u.protocol) && !u.username &&
      /(^|\.)(zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com)$/i.test(u.hostname);
  } catch(e) { return false; }
}
var _ZOOM_HOST = /zoom\.us\/j\/|meet\.google\.com\/|teams\.microsoft\.com\//i;

// Посилання трапляється і тегом, і «голим» текстом: Moodle не завжди
// перетворює його на <a>. Ловимо обидва випадки одним проходом і
// прибираємо дублікат, коли текст посилання дорівнює самому посиланню.
function _zoomUrls(text) {
  var out = [], m, cursor = 0;
  var re = /href="([^"]+)"|(https?:\/\/[^\s<>"']+)/gi;
  while((m = re.exec(text))) {
    // Пропускаємо тільки те, що лежить усередині вже зчитаного
    // посилання: підпис лінка часто дорівнює самому лінку. А ось
    // однакові адреси в РІЗНИХ місцях врізки — це різні записи
    // (одну кімнату дають і на лекцію, і на практику), і викидати
    // їх не можна: тоді текст наступного запису дістається чужому.
    if(m.index < cursor) continue;
    var u = (m[1] || m[2] || '').replace(/&amp;/g, '&').replace(/[).,;]+$/, '');
    if(!_ZOOM_HOST.test(u)) continue;
    // Кінець посилання — це закривний </a>, а не кінець самого href.
    var end = re.lastIndex;
    if(m[1]) {
      var close = text.indexOf('</a>', end);
      if(close !== -1) end = close + 4;
    }
    cursor = end;
    out.push({ url: u, at: m.index, end: end });
  }
  return out;
}

// Між словом і значенням буває що завгодно: двокрапка, пробіл, «конференції
// у ZOOM», просто нічого («ZOOM ідентифікатор 6920659822»). Тому дозволяємо
// будь-який текст без цифр, а не конкретний роздільник.
// Читаємо по очищеному тексту, а не по розмітці: «<strong>Пароль
// конференції</strong>: 299292» інакше не збирається — між словом і
// двокрапкою стоїть тег.
function _zoomId(text, last) {
  var m = _matchPick(_zoomClean(text),
    /(?:Ідентифікатор|Zoom\s*ID|Meeting\s*ID)[^\d]{0,30}(\d[\d\s]{6,})/i, last);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

function _zoomPass(text, last) {
  var s = _zoomClean(text);
  // Спершу варіант із двокрапкою: «Пароль конференції: 299292». Без
  // вимоги двокрапки сюди потрапляло слово «конференції» замість коду.
  var m = _matchPick(s, /(?:Пароль|Код доступу|Код|passcode|password)[^:]{0,30}:\s*([^\s,]+)/i, last);
  if(m) return m[1];
  // Потім без неї: «пароль 555». Значення має починатися з цифри, інакше
  // під нього підходить будь-яке наступне слово.
  m = _matchPick(s, /(?:Пароль|Код доступу|passcode|password)\s+(\d[0-9A-Za-z]{2,19})\b/i, last);
  return m ? m[1] : '';
}

// Шифр групи в тексті: «101-МКТ-Д24». У табличних врізках він стоїть
// просто в сусідній комірці рядка, і це найточніший ключ із можливих —
// точніший за предмет, бо не залежить від того, як названо курс.
var _ZOOM_GROUP = /\b\d{3}[-–][А-ЯІЇЄҐ]{2,6}[-–][ДЗдз]\d{2}\b/g;

function _zoomGroups(text, last) {
  var t = _zoomClean(text);
  // Наприкінці запису пишуть «Розклад занять: 101-МКТ-Д24 - вівторок…»,
  // і ці шифри належать попередньому викладачеві, а не наступному. Коли
  // опис іде перед посиланням, читаємо лише від останнього «Група».
  if(last) {
    var head = _matchPick(t, /Груп[аи]/i, true);
    if(head) t = t.slice(head.index);
  }
  var found = t.match(_ZOOM_GROUP) || [];
  var seen = {};
  return found.filter(function(g){
    var k = g.toUpperCase();
    if(seen[k]) return false;
    seen[k] = 1;
    return true;
  });
}

function _zoomKind(text) {
  var t = _zoomClean(text).toLowerCase();
  if(/практичн/.test(t)) return 'Практика';
  if(/лектор|лекці/.test(t)) return 'Лекція';
  return '';
}

// Опис конференції стоїть або перед посиланням, або після нього, і в
// межах однієї врізки — завжди однаково. Тому визначаємо бік один раз:
// дивимося, з якого боку від ПЕРШОГО посилання взагалі є що читати.
// Робити це для кожного посилання окремо не можна — текст між двома
// посиланнями належить рівно одному з них, і без спільного правила
// другий забирає дані першого.
function _zoomSide(whole, hits) {
  var head = whole.slice(0, hits[0].at);
  if(_zoomId(head) || _zoomPass(head) || _zoomPib(head)) return 'before';
  var tail = whole.slice(hits[0].end, hits.length > 1 ? hits[1].at : whole.length);
  if(_zoomId(tail) || _zoomPass(tail) || _zoomPib(tail)) return 'after';
  return 'before';
}

function _zoomParse(html) {
  if(!html) return [];
  var whole = String(html);
  if(!_ZOOM_HOST.test(whole)) return [];

  var hits = _zoomUrls(whole);
  if(!hits.length) return [];
  var side = _zoomSide(whole, hits);

  // Коли опис іде перед посиланням, у вікні лежить ще й хвіст
  // попереднього запису, тож беремо останнє входження — найближче.
  var last = side === 'before';
  var carriedKind = '';
  var out = hits.map(function(hit, i){
    var win = hits.length === 1 ? whole
      : side === 'before'
        ? whole.slice(i === 0 ? 0 : hits[i - 1].end, hit.at)
        : whole.slice(hit.end, i + 1 < hits.length ? hits[i + 1].at : whole.length);
    // «Лектори» і «Викладачі практичних занять» — це заголовки списків:
    // слово стоїть один раз, а стосується всіх записів під ним.
    var kind = _zoomKind(win);
    if(kind) carriedKind = kind; else kind = carriedKind;
    return {
      teacher: _zoomPib(win, last),
      groups: _zoomGroups(win, last),
      kind: kind,
      url: hit.url,
      meetingId: _zoomId(win, last),
      passcode: _zoomPass(win, last)
    };
  });

  // Ідентифікатор завжди зашитий у саме посилання — це надійніше за
  // будь-який текст поруч, тож беремо звідти, якщо його ще немає.
  out.forEach(function(z){
    if(z.meetingId) return;
    var m = z.url.match(/zoom\.us\/j\/(\d{8,})/i);
    if(m) z.meetingId = m[1].replace(/^(\d{3})(\d{3})(\d+)$/, '$1 $2 $3');
  });
  return out;
}

// Назву курсу кожна кафедра пише по-своєму, спільне лише розташування:
// спершу рік і форма навчання, потім предмет, наприкінці викладачі.
//   «2026/2027-1-денна/заочна-Системи керування рухом поїздів (УПП)-Сіроклин І.М.»
//   «2026/2027 - 1- д - ІМПС - Пономаренко В. копіювання 1»
//   «2026-27-1-денна, УПП-Правознавство-Кім К.В.»
// Тому не шукаємо один шаблон, а зрізаємо початок і кінець за змістом.
// Семестр пишуть і «1», і «1/2», і «1,2»; форму навчання — «денна»,
// «денна/заочна», «денна,заочна», «д», «д,з». Кома тут така сама
// звичайна, як слеш, і саме на ній розбір спотикався.
var _ZOOM_HEAD = /^(\d{1,4}([\/,]\d{1,4})*|[іiІ]?\d{1,2}|(денна|заочна|вечірня|дистанційна)[^-]*|[дзДЗ]([\/,]\s*[дзДЗ])*)$/i;
var _ZOOM_TEACHER_TAIL = /^[А-ЯІЇЄҐ][а-яіїєґ'’-]+\s+[А-ЯІЇЄҐ]\.\s*([А-ЯІЇЄҐ]\.)?$/;

function _zoomSubject(fullname) {
  // \w у JS — це латиниця, тож «копіювання» через \w* не зрізається:
  // перелічуємо кириличні літери явно.
  var s = String(fullname || '')
    .replace(/\s*копіюванн[а-яіїєґ]*\s*\d*\s*$/i, '')
    .trim();
  var parts = s.split(/\s*[-–—]\s*/).map(function(x){ return x.trim(); }).filter(Boolean);
  while(parts.length > 1 && _ZOOM_HEAD.test(parts[0])) parts.shift();
  // Хвіст — це викладачі: «Кім К.В.» або «Сіроклин І.М., Лазарев О.В.».
  while(parts.length > 1) {
    var last = parts[parts.length - 1];
    var allNames = last.split(/\s*,\s*/).filter(Boolean).every(function(n){
      return _ZOOM_TEACHER_TAIL.test(n);
    });
    if(!allNames) break;
    parts.pop();
  }
  return (parts.join(' - ') || s)
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/[_\s]\d+\s*[кk]$/i, '')   // «…_3к» — номер курсу, не частина назви
    .trim();
}

// «Іноземна мова (за професійним спрямуванням)» у розкладі — і «ІМПС»
// у назві курсу. Це той самий предмет, тож окрім точного збігу назв
// пробуємо скорочення за першими літерами значущих слів.
var _ZOOM_SKIP_WORD = /^(за|та|і|й|з|із|на|для|в|у|про|до|the|of|and)$/i;

function _zoomAbbr(subject) {
  var words = _zoomNorm(subject).split(' ').filter(function(w){
    return w && !_ZOOM_SKIP_WORD.test(w);
  });
  return words.map(function(w){ return w[0]; }).join('');
}

// Ключ містить і посилання: одну кімнату дають на кілька предметів, а
// один предмет буває в кількох кімнатах (лекція й практика), і губити
// жодну з них не можна.
function _zoomKey(z) {
  return [_zoomNorm(z.teacher), _zoomNorm(z.subject), (z.groups || []).join(','), z.url].join(' :: ');
}

function _zoomMerge(list) {
  var seen = {};
  _zoomLinks.concat(list || []).forEach(function(z){
    // Запис без викладача теж потрібен: у багатьох врізках імені немає
    // взагалі, і тоді пара знаходиться за предметом або шифром групи.
    if(!z || !_isMeetUrl(z.url)) return;
    seen[_zoomKey(z)] = z;
  });
  _zoomLinks = Object.keys(seen).map(function(k){ return seen[k]; });
}

function _zoomLoadCache() {
  try {
    var raw = JSON.parse(localStorage.getItem(ZOOM_CACHE_KEY) || 'null');
    // Кеш, зібраний старішим розбором, не лагодиться — його треба
    // перезібрати. Інакше виправлення парсера нічого не змінює: на
    // екран і далі йдуть учорашні хибні записи.
    if(raw && Array.isArray(raw.links) && raw.v === ZOOM_PARSE_VERSION) {
      _zoomMerge(raw.links);
      return raw.builtAt || 0;
    }
    // Застарілий кеш прибираємо одразу, інакше він лежатиме доти,
    // доки не збереться новий, і весь цей час підмінятиме собою свіжі.
    if(raw) localStorage.removeItem(ZOOM_CACHE_KEY);
  } catch(e) {}
  return 0;
}

function _zoomSaveCache() {
  try {
    localStorage.setItem(ZOOM_CACHE_KEY, JSON.stringify({
      v: ZOOM_PARSE_VERSION, builtAt: Date.now(), links: _zoomLinks
    }));
  } catch(e) {}
}

// Назва поля в Firestore не може містити крапок і слешів, тому з
// посилання лишаємо тільки літери й цифри.
function _zoomDocKey(url) {
  return 'u_' + String(url).replace(/[^0-9a-zA-Z]+/g, '').slice(-40);
}

// Курси бачить лише той, хто в них записаний, тож зібране віддаємо
// спільним документом: одногрупник, у якого предмет той самий, а курс у
// Moodle інший, інакше кнопки не побачить.
async function _zoomPublish() {
  if(!window._db || !window._fb || !_zoomLinks.length) return;
  try {
    var fb = window._fb;
    var map = {};
    _zoomLinks.forEach(function(z){
      // Ключ — саме посилання, а не порядковий номер. З номером кожна
      // пересборка створювала НОВІ ключі, а merge старі не прибирає,
      // тож у документі назавжди лишалися записи всіх попередніх,
      // ще хибних, розборів — і саме вони потім і показувалися.
      map[_zoomDocKey(z.url)] = {
        v: ZOOM_PARSE_VERSION,
        teacher: z.teacher || '', subject: z.subject || '',
        groups: z.groups || [], kind: z.kind || '', course: z.course || '',
        url: z.url, meetingId: z.meetingId || '', passcode: z.passcode || '', at: Date.now()
      };
    });
    // Поки в документі лежать записи старих версій, merge їх не чистить.
    // Один раз перезаписуємо документ цілком, далі знову доповнюємо.
    var purge = _zoomSharedStale;
    // Міняти вже зібране можуть лише модератори, студент — тільки додавати
    // нове: інакше будь-хто підмінив би посилання на пару всім одразу.
    if(!canMod()) {
      var snap = await fb.getDoc(fb.doc(window._db, 'zoomLinks', 'shared'));
      var have = (snap.exists() && (snap.data() || {}).links) || {};
      Object.keys(have).forEach(function(k){ delete map[k]; });
      if(!Object.keys(map).length) return;
      purge = false;
    }
    await fb.setDoc(fb.doc(window._db, 'zoomLinks', 'shared'), { links: map }, { merge: !purge });
    _zoomSharedStale = false;
  } catch(e) {
    // Найчастіше це permission-denied, поки в правилах немає zoomLinks.
    // Локальний кеш від цього не страждає, тому просто пишемо в консоль.
    console.warn('[zoom] не вдалося поділитися посиланнями:', e && e.code || e);
  }
}

async function _zoomLoadShared() {
  if(!window._db || !window._fb) return;
  try {
    var fb = window._fb;
    var snap = await fb.getDoc(fb.doc(window._db, 'zoomLinks', 'shared'));
    var links = snap && snap.exists() ? (snap.data() || {}).links : null;
    if(!links) return;
    var all = Object.keys(links).map(function(k){ return links[k]; });
    var fresh = all.filter(function(z){ return z && z.v === ZOOM_PARSE_VERSION; });
    if(fresh.length !== all.length) {
      // У документі лежать записи старого розбору. Не читаємо їх і
      // позначаємо, що при наступному збиранні документ треба
      // перезаписати цілком, а не доповнити.
      _zoomSharedStale = true;
      console.warn('[zoom] у спільному документі ' + (all.length - fresh.length) +
        ' записів старого розбору — пропускаємо, їх перезапише наступний збір.');
    }
    if(!fresh.length) return;
    _zoomMerge(fresh);
    _zoomSaveCache();
    if(_uhGroupName) _renderUnihubGroup();
  } catch(e) {
    console.warn('[zoom] не вдалося прочитати спільні посилання:', e && e.code || e);
  }
}

async function collectZoomLinks(manual) {
  if(collectZoomLinks._busy) return _zoomLinks;
  if(!token || !Array.isArray(courses) || !courses.length) return _zoomLinks;
  collectZoomLinks._busy = true;
  var found = [];
  var failed = [];
  try {
    // Пачками по чотири: Moodle і без того інколи віддає 403, а пустити
    // всі запити разом — найпростіший спосіб це на себе накликати.
    for(var i = 0; i < courses.length; i += 4) {
      await Promise.all(courses.slice(i, i + 4).map(async function(c){
        try {
          var secs = await moodlePost('core_course_get_contents', { courseid: c.id });
          // Курс, який Moodle не віддав, — це не «посилань немає», а
          // «ми не подивилися». Мовчки ковтати це не можна: інакше
          // незрозуміло, чому кнопок менше, ніж пар.
          if(!Array.isArray(secs)) { failed.push(c.fullname || c.shortname || c.id); return; }
          var subject = _zoomSubject(c.fullname || c.shortname || '');
          secs.forEach(function(s){
            var blocks = [s.summary || ''];
            (s.modules || []).forEach(function(m){ blocks.push(m.description || ''); });
            blocks.forEach(function(html){
              _zoomParse(html).forEach(function(z){
                found.push({
                  teacher: z.teacher || '', subject: subject, groups: z.groups || [],
                  kind: z.kind || '', url: z.url,
                  meetingId: z.meetingId, passcode: z.passcode,
                  course: c.fullname || c.shortname || ''
                });
              });
            });
          });
        } catch(e) { failed.push(c.fullname || c.shortname || c.id); }
      }));
    }
  } finally { collectZoomLinks._busy = false; }

  _zoomMerge(found);
  _zoomSaveCache();
  _zoomPublish();
  if(_uhGroupName) _renderUnihubGroup();
  _zoomLastRun = { scanned: courses.length, found: found.length, failed: failed };
  if(failed.length) console.warn('[zoom] Moodle не віддав курси:', failed);
  _zoomRenderStatus(manual);
  return _zoomLinks;
}

// Після входу збираємо тихо й не частіше разу на тиждень: розклад пар у
// Zoom за семестр майже не рухається, а обхід усіх курсів — це десяток
// запитів до Moodle.
function _zoomAutoCollect() {
  var builtAt = _zoomLoadCache();
  _zoomLoadShared();
  if(Date.now() - builtAt < ZOOM_TTL_MS) return;
  setTimeout(function(){ collectZoomLinks(false); }, 4000);
}

// Кілька різних кімнат — це не вибір, а вгадування. Віддаємо посилання
// лише тоді, коли воно одне: чуже посилання гірше за відсутнє.
function _zoomOnly(list) {
  if(!list || !list.length) return null;
  var urls = {};
  list.forEach(function(z){ urls[z.url] = 1; });
  return Object.keys(urls).length === 1 ? list[0] : null;
}

// Звужуємо список, але тільки якщо після звуження щось лишилося:
// ознака, якої в даних немає, не повинна відкидати всі варіанти.
function _zoomNarrow(list, fn) {
  var hit = list.filter(fn);
  return hit.length ? hit : list;
}

function _zoomSubjectMatches(z, lesson) {
  var zs = _zoomNorm(z.subject);
  var sk = _zoomNorm(lesson.subject);
  if(!zs || !sk) return false;
  if(zs === sk) return true;
  // «Іноземна мова» в розкладі і «Іноземна мова (за професійним
  // спрямуванням)» у Moodle — той самий предмет, дописаний довше.
  if(zs.indexOf(sk) === 0 || sk.indexOf(zs) === 0) return true;
  var ak = _zoomAbbr(lesson.subject);
  return ak.length >= 3 && zs.replace(/\s/g, '') === ak;
}

// Пара → курс у Moodle. Тримається на тій самій перевірці назви, що й
// посилання, але корисна навіть тоді, коли посилання не підчепилося:
// у відкритому курсі врізка з конференцією видно як є.
// Для кнопки курсу можна звіряти назви вільніше, ніж для посилання:
// вона лише відкриває курс, а повну назву видно в заголовку. Тут
// вистачає, щоб усі значущі слова коротшої назви знайшлися в довшій —
// це ловить «Вантажні перевезення» проти «Вантажні перевезення та
// комерційна робота» й подібні розбіжності формулювань.
function _courseLooseMatch(courseSubject, lessonSubject) {
  // «теорії» і «теорія» — те саме слово в різних відмінках, тож
  // порівнюємо без двох останніх літер. Грубо, але для назв предметів
  // вистачає, а короткі слова лишаємо як є.
  var words = function(s){
    return _zoomNorm(s).split(' ').filter(function(w){
      return w.length > 2 && !_ZOOM_SKIP_WORD.test(w);
    }).map(function(w){ return w.length > 5 ? w.slice(0, w.length - 2) : w; });
  };
  var a = words(courseSubject), b = words(lessonSubject);
  if(a.length < 2 || b.length < 2) return false;
  var short = a.length <= b.length ? a : b;
  var long  = a.length <= b.length ? b : a;
  return short.every(function(w){ return long.indexOf(w) !== -1; });
}

function _courseForLesson(lesson) {
  if(!lesson || !Array.isArray(courses) || !courses.length) return null;
  var subjectOf = function(c){ return _zoomSubject(c.fullname || c.shortname || ''); };
  var hit = courses.filter(function(c){
    return _zoomSubjectMatches({ subject: subjectOf(c) }, lesson);
  });
  if(!hit.length) {
    hit = courses.filter(function(c){ return _courseLooseMatch(subjectOf(c), lesson.subject); });
  }
  if(hit.length === 1) return hit[0];
  if(!hit.length) return null;
  // Той самий предмет у кількох курсах — розрізняємо за прізвищем: у
  // назві курсу воно стоїть у кінці («…-Правознавство-Кім К.В.»).
  var sur = _zoomNorm(lesson.teacher).split(' ')[0];
  if(sur && sur.length > 2) {
    var byT = hit.filter(function(c){ return _zoomNorm(c.fullname || '').indexOf(sur) !== -1; });
    if(byT.length) return byT[0];
  }
  // На відміну від посилання, тут помилитися майже нічим: кнопка лише
  // відкриває курс, а його повну назву видно в заголовку. Тож коли
  // кандидатів кілька, краще показати перший, ніж не показати нічого.
  return hit[0];
}

// Перемалювати те, що в парах залежить від списку курсів і посилань.
function _refreshLessonExtras() {
  try {
    if(typeof _uhGroupName !== 'undefined' && _uhGroupName) _renderUnihubGroup();
  } catch(e) { console.warn('[schedule] не вдалося перемалювати пари:', e && e.message); }
}

function _courseBtnHtml(lesson) {
  var c = _courseForLesson(lesson);
  if(!c) return '';
  return '<button class="uh-course" type="button" data-cid="' + escHtml(String(c.id)) + '" ' +
    'data-cname="' + escHtml(c.fullname || c.shortname || 'Курс') + '" ' +
    'title="Відкрити курс" ' +
    'onclick="openCourseContents(this.dataset.cid, null, this.dataset.cname)"><i class=ic-book-open></i> Курс</button>';
}

function _zoomForLesson(lesson, groupName) {
  // Посилання, яке UniHub сам показує біля пари, надійніше за будь-який
  // розбір врізок Moodle — беремо його першим.
  var official = (typeof _unihubOfficialZoom === 'function') ? _unihubOfficialZoom(lesson) : null;
  if(official) return official;
  if(!lesson || !_zoomLinks.length) return null;
  var tk = _zoomNorm(lesson.teacher);
  var gk = String(groupName || '').toUpperCase();

  // Предмет — обов'язкова умова, а не одна з підказок. Без неї шифр
  // групи притягував до пари кімнату зовсім іншого предмета: у
  // табличній врізці група згадана один раз на весь курс, і збіг по
  // ній сам собою не означає нічого.
  var cand = _zoomLinks.filter(function(z){ return _zoomSubjectMatches(z, lesson); });

  // Той самий предмет читають кільком потокам, і курсів у Moodle теж
  // кілька. Якщо для пари вдалося визначити курс — беремо посилання
  // лише з нього, інакше в хід ідуть кімнати чужого потоку.
  var course = _courseForLesson(lesson);
  if(course && cand.length) {
    var ownName = course.fullname || course.shortname || '';
    var own = cand.filter(function(z){ return z.course && z.course === ownName; });
    if(own.length) cand = own;
  }

  if(cand.length) {
    if(gk) cand = _zoomNarrow(cand, function(z){
      return (z.groups || []).some(function(g){ return g.toUpperCase() === gk; });
    });
    // Лекцію й практику ведуть різні люди з різних кімнат, і таблиця
    // у врізці прямо про це й каже.
    if(lesson.kind) cand = _zoomNarrow(cand, function(z){ return z.kind === lesson.kind; });

    if(tk) {
      var byT = cand.filter(function(z){ return _zoomNorm(z.teacher) === tk; });
      if(byT.length) return _zoomOnly(byT);
      // Викладача пари серед записів немає, а імена там узагалі
      // проставлені — отже, це чиїсь інші кімнати. Раніше в такому разі
      // підставлявся запис без імені, і пара отримувала чуже посилання.
      if(cand.some(function(z){ return z.teacher; })) return null;
    }
    var hit = _zoomOnly(cand);
    if(hit) return hit;
  }

  // Назви можуть не збігатися зовсім: у Moodle «Правознавство», у
  // розкладі «Основи права». Тоді єдиний надійний доказ — повний ПІБ.
  if(tk) return _zoomOnly(_zoomLinks.filter(function(z){ return _zoomNorm(z.teacher) === tk; }));
  return null;
}

// Частина конференцій просить ідентифікатор і код руками — саме посилання
// туди не пускає. Тримати їх у title не можна: на телефоні підказки немає
// взагалі, а це більшість. Тому поруч із посиланням окрема кнопка «ⓘ»,
// яка їх показує, з копіюванням у буфер.
function _zoomBadgeHtml(z) {
  if(!z) return '';
  var rows = _zoomInfoRows(z);
  return '<span class="zoom-wrap">' +
    '<a class="uh-zoom" href="' + escHtml(z.url) + '" target="_blank" rel="noopener"><i class=ic-video></i> Zoom</a>' +
    (rows
      ? '<button class="zoom-i" type="button" title="Ідентифікатор і код" ' +
          'onclick="_toggleZoomInfo(this)">ⓘ</button>' +
        '<span class="zoom-info" hidden>' + rows + '</span>'
      : '') +
  '</span>';
}

// Курс, з якого взято посилання, показуємо завжди: коли кімната раптом
// не та, видно одразу, звідки вона приїхала, — інакше лишається гадати.
function _zoomInfoRows(z) {
  var rows = '';
  if(z.meetingId) rows += _zoomInfoRow('Ідентифікатор', z.meetingId, z.meetingId.replace(/\s+/g, ''));
  if(z.passcode)  rows += _zoomInfoRow('Код', z.passcode, z.passcode);
  // Чиє це посилання — видно одразу, без відкривання курсу. Якщо
  // прізвище тут не те, що в парі, помилка впадає в око сама.
  var src = [];
  if(z.teacher) src.push('Кімната: ' + z.teacher + (z.kind ? ' • ' + z.kind : ''));
  if(z.course || z.subject) src.push('З курсу: ' + (z.course || z.subject));
  if(src.length) rows += '<span class="zi-row zi-src">' + escHtml(src.join('\n')) + '</span>';
  return rows;
}

function _zoomInfoRow(label, shown, copyValue) {
  return '<span class="zi-row">' +
    '<span class="zi-k">' + escHtml(label) + '</span>' +
    '<code class="zi-v">' + escHtml(shown) + '</code>' +
    '<button class="zi-copy" type="button" data-v="' + escHtml(copyValue) + '" ' +
      'onclick="_copyZoom(this)">копіювати</button>' +
  '</span>';
}

function _toggleZoomInfo(btn) {
  var box = btn.parentNode.querySelector('.zoom-info');
  if(!box) return;
  var open = !box.hasAttribute('hidden');
  // Відкритою лишається одна: кілька розгорнутих панелей у щільній
  // сітці розкладу розсовують колонки й читати стає нічого.
  Array.prototype.forEach.call(document.querySelectorAll('.zoom-info'), function(el){
    el.setAttribute('hidden', '');
    if(el.parentNode) el.parentNode.classList.remove('open');
  });
  if(!open) {
    box.removeAttribute('hidden');
    btn.parentNode.classList.add('open');
  }
}

function _copyZoom(btn) {
  var value = btn.dataset.v || '';
  var done = function(){
    var prev = btn.textContent;
    btn.textContent = 'скопійовано';
    setTimeout(function(){ btn.textContent = prev; }, 1200);
  };
  try {
    if(navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(done, function(){ _copyZoomFallback(value, done); });
    } else _copyZoomFallback(value, done);
  } catch(e) { _copyZoomFallback(value, done); }
}

// Safari до сімнадцятої версії не дає clipboard без жесту в тому ж такті,
// та й на http його немає зовсім — лишається старий спосіб.
function _copyZoomFallback(value, done) {
  try {
    var ta = document.createElement('textarea');
    ta.value = value;
    ta.style.cssText = 'position:fixed;top:-100px;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    done();
  } catch(e) {}
}

// Діагностика: показати, що саме зібралося і звідки. Без цього
// «кнопка веде не туди» неможливо перевірити — видно лише наслідок.
function zoomDump() {
  console.log('[zoom] версія розбору ' + ZOOM_PARSE_VERSION + ', записів ' + _zoomLinks.length);
  console.table(_zoomLinks.map(function(z){
    return {
      предмет: z.subject || '', викладач: z.teacher || '', вид: z.kind || '',
      групи: (z.groups || []).join(' '), ідентифікатор: z.meetingId || '',
      код: z.passcode || '', посилання: z.url, курс: z.course || ''
    };
  }));
  return _zoomLinks;
}

function _zoomRenderStatus(showRun) {
  var el = document.getElementById('zoom-status');
  if(!el) return;
  if(!_zoomLinks.length && !_zoomLastRun) {
    el.textContent = token
      ? 'Посилань на Zoom ще немає — натисни «Зібрати посилання на Zoom».'
      : 'Посилання на Zoom збираються з твоїх курсів у Moodle — увійди, щоб їх підтягнути.';
    return;
  }
  var text = 'Посилань на Zoom: ' + _zoomLinks.length;
  if(showRun && _zoomLastRun) {
    text += '. Переглянуто курсів: ' + _zoomLastRun.scanned +
      ', знайдено цього разу: ' + _zoomLastRun.found + '.';
    if(_zoomLastRun.failed.length) {
      text += ' Moodle не віддав ' + _zoomLastRun.failed.length +
        ' — спробуй ще раз за хвилину.';
    }
    text += ' Кнопка стає біля пари, коли збігся шифр групи, викладач ' +
      'або предмет — інакше посилання лишається без пари.';
  }
  el.textContent = text;
}

async function refreshZoomLinks(btn) {
  if(!token) { alert('Посилання лежать у твоїх курсах у Moodle — спочатку увійди.'); return; }
  var prev = btn ? btn.innerHTML : '';
  if(btn) { btn.disabled = true; btn.innerHTML = '<i class=ic-loader></i> Збираємо…'; }
  try { await collectZoomLinks(true); }
  finally { if(btn) { btn.disabled = false; btn.innerHTML = prev; } }
}

// ===== Міст UniHub =====
// Оцінки, розклад сесії й особистий тиждень у UniHub доступні лише після
// входу, а API для них немає: дані існують тільки на відмальованій
// сторінці. Тому їх переносить сам студент — закладкою, яка працює на
// сторінці UniHub, читає з неї текст і передає сюди через postMessage.
// Пароль, cookies і токени закладка не чіпає й не бачить: тільки текст,
// який і так на екрані. Дані пишуться лише власнику — їх не видно ні
// іншим студентам, ні адмінам.

var UNIHUB_ORIGIN = 'https://unihub.kart.edu.ua';
var UNIHUB_STORE_KEY = 'sh_unihub_data_v1';
var _unihubData = { grades: null, week: null, exams: null };
var _unihubLocalOwner = '';

// Версія закладки. Піднімати, коли змінюється її код: StudentHub
// порівнює й підказує оновити закладку, якщо вона застаріла.
var UNIHUB_BRIDGE_VERSION = 2;

// Код закладки й сам збирач — в окремому файлі unihub-bridge.js: він
// потрібен лише у вікні синхронізації, а ще його бере скрипт
// автосинхронізації.
var _unihubBridgeLoading = null;
function _unihubLoadBridge() {
  if(typeof _unihubBridge === 'function') return Promise.resolve();
  if(_unihubBridgeLoading) return _unihubBridgeLoading;
  _unihubBridgeLoading = new Promise(function(res, rej){
    var s = document.createElement('script');
    s.src = 'unihub-bridge.js?v=' + (typeof APP_BUILD !== 'undefined' ? APP_BUILD : '1');
    s.onload = res;
    s.onerror = function(){ _unihubBridgeLoading = null; s.remove(); rej(new Error('bridge')); };
    document.head.appendChild(s);
  });
  return _unihubBridgeLoading;
}

// Текст закладки. Адресу сайту підставляємо з поточної сторінки: на
// живому сайті закладка шле дані на github.io, у локальній перевірці —
// на localhost, і ніколи нікуди більше.
function _unihubBookmarkletHref() {
  var src = '(' + _unihubBridge.toString() + ')(' + _unihubCollect.toString() + ',' +
    JSON.stringify(location.origin) + ',' +
    JSON.stringify(location.origin + location.pathname) + ',' +
    UNIHUB_BRIDGE_VERSION + ');';
  // Кодуємо лише те, що справді ламає адресу: «%», «#» (з нього в адресі
  // починається фрагмент і решта коду відрізалась би) і переноси рядків.
  // encodeURIComponent перетворював кожну кириллічну літеру на шість
  // символів, і закладка займала понад 22 тисячі — забагато, щоб
  // упевнено вставляти її на телефоні.
  src = src.replace(/\r?\n[ \t]+/g, '\n');
  return 'javascript:' + src.replace(/%/g, '%25').replace(/#/g, '%23').replace(/\r?\n/g, '%0A');
}

function _clipStr(s, n) { return String(s == null ? '' : s).slice(0, n || 200); }

// Перевіряємо форму даних і обрізаємо все, що довше за розумне: це
// повідомлення з іншого сайту, і довіряти йому наосліп не можна.
function _unihubNormalize(p) {
  if(!p || typeof p !== 'object' || !Array.isArray(p.items)) return null;
  if(['grades','week','exams'].indexOf(p.kind) === -1) return null;
  var items = p.items.slice(0, 80);
  var meta = {};
  Object.keys(p.meta || {}).slice(0, 10).forEach(function(k){ meta[_clipStr(k, 30)] = _clipStr(p.meta[k], 120); });
  var mod = function(m){
    m = m || {};
    return {
      marks: (Array.isArray(m.marks) ? m.marks : []).slice(0, 40).map(function(x){ return _clipStr(x, 8); }),
      current: _clipStr(m.current, 10), mk: _clipStr(m.mk, 10), total: _clipStr(m.total, 10), ects: _clipStr(m.ects, 4)
    };
  };
  if(p.kind === 'grades') {
    items = items.map(function(x){
      return {
        subject: _clipStr(x.subject, 160), teachers: _clipStr(x.teachers, 200), control: _clipStr(x.control, 40),
        m1: mod(x.m1), m2: mod(x.m2),
        avg: _clipStr(x.avg, 10), exam: _clipStr(x.exam, 10), final: _clipStr(x.final, 20), status: _clipStr(x.status, 30)
      };
    });
  } else if(p.kind === 'week') {
    items = items.map(function(x){
      var url = _clipStr(x.url, 400).trim();
      if(url && !/^https:\/\//i.test(url)) url = '';
      return {
        day: _clipStr(x.day, 40), num: _clipStr(x.num, 3), start: _clipStr(x.start, 5), end: _clipStr(x.end, 5),
        kind: _clipStr(x.kind, 30), subject: _clipStr(x.subject, 160), teacher: _clipStr(x.teacher, 120),
        place: _clipStr(x.place, 60), url: url
      };
    });
  } else {
    items = items.map(function(x){
      return {
        type: _clipStr(x.type, 40), subject: _clipStr(x.subject, 160), when: _clipStr(x.when, 30),
        teacher: _clipStr(x.teacher, 120), room: _clipStr(x.room, 60), max: _clipStr(x.max, 4)
      };
    });
  }
  return { kind: p.kind, at: Date.now(), meta: meta, items: items };
}

function _unihubLoadLocal() {
  try {
    var raw = JSON.parse(localStorage.getItem(UNIHUB_STORE_KEY) || 'null');
    if(raw && typeof raw === 'object') {
      _unihubLocalOwner = raw.owner || '';
      ['grades','week','exams'].forEach(function(k){ if(raw[k] && Array.isArray(raw[k].items)) _unihubData[k] = raw[k]; });
    }
  } catch(e) {}
}

// У копії на пристрої зберігаємо, чия вона: ключ спільний для всіх, хто
// входив на цьому пристрої, і без мітки наступний студент побачив би
// оцінки попереднього.
function _unihubSaveLocal() {
  try {
    var owner = (userData && userData.userid) ? String(userData.userid) : (_unihubLocalOwner || '');
    localStorage.setItem(UNIHUB_STORE_KEY, JSON.stringify({ owner: owner, grades: _unihubData.grades, week: _unihubData.week, exams: _unihubData.exams }));
  } catch(e) {}
}

// Копія з пристрою належить іншому акаунту — прибираємо, щойно стало
// відомо, хто увійшов.
function _unihubCheckOwner() {
  var me = (userData && userData.userid) ? String(userData.userid) : '';
  if(!me || !_unihubLocalOwner || _unihubLocalOwner === me) return;
  _unihubClearLocal();
}

function _unihubClearLocal() {
  _unihubData = { grades: null, week: null, exams: null };
  _unihubLocalOwner = '';
  _unihubHeld = null;
  try { localStorage.removeItem(UNIHUB_STORE_KEY); } catch(e) {}
  _unihubRenderAll();
}

function _unihubDoc() {
  var fb = window._fb;
  return fb.doc(window._db, 'unihubPrivate', String(userData.userid));
}

// Ім'я поля в документі unihubPrivate. Сирі дані UniHub — з префіксом,
// бо в тому ж документі лежить і таблиця оцінок (поле gradebook).
function _unihubField(kind) { return 'uh_' + kind; }

// Окремий документ, а не поле в userSettings: ті налаштування пишуться
// без merge і стерли б оцінки при першому ж збереженні дедлайнів.
async function _unihubSaveRemote(kind) {
  if(!window._db || !window._fb || !userData || !userData.userid) return;
  try {
    var patch = {}; patch[_unihubField(kind)] = _unihubData[kind];
    await window._fb.setDoc(_unihubDoc(), patch, { merge: true });
  } catch(e) {
    _unihubSyncError(e);
  }
}

// Якщо база не пускає, дані лишаються тільки на цьому пристрої. Раніше
// про це писалося лише в консоль — і виглядало як «телефон показує
// старе». Тепер кажемо прямо, один раз за сесію.
var _unihubSyncWarned = false;
function _unihubSyncError(err) {
  console.warn('[unihub] синхронізація між пристроями недоступна:', err && err.code || err);
  var denied = err && err.code === 'permission-denied';
  // Відмова ще не означає, що правила неправильні: найчастіше Moodle не
  // підтвердив вхід, і база не знає, чий це документ. Тоді пробуємо
  // увійти знову, а не радимо міняти правила.
  if(denied && !_authIsMine() && _offlineReason !== 'expired') { _authRetryStart(); return; }
  if(_unihubSyncWarned) return;
  _unihubSyncWarned = true;
  if(denied && !_authIsMine()) {
    _unihubToast('Сесія Moodle застаріла, тому оцінки зберігаються лише на цьому пристрої. Вийди й увійди знову.', 9000);
    return;
  }
  var admin = typeof userRole !== 'undefined' && /admin/.test(String(userRole));
  _unihubToast(denied && admin
    ? 'Оцінки не синхронізуються між пристроями: у правилах Firestore немає блоку unihubPrivate. Опублікуй firestore.rules.'
    : 'Оцінки поки зберігаються лише на цьому пристрої — синхронізація між пристроями тимчасово недоступна.', 9000);
}

// Живе стеження за особистим документом. Раніше дані з бази читалися
// один раз і лише після успішної відповіді Moodle зі списком курсів — а
// Moodle регулярно віддає 403, і тоді синхронізації просто не було.
// Таблиця оцінок і зовсім не перечитувалась, якщо на пристрої вже була
// хоч якась копія. Тепер зміни з комп'ютера доходять на телефон одразу,
// навіть коли він відкритий, а хто новіший — вирішує час зміни.
var _unihubUnsub = null;
function _startUnihubSync() {
  if(_unihubUnsub || !window._db || !window._fb || !userData || !userData.userid) return;
  _unihubCheckOwner();
  try {
    _unihubUnsub = window._fb.onSnapshot(_unihubDoc(), function(snap){
      // Відлуння власного запису, ще не підтвердженого сервером.
      if(snap.metadata && snap.metadata.hasPendingWrites) return;
      var d = snap.exists() ? (snap.data() || {}) : {};
      var changed = false;

      ['grades','week','exams'].forEach(function(k){
        var raw = d[_unihubField(k)] || d[k];
        var remote = raw && Array.isArray(raw.items) ? raw : null;
        var local = _unihubData[k];
        if(remote && (!local || (remote.at || 0) > (local.at || 0))) {
          _unihubData[k] = remote; changed = true;
        } else if(local && (!remote || (local.at || 0) > (remote.at || 0))) {
          // Перенесли тут, поки база була недоступна, — доносимо.
          _unihubSaveRemote(k);
        }
      });
      if(changed) _unihubSaveLocal();

      var book = d.gradebook;
      if(!_grLoaded && !_grSubjects.length) _grLocalLoad();
      if(book && Array.isArray(book.subjects) && (+book.updatedAt || 0) > _grBookAt) {
        _grBookApply(book);
        _grLoaded = true;
        _grLocalSave();
        changed = true;
      } else if(!book && _grSubjects.length && _grBookAt) {
        // Таблиця є лише на цьому пристрої — віддаємо її в базу.
        _grFireSave();
      }

      // Журнал UniHub новіший за той, що влито в таблицю, — вливаємо. Якщо
      // його вже влив інший пристрій, мітка в таблиці з бази це покаже, і
      // повторного запису (а з ним — пінг-понгу між пристроями) не буде.
      var g = _unihubData.grades;
      if(g && g.items && g.items.length && (g.at || 0) > _grBookUhAt) {
        if(_grApplyUnihub()) { _grFireSave(); changed = true; }
      }

      if(changed) {
        _unihubRenderAll();
        if(typeof renderGradesTable === 'function' && document.getElementById('grades-list')) renderGradesTable();
      }
    }, function(err){ _unihubUnsub = null; _unihubSyncError(err); });
    if(typeof unsubs !== 'undefined' && Array.isArray(unsubs)) unsubs.push(function(){ if(_unihubUnsub) _unihubUnsub(); _unihubUnsub = null; });
  } catch(e) {
    _unihubUnsub = null;
    console.warn('[unihub] не вдалося запустити синхронізацію:', e && e.message);
  }
}

function _unihubAccept(payload) {
  var data = _unihubNormalize(payload);
  if(!data) return null;
  // Порожній журнал не затирає наявний: найчастіше це сторінка, що не
  // встигла завантажитись, а не справжня відсутність оцінок.
  if(data.kind === 'grades' && !data.items.length) return null;
  _unihubData[data.kind] = data;
  _unihubSaveLocal();
  _unihubSaveRemote(data.kind);
  if(data.kind === 'grades') {
    // Оцінки з UniHub лягають у звичайну таблицю, де їх можна правити.
    // Якщо таблиця ще не завантажена (не ввійшов), підхопимо пізніше.
    if(_grLoaded || (userData && userData.userid)) {
      if(!_grLoaded) _grLocalLoad();
      _grApplyUnihub();
      _grFireSave();
      if(typeof renderGradesTable === 'function') renderGradesTable();
    }
  }
  return data;
}

// Дані можуть прийти у щойно відкриту вкладку, де вікна з інструкцією
// немає, — тоді без цього повідомлення не видно, що щось сталося.
function _unihubToast(text, ms) {
  var t = document.createElement('div');
  t.className = 'uhs-toast';
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(function(){ t.classList.add('out'); }, ms || 3600);
  setTimeout(function(){ t.remove(); }, (ms || 3600) + 600);
}

function _unihubApply(list) {
  var done = list.map(_unihubAccept).filter(Boolean);
  if(!done.length) return done;
  _unihubRenderAll();
  var names = { grades: 'оцінки', week: 'тиждень', exams: 'сесія' };
  var summary = done.map(function(d){ return names[d.kind] + ' (' + d.items.length + ')'; }).join(', ');
  _unihubToast('UniHub: оновлено — ' + summary);
  _unihubRenderSyncStatus('Готово: ' + summary + '.');
  return done;
}

// ===== Автосинхронізація =====
// Закладку треба натискати щоразу, а збирати дані без участі студента
// сайт не може: UniHub не віддає їх чужим сторінкам, і пароль від нього
// ми не просимо. Тому є невеликий скрипт для браузера
// (unihub-sync.user.js): він сам відкриває UniHub у фоновій вкладці,
// збирає те саме, що й закладка, і передає сюди. Розмовляє зі сторінкою
// через postMessage у межах цієї ж вкладки.
var UNIHUB_AUTO_KEY = 'sh_unihub_auto';
var UNIHUB_AUTO_TRY_KEY = 'sh_unihub_auto_try';
var UNIHUB_AUTO_AGE = 6 * 3600000;    // старіші дані оновлюємо самі
var UNIHUB_AUTO_RETRY = 3600000;      // але не частіше, ніж раз на годину
var _unihubHelper = '';               // версія помічника, якщо він є
var _unihubQuiet = false;             // це розширення: працює без вкладок
var UNIHUB_AUTO_QUIET_KEY = 'sh_unihub_auto_quiet';
var _unihubHelperState = '';          // '', 'working', 'login', 'error'
var _unihubHeld = null;               // дані іншої групи, чекають на згоду

// Розширення оновлює непомітно, тож з ним «само» ввімкнено одразу. Скрипт
// Tampermonkey для цього відкриває вкладку UniHub, і людям це заважає, —
// з ним лише за бажанням. Вибір для кожного запам'ятовуємо окремо.
function _unihubAutoOn() {
  try {
    return _unihubQuiet
      ? localStorage.getItem(UNIHUB_AUTO_QUIET_KEY) !== '0'
      : localStorage.getItem(UNIHUB_AUTO_KEY) === '1';
  } catch(e) { return _unihubQuiet; }
}
function setUnihubAuto(on) {
  try { localStorage.setItem(_unihubQuiet ? UNIHUB_AUTO_QUIET_KEY : UNIHUB_AUTO_KEY, on ? '1' : '0'); } catch(e) {}
  if(on) _unihubMaybeAuto();
}
function _unihubTellHelper(msg) {
  msg.source = 'studenthub';
  window.postMessage(msg, location.origin);
}
function _unihubSignedIn() {
  return !_guestMode && !!(userData && userData.userid);
}

// Наступна спроба не раніше, ніж за добу: коли UniHub просить увійти або
// там чужий акаунт, щогодини відкривати його у фоні немає сенсу. Щойно
// людина зайде в UniHub сама, скрипт забере дані й без цього.
function _unihubAutoPause() {
  try { localStorage.setItem(UNIHUB_AUTO_TRY_KEY, String(Date.now() + 24 * 3600000 - UNIHUB_AUTO_RETRY)); } catch(e) {}
}

function _unihubMaybeAuto() {
  if(!_unihubHelper || !_unihubAutoOn() || !_unihubSignedIn() || document.hidden) return;
  if(_unihubHelperState === 'working' || _unihubHeld) return;
  var now = Date.now(), last = 0;
  var fresh = ['grades','week','exams'].some(function(k){
    return _unihubData[k] && now - (_unihubData[k].at || 0) < UNIHUB_AUTO_AGE;
  });
  if(fresh) return;
  try { last = +localStorage.getItem(UNIHUB_AUTO_TRY_KEY) || 0; } catch(e) {}
  if(now - last < UNIHUB_AUTO_RETRY) return;
  try { localStorage.setItem(UNIHUB_AUTO_TRY_KEY, String(now)); } catch(e) {}
  _unihubTellHelper({ type: _unihubQuiet ? 'sync-quiet' : 'sync', manual: false });
}

function unihubSyncNow() {
  if(!_unihubHelper) return;
  if(!_unihubSignedIn()) { _unihubRenderSyncStatus('Спершу увійди в StudentHub.'); return; }
  _unihubHeld = null;
  _unihubHelperState = 'working';
  _unihubRenderSyncStatus(_unihubQuiet ? 'З\'єднуюся з UniHub…' : 'Відкриваю UniHub у фоні…');
  renderUnihubGrades();
  _unihubTellHelper({ type: _unihubQuiet ? 'sync-quiet' : 'sync', manual: true });
}

// У UniHub на цьому комп'ютері може бути відкритий чужий акаунт. Імені
// там надійно не прочитати, тож звіряємо групу: не та — самі не пишемо, а
// питаємо.
function _unihubForeignGroup(list) {
  var g = list.filter(function(p){ return p && p.kind === 'grades' && p.meta; })[0];
  var theirs = g ? _clipStr(g.meta.group, 40).trim().toUpperCase() : '';
  var mine = String(group && group.name || '').trim().toUpperCase();
  var shape = /^\d{3}-[^\s-]+-[^\s-]+\d{2}$/;
  return shape.test(theirs) && shape.test(mine) && theirs !== mine ? theirs : '';
}
function acceptUnihubHeld(yes) {
  var h = _unihubHeld;
  _unihubHeld = null;
  if(yes && h) _unihubApply(h.list); else _unihubAutoPause();
  renderUnihubGrades();
}

window.addEventListener('message', function(e){
  if(e.source !== window || e.origin !== location.origin) return;
  var d = e.data;
  if(!d || typeof d !== 'object' || d.source !== 'unihub-helper') return;
  if(d.type === 'hello') {
    // Стоять обидва — слухаємо розширення: воно не відкриває вкладок.
    if(_unihubQuiet && !d.quiet) return;
    var first = !_unihubHelper || (!!d.quiet && !_unihubQuiet);
    _unihubHelper = _clipStr(d.v, 12) || '1';
    _unihubQuiet = !!d.quiet;
    if(first) {
      renderUnihubGrades();
      if(document.getElementById('unihub-sync-modal')) openUnihubSync();
      // Даємо базі віддати свіжіші дані з іншого пристрою: можливо,
      // оновлювати вже нічого.
      setTimeout(_unihubMaybeAuto, 9000);
    }
    return;
  }
  if(d.type === 'status') {
    _unihubHelperState = ['working','login','error'].indexOf(d.state) !== -1 ? d.state : '';
    if(d.state === 'login') _unihubAutoPause();
    if(d.state !== 'done') _unihubRenderSyncStatus(_clipStr(d.text, 200));
    renderUnihubGrades();
    return;
  }
  if(d.type === 'data') {
    // Не увійшли або група ще не завантажилась — не підтверджуємо: скрипт
    // притримає дані й віддасть, коли буде кому.
    if(!_unihubSignedIn() || !group || !group.name || !Array.isArray(d.payloads)) return;
    _unihubTellHelper({ type: 'ack', at: d.at });
    if(d.at === _unihubLastAt) return;
    _unihubLastAt = d.at;
    _unihubHelperState = '';
    var list = d.payloads.slice(0, 5);
    var other = _unihubForeignGroup(list);
    if(other) {
      _unihubHeld = { list: list, group: other };
      _unihubRenderSyncStatus('В UniHub відкрито групу ' + other + ' — підтверди перенесення над таблицею оцінок.');
      renderUnihubGrades();
      return;
    }
    if(!_unihubApply(list).length) _unihubRenderSyncStatus('UniHub нічого не віддав. Спробуй ще раз трохи згодом.');
  }
});
var _unihubLastAt = 0;
// Скрипт міг завантажитися раніше за сторінку — гукаємо його.
_unihubTellHelper({ type: 'who' });
setInterval(_unihubMaybeAuto, 5 * 60000);
document.addEventListener('visibilitychange', function(){ if(!document.hidden) setTimeout(_unihubMaybeAuto, 3000); });

// Слухаємо лише UniHub. Повідомлення з будь-якого іншого сайту
// ігноруються мовчки, навіть якщо за формою схожі.
window.addEventListener('message', function(e){
  if(e.origin !== UNIHUB_ORIGIN || !e.data || typeof e.data !== 'object') return;
  if(e.data.type === 'unihub-ping') {
    try { e.source.postMessage({ type: 'unihub-ready' }, UNIHUB_ORIGIN); } catch(err) {}
    return;
  }
  if(e.data.type === 'unihub-start') {
    // Закладка вже на зв'язку й збирає дані — це кілька секунд.
    _unihubSyncStarted = 0;
    _unihubRenderSyncStatus('Збираю дані в UniHub…');
    _unihubToast('UniHub: збираю оцінки, тиждень і сесію…', 2600);
    return;
  }
  if(e.data.source !== 'unihub-bridge') return;
  _unihubSyncStarted = 0;
  var list = Array.isArray(e.data.payloads) ? e.data.payloads.slice(0, 5) : [e.data.payload];
  var done = _unihubApply(list);
  if(!done.length) return;
  try { localStorage.setItem('sh_unihub_bm_installed', '1'); } catch(err) {}
  if((e.data.v || 1) < UNIHUB_BRIDGE_VERSION) {
    // Стара закладка вміє менше (лише одну сторінку за раз). Дані
    // приймаємо, але підказуємо оновити.
    setTimeout(function(){ _unihubToast('Закладка застаріла — онови її: «Оцінки» → «Синхронізувати» → «Без розширення».', 5200); }, 4200);
  }
  try { e.source.postMessage({ type: 'unihub-ok', kinds: done.map(function(d){ return d.kind; }) }, UNIHUB_ORIGIN); } catch(err) {}
});

// Сторінку відкрила закладка, бо StudentHub ще не було відкрито:
// кажемо, що готові приймати, і прибираємо мітку з адреси.
var _unihubSyncStarted = 0;
(function(){
  if(location.hash !== '#unihub-sync') return;
  try { history.replaceState(null, '', location.pathname + location.search); } catch(e) {}
  _unihubSyncStarted = Date.now();
  if(window.opener) {
    try { window.opener.postMessage({ type: 'unihub-ready' }, UNIHUB_ORIGIN); } catch(e) {}
  }
  // Деякі браузери (вбудовані в Telegram чи Instagram) відкривають сайт у
  // тій самій вкладці, і зв'язок між вкладками рветься. Мовчати тоді не
  // можна — інакше незрозуміло, чому нічого не з'явилося. Сигнал
  // «почав збирати» приходить одразу, тож восьми секунд досить.
  setTimeout(function(){
    if(_unihubSyncStarted && Date.now() - _unihubSyncStarted < 60000) {
      _unihubToast(window.opener
        ? 'UniHub не відповів. Перевір, що ти там увійшов, і натисни закладку ще раз.'
        : 'Браузер відкрив StudentHub у тій самій вкладці, тож дані не передались. Спробуй у звичайному Chrome чи Safari.', 6000);
    }
  }, 8000);
})();

_unihubLoadLocal();
// Сторінка оцінок є в розмітці з самого початку, тож малюємо одразу;
// розклад сесії — коли побудується сторінка розкладу.
document.addEventListener('DOMContentLoaded', function(){ renderUnihubGrades(); });
if(document.readyState !== 'loading') setTimeout(function(){ renderUnihubGrades(); }, 0);

function _unihubAgo(ts) {
  if(!ts) return '';
  return new Date(ts).toLocaleString('uk-UA', { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' });
}

function _unihubParseWhen(s) {
  var m = String(s || '').match(/(\d{2})\.(\d{2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if(!m) return 0;
  return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0)).getTime();
}

// Над таблицею — лише звідки оцінки й коли оновлені. Самі оцінки тепер у
// звичайній таблиці, де їх можна правити; окрема картка дублювала б її.
function renderUnihubGrades() {
  var el = document.getElementById('unihub-grades');
  if(!el) return;
  var g = _unihubData.grades;
  var note = _unihubHelperNote();
  if(!g || !g.items.length) {
    el.innerHTML = note +
      '<div class="uhg-empty">' +
        '<div><b>Оцінки з UniHub</b><br><span>Офіційний журнал: модулі, МК, ECTS і підсумок — у цій таблиці, з можливістю правити.</span></div>' +
        '<button class="btn a" type="button" onclick="openUnihubSync(\'grades\')">' + (_unihubHelper ? 'Завантажити' : 'Підключити UniHub') + '</button>' +
      '</div>';
    return;
  }
  var m = g.meta || {};
  el.innerHTML = note +
    '<div class="uhg-bar">' +
      '<div class="uhg-bar-text"><b>Джерело: UniHub</b> · ' +
        escHtml([m.group, m.year, m.semester].filter(Boolean).join(' · ')) +
        ' · оновлено ' + escHtml(_unihubAgo(g.at)) +
        (_unihubHelper && _unihubAutoOn() ? ' · <span class="uhg-auto">само</span>' : '') +
        (m.average ? ' · середній <b>' + escHtml(m.average) + '</b>' : '') +
        '<div class="uhg-bar-hint">Твої правки позначаються «вручну» й не зникають при оновленні; ↺ повертає число з UniHub. ' +
        'Поки семестр триває, підсумок сірий: FX означає «ще не набрано», а не «не здав».</div>' +
      '</div>' +
      '<button class="btn" type="button" onclick="openUnihubSync(\'grades\')"' + (_unihubHelperState === 'working' ? ' disabled' : '') + '>' +
        (_unihubHelperState === 'working' ? 'Оновлюю…' : 'Синхронізувати') + '</button>' +
    '</div>';
}

function _unihubHelperNote() {
  if(_unihubHeld) {
    return '<div class="uhg-note"><div>В UniHub на цьому пристрої відкрито групу <b>' + escHtml(_unihubHeld.group) +
      '</b>, а ти в <b>' + escHtml(group.name || '') + '</b>. Можливо, там увійшов хтось інший.</div>' +
      '<div class="uhs-row"><button class="btn" type="button" onclick="acceptUnihubHeld(false)">Не переносити</button>' +
      '<button class="btn" type="button" onclick="acceptUnihubHeld(true)">Це мої оцінки</button></div></div>';
  }
  if(_unihubHelperState === 'login') {
    return '<div class="uhg-note"><div>UniHub просить увійти. Увійди там — оцінки прийдуть сюди самі.</div>' +
      '<div class="uhs-row"><button class="btn a" type="button" onclick="openUnihubPage()">Увійти в UniHub <i class=ic-arrow-up-right></i></button></div></div>';
  }
  return '';
}

function renderUnihubExams() {
  var el = document.getElementById('unihub-exams');
  if(!el) return;
  var ex = _unihubData.exams;
  if(!ex || !ex.items.length) {
    el.innerHTML =
      '<div class="uhg-empty uhg-empty-sm">' +
        '<span><b>Розклад сесії</b> — екзамени й заліки твоєї групи з UniHub.</span>' +
        '<button class="btn" type="button" onclick="openUnihubSync(\'exams\')">Підтягнути</button>' +
      '</div>';
    return;
  }
  var now = Date.now();
  var items = ex.items.slice().sort(function(a, b){ return _unihubParseWhen(a.when) - _unihubParseWhen(b.when); });
  el.innerHTML =
    '<div class="uhg-card">' +
      '<div class="uhg-top"><div><b>Сесія</b><div class="uhg-meta">' +
        escHtml([ex.meta && ex.meta.group, ex.meta && ex.meta.semester].filter(Boolean).join(' · ')) +
        ' · оновлено ' + escHtml(_unihubAgo(ex.at)) + '</div></div>' +
        '<button class="btn" type="button" onclick="openUnihubSync(\'exams\')">Оновити</button></div>' +
      items.map(function(x){
        var t = _unihubParseWhen(x.when);
        var days = t ? Math.ceil((t - now) / 86400000) : null;
        var left = days === null ? '' : days < 0 ? 'минув' : days === 0 ? 'сьогодні' : days === 1 ? 'завтра' : 'через ' + days + ' дн.';
        return '<div class="uhe-row' + (days !== null && days < 0 ? ' past' : '') + '">' +
          '<div class="uhe-when"><b>' + escHtml(x.when) + '</b><span>' + escHtml(left) + '</span></div>' +
          '<div class="uhe-body"><div><span class="uhe-type">' + escHtml(x.type) + '</span> ' + escHtml(x.subject) + '</div>' +
            '<div class="uhg-sub">' + escHtml([x.teacher, x.room].filter(Boolean).join(' · ')) + '</div></div>' +
        '</div>';
      }).join('') +
    '</div>';
}

function _unihubRenderAll() {
  renderUnihubGrades();
  renderUnihubExams();
  if(typeof _refreshLessonExtras === 'function') _refreshLessonExtras();
}

// Офіційне посилання з особистого тижня в UniHub. Збіг по предмету й
// повному ПІБ викладача, а якщо вид заняття відомий з обох боків — і по
// ньому: тоді це та сама пара, а не здогадка.
function _unihubOfficialZoom(lesson) {
  var w = _unihubData.week;
  if(!w || !w.items.length || !lesson) return null;
  var tk = _zoomNorm(lesson.teacher), sk = _zoomNorm(lesson.subject);
  if(!tk || !sk) return null;
  var hits = w.items.filter(function(x){
    // Кнопка «Підключитись» в UniHub — це просто поле, яке заповнює
    // викладач, і там трапляється що завгодно (в одного — профіль у
    // Google Scholar). Посиланням на пару вважаємо тільки конференцію.
    if(!x.url || !_ZOOM_HOST.test(x.url) || !_isMeetUrl(x.url)) return false;
    if(_zoomNorm(x.teacher) !== tk || _zoomNorm(x.subject) !== sk) return false;
    return !x.kind || !lesson.kind || _zoomNorm(x.kind) === _zoomNorm(lesson.kind);
  });
  if(!hits.length) return null;
  var urls = {}; hits.forEach(function(x){ urls[x.url] = 1; });
  if(Object.keys(urls).length !== 1) return null;
  var url = hits[0].url;
  var idm = url.match(/zoom\.us\/j\/(\d{8,})/i);
  return {
    url: url, teacher: hits[0].teacher, subject: hits[0].subject, kind: hits[0].kind,
    meetingId: idm ? idm[1].replace(/^(\d{3})(\d{3})(\d+)$/, '$1 $2 $3') : '',
    passcode: '', course: 'UniHub — офіційне посилання'
  };
}

function _unihubRenderSyncStatus(text) {
  var el = document.getElementById('unihub-sync-status');
  if(el) el.textContent = text;
}

function closeUnihubSync() {
  var m = document.getElementById('unihub-sync-modal');
  if(m) m.remove();
}

function copyUnihubBookmarklet(btn) {
  if(typeof _unihubBridge !== 'function') {
    _unihubLoadBridge().then(function(){ copyUnihubBookmarklet(btn); }, function(){ _unihubRenderSyncStatus('Не вдалося завантажити код закладки. Перевір інтернет.'); });
    return;
  }
  var code = _unihubBookmarkletHref();
  var done = function(){ var p = btn.textContent; btn.textContent = 'Скопійовано'; setTimeout(function(){ btn.textContent = p; }, 1500); };
  if(navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(done, function(){ _copyZoomFallback(code, done); });
  else _copyZoomFallback(code, done);
}

function openUnihubPage() {
  // Через window.open, а не звичайне посилання: так у вкладки UniHub
  // лишається зв'язок із цією, і дані повертаються сюди, а не в нову.
  // Сторінка будь-яка — закладка сама дістане решту.
  window.open(UNIHUB_ORIGIN + '/dashboard', 'unihub');
  _unihubRenderSyncStatus(_unihubHelper
    ? 'Відкрив UniHub. Увійди там — далі все зробиться само.'
    : 'Відкрив UniHub. Натисни там закладку «→ StudentHub».');
}

function _unihubBookmarkInstalled() {
  try { return !!localStorage.getItem('sh_unihub_bm_installed'); } catch(e) { return false; }
}

// Як налаштувати. На Chrome, Edge й подібних — власне розширення: воно
// читає UniHub непомітно. У Firefox невидимих сторінок немає, там лишається
// скрипт для Tampermonkey. На телефоні ставити нічого не треба.
function _unihubSetupHtml() {
  var ua = navigator.userAgent;
  var phone = /Android|iPhone|iPad|iPod/i.test(ua);
  var firefox = /Firefox\//.test(ua);
  if(phone) {
    return '<p class="uhs-lead">Налаштуй один раз <b>на комп\'ютері</b> — далі оцінки, сесія й посилання на пари ' +
      'приходитимуть на телефон самі після кожного оновлення. Відкрий там StudentHub → «Оцінки» → «Підключити UniHub».</p>';
  }
  if(firefox) {
    return '<p class="uhs-lead">Налаштовується один раз. Далі оцінки, тиждень і сесія оновлюються, щойно ти зайдеш у UniHub ' +
        'або натиснеш «Синхронізувати», — і на комп\'ютері, і на телефоні.</p>' +
      '<ol class="uhs-steps">' +
        '<li>Встанови розширення <b>Tampermonkey</b>.' +
          '<div class="uhs-row"><a class="btn" target="_blank" rel="noopener" href="https://addons.mozilla.org/firefox/addon/tampermonkey/">Відкрити магазин <i class=ic-arrow-up-right></i></a></div></li>' +
        '<li>Встанови скрипт і натисни у вікні, що відкриється, «Встановити» (Install).' +
          '<div class="uhs-row"><a class="btn a" target="_blank" rel="noopener" href="unihub-sync.user.js">Встановити скрипт <i class=ic-arrow-up-right></i></a></div></li>' +
        '<li>Онови цю сторінку. Якщо UniHub попросить — увійди в нього.</li>' +
      '</ol>';
  }
  return '<p class="uhs-lead">Налаштовується один раз. Далі оцінки, тиждень і сесія оновлюються самі, без жодних вкладок, — ' +
      'і на комп\'ютері, і на телефоні.</p>' +
    _unihubExtSteps();
}

// Розширення поки не в магазині, тож ставиться з теки. Адресу сторінки
// розширень сайт відкрити не може — браузер забороняє, лише скопіювати.
function _unihubExtSteps() {
  var page = /Edg\//.test(navigator.userAgent) ? 'edge://extensions' : 'chrome://extensions';
  return '<ol class="uhs-steps">' +
      '<li>Завантаж архів і розпакуй його туди, де він лишиться: наприклад, у «Документи». Видалиш теку — розширення зникне.' +
        '<div class="uhs-row"><a class="btn a" href="studenthub-sync.zip" download>Завантажити розширення</a></div></li>' +
      '<li>Відкрий сторінку <b>' + page + '</b> — встав адресу в новій вкладці.' +
        '<div class="uhs-row"><button class="btn" type="button" onclick="_unihubCopyText(\'' + page + '\', this)">Скопіювати адресу</button></div></li>' +
      '<li>Увімкни <b>«Режим розробника»</b>, натисни <b>«Завантажити розпаковане»</b> (Load unpacked) і вибери теку <b>StudentHub-Sync</b>.</li>' +
      '<li>Онови цю сторінку. Якщо UniHub попросить — увійди в нього.</li>' +
    '</ol>';
}

function _unihubCopyText(text, btn) {
  var done = function(){ var p = btn.textContent; btn.textContent = 'Скопійовано'; setTimeout(function(){ btn.textContent = p; }, 1500); };
  if(navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function(){ _copyZoomFallback(text, done); });
  else _copyZoomFallback(text, done);
}

function openUnihubSync() {
  closeUnihubSync();
  var helper = !!_unihubHelper;
  var wrap = document.createElement('div');
  wrap.id = 'unihub-sync-modal';
  wrap.className = 'uhs-overlay';
  wrap.onclick = function(e){ if(e.target === wrap) closeUnihubSync(); };
  wrap.innerHTML =
    '<div class="uhs-box" role="dialog" aria-label="Синхронізація з UniHub">' +
      '<div class="uhs-head"><b>Синхронізація з UniHub</b>' +
        '<button type="button" class="uhs-x" aria-label="Закрити" onclick="closeUnihubSync()">✕</button></div>' +
      (helper
        ? '<p class="uhs-lead">' + (_unihubQuiet
            ? 'Розширення підключено. Оцінки, тиждень і сесія оновлюються непомітно, вкладки не відкриваються.'
            : 'Скрипт підключено. Зайдеш у UniHub — свіжі дані перенесуться самі. За кнопкою UniHub ненадовго відкриється у фоновій вкладці й закриється.') + '</p>' +
          '<div class="uhs-row"><button class="btn a" type="button" onclick="unihubSyncNow()">Оновити ще раз</button></div>' +
          '<label class="uhs-check"><input type="checkbox"' + (_unihubAutoOn() ? ' checked' : '') + ' onchange="setUnihubAuto(this.checked)"> ' +
            '<span>' + (_unihubQuiet ? 'Оновлювати само, коли даним більше 6 годин' : 'Відкривати UniHub без мене, коли даним більше 6 годин') + '</span></label>' +
          (_unihubQuiet || /Firefox\/|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ? '' :
            '<details class="uhs-install"><summary>Хочу, щоб оновлювалось без вкладок</summary><div class="uhs-install-body">' +
              '<p>Постав розширення StudentHub, воно замінить скрипт. Tampermonkey після цього можна видалити.</p>' + _unihubExtSteps() + '</div></details>')
        : _unihubSetupHtml()) +
      '<div class="uhs-status" id="unihub-sync-status" role="status"></div>' +
      '<details class="uhs-install"' + (!helper && _unihubBookmarkInstalled() ? ' open' : '') + '>' +
        '<summary>Без розширення — закладкою, вручну</summary>' +
        '<div class="uhs-install-body">' +
          '<p>Відкрий UniHub і натисни там закладку <b>«→ StudentHub»</b> — на будь-якій сторінці. Натискати треба щоразу, коли хочеш оновити.</p>' +
          '<div class="uhs-row"><button class="btn" type="button" onclick="openUnihubPage()">Відкрити UniHub <i class=ic-arrow-up-right></i></button></div>' +
          '<p><b>Як поставити на комп\'ютері:</b> перетягни кнопку нижче на панель закладок (Ctrl+Shift+B, якщо панелі не видно).</p>' +
          '<div class="uhs-row"><a class="btn a" id="unihub-bookmarklet" draggable="true">→ StudentHub</a>' +
            '<button class="btn" type="button" onclick="copyUnihubBookmarklet(this)">Скопіювати код</button></div>' +
          '<p><b>На телефоні:</b> додай у закладки будь-яку сторінку, потім відредагуй закладку: назви «→ StudentHub», ' +
            'а в поле адреси встав скопійований код.</p>' +
        '</div>' +
      '</details>' +
      '<div class="uhs-note">Обидва способи лише читають сторінки UniHub, де ти вже увійшов, і передають оцінки тільки на цей сайт. ' +
        'Пароль від UniHub StudentHub не просить і не зберігає. Перенесене видно тільки тобі.</div>' +
    '</div>';
  document.body.appendChild(wrap);
  // href ставимо властивістю, а не в розмітці: так код закладки не
  // проходить через HTML-розбір і не ламається на лапках.
  var bm = document.getElementById('unihub-bookmarklet');
  bm.onclick = function(e){
    e.preventDefault();
    alert('Цю кнопку не треба натискати тут — перетягни її на панель закладок, а натискай уже на сторінці UniHub.');
  };
  _unihubLoadBridge().then(function(){ bm.href = _unihubBookmarkletHref(); }, function(){});
  // Скрипт уже стоїть — натиснув «Синхронізувати», отже, оновлюємо.
  if(helper && _unihubHelperState !== 'working') unihubSyncNow();
}

document.addEventListener('keydown', function(e){
  if(e.key === 'Escape' && document.getElementById('unihub-sync-modal')) closeUnihubSync();
});

function _installScheduleSourceUi() {
  var shell = document.querySelector('#page-schedule .schedule-shell');
  if(!shell || document.getElementById('schedule-source-tabs')) return;
  var tabs = document.createElement('div');
  tabs.id = 'schedule-source-tabs';
  tabs.className = 'schedule-mode-tabs schedule-source-tabs';
  tabs.innerHTML =
    '<button class="schedule-mode-tab" type="button" data-source="unihub" onclick="setScheduleSource(\'unihub\')">UniHub</button>' +
    '<button class="schedule-mode-tab" type="button" data-source="legacy" onclick="setScheduleSource(\'legacy\')">Старий сайт</button>';
  shell.insertBefore(tabs, shell.firstChild);
  var card = document.createElement('div');
  card.id = 'schedule-unihub-card';
  card.className = 'schedule-filter-card';
  card.style.display = 'none';
  card.innerHTML = '<div id="unihub-body"></div>';
  shell.appendChild(card);
}

function _installScheduleModeUi() {
  var shell = document.querySelector('#page-schedule .schedule-shell');
  var facultyCard = document.querySelector('#page-schedule .schedule-filter-card');
  if(!shell || !facultyCard) return;
  facultyCard.id = 'schedule-faculty-card';
  if(!document.getElementById('schedule-mode-tabs')) {
    var tabs = document.createElement('div');
    tabs.id = 'schedule-mode-tabs';
    tabs.className = 'schedule-mode-tabs';
    tabs.innerHTML = '' +
      '<button class="schedule-mode-tab" type="button" data-mode="group" onclick="setScheduleMode(\'group\', true)">Група</button>' +
      '<button class="schedule-mode-tab" type="button" data-mode="faculty" onclick="setScheduleMode(\'faculty\', true)">Факультет</button>';
    shell.insertBefore(tabs, facultyCard);
  }
  if(!document.getElementById('schedule-group-card')) {
    var groupCard = document.createElement('div');
    groupCard.id = 'schedule-group-card';
    groupCard.className = 'schedule-filter-card';
    groupCard.style.display = 'none';
    groupCard.innerHTML = '' +
      '<div class="schedule-filter-head">' +
        '<div>' +
          '<div class="schedule-filter-title">Параметри пошуку групи</div>' +
          '<div class="schedule-filter-sub">Тут буде той самий набір полів, що на сторінці розкладу групи.</div>' +
        '</div>' +
        '<div class="schedule-filter-actions">' +
          '<button class="btn" type="button" onclick="resetGroupScheduleFilters()">Скинути</button>' +
          '<button class="btn a" type="button" onclick="loadFacultySchedule(true)">Пошук</button>' +
        '</div>' +
      '</div>' +
      '<div id="schedule-group-fields"><div class="loading"><div class="spinner"></div>Завантаження форми...</div></div>';
    shell.insertBefore(groupCard, facultyCard);
  }
}

function _installScheduleGroupPicker() {
  var card = document.getElementById('schedule-faculty-card') || document.querySelector('#page-schedule .schedule-filter-card');
  if(!card || document.getElementById('schedule-group-picker')) return;
  var checks = card.querySelector('.schedule-check-wrap');
  var box = document.createElement('div');
  box.id = 'schedule-group-picker';
  box.className = 'schedule-group-picker';
  box.innerHTML = '' +
    '<div class="schedule-group-picker-head">' +
      '<div class="schedule-group-picker-title">Група для відображення</div>' +
      '<div class="schedule-group-picker-sub">Розклад вантажиться по факультету, а тут можна показати саме твою або будь-яку іншу групу.</div>' +
    '</div>' +
    '<div class="schedule-group-picker-row">' +
      '<input class="tb-input" id="sch-view-group" list="sch-view-group-list" placeholder="Наприклад: ' + escHtml((group && group.name) || '103-ОПУТ-Д24') + '">' +
      '<datalist id="sch-view-group-list"></datalist>' +
      '<button class="btn" type="button" onclick="applyScheduleViewGroup()">Показати</button>' +
      '<button class="btn" type="button" onclick="resetScheduleViewGroup()">Моя група</button>' +
    '</div>';
  if(checks) card.insertBefore(box, checks);
  else card.appendChild(box);
  var input = document.getElementById('sch-view-group');
  if(input) {
    var savedGroup = localStorage.getItem(SCHEDULE_VIEW_GROUP_KEY);
    input.value = savedGroup == null ? '' : savedGroup;
    input.addEventListener('change', saveScheduleViewGroup);
    input.addEventListener('keydown', function(ev){
      if(ev.key === 'Enter') {
        ev.preventDefault();
        applyScheduleViewGroup();
      }
    });
  }
  _renderScheduleGroupOptions(_scheduleKnownGroups);
}

function saveScheduleViewGroup() {
  var input = document.getElementById('sch-view-group');
  if(!input) return;
  var clean = String(input.value || '').replace(/^\s*група\s+/i, '').trim();
  input.value = clean;
  localStorage.setItem(SCHEDULE_VIEW_GROUP_KEY, clean);
  _scheduleState.loaded = false;
}

function applyScheduleViewGroup() {
  saveScheduleViewGroup();
  if(_scheduleState.header && _scheduleState.rows) {
    _renderScheduleResults(_scheduleState.header, _scheduleState.rows, _scheduleState.caption || '', false);
  }
}

function resetScheduleViewGroup() {
  var input = document.getElementById('sch-view-group');
  if(input) {
    input.value = (group && group.name) || '';
    saveScheduleViewGroup();
    applyScheduleViewGroup();
  }
}

function _getScheduleViewGroup() {
  var input = document.getElementById('sch-view-group');
  if(input && input.value.trim()) return String(input.value).replace(/^\s*група\s+/i, '').trim();
  var savedGroup = localStorage.getItem(SCHEDULE_VIEW_GROUP_KEY);
  return String(savedGroup == null ? '' : savedGroup).replace(/^\s*група\s+/i, '').trim();
}

function _renderScheduleGroupOptions(options) {
  var list = document.getElementById('sch-view-group-list');
  if(!list) return;
  var items = Array.from(new Set([((group && group.name) || '')].concat(options || []).filter(Boolean).map(function(name){
    return String(name || '').replace(/^\s*група\s+/i, '').trim();
  })));
  items.sort(function(a,b){ return String(a).localeCompare(String(b), 'uk'); });
  list.innerHTML = items.map(function(name){ return '<option value="' + escHtml(name) + '"></option>'; }).join('');
}

function _normalizeScheduleGroupName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/^\s*група\s+/i, '')
    .replace(/[–—−]/g, '-')
    .replace(/\s+/g, '')
    .trim();
}

function _extractScheduleGroupNames(colNames, rows) {
  var found = new Set();
  function pushCandidate(raw) {
    var text = String(raw || '').replace(/\s+/g, ' ').trim();
    if(!text || text.length < 3) return;
    if(/\d/.test(text) && /[-–]/.test(text)) found.add(text);
  }
  (colNames || []).forEach(pushCandidate);
  (rows || []).forEach(function(row){
    (row.cell || []).forEach(function(cell){
      var plain = _stripScheduleHtml(cell);
      var matches = plain.match(/[A-Za-zА-Яа-яІіЇїЄєҐґ0-9]+(?:[-–][A-Za-zА-Яа-яІіЇїЄєҐґ0-9]+){1,}/g);
      if(matches) matches.forEach(pushCandidate);
    });
  });
  return Array.from(found);
}

function _filterScheduleForGroup(colNames, rows) {
  var selectedGroup = _getScheduleViewGroup();
  if(!selectedGroup) return { colNames: colNames, rows: rows, selectedGroup: '', filtered:false, focusCols:[] };
  var normalized = _normalizeScheduleGroupName(selectedGroup);
  var keep = [];
  var matchedIndexes = [];

  (colNames || []).forEach(function(name, idx){
    var low = _normalizeScheduleGroupName(name);
    if(idx < 3) keep.push(idx);
    if(low.includes(normalized)) {
      if(!keep.includes(idx)) keep.push(idx);
      matchedIndexes.push(idx);
    }
  });

  if(!matchedIndexes.length) {
    return { colNames: colNames, rows: rows, selectedGroup: selectedGroup, filtered:false, focusCols:[] };
  }

  var nextColNames = keep.map(function(idx){ return colNames[idx]; });
  var focusCols = matchedIndexes.map(function(idx){ return keep.indexOf(idx); }).filter(function(idx){ return idx >= 0; });
  var nextRows = (rows || []).map(function(row){
    var clone = Object.assign({}, row);
    clone.cell = keep.map(function(idx){ return (row.cell || [])[idx]; });
    clone.title = keep.map(function(idx){ return (row.title || [])[idx]; });
    return clone;
  });

  return {
    colNames: nextColNames,
    rows: nextRows,
    selectedGroup: selectedGroup,
    filtered:true,
    focusCols: focusCols
  };
}

function setScheduleMode(mode, remember) {
  _scheduleMode = mode === 'faculty' ? 'faculty' : 'group';
  if(remember !== false) localStorage.setItem(SCHEDULE_MODE_KEY, _scheduleMode);
  var groupCard = document.getElementById('schedule-group-card');
  var facultyCard = document.getElementById('schedule-faculty-card') || document.querySelector('#page-schedule .schedule-filter-card');
  if(groupCard) groupCard.style.display = _scheduleMode === 'group' ? '' : 'none';
  if(facultyCard) facultyCard.style.display = _scheduleMode === 'faculty' ? '' : 'none';
  document.querySelectorAll('.schedule-mode-tab').forEach(function(btn){
    btn.classList.toggle('on', btn.dataset.mode === _scheduleMode);
  });
  var openBtn = document.querySelector('#page-schedule .schedule-meta-actions a.btn');
  if(openBtn) openBtn.setAttribute('href', _scheduleMode === 'group' ? SCHEDULE_GROUP_URL : SCHEDULE_FACULTY_URL);
  if(_scheduleMode === 'group') {
    _ensureGroupScheduleSchema();
    _setScheduleStatus('Режим групи активний. Обери потрібну групу і натисни «Пошук».');
  } else {
    _setScheduleStatus('Режим факультету активний. Можна шукати розклад за факультетом, курсами й парами.');
  }
}

async function _ensureGroupScheduleSchema(force) {
  if(_scheduleGroupSchema && !force) {
    _renderGroupScheduleForm(_scheduleGroupSchema);
    return _scheduleGroupSchema;
  }
  var host = document.getElementById('schedule-group-fields');
  if(host) host.innerHTML = '<div class="loading"><div class="spinner"></div>Завантаження форми...</div>';
  try {
    var html = await _fetchScheduleText('/schedule');
    _scheduleGroupSchema = _parseGroupScheduleSchema(html);
    _renderGroupScheduleForm(_scheduleGroupSchema);
    return _scheduleGroupSchema;
  } catch(e) {
    if(host) host.innerHTML = '<div class="empty"><div class="emo"><i class=ic-triangle-alert></i></div><p>Не вдалося завантажити форму розкладу групи.</p></div>';
    throw e;
  }
}

async function _fetchScheduleText(path, init) {
  var requestInit = Object.assign({ method:'GET', headers:{ Accept:'text/html,application/json,text/plain,*/*' } }, init || {});
  if(requestInit.body && !(typeof requestInit.body === 'string')) requestInit.body = String(requestInit.body);
  if(requestInit.body) requestInit.headers = Object.assign({}, requestInit.headers, { 'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8' });
  var response = await fetch(SCHEDULE_PROXY_URL + path, requestInit);
  if(!response.ok) throw new Error('HTTP ' + response.status);
  return await response.text();
}

function _parseGroupScheduleSchema(html) {
  var doc = new DOMParser().parseFromString(html, 'text/html');
  var form = doc.querySelector('form');
  if(!form) throw new Error('Group schedule form not found');
  var fields = [];
  Array.from(form.querySelectorAll('tr')).forEach(function(row){
    var th = row.querySelector('th');
    var td = row.querySelector('td');
    if(!th || !td) return;
    var label = (th.textContent || '').replace(/\s+/g, ' ').trim();
    var select = td.querySelector('select[name]');
    if(select) {
      fields.push({
        type: 'select',
        name: select.name,
        label: label,
        multiple: !!select.multiple,
        options: Array.from(select.options).map(function(opt){
          return {
            value: opt.value,
            label: (opt.textContent || '').replace(/\s+/g, ' ').trim(),
            selected: !!opt.selected
          };
        })
      });
      return;
    }
    var checks = Array.from(td.querySelectorAll('input[type="checkbox"][name]'));
    if(checks.length) {
      fields.push({
        type: 'checkboxes',
        name: checks[0].name,
        label: label,
        options: checks.map(function(input){
          var txt = input.nextSibling && input.nextSibling.textContent ? input.nextSibling.textContent : '';
          return {
            value: input.value,
            label: txt.replace(/\s+/g, ' ').trim() || input.value,
            selected: !!input.checked
          };
        })
      });
    }
  });
  var headerMatch = html.match(/\/schedule\/jheader[^'"]+/i);
  var contentMatch = html.match(/\/schedule\/jcontent[^'"]+/i);
  return {
    headerPath: headerMatch ? headerMatch[0] : '/schedule/jheaderschedule',
    contentPath: contentMatch ? contentMatch[0] : '/schedule/jcontentschedule',
    fields: fields
  };
}

function _renderGroupScheduleForm(schema) {
  var host = document.getElementById('schedule-group-fields');
  if(!host || !schema) return;
  var saved = _readGroupScheduleFilters();
  host.innerHTML = schema.fields.map(function(field, idx){
    if(field.type === 'select') {
      return '<label class="schedule-field">' +
        '<span>' + escHtml(field.label) + '</span>' +
        '<select data-sg-name="' + escHtml(field.name) + '" id="sgf-' + idx + '">' +
          field.options.map(function(opt){
            var selected = _isGroupScheduleOptionSelected(saved, field.name, opt.value, opt.selected) ? ' selected' : '';
            return '<option value="' + escHtml(opt.value) + '"' + selected + '>' + escHtml(opt.label) + '</option>';
          }).join('') +
        '</select>' +
      '</label>';
    }
    return '<div class="schedule-check-block">' +
      '<div class="schedule-check-label">' + escHtml(field.label) + '</div>' +
      '<div class="schedule-chip-group">' +
        field.options.map(function(opt){
          var active = _isGroupScheduleOptionSelected(saved, field.name, opt.value, opt.selected) ? ' on' : '';
          return '<button class="schedule-chip' + active + '" type="button" data-sg-name="' + escHtml(field.name) + '" data-sg-value="' + escHtml(opt.value) + '">' + escHtml(opt.label) + '</button>';
        }).join('') +
      '</div>' +
    '</div>';
  }).join('');
  host.className = 'schedule-group-grid';
  Array.from(host.querySelectorAll('.schedule-chip')).forEach(function(btn){
    btn.addEventListener('click', function(){
      btn.classList.toggle('on');
      saveGroupScheduleFilters();
    });
  });
  Array.from(host.querySelectorAll('select[data-sg-name]')).forEach(function(select){
    select.addEventListener('change', saveGroupScheduleFilters);
  });
  _autoSelectCurrentGroup(host);
}

function _isGroupScheduleOptionSelected(saved, name, value, fallbackSelected) {
  if(saved && Object.prototype.hasOwnProperty.call(saved, name)) {
    var cur = saved[name];
    if(Array.isArray(cur)) return cur.map(String).includes(String(value));
    return String(cur) === String(value);
  }
  return !!fallbackSelected;
}

function _autoSelectCurrentGroup(host) {
  if(!host || !group || !group.name) return;
  var normalizedCurrent = String(group.name).trim().toLowerCase();
  var selects = Array.from(host.querySelectorAll('select[data-sg-name]'));
  var target = selects.find(function(select){
    return Array.from(select.options).some(function(opt){ return String(opt.textContent || '').trim().toLowerCase() === normalizedCurrent; });
  });
  if(target && !target.dataset.autofilled) {
    var exact = Array.from(target.options).find(function(opt){ return String(opt.textContent || '').trim().toLowerCase() === normalizedCurrent; });
    if(exact) {
      target.value = exact.value;
      target.dataset.autofilled = '1';
      saveGroupScheduleFilters();
    }
  }
}

function _readGroupScheduleFilters() {
  try { return JSON.parse(localStorage.getItem(SCHEDULE_GROUP_FILTERS_KEY) || 'null'); } catch(e) { return null; }
}

function _collectGroupScheduleFilters() {
  var host = document.getElementById('schedule-group-fields');
  var data = {};
  if(!host) return data;
  Array.from(host.querySelectorAll('select[data-sg-name]')).forEach(function(select){
    data[select.dataset.sgName] = select.multiple
      ? Array.from(select.selectedOptions).map(function(opt){ return opt.value; })
      : select.value;
  });
  Array.from(host.querySelectorAll('.schedule-chip[data-sg-name]')).forEach(function(btn){
    var name = btn.dataset.sgName;
    if(!data[name]) data[name] = [];
    if(btn.classList.contains('on')) data[name].push(btn.dataset.sgValue);
  });
  return data;
}

function saveGroupScheduleFilters() {
  try { localStorage.setItem(SCHEDULE_GROUP_FILTERS_KEY, JSON.stringify(_collectGroupScheduleFilters())); } catch(e) {}
  _scheduleState.loaded = false;
}

function resetGroupScheduleFilters() {
  localStorage.removeItem(SCHEDULE_GROUP_FILTERS_KEY);
  _scheduleState.loaded = false;
  if(_scheduleGroupSchema) _renderGroupScheduleForm(_scheduleGroupSchema);
}

function _fillScheduleSelect(id, options) {
  var el = document.getElementById(id);
  if(!el) return;
  el.innerHTML = options.map(function(opt){
    return '<option value="' + escHtml(opt.id) + '">' + escHtml(opt.label) + '</option>';
  }).join('');
}

function _renderScheduleChipGroup(containerId, options, selectedValues) {
  var el = document.getElementById(containerId);
  if(!el) return;
  var selected = (selectedValues || []).map(String);
  el.innerHTML = options.map(function(opt){
    var active = selected.includes(String(opt.id)) ? ' on' : '';
    return '<button type="button" class="schedule-chip' + active + '" data-value="' + escHtml(opt.id) + '">' + escHtml(opt.label) + '</button>';
  }).join('');
  Array.from(el.querySelectorAll('.schedule-chip')).forEach(function(btn){
    btn.addEventListener('click', function() {
      btn.classList.toggle('on');
      saveScheduleFilters();
    });
  });
}

function _getDefaultScheduleFilters() {
  var now = new Date();
  var startYear = now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
  var currentYearKey = String(startYear) + '-' + String(startYear + 1);
  var yearMatch = SCHEDULE_YEARS.find(function(item){ return item.label.indexOf(currentYearKey) !== -1; });
  var course = parseInt(getGroupCourse(group), 10);
  if(!(course >= 1 && course <= 6)) course = 1;
  return {
    year_id: yearMatch ? yearMatch.id : SCHEDULE_YEARS[0].id,
    semester_id: now.getMonth() >= 7 ? '1' : '2',
    week_type_id: '0',
    faculty_id: _guessScheduleFacultyId(),
    courses: [String(course)],
    weekdays: ['1','2','3','4','5'],
    pairs: ['1','2','3','4']
  };
}

function _guessScheduleFacultyId() {
  var raw = ((group && group.faculty) || '').toLowerCase();
  if(!raw) return SCHEDULE_FACULTIES[0].id;
  if(raw.indexOf('інформац') !== -1 || raw.indexOf('керуюч') !== -1 || raw.indexOf('систем') !== -1) return '2';
  if(raw.indexOf('будів') !== -1) return '5';
  if(raw.indexOf('гуман') !== -1) return '11';
  if(raw.indexOf('економ') !== -1) return '3';
  if(raw.indexOf('механ') !== -1 || raw.indexOf('енерг') !== -1) return '4';
  if(raw.indexOf('управл') !== -1 || raw.indexOf('перевез') !== -1) return '1';
  return SCHEDULE_FACULTIES[0].id;
}

function _readScheduleFilters() {
  try {
    var raw = localStorage.getItem(SCHEDULE_FILTERS_KEY);
    if(!raw) return null;
    var parsed = JSON.parse(raw);
    if(!parsed) return null;
    return {
      year_id: parsed.year_id || '',
      semester_id: parsed.semester_id || '1',
      week_type_id: parsed.week_type_id || '0',
      faculty_id: parsed.faculty_id || '',
      courses: Array.isArray(parsed.courses) ? parsed.courses.map(String) : [],
      weekdays: Array.isArray(parsed.weekdays) ? parsed.weekdays.map(String) : [],
      pairs: Array.isArray(parsed.pairs) ? parsed.pairs.map(String) : []
    };
  } catch(e) {
    return null;
  }
}

function _applyScheduleFilters(filters) {
  if(!filters) return;
  var year = document.getElementById('sch-year');
  var semester = document.getElementById('sch-semester');
  var weekType = document.getElementById('sch-week-type');
  var faculty = document.getElementById('sch-faculty');
  if(year) year.value = filters.year_id || SCHEDULE_YEARS[0].id;
  if(semester) semester.value = filters.semester_id || '1';
  if(weekType) weekType.value = filters.week_type_id || '0';
  if(faculty) faculty.value = filters.faculty_id || SCHEDULE_FACULTIES[0].id;
  _renderScheduleChipGroup('sch-courses', SCHEDULE_COURSE_OPTIONS, filters.courses || []);
  _renderScheduleChipGroup('sch-weekdays', SCHEDULE_WEEKDAY_OPTIONS, filters.weekdays || []);
  _renderScheduleChipGroup('sch-pairs', SCHEDULE_PAIR_OPTIONS, filters.pairs || []);
}

function _collectScheduleFilters() {
  return {
    year_id: (document.getElementById('sch-year') || {}).value || '',
    semester_id: (document.getElementById('sch-semester') || {}).value || '1',
    week_type_id: (document.getElementById('sch-week-type') || {}).value || '0',
    faculty_id: (document.getElementById('sch-faculty') || {}).value || '',
    courses: _collectScheduleChipValues('sch-courses'),
    weekdays: _collectScheduleChipValues('sch-weekdays'),
    pairs: _collectScheduleChipValues('sch-pairs')
  };
}

function _collectScheduleChipValues(containerId) {
  var el = document.getElementById(containerId);
  if(!el) return [];
  return Array.from(el.querySelectorAll('.schedule-chip.on')).map(function(btn){ return String(btn.dataset.value || ''); }).filter(Boolean);
}

function saveScheduleFilters() {
  if(!_scheduleUiReady) return;
  var filters = _collectScheduleFilters();
  _scheduleState.loaded = false;
  try { localStorage.setItem(SCHEDULE_FILTERS_KEY, JSON.stringify(filters)); } catch(e) {}
  _setScheduleStatus('Параметри збережено. Можна оновити розклад у будь-який момент.');
}

function resetScheduleFilters() {
  _initScheduleUi();
  var filters = _getDefaultScheduleFilters();
  _applyScheduleFilters(filters);
  saveScheduleFilters();
  _setScheduleStatus('Фільтри скинуто до значень за замовчуванням для твоєї групи.');
}

function _buildScheduleParams(filters) {
  var params = new URLSearchParams();
  params.append('year_id', filters.year_id);
  params.append('semester_id', filters.semester_id);
  params.append('week_type_id', filters.week_type_id);
  params.append('faculty_id', filters.faculty_id);
  (filters.courses || []).forEach(function(value){ params.append('courses[]', value); });
  (filters.weekdays || []).forEach(function(value){ params.append('weekdays[]', value); });
  (filters.pairs || []).forEach(function(value){ params.append('pairs[]', value); });
  return params;
}

function openScheduleSource() {
  try {
    openSafeUrl(SCHEDULE_FACULTY_URL);
  } catch(e) {
    location.href = SCHEDULE_FACULTY_URL;
  }
}

async function _fetchScheduleJson(path, init) {
  var requestInit = Object.assign({ method:'GET', headers:{ Accept:'application/json, text/plain, */*' } }, init || {});
  if(requestInit.body && !(typeof requestInit.body === 'string')) {
    requestInit.body = String(requestInit.body);
  }
  if(requestInit.body) {
    requestInit.headers = Object.assign({}, requestInit.headers, { 'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8' });
  }
  var response = await fetch(SCHEDULE_PROXY_URL + path, requestInit);
  if(!response.ok) throw new Error('HTTP ' + response.status);
  var text = await response.text();
  return JSON.parse(text);
}

function _setScheduleStatus(text, tone) {
  var el = document.getElementById('sch-status');
  if(!el) return;
  el.className = 'schedule-status' + (tone ? ' is-' + tone : '');
  el.textContent = text;
}

function _showScheduleFallback() {
  var root = document.getElementById('schedule-results');
  if(!root) return;
  root.innerHTML = '<div class="schedule-fallback-card"><div class="schedule-fallback-emo"><i class=ic-triangle-alert></i></div><div class="schedule-fallback-title">Не вдалося завантажити розклад автоматично</div><p class="schedule-fallback-copy">Сайт розкладу тимчасово не відповів або заблокував кросдоменний запит. Можна відкрити офіційний сайт напряму або спробувати ще раз.</p><div class="schedule-fallback-actions"><button class="btn a" type="button" onclick="openScheduleSource()">Відкрити сайт універу <i class=ic-arrow-up-right></i></button><button class="btn" type="button" onclick="loadFacultySchedule(true)">Спробувати ще раз</button></div></div>';
}

function _sanitizeScheduleHtml(html) {
  var safe = String(html == null ? '' : html);
  safe = safe.replace(/<script[\s\S]*?<\/script>/gi, '');
  safe = safe.replace(/\son\w+=(["']).*?\1/gi, '');
  safe = safe.replace(/\son\w+=\S+/gi, '');
  safe = safe.replace(/javascript:/gi, '');
  safe = safe.replace(/<a\b/gi, '<a target="_blank" rel="noopener"');
  return safe;
}

function _stripScheduleHtml(html) {
  return String(html == null ? '' : html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function _renderScheduleResults(headerData, contentData, caption, fromCache) {
  var root = document.getElementById('schedule-results');
  if(!root) return;
  var originalColNames = Array.isArray(headerData && headerData.colNames) ? headerData.colNames : [];
  var originalRows = Array.isArray(contentData && contentData.rows) ? contentData.rows : [];
  _scheduleKnownGroups = _extractScheduleGroupNames(originalColNames, originalRows);
  _renderScheduleGroupOptions(_scheduleKnownGroups);

  var groupView = _filterScheduleForGroup(originalColNames, originalRows);
  var colNames = groupView.colNames || originalColNames;
  var rows = groupView.rows || originalRows;
  var selectedGroup = groupView.selectedGroup || '';
  var focusCols = Array.isArray(groupView.focusCols) ? groupView.focusCols : [];
  var summaryChip = '';

  if(selectedGroup && groupView.filtered) {
    summaryChip = '<div class="schedule-result-chip">\u0413\u0440\u0443\u043f\u0430: ' + escHtml(selectedGroup) + '</div>';
  } else if(selectedGroup) {
    summaryChip = '<div class="schedule-result-chip warn">\u0413\u0440\u0443\u043f\u0443 ' + escHtml(selectedGroup) + ' \u043e\u043a\u0440\u0435\u043c\u043e \u043d\u0435 \u0437\u043d\u0430\u0439\u0434\u0435\u043d\u043e, \u043f\u043e\u043a\u0430\u0437\u0430\u043d\u043e \u0432\u0435\u0441\u044c \u0444\u0430\u043a\u0443\u043b\u044c\u0442\u0435\u0442</div>';
  }

  if(!rows.length) {
    root.innerHTML = '<div class="empty"><div class="emo">&#128467;</div><p>\u0417\u0430 \u0446\u0438\u043c\u0438 \u043f\u0430\u0440\u0430\u043c\u0435\u0442\u0440\u0430\u043c\u0438 \u0440\u043e\u0437\u043a\u043b\u0430\u0434 \u043d\u0435 \u0437\u043d\u0430\u0439\u0434\u0435\u043d\u043e.</p></div>';
    _setScheduleStatus(fromCache ? '\u041f\u043e\u043a\u0430\u0437\u0430\u043d\u043e \u0437\u0431\u0435\u0440\u0435\u0436\u0435\u043d\u0443 \u043a\u043e\u043f\u0456\u044e \u0431\u0435\u0437 \u0437\u0430\u043f\u0438\u0441\u0456\u0432.' : '\u0420\u043e\u0437\u043a\u043b\u0430\u0434 \u043d\u0435 \u0437\u043d\u0430\u0439\u0434\u0435\u043d\u043e. \u0421\u043f\u0440\u043e\u0431\u0443\u0439 \u0437\u043c\u0456\u043d\u0438\u0442\u0438 \u043f\u0430\u0440\u0430\u043c\u0435\u0442\u0440\u0438.', 'warn');
    return;
  }

  var updatedAt = new Date();
  var summaryHtml = '<div class="schedule-result-head">' +
    '<div><div class="schedule-result-title">' + escHtml(caption || '\u0420\u043e\u0437\u043a\u043b\u0430\u0434 \u0444\u0430\u043a\u0443\u043b\u044c\u0442\u0435\u0442\u0443') + '</div>' +
    '<div class="schedule-result-sub">' + rows.length + ' \u0440\u044f\u0434\u043a\u0456\u0432' + (fromCache ? ' \u00b7 \u0437 \u043a\u0435\u0448\u0443' : ' \u00b7 \u043e\u043d\u043e\u0432\u043b\u0435\u043d\u043e \u0449\u043e\u0439\u043d\u043e') + '</div>' + summaryChip + '</div>' +
    '<div class="schedule-result-stamp">' + escHtml(updatedAt.toLocaleString('uk-UA')) + '</div>' +
  '</div>';

  function formatScheduleHeader(name, idx) {
    var plain = _stripScheduleHtml(name);
    if(idx === 2 && /^(нд\.?|тижд)/i.test(plain)) return '\u0422\u0438\u0436\u0434\u0435\u043d\u044c';
    return escHtml(name);
  }

  function formatScheduleCell(cell, idx) {
    if(idx !== 2) return _sanitizeScheduleHtml(cell);
    var plain = _stripScheduleHtml(cell).toLowerCase();
    if(plain.indexOf('\u043d\u0435\u043f\u0430\u0440') !== -1) return '<span class="schedule-week-badge alt">\u041d\u0435\u043f\u0430\u0440\u043d\u0438\u0439</span>';
    if(plain.indexOf('\u043f\u0430\u0440\u043d') !== -1) return '<span class="schedule-week-badge">\u041f\u0430\u0440\u043d\u0438\u0439</span>';
    return _sanitizeScheduleHtml(cell);
  }

  var tableHead = '<tr>' + colNames.map(function(name, idx){
    var cls = focusCols.includes(idx) ? ' class="schedule-col-focus"' : '';
    return '<th' + cls + '>' + formatScheduleHeader(name, idx) + '</th>';
  }).join('') + '</tr>';

  var tableBody = rows.map(function(row){
    var cells = Array.isArray(row.cell) ? row.cell : [];
    var titles = Array.isArray(row.title) ? row.title : [];
    return '<tr>' + cells.map(function(cell, idx){
      var title = escHtml(titles[idx] || _stripScheduleHtml(cell));
      var cls = focusCols.includes(idx) ? ' class="schedule-col-focus"' : '';
      return '<td' + cls + ' title="' + title + '">' + formatScheduleCell(cell, idx) + '</td>';
    }).join('') + '</tr>';
  }).join('');

  root.innerHTML = summaryHtml +
    '<div class="schedule-table-wrap"><table class="schedule-table"><thead>' + tableHead + '</thead><tbody>' + tableBody + '</tbody></table></div>';

  if(selectedGroup && groupView.filtered) {
    _setScheduleStatus('\u041f\u043e\u043a\u0430\u0437\u0430\u043d\u043e \u0444\u0430\u043a\u0443\u043b\u044c\u0442\u0435\u0442\u043d\u0438\u0439 \u0440\u043e\u0437\u043a\u043b\u0430\u0434 \u0434\u043b\u044f \u0433\u0440\u0443\u043f\u0438 ' + selectedGroup + (fromCache ? ' \u0437 \u043a\u0435\u0448\u0443.' : '.'));
  } else if(selectedGroup) {
    _setScheduleStatus('\u0424\u0430\u043a\u0443\u043b\u044c\u0442\u0435\u0442\u043d\u0438\u0439 \u0440\u043e\u0437\u043a\u043b\u0430\u0434 \u0437\u0430\u0432\u0430\u043d\u0442\u0430\u0436\u0435\u043d\u043e, \u0430\u043b\u0435 \u043e\u043a\u0440\u0435\u043c\u0443 \u043a\u043e\u043b\u043e\u043d\u043a\u0443 \u0434\u043b\u044f \u0433\u0440\u0443\u043f\u0438 ' + selectedGroup + ' \u043d\u0435 \u0437\u043d\u0430\u0439\u0434\u0435\u043d\u043e.', 'warn');
  } else {
    _setScheduleStatus(fromCache ? '\u041f\u043e\u043a\u0430\u0437\u0430\u043d\u043e \u043e\u0441\u0442\u0430\u043d\u043d\u044e \u0437\u0431\u0435\u0440\u0435\u0436\u0435\u043d\u0443 \u043a\u043e\u043f\u0456\u044e \u0440\u043e\u0437\u043a\u043b\u0430\u0434\u0443.' : '\u0420\u043e\u0437\u043a\u043b\u0430\u0434 \u0443\u0441\u043f\u0456\u0448\u043d\u043e \u043e\u043d\u043e\u0432\u043b\u0435\u043d\u043e.');
  }
}

async function loadFacultySchedule(force) {
  _initScheduleUi();
  if(_scheduleState.loading) return;
  if(_scheduleState.loaded && !force) return;
  var filters = _collectScheduleFilters();
  if(!filters.year_id || !filters.faculty_id || !filters.courses.length || !filters.weekdays.length || !filters.pairs.length) {
    _setScheduleStatus('Для пошуку потрібно вибрати рік, факультет і хоча б один курс, день та пару.', 'warn');
    return;
  }
  saveScheduleFilters();
  _scheduleState.loading = true;
  _setScheduleStatus('Підтягуємо розклад з сайту універу…');
  var params = _buildScheduleParams(filters);
  try {
    var headerData = await _fetchScheduleJson('/faculty/jheaderfaculty', { method:'POST', body: params.toString() });
    if(!headerData || headerData.result !== 'success') throw new Error('Bad schedule header');
    var contentData = await _fetchScheduleJson('/faculty/jcontentfaculty?' + params.toString(), { method:'GET' });
    _scheduleState.loaded = true;
    _scheduleState.header = headerData;
    _scheduleState.rows = contentData;
    _scheduleState.filters = filters;
    _scheduleState.caption = headerData.caption || '';
    _renderScheduleResults(headerData, contentData, headerData.caption || '', false);
    try {
      localStorage.setItem(SCHEDULE_CACHE_KEY, JSON.stringify({
        header: headerData,
        rows: contentData,
        filters: filters,
        caption: headerData.caption || '',
        savedAt: Date.now()
      }));
    } catch(e) {}
  } catch(err) {
    var restored = false;
    try {
      var rawCache = localStorage.getItem(SCHEDULE_CACHE_KEY);
      if(rawCache) {
        var cache = JSON.parse(rawCache);
        if(cache && cache.header && cache.rows) {
          restored = true;
          _renderScheduleResults(cache.header, cache.rows, cache.caption || '', true);
        }
      }
    } catch(e) {}
    if(!restored) {
      var root = document.getElementById('schedule-results');
      if(root) {
        root.innerHTML = '<div class="schedule-fallback-card"><div class="schedule-fallback-emo"><i class=ic-triangle-alert></i></div><div class="schedule-fallback-title">Не вдалося підтягнути розклад автоматично</div><p class="schedule-fallback-copy">Сайт розкладу тимчасово не відповів або заблокував кросдоменний запит. Можна швидко перейти на офіційний сайт або спробувати ще раз.</p><div class="schedule-fallback-actions"><button class="btn a" type="button" onclick="openScheduleSource()">Відкрити сайт універу <i class=ic-arrow-up-right></i></button><button class="btn" type="button" onclick="loadFacultySchedule(true)">Спробувати ще раз</button></div></div>';
      }
      _setScheduleStatus('Сайт розкладу не відповів або заблокував запит. Кешу теж немає.', 'error');
    }
    if(!restored) _showScheduleFallback();
  } finally {
    _scheduleState.loading = false;
  }
}

async function loadGroupSchedule(force) {
  _initScheduleUi();
  if(_scheduleState.loading) return;
  if(_scheduleState.loaded && !force) return;
  var schema = await _ensureGroupScheduleSchema();
  var filters = _collectGroupScheduleFilters();
  if(!Object.keys(filters).length) {
    _setScheduleStatus('Спочатку обери параметри групи для пошуку.', 'warn');
    return;
  }
  _scheduleState.loading = true;
  _setScheduleStatus('Підтягуємо розклад групи з сайту універу…');
  try {
    var params = new URLSearchParams();
    Object.keys(filters).forEach(function(name){
      var value = filters[name];
      if(Array.isArray(value)) value.forEach(function(v){ params.append(name, v); });
      else params.append(name, value);
    });
    var headerData = await _fetchScheduleJson(schema.headerPath, { method:'POST', body: params.toString() });
    if(!headerData || headerData.result !== 'success') throw new Error('Bad group schedule header');
    var contentData = await _fetchScheduleJson(schema.contentPath + '?' + params.toString(), { method:'GET' });
    _scheduleState.loaded = true;
    _scheduleState.header = headerData;
    _scheduleState.rows = contentData;
    _scheduleState.filters = filters;
    _scheduleState.caption = headerData.caption || '';
    _renderScheduleResults(headerData, contentData, headerData.caption || 'Розклад групи', false);
    try {
      localStorage.setItem(SCHEDULE_CACHE_KEY, JSON.stringify({
        header: headerData,
        rows: contentData,
        filters: filters,
        caption: headerData.caption || '',
        savedAt: Date.now()
      }));
    } catch(e) {}
  } catch(e) {
    _setScheduleStatus('Не вдалося завантажити розклад групи. Спробуй іншу групу або відкрий оригінальний сайт.', 'error');
    _showScheduleFallback();
  } finally {
    _scheduleState.loading = false;
  }
}

async function _refreshMoodleToken() {
  localStorage.removeItem('sh_creds');
  localStorage.removeItem('sh_token');
  token = '';
  const banner = document.getElementById('offline-banner');
  if(banner) banner.remove();
  showErr('Сесія Moodle закінчилась. Увійдіть знову.');
  doLogout();
}

var _moodleFailStreak = 0;
var _moodleFailType = '';
var _moodleLastFailAt = 0;
var _moodleBannerShownAt = 0;
var _moodleStatus = 'online';
var _moodleManualCheck = false;

function _hasMoodleCache() {
  return !!(localStorage.getItem('sh_cache_courses') || localStorage.getItem('sh_cache_dl'));
}

function _setMoodleStatus(status, detail) {
  _moodleStatus = status || 'online';
  var labels = {
    online: 'Moodle',
    checking: 'Moodle...',
    warning: 'Moodle?',
    offline: 'Moodle offline'
  };
  document.querySelectorAll('.sync-badge').forEach(function(badge){
    badge.dataset.moodleStatus = _moodleStatus;
    badge.title = detail || (
      _moodleStatus === 'online' ? 'Moodle: онлайн' :
      _moodleStatus === 'checking' ? 'Moodle: перевіряємо звʼязок' :
      _moodleStatus === 'warning' ? 'Moodle: нестабільна відповідь' :
      'Moodle: немає звʼязку, показуємо кеш'
    );
    var text = badge.querySelector('.sync-text');
    if(text) text.textContent = labels[_moodleStatus] || 'Moodle';
  });
}

function _markMoodleFailure(type) {
  var now = Date.now();
  if(_moodleFailType === type && now - _moodleLastFailAt < 30000) _moodleFailStreak++;
  else _moodleFailStreak = 1;
  _moodleFailType = type;
  _moodleLastFailAt = now;
  if(_moodleFailStreak >= 2 && (_moodleManualCheck || !_hasMoodleCache())) _setMoodleStatus('offline');
}
function _clearMoodleFailureState() {
  _moodleFailStreak = 0;
  _moodleFailType = '';
  _moodleLastFailAt = 0;
  _moodleBannerShownAt = 0;
  _setMoodleStatus('online');
}

function _maybeShowMoodleBanner(msg, mode) {
  var now = Date.now();
  if(!_moodleManualCheck && _hasMoodleCache()) return;
  if(_moodleFailStreak < 3) return;
  if(now - _moodleBannerShownAt < 90000) return;
  _moodleBannerShownAt = now;
  _showOfflineBanner(msg, mode);
}

function _showOfflineBanner(msg, mode) {
  if(!_moodleManualCheck && _hasMoodleCache()) return;
  if(mode === 'refresh') {
    var now = Date.now();
    if(_moodleFailStreak < 3) return;
    if(now - _moodleBannerShownAt < 90000) return;
    _moodleBannerShownAt = now;
  }
  let banner = document.getElementById('offline-banner');
  if(!banner) {
    banner = document.createElement('div');
    banner.id = 'offline-banner';
    banner.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9000;background:rgba(240,160,48,.95);color:#0a0a0f;font-size:12px;font-weight:600;padding:calc(env(safe-area-inset-top, 0px) + 7px) 14px 7px;text-align:center;display:flex;align-items:center;justify-content:center;gap:8px;';
    document.body.prepend(banner);
  }
  // Was compared against '_refresh' while every caller passes 'refresh',
  // so the button never once offered to re-login - it retried a sync that
  // could not possibly succeed with a dead token.
  var btnAction = mode === 'refresh'
    ? 'onclick="_refreshMoodleToken()"'
    : 'onclick="syncMoodle();this.parentNode.remove()"';
  banner.innerHTML = msg + ' <button ' + btnAction + ' style="background:rgba(0,0,0,.15);border:none;border-radius:4px;padding:2px 8px;cursor:pointer;font-size:11px;font-family:Inter,sans-serif;font-weight:700;">Оновити</button> <button onclick="this.parentNode.remove()" style="background:none;border:none;cursor:pointer;font-size:16px;line-height:1;margin-left:4px;">✕</button>';
}

async function _parseMoodleResponse(r) {
  const text = await r.text();
  const t = text.trim();
  if(t.startsWith('<') || t.includes('<!DOCTYPE') || t.includes('<html') || t.includes('Увійдіть')) {
    console.warn('Moodle returned HTML instead of JSON');
    _markMoodleFailure('html');
    if(_moodleFailStreak >= 2) _showOfflineBanner('Moodle тимчасово не відповідає — натисніть Оновити', 'refresh');
    return null;
  }
  try {
    const data = JSON.parse(t);
    if(data && data.errorcode === 'invalidtoken') {
      _markMoodleFailure('invalidtoken');
      _showOfflineBanner('Сесія Moodle закінчилась — натисніть Оновити', '_refresh');
      return null;
    }
    _clearMoodleFailureState();
    return data;
  } catch(e) {
    console.warn('Moodle JSON parse error:', t.slice(0,120));
    _markMoodleFailure('parse');
    if(_moodleFailStreak >= 2) _showOfflineBanner('Moodle тимчасово не відповідає — натисніть Оновити', 'refresh');
    return null;
  }
}

// Токен — це вхід у Moodle, тож іде в тілі запиту. В адресі він лишався
// в журналах мережі й сервера, звідки його легко показати випадково.
function _moodleFetch(tok, fn, params, opts) {
  const body = new URLSearchParams(params || '');
  body.set('wstoken', tok); body.set('wsfunction', fn); body.set('moodlewsrestformat', 'json');
  return fetch(MOODLE+'/webservice/rest/server.php', { method:'POST', body, ...(opts || {}) });
}

async function moodleCall(fn, params={}) {
  try {
    const r = await _moodleFetch(token, fn, params);
    return _parseMoodleResponse(r);
  } catch(e) {
    console.warn('Moodle request failed:', fn, e);
    _markMoodleFailure('network');
    _maybeShowMoodleBanner('Moodle тимчасово недоступний — показуємо збережені дані', 'refresh');
    return null;
  }
}

async function moodlePost(fn, params={}) {
  const body = new URLSearchParams({ wstoken: token, wsfunction: fn, moodlewsrestformat: 'json' });
  Object.entries(params).forEach(([k,v]) => body.append(k, v));
  try {
    const r = await fetch(MOODLE+'/webservice/rest/server.php', { method:'POST', body });
    return _parseMoodleResponse(r);
  } catch(e) {
    console.warn('Moodle post failed:', fn, e);
    _markMoodleFailure('network');
    _maybeShowMoodleBanner('Moodle тимчасово недоступний — показуємо збережені дані', 'refresh');
    return null;
  }
}

async function loadSubmissionStatuses() {
  if(!token || !userData.userid) return;
  const assignDls = allDl.filter(d => d.assignid);
  if(!assignDls.length) return;
  const chunks = [];
  for(let i=0; i<assignDls.length; i+=8) chunks.push(assignDls.slice(i,i+8));
  for(const chunk of chunks) {
    await Promise.all(chunk.map(async d => {
      try {
        const res = await moodlePost('mod_assign_get_submission_status', { assignid: d.assignid, userid: userData.userid });
        if(res && res.lastattempt && res.lastattempt.submission) {
          const status = res.lastattempt.submission.status;
          d.submitted = (status === 'submitted') ? 'submitted' : (status === 'draft' ? 'draft' : null);
        }
      } catch(e) {}
    }));
  }
  // Save updated statuses to cache
  try { localStorage.setItem('sh_cache_dl', JSON.stringify(allDl)); } catch(e) {}
  scheduleRender();
}

// Moodle serves course files from webservice/pluginfile.php, which refuses
// to hand anything over without a token. The token used to be appended
// with a hard-coded '?', but fileurl almost always already carries a query
// string - usually ?forcedownload=1 - so the result was
// "...?forcedownload=1?token=xxx". Moodle then reads the second '?' as part
// of the first parameter's value, sees no token at all, and answers
// missingparam. Pick the separator from the URL instead.
function _moodleFileUrl(fileurl) {
  if(!fileurl) return null;
  if(!token) return fileurl;
  if(/[?&]token=/.test(fileurl)) return fileurl;
  return fileurl + (fileurl.indexOf('?') === -1 ? '?' : '&') + 'token=' + encodeURIComponent(token);
}

// Опис модуля пише викладач, тобто це чужий HTML. Виводити його як є
// не можна: вистачить одного onerror, щоб чужий скрипт виконався з
// нашим токеном під рукою. Лишаємо тільки розмітку тексту.
var _CC_TAGS = ['b','strong','i','em','u','s','br','p','ul','ol','li','a','span','div','h3','h4','h5','table','thead','tbody','tr','td','th','code','pre','blockquote','sup','sub','hr','img'];
var _CC_DROP = ['script','style','iframe','object','embed','noscript','svg','form','input','button','select','textarea','link','meta'];

function _ccSanitize(html) {
  if(!html) return '';
  var doc;
  try { doc = new DOMParser().parseFromString('<div>' + html + '</div>', 'text/html'); }
  catch(e) { return escHtml(_zoomClean(html)); }
  var root = doc.body.firstChild;
  if(!root) return '';
  var walk = function(node){
    Array.prototype.slice.call(node.childNodes).forEach(function(ch){
      if(ch.nodeType === 3) return;                       // текст лишаємо
      if(ch.nodeType !== 1) { ch.remove(); return; }
      var tag = ch.tagName.toLowerCase();
      // Скрипт і форму викидаємо разом із вмістом: якщо просто зняти
      // теги, тіло скрипта лишається в тексті й читається як абзац.
      if(_CC_DROP.indexOf(tag) !== -1) { ch.remove(); return; }
      if(_CC_TAGS.indexOf(tag) === -1) { ch.replaceWith.apply(ch, ch.childNodes); return; }
      Array.prototype.slice.call(ch.attributes).forEach(function(a){
        var n = a.name.toLowerCase(), v = String(a.value || '');
        var keep = (tag === 'a' && n === 'href') || (tag === 'img' && (n === 'src' || n === 'alt'));
        if(!keep || /^\s*javascript:/i.test(v)) ch.removeAttribute(a.name);
      });
      if(tag === 'a') { ch.setAttribute('target', '_blank'); ch.setAttribute('rel', 'noopener'); }
      if(tag === 'img') { ch.setAttribute('loading', 'lazy'); ch.removeAttribute('onerror'); }
      walk(ch);
    });
  };
  walk(root);
  return root.innerHTML;
}

var _CC_ICO = {
  resource:'<i class=ic-file></i>', url:'<i class=ic-link></i>', assign:'<i class=ic-file-text></i>', quiz:'<i class=ic-chart-column></i>', forum:'<i class=ic-message-circle></i>', folder:'<i class=ic-folder></i>',
  page:'<i class=ic-file></i>', video:'<i class=ic-video></i>', label:'<i class=ic-pin></i>', book:'<i class=ic-book-marked></i>', choice:'<i class=ic-vote></i>', feedback:'<i class=ic-clipboard-list></i>',
  glossary:'<i class=ic-book-open></i>', lesson:'<i class=ic-graduation-cap></i>', wiki:'<i class=ic-globe></i>', workshop:'<i class=ic-wrench></i>', scorm:'<i class=ic-puzzle></i>', attendance:'<i class=ic-calendar-days></i>'
};

function _ccDate(ts) {
  if(!ts) return '';
  return new Date(ts * 1000).toLocaleString('uk-UA', {
    day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit'
  });
}

function _ccSize(bytes) {
  if(!bytes || bytes < 1024) return '';
  return bytes < 1048576 ? Math.round(bytes / 1024) + ' КБ'
                         : (bytes / 1048576).toFixed(1) + ' МБ';
}

function _ccModule(m) {
  // Написи (label) — це не посилання, а текст просто на сторінці курсу.
  // Саме в них живуть посилання на Zoom і оголошення, тож раніше,
  // відфільтровані, вони забирали з вмісту найпотрібніше.
  if(m.modname === 'label') {
    var text = _ccSanitize(m.description || '');
    return text ? '<div class="cc-label">' + text + '</div>' : '';
  }

  var files = (m.contents || []).filter(function(c){ return c.type === 'file' && c.fileurl; });
  var main = files[0] ? _moodleFileUrl(files[0].fileurl) : null;
  var link = main || m.url || 'https://do.kart.edu.ua/mod/' + m.modname + '/view.php?id=' + m.id;

  var badges = '';
  (m.dates || []).forEach(function(d){
    if(!d || !d.timestamp) return;
    badges += '<span class="cc-badge">' + escHtml(String(d.label || '').replace(/:\s*$/, '')) +
      ' ' + escHtml(_ccDate(d.timestamp)) + '</span>';
  });
  var sz = files[0] ? _ccSize(files[0].filesize) : '';
  if(sz) badges += '<span class="cc-badge">' + escHtml(sz) + '</span>';
  if(m.completiondata && (m.completiondata.state === 1 || m.completiondata.state === 2)) {
    badges += '<span class="cc-badge cc-done">✓ виконано</span>';
  }
  if(m.availabilityinfo) {
    badges += '<span class="cc-badge cc-locked"><i class=ic-lock></i> ' + escHtml(_zoomClean(m.availabilityinfo)) + '</span>';
  }

  // Другий і подальші файли — окремими рядками: у теці чи завданні їх
  // буває кілька, і раніше було видно лише перший.
  var extra = files.slice(1).map(function(f){
    return '<a class="cc-file" href="' + escHtml(_moodleFileUrl(f.fileurl)) + '" target="_blank" rel="noopener">' +
      '<i class=ic-paperclip></i> ' + escHtml(f.filename || 'файл') +
      (_ccSize(f.filesize) ? ' <span class="cc-dim">' + escHtml(_ccSize(f.filesize)) + '</span>' : '') + '</a>';
  }).join('');

  var desc = m.modname === 'url' ? '' : _ccSanitize(m.description || '');

  return '<div class="cc-mod">' +
    '<a class="cc-mod-head" href="' + escHtml(link) + '" target="_blank" rel="noopener"' +
      (m.modname === 'quiz' ? ' onclick="return !openQuizLink(this.href)"' : '') + '>' +
      '<span class="cc-ico">' + (_CC_ICO[m.modname] || '<i class=ic-pin></i>') + '</span>' +
      '<span class="cc-name">' + escHtml(m.name || m.modname) + '</span>' +
      (m.modname === 'quiz' && token ? '<span class="cc-badge">пройти тут</span>' : '<span class="cc-arrow"><i class=ic-arrow-up-right></i></span>') +
    '</a>' +
    (badges ? '<div class="cc-badges">' + badges + '</div>' : '') +
    (desc ? '<div class="cc-desc">' + desc + '</div>' : '') +
    extra +
  '</div>';
}

function closeCourseContents() {
  var modal = document.getElementById('course-contents-modal');
  if(modal) modal.style.display = 'none';
}

// Esc закриває вміст курсу. Перевіряємо, що він справді відкритий:
// інакше клавіша «спрацьовує» там, де нічого не відбувається.
document.addEventListener('keydown', function(e){
  if(e.key !== 'Escape') return;
  // Калькулятор і вміст курсу одночасно не відкриваються, тож порядок
  // перевірки значення не має.
  var calc = document.getElementById('rating-calc-modal');
  if(calc && calc.style.display !== 'none') { closeRatingCalc(); return; }
  var modal = document.getElementById('course-contents-modal');
  if(modal && modal.style.display !== 'none') closeCourseContents();
});

async function openCourseContents(courseId, el, nameOverride) {
  var card = el && el.closest ? el.closest('.course-card') : null;
  var nameEl = card ? card.querySelector('.c-name') : null;
  var courseName = nameOverride || (nameEl ? nameEl.textContent : 'Курс');
  var modal = document.getElementById('course-contents-modal');
  var body = document.getElementById('cc-body');
  document.getElementById('cc-title').textContent = courseName;
  body.innerHTML = '<div class="loading"><div class="spinner"></div>Завантаження...</div>';
  modal.style.display = 'flex';
  try {
    var sections = await moodlePost('core_course_get_contents', { courseid: courseId });
    if(!Array.isArray(sections)) {
      body.innerHTML = '<div class="empty"><p>Moodle не віддав вміст курсу. Спробуй ще раз за хвилину.</p></div>';
      return;
    }
    var moodleUrl = 'https://do.kart.edu.ua/course/view.php?id=' + encodeURIComponent(courseId);
    var html = sections.map(function(s){
      var mods = (s.modules || [])
        .filter(function(m){ return m.uservisible !== false; })
        .map(_ccModule).join('');
      var summary = _ccSanitize(s.summary || '');
      if(!mods && !summary) return '';
      return '<div class="cc-section">' +
        '<div class="cc-section-head">' + escHtml(s.name || 'Розділ') + '</div>' +
        (summary ? '<div class="cc-label">' + summary + '</div>' : '') +
        mods +
      '</div>';
    }).join('');

    body.innerHTML = (html || '<div class="empty"><p>Розділів поки немає</p></div>') +
      '<div class="cc-foot"><a class="btn" href="' + escHtml(moodleUrl) +
        '" target="_blank" rel="noopener"><i class=ic-arrow-up-right></i> Відкрити курс у Moodle</a></div>';
  } catch(e) {
    body.innerHTML = '<div class="empty"><p>Помилка: ' + escHtml(e.message) + '</p></div>';
  }
}

// ✅ IMPROVEMENT 2: syncMoodle runs loadCourses + loadDeadlines in PARALLEL
async function syncMoodle(manual) {
  if(syncMoodle._busy) return;
  syncMoodle._busy = true;
  _moodleManualCheck = !!manual;
  _setMoodleStatus('checking');

  var buttons = Array.from(document.querySelectorAll('button[onclick="syncMoodle()"]'));
  var prev = buttons.map(function(btn){
    return { btn: btn, html: btn.innerHTML, disabled: btn.disabled };
  });

  buttons.forEach(function(btn){
    btn.disabled = true;
    btn.innerHTML = '<i class=ic-loader></i> Оновлення...';
  });

  try {
    _clearMoodleFailureState();
    var banner = document.getElementById('offline-banner');
    if(banner) banner.remove();

    await Promise.all([loadCourses(), loadDeadlines()]);
    renderCalendar();
    loadSubmissionStatuses().then(function() { renderCalendar(); });
    if(_moodleFailStreak === 0) _setMoodleStatus('online');
  } finally {
    if(_moodleFailStreak > 0) {
      _setMoodleStatus((_moodleManualCheck || !_hasMoodleCache()) && _moodleFailStreak >= 2 ? 'offline' : 'online');
      _loadCachedData();
    }
    prev.forEach(function(state){
      state.btn.disabled = state.disabled;
      state.btn.innerHTML = state.html;
    });
    syncMoodle._busy = false;
    _moodleManualCheck = false;
  }
}

// ── COURSES ──
var _hiddenCourses = [];
var _courseGridCols = 4;

function _courseColsStorageKey() {
  return 'sh_course_cols_' + (userData.userid || 'local');
}

function _loadCourseGridCols() {
  try {
    var raw = parseInt(localStorage.getItem(_courseColsStorageKey()) || '4', 10);
    _courseGridCols = [2,3,4,5].includes(raw) ? raw : 4;
  } catch(e) { _courseGridCols = 4; }
}

function _saveCourseGridCols() {
  try {
    localStorage.setItem(_courseColsStorageKey(), String(_courseGridCols));
  } catch(e) {}
}

function _loadHiddenCourses() {
  try {
    const key = 'sh_hc_' + (userData.userid || 'local');
    _hiddenCourses = JSON.parse(localStorage.getItem(key) || '[]');
  } catch(e) { _hiddenCourses = []; }
}

function _saveHiddenCourses() {
  try {
    const key = 'sh_hc_' + (userData.userid || 'local');
    localStorage.setItem(key, JSON.stringify(_hiddenCourses));
  } catch(e) {}
}

function restoreCourse(id) {
  var sid = String(id);
  _loadHiddenCourses();
  _hiddenCourses = _hiddenCourses.filter(function(cid){ return String(cid) !== sid; });
  _saveHiddenCourses();
  renderCoursesSettings();
  filterCourses();
}

function openCoursesSettings() {
  _loadHiddenCourses();
  _loadCourseGridCols();
  renderCoursesSettings();
  var modal = document.getElementById('modal-course-settings');
  if(modal) modal.classList.add('show');
}

function closeCoursesSettings() {
  var modal = document.getElementById('modal-course-settings');
  if(modal) modal.classList.remove('show');
}

function setCourseGridCols(cols) {
  _courseGridCols = [2,3,4,5].includes(Number(cols)) ? Number(cols) : 4;
  _saveCourseGridCols();
  renderCoursesSettings();
  filterCourses();
}

function renderCoursesSettings() {
  var colsEl = document.getElementById('course-cols-options');
  var hiddenEl = document.getElementById('hidden-courses-list');
  if(colsEl) {
    colsEl.innerHTML = [2,3,4,5].map(function(cols){
      return '<button class="ftab'+(_courseGridCols===cols?' on':'')+'" type="button" onclick="setCourseGridCols('+cols+')">'+cols+'</button>';
    }).join('');
  }
  if(hiddenEl) {
    if(!_hiddenCourses.length) {
      hiddenEl.innerHTML = '<div class="empty" style="padding:18px 8px;"><p>Немає прихованих курсів</p></div>';
      return;
    }
    hiddenEl.innerHTML = _hiddenCourses.map(function(cid){
      var course = (courses || []).find(function(c){ return String(c.id) === String(cid); });
      var name = course ? (course.fullname || course.shortname || ('Курс #' + cid)) : ('Курс #' + cid);
      var meta = course ? (course.shortname || ('ID ' + cid)) : ('ID ' + cid);
      return '<div class="hidden-course-item">' +
        '<div class="hidden-course-copy">' +
          '<div class="hidden-course-name">' + escHtml(name) + '</div>' +
          '<div class="hidden-course-meta">' + escHtml(meta) + '</div>' +
        '</div>' +
        '<button class="btn" type="button" onclick="restoreCourse(\'' + escJs(String(cid)) + '\')">Повернути</button>' +
      '</div>';
    }).join('');
  }
}

function hideCourse(id, e) {
  if(e) e.stopPropagation();
  const sid = String(id);
  if(!_hiddenCourses.includes(sid)) {
    _hiddenCourses.push(sid);
    _saveHiddenCourses();
    renderCoursesSettings();
    filterCourses();
  }
}

function restoreAllCourses() {
  _hiddenCourses = [];
  _saveHiddenCourses();
  renderCoursesSettings();
  filterCourses();
}

async function loadCourses() {
  document.getElementById('courses-list').innerHTML='<div class="loading"><div class="spinner"></div>Завантаження курсів...</div>';
  if(!token){ document.getElementById('courses-list').innerHTML='<div class="empty"><div class="emo"><i class=ic-triangle-alert></i></div><p>Немає токену. Вийдіть і увійдіть знову.</p></div>'; return; }
  try {
    const info = await moodleCall('core_webservice_get_site_info');
    if(!info) return;
    const d = await moodleCall('core_enrol_get_users_courses',{userid:info.userid});
    if(!d) return;
    courses = Array.isArray(d) ? d : [];
    var sCourses = document.getElementById('s-courses');
    if(sCourses) sCourses.textContent = courses.length;
    filterCourses();
    _zoomAutoCollect();
    // До цього моменту Firebase уже знає, хто увійшов, — можна підтягнути
    // перенесене з UniHub на іншому пристрої.
    _startUnihubSync();
    // Розклад малюється раніше, ніж приходить список курсів, а кнопка
    // «Курс» без нього не з'являється. Хто вже відкрив розклад, так її
    // і не бачив до наступного перемикання групи.
    _refreshLessonExtras();
  } catch(e) {
    console.warn('loadCourses failed:', e);
    if(!courses.length) {
      try {
        const cachedCourses = localStorage.getItem('sh_cache_courses');
        if(cachedCourses) { courses = JSON.parse(cachedCourses); filterCourses(); }
      } catch(e2) {}
    }
  }
}

function renderCourses() { filterCourses(); }

function setCV(v) { cvMode=v; document.getElementById('vg').classList.toggle('on',v==='grid'); document.getElementById('vl').classList.toggle('on',v==='list'); filterCourses(); }
function setCS(s) { csMode=s; document.getElementById('cs-n').classList.toggle('on',s==='name'); document.getElementById('cs-num').classList.toggle('on',s==='num'); filterCourses(); }

function filterCourses() {
  _loadHiddenCourses();
  _loadCourseGridCols();
  const q=(document.getElementById('c-q')||{value:''}).value.toLowerCase();
  let list = courses.filter(c => !_hiddenCourses.includes(String(c.id)));
  list = list.filter(c => !q || (c.fullname||c.shortname||'').toLowerCase().includes(q));
  if(csMode==='name') list=list.slice().sort((a,b)=>(a.fullname||a.shortname).localeCompare(b.fullname||b.shortname));
  const el=document.getElementById('courses-list');
  if(!list.length) {
    const hasHidden = _hiddenCourses.length > 0;
    el.innerHTML='<div class="empty"><div class="emo"><i class=ic-book-open></i></div><p>Курси не знайдено</p>'+(hasHidden?'<button class="btn" onclick="restoreAllCourses()" style="margin-top:10px;"><i class=ic-undo-2></i> Відновити '+_hiddenCourses.length+' прихованих</button>':'')+'</div>';
    return;
  }
  const cls=cvMode==='list'?'course-grid lv':'course-grid';
  const gridStyle = cvMode==='list' ? '' : ' style="--course-grid-cols:'+_courseGridCols+';"';
  el.innerHTML='<div class="'+cls+'"'+gridStyle+'>'+list.map((c,i)=>
    // Натискання на картку відкриває вміст просто тут, а не викидає в
    // Moodle: у дев'яти випадках із десяти потрібне саме воно, а Moodle
    // лишається окремою маленькою кнопкою.
    '<div class="course-card" onclick="openCourseContents('+c.id+',this)">' +
    '<button class="hide-course-btn" data-cid="'+escHtml(String(c.id))+'" onclick="hideCourse(this.dataset.cid,event)" title="Сховати курс">✕ Сховати</button>'+
    '<div class="c-name">'+escHtml(c.fullname||c.shortname)+'</div>'+
    (c.shortname && String(c.fullname||'').toLowerCase().indexOf(String(c.shortname).toLowerCase())<0 && c.fullname ? '<div class="c-meta">'+escHtml(c.shortname)+'</div>' : '')+
    '<div style="margin-top:8px;"><button class="btn" style="font-size:11px;padding:4px 9px;min-height:28px;" '+
      'onclick="event.stopPropagation();openSafeUrl(\'https://do.kart.edu.ua/course/view.php?id='+encodeURIComponent(c.id)+'\')"><i class=ic-arrow-up-right></i> Moodle</button></div></div>'
  ).join('')+'</div>';

  if(_hiddenCourses.length > 0) {
    el.innerHTML += '<div style="margin-top:10px;font-size:11px;color:var(--text2);display:flex;align-items:center;gap:8px;"><i class=ic-eye-off></i> Приховано '+_hiddenCourses.length+' курс(ів) <button class="btn" onclick="restoreAllCourses()" style="padding:4px 10px;font-size:11px;"><i class=ic-undo-2></i> Відновити</button></div>';
  }
  renderCoursesSettings();
}

// ── DEADLINES ──
async function loadDeadlines() {
  const now=Math.floor(Date.now()/1000);
  document.getElementById('dl-list').innerHTML='<div class="loading"><div class="spinner"></div>Завантаження з Moodle...</div>';
  document.getElementById('dash-dl').innerHTML='<div class="loading"><div class="spinner"></div>Завантаження...</div>';
  if(!token){
    document.getElementById('dl-list').innerHTML='<div class="empty"><div class="emo"><i class=ic-triangle-alert></i></div><p>Немає токену Moodle.</p></div>';
    document.getElementById('dash-dl').innerHTML='<div class="empty"><div class="emo"><i class=ic-triangle-alert></i></div><p>Немає токену</p></div>';
    return;
  }
  try {
    let events = [];

    try {
      const d1 = await moodleCall('core_calendar_get_action_events_by_timesort',{
        timesortfrom: now - 60*60*24*365*3,
        timesortto: now + 60*60*24*365,
        limitnum: 50
      });
      if(d1 && !d1.errorcode) {
        const evts = d1.events || d1.data?.events || [];
        if(evts.length) events = evts;
      }
    } catch(e1) {}

    if(courses.length) {
      try {
        const chunkSize = 20;
        const chunks = [];
        for(let i=0; i<courses.length; i+=chunkSize) chunks.push(courses.slice(i,i+chunkSize));
        const chunkResults = await Promise.all(chunks.map(chunk => {
          const courseids = chunk.map((c,i)=>`courseids[${i}]=${c.id}`).join('&');
          return _moodleFetch(token,'mod_assign_get_assignments',courseids)
            .then(r=>r.json()).catch(()=>null);
        }));
        const extraEvents = [];
        window._assignMap = {};
        chunkResults.forEach(d4 => {
          if(d4 && d4.courses) {
            d4.courses.forEach(course => {
              (course.assignments||[]).forEach(a => {
                const deadline = a.duedate || 0;
                window._assignMap[a.id] = { cmid: a.cmid, courseid: course.id };
                if(deadline > 0) {
                  extraEvents.push({
                    id: 'assign_'+a.id, name: a.name,
                    course: { fullname: course.fullname },
                    timesort: deadline, modulename: 'assign',
                    assignid: a.id,
                    url: 'https://do.kart.edu.ua/mod/assign/view.php?id='+a.cmid
                  });
                }
              });
            });
          }
        });
        const existingKeys = new Set(events.map(e => {
          const cn = e.course ? (e.course.fullname||e.course.shortname||'') : '';
          return (e.name||'').toLowerCase().trim() + '|' + cn.toLowerCase().trim() + '|' + (e.timesort||0);
        }));
        extraEvents.forEach(e => {
          const cn = e.course ? (e.course.fullname||e.course.shortname||'') : '';
          const key = (e.name||'').toLowerCase().trim() + '|' + cn.toLowerCase().trim() + '|' + (e.timesort||0);
          if(!existingKeys.has(key)) { events.push(e); existingKeys.add(key); }
        });
      } catch(e45) {}
    }

    const IGNORE_MODULES = ['forum', 'chat', 'wiki', 'glossary'];
    const IGNORE_TYPES = ['open', 'opensubmission', 'expectcompletionon', 'gradingdue'];
    const DEADLINE_TYPES = ['due', 'close', 'closingdate', 'duedate', 'timeclose'];

    const seenIds = new Set();
    events = events.filter(e => {
      const key = String(e.id);
      if(seenIds.has(key)) return false;
      seenIds.add(key);
      return true;
    });

    allDl = events.filter(e => {
      const t = e.timesort || e.timestart || e.timefinish || 0;
      if(t <= 0) return false;
      const modname = (e.modulename || e.modname || e.activitytype || '').toLowerCase();
      if(modname && IGNORE_MODULES.some(x => modname === x)) return false;
      const etype = (e.eventtype || e.type || '').toLowerCase();
      if(etype && IGNORE_TYPES.some(x => etype === x)) return false;
      if(etype && DEADLINE_TYPES.some(x => etype.includes(x))) return true;
      if(e.timesort) return true;
      if(!e.timesort && e.timestart && !e.timefinish) return false;
      return true;
    }).map(e => {
      const due = e.timesort || e.timefinish || e.timestart;
      const courseName = e.course ? (e.course.fullname || e.course.shortname || '—') :
                        (e.coursename || (e.courseid ? 'Курс '+e.courseid : '—'));
      let name = e.name || e.activityname || 'Завдання';
      name = name.replace(/^(строк\s+|термін\s+|дедлайн\s+|здача\s+)/i, '').trim();
      name = name.replace(/\s*(спливає|закрито|закривається|відкрито|відкривається|завершується|closes|due|open|is due|is closing|has closed|closed)\s*$/i, '').trim();
      return {
        id: e.id, name,
        _normName: name.replace(/^(строк\s+|завдання\s+|тест\s+|здача\s+)/i,'').toLowerCase().trim(),
        course: courseName,
        due: due,
        past: due < now,
        url: e.url || e.activityurl || '#',
        assignid: e.assignid || null,
        submitted: null
      };
    }).sort((a,b) => a.due - b.due);

    const seenFinal = new Set();
    allDl = allDl.filter(dl => {
      const dayKey = Math.floor(dl.due / 86400);
      const key = dl._normName + '|' + dl.course.toLowerCase().trim() + '|' + dayKey;
      if(seenFinal.has(key)) return false;
      seenFinal.add(key);
      return true;
    });

    _saveCache();
    const urgent = allDl.filter(d=>!d.past&&(d.due-now)<60*60*48).length;
    const past = allDl.filter(d=>d.past).length;
    document.getElementById('s-urgent').textContent = urgent;
    var sDone = document.getElementById('s-done');
    if(sDone) sDone.textContent = past;

    // ✅ Use scheduleRender instead of 4 separate calls
    scheduleRender();

    scheduleDeadlineNotifs();
    _renderCalNotesInDeadlines();

  } catch(e) {
    console.error('Deadlines error:', e);
    const msg = e && e.message ? e.message : String(e);
    var restored = false;
    try {
      const cachedDl = localStorage.getItem('sh_cache_dl');
      if(cachedDl) {
        allDl = JSON.parse(cachedDl);
        scheduleRender();
        restored = true;
      }
    } catch(e2) {}
    if(!restored) {
      document.getElementById('dl-list').innerHTML='<div class="empty"><div class="emo"><i class=ic-triangle-alert></i></div><p>Помилка дедлайнів: ' + escHtml(msg) + '</p></div>';
      document.getElementById('dash-dl').innerHTML='<div class="empty"><div class="emo"><i class=ic-triangle-alert></i></div><p>Помилка завантаження</p></div>';
    }
    document.getElementById('s-urgent').textContent='!';
    var sDoneErr = document.getElementById('s-done');
    if(sDoneErr) sDoneErr.textContent='!';
  }
}

// ── USER SETTINGS ──
var _dlUrgentH = 48;
var _dlWarnD   = 7;
var _dlDeleted = [];
var _calNotes  = {};
var _dlPriorityMap = {};
var _dlFocusToday = [];
var _moduleWeekManual = false;
var _moduleWeekStart = '';
var _moduleWeekEnd = '';
var _userSettingsUnsub = null;
var _settingsLoaded = false;

function _userSettingsDoc() {
  const { doc } = window._fb;
  return doc(window._db, 'userSettings', String(userData.userid));
}

function startUserSettingsSync() {
  return new Promise(resolve => {
    if(!window._db || !userData.userid) { resolve(); return; }
    const { onSnapshot } = window._fb;
    if(_userSettingsUnsub) _userSettingsUnsub();
    let firstLoad = true;
    _userSettingsUnsub = onSnapshot(_userSettingsDoc(), snap => {
      const data = snap.exists() ? snap.data() : {};
      _dlUrgentH = data.dlUrgentH ?? 48;
      _dlWarnD   = data.dlWarnD   ?? 7;
      _dlDeleted = Array.isArray(data.dlDeleted) ? data.dlDeleted : [];
      _calNotes  = (data.calNotes && typeof data.calNotes==='object') ? data.calNotes : {};
      _dlPriorityMap = (data.dlPriorityMap && typeof data.dlPriorityMap === 'object') ? data.dlPriorityMap : {};
      _dlFocusToday = Array.isArray(data.dlFocusToday) ? data.dlFocusToday : [];
      _moduleWeekManual = !!data.moduleWeekManual;
      _moduleWeekStart = data.moduleWeekStart || '';
      _moduleWeekEnd = data.moduleWeekEnd || '';
      _settingsLoaded = true;
      const uh = document.getElementById('dl-urgent-hours');
      const wd = document.getElementById('dl-warn-days');
      if(uh) uh.value = _dlUrgentH;
      if(wd) wd.value = _dlWarnD;
      if(allDl.length > 0) {
        // ✅ Use scheduleRender instead of 4 calls
        scheduleRender();
        _renderCalNotesInDeadlines();
      }
      if(firstLoad) { firstLoad = false; resolve(); }
    }, err => { console.warn('userSettings sync error:', err.code); resolve(); });
  });
}

var _saveSettingsTimer = null;
async function _saveUserSettings() {
  if(!window._db || !userData.userid) return;
  clearTimeout(_saveSettingsTimer);
  _saveSettingsTimer = setTimeout(async () => {
    const { setDoc } = window._fb;
    try {
      await setDoc(_userSettingsDoc(), {
        dlUrgentH: _dlUrgentH, dlWarnD: _dlWarnD,
        dlDeleted: _dlDeleted, calNotes: _calNotes,
        updatedAt: Date.now(), userId: String(userData.userid)
      });
    } catch(e) {
      localStorage.setItem('ush_'+userData.userid, JSON.stringify({
        dlUrgentH:_dlUrgentH, dlWarnD:_dlWarnD, dlDeleted:_dlDeleted, calNotes:_calNotes, dlOverrides:_dlOverrides
      }));
    }
  }, 800);
}

function loadDlSettings() {
  const uh = document.getElementById('dl-urgent-hours');
  const wd = document.getElementById('dl-warn-days');
  if(uh) uh.value = _dlUrgentH;
  if(wd) wd.value = _dlWarnD;
  _refreshDeadlineSettingsUi();
}

function saveDlSettings() {
  _dlUrgentH = parseInt(document.getElementById('dl-urgent-hours').value)||48;
  _dlWarnD   = parseInt(document.getElementById('dl-warn-days').value)||1;
  // ✅ scheduleRender instead of 4 calls
  scheduleRender();
  _saveUserSettings();
}

function toggleDlSettings() {
  const el = document.getElementById('dl-settings');
  el.style.display = el.style.display==='none' ? 'block' : 'none';
  if(el.style.display!=='none') loadDlSettings();
}

// Місцева дата, а не UTC: toISOString() повертає дату за Гринвічем, і
// в Україні з півночі до 2–3 ранку «сьогодні» лишалося ще вчорашнім —
// модульний тиждень вмикався й вимикався на кілька годин пізніше.
function _todayYmd() {
  var d = new Date();
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

// ── ГРАФІК ОСВІТНЬОГО ПРОЦЕСУ 2026/2027 ──
// Переписано з офіційного графіка денної форми («М» — модуль, «С» — сесія):
// https://kart.edu.ua/osvita/portal-rz
// Восени в усіх бакалаврів тижні однакові; навесні різняться випускні
// курси, у магістрів свій графік. Групу, якої в графіку немає, не
// вгадуємо: для неї лишаються дати, введені вручну.
// Наступного навчального року блок треба оновити — до того часу сайт
// просто не показуватиме дат, а не показуватиме торішні.
var ACAD_SRC = 'https://kart.edu.ua/wp-content/uploads/2026/08/grafik-denna-26-27.pdf';
var ACAD_FIRST_YEAR = 26;   // вересень 2026
var _AC_BAC_1  = { mod: [['2026-10-26','2026-10-31'], ['2026-12-14','2026-12-19']], ses: [['2026-12-21','2027-01-02']] };
var _AC_BAC_2  = { mod: [['2027-03-29','2027-04-03'], ['2027-05-17','2027-05-22']], ses: [['2027-05-24','2027-06-05']] };
// Випускники, які навесні вчаться десять тижнів: без модуля, з окремим
// тижнем модуля та з тижнем, де модуль і сесія йдуть разом.
var _AC_GRAD_NONE = { mod: [], ses: [['2027-04-19','2027-05-01']] };
var _AC_GRAD_MOD  = { mod: [['2027-04-19','2027-04-24']], ses: [['2027-04-26','2027-05-01']] };
var _AC_GRAD_BOTH = { mod: [['2027-04-19','2027-04-24']], ses: [['2027-04-19','2027-05-01']] };
var _AC_GRAD_WEEK = { mod: _AC_BAC_2.mod, ses: [['2027-05-24','2027-05-29']] };
var _AC_MAG_1  = { mod: [['2026-11-16','2026-11-21'], ['2027-01-04','2027-01-09']], ses: [['2027-01-11','2027-01-23']] };
var _AC_MAG_2  = { mod: [['2027-04-12','2027-04-17'], ['2027-05-31','2027-06-05']], ses: [['2027-06-07','2027-06-19']] };

function _acList(str, plan, into) {
  str.split(' ').forEach(function(c){ into[c] = plan; });
  return into;
}
var _AC_GRAD_FULL = {};
_acList('ТКРТ ТШІ СКС ОКСКРП БКМ ПЦБ ГЗ ЗС ОПМ БМ', _AC_GRAD_NONE, _AC_GRAD_FULL);
_acList('ЛЛГ ВРС ВТІ ЕТ МВТ ЕРТ', _AC_GRAD_MOD, _AC_GRAD_FULL);
_acList('ОПУТ МКТ ОМП ТСЛ ІТМ МОА УПЕП', _AC_GRAD_BOTH, _AC_GRAD_FULL);
_acList('АКІТР ЦБ БОПЗТ ОАО ФС М ЕП ПТБД МЕ П ПАМЛ', _AC_BAC_2, _AC_GRAD_FULL);
_acList('ЕМ', _AC_GRAD_WEEK, _AC_GRAD_FULL);
var _AC_GRAD_SHORT = {};
_acList('ТКРТ ОКСКРП ПЦБ ГЗ БМ ЗС', _AC_GRAD_NONE, _AC_GRAD_SHORT);
_acList('ЕРТ МВТ ЛЛГ ВТІ ЕЕ', _AC_GRAD_MOD, _AC_GRAD_SHORT);
_acList('ОПУТ МОА', _AC_GRAD_BOTH, _AC_GRAD_SHORT);
_acList('АКІТР М ЕП П ФС', _AC_BAC_2, _AC_GRAD_SHORT);
_acList('ТЕ', _AC_GRAD_WEEK, _AC_GRAD_SHORT);
var _AC_MAG_LAST = {
  'ЕРТ':   { mod: [['2026-12-28','2027-01-02']], ses: [['2026-12-28','2027-01-09']] },
  'ЕК':    { mod: [], ses: [['2026-12-28','2027-01-09']] },
  'АКІТР': { mod: [], ses: [['2027-01-11','2027-01-23']] }
};

// Номер групи все й каже: 1xx — бакалавр, 13x — скорочений термін,
// 2xx — магістр, 22x — науковий магістр; Д24 — денна, вступ 2024 року.
function _acadPlan(groupName) {
  var m = /(\d)(\d)\d\s*-\s*([А-ЯІЇЄҐ]+)\s*-\s*Д\s*(\d\d)(?!\d)/.exec(String(groupName || '').toUpperCase());
  if(!m) return null;
  var level = m[1], kind = m[2], code = m[3], course = ACAD_FIRST_YEAR - (+m[4]) + 1;
  var parts = [], partial = false;
  if(level === '1' && course >= 1 && course <= 4) {
    var last = kind === '3' ? 3 : 4;
    if(course > last) return null;
    parts.push(_AC_BAC_1);
    var spring = course < last ? _AC_BAC_2 : (kind === '3' ? _AC_GRAD_SHORT : _AC_GRAD_FULL)[code];
    if(spring) parts.push(spring); else partial = true;
  } else if(level === '2' && course === 1) {
    parts.push(_AC_MAG_1, _AC_MAG_2);
  } else if(level === '2' && course === 2) {
    if(kind === '2') parts.push(_AC_MAG_1);
    else if(_AC_MAG_LAST[code]) parts.push(_AC_MAG_LAST[code]);
  }
  if(!parts.length) return null;
  return {
    partial: partial,   // весни цієї групи в графіку немає
    mod: parts.reduce(function(a, p){ return a.concat(p.mod); }, []),
    ses: parts.reduce(function(a, p){ return a.concat(p.ses); }, [])
  };
}

function _acadMyPlan() {
  return _acadPlan(typeof group !== 'undefined' && group && group.name);
}

// Перший проміжок, що ще не скінчився: поточний або найближчий.
function _acadNext(list, today) {
  return (list || []).filter(function(p){ return p[1] >= today; })[0] || null;
}

function _acadSpan(p) {
  var f = function(ymd, withMonth){
    return new Date(ymd + 'T12:00:00').toLocaleDateString('uk-UA', withMonth ? {day:'numeric', month:'long'} : {day:'numeric'});
  };
  return (p[0].slice(0, 7) === p[1].slice(0, 7) ? f(p[0], false) + '–' : f(p[0], true) + ' – ') + f(p[1], true);
}

// Свої дати мають перевагу, поки не минули; далі знову діє графік —
// інакше введений восени тиждень вимикав би автоматику назавжди.
function _moduleWeekOwn() {
  return !!(_moduleWeekStart && _moduleWeekEnd && _moduleWeekEnd >= _todayYmd());
}
function _moduleWeekCurrent() {
  if(_moduleWeekOwn()) return [_moduleWeekStart, _moduleWeekEnd];
  var plan = _acadMyPlan();
  return plan ? _acadNext(plan.mod, _todayYmd()) : null;
}

function _isModuleWeekActive() {
  if(_moduleWeekManual) return true;
  var w = _moduleWeekCurrent();
  var today = _todayYmd();
  return !!w && today >= w[0] && today <= w[1];
}

// Смужка над дедлайнами: що зараз або що от-от почнеться. Коли до
// модуля чи сесії далеко, її немає — порожнього нагадування не треба.
var ACAD_SOON_DAYS = 14;
function renderAcadBanner() {
  var el = document.getElementById('dl-acad');
  if(!el) return;
  var today = _todayYmd();
  var plan = _acadMyPlan();
  var mod = _moduleWeekCurrent();
  var ses = plan ? _acadNext(plan.ses, today) : null;
  var on = function(p){ return p && p[0] <= today; };
  var days = function(p){ return Math.round((new Date(p[0] + 'T12:00:00') - new Date(today + 'T12:00:00')) / 86400000); };
  var soon = function(p){ return p && !on(p) && days(p) <= ACAD_SOON_DAYS; };
  var when = function(p){ var n = days(p); return n === 1 ? 'завтра' : 'через ' + n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? 'день' : (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'дні' : 'днів')); };
  var rows = [];
  var row = function(live, ico, title, p){
    rows.push('<div class="acad-row' + (live ? ' on' : '') + '"><span aria-hidden="true">' + ico + '</span>' +
      '<b>' + title + '</b><span>' + escHtml(_acadSpan(p)) + (live ? '' : ' · ' + when(p)) + '</span></div>');
  };
  if(on(mod)) row(true, '<i class=ic-book-marked></i>', 'Зараз модульний тиждень', mod);
  if(on(ses)) row(true, '<i class=ic-graduation-cap></i>', 'Зараз сесія', ses);
  if(soon(mod)) row(false, '<i class=ic-book-marked></i>', 'Модульний тиждень', mod);
  if(soon(ses)) row(false, '<i class=ic-graduation-cap></i>', 'Сесія', ses);
  el.innerHTML = rows.length
    ? '<div class="acad-bar"><div class="acad-rows">' + rows.join('') + '</div>' +
      (plan ? '<a href="' + escHtml(ACAD_SRC) + '" target="_blank" rel="noopener">графік <i class=ic-arrow-up-right></i></a>' : '') + '</div>'
    : '';
}

function _isModuleDeadline(d) {
  var name = String((d && d.name) || '');
  return /(модул|module|мкр)/i.test(name);
}

// Межі модульного тижня в секундах. Дати в налаштуваннях задають саме
// ці межі; якщо їх немає, а режим увімкнено вручну, тижнем вважаємо
// найближчі сім днів.
function _moduleWeekRange() {
  var w = _moduleWeekCurrent();
  var today = _todayYmd();
  // Режим, увімкнений руками, не чекає на тиждень із графіка, до якого
  // може бути ще кілька місяців, — тоді діють найближчі сім днів.
  if(w && (_moduleWeekOwn() || w[0] <= today)) {
    return [
      new Date(w[0] + 'T00:00:00').getTime() / 1000,
      new Date(w[1] + 'T23:59:59').getTime() / 1000
    ];
  }
  if(_moduleWeekManual) {
    var now = Date.now() / 1000;
    return [now, now + 7 * 86400];
  }
  return null;
}

// Раніше в модульний тиждень наверх піднімалося все, що має в назві
// «модуль», — разом із модулями на груднень і січень, хоча дати тижня
// стояли 26–31 жовтня: дати лише вмикали режим, а не обмежували, що
// він зачіпає. Тепер піднімаються тільки модулі з терміном у межах тижня.
function _isModuleDeadlineInWeek(d) {
  if(!_isModuleWeekActive() || !_isModuleDeadline(d)) return false;
  var range = _moduleWeekRange();
  if(!range) return false;
  var due = getEffectiveDue(d) || d.due || 0;
  return due >= range[0] && due <= range[1];
}

function _getDeadlinePriority(id) {
  return _dlPriorityMap[String(id)] || 'normal';
}

function _isDeadlineFocused(id) {
  return _dlFocusToday.includes(String(id));
}

function _refreshDeadlineSettingsUi() {
  var startEl = document.getElementById('module-week-start');
  var endEl = document.getElementById('module-week-end');
  var toggleEl = document.getElementById('module-week-toggle');
  var stateEl = document.getElementById('module-week-state');
  if(startEl) startEl.value = _moduleWeekStart || '';
  if(endEl) endEl.value = _moduleWeekEnd || '';
  if(toggleEl) toggleEl.textContent = _moduleWeekManual ? 'Вимкнути режим' : 'Увімкнути режим';
  if(stateEl) {
    stateEl.textContent = _isModuleWeekActive() ? 'Активний' : 'Неактивний';
    stateEl.className = 'tag ' + (_isModuleWeekActive() ? 'y' : '');
  }
  var autoEl = document.getElementById('module-week-auto');
  if(autoEl) {
    var plan = _acadMyPlan();
    var next = plan && _acadNext(plan.mod, _todayYmd());
    autoEl.innerHTML = _moduleWeekOwn()
      ? 'Діють твої дати. Щоб повернути графік університету, очисти їх.'
      : (next ? 'За графіком університету: <b>' + escHtml(_acadSpan(next)) + '</b>. Вмикається саме.'
              : (plan && plan.partial ? 'Весняних дат для твоєї групи в графіку немає — введи їх вручну.'
              : plan ? 'За графіком університету модульних тижнів цього навчального року більше немає.'
                      : 'Для твоєї групи дат у графіку немає — введи їх вручну.'));
  }
  renderAcadBanner();
}

function saveModuleWeekSettings() {
  var startEl = document.getElementById('module-week-start');
  var endEl = document.getElementById('module-week-end');
  _moduleWeekStart = startEl ? (startEl.value || '') : _moduleWeekStart;
  _moduleWeekEnd = endEl ? (endEl.value || '') : _moduleWeekEnd;
  _refreshDeadlineSettingsUi();
  scheduleRender();
  _saveUserSettings();
}

function toggleModuleWeekMode() {
  _moduleWeekManual = !_moduleWeekManual;
  _refreshDeadlineSettingsUi();
  scheduleRender();
  _saveUserSettings();
}

function cycleDlPriority(dlId, e) {
  if(e) { e.stopPropagation(); e.preventDefault(); }
  var sid = String(dlId);
  var cur = _getDeadlinePriority(sid);
  var next = cur === 'normal' ? 'high' : (cur === 'high' ? 'low' : 'normal');
  if(next === 'normal') delete _dlPriorityMap[sid];
  else _dlPriorityMap[sid] = next;
  scheduleRender();
  _saveUserSettings();
}

function toggleDlFocusToday(dlId, e) {
  if(e) { e.stopPropagation(); e.preventDefault(); }
  var sid = String(dlId);
  if(_dlFocusToday.includes(sid)) _dlFocusToday = _dlFocusToday.filter(function(id){ return id !== sid; });
  else _dlFocusToday.push(sid);
  scheduleRender();
  _saveUserSettings();
}

function _getPlannerSource() {
  var now = Date.now()/1000;
  var base = allDl.filter(function(d){
    if(_dlDeleted.includes(String(d.id))) return false;
    if(d.submitted === 'submitted') return false;
    var eff = getEffectiveDue(d);
    return eff && eff > now;
  }).concat(_getCalendarDeadlineItems());

  return base.filter(function(d){
    return d && d.due && d.due > now;
  }).map(function(d){
    var due = d._calNote ? d.due : getEffectiveDue(d);
    var sid = String(d.id);
    var diff = due - now;
    var priority = _getDeadlinePriority(sid);
    var focus = _isDeadlineFocused(sid);
    var module = _isModuleDeadline(d);
    var score = 0;
    if(diff <= 86400) score += 4;
    else if(diff <= 3*86400) score += 3;
    else if(diff <= 7*86400) score += 2;
    else score += 1;
    if(priority === 'high') score += 3;
    if(priority === 'low') score -= 1.5;
    if(focus) score += 3.5;
    if(_isModuleDeadlineInWeek(d)) score += 3;
    return Object.assign({}, d, { due: due, diff: diff, _priority: priority, _focus: focus, _module: module, _score: score });
  }).sort(function(a,b){
    if(b._score !== a._score) return b._score - a._score;
    return a.due - b.due;
  });
}

function _formatShortDue(ts) {
  return new Date(ts*1000).toLocaleDateString('uk-UA',{day:'numeric',month:'short'});
}

function _getCalendarDeadlineItems() {
  var now = Date.now()/1000;
  var rows = [];
  Object.entries(_calNotes || {}).forEach(function(entry){
    var ds = entry[0];
    getCalNotes(ds).forEach(function(note){
      var fullDt = new Date(ds + 'T' + (note.time || '23:59'));
      var due = Math.floor(fullDt.getTime()/1000);
      if(!due || due <= now) return;
      rows.push({
        id: 'cal_' + ds + '_' + (note.id || 'note'),
        name: note.text || 'Нотатка з календаря',
        _normName: (note.text || 'Нотатка з календаря').toLowerCase().trim(),
        course: 'Нотатка в календарі',
        due: due,
        past: false,
        url: '',
        assignid: null,
        submitted: null,
        _calNote: true,
        _calNoteDate: ds,
        _calNoteId: note.id || '',
        _calPreview: true
      });
    });
  });
  return rows.sort(function(a,b){ return a.due - b.due; });
}

function _getDeadlineSortScore(d) {
  var due = getEffectiveDue(d) || d.due || 0;
  var now = Date.now()/1000;
  var diff = due ? (due - now) : Infinity;
  var score = 0;
  if(_isDeadlineFocused(d.id)) score += 6;
  var priority = _getDeadlinePriority(d.id);
  if(priority === 'high') score += 4;
  if(priority === 'low') score -= 2;
  // Поза модульним тижнем модулі сортуються за датою, як усе інше:
  // постійна надбавка тягнула їх угору навіть тоді, коли режим вимкнений.
  if(_isModuleDeadlineInWeek(d)) score += 3;
  if(diff <= 86400) score += 4;
  else if(diff <= 3*86400) score += 2;
  return score;
}

function _renderDeadlineSmartPanels() {
  var planner = document.getElementById('dash-planner-panel');
  if(planner) planner.remove();
}

function _ensureDeadlineInsightsUi() {
  var mainCol = document.querySelector('#page-dashboard .dash-column-main');
  if(mainCol && !document.getElementById('dash-planner-panel')) {
    mainCol.insertAdjacentHTML('afterbegin',
      '<div class="dash-panel" id="dash-planner-panel">' +
        '<div class="dash-panel-head"><div><div class="dash-panel-title">Планувальник навантаження</div><div class="dash-panel-sub">Те, за що варто братися просто зараз</div></div></div>' +
        '<div id="dash-planner-body"></div>' +
      '</div>' +
      '<div class="dash-panel dash-smart-split">' +
        '<div class="smart-split-card"><div class="dash-panel-head"><div><div class="dash-panel-title">Модульний тиждень</div><div class="dash-panel-sub">Окремий режим для пікових навчальних тижнів</div></div></div><div id="dash-module-body"></div></div>' +
        '<div class="smart-split-card"><div class="dash-panel-head"><div><div class="dash-panel-title">Анти-завал</div><div class="dash-panel-sub">Попередження про перегруз у найближчі дні</div></div></div><div id="dash-overload-body"></div></div>' +
      '</div>');
  }
}

function deleteDl(id, e) {
  if(e) e.stopPropagation();
  if(!confirm('Приховати цей дедлайн?')) return;
  const sid = String(id);
  if(!_dlDeleted.includes(sid)) _dlDeleted.push(sid);
  // ✅ scheduleRender instead of 4 calls
  scheduleRender();
  _saveUserSettings();
}

// ── CALENDAR NOTES ──
function getCalNotes(ds) {
  const val = _calNotes[ds];
  if(!val) return [];
  if(typeof val === 'string') return val ? [{ id: 'legacy', text: val, time: '' }] : [];
  if(Array.isArray(val)) return val;
  return [];
}

function getCalNote(ds) {
  const ns = getCalNotes(ds);
  return ns.length ? ns[0].text : '';
}

function _renderCalNotesList(ds) {
  const container = document.getElementById('cal-notes-list-existing');
  if(!container) return;
  const notes = getCalNotes(ds);
  if(!notes.length) { container.innerHTML = ''; return; }
  container.innerHTML = '<div style="font-size:11px;font-weight:700;color:var(--text2);letter-spacing:.5px;text-transform:uppercase;margin-bottom:8px;">Нотатки цього дня</div>' +
    notes.map(n => {
      const timeLabel = n.time ? n.time : '—';
      const preview = n.text.length > 60 ? n.text.slice(0,60)+'…' : n.text;
      return '<div class="cal-note-item" onclick="editCalNote(\''+escJs(ds)+'\',\''+escJs(n.id)+'\',event)">' +
        '<div class="cal-note-item-time">'+escHtml(timeLabel)+'</div>' +
        '<div class="cal-note-item-text">'+escHtml(preview)+'</div>' +
        '<button class="cal-note-item-del" onclick="event.stopPropagation();_deleteCalNoteById(\''+escJs(ds)+'\',\''+escJs(n.id)+'\')" title="Видалити"><i class=ic-trash-2></i></button>' +
        '</div>';
    }).join('');
}

function newCalNote() {
  window._calNoteEditId = null;
  document.getElementById('cal-note-inp').value = '';
  document.getElementById('cal-note-time').value = '';
  document.getElementById('cal-note-del').style.display = 'none';
  document.getElementById('cal-note-new-btn').style.display = 'none';
  document.getElementById('cal-note-form-label').textContent = 'Нова нотатка';
  document.getElementById('cal-note-inp').focus();
}

function editCalNote(ds, noteId, e) {
  if(e) e.stopPropagation();
  const notes = getCalNotes(ds);
  const note = notes.find(n => n.id === noteId);
  if(!note) return;
  window._calNoteEditId = noteId;
  document.getElementById('cal-note-inp').value = note.text;
  document.getElementById('cal-note-time').value = note.time || '';
  document.getElementById('cal-note-del').style.display = '';
  document.getElementById('cal-note-new-btn').style.display = '';
  document.getElementById('cal-note-form-label').textContent = 'Редагувати нотатку';
}

function saveCalNote() {
  const txt = document.getElementById('cal-note-inp').value.trim();
  const time = document.getElementById('cal-note-time').value || '';
  const ds = window._calNoteDate;
  if(!txt) { closeCalNoteModal(); return; }

  let notes = getCalNotes(ds).filter(n => n.id !== 'legacy');
  if(typeof _calNotes[ds] === 'string') {
    const oldText = _calNotes[ds];
    if(oldText) notes = [{ id: 'n'+Date.now()+'a', text: oldText, time: '' }, ...notes];
  }

  const editId = window._calNoteEditId;
  if(editId && editId !== 'legacy') {
    const idx = notes.findIndex(n => n.id === editId);
    if(idx >= 0) notes[idx] = { ...notes[idx], text: txt, time };
    else notes.push({ id: 'n'+Date.now()+Math.random().toString(36).slice(2), text: txt, time });
  } else {
    notes.push({ id: 'n'+Date.now()+Math.random().toString(36).slice(2), text: txt, time });
  }

  notes.sort((a, b) => {
    const ta = a.time || '23:59', tb = b.time || '23:59';
    return ta.localeCompare(tb);
  });

  _calNotes[ds] = notes;
  closeCalNoteModal();
  renderCalendar();
  _renderCalNotesInDeadlines();
  _saveUserSettings();
}

function _deleteCalNoteById(ds, noteId) {
  let notes = getCalNotes(ds);
  notes = notes.filter(n => n.id !== noteId);
  if(notes.length === 0) delete _calNotes[ds];
  else _calNotes[ds] = notes;
  _renderCalNotesList(ds);
  renderCalendar();
  _renderCalNotesInDeadlines();
  _saveUserSettings();
  if(window._calNoteEditId === noteId) newCalNote();
}

function deleteCalNote() {
  const ds = window._calNoteDate;
  const editId = window._calNoteEditId;
  if(editId) {
    _deleteCalNoteById(ds, editId);
  } else {
    delete _calNotes[ds];
    closeCalNoteModal();
    renderCalendar();
    _renderCalNotesInDeadlines();
    _saveUserSettings();
  }
}

function openCalNoteModal(ds, e, noteId) {
  if(e) e.stopPropagation();
  window._calNoteDate = ds;
  window._calNoteEditId = null;
  const d = new Date(ds+'T12:00:00');
  document.getElementById('cal-note-date-lbl').textContent = d.toLocaleDateString('uk-UA',{weekday:'long',day:'numeric',month:'long'});

  _renderCalNotesList(ds);

  if(noteId) {
    editCalNote(ds, noteId, null);
    document.getElementById('cal-note-new-btn').style.display = '';
  } else {
    document.getElementById('cal-note-inp').value = '';
    document.getElementById('cal-note-time').value = '';
    document.getElementById('cal-note-del').style.display = 'none';
    document.getElementById('cal-note-new-btn').style.display = 'none';
    document.getElementById('cal-note-form-label').textContent = 'Нова нотатка';
  }

  const modal = document.getElementById('cal-note-modal');
  modal.style.display = 'flex';
  setTimeout(()=>document.getElementById('cal-note-inp').focus(),50);
}

function closeCalNoteModal() { document.getElementById('cal-note-modal').style.display='none'; }
document.addEventListener('keydown', e=>{
  if(e.key==='Escape') closeCalNoteModal();
  if(e.key==='Enter'&&e.ctrlKey&&document.getElementById('cal-note-modal').style.display!=='none') saveCalNote();
});

function _renderCalNotesInDeadlines() {
  const today = new Date(); today.setHours(0,0,0,0);
  const now = new Date();

  const allNoteRows = [];
  Object.entries(_calNotes).forEach(([ds, val]) => {
    const notes = getCalNotes(ds);
    notes.forEach(n => { allNoteRows.push({ ds, note: n }); });
  });
  allNoteRows.sort((a, b) => {
    const ta = a.ds + 'T' + (a.note.time || '23:59');
    const tb = b.ds + 'T' + (b.note.time || '23:59');
    return ta.localeCompare(tb);
  });

  const fVal = (document.getElementById('dl-f')||{value:'active'}).value;
  const dlList = document.getElementById('dl-list');
  if(dlList) {
    let noteBlock = document.getElementById('cal-notes-in-dl');
    if(!noteBlock) {
      noteBlock = document.createElement('div');
      noteBlock.id = 'cal-notes-in-dl';
      dlList.parentNode.insertBefore(noteBlock, dlList);
    }
    const filteredForDl = allNoteRows.filter(({ds, note}) => {
      const fullDt = new Date(ds + 'T' + (note.time || '23:59'));
      const isPast = fullDt <= now;
      if(fVal === 'active') return !isPast;
      if(fVal === 'past') return isPast;
      return true;
    });
    noteBlock.innerHTML = filteredForDl.length ? _buildNoteRows(filteredForDl, today, now) : '';
  }

  const dashDl = document.getElementById('dash-dl');
  if(dashDl) {
    let dashNotes = document.getElementById('cal-notes-in-dash');
    if(!dashNotes) {
      dashNotes = document.createElement('div');
      dashNotes.id = 'cal-notes-in-dash';
      dashDl.parentNode.insertBefore(dashNotes, dashDl);
    }
    dashNotes.remove();
  }
}

function _buildNoteRows(noteRows, today, now) {
  const rows = noteRows.map(({ds, note}) => {
    const fullDt = new Date(ds + 'T' + (note.time || '23:59'));
    const isPast = fullDt <= now;
    const diffSec = (fullDt - now) / 1000;
    const isUrgent = !isPast && diffSec < _dlUrgentH * 3600;
    const isWarn   = !isPast && !isUrgent && diffSec < _dlWarnD * 86400;
    const d = new Date(ds+'T12:00:00');
    const isToday = d.toDateString()===today.toDateString();
    const isTomorrow = d.toDateString()===new Date(today.getTime()+86400000).toDateString();
    const label = isToday ? '<span class="tag r">Сьогодні</span>' :
                  isTomorrow ? '<span class="tag y">Завтра</span>' :
                  isPast ? '<span class="tag" style="background:var(--bg3);color:var(--text2);">Минуло</span>' : '';
    const dateStr = d.toLocaleDateString('uk-UA',{day:'numeric',month:'short'});
    const preview = note.text.length > 70 ? note.text.slice(0,70)+'…' : note.text;
    const dotStyle = isPast || isUrgent
      ? 'background:var(--accent2);box-shadow:0 0 7px rgba(224,80,80,.65);'
      : isWarn
        ? 'background:var(--warning);box-shadow:0 0 5px rgba(240,160,48,.4);'
        : 'background:var(--success);';
    const timeColor = isPast ? 'var(--text2)' : isUrgent ? 'var(--accent2)' : isWarn ? 'var(--warning)' : isToday ? 'var(--accent)' : 'var(--text2)';
    const timeEl = note.time ? `<div class="dl-date" style="color:${timeColor};font-weight:700;font-size:11px;">${escHtml(note.time)}</div>` : '';
    return `<div class="dl-item" onclick="openCalNoteModal('${escJs(ds)}',event,'${escJs(note.id)}')" style="${isPast?'opacity:.5':''}">
      <div class="dl-dot" style="${dotStyle}flex-shrink:0;"></div>
      <div class="dl-info">
        <div class="dl-name"><i class=ic-pencil></i> ${escHtml(preview)}</div>
        <div class="dl-course">Нотатка в календарі</div>
      </div>
      <div class="dl-right">
        ${timeEl}
        <div class="dl-date">${dateStr}</div>
        ${label}
      </div>
    </div>`;
  }).join('');
  if(!rows.trim()) return '';
  return `<div style="font-size:11px;font-weight:700;color:var(--text2);letter-spacing:.5px;text-transform:uppercase;margin-bottom:6px;">Нотатки з календаря</div>
    <div class="dl-list" style="margin-bottom:8px;">${rows}</div>
    <div style="height:1px;background:var(--border);margin-bottom:12px;"></div>`;
}

function dlDot(d) {
  if(d.past) return 'dot-u';
  const diff = d.due - Date.now()/1000;
  if(diff < _dlUrgentH*3600) return 'dot-u';
  if(diff < _dlWarnD*86400)  return 'dot-s';
  return 'dot-o';
}
function dlDateCls(d) {
  if(d.past) return 'u';
  const diff = d.due - Date.now()/1000;
  if(diff < _dlUrgentH*3600) return 'u';
  if(diff < _dlWarnD*86400)  return 's';
  return '';
}
function fmtDate(ts) { return new Date(ts*1000).toLocaleDateString('uk-UA',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}); }

function applyDlFilter() {
  const q=(document.getElementById('dl-q')||{value:''}).value.toLowerCase();
  const f=(document.getElementById('dl-f')||{value:'active'}).value;
  const now = Date.now()/1000;
  let list=allDl.filter(d=>!_dlDeleted.includes(String(d.id)));
  list=list.filter(d=>!q||d.name.toLowerCase().includes(q)||d.course.toLowerCase().includes(q));
  if(f==='active') list=list.filter(d=>d.due > now && d.submitted !== 'submitted');
  else if(f==='urgent') list=list.filter(d=>d.due > now && (d.due-now)<_dlUrgentH*3600);
  else if(f==='past') list=list.filter(d=>d.due <= now);
  list = list.map(d => ({ ...d, past: d.due <= now }));
  renderDl(list, document.getElementById('dl-list'));
  _renderCalNotesInDeadlines();
}

function renderDl(list, el) {
  if(!list.length){el.innerHTML='<div class="empty"><div class="emo"><i class=ic-circle-check></i></div><p>Дедлайнів не знайдено</p></div>';return;}
  const now = Date.now()/1000;
  el.innerHTML='<div class="dl-list">'+list.map(d=>{
    const dc=dlDot(d), dtc=dlDateCls(d);
    const hasUrl=d.url&&d.url!=='#';
    const diff = d.due - now;
    let tag = '';
    if(d.submitted==='submitted') tag='<span class="tag g">Здано</span>';
    else if(d.submitted==='draft') tag='<span class="tag y">Чернетка</span>';
    else if(d.past||d.due<=now) tag='<span class="tag r">Минув</span>';
    else if(diff < _dlUrgentH*3600) tag='<span class="tag r">Термін!</span>';
    else if(diff < 86400*2) { const dueD=new Date(d.due*1000); const todD=new Date(); const isTomorrow=dueD.getDate()===todD.getDate()+1&&dueD.getMonth()===todD.getMonth()&&dueD.getFullYear()===todD.getFullYear(); if(isTomorrow) tag='<span class="tag y">Завтра</span>'; }
    return '<div class="dl-item'+(hasUrl?' click':'')+'"'+
      (hasUrl?' onclick="openSafeUrl(this.dataset.url)" data-url="'+escHtml(d.url)+'"':'')+(d.past||d.due<=now?' style="opacity:.6"':'')+'>'+
      '<div class="dl-dot '+dc+'"></div>'+
      '<div class="dl-info"><div class="dl-name">'+escHtml(d.name)+(hasUrl?' <span style="opacity:.35;font-size:11px"><i class=ic-arrow-up-right></i></span>':'')+'</div>'+
      '<div class="dl-course">'+escHtml(d.course)+(smartTags ? ' <span class="dl-smart-tags">'+smartTags+'</span>' : '')+'</div></div>'+
      '<div class="dl-right">'+
        '<div class="dl-date '+dtc+'">'+fmtDate(d.due)+'</div>'+
        tag+
        '<button onclick="event.stopPropagation();deleteDl(this.dataset.dlid,event)" data-dlid="'+escHtml(String(d.id))+'" title="Приховати" style="background:none;border:none;color:var(--text2);font-size:12px;cursor:pointer;opacity:.4;padding:2px 4px;border-radius:4px;transition:opacity .15s;margin-top:2px;" onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=.4">✕</button>'+
      '</div></div>';
  }).join('')+'</div>';
}

function renderDashDl() {
  const el=document.getElementById('dash-dl');
  const elHome=document.getElementById('dash-dl-home');
  const dlDel=typeof _dlDeleted!=='undefined'?_dlDeleted:[];
  const now = Date.now()/1000;
  const top=allDl.filter(d=>{
    if(dlDel.includes(String(d.id))) return false;
    if(d.submitted==='submitted') return false;
    if(d._noDeadline) {
      const ov = _dlOverrides[String(d.id)];
      return ov && ov.due && ov.due > now;
    }
    const eff = (typeof getEffectiveDue === 'function') ? getEffectiveDue(d) : d.due;
    return eff && eff > now;
  }).map(d => {
    const eff = (typeof getEffectiveDue === 'function') ? getEffectiveDue(d) : d.due;
    return { ...d, due: eff, past: false };
  }).concat(_getCalendarDeadlineItems())
    .sort((a,b)=>a.due-b.due).slice(0,5);
  if(!top.length && elHome) {
    var emptyHtmlHome = '<div class="empty"><div class="emo"><i class=ic-circle-check></i></div><p>Немає активних дедлайнів!</p></div>';
    if(el) el.innerHTML = emptyHtmlHome;
    elHome.innerHTML = emptyHtmlHome;
    return;
  }
  if(!top.length){el.innerHTML='<div class="empty"><div class="emo"><i class=ic-circle-check></i></div><p>Немає активних дедлайнів!</p></div>';return;}
  if(el) renderDl(top,el);
  if(elHome) renderDl(top,elHome);
}

// ── GRADES ──
var _grSubjects  = [];
var _grLoading   = false;
var _grLoaded    = false;
var _grModFilter = 0;    // 0=all, 1=mod1, 2=mod2
var _grGrCtx     = null;
var _grDeletedIds= {};   // {subjId: Set of deleted moodle item ids}
var _grSelectMode  = false;
var _grSelectedIds = new Set();
var _grRatingExtra = 0;  // Rгнд input: sum of points for scientific/social/sport activity (0-100 scale, formula caps result at 9)
var _grExtraItems = [];  // manually entered items not synced from Moodle: курсові проекти, практика тощо. {id,name,grade,type}

// ── storage ──
function _grKey(){ return 'sh_gr5_'+(userData.userid||'x'); }
// Коли таблицю востаннє змінювали (будь-де) і журнал UniHub якого моменту
// в неї вже влито. За першим пристрої вирішують, у кого новіше; за другим —
// чи треба вливати журнал ще раз (інакше пристрої пересилали б одне одному
// ту саму таблицю без кінця).
var _grBookAt = 0;
var _grBookUhAt = 0;
// Версія правил вливання. Таблицю, складену за старими правилами,
// вливаємо з журналу наново, не чекаючи наступної синхронізації.
var GR_MERGE_V = 2;

function _grBookPayload(){
  var deletedArr={};
  Object.keys(_grDeletedIds).forEach(function(k){deletedArr[k]=[..._grDeletedIds[k]];});
  return {subjects:_grSubjects,deletedIds:deletedArr,ratingExtra:_grRatingExtra,extraItems:_grExtraItems,updatedAt:_grBookAt,uhAt:_grBookUhAt,uhV:GR_MERGE_V};
}
function _grBookApply(d){
  _grSubjects=Array.isArray(d.subjects)?d.subjects:[];
  var di=d.deletedIds||{};
  _grDeletedIds={};
  Object.keys(di).forEach(function(k){_grDeletedIds[k]=new Set(di[k]);});
  _grRatingExtra=parseFloat(d.ratingExtra)||0;
  _grExtraItems=Array.isArray(d.extraItems)?d.extraItems:[];
  _grBookAt=+d.updatedAt||0;
  _grBookUhAt=d.uhV===GR_MERGE_V?(+d.uhAt||0):0;
}

function _grLocalSave(){
  try{ localStorage.setItem(_grKey(), JSON.stringify(_grBookPayload())); }catch(e){}
}
function _grLocalLoad(){
  try{
    var raw=localStorage.getItem(_grKey());
    if(!raw) return;
    var d=JSON.parse(raw);
    if(Array.isArray(d)){
      // Old format - migrate
      _grSubjects=d;
      _grLoaded=(_grSubjects.length>0);
      return;
    }
    if(Array.isArray(d.subjects)){
      _grBookApply(d);
      _grLoaded=(_grSubjects.length>0);
    }
  }catch(e){}
}
// Оцінки зберігаються в unihubPrivate/{id}, який читає лише власник.
// Раніше вони лежали в users/{id}, а цей документ за правилами може
// читати будь-хто з тих, хто увійшов, — тобто оцінки кожного були видні
// всім. Тепер, з офіційним журналом UniHub, це тим паче неприпустимо.
// Старе поле стираємо лише після того, як нове місце успішно записане,
// щоб не втратити оцінки, поки нові правила ще не опубліковані.
async function _grFireSave(){
  _grBookAt=Date.now();
  _grLocalSave();
  if(!window._db||!userData.userid) return;
  const {doc,setDoc}=window._fb;
  var uid=String(userData.userid);
  try{
    await setDoc(doc(window._db,'unihubPrivate',uid),{gradebook:_grBookPayload()},{merge:true});
  }catch(e){
    // У загальнодоступний users/{id} оцінки більше не пишемо — лишаються
    // на цьому пристрої, і про це треба сказати, а не мовчати.
    _unihubSyncError(e);
    return;
  }
  var flag='sh_gr_moved_'+uid;
  if(localStorage.getItem(flag)) return;
  try{
    await setDoc(doc(window._db,'users',uid),{grades:null},{merge:true});
    localStorage.setItem(flag,'1');
  }catch(e){ console.warn('[grades] не вдалося стерти старі оцінки з users:',e&&e.code||e); }
}
async function _grFireLoad(){
  _grLocalLoad(); // show cached instantly while Firebase loads
  if(!window._db||!userData.userid) return;
  try{
    const {doc,getDoc}=window._fb;
    var uid=String(userData.userid);
    var d=null;
    try{
      const own=await getDoc(doc(window._db,'unihubPrivate',uid));
      if(own.exists()&&own.data().gradebook&&Array.isArray(own.data().gradebook.subjects)) d=own.data().gradebook;
    }catch(e){ console.warn('[grades] особистий документ недоступний:',e&&e.code||e); }
    if(!d){
      // Ще не переїхали: читаємо зі старого місця, а збереження вже
      // запише в нове.
      const snap=await getDoc(doc(window._db,'users',uid));
      if(snap.exists()&&snap.data().grades&&Array.isArray(snap.data().grades.subjects)) d=snap.data().grades;
    }
    // Беремо з бази, лише якщо там новіше: інакше свіжа правка на цьому
    // пристрої, ще не долетіла до бази, затерлася б старою копією.
    if(d && ((+d.updatedAt||0) > _grBookAt || !_grSubjects.length)){
      _grBookApply(d);
      _grLoaded=true;
      _grLocalSave();
    }
  }catch(e){ console.warn('grades load err:',e); }
}

// ── helpers ──
function _grIsAttend(n){ return /відвідув|attendance|присутн/i.test(n||''); }
function _grIsMod(n){ return /модул|мкр|підсумков|залік|іспит|exam|final|semest/i.test(n||''); }
function _grStrip(s){ return (s||'').replace(/<[^>]*>/g,'').replace(/&[a-z#0-9]+;/gi,'').trim(); }
function _grDetMod(n){
  if(/модул[ьь]?\s*1|module\s*1|мкр\s*1|перш/i.test(n)) return 1;
  if(/модул[ьь]?\s*2|module\s*2|мкр\s*2|друг/i.test(n)) return 2;
  return 1;
}
function _grSumF(arr){ return arr.reduce(function(s,g){return s+(parseFloat(g.grade)||0);},0); }
function _grMaxF(arr){ return arr.reduce(function(s,g){return s+(parseFloat(g.max)||0);},0); }
function _grColor(s,x){
  if(!x) return 'var(--text2)';
  var p=s/x*100;
  if(p>=90) return 'var(--gr-a)';
  if(p>=82) return 'var(--gr-b)';
  if(p>=75) return 'var(--gr-c)';
  if(p>=60) return 'var(--gr-d)';
  return 'var(--gr-f)';
}
function _grFmt(s,x){ return x ? Math.round(s)+'/'+Math.round(x) : Math.round(s); }
function _grFind(id){ return _grSubjects.find(function(s){return s.id===id;}); }
function _grModuleFinals(subj){
  if(!subj._moduleFinals || typeof subj._moduleFinals!=='object') subj._moduleFinals={};
  return subj._moduleFinals;
}
function _grManualModuleFinal(subj,mod){
  var finals=subj&&subj._moduleFinals;
  return !!(finals&&finals[String(mod)]!=null);
}
function _grModuleFinal(subj,mod,autoValue){
  var finals=subj&&subj._moduleFinals;
  var key=String(mod);
  return finals&&finals[key]!=null ? Math.round(parseFloat(finals[key])||0) : autoValue;
}
function _grCurrentFinals(subj){
  if(!subj._currentFinals || typeof subj._currentFinals!=='object') subj._currentFinals={};
  return subj._currentFinals;
}
function _grManualCurrentFinal(subj,mod){
  var finals=subj&&subj._currentFinals;
  return !!(finals&&finals[String(mod)]!=null);
}
function _grCurrentFinal(subj,mod,autoValue){
  var finals=subj&&subj._currentFinals;
  var key=String(mod);
  var saved=finals&&finals[key];
  if(saved!=null&&typeof saved==='object') return Math.round(parseFloat(saved.grade)||0);
  return saved!=null ? Math.round(parseFloat(saved)||0) : autoValue;
}
function _grCurrentMax(subj,mod,autoValue){
  var finals=subj&&subj._currentFinals;
  var key=String(mod);
  var saved=finals&&finals[key];
  if(saved!=null&&typeof saved==='object'&&saved.max!=null) return Math.round(parseFloat(saved.max)||0);
  return autoValue;
}

// ── Оцінки з UniHub ──
// Журнал UniHub — офіційне джерело, тож його числа стають «авто», а все,
// що змінив сам студент, — «вручну» і переживає наступну синхронізацію.
// Правила рахунку — як в UniHub: поточні обрізаються на 60, МК до 40,
// модуль до 100, підсумок семестру — середнє двох модулів, де ще не
// розпочатий модуль рахується нулем. Саме тому зараз там 47, а не 94.
function _grIsUh(subj){ return !!(subj && subj._unihub); }
function _grUhId(name){ return 'uh_' + _zoomNorm(name).replace(/[^0-9a-zа-яіїєґ]+/g, '_').slice(0, 60); }
// Курсова в журналі стоїть окремим рядком з тією ж назвою, що й предмет.
function _grIsWork(control){ return /курсов/i.test(String(control || '')); }
function _grNum(v){ var n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isNaN(n) ? null : n; }

function _grCurAuto(subj, curItems){
  if(!curItems.length) return null;
  var sum = Math.round(_grSumF(curItems));
  return _grIsUh(subj) ? Math.min(60, sum) : sum;
}
function _grCurMaxAuto(subj, curItems){
  return _grIsUh(subj) ? 60 : Math.round(_grMaxF(curItems));
}
function _grFinalAuto(subj, m1Final, m2Final){
  if(_grIsUh(subj)) {
    // Поки студент не міняв модулів сам, підсумок — той, що у відомості:
    // там уже враховано екзамен, а в курсової модулів узагалі немає.
    var u = subj._unihub;
    if(u.final != null && (u.exam != null || !_grModulesTouched(subj))) return Math.round(u.final);
    if(m1Final == null && m2Final == null) return null;
    return Math.round(((m1Final || 0) + (m2Final || 0)) / 2);
  }
  var a = (m1Final != null && m2Final != null) ? (m1Final + m2Final) / 2 : (m1Final != null ? m1Final : m2Final);
  return a != null ? Math.round(a) : null;
}

function _grModulesTouched(subj){
  return Object.keys(subj._moduleFinals || {}).length > 0 ||
    Object.keys(subj._currentFinals || {}).length > 0 ||
    !!(_grDeletedIds[subj.id] && _grDeletedIds[subj.id].size) ||
    (subj.items || []).some(function(i){ return i._edited || !i._unihub; });
}

// Чи є в предметі хоч щось, що студент змінив сам: тоді офіційне число
// UniHub для порівняння вже може не збігатися з нашим, і це нормально.
function _grUserTouched(subj){
  return subj._finalGrade != null ||
    Object.keys(subj._moduleFinals || {}).length > 0 ||
    Object.keys(subj._currentFinals || {}).length > 0 ||
    (subj.items || []).some(function(i){ return i._edited || !i._unihub; });
}

// Біля підсумку — ECTS з UniHub, а якщо студент щось змінив і наше число
// розійшлося з офіційним, — ще й офіційне: щоб було видно, де його
// власний прогноз, а де те, що стоїть у відомості.
function _grUhFinalNote(subj, finalGrade, unfinished){
  if(!_grIsUh(subj)) return '';
  var u = subj._unihub;
  var differs = u.final != null && finalGrade != null && Math.round(u.final) !== Math.round(finalGrade);
  // ECTS належить офіційному числу; коли наше інше — показуємо обидва разом.
  var text = differs ? 'у UniHub ' + u.final + (u.ects ? ' ' + u.ects : '') : (u.ects || '');
  // Сама буква — кольором, як у журналі UniHub.
  var hue = !unfinished && !differs && /^(A|B|C|D|E|FX|F)$/.test(text) ? {A:'a',B:'b',C:'c',D:'d',E:'d'}[text] || 'f' : '';
  return text ? ' <span class="gr-uh-note"' + (hue ? ' style="color:var(--gr-' + hue + ')"' : '') + '>' + escHtml(text) + '</span>' : '';
}

// Коли журнал UniHub є, предмети з Moodle ховаємо: це той самий предмет
// під іншою назвою, і в списку він стояв би двічі. Нічого не видаляємо —
// без даних UniHub усе повертається як було.
function _grVisibleSubjects(){
  var hasUh = !!(_unihubData && _unihubData.grades && _unihubData.grades.items.length);
  return _grSubjects.filter(function(s){ return !(hasUh && s._moodle && !_grIsUh(s)); });
}

function _grApplyUnihub(){
  var g = _unihubData && _unihubData.grades;
  if(!g || !g.items.length) return false;
  var order = [];
  g.items.forEach(function(x){
    if(!x.subject) return;
    var work = _grIsWork(x.control);
    var base = _grUhId(x.subject) + (work ? '_kr' : ''), sid = base;
    for(var n = 2; order.indexOf(sid) !== -1; n++) sid = base + '_' + n;
    order.push(sid);
    var title = x.subject + (work ? ' (' + String(x.control).toLowerCase() + ')' : '');
    var subj = _grFind(sid);
    if(!subj){ subj = { id: sid, name: title, items: [] }; _grSubjects.push(subj); }
    var fm = String(x.final || '').match(/^(\d+(?:[.,]\d+)?)\s*(.*)$/);
    subj._unihub = {
      teachers: x.teachers, control: x.control, status: x.status,
      work: work, exam: _grNum(x.exam),
      final: fm ? _grNum(fm[1]) : null, ects: fm ? fm[2].trim() : (x.final || ''),
      at: g.at
    };
    if(!subj._nameEdited) subj.name = title;
    if(subj.examType == null){
      var c = _zoomNorm(x.control);
      // Курсова за правилами рейтингу рахується разом з екзаменами.
      if(work || /екзамен/.test(c)) subj.examType = 'exam';
      else if(/залік/.test(c)) subj.examType = 'zalik';
    }
    var deleted = _grDeletedIds[sid] || new Set();
    // Старі записи UniHub, яких студент не чіпав, замінюємо свіжими.
    // Відредаговані й додані вручну лишаються як є.
    subj.items = (subj.items || []).filter(function(it){ return !(it._unihub && !it._edited); });
    var have = {};
    subj.items.forEach(function(it){ have[it.id] = 1; });
    [1, 2].forEach(function(mod){
      var m = mod === 1 ? x.m1 : x.m2;
      if(!m) return;
      (m.marks || []).forEach(function(v, i){
        var id = 'uh' + mod + '_c' + i, n = _grNum(v);
        if(n == null || have[id] || deleted.has(id)) return;
        subj.items.push({ id: id, name: 'Поточна ' + (i + 1), grade: n, max: 0, mod: mod, isMod: false, _unihub: true });
      });
      var mk = _grNum(m.mk), mid = 'uh' + mod + '_mk';
      if(mk != null && !have[mid] && !deleted.has(mid)) {
        subj.items.push({ id: mid, name: 'МК ' + mod, grade: mk, max: 40, mod: mod, isMod: true, _unihub: true });
      }
    });
    // Порядок усередині модуля — як у журналі: поточні, потім МК.
    var rank = function(it){
      var m = String(it.id).match(/^uh(\d)_(c(\d+)|mk)$/);
      var base = (it.mod || 1) * 1000 + (it.isMod ? 500 : 0);
      return base + (m ? (m[3] != null ? +m[3] : 0) : 300);
    };
    subj.items.sort(function(a, b){ return rank(a) - rank(b); });
  });
  // Предмети, яких у журналі більше немає (скажімо, почався новий
  // семестр), прибираємо — якщо студент у них нічого не міняв.
  _grSubjects = _grSubjects.filter(function(s){
    if(!_grIsUh(s) || order.indexOf(s.id) !== -1) return true;
    return _grUserTouched(s);
  });
  // Порядок предметів — як у журналі UniHub; власні — після.
  _grSubjects.sort(function(a, b){
    var ia = order.indexOf(a.id), ib = order.indexOf(b.id);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });
  _grLoaded = true;
  // Запам'ятовуємо, який журнал уже влито: інші пристрої за цією міткою
  // зрозуміють, що вливати його вдруге не треба.
  _grBookUhAt = g.at || Date.now();
  return true;
}

// Same "підсумкова оцінка" logic used in the grade card header — kept as a standalone
// helper so the rating calculator shows exactly the same number the user sees per subject.
function _grComputeFinal(subj){
  var all=subj.items||[];
  var m1=all.filter(function(i){return i.mod===1;});
  var m2=all.filter(function(i){return i.mod===2;});
  var m1CurItems=m1.filter(function(i){return !i.isMod;});
  var m2CurItems=m2.filter(function(i){return !i.isMod;});
  var m1ModItems=m1.filter(function(i){return i.isMod;});
  var m2ModItems=m2.filter(function(i){return i.isMod;});
  var m1CurFinal=_grCurrentFinal(subj,1,_grCurAuto(subj,m1CurItems));
  var m2CurFinal=_grCurrentFinal(subj,2,_grCurAuto(subj,m2CurItems));
  var m1Auto=(m1.length||m1CurFinal!=null)?Math.round((m1CurFinal||0)+_grSumF(m1ModItems)):null;
  var m2Auto=(m2.length||m2CurFinal!=null)?Math.round((m2CurFinal||0)+_grSumF(m2ModItems)):null;
  var m1Final=_grModuleFinal(subj,1,m1Auto);
  var m2Final=_grModuleFinal(subj,2,m2Auto);
  var autoFinal=_grFinalAuto(subj,m1Final,m2Final);
  var finalGrade=subj._finalGrade!=null?subj._finalGrade:autoFinal;
  return finalGrade;
}

// ── RATING CALCULATOR (Rc = Rекр + Rз + Rгнд, за офіційною методикою УкрДУЗТ) ──
function _grExamType(subj){ return subj.examType||null; }
function grSetExamType(sid,type){
  var subj=_grFind(sid); if(!subj) return;
  if(subj.examType===type) delete subj.examType;
  else subj.examType=type;
  _grFireSave();
  renderGradesTable();
}
function grSetRatingExtra(val){
  var n=parseFloat(val);
  _grRatingExtra=isNaN(n)?0:Math.max(0,n);
  _grFireSave();
  // Лише підсумок: якщо перемалювати все вікно, поле, у яке саме вводять,
  // зникає разом із курсором, а на телефоні ще й ховається клавіатура.
  var sum=document.getElementById('rc-summary');
  if(sum) sum.innerHTML=_ratingSummaryHtml();
}
function grAddExtraItem(){
  var nameEl=document.getElementById('gr-extra-name');
  var gradeEl=document.getElementById('gr-extra-grade');
  var typeEl=document.getElementById('gr-extra-type');
  if(!nameEl||!gradeEl||!typeEl) return;
  var name=nameEl.value.trim();
  var grade=parseFloat(gradeEl.value);
  if(!name){ alert('Вкажіть назву (курсовий проект, практика тощо)'); return; }
  if(isNaN(grade)||grade<0||grade>100){ alert('Оцінка має бути від 0 до 100'); return; }
  _grExtraItems.push({id:'x_'+Date.now(),name:name,grade:Math.round(grade),type:typeEl.value});
  nameEl.value=''; gradeEl.value='';
  _grFireSave();
  renderRatingCalc();
}
function grDeleteExtraItem(id){
  _grExtraItems=_grExtraItems.filter(function(it){return it.id!==id;});
  _grFireSave();
  renderRatingCalc();
}
function _calcRating(){
  var exam=[],zalik=[];
  _grVisibleSubjects().forEach(function(subj){
    var type=_grExamType(subj);
    if(type!=='exam'&&type!=='zalik') return;
    var fg=_grComputeFinal(subj);
    if(fg==null) return;
    (type==='exam'?exam:zalik).push(fg);
  });
  (_grExtraItems||[]).forEach(function(it){
    var g=parseFloat(it.grade);
    if(isNaN(g)) return;
    (it.type==='exam'?exam:zalik).push(g);
  });
  var Rekr = exam.length ? 0.81*(exam.reduce(function(a,b){return a+b;},0)/exam.length) : 0;
  var Rz = zalik.length ? 0.1*(zalik.reduce(function(a,b){return a+b;},0)/zalik.length) : 0;
  var Rgnd = Math.min(9, 0.09*(_grRatingExtra||0));
  var Rc = Rekr+Rz+Rgnd;
  var minExam = exam.length ? Math.min.apply(null,exam) : null;
  var minZalik = zalik.length ? Math.min.apply(null,zalik) : null;
  var eligibleForBoost = (Rekr+Rz)>=82 && minExam!=null && minExam>=90 && (minZalik==null||minZalik>=75);
  return {Rekr:Rekr,Rz:Rz,Rgnd:Rgnd,Rc:Rc,examCount:exam.length,zalikCount:zalik.length,eligibleForBoost:eligibleForBoost};
}
function openRatingCalc(){
  var m=document.getElementById('rating-calc-modal');
  if(!m) return;
  m.style.display='flex';
  renderRatingCalc();
}
function closeRatingCalc(){
  var m=document.getElementById('rating-calc-modal');
  if(m) m.style.display='none';
}
function _ratingSummaryHtml(){
  var r=_calcRating();
  var untyped=_grVisibleSubjects().filter(function(s){return !_grExamType(s);});
  var statCard=function(label,value,sub){
    return '<div style="flex:1;min-width:120px;background:var(--bg3);border-radius:12px;padding:10px 12px;">'+
      '<div style="font-size:11px;color:var(--text2);margin-bottom:2px;">'+label+'</div>'+
      '<div style="font-size:18px;font-weight:800;">'+value+'</div>'+
      (sub?'<div style="font-size:11px;color:var(--text2);margin-top:1px;">'+sub+'</div>':'')+
    '</div>';
  };
  return '<div style="text-align:center;padding:6px 0 16px;">'+
      '<div style="font-size:11px;color:var(--text2);text-transform:uppercase;letter-spacing:.06em;margin-bottom:4px;">Загальний рейтинговий бал</div>'+
      '<div style="font-size:42px;font-weight:800;line-height:1;color:'+_grColor(r.Rc,100)+';">'+r.Rc.toFixed(2)+'</div>'+
    '</div>'+
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">'+
      statCard('Rекр · екзамени',r.Rekr.toFixed(2),r.examCount+' предм. × 0.81')+
      statCard('Rз · заліки',r.Rz.toFixed(2),r.zalikCount+' предм. × 0.10')+
      statCard('Rгнд · доп. бали',r.Rgnd.toFixed(2),'макс. 9')+
    '</div>'+
    (r.eligibleForBoost ? '<div style="display:flex;gap:8px;align-items:flex-start;background:rgba(46,204,113,.12);border:1px solid rgba(46,204,113,.3);border-radius:10px;padding:10px 12px;font-size:12.5px;color:var(--success);margin-bottom:10px;"><i class=ic-circle-check></i>&nbsp;<span>Прохідний рівень для <b>підвищеної стипендії</b> (≥82 без Rгнд, кожен екзамен ≥90, кожен залік ≥75)</span></div>' : '')+
    (untyped.length ? '<div style="display:flex;gap:8px;align-items:flex-start;background:color-mix(in srgb,var(--warning) 12%,transparent);border:1px solid color-mix(in srgb,var(--warning) 30%,transparent);border-radius:10px;padding:10px 12px;font-size:12.5px;color:var(--warning);margin-bottom:14px;"><i class=ic-triangle-alert></i>&nbsp;<span>Не обрано тип для <b>'+untyped.length+'</b> предмет(ів) нижче — вони поки не враховані в розрахунку.</span></div>' : '<div style="margin-bottom:14px;"></div>')+
    // Раніше курсову доводилося вписувати вручну; тепер вона приходить сама.
    (_grVisibleSubjects().some(function(s){return _grIsUh(s)&&s._unihub.work;}) && (_grExtraItems||[]).some(function(it){return _grIsWork(it.name);})
      ? '<div style="background:color-mix(in srgb,var(--warning) 12%,transparent);border:1px solid color-mix(in srgb,var(--warning) 30%,transparent);border-radius:10px;padding:10px 12px;font-size:12.5px;color:var(--warning);margin-bottom:14px;"><i class=ic-triangle-alert></i> Курсова вже прийшла з UniHub, а ще вписана вручну. Якщо це та сама — видали вписану, інакше вона рахується двічі.</div>' : '');
}
function renderRatingCalc(){
  var el=document.getElementById('rating-calc');
  if(!el) return;
  // Недописане в полях «Курсові, практика» не губимо: вікно перемальовується
  // від кожного натискання «Екзамен/Залік».
  var draft=['gr-extra-name','gr-extra-grade','gr-extra-type'].map(function(id){
    var f=document.getElementById(id); return f?[id,f.value]:null;
  }).filter(Boolean);
  if(!_grSubjects.length){
    el.innerHTML='<div class="empty" style="padding:24px 0;"><div class="emo"><i class=ic-graduation-cap></i></div><p>Спершу завантажте оцінки — тоді зʼявиться калькулятор</p></div>';
    return;
  }
  var segBtn=function(sid,type,label,activeColor){
    var active=_grExamType(_grFind(sid))===type;
    return '<button onclick="grSetExamType(\''+escJs(sid)+'\',\''+type+'\')" style="flex:1;font-size:12px;font-weight:600;padding:7px 4px;cursor:pointer;border:none;border-right:1px solid rgba(255,255,255,.08);background:'+(active?activeColor:'transparent')+';color:'+(active?(type==='exam'?'#07070f':'#fff'):'var(--text2)')+';">'+label+'</button>';
  };

  // Курсові з UniHub — у своєму блоці, поруч із вписаними вручну, а не
  // серед предметів: там вони виглядали повтором предмета.
  var isWork=function(s){return _grIsUh(s)&&s._unihub.work;};
  var works=_grVisibleSubjects().filter(isWork).map(function(s){
    var fg=_grComputeFinal(s), off=_grExamType(s)==='excluded';
    var title=String(s.name).replace(/\s*\(курсов[^)]*\)\s*$/i,'');
    return '<div class="rc-work'+(off?' off':'')+'">'+
      '<div class="rc-work-name"><b title="'+escHtml(title)+'">'+escHtml(title)+'</b>'+
        '<span>'+escHtml(String(s._unihub.control||'курсова').toLowerCase())+' · з UniHub · '+(off?'не рахується':fg==null?'оцінки ще немає':'рахується як екзамен')+'</span></div>'+
      '<div class="rc-work-grade" style="color:'+(fg!=null&&!off?_grColor(fg,100):'var(--text2)')+';">'+(fg!=null?fg:'—')+'</div>'+
      '<button type="button" class="btn" data-sid="'+escHtml(s.id)+'" onclick="grSetExamType(this.dataset.sid,\''+(off?'exam':'excluded')+'\')">'+(off?'Рахувати':'Не рахувати')+'</button>'+
    '</div>';
  }).join('');

  var rows=_grVisibleSubjects().filter(function(s){return !isWork(s);}).map(function(s){
    var fg=_grComputeFinal(s);
    var type=_grExamType(s);
    var typeLabel=type==='exam'?'Екзамен':type==='zalik'?'Залік':type==='excluded'?'Не рахується':'Не обрано';
    return '<div style="background:var(--bg3);border-radius:12px;overflow:hidden;margin-bottom:8px;'+(!type?'box-shadow:inset 0 0 0 1px rgba(var(--ac-rgb),.35);':'')+'">'+
      '<div style="display:flex;align-items:center;gap:8px;padding:9px 12px 6px;">'+
        '<div style="flex:1;min-width:0;font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="'+escHtml(s.name)+'">'+escHtml(s.name)+'</div>'+
        '<div style="font-size:15px;font-weight:800;color:'+(fg!=null?_grColor(fg,100):'var(--text2)')+';flex-shrink:0;">'+(fg!=null?fg:'—')+'</div>'+
      '</div>'+
      '<div style="display:flex;align-items:center;justify-content:space-between;padding:0 12px 8px;font-size:11px;color:var(--text2);">'+typeLabel+'</div>'+
      '<div style="display:flex;border-top:1px solid rgba(255,255,255,.08);border-radius:0 0 12px 12px;overflow:hidden;">'+
        segBtn(s.id,'exam','Екзамен','var(--accent)')+segBtn(s.id,'zalik','Залік','#4a90d9')+segBtn(s.id,'excluded','Не рахувати','#555')+
      '</div>'+
    '</div>';
  }).join('');

  el.innerHTML =
    '<div id="rc-summary">'+_ratingSummaryHtml()+'</div>'+
    '<div style="display:flex;align-items:center;gap:10px;background:var(--bg3);border-radius:12px;padding:10px 12px;margin-bottom:16px;">'+
      '<label style="font-size:12.5px;color:var(--text2);flex:1;">Rгнд: сума балів за науку/спорт/громадську діяльність</label>'+
      '<input type="number" min="0" value="'+(_grRatingExtra||0)+'" oninput="grSetRatingExtra(this.value)" style="width:70px;padding:6px 8px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:var(--bg2);color:var(--text);font-size:13px;text-align:center;">'+
    '</div>'+
    '<div style="font-size:11px;color:var(--text2);text-transform:uppercase;letter-spacing:.06em;margin-bottom:8px;">Курсові, практика тощо</div>'+
    works+
    (_grExtraItems.length ? _grExtraItems.map(function(it){
      return '<div style="display:flex;align-items:center;gap:8px;background:var(--bg3);border-radius:10px;padding:8px 10px;margin-bottom:6px;">'+
        '<div style="flex:1;min-width:0;font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">'+escHtml(it.name)+'</div>'+
        '<div style="font-size:13px;font-weight:800;color:'+_grColor(it.grade,100)+';">'+it.grade+'</div>'+
        '<div style="font-size:11px;color:var(--text2);width:56px;">'+(it.type==='exam'?'екзамен':'залік')+'</div>'+
        '<button onclick="grDeleteExtraItem(\''+escJs(it.id)+'\')" style="background:none;border:none;color:var(--accent2);font-size:14px;cursor:pointer;padding:2px 4px;"><i class=ic-trash-2></i></button>'+
      '</div>';
    }).join('') : '')+
    '<div style="display:flex;gap:6px;margin-bottom:16px;flex-wrap:wrap;">'+
      '<input id="gr-extra-name" placeholder="'+(works?'Напр. практика':'Напр. Курсовий проект')+'" style="flex:1;min-width:140px;padding:7px 9px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:var(--bg3);color:var(--text);font-size:12.5px;">'+
      '<input id="gr-extra-grade" type="number" min="0" max="100" placeholder="Бал" style="width:64px;padding:7px 9px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:var(--bg3);color:var(--text);font-size:12.5px;">'+
      '<select id="gr-extra-type" style="padding:7px 9px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:var(--bg3);color:var(--text);font-size:12.5px;">'+
        '<option value="exam">Екзамен</option><option value="zalik">Залік</option>'+
      '</select>'+
      '<button class="btn" onclick="grAddExtraItem()" style="padding:7px 12px;">＋ Додати</button>'+
    '</div>'+
    '<div style="font-size:11px;color:var(--text2);text-transform:uppercase;letter-spacing:.06em;margin-bottom:8px;">Предмети — оберіть тип</div>'+
    rows;
  draft.forEach(function(d){ var f=document.getElementById(d[0]); if(f) f.value=d[1]; });
}

// ── Moodle load ──
async function loadGrades(force){
  if(_grLoading) return;
  var el=document.getElementById('grades-list');
  if(!el) return;
  // Load from Firebase/local first
  if(!_grLoaded) await _grFireLoad();
  // Є журнал UniHub — він і є джерело: Moodle тоді не синхронізуємо, бо
  // там ті самі предмети під іншими назвами й неофіційні бали. Кнопка 🔄
  // у такому разі запускає синхронізацію з UniHub.
  if(_unihubData && _unihubData.grades && _unihubData.grades.items.length){
    // Зберігаємо лише тоді, коли влили новіший журнал. Раніше таблиця
    // записувалась при кожному відкритті сторінки — і пристрій, на який
    // ще не дійшли зміни з іншого, затирав їх своєю старою копією з
    // новішою датою.
    if((_unihubData.grades.at || 0) > _grBookUhAt && _grApplyUnihub()) _grFireSave();
    renderUnihubGrades();
    renderGradesTable();
    _startUnihubSync();
    if(force) openUnihubSync('grades');
    return;
  }
  // Show saved grades instantly, then quietly sync Moodle so new tests appear without manual refresh.
  var hadCachedGrades = _grLoaded && !force;
  if(hadCachedGrades) renderGradesTable();
  // Force refresh OR background sync → sync from Moodle
  _grLoading=true;
  if(!hadCachedGrades) el.innerHTML='<div class="loading"><div class="spinner"></div>Синхронізація з Moodle...</div>';
  try{
    if(!token||!userData.userid){
      el.innerHTML='<div class="empty"><div class="emo"><i class=ic-lock></i></div><p>Увійдіть через Moodle</p></div>';
      return;
    }
    if(!courses.length){
      var d=await moodleCall('core_enrol_get_users_courses',{userid:userData.userid});
      if(d) courses=d;
    }
    _loadHiddenCourses();
    var hiddenCourseSet = new Set((_hiddenCourses || []).map(function(id){ return String(id); }));
    var gradeCourses = courses.filter(function(course){ return !hiddenCourseSet.has(String(course.id)); });
    var chunks=[];
    for(var i=0;i<gradeCourses.length;i+=10) chunks.push(gradeCourses.slice(i,i+10));
    await Promise.all(chunks.map(async function(chunk){
      await Promise.all(chunk.map(async function(course){
        try{
          var data=await moodleCall('gradereport_user_get_grade_items',{courseid:course.id,userid:userData.userid});
          if(!data||!data.usergrades||!data.usergrades[0]) return;
          var rawItems=(data.usergrades[0].gradeitems||[]).filter(function(item){
            if(item.gradetype===0||item.itemtype==='course') return false;
            if(item.graderaw==null||item.graderaw==='') return false;
            if(_grIsAttend(_grStrip(item.itemname||''))) return false;
            return true;
          });
          // Create the subject shell as soon as you're enrolled, even before Moodle posts any grade —
          // so a new course shows up in the list right away instead of waiting for the first grade.
          var subj=_grSubjects.find(function(s){return s.moodleCourseId===course.id;});
          if(!subj){
            subj={id:'mc_'+course.id,name:course.fullname||course.shortname,moodleCourseId:course.id,items:[],_moodle:true};
            _grSubjects.push(subj);
          }
          if(!rawItems.length) return;
          rawItems.forEach(function(item){
            var mid='m_'+item.id;
            // Skip if user explicitly deleted this Moodle item
            if(_grDeletedIds[subj.id]&&_grDeletedIds[subj.id].has(mid)) return;
            // Skip if already present (user may have edited it)
            if(subj.items.find(function(g){return g.id===mid||g.id==='e_'+mid;})) return;
            var name=_grStrip(item.itemname||item.itemmodule||'Завдання');
            subj.items.push({
              id:mid,name:name,
              grade:parseFloat(item.graderaw)||0,
              max:parseFloat(item.grademax)||100,
              mod:_grDetMod(name),
              isMod:_grIsMod(name),
              label:_grStrip(item.gradeformatted||String(Math.round(parseFloat(item.graderaw)||0))),
              _moodle:true
            });
          });
        }catch(e){}
      }));
    }));
    _grLoaded=true;
    // Save Moodle data to Firebase on first sync
    // (won't overwrite user edits because we use merge + deletedIds guards)
    await _grFireSave();
    renderGradesTable();
  }catch(e){
    el.innerHTML='<div class="empty"><div class="emo"><i class=ic-triangle-alert></i></div><p>'+escHtml(String(e.message||e))+'</p></div>';
  }finally{ _grLoading=false; }
}

// ── render ──
function renderGradesTable(){
  var el=document.getElementById('grades-list');
  var sumEl=document.getElementById('grades-summary');
  if(!el) return;
  renderRatingCalc();
  var q=(document.getElementById('gr-q')||{value:''}).value.toLowerCase().trim();
  _loadHiddenCourses();
  var hiddenCourseSet = new Set((_hiddenCourses || []).map(function(id){ return String(id); }));
  var list=_grVisibleSubjects().filter(function(s){
    if(s.moodleCourseId && hiddenCourseSet.has(String(s.moodleCourseId))) return false;
    return !q||s.name.toLowerCase().includes(q)||s.items.some(function(i){return i.name.toLowerCase().includes(q);});
  });

  // Summary cards
  if(sumEl) sumEl.style.display='none';

  if(!list.length){
    el.innerHTML='<div class="empty"><div class="emo"><i class=ic-graduation-cap></i></div><p>'+(q?'Нічого не знайдено':'Немає оцінок — натисніть «Оновити» або ＋')+'</p></div>';
    return;
  }

  // Filter tabs
  var html='<div style="display:flex;gap:6px;margin-bottom:10px;">'+
    _grTab(0,'Всі')+_grTab(1,'Модуль 1')+_grTab(2,'Модуль 2')+
  '</div>';

  var grandS=0,grandX=0;

  list.forEach(function(subj){
    var all=subj.items||[];
    var m1=all.filter(function(i){return i.mod===1;});
    var m2=all.filter(function(i){return i.mod===2;});
    var s1=_grSumF(m1),x1=_grMaxF(m1);
    var s2=_grSumF(m2),x2=_grMaxF(m2);
    var sA=s1+s2,xA=x1+x2;
    grandS+=sA; grandX+=xA;

    // Курсова: модулів немає, тож порожніх рядків про них не показуємо.
    var noModules=_grIsUh(subj)&&subj._unihub.work&&!all.length&&!_grModulesTouched(subj);
    if(noModules&&_grModFilter!==0) return;

    // Which items to show based on filter
    var showM1=(_grModFilter===0||_grModFilter===1);
    var showM2=(_grModFilter===0||_grModFilter===2);

    html+='<div class="gr-card'+(_grSelectMode&&_grSelectedIds.has(subj.id)?' gr-card-selected':'')+'" data-sid="'+escHtml(subj.id)+'">';

    var m1CurItems = m1.filter(function(i){return !i.isMod;});
    var m2CurItems = m2.filter(function(i){return !i.isMod;});
    var m1ModItems = m1.filter(function(i){return i.isMod;});
    var m2ModItems = m2.filter(function(i){return i.isMod;});
    var m1CurManual = _grManualCurrentFinal(subj,1);
    var m2CurManual = _grManualCurrentFinal(subj,2);
    var m1CurFinal = _grCurrentFinal(subj,1,_grCurAuto(subj,m1CurItems));
    var m2CurFinal = _grCurrentFinal(subj,2,_grCurAuto(subj,m2CurItems));
    var m1CurMax = _grCurrentMax(subj,1,_grCurMaxAuto(subj,m1CurItems));
    var m2CurMax = _grCurrentMax(subj,2,_grCurMaxAuto(subj,m2CurItems));
    var m1Auto = (m1.length||m1CurFinal!=null) ? Math.round((m1CurFinal||0)+_grSumF(m1ModItems)) : null;
    var m2Auto = (m2.length||m2CurFinal!=null) ? Math.round((m2CurFinal||0)+_grSumF(m2ModItems)) : null;
    var m1Max = Math.round(m1CurMax+_grMaxF(m1ModItems));
    var m2Max = Math.round(m2CurMax+_grMaxF(m2ModItems));
    var m1Manual = _grManualModuleFinal(subj,1);
    var m2Manual = _grManualModuleFinal(subj,2);
    var m1Final = _grModuleFinal(subj,1,m1Auto);
    var m2Final = _grModuleFinal(subj,2,m2Auto);

    // Compute final grade from module finals, so manual module totals affect the subject result.
    var autoFinal = _grFinalAuto(subj,m1Final,m2Final);
    var finalGrade = subj._finalGrade!=null ? subj._finalGrade : autoFinal;
    var isManual = subj._finalGrade!=null;
    var finalMax = _grIsUh(subj) ? 100 : ((m1Max>0&&m2Max>0) ? ((m1Max+m2Max)/2) : (m1Max>0?m1Max:(m2Max>0?m2Max:null)));
    // Модуль UniHub завжди зі ста, навіть поки в ньому нічого немає.
    if(_grIsUh(subj)) { m1Max = 100; m2Max = 100; }

    // Header score: per-module view shows that module sum; "Всі" shows підсумкова without percents
    var headVal, headMax;
    if(_grModFilter===1){ headVal=m1Final; headMax=m1Max; }
    else if(_grModFilter===2){ headVal=m2Final; headMax=m2Max; }
    else { headVal=finalGrade; headMax=null; }

    var headStr = headVal!=null
      ? (headMax ? headVal+'<span style="font-size:11px;font-weight:400;color:var(--text2);">/'+headMax+'</span>' : String(headVal))
      : '—';
    // Семестр ще триває: половина балів — це не «незадовільно», тож без червоного.
    var unfinished = !isManual && !noModules && (m1Final==null || m2Final==null) && !(_grIsUh(subj) && subj._unihub.exam!=null);
    var headColor = headVal==null || (unfinished && !_grModFilter) ? 'var(--text2)' : headMax ? _grColor(headVal,headMax) : (finalMax ? _grColor(headVal,finalMax) : 'var(--text)');

    html+='<div class="gr-card-head">'+
      (_grSelectMode
        ? '<label style="display:flex;align-items:center;gap:8px;flex:1;min-width:0;cursor:pointer;"><input type="checkbox" data-sid="'+escHtml(subj.id)+'" onclick="grToggleSelect(this.dataset.sid)"'+(_grSelectedIds.has(subj.id)?' checked':'')+' style="width:18px;height:18px;flex-shrink:0;"><div class="gr-card-name" title="'+escHtml(subj.name)+'">'+escHtml(subj.name)+'</div></label>'
        : '<div class="gr-card-name" title="'+escHtml(subj.name)+'">'+escHtml(subj.name)+'</div>')+
      '<div class="gr-head-actions">'+
        '<div class="gr-head-score" style="color:'+headColor+';">'+headStr+'</div>'+
        (_grSelectMode ? '' :
          ((_grModFilter===0
            ? '<button data-sid="'+escHtml(subj.id)+'" onclick="grEditFinal(this.dataset.sid)" title="Редагувати підсумкову" style="background:none;border:none;color:var(--accent);font-size:13px;cursor:pointer;padding:2px 4px;opacity:.7;min-height:28px;" onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=.7"><i class=ic-pencil></i></button>'
            : '')+
          '<button class="gr-del-btn" data-sid="'+escHtml(subj.id)+'" onclick="grDeleteSubj(this.dataset.sid)" title="Видалити предмет" aria-label="Видалити предмет"><i class=ic-trash-2></i></button>'))+
      '</div>'+
    '</div>';

    // Table: in "Всі" show only module totals and final result
    html+='<div class="gr-table-wrap"><table class="gr-table'+(_grModFilter===0?' sum':'')+'" style="width:100%;border-collapse:collapse;">';
    if(_grModFilter!==0){
      html+='<thead><tr style="background:var(--bg3);">'+
        '<th class="gr-th" style="text-align:left;width:80px;">Тип</th>'+
        '<th class="gr-th" style="text-align:left;">Назва</th>'+
        '<th class="gr-th" style="width:50px;">Бал</th>'+
        '<th class="gr-th" style="width:46px;">Макс</th>'+
        '<th class="gr-th" style="width:32px;"></th>'+
      '</tr></thead>';
    }
    html+='<tbody>';

    // Filter items by module filter
    var visible=all.filter(function(i){return _grModFilter===0||i.mod===_grModFilter;});
    var cur=visible.filter(function(i){return !i.isMod;});
    var mods=visible.filter(function(i){return i.isMod;});
    var curS=_grSumF(cur),curX=_grMaxF(cur);
    var modS=_grSumF(mods),modX=_grMaxF(mods);
    var curManual = _grManualCurrentFinal(subj,_grModFilter||1);
    var curFinal = _grCurrentFinal(subj,_grModFilter||1,_grCurAuto(subj,cur));
    var curMax = _grCurrentMax(subj,_grModFilter||1,_grCurMaxAuto(subj,cur));

    if(_grModFilter!==0){
      // Draggable rows - поточна
      cur.forEach(function(item,idx){
        var ri=all.indexOf(item);
        var isFirst=(ri===0), isLast=(ri===all.length-1);
        html+='<tr class="gr-tr" data-sid="'+escHtml(subj.id)+'" data-ri="'+ri+'">'+
          '<td class="gr-td gr-drag-handle" style="color:var(--text2);font-size:11px;cursor:ns-resize;touch-action:none;" onmousedown="_grPointerStart(event,\''+escJs(subj.id)+'\','+ri+')" ontouchstart="_grPointerStart(event,\''+escJs(subj.id)+'\','+ri+')">'+
          '<span style="opacity:.3;font-size:11px;margin-right:3px;">⠿</span>'+(idx===0?'<i class=ic-clipboard-list></i> Поточна':'')+'</td>'+
          '<td class="gr-td" style="color:var(--text);" title="'+escHtml(item.name)+'">'+
          escHtml(item.name)+
            '<span style="font-size:11px;background:var(--bg3);border-radius:3px;padding:1px 4px;margin-left:4px;color:var(--text2);">М'+item.mod+'</span>'+
          '</td>'+
          '<td class="gr-td" style="text-align:center;font-weight:700;color:'+_grColor(item.grade,item.max)+';">'+Math.round(item.grade)+'</td>'+
          '<td class="gr-td" style="text-align:center;color:var(--text2);">'+(item.max?Math.round(item.max):'—')+'</td>'+
          '<td class="gr-td" style="text-align:center;white-space:nowrap;">'+
            '<button data-sid="'+escHtml(subj.id)+'" data-ri="'+ri+'" onclick="grMoveItem(this.dataset.sid,+this.dataset.ri,-1)" style="background:none;border:none;color:var(--text2);cursor:pointer;font-size:11px;padding:1px 2px;min-height:22px;opacity:'+(isFirst?'.15':'.5')+';">▲</button>'+
            '<button data-sid="'+escHtml(subj.id)+'" data-ri="'+ri+'" onclick="grMoveItem(this.dataset.sid,+this.dataset.ri,1)" style="background:none;border:none;color:var(--text2);cursor:pointer;font-size:11px;padding:1px 2px;min-height:22px;opacity:'+(isLast?'.15':'.5')+';">▼</button>'+
            '<button data-sid="'+escHtml(subj.id)+'" data-ri="'+ri+'" onclick="grEditGrade(this.dataset.sid,+this.dataset.ri)" style="background:none;border:none;color:var(--accent);cursor:pointer;font-size:12px;padding:2px 3px;min-height:26px;opacity:.7;" onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=.7"><i class=ic-pencil></i></button>'+
            '<button data-sid="'+escHtml(subj.id)+'" data-ri="'+ri+'" onclick="grDelGrade(this.dataset.sid,+this.dataset.ri)" style="background:none;border:none;color:var(--text2);cursor:pointer;font-size:12px;padding:2px 3px;min-height:26px;opacity:.5;" onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=.5">✕</button>'+
          '</td>'+
        '</tr>';
      });
      if(cur.length){
        html+='<tr style="background:var(--bg3);">'+
          '<td class="gr-td" colspan="2" style="font-size:11px;font-weight:700;color:var(--text2);">Сума поточна '+(curManual?'<span style="font-size:11px;background:rgba(var(--ac-rgb),.2);color:var(--accent);border-radius:3px;padding:1px 5px;">вручну</span>':'<span style="font-size:11px;color:var(--text2);">авто</span>')+'</td>'+
          '<td class="gr-td" style="text-align:center;font-weight:800;color:'+_grColor(curFinal||0,curMax)+';">'+(curFinal!=null?Math.round(curFinal):'—')+'</td>'+
          '<td class="gr-td" style="text-align:center;color:var(--text2);">'+Math.round(curMax)+'</td>'+
          '<td class="gr-td">'+
            '<button data-sid="'+escHtml(subj.id)+'" data-mod="'+(_grModFilter||1)+'" onclick="grEditCurrentFinal(this.dataset.sid,+this.dataset.mod)" title="Редагувати суму поточну" style="background:none;border:none;color:var(--accent);font-size:13px;cursor:pointer;padding:2px 4px;min-height:28px;opacity:.8;" onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=.8"><i class=ic-pencil></i></button>'+
            (curManual?'<button data-sid="'+escHtml(subj.id)+'" data-mod="'+(_grModFilter||1)+'" onclick="grClearCurrentFinal(this.dataset.sid,+this.dataset.mod)" style="background:none;border:none;color:var(--text2);font-size:11px;cursor:pointer;padding:2px 3px;min-height:28px;opacity:.5;" onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=.5" title="Скинути">↺</button>':'')+
            '<button data-sid="'+escHtml(subj.id)+'" data-mod="'+(_grModFilter||1)+'" onclick="grAddGrade(this.dataset.sid,+this.dataset.mod)" style="background:none;border:none;color:var(--accent);font-size:14px;cursor:pointer;min-height:26px;padding:0 4px;">＋</button>'+
          '</td>'+
        '</tr>';
      } else {
        html+='<tr><td class="gr-td" colspan="4" style="color:var(--text2);font-size:11px;font-style:italic;">Поточних оцінок немає</td>'+
          '<td class="gr-td">'+
            '<button data-sid="'+escHtml(subj.id)+'" data-mod="'+(_grModFilter||1)+'" onclick="grEditCurrentFinal(this.dataset.sid,+this.dataset.mod)" title="Редагувати суму поточну" style="background:none;border:none;color:var(--accent);font-size:13px;cursor:pointer;padding:2px 4px;min-height:28px;opacity:.8;" onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=.8"><i class=ic-pencil></i></button>'+
            '<button data-sid="'+escHtml(subj.id)+'" data-mod="'+(_grModFilter||1)+'" onclick="grAddGrade(this.dataset.sid,+this.dataset.mod)" style="background:none;border:none;color:var(--accent);font-size:14px;cursor:pointer;min-height:26px;padding:0 4px;">＋</button>'+
          '</td>'+
        '</tr>';
      }

      // Draggable rows - модульний
      mods.forEach(function(item,idx){
        var ri=all.indexOf(item);
        var isFirst=(ri===0), isLast=(ri===all.length-1);
        html+='<tr class="gr-tr" data-sid="'+escHtml(subj.id)+'" data-ri="'+ri+'" style="background:rgba(var(--ac-rgb),.04);">'+
          '<td class="gr-td gr-drag-handle" style="color:var(--accent);font-size:11px;font-weight:600;cursor:ns-resize;touch-action:none;" onmousedown="_grPointerStart(event,\''+escJs(subj.id)+'\','+ri+')" ontouchstart="_grPointerStart(event,\''+escJs(subj.id)+'\','+ri+')">'+
          '<span style="opacity:.3;font-size:11px;margin-right:3px;">⠿</span>'+(idx===0?'<i class=ic-file-text></i> Модульний':'')+'</td>'+
          '<td class="gr-td" style="color:var(--text);" title="'+escHtml(item.name)+'">'+
          escHtml(item.name)+
            '<span style="font-size:11px;background:var(--bg3);border-radius:3px;padding:1px 4px;margin-left:4px;color:var(--text2);">М'+item.mod+'</span>'+
          '</td>'+
          '<td class="gr-td" style="text-align:center;font-weight:700;color:'+_grColor(item.grade,item.max)+';">'+Math.round(item.grade)+'</td>'+
          '<td class="gr-td" style="text-align:center;color:var(--text2);">'+(item.max?Math.round(item.max):'—')+'</td>'+
          '<td class="gr-td" style="text-align:center;white-space:nowrap;">'+
            '<button data-sid="'+escHtml(subj.id)+'" data-ri="'+ri+'" onclick="grMoveItem(this.dataset.sid,+this.dataset.ri,-1)" style="background:none;border:none;color:var(--text2);cursor:pointer;font-size:11px;padding:1px 2px;min-height:22px;opacity:'+(isFirst?'.15':'.5')+';">▲</button>'+
            '<button data-sid="'+escHtml(subj.id)+'" data-ri="'+ri+'" onclick="grMoveItem(this.dataset.sid,+this.dataset.ri,1)" style="background:none;border:none;color:var(--text2);cursor:pointer;font-size:11px;padding:1px 2px;min-height:22px;opacity:'+(isLast?'.15':'.5')+';">▼</button>'+
            '<button data-sid="'+escHtml(subj.id)+'" data-ri="'+ri+'" onclick="grEditGrade(this.dataset.sid,+this.dataset.ri)" style="background:none;border:none;color:var(--accent);cursor:pointer;font-size:12px;padding:2px 3px;min-height:26px;opacity:.7;" onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=.7"><i class=ic-pencil></i></button>'+
            '<button data-sid="'+escHtml(subj.id)+'" data-ri="'+ri+'" onclick="grDelGrade(this.dataset.sid,+this.dataset.ri)" style="background:none;border:none;color:var(--text2);cursor:pointer;font-size:12px;padding:2px 3px;min-height:26px;opacity:.5;" onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=.5">✕</button>'+
          '</td>'+
        '</tr>';
      });
      if(!mods.length){
        html+='<tr style="background:rgba(var(--ac-rgb),.04);"><td class="gr-td" colspan="4" style="color:var(--text2);font-size:11px;font-style:italic;"><i class=ic-file-text></i> Модульний тест — немає</td>'+
          '<td class="gr-td"><button data-sid="'+escHtml(subj.id)+'" data-mod="'+(_grModFilter||1)+'" onclick="grAddGradeMod(this.dataset.sid,+this.dataset.mod)" style="background:none;border:none;color:var(--accent);font-size:14px;cursor:pointer;min-height:26px;padding:0 4px;">＋</button></td>'+
        '</tr>';
      }
    }

    // Total rows
    if(_grModFilter===0){
      // Всі: show M1 sum, M2 sum, then підсумкова = (M1 + M2) / 2
      if(!noModules) html+='<tr style="background:var(--bg3);border-top:1px solid var(--border);">'+
        '<td class="gr-td" colspan="2" style="font-size:11px;color:var(--text2);">Σ Модуль 1</td>'+
        '<td class="gr-td" style="text-align:center;font-weight:700;color:'+(m1Final==null?'var(--text2)':_grColor(m1Final,m1Max))+';">'+(m1Final!=null?Math.round(m1Final):'—')+(m1Manual?' <span style="font-size:11px;color:var(--accent);">✎</span>':'')+'</td>'+
        '<td class="gr-td" style="text-align:center;color:var(--text2);">'+Math.round(m1Max)+'</td>'+
        '<td class="gr-td"></td></tr>';
      if(!noModules) html+='<tr style="background:var(--bg3);">'+
        '<td class="gr-td" colspan="2" style="font-size:11px;color:var(--text2);">Σ Модуль 2</td>'+
        '<td class="gr-td" style="text-align:center;font-weight:700;color:'+(m2Final==null?'var(--text2)':_grColor(m2Final,m2Max))+';">'+(m2Final!=null?Math.round(m2Final):'—')+(m2Manual?' <span style="font-size:11px;color:var(--accent);">✎</span>':'')+'</td>'+
        '<td class="gr-td" style="text-align:center;color:var(--text2);">'+Math.round(m2Max)+'</td>'+
        '<td class="gr-td"></td></tr>';
      var exam=_grIsUh(subj)&&!subj._unihub.work?subj._unihub.exam:null;
      if(exam!=null) html+='<tr style="background:var(--bg3);">'+
        '<td class="gr-td" colspan="2" style="font-size:11px;color:var(--text2);">Екзамен / залік</td>'+
        '<td class="gr-td" style="text-align:center;font-weight:700;color:'+_grColor(exam,100)+';">'+Math.round(exam)+'</td>'+
        '<td class="gr-td" style="text-align:center;color:var(--text2);">100</td>'+
        '<td class="gr-td"></td></tr>';
      html+='<tr style="background:var(--bg3);border-top:2px solid var(--border);">'+
        '<td class="gr-td" colspan="2" style="font-size:12px;font-weight:800;color:var(--text);">'+
          (unfinished ? 'Поки що ' : 'Підсумкова ')+
          (isManual
            ? '<span style="font-size:11px;background:rgba(var(--ac-rgb),.2);color:var(--accent);border-radius:3px;padding:1px 5px;">вручну</span>'
            : '<span style="font-size:11px;color:var(--text2);">авто</span>')+
        '</td>'+
        '<td class="gr-td" colspan="2" style="text-align:center;font-size:16px;font-weight:800;color:'+(unfinished?'var(--text2)':finalGrade!=null&&finalMax?_grColor(finalGrade,finalMax):(finalGrade!=null?'var(--text)':'var(--text2)'))+';">'+
          (finalGrade!=null?String(finalGrade):'—')+
          _grUhFinalNote(subj,finalGrade,unfinished)+
        '</td>'+
        '<td class="gr-td">'+
          '<button data-sid="'+escHtml(subj.id)+'" onclick="grEditFinal(this.dataset.sid)" style="background:none;border:none;color:var(--accent);font-size:13px;cursor:pointer;padding:2px 4px;min-height:28px;opacity:.8;" onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=.8"><i class=ic-pencil></i></button>'+
          (isManual?'<button data-sid="'+escHtml(subj.id)+'" onclick="grClearFinal(this.dataset.sid)" style="background:none;border:none;color:var(--text2);font-size:11px;cursor:pointer;padding:2px 3px;min-height:28px;opacity:.5;" onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=.5" title="Скинути">↺</button>':'')+
        '</td>'+
      '</tr>';
    } else {
      var ms=_grModFilter===1?m1Final:m2Final, mx=_grModFilter===1?m1Max:m2Max;
      var isModManual=_grModFilter===1?m1Manual:m2Manual;
      html+='<tr style="background:var(--bg3);border-top:2px solid var(--border);">'+
        '<td class="gr-td" colspan="2" style="font-size:12px;font-weight:800;color:var(--text);">Σ Модуль '+_grModFilter+' '+(isModManual?'<span style="font-size:11px;background:rgba(var(--ac-rgb),.2);color:var(--accent);border-radius:3px;padding:1px 5px;">вручну</span>':'<span style="font-size:11px;color:var(--text2);">авто</span>')+'</td>'+
        '<td class="gr-td" style="text-align:center;font-size:15px;font-weight:800;color:'+(ms==null?'var(--text2)':_grColor(ms,mx))+';">'+(ms!=null?Math.round(ms):'—')+'</td>'+
        '<td class="gr-td" style="text-align:center;color:var(--text2);">'+Math.round(mx)+'</td>'+
        '<td class="gr-td">'+
          '<button data-sid="'+escHtml(subj.id)+'" data-mod="'+_grModFilter+'" onclick="grEditModuleFinal(this.dataset.sid,+this.dataset.mod)" style="background:none;border:none;color:var(--accent);font-size:13px;cursor:pointer;padding:2px 4px;min-height:28px;opacity:.8;" onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=.8"><i class=ic-pencil></i></button>'+
          (isModManual?'<button data-sid="'+escHtml(subj.id)+'" data-mod="'+_grModFilter+'" onclick="grClearModuleFinal(this.dataset.sid,+this.dataset.mod)" style="background:none;border:none;color:var(--text2);font-size:11px;cursor:pointer;padding:2px 3px;min-height:28px;opacity:.5;" onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=.5" title="Скинути">↺</button>':'')+
        '</td>'+
      '</tr>';
    }

    html+='</tbody></table></div>';
    html+='</div>'; // gr-card
  });



  el.innerHTML=html;
}

function _grTab(n,lbl){
  var a=_grModFilter===n;
  return '<button onclick="grSetMF('+n+')" style="padding:7px 14px;border-radius:8px;border:1px solid '+(a?'var(--accent)':'var(--border)')+';background:'+(a?'var(--accent)':'var(--bg3)')+';color:'+(a?'#000':'var(--text2)')+';font-size:12px;font-weight:700;cursor:pointer;min-height:34px;">'+lbl+'</button>';
}
function grSetMF(n){ _grModFilter=n; renderGradesTable(); }
function grEditFinal(sid){
  var subj=_grFind(sid); if(!subj) return;
  var cur=subj._finalGrade!=null?String(subj._finalGrade):'';
  var val=prompt('Підсумкова оцінка. Пусто = авто', cur);
  if(val===null) return;
  val=val.trim();
  if(val===''){
    delete subj._finalGrade;
  } else {
    var n=parseFloat(val);
    if(isNaN(n)||n<0){ alert('Введіть коректну оцінку'); return; }
    subj._finalGrade=Math.round(n);
  }
  _grFireSave(); renderGradesTable();
}
function grClearFinal(sid){
  var subj=_grFind(sid); if(!subj) return;
  delete subj._finalGrade;
  _grFireSave(); renderGradesTable();
}
function grEditModuleFinal(sid,mod){
  var subj=_grFind(sid); if(!subj) return;
  var key=String(mod||1);
  var finals=_grModuleFinals(subj);
  var cur=finals[key]!=null?String(finals[key]):'';
  var val=prompt('Підсумкова оцінка модуля '+key+'. Пусто = авто', cur);
  if(val===null) return;
  val=val.trim();
  if(val===''){
    delete finals[key];
  } else {
    var n=parseFloat(val);
    if(isNaN(n)||n<0){ alert('Введіть коректну оцінку'); return; }
    finals[key]=Math.round(n);
  }
  if(!Object.keys(finals).length) delete subj._moduleFinals;
  _grFireSave(); renderGradesTable();
}
function grClearModuleFinal(sid,mod){
  var subj=_grFind(sid); if(!subj) return;
  var finals=_grModuleFinals(subj);
  delete finals[String(mod||1)];
  if(!Object.keys(finals).length) delete subj._moduleFinals;
  _grFireSave(); renderGradesTable();
}
function grEditCurrentFinal(sid,mod){
  var subj=_grFind(sid); if(!subj) return;
  var key=String(mod||1);
  var finals=_grCurrentFinals(subj);
  var all=subj.items||[];
  var curItems=all.filter(function(i){return i.mod===Number(key)&&!i.isMod;});
  var autoGrade=Math.round(_grSumF(curItems));
  var autoMax=Math.round(_grMaxF(curItems));
  var saved=finals[key];
  var curGrade=saved!=null ? (typeof saved==='object'?saved.grade:saved) : autoGrade;
  var curMax=saved!=null&&typeof saved==='object'&&saved.max!=null ? saved.max : autoMax;
  var val=prompt('Сума поточна модуля '+key+'. Формат: бал/макс. Пусто = авто', curGrade+'/'+curMax);
  if(val===null) return;
  val=val.trim();
  if(val===''){
    delete finals[key];
  } else {
    var parts=val.split(/[\/\\|;, ]+/).filter(Boolean);
    var grade=parseFloat(parts[0]);
    var max=parts.length>1 ? parseFloat(parts[1]) : parseFloat(curMax);
    if(isNaN(grade)||grade<0||isNaN(max)||max<=0){ alert('Введіть у форматі бал/макс, наприклад 57/190'); return; }
    finals[key]={grade:Math.round(grade),max:Math.round(max)};
  }
  if(!Object.keys(finals).length) delete subj._currentFinals;
  _grFireSave(); renderGradesTable();
}
function grClearCurrentFinal(sid,mod){
  var subj=_grFind(sid); if(!subj) return;
  var finals=_grCurrentFinals(subj);
  delete finals[String(mod||1)];
  if(!Object.keys(finals).length) delete subj._currentFinals;
  _grFireSave(); renderGradesTable();
}

// ── MOVE + DRAG ──
function grMoveItem(sid,ri,dir){
  var subj=_grFind(sid); if(!subj) return;
  var items=subj.items;
  var newRi=ri+dir;
  if(newRi<0||newRi>=items.length) return;
  // Move item, adopt isMod of destination
  var item=items.splice(ri,1)[0];
  item.isMod=items[newRi-(dir>0?1:0)]!==undefined ? (dir>0 ? (items[newRi-1]||items[newRi]||item).isMod : (items[newRi]||item).isMod) : item.isMod;
  items.splice(newRi,0,item);
  _grFireSave(); renderGradesTable();
}

// ── POINTER DRAG ──
var _grPD={active:false,sid:null,ri:null,ghost:null,rows:[],startY:0,curRi:null};

function _grPointerStart(e,sid,ri){
  if(e.button!==undefined&&e.button!==0) return;
  e.preventDefault();
  var clientY=e.touches?e.touches[0].clientY:e.clientY;
  _grPD.active=true; _grPD.sid=sid; _grPD.ri=ri; _grPD.startY=clientY; _grPD.curRi=ri;

  // Collect all gr-draggable rows for this subject
  _grPD.rows=Array.from(document.querySelectorAll('.gr-tr[data-sid="'+sid+'"]'));

  // Create ghost
  var srcRow=_grPD.rows.find(function(r){return parseInt(r.dataset.ri)===ri;});
  if(!srcRow) return;
  var ghost=srcRow.cloneNode(true);
  ghost.style.cssText='position:fixed;z-index:9999;opacity:.85;pointer-events:none;background:var(--bg3);border:1px solid var(--accent);border-radius:6px;box-shadow:0 8px 24px rgba(0,0,0,.5);width:'+srcRow.offsetWidth+'px;left:'+srcRow.getBoundingClientRect().left+'px;top:'+(clientY-20)+'px;';
  document.body.appendChild(ghost);
  _grPD.ghost=ghost;
  srcRow.style.opacity='0.3';

  document.addEventListener('mousemove',_grPointerMove,{passive:false});
  document.addEventListener('touchmove',_grPointerMove,{passive:false});
  document.addEventListener('mouseup',_grPointerEnd);
  document.addEventListener('touchend',_grPointerEnd);
}

function _grPointerMove(e){
  if(!_grPD.active) return;
  e.preventDefault();
  var clientY=e.touches?e.touches[0].clientY:e.clientY;
  if(_grPD.ghost) _grPD.ghost.style.top=(clientY-20)+'px';

  // Find row under cursor
  _grPD.rows.forEach(function(r){r.style.borderTop='';});
  var target=null;
  _grPD.rows.forEach(function(r){
    var rect=r.getBoundingClientRect();
    if(clientY>=rect.top&&clientY<=rect.bottom) target=r;
  });
  if(target&&parseInt(target.dataset.ri)!==_grPD.ri){
    _grPD.curRi=parseInt(target.dataset.ri);
    target.style.borderTop='2px solid var(--accent)';
  }
}

function _grPointerEnd(e){
  document.removeEventListener('mousemove',_grPointerMove);
  document.removeEventListener('touchmove',_grPointerMove);
  document.removeEventListener('mouseup',_grPointerEnd);
  document.removeEventListener('touchend',_grPointerEnd);

  if(_grPD.ghost){ _grPD.ghost.remove(); _grPD.ghost=null; }
  _grPD.rows.forEach(function(r){r.style.opacity='';r.style.borderTop='';});

  if(_grPD.active&&_grPD.sid&&_grPD.curRi!==null&&_grPD.curRi!==_grPD.ri){
    var subj=_grFind(_grPD.sid);
    if(subj){
      var items=subj.items;
      var item=items.splice(_grPD.ri,1)[0];
      var targetItem=items[_grPD.curRi<items.length?_grPD.curRi:items.length-1];
      if(targetItem) item.isMod=targetItem.isMod;
      items.splice(_grPD.curRi,0,item);
      _grFireSave(); renderGradesTable();
    }
  }
  _grPD.active=false; _grPD.sid=null; _grPD.ri=null; _grPD.curRi=null;
}


// ── CRUD ──
function grDeleteSubj(id){
  if(!confirm('Видалити предмет "'+(_grFind(id)||{name:''}).name+'"?')) return;
  _grSubjects=_grSubjects.filter(function(s){return s.id!==id;});
  _grFireSave(); renderGradesTable();
}

// ── bulk select & delete ──
function grToggleSelectMode(){
  _grSelectMode = !_grSelectMode;
  _grSelectedIds.clear();
  var btn = document.getElementById('gr-select-toggle-btn');
  var bar = document.getElementById('gr-select-bar');
  if(btn) btn.classList.toggle('a', _grSelectMode);
  if(bar) bar.style.display = _grSelectMode ? 'flex' : 'none';
  renderGradesTable();
}
function grToggleSelect(id){
  if(_grSelectedIds.has(id)) _grSelectedIds.delete(id);
  else _grSelectedIds.add(id);
  var cnt = document.getElementById('gr-select-count');
  if(cnt) cnt.textContent = 'Виділено: ' + _grSelectedIds.size;
  var card = document.querySelector('.gr-card[data-sid="'+CSS.escape(id)+'"]');
  if(card) card.classList.toggle('gr-card-selected', _grSelectedIds.has(id));
}
function grDeleteSelected(){
  if(!_grSelectedIds.size){ alert('Нічого не виділено'); return; }
  if(!confirm('Видалити обрані предмети ('+_grSelectedIds.size+')?')) return;
  _grSubjects=_grSubjects.filter(function(s){return !_grSelectedIds.has(s.id);});
  _grSelectedIds.clear();
  _grFireSave();
  grToggleSelectMode();
}
function grDelGrade(sid,ri){
  var subj=_grFind(sid); if(!subj) return;
  var item=subj.items[ri];
  if(item&&(item._moodle||item._unihub)&&item.id){
    if(!_grDeletedIds[sid]) _grDeletedIds[sid]=new Set();
    _grDeletedIds[sid].add(item.id);
  }
  subj.items.splice(ri,1);
  _grFireSave(); renderGradesTable();
}
function grAddGrade(sid,modNum){
  _grGrCtx={sid:sid,gi:null,isMod:false};
  var subj=_grFind(sid);
  document.getElementById('gre-title').textContent='Поточна оцінка';
  document.getElementById('gre-name').value='';
  document.getElementById('gre-grade').value='';
  document.getElementById('gre-max').value='100';
  document.getElementById('gre-mod').value=String(modNum||1);
  document.getElementById('gre-type').value='cur';
  document.getElementById('gre-course').value=subj?subj.name:'';
  document.getElementById('gre-course').readOnly=true;
  document.getElementById('modal-gr-edit').style.display='flex';
  setTimeout(function(){document.getElementById('gre-name').focus();},80);
}
function grAddGradeMod(sid,modNum){
  _grGrCtx={sid:sid,gi:null,isMod:true};
  var subj=_grFind(sid);
  document.getElementById('gre-title').textContent='Модульний тест';
  document.getElementById('gre-name').value='Модульний тест';
  document.getElementById('gre-grade').value='';
  document.getElementById('gre-max').value='40';
  document.getElementById('gre-mod').value=String(modNum||1);
  document.getElementById('gre-type').value='mod';
  document.getElementById('gre-course').value=subj?subj.name:'';
  document.getElementById('gre-course').readOnly=true;
  document.getElementById('modal-gr-edit').style.display='flex';
  setTimeout(function(){document.getElementById('gre-grade').focus();},80);
}
function grEditGrade(sid,ri){
  var subj=_grFind(sid); if(!subj) return;
  var item=subj.items[ri]; if(!item) return;
  _grGrCtx={sid:sid,gi:ri,isMod:item.isMod};
  document.getElementById('gre-title').textContent='Редагувати оцінку';
  document.getElementById('gre-name').value=item.name||'';
  document.getElementById('gre-grade').value=item.grade;
  document.getElementById('gre-max').value=item.max?item.max:(item._unihub?'':100);
  document.getElementById('gre-mod').value=String(item.mod||1);
  document.getElementById('gre-type').value=item.isMod?'mod':'cur';
  document.getElementById('gre-course').value=subj.name;
  document.getElementById('gre-course').readOnly=true;
  document.getElementById('modal-gr-edit').style.display='flex';
}
function openGrAdd(){
  var name=prompt('Назва предмету:','Новий предмет');
  if(!name||!name.trim()) return;
  _grSubjects.push({id:'u_'+Date.now(),name:name.trim(),items:[],_moodle:false});
  _grFireSave(); renderGradesTable();
}
function closeGrEdit(){
  document.getElementById('modal-gr-edit').style.display='none';
  _grGrCtx=null;
}
function saveGrEdit(){
  if(!_grGrCtx) return;
  var name=document.getElementById('gre-name').value.trim();
  var grade=parseFloat(document.getElementById('gre-grade').value);
  var maxRaw=document.getElementById('gre-max').value;
  var prevItem=(_grGrCtx.gi!=null)?((_grFind(_grGrCtx.sid)||{items:[]}).items[_grGrCtx.gi]):null;
  // У поточних оцінок UniHub максимуму немає: порожнє поле лишає його порожнім.
  var max=parseFloat(maxRaw)||((prevItem&&prevItem._unihub&&!String(maxRaw).trim())?0:100);
  var mod=parseInt(document.getElementById('gre-mod').value)||1;
  var type=document.getElementById('gre-type').value||'cur';
  if(!name||isNaN(grade)) return;
  var subj=_grFind(_grGrCtx.sid); if(!subj) return;
  var isMod=(type==='mod');
  var entry={id:'u_'+Date.now(),name:name,grade:grade,max:max,mod:mod,isMod:isMod,label:Math.round(grade)+'/'+Math.round(max),_moodle:false};
  // _edited: змінене студентом; синхронізація з UniHub такі записи не чіпає.
  if(_grGrCtx.gi!=null) subj.items[_grGrCtx.gi]=Object.assign({},subj.items[_grGrCtx.gi],entry,{id:subj.items[_grGrCtx.gi].id,_edited:true});
  else subj.items.push(entry);
  _grFireSave(); closeGrEdit(); renderGradesTable();
}

// ── FILES ──
function listenFiles() {
  if(!window._db||!group.id) return;
  const {collection,query,where,onSnapshot}=window._fb;
  const q=query(collection(window._db,'files'),where('groupId','==',group.id));
  const unsub=onSnapshot(q,snap=>{
    cachedFiles=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));
    checkFileNotifs(cachedFiles);
    renderFilesWithSearch(cachedFiles, filesSearchQuery);
    var sFiles = document.getElementById('s-files');
    if(sFiles) sFiles.textContent=cachedFiles.length;
    renderDashboardEvents();
    renderWidgetFiles();
    renderAdminStats();
  },err=>{ document.getElementById('files-list').innerHTML='<div class="empty"><div class="emo"><i class=ic-triangle-alert></i></div><p>Помилка завантаження файлів.</p></div>'; });
  unsubs.push(unsub);
}
function handleFileSelect(inp) { Array.from(inp.files).forEach(uploadFile); inp.value=''; }
function handleDrop(e) { e.preventDefault(); document.getElementById('uz').classList.remove('drag'); Array.from(e.dataTransfer.files).forEach(uploadFile); }
async function uploadFile(file) {
  const MAX = 700 * 1024;
  if(file.size > MAX){ alert('Файл більше 700КБ (\'' + file.name + '\'). Завантаж на Google Drive і додай через Матеріали.'); return; }
  if(!isSafeUploadFile(file)){ alert('Цей тип файлу не підтримується. Дозволено: PDF, DOCX, зображення, таблиці, презентації, TXT, ZIP.'); return; }
  if(!window._db){alert('Firebase не готовий');return;}
  const uz=document.getElementById('uz');
  uz.innerHTML='<div class="ui"><i class=ic-loader></i></div><p>Завантаження ' + escHtml(file.name) + '...</p>';
  const {collection,addDoc}=window._fb;
  const reader=new FileReader();
  reader.onload=async e=>{
    try {
      await addDoc(collection(window._db,'files'),{
        groupId:group.id, groupName:group.name,
        name:file.name, size:file.size,
        uploader:userData.fullname||'Студент', uid:String(userData.userid),
        createdAt:Date.now(), dataUrl:e.target.result
      });
      logAdminAction('upload_file', file.name);
    } catch(err){ alert('Помилка завантаження: ' + err.message); }
    uz.innerHTML='<div class="ui"><i class=ic-upload></i></div><p><strong>Натисніть або перетягніть</strong></p><p style="font-size:11px;margin-top:2px;">до 700КБ</p>';
  };
  reader.readAsDataURL(file);
}
function renderFiles(files) {
  const el=document.getElementById('files-list');
  if(!files.length){el.innerHTML='<div class="empty"><div class="emo"><i class=ic-folder-open></i></div><p>Файлів ще немає</p></div>';return;}
  el.innerHTML='<div class="file-list">'+files.map(f=>{
    const ext=(f.name||'').split('.').pop().toLowerCase();
    const ec=ext==='pdf'?'ep':['doc','docx'].includes(ext)?'ed':['xls','xlsx'].includes(ext)?'ex':'eo';
    const sz=f.size>1048576?(f.size/1048576).toFixed(1)+' МБ':Math.round(f.size/1024)+' КБ';
    return '<div class="file-item">'+
      '<div class="file-ext '+ec+'">'+escHtml(ext.toUpperCase())+'</div>'+
      '<div class="file-info"><div class="file-name">'+escHtml(f.name)+'</div>'+
      '<div class="file-meta">'+escHtml(f.uploader||'?')+' • '+new Date(f.createdAt).toLocaleDateString('uk-UA')+' • '+escHtml(sz)+'</div></div>'+
      '<div class="file-actions">'+
        (f.dataUrl?'<button class="btn a" onclick="dlFile(this.dataset.id)" data-id="'+escHtml(f.id)+'"><i class=ic-download></i></button>':'')+
        (_canRemove(f)?'<button class="btn d" onclick="rmFile(this.dataset.id)" data-id="'+escHtml(f.id)+'"><i class=ic-trash-2></i></button>':'')+
      '</div></div>';
  }).join('')+'</div>';
}
async function dlFile(id) { const f=cachedFiles.find(x=>x.id===id); if(!f||!f.dataUrl)return; const a=document.createElement('a');a.href=f.dataUrl;a.download=f.name;a.click(); }
// Видаляє той, хто додав, або модератор — так само перевіряє й база.
function _canRemove(x) {
  return canMod() || (!!x.uid && String(x.uid) === String(userData.userid));
}
async function rmFile(id) {
  if(!confirm('Видалити файл?'))return;
  try {
    const target = Array.isArray(cachedFiles) ? cachedFiles.find(f=>f.id===id) : null;
    const {doc,deleteDoc}=window._fb;
    await deleteDoc(doc(window._db,'files',id));
    if(canMod()) logAdminAction('delete_file', target ? target.name : id);
  }
  catch(e) { alert('Помилка видалення: ' + e.message); }
}

// ── MATERIALS ──
function listenMats() {
  if(!window._db||!group.id) return;
  const {collection,query,where,onSnapshot}=window._fb;
  const q=query(collection(window._db,'materials'),where('groupId','==',group.id));
  const unsub=onSnapshot(q,snap=>{ cachedMats=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt||0)-(a.createdAt||0)); renderMats(cachedMats); renderDashboardSummary(); renderDashboardEvents(); },
  err=>{
    var code=(err&&err.code)||'';
    console.error('[materials] listener failed:', code, err&&err.message);
    var hint = code==='permission-denied'
      ? 'Сесія застаріла або немає прав — спробуйте увійти знову.'
      : 'Перевірте зʼєднання та оновіть сторінку.';
    document.getElementById('mats-list').innerHTML=
      '<div class="empty"><div class="emo"><i class=ic-triangle-alert></i></div><p>Не вдалося завантажити матеріали'+
      (code?' ('+escHtml(code)+')':'')+'</p>'+
      '<p style="font-size:11px;color:var(--text2);margin-top:4px;">'+escHtml(hint)+'</p></div>';
  });
  unsubs.push(unsub);
}
function filterMats(q) { renderMats(cachedMats,(q||'').toLowerCase()); }
function renderMats(list,q='') {
  const el=document.getElementById('mats-list');
  const items=q?list.filter(m=>(m.name||'').toLowerCase().includes(q)||(m.subject||'').toLowerCase().includes(q)):list;
  // "Нічого не знайдено" і "нічого немає" — різні речі: за пошуку,
  // який нічого не дав, повідомлення про порожню теку збиває з пантелику.
  if(!items.length){
    el.innerHTML = q
      ? '<div class="empty"><div class="emo"><i class=ic-search></i></div><p>За запитом нічого не знайдено</p></div>'
      : '<div class="empty"><div class="emo"><i class=ic-file-text></i></div><p>Матеріалів ще немає</p></div>';
    return;
  }
  el.innerHTML='<div class="file-list">'+items.map(m=>
    '<div class="file-item">'+
    '<div class="file-ext eo"><i class=ic-file-text></i></div>'+
    '<div class="file-info"><div class="file-name">'+escHtml(m.name||'')+'</div>'+
    '<div class="file-meta">'+escHtml(m.subject||'')+(m.desc?' • '+escHtml(m.desc):'')+'</div></div>'+
    '<div class="file-actions">'+
      (m.desc&&/^https?:\/\//i.test(m.desc)?'<a href="'+escHtml(m.desc)+'" target="_blank" rel="noopener noreferrer"><button class="btn a"><i class=ic-link></i></button></a>':'')+
      (_canRemove(m)?'<button class="btn d" onclick="rmMat(this.dataset.id)" data-id="'+escHtml(m.id)+'"><i class=ic-trash-2></i></button>':'')+
    '</div></div>'
  ).join('')+'</div>';
}

var _groupModalMode = 'create';
var _groupEditId = null;

function groupModalAction() {
  if(_groupModalMode === 'edit' && _groupEditId) _doEditGroup(_groupEditId);
  else createGroup();
}

async function _doEditGroup(id) {
  const name = document.getElementById('gn').value.trim();
  const faculty = document.getElementById('gf').value.trim();
  const course = parseInt(document.getElementById('gc').value)||1;
  if(!name) return;
  const now = new Date();
  const acadYear = now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
  const entryYear = course <= 4 ? acadYear - course + 1 : null;
  const manualCourse = course > 4 ? course : null;
  const {doc, updateDoc} = window._fb;
  await updateDoc(doc(window._db,'groups',id), {name, faculty, course, entryYear, manualCourse});
  closeModal('add-group');
  ['gn','gf','gc'].forEach(i=>document.getElementById(i).value='');
}

function showModal(id) {
  if(id==='add-group') {
    _groupModalMode = 'create'; _groupEditId = null;
    document.querySelector('#modal-add-group h3').textContent = 'Створити групу';
    document.getElementById('group-modal-btn').textContent = 'Створити';
  }
  document.getElementById('modal-'+id).classList.add('show');
}
function closeModal(id) { document.getElementById('modal-'+id).classList.remove('show'); }
async function addMat() {
  const name=document.getElementById('mn').value.trim();
  const subject=document.getElementById('ms').value.trim();
  const desc=document.getElementById('md').value.trim();
  if(!name){ alert('Введіть назву матеріалу'); return; }
  if(!window._db || !window._fb){ alert('Firebase ще не готовий — спробуйте за мить.'); return; }
  if(!group || !group.id){ alert('Спочатку потрібно увійти у групу.'); return; }
  const {collection,addDoc}=window._fb;
  try {
    await addDoc(collection(window._db,'materials'),{groupId:group.id,groupName:group.name,name,subject,desc,uploader:userData.fullname||'?',uid:String(userData.userid),createdAt:Date.now()});
  } catch(e) {
    // Раніше помилка тут нікуди не йшла: вікно не закривалося, поля не
    // очищалися, і людина просто натискала "Створити" без жодної реакції.
    console.error('[materials] could not add:', (e && e.code) || '', e && e.message);
    alert(e && e.code === 'permission-denied'
      ? 'Немає прав додавати матеріали. Можливо, сесія застаріла — увійдіть знову.'
      : 'Не вдалося додати матеріал: ' + ((e && e.message) || 'помилка'));
    return;   // вікно лишається відкритим, набраний текст не втрачається
  }
  logAdminAction('add_material', subject ? name + ' (' + subject + ')' : name);
  closeModal('add-mat');
  ['mn','ms','md'].forEach(id=>document.getElementById(id).value='');
}
async function rmMat(id) {
  if(!confirm('Видалити матеріал?'))return;
  try { const {doc,deleteDoc}=window._fb; await deleteDoc(doc(window._db,'materials',id)); }
  catch(e) { alert('Помилка видалення: ' + e.message); }
}

// ── CHAT ──
function setupChatRooms() {
  const rooms=[
    {id:'group-'+group.id, label:group.name||'Група', ico:'users', sub:'Ваша група'},
    {id:'faculty-'+(group.faculty||'general'), label:'Факультет', ico:'landmark', sub:group.faculty||'Загальний'},
    {id:'university', label:'Університет', ico:'graduation-cap', sub:'Всі студенти'},
  ];
  const el=document.getElementById('chat-rooms');
  _loadChatDmRooms();
  const baseRooms = rooms.map(function(r){
    return '<div class="chat-room" onclick="openChatRoom(this.dataset.roomid,this.dataset.label)" data-roomid="'+escHtml(r.id)+'" data-label="'+escHtml(r.label)+'">'+
      '<i class=ic-'+r.ico+'></i> '+escHtml(r.label)+'<div class="chat-room-sub">'+escHtml(r.sub)+'</div></div>';
  }).join('');
  const dmRooms = _chatDmRooms.length
    ? '<div class="chat-sidebar-divider"></div><div class="chat-sidebar-caption">Особисті</div>' +
      _chatDmRooms.map(function(r){
        return '<div class="chat-room chat-dm-room" onclick="openChatRoom(this.dataset.roomid,this.dataset.label)" data-roomid="'+escHtml(r.id)+'" data-label="'+escHtml(r.label)+'">'+
          '<i class=ic-user></i> '+escHtml(r.label)+'<div class="chat-room-sub">'+escHtml(r.sub||'Особисті повідомлення')+'</div></div>';
      }).join('')
    : '';
  el.innerHTML =
    '<div class="chat-sidebar-section">'+
      baseRooms+
      '<div class="chat-sidebar-divider"></div>'+
      '<button class="chat-add-btn" onclick="openChatUserModal()">＋ Додати чат</button>'+
      dmRooms+
    '</div>';
  if(currentChatRoom) {
    document.querySelectorAll('.chat-room').forEach(function(r){
      r.classList.toggle('active', r.dataset.roomid === currentChatRoom);
    });
  }
  _renderRoomPingBadges(); // the list was just rebuilt from scratch
  _applyDynamicLayouts();
}
function _loadChatDmRooms() {
  try {
    var raw = localStorage.getItem('sh_dm_rooms');
    _chatDmRooms = raw ? JSON.parse(raw) : [];
    if(userData && userData.userid) _chatDmRooms = _chatDmRooms.filter(function(r){ return r && _isMyDm(r.id); });
  } catch(e) { _chatDmRooms = []; }
}
function _saveChatDmRooms() {
  try { localStorage.setItem('sh_dm_rooms', JSON.stringify(_chatDmRooms)); } catch(e) {}
  _saveChatDmRoomsToCloud();
}
async function _saveChatDmRoomsToCloud() {
  if(!window._db || !window._fb || !userData.userid) return;
  try {
    await window._fb.setDoc(_unihubDoc(), {
      chatMeta: { dmRooms: _chatDmRooms.slice(0,20), updatedAt: Date.now() }
    }, {merge:true});
  } catch(e) {}
}
function _mergeDmRooms(primary, incoming) {
  var map = {};
  (primary || []).concat(incoming || []).forEach(function(room){
    if(!room || !room.id) return;
    map[room.id] = Object.assign(map[room.id] || {}, room);
  });
  return Object.keys(map).map(function(k){ return map[k]; }).slice(0,20);
}
// З ким студент листується і що йому приходить у сповіщеннях, бачить лише
// він сам. Раніше це лежало в профілі users, а профілі читають усі
// студенти. Тепер — в особистому документі поруч з оцінками.
var _privateUnsub = null;
function _applyCloudRooms(meta) {
  var cloud = (meta && Array.isArray(meta.dmRooms)) ? meta.dmRooms.filter(function(r){ return r && _isMyDm(r.id); }) : [];
  var merged = _mergeDmRooms(_chatDmRooms, cloud);
  if(JSON.stringify(merged) === JSON.stringify(_chatDmRooms)) return;
  _chatDmRooms = merged;
  try { localStorage.setItem('sh_dm_rooms', JSON.stringify(_chatDmRooms)); } catch(e) {}
  setupChatRooms();
  renderDashboardSummary();
  _startGlobalMessageListener();
}
function _applyCloudNotifs(box) {
  var items = box && Array.isArray(box.items) ? box.items : null;
  if(!items || JSON.stringify(items) === JSON.stringify(notifList)) return;
  notifList = items;
  _saveNotificationsLocal();
  updateBellCount();
  renderNotifs();
}
function _startPrivateSync() {
  if(_privateUnsub || !window._db || !window._fb || !userData.userid) return;
  _privateUnsub = window._fb.onSnapshot(_unihubDoc(), function(snap){
    if(snap.metadata && snap.metadata.hasPendingWrites) return;
    var d = snap.exists() ? (snap.data() || {}) : {};
    _applyCloudRooms(d.chatMeta);
    _applyCloudNotifs(d.notifications);
  }, function(err){
    _privateUnsub = null; // після пізнього входу підпишемося знову
    console.warn('[private] sync error:', err && err.code);
  });
  _movePrivateOutOfProfile();
}
// Одноразове перенесення зі старого місця. Стираємо в профілі лише тоді,
// коли копія в особистому документі вже точно є.
async function _movePrivateOutOfProfile() {
  try {
    const { doc, getDoc, setDoc } = window._fb;
    const uid = String(userData.userid), profile = doc(window._db, 'users', uid);
    const pub = await getDoc(profile), old = pub.exists() ? (pub.data() || {}) : {};
    if(!old.chatMeta && !old.notifications) return;
    const mine = await getDoc(_unihubDoc()), have = mine.exists() ? (mine.data() || {}) : {};
    if(String(userData.userid) !== uid) return;
    const patch = {};
    if(old.chatMeta) {
      _applyCloudRooms(old.chatMeta);
      _applyCloudRooms(have.chatMeta);
      patch.chatMeta = { dmRooms: _chatDmRooms.slice(0,20), updatedAt: Date.now() };
    }
    if(old.notifications && !have.notifications) patch.notifications = old.notifications;
    if(Object.keys(patch).length) await setDoc(_unihubDoc(), patch, { merge: true });
    await setDoc(profile, { chatMeta: null, notifications: null }, { merge: true });
  } catch(e) { console.warn('[private] could not move from profile:', e && e.code || e); }
}
function _dmRoomId(uidA, uidB) {
  return 'dm-' + [String(uidA), String(uidB)].sort().join('-');
}
// Чи мій це особистий чат. На спільному комп'ютері в пам'яті браузера
// може лишитися список іншого акаунта, а база на одну чужу кімнату
// відмовляє всьому запиту — і зникли б сповіщення з усіх чатів.
function _isMyDm(roomId) {
  return String(roomId || '').split('-').slice(1).indexOf(String(userData && userData.userid || '')) !== -1;
}
function _dmOtherUid(roomId, myUid) {
  if(!roomId || String(roomId).indexOf('dm-')!==0) return null;
  var parts = String(roomId).slice(3).split('-');
  var other = parts.filter(function(p){ return p && p!==String(myUid); })[0];
  return other || null;
}
function _rememberDmRoom(user) {
  if(!user || !user.id) return;
  var roomId = _dmRoomId(userData.userid, user.id);
  var existing = _chatDmRooms.find(function(r){ return r.id === roomId; });
  if(existing) {
    existing.label = user.name || existing.label;
    existing.sub = user.groupName || existing.sub || 'Особисті повідомлення';
  } else {
    _chatDmRooms.unshift({
      id: roomId,
      label: user.name || 'Користувач',
      sub: user.groupName || 'Особисті повідомлення',
      uid: String(user.id)
    });
  }
  _chatDmRooms = _chatDmRooms.slice(0, 20);
  _saveChatDmRooms();
}
async function openChatUserModal() {
  const modal = document.getElementById('chat-user-modal');
  const list = document.getElementById('chat-user-list');
  if(!modal || !list || !window._db || !window._fb) return;
  modal.style.display = 'flex';
  document.getElementById('chat-user-search').value = '';
  list.innerHTML = '<div class="loading"><div class="spinner"></div>Завантаження...</div>';
  try {
    const {collection, getDocs} = window._fb;
    const snap = await getDocs(collection(window._db, 'users'));
    _chatUsers = snap.docs
      .map(function(d){ return {id:d.id, ...d.data()}; })
      .filter(function(u){ return String(u.id) !== String(userData.userid); })
      .sort(function(a,b){ return (a.name||'').localeCompare(b.name||'', 'uk'); });
    renderChatUserList(_chatUsers);
    setTimeout(function(){
      var inp = document.getElementById('chat-user-search');
      if(inp) inp.focus();
    }, 40);
  } catch(e) {
    list.innerHTML = '<div class="empty"><div class="emo"><i class=ic-triangle-alert></i></div><p>Не вдалося завантажити користувачів</p></div>';
  }
}
function closeChatUserModal() {
  var modal = document.getElementById('chat-user-modal');
  if(modal) modal.style.display = 'none';
}
function filterChatUserList(q) {
  q = (q || '').toLowerCase().trim();
  renderChatUserList(_chatUsers.filter(function(u){
    return !q || (u.name||'').toLowerCase().includes(q) || (u.groupName||'').toLowerCase().includes(q);
  }));
}
function renderChatUserList(users) {
  const list = document.getElementById('chat-user-list');
  if(!list) return;
  if(!users.length) {
    list.innerHTML = '<div class="empty"><div class="emo"><i class=ic-search></i></div><p>Користувачів не знайдено</p></div>';
    return;
  }
  list.innerHTML = users.map(function(u){
    var initial = ((u.name||'?')[0] || '?').toUpperCase();
    var color = ROLE_COLORS[u.role] || '#8888aa';
    return '<div class="chat-user-item" data-uid="'+escHtml(String(u.id))+'" onclick="startDirectChat(this.dataset.uid)">'+
      '<div class="chat-user-avatar" style="background:'+escHtml(color)+'">'+escHtml(initial)+'</div>'+
      '<div class="chat-user-meta">'+
        '<div class="chat-user-name">'+escHtml(u.name||'Користувач')+'</div>'+
        '<div class="chat-user-sub">'+escHtml(u.groupName||'Без групи')+'</div>'+
      '</div>'+
      '<div class="chat-user-action">Написати</div>'+
    '</div>';
  }).join('');
}
function startDirectChat(uid) {
  var user = _chatUsers.find(function(u){ return String(u.id) === String(uid); });
  if(!user) return;
  _rememberDmRoom(user);
  setupChatRooms();
  closeChatUserModal();
  openChatRoom(_dmRoomId(userData.userid, user.id), user.name || 'Особистий чат');
}
function openChatRoom(roomId, label) {
  currentChatRoom=roomId;
  _clearRoomPings(roomId); // you're looking at it now
  _cancelReply(); // clear any leftover edit/reply state and input
  _listenRoomPresence(roomId);
  var titleEl = document.getElementById('chat-room-title');
  if(titleEl) titleEl.childNodes[0].nodeValue = label;
  document.querySelectorAll('.chat-room').forEach(r=>r.classList.remove('active'));
  const activeRoom=document.querySelector('[data-roomid="'+roomId+'"]');
  if(activeRoom) activeRoom.classList.add('active');
  if(chatUnsub) chatUnsub();
  subscribePinned(roomId);
  const {collection,query,where,onSnapshot,limit}=window._fb;
  const q=query(collection(window._db,'messages'),where('room','==',roomId),limit(50));
  chatUnsub=onSnapshot(q,snap=>{
    const msgs=snap.docs.map(d=>_cleanMsg(d.id,d.data())).sort((a,b)=>a.ts-b.ts);
    renderMessages(msgs);
  }, err=>{ document.getElementById('chat-msgs').innerHTML='<div class="empty"><div class="emo"><i class=ic-triangle-alert></i></div><p>Помилка завантаження чату</p></div>'; });
}

function _highlightMentions(text, myName, myNickname) {
  return text.replace(/@([\wЀ-ӿІіЇїЄєҐґʼ'-]+(?:\s[\wЀ-ӿІіЇїЄєҐґʼ'-]+){0,2})/g, (match, name) => {
    const isMe = (myName && myName.toLowerCase().includes(name.toLowerCase()))
      || (myNickname && myNickname.toLowerCase()===name.toLowerCase());
    return `<span class="mention${isMe?' me':''}">${match}</span>`;
  });
}

var _mentionActive = false, _mentionStart = 0, _mentionQuery = '';
var _currentRoomMsgsCache = [];
function _getChatMembers() {
  // Dedup by sender uid, keeping only their most recent author name - so
  // someone who used to send under their real name and now has a nickname
  // shows up once, under whatever name they're currently using.
  var byUid = {};
  (_currentRoomMsgsCache||[]).forEach(function(m){
    if(!m.uid || !m.author) return;
    if(!byUid[m.uid] || (m.ts||0) >= (byUid[m.uid].ts||0)) byUid[m.uid] = {author:m.author, ts:m.ts||0};
  });
  return Object.keys(byUid).map(function(uid){ return byUid[uid].author; });
}

function _showMentionPopup(query) {
  let popup = document.getElementById('mention-popup');
  const members = _getChatMembers().filter(n => n.toLowerCase().startsWith(query.toLowerCase()));
  if(!members.length) { _hideMentionPopup(); return; }
  if(!popup) {
    popup = document.createElement('div');
    popup.id = 'mention-popup';
    popup.className = 'mention-popup';
    const wrap = document.querySelector('.chat-input-wrap');
    wrap.style.position = 'relative';
    wrap.appendChild(popup);
  }
  popup.innerHTML = members.map(n =>
    `<div class="mention-item" onclick="_insertMention('${escJs(n)}')">
      <div class="mav">${escHtml(n[0].toUpperCase())}</div>
      ${escHtml(n)}
    </div>`
  ).join('');
  popup.style.display = 'block';
  _mentionActive = true;
}

function _hideMentionPopup() {
  const p = document.getElementById('mention-popup');
  if(p) p.style.display = 'none';
  _mentionActive = false;
}

function _insertMention(name) {
  const inp = document.getElementById('chat-inp');
  const val = inp.value;
  inp.value = val.slice(0, _mentionStart) + '@' + name + ' ' + val.slice(_mentionStart + _mentionQuery.length + 1);
  inp.focus();
  _hideMentionPopup();
}

const REACTION_EMOJIS = ['👍','❤️','😂','🔥','👏','😮','😢','🎉'];

// Повідомлення в базу пише будь-хто зі студентів, і не обов'язково цим
// сайтом, тож форму перевіряємо на вході: рядки — рядками, час — числом,
// реакції — лише з нашого набору, файл — лише вкладений у саме
// повідомлення. Інакше одне криве повідомлення ламало б чат усім.
function _cleanMsg(id, d) {
  d = d || {};
  var str = function(v, n) { return typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, n) : ''; };
  var out = {
    id: String(id), room: str(d.room, 200), uid: str(d.uid, 60), toUid: str(d.toUid, 60),
    author: str(d.author, 120), text: str(d.text, 20000), ts: Number(d.ts) || 0, edited: !!d.edited, reactions: {}
  };
  if(d.reactions && typeof d.reactions === 'object') Object.keys(d.reactions).slice(0, 500).forEach(function(u) {
    if(REACTION_EMOJIS.indexOf(d.reactions[u]) !== -1) out.reactions[u] = d.reactions[u];
  });
  if(d.replyTo && typeof d.replyTo === 'object') {
    out.replyTo = { id: str(d.replyTo.id, 100), author: str(d.replyTo.author, 120), text: str(d.replyTo.text, 200) };
    if(d.replyTo.uid != null) out.replyTo.uid = str(d.replyTo.uid, 60);
  }
  if(d.file && typeof d.file === 'object' && /^data:/i.test(str(d.file.data, 20))) {
    out.file = { name: str(d.file.name, 200), type: str(d.file.type, 100), data: String(d.file.data) };
  }
  return out;
}

function _renderReactions(m) {
  var reactions=m.reactions||{};
  var myUid=String(userData.userid);
  var grouped={};
  Object.entries(reactions).forEach(function(p){
    if(!grouped[p[1]]) grouped[p[1]]=[];
    grouped[p[1]].push(p[0]);
  });
  var html='<div class="msg-reactions">';
  var mid=escHtml(m.id||'');
  Object.entries(grouped).forEach(function(p){
    var em=p[0], uids=p[1], mine=uids.includes(myUid);
    html+='<button class="reaction-btn'+(mine?' mine':'')+'" data-mid="'+mid+'" data-em="'+escHtml(em)+'" onclick="toggleReaction(this.dataset.mid,this.dataset.em)" title="'+uids.length+' осіб">'+escHtml(em)+'<span class="rcnt">'+uids.length+'</span></button>';
  });
  html+='</div>';
  return html;
}
async function toggleReaction(msgId, emoji) {
  if(!msgId||!window._fb||!window._db) return;
  const myUid = String(userData.userid);
  const {doc, getDoc, updateDoc} = window._fb;
  const ref = doc(window._db, 'messages', msgId);
  try {
    const snap = await getDoc(ref);
    if(!snap.exists()) return;
    const reactions = snap.data().reactions || {};
    if(reactions[myUid] === emoji) delete reactions[myUid];
    else reactions[myUid] = emoji;
    await updateDoc(ref, {reactions});
  } catch(e) {}
}

var _replyTo = null;
var _editingMsgId = null;

function _setReply(msgId, msgEl) {
  _editingMsgId = null;
  var author = (msgEl.querySelector('.msg-author')||{}).textContent || 'Ви';
  var text = (msgEl.querySelector('.msg-bubble')||{}).textContent || '';
  _replyTo = {id: msgId, author: author.trim(), text: text.slice(0,80)};
  var bar = document.getElementById('reply-bar');
  if(!bar) return;
  bar.style.display = 'flex';
  document.getElementById('reply-bar-author').textContent = _replyTo.author;
  document.getElementById('reply-bar-text').textContent = _replyTo.text;
  document.getElementById('chat-inp').focus();
}

function _cancelReply() {
  _replyTo = null;
  _editingMsgId = null;
  var bar = document.getElementById('reply-bar');
  if(bar) { bar.style.display = 'none'; bar.style.borderLeftColor = ''; }
  var inp = document.getElementById('chat-inp');
  if(inp) { inp.value = ''; inp.style.height = 'auto'; }
}

var _msgTextCache = {};

function _startEditMsg(msgId, msgEl) {
  _replyTo = null;
  _editingMsgId = msgId;
  // Read from JS cache — never from DOM (avoids (ред.), reply quotes, html entities)
  var text = _msgTextCache[msgId] || '';
  var inp = document.getElementById('chat-inp');
  inp.value = text;
  inp.focus();
  var bar = document.getElementById('reply-bar');
  if(bar) {
    bar.style.display = 'flex';
    bar.style.borderLeftColor = 'var(--text2)';
    document.getElementById('reply-bar-author').textContent = 'Редагування';
    document.getElementById('reply-bar-text').textContent = text.slice(0,80);
  }
}

function _ctxReact(e, el) {
  e.preventDefault();
  var mid = el.dataset.lp; if(!mid) return;
  _openMsgMenu(e.clientX, e.clientY, mid, el);
}
function _openMsgMenuFromButton(btn, msgId) {
  var msgEl = btn && btn.closest ? btn.closest('[data-lp]') : null;
  if(!msgEl || !msgId) return;
  var rect = btn.getBoundingClientRect();
  _openMsgMenu(rect.left + rect.width / 2, rect.bottom + 8, msgId, msgEl);
}

var _lpTimer = null;
function _lpStart(e, el) {
  _lpEnd();
  var msgId = el.dataset.lp; if(!msgId) return;
  // Kill any text selection that started
  if(window.getSelection) window.getSelection().removeAllRanges();
  var t = e.touches[0];
  var startX = t.clientX, startY = t.clientY;
  _lpTimer = setTimeout(function(){
    _lpTimer = null;
    if(window.getSelection) window.getSelection().removeAllRanges();
    if(navigator.vibrate) navigator.vibrate(30);
    _openMsgMenu(startX, startY, msgId, el);
  }, 500);
}
function _lpEnd(e) {
  if(_lpTimer){ clearTimeout(_lpTimer); _lpTimer=null; }
}
function _lpMove(e, el) {
  if(!_lpTimer) return;
  var t = e.touches[0];
  if(Math.abs(t.clientX - _lpStartX) > 10 || Math.abs(t.clientY - _lpStartY) > 10) {
    _lpEnd();
  }
}
var _lpStartX = 0, _lpStartY = 0;

// Register touch events with passive:false so preventDefault works
function _attachMsgTouchEvents(container) {
  container.addEventListener('touchstart', function(e) {
    // Don't intercept taps on images — let openLightbox work
    if(e.target.tagName === 'IMG') return;
    var el = e.target.closest('[data-lp]');
    if(!el) return;
    _lpStartX = e.touches[0].clientX;
    _lpStartY = e.touches[0].clientY;
    _lpStart(e, el);
  }, {passive: false});
  container.addEventListener('touchend', function(e) {
    _lpEnd(e);
  }, {passive: true});
  container.addEventListener('touchmove', function(e) {
    var el = e.target.closest('[data-lp]');
    if(el) _lpMove(e, el);
  }, {passive: true});
  container.addEventListener('contextmenu', function(e) {
    if(e.target.tagName === 'IMG') return;
    var el = e.target.closest('[data-lp]');
    if(el) { e.preventDefault(); _ctxReact(e, el); }
  });
  container.addEventListener('selectstart', function(e) {
    if(_lpTimer) e.preventDefault();
  });
}

function _closeMsgMenu() {
  var m = document.getElementById('msg-ctx-menu'); if(m) m.remove();
  var o = document.getElementById('msg-ctx-overlay'); if(o) o.remove();
}

function _openMsgMenu(cx, cy, msgId, msgEl) {
  _closeMsgMenu();
  var isMe = msgEl && msgEl.classList.contains('me');
  var msgText = (msgEl && msgEl.querySelector('.msg-bubble') || {}).textContent || '';

  var overlay = document.createElement('div');
  overlay.id = 'msg-ctx-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:1000;';
  overlay.onclick = _closeMsgMenu;
  document.body.appendChild(overlay);

  var menu = document.createElement('div');
  menu.id = 'msg-ctx-menu';
  menu.className = 'msg-ctx-menu';

  var emoRow = document.createElement('div');
  emoRow.className = 'msg-ctx-emojis';
  REACTION_EMOJIS.forEach(function(em){
    var btn = document.createElement('button');
    btn.className = 'msg-ctx-emoji-btn';
    btn.textContent = em;
    btn.onclick = function(){ _closeMsgMenu(); toggleReaction(msgId, em); };
    emoRow.appendChild(btn);
  });
  menu.appendChild(emoRow);

  var sep = document.createElement('div');
  sep.className = 'msg-ctx-sep';
  menu.appendChild(sep);

  _ctxItem(menu, '<i class=ic-reply></i>', 'Відповісти', function(){ _closeMsgMenu(); _setReply(msgId, msgEl); });
  _ctxItem(menu, '<i class=ic-clipboard-list></i>', 'Копіювати', function(){ _closeMsgMenu(); _copyMsgText(msgId); });
  if(isMe) _ctxItem(menu, '<i class=ic-pencil></i>', 'Редагувати', function(){ _closeMsgMenu(); _startEditMsg(msgId, msgEl); });
  if(typeof canMod==='function' && canMod())
    _ctxItem(menu, '<i class=ic-pin></i>', 'Закріпити', function(){ _closeMsgMenu(); var auth=(msgEl.querySelector('.msg-author')||{}).textContent||(isMe?(userData.fullname||'?'):'?'); pinMessage(msgId, msgText.slice(0,80), auth.trim()); });
  if(isMe || (typeof canMod==='function' && canMod()))
    _ctxItem(menu, '<i class=ic-trash-2></i>', 'Видалити', function(){ _closeMsgMenu(); delMsg(msgId); }, true);

  document.body.appendChild(menu);

  var mw = menu.offsetWidth||210, mh = menu.offsetHeight||200;
  var vw = window.innerWidth, vh = window.innerHeight;
  var x = cx, y = cy;
  if(x + mw > vw - 8) x = vw - mw - 8;
  if(y + mh > vh - 8) y = vh - mh - 8;
  if(y < 8) y = 8;
  menu.style.left = x + 'px';
  menu.style.top  = y + 'px';
}

function _copyMsgText(msgId) {
  var text = _msgTextCache[msgId] || '';
  if(!text) return;
  if(navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function(){ _showCopyToast(); }).catch(function(){ _copyFallback(text); });
  } else {
    _copyFallback(text);
  }
}

function _copyFallback(text) {
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;top:-999px;left:-999px;opacity:0;';
  document.body.appendChild(ta);
  ta.focus(); ta.select();
  try { document.execCommand('copy'); _showCopyToast(); } catch(e) {}
  document.body.removeChild(ta);
}

function _showCopyToast() {
  var t = document.getElementById('copy-toast');
  if(!t) {
    t = document.createElement('div');
    t.id = 'copy-toast';
    t.style.cssText = 'position:fixed;bottom:90px;left:50%;transform:translateX(-50%);background:var(--card);border:1px solid var(--border);border-radius:10px;padding:8px 16px;font-size:13px;font-weight:600;color:var(--text);z-index:9999;box-shadow:0 4px 20px rgba(0,0,0,.3);pointer-events:none;transition:opacity .3s;';
    document.body.appendChild(t);
  }
  t.textContent = 'Скопійовано';
  t.style.opacity = '1';
  clearTimeout(t._timer);
  t._timer = setTimeout(function(){ t.style.opacity = '0'; }, 1500);
}

function _ctxItem(menu, icon, label, fn, danger) {
  var el = document.createElement('div');
  el.className = 'msg-ctx-item' + (danger ? ' msg-ctx-danger' : '');
  el.innerHTML = '<span>'+icon+'</span> '+label;
  el.onclick = fn;
  menu.appendChild(el);
}

var _pinnedUnsub = null;
var _currentPinnedMsg = null;

async function pinMessage(msgId, msgText, author) {
  if(!canMod()) return;
  if(!window._fb||!window._db) return;
  const {doc, setDoc} = window._fb;
  try {
    await setDoc(doc(window._db,'pinned',currentChatRoom), {
      msgId, text: msgText, author, pinnedBy: userData.fullname||'?', ts: Date.now()
    });
  } catch(e) {}
}

async function unpinMessage() {
  if(!canMod()) return;
  if(!window._fb||!window._db) return;
  const {doc, deleteDoc} = window._fb;
  try { await deleteDoc(doc(window._db,'pinned',currentChatRoom)); } catch(e) {}
}

function subscribePinned(roomId) {
  if(_pinnedUnsub) { _pinnedUnsub(); _pinnedUnsub=null; }
  const {doc, onSnapshot} = window._fb;
  _pinnedUnsub = onSnapshot(doc(window._db,'pinned',roomId), snap => {
    const bar = document.getElementById('pinned-bar');
    if(!bar) return;
    if(snap.exists()) {
      const d = snap.data();
      _currentPinnedMsg = d;
      bar.style.display = 'flex';
      bar.querySelector('.pinned-bar-text').textContent = (d.author?d.author+': ':'') + (d.text||'');
    } else {
      _currentPinnedMsg = null;
      bar.style.display = 'none';
    }
  });
}

// Telegram-style timestamp: today -> just time, yesterday -> "Вчора", older -> short date (+ year if not current year)
function _chatTimeLabel(ts){
  if(!ts) return '';
  const d=new Date(ts), now=new Date();
  const dayMs=24*60*60*1000;
  const dOnly=new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime();
  const nowOnly=new Date(now.getFullYear(),now.getMonth(),now.getDate()).getTime();
  const diffDays=Math.round((nowOnly-dOnly)/dayMs);
  const time=d.toLocaleTimeString('uk-UA',{hour:'2-digit',minute:'2-digit'});
  if(diffDays===0) return time;
  if(diffDays===1) return 'Вчора';
  const dateOpts=d.getFullYear()===now.getFullYear() ? {day:'numeric',month:'short'} : {day:'numeric',month:'short',year:'numeric'};
  return d.toLocaleDateString('uk-UA',dateOpts);
}

function renderMessages(msgs) {
  const el=document.getElementById('chat-msgs');
  _currentRoomMsgsCache = msgs;
  if(!msgs.length){
    el.innerHTML='<div class="empty"><div class="emo"><i class=ic-message-circle></i></div><p>Повідомлень ще немає</p></div>';
    return;
  }
  var _isDmRoom = String(currentChatRoom||'').indexOf('dm-')===0;
  el.innerHTML=msgs.map((m,idx)=>{
    const isMe=m.uid===String(userData.userid);
    const t=_chatTimeLabel(m.ts);
    const canDel = canMod() || m.uid===String(userData.userid);
    // Telegram-style grouping: only show the author name / extra gap when the
    // sender changes (or a new day starts) compared to the previous message.
    const prevM=idx>0?msgs[idx-1]:null;
    const sameSenderAsPrev = !!prevM && prevM.uid===m.uid;
    const sameDayAsPrev = !!prevM && prevM.ts && m.ts && new Date(prevM.ts).toDateString()===new Date(m.ts).toDateString();
    const isGroupStart = !(sameSenderAsPrev && sameDayAsPrev);
    // Same idea for the time label: skip it unless this is the last message
    // in a same-sender/same-minute cluster (Telegram only shows time once per cluster).
    const nextM=idx<msgs.length-1?msgs[idx+1]:null;
    const nextSameMinute = !!nextM && nextM.uid===m.uid && nextM.ts && m.ts && Math.floor(nextM.ts/60000)===Math.floor(m.ts/60000);
    const showTime = !nextSameMinute;
    const fileHtml = m.file
      ? (m.file.type&&m.file.type.startsWith('image/')
          ? '<br><img src="'+escHtml(m.file.data)+'" style="max-width:220px;max-height:220px;border-radius:10px;display:block;margin-top:6px;cursor:pointer;box-shadow:0 2px 12px rgba(0,0,0,.3);transition:transform .15s;" onclick="openLightbox(this.src,\''+escJs(m.file.name||'photo')+'\')" onmouseover="this.style.transform=\'scale(1.02)\'" onmouseout="this.style.transform=\'scale(1)\'">'
          : '<br><a href="'+escHtml(m.file.data)+'" download="'+escHtml(m.file.name||'file')+'" style="display:inline-flex;align-items:center;gap:5px;padding:5px 9px;background:rgba(255,255,255,.07);border-radius:7px;font-size:11px;color:var(--text);text-decoration:none;margin-top:4px;">\u{1F4C4} '+escHtml(m.file.name||'Файл')+'</a>')
      : '';
    const msgText = m.text ? _highlightMentions(escHtml(m.text), userData.fullname, userData.nickname) : '';
    const replyHtml = m.replyTo ? '<div class="msg-reply" onclick="event.stopPropagation();_scrollToMsg(\''+escJs(m.replyTo.id||'')+'\')"><b>'+escHtml(m.replyTo.author||'')+'</b> '+escHtml((m.replyTo.text||'').slice(0,60))+'</div>' : '';
    const editedMark = m.edited ? ' <span class="msg-edited-mark" style="font-size:11px;opacity:.5;font-style:italic">(ред.)</span>' : '';
    const pinBtn = (canMod()&&m.id) ? '<button class="msg-del" onclick="pinMessage(\''+escJs(m.id)+'\',\''+escJs((m.text||'').slice(0,80))+'\'  ,\''+escJs(m.author||'')+'\');" style="background:rgba(var(--ac-rgb),.12);border:1px solid rgba(var(--ac-rgb),.25);color:var(--accent);border-radius:5px;padding:2px 5px;font-size:11px;cursor:pointer;opacity:0;transition:opacity .2s;flex-shrink:0" title="Закріпити"><i class=ic-pin></i></button>' : '';
    const delBtn = (canDel&&m.id) ? '<button class="msg-del" data-id="'+escHtml(m.id)+'" onclick="delMsg(this.dataset.id)" style="background:rgba(224,80,80,.15);border:1px solid rgba(224,80,80,.3);color:var(--accent2);border-radius:5px;padding:2px 5px;font-size:11px;cursor:pointer;opacity:0;transition:opacity .2s;flex-shrink:0"><i class=ic-trash-2></i></button>' : '';
    var _mid=escHtml(m.id||'');
    var _lpA=_mid?' data-lp="'+_mid+'"':'';
    var readTickHtml = (isMe&&_isDmRoom) ? '<span class="msg-read-tick">✓</span>' : '';
    // Cache clean text for editing (strip trailing edit marks in case of old data)
    if(m.id) _msgTextCache[m.id] = (m.text||'').replace(/\s*\(ред\.\)\s*$/, '').trim();
    return '<div class="msg '+(isMe?'me':'other')+'" style="position:relative;'+(isGroupStart&&idx>0?'margin-top:10px;':'')+'" '+_lpA+' data-ts="'+(m.ts||0)+'" '+
      'onmouseenter="this.querySelectorAll(\'.msg-del\').forEach(b=>b.style.opacity=1)" '+
      'onmouseleave="this.querySelectorAll(\'.msg-del\').forEach(b=>b.style.opacity=0)">'+
      (!isMe&&isGroupStart?'<div class="msg-author">'+escHtml(m.author)+'</div>':'')+
      '<div style="display:flex;align-items:flex-end;gap:4px;'+(isMe?'flex-direction:row-reverse':'')+'">' +
        '<div class="msg-bubble">'+replyHtml+msgText+editedMark+fileHtml+'</div>'+
        '<button class="msg-touch-menu" onclick="_openMsgMenuFromButton(this,\''+escJs(m.id||'')+'\');event.stopPropagation();" title="Дії">⋯</button>'+
        pinBtn+delBtn+
      '</div>'+
      _renderReactions(m)+
      (showTime?'<div class="msg-time">'+t+readTickHtml+'</div>':'')+'</div>';
  }).join('');
  el.scrollTop=el.scrollHeight;
  // Attach touch events with passive:false (only once per container)
  if(!el._touchEventsAttached) {
    _attachMsgTouchEvents(el);
    el._touchEventsAttached = true;
  }
  msgs.forEach(function(m){ _maybePing(m, _isDmRoom); });
  if(_isDmRoom) {
    _updateReadReceiptMarks();
    if(_currentPage==='chat') {
      var latestTs = msgs.reduce(function(max,m){ return Math.max(max, m.ts||0); }, 0);
      _markDmRead(currentChatRoom, latestTs);
    }
  }
}

// Only messages newer than the watermark are ping-eligible, and each
// message id is only ever decided once — no matter how many times a room
// gets reopened or a listener resubscribes, old/already-seen messages
// never trigger the sound again. The watermark is persisted to
// localStorage (not just an in-memory Date.now()) because mobile
// browsers frequently fully discard and reload a backgrounded tab -
// an in-memory-only watermark would reset to "now" on that reload,
// silently swallowing anything that arrived while you were away.
var _pingWatermark = (function(){
  try { var saved = Number(localStorage.getItem('sh_ping_watermark')); if(saved) return saved; } catch(e) {}
  return Date.now();
})();
function _bumpPingWatermark(ts) {
  if(!ts || ts <= _pingWatermark) return;
  _pingWatermark = ts;
  try { localStorage.setItem('sh_ping_watermark', String(ts)); } catch(e) {}
}
var _pingedMsgIds = {};
function _isMentioningMe(text) {
  if(!text) return false;
  var t = text.toLowerCase();
  if(userData.nickname && t.includes('@'+userData.nickname.toLowerCase())) return true;
  if(userData.fullname && t.includes('@'+userData.fullname.split(' ')[0].toLowerCase())) return true;
  return false;
}
function _isReplyToMe(m) {
  if(!m || !m.replyTo || !m.replyTo.author) return false;
  var a = String(m.replyTo.author).trim().toLowerCase();
  return (userData.nickname && a===userData.nickname.toLowerCase())
    || (userData.fullname && a===userData.fullname.toLowerCase());
}
// window.Notification does not exist AT ALL in iOS Safari - Apple only
// exposes it to installed ("Add to Home Screen") PWAs, and only since
// 16.4. So `Notification.permission` is not a falsy read there, it is a
// ReferenceError. That throw was landing in the middle of the ping
// pipeline: the badge had already been bumped, but the notification and
// the alert sound never happened, and the exception then unwound out of
// the DM listener's loop, so every message after the first one in a
// batch was dropped too. Everything that touches the API goes through
// these two helpers now.
function _canNotify() {
  try { return typeof Notification !== 'undefined' && Notification.permission === 'granted'; }
  catch(e) { return false; }
}
// Returns the Notification so callers can wire up onclick, or null when
// the API is unavailable or refused.
function _notify(title, opts) {
  if(!_canNotify()) return null;
  try { return new Notification(title, opts || {}); } catch(e) { return null; }
}

// Human name for a room id. The ids are opaque ('group-7', 'dm-a-b'),
// and a ping that only says who pinged you is not much use without it.
function _roomLabel(roomId) {
  var id = String(roomId || '');
  if(!id) return 'Чат';
  if(id === 'university') return 'Університет';
  if(id.indexOf('group-') === 0) return ((typeof group !== 'undefined' && group.name) || 'Ваша група');
  if(id.indexOf('faculty-') === 0) return 'Факультет';
  if(id.indexOf('dm-') === 0) {
    var dm = (_chatDmRooms || []).filter(function(r){ return r && r.id === id; })[0];
    return ((dm && dm.label) || 'Особистий чат');
  }
  return id;
}

// Per-room unread ping counts, so the room list itself shows WHERE you
// were pinged. Persisted for the same reason the ping watermark is:
// mobile browsers discard backgrounded tabs, and an in-memory count
// would silently reset to zero on the reload.
var _roomPings = (function(){
  try { return JSON.parse(localStorage.getItem('sh_room_pings')) || {}; } catch(e) { return {}; }
})();
function _saveRoomPings() {
  try { localStorage.setItem('sh_room_pings', JSON.stringify(_roomPings)); } catch(e) {}
}
function _bumpRoomPing(roomId) {
  if(!roomId) return;
  // Don't badge the room you are already looking at - you saw it arrive.
  if(_currentPage === 'chat' && roomId === currentChatRoom) return;
  _roomPings[roomId] = (_roomPings[roomId] || 0) + 1;
  _saveRoomPings();
  _renderRoomPingBadges();
}
function _clearRoomPings(roomId) {
  if(!roomId || !_roomPings[roomId]) return;
  delete _roomPings[roomId];
  _saveRoomPings();
  _renderRoomPingBadges();
}
function _renderRoomPingBadges() {
  document.querySelectorAll('.chat-room').forEach(function(el){
    var n = _roomPings[el.dataset.roomid] || 0;
    var badge = el.querySelector('.chat-room-badge');
    if(!n) {
      if(badge) badge.remove();
      el.classList.remove('has-pings');
      return;
    }
    if(!badge) {
      badge = document.createElement('span');
      badge.className = 'chat-room-badge';
      el.appendChild(badge);
    }
    badge.textContent = n > 99 ? '99+' : String(n);
    el.classList.add('has-pings');
  });
}

function _maybePing(m, isDm) {
  // Never let one bad message take down the batch it arrived in: this
  // runs inside snapshot handlers and inside renderMessages' loop.
  try {
    if(!m || !m.id || _pingedMsgIds[m.id]) return;
    _pingedMsgIds[m.id] = 1;
    if(!m.ts) return;
    var isNew = m.ts > _pingWatermark;
    _bumpPingWatermark(m.ts);
    if(!isNew) return;
    if(m.uid===String(userData.userid) || !m.text) return;
    if(isDm || _isMentioningMe(m.text) || _isReplyToMe(m)) _pingNotify(m.author, m.text, isDm, m.room);
  } catch(e) { console.error('[ping] failed for message', m && m.id, e); }
}

var _chatPingCount = 0;
function _pingNotify(author,text,isDm,roomId){
  var room = _roomLabel(roomId);
  _bumpRoomPing(roomId);
  if(_currentPage!=='chat'){
    _chatPingCount++;
    var b1=document.getElementById('chat-badge');
    var b2=document.getElementById('bnav-chat-badge');
    if(b1){b1.textContent=_chatPingCount;b1.style.display='';}
    if(b2){b2.textContent=_chatPingCount;b2.style.display='';}
    // The number alone doesn't say where to look; the tooltip does.
    var where = 'Згадки: ' + Object.keys(_roomPings).map(function(id){
      return _roomLabel(id) + ' (' + _roomPings[id] + ')';
    }).join(', ');
    if(b1) b1.title = where;
    if(b2) b2.title = where;
  }
  // In a DM the room IS the person, so naming it twice reads badly.
  // Anywhere else the room is the whole point of the notification.
  var title = isDm
    ? ((author||'Хтось')+' написав(ла) вам')
    : ((author||'Хтось')+' згадав вас у ' + room);
  var n = _notify(title, {body:text.slice(0,80), tag:'mention_'+Date.now()});
  if(n && roomId) {
    n.onclick = function(){
      try {
        window.focus();
        go('chat'); setBnav('chat');
        openChatRoom(roomId, room);
      } catch(e) {}
      try { this.close(); } catch(e) {}
    };
  }
  // Sound only matters if you'd otherwise miss the message - if you're
  // already looking at the chat page you can see it arrive live.
  if(_currentPage!=='chat'){
    try{
      if(!_pingAudioCtx) _pingAudioCtx = new (window.AudioContext||window.webkitAudioContext)();
      var ctx=_pingAudioCtx;
      if(ctx.state==='suspended') ctx.resume().catch(function(){});
      function beep(freq,start,dur,vol){
        var o=ctx.createOscillator(),g=ctx.createGain();
        o.connect(g);g.connect(ctx.destination);
        o.type='triangle';
        o.frequency.setValueAtTime(freq,ctx.currentTime+start);
        g.gain.setValueAtTime(0,ctx.currentTime+start);
        g.gain.linearRampToValueAtTime(vol||0.12,ctx.currentTime+start+0.015);
        g.gain.exponentialRampToValueAtTime(0.001,ctx.currentTime+start+dur);
        o.start(ctx.currentTime+start);
        o.stop(ctx.currentTime+start+dur+0.02);
      }
      beep(660,0,0.11,0.11);
      beep(880,0.08,0.16,0.09);
    }catch(e){}
  }
}
function _clearChatBadge(){
  _chatPingCount=0;
  var b1=document.getElementById('chat-badge');
  var b2=document.getElementById('bnav-chat-badge');
  if(b1){b1.style.display='none';}
  if(b2){b2.style.display='none';}
}

// ── Global chat listener: catches new messages in ANY of the user's rooms
// (not just the one currently open) so pings work regardless of which page
// you're on. openChatRoom()'s own listener only covers the room on screen.
var _globalMsgUnsub = null;
function _globalMessageRoomIds() {
  var ids = ['group-'+(group.id||''), 'faculty-'+(group.faculty||'general'), 'university'];
  (_chatDmRooms||[]).forEach(function(r){ if(r && r.id && _isMyDm(r.id)) ids.push(r.id); });
  var seen={}, out=[];
  ids.forEach(function(id){ if(id && !seen[id]){ seen[id]=1; out.push(id); } });
  return out.slice(0,30);
}
function _startGlobalMessageListener() {
  if(!window._db || !window._fb || !userData || !userData.userid) return;
  var ids = _globalMessageRoomIds();
  if(!ids.length) return;
  if(_globalMsgUnsub) { _globalMsgUnsub(); _globalMsgUnsub=null; }
  var {collection, query, where, orderBy, limit, onSnapshot} = window._fb;
  var q = query(collection(window._db,'messages'), where('room','in',ids), orderBy('ts','desc'), limit(20));
  _globalMsgUnsub = onSnapshot(q, function(snap){
    snap.docs.map(function(d){ return _cleanMsg(d.id, d.data()); }).forEach(function(m){
      _maybePing(m, String(m.room||'').indexOf('dm-')===0);
    });
  }, function(err){ _reportListenerFailure('фонові згадки в чатах', err); });
}

// Catches a brand-new DM from someone who's never messaged you before, whose
// room id you therefore don't have bookmarked yet (so it's not in the
// room-list query above). Also adds it to your DM sidebar so it's visible.
var _incomingDmUnsub = null;
var _incomingDmProcessedIds = {};
function _startIncomingDmListener() {
  if(!window._db || !window._fb || !userData || !userData.userid) return;
  if(_incomingDmUnsub) { _incomingDmUnsub(); _incomingDmUnsub=null; }
  var {collection, query, where, orderBy, limit, onSnapshot} = window._fb;
  var q = query(collection(window._db,'messages'), where('toUid','==',String(userData.userid)), orderBy('ts','desc'), limit(20));
  _incomingDmUnsub = onSnapshot(q, function(snap){
    var msgs = snap.docs.map(function(d){ return _cleanMsg(d.id, d.data()); });
    msgs.forEach(function(m){
      if(_incomingDmProcessedIds[m.id]) return;
      _incomingDmProcessedIds[m.id] = 1;
      if(m.uid===String(userData.userid) || !m.room) return;
      if(!_chatDmRooms.some(function(r){ return r.id===m.room; })) {
        _chatDmRooms.unshift({ id:m.room, label:m.author||'Користувач', sub:'Особисті повідомлення', uid:String(m.uid) });
        _chatDmRooms = _chatDmRooms.slice(0,20);
        _saveChatDmRooms();
        if(document.getElementById('chat-rooms')) setupChatRooms();
      }
      _maybePing(m, true);
    });
  }, function(err){ _reportListenerFailure('вхідні особисті повідомлення', err); });
}

// Both listeners above used to pass an empty error callback, so if the
// subscription ever failed it failed in total silence - no pings, no
// clue why. The most likely cause is a missing Firestore composite
// index: both queries pair an equality filter with orderBy('ts') and
// Firestore refuses those ('failed-precondition') until the index
// exists, handing back an error whose message contains a one-click
// link to create it. Surface that instead of hiding it.
var _reportedListenerFailures = {};
function _reportListenerFailure(what, err) {
  var code = (err && err.code) || '';
  console.error('[chat] listener "' + what + '" failed:', code, err && err.message);
  // Both listeners get resubscribed whenever the DM room list changes;
  // report each distinct failure once so it can't spam the bell.
  if(_reportedListenerFailures[what + code]) return;
  _reportedListenerFailures[what + code] = 1;
  if(code === 'failed-precondition') {
    console.error(
      '[chat] Firestore needs a composite index for this query. ' +
      'Open the link in the message above to create it, then reload.'
    );
  }
  if(typeof addNotif === 'function') {
    addNotif('system', 'Сповіщення не працюють',
      'Не вдалося підписатися на ' + what + ' (' + (code || 'помилка') + '). Деталі — у консолі.');
  }
}

function chatKey(e) {
  if(_mentionActive) {
    if(e.key==='Escape') { _hideMentionPopup(); return; }
    if(e.key==='Enter' || e.key==='Tab') {
      const first = document.querySelector('#mention-popup .mention-item');
      if(first) { e.preventDefault(); first.click(); return; }
    }
  }
  if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendMsg();}
}
function chatInputHandler(e) {
  // Deferred to the next frame: forcing a synchronous reflow (scrollHeight)
  // on every keystroke can make some mobile keyboards (Gboard's emoji
  // panel included) drop the character that was just being composed.
  requestAnimationFrame(function(){ autoResizeChat(e.target); });
  const val = e.target.value, pos = e.target.selectionStart;
  const before = val.slice(0, pos);
  const atMatch = before.match(/@([\wЀ-ӿІіЇїЄєҐґ]*)$/);
  if(atMatch) {
    _mentionStart = before.lastIndexOf('@');
    _mentionQuery = atMatch[1];
    _showMentionPopup(_mentionQuery);
  } else {
    _hideMentionPopup();
  }
  if(val.trim()) _broadcastTyping(); else _clearTypingStatus();
}

// ── Typing indicator ──
var _typingLastSent = 0;
var _typingClearTimer = null;
function _broadcastTyping() {
  if(!window._db || !window._fb || !currentChatRoom || !userData.userid) return;
  clearTimeout(_typingClearTimer);
  _typingClearTimer = setTimeout(_clearTypingStatus, 3000);
  var now = Date.now();
  if(now - _typingLastSent < 2000) return;
  _typingLastSent = now;
  try {
    var {doc, setDoc} = window._fb;
    setDoc(doc(window._db,'presence',String(userData.userid)), {
      typing:true, typingRoom:currentChatRoom, typingAt:now
    }, {merge:true});
  } catch(e) {}
}
function _clearTypingStatus() {
  clearTimeout(_typingClearTimer);
  if(!window._db || !window._fb || !userData.userid) return;
  try {
    var {doc, setDoc} = window._fb;
    setDoc(doc(window._db,'presence',String(userData.userid)), { typing:false }, {merge:true});
  } catch(e) {}
}
function autoResizeChat(el) { el.style.height='auto'; el.style.height=Math.min(el.scrollHeight,140)+'px'; }

var _chatFile = null;
function handleChatFile(inp) {
  const file = inp.files[0];
  if(!file) return;
  if(file.size > 700*1024) { alert('Файл завеликий. Максимум 700КБ.'); inp.value=''; return; }
  if(!isSafeUploadFile(file)) { alert('Цей тип файлу не підтримується.'); inp.value=''; return; }
  _chatFile = file;
  document.getElementById('chat-file-name').textContent = '\u{1F4CE} ' + file.name;
  document.getElementById('chat-file-preview').style.display = 'flex';
  inp.value = '';
}

function handleChatPaste(e) {
  const items = ((e.clipboardData || e.originalEvent && e.originalEvent.clipboardData) || {}).items || [];
  for(const item of items) {
    if(item.type.startsWith('image/')) {
      e.preventDefault();
      const file = item.getAsFile();
      if(!file) break;
      if(file.size > 700*1024) { alert('Файл завеликий. Максимум 700КБ.'); break; }
      _chatFile = file;
      document.getElementById('chat-file-name').textContent = '\u{1F4F7} Зображення';
      document.getElementById('chat-file-preview').style.display = 'flex';
      break;
    }
  }
}

function _base64ToBlob(src) {
  try {
    const arr = src.split(','), mime = arr[0].match(/:(.*?);/)[1];
    const bstr = atob(arr[1]);
    const u8 = new Uint8Array(bstr.length);
    for(let i=0;i<bstr.length;i++) u8[i] = bstr.charCodeAt(i);
    return URL.createObjectURL(new Blob([u8], {type:mime}));
  } catch(e) { return src; }
}
function openLightbox(src, filename) {
  const lb=document.getElementById('lightbox');
  const img=document.getElementById('lightbox-img');
  const dl=document.getElementById('lightbox-download');
  const fn=document.getElementById('lightbox-filename');
  if(!lb||!img) return;
  img.src='';
  const blobUrl=src&&src.startsWith('data:')?_base64ToBlob(src):src;
  img.src=blobUrl;
  if(dl){dl.href=blobUrl;dl.download=filename||'image';}
  if(fn) fn.textContent=filename||'';
  lb.style.display='block'; lb.style.overflowY='auto';
  document.body.style.overflow='hidden'; document.body.style.position='fixed'; document.body.style.width='100%';
  document.addEventListener('keydown',_lbKey);
  lb.onclick=function(e){if(e.target===lb||e.target===lb.firstElementChild)closeLightbox();};
  const closeBtn=document.getElementById('lightbox-close');
  if(closeBtn){
    closeBtn.ontouchstart=function(e){e.stopPropagation();e.preventDefault();};
    closeBtn.ontouchend=function(e){e.stopPropagation();e.preventDefault();closeLightbox();};
    closeBtn.onclick=function(e){e.stopPropagation();closeLightbox();};
  }
  let _lbScale=1,_lbDist0=0;
  img.addEventListener('touchstart',function(e){if(e.touches.length===2)_lbDist0=Math.hypot(e.touches[0].clientX-e.touches[1].clientX,e.touches[0].clientY-e.touches[1].clientY);},{passive:true});
  img.addEventListener('touchmove',function(e){if(e.touches.length===2){const d=Math.hypot(e.touches[0].clientX-e.touches[1].clientX,e.touches[0].clientY-e.touches[1].clientY);if(_lbDist0){_lbScale=Math.min(Math.max(_lbScale*(d/_lbDist0),.5),4);img.style.transform='scale('+_lbScale+')';_lbDist0=d;}}},{passive:true});
  img.ondblclick=function(){_lbScale=_lbScale>1?1:2;img.style.transform='scale('+_lbScale+')';};
}
function closeLightbox(){
  const lb=document.getElementById('lightbox');const img=document.getElementById('lightbox-img');
  if(!lb)return;
  if(img.src&&img.src.startsWith('blob:'))URL.revokeObjectURL(img.src);
  img.src='';img.style.transform='scale(1)';lb.style.display='none';
  document.removeEventListener('keydown',_lbKey);
  // Delay restoring body scroll to prevent touchend firing on elements underneath
  setTimeout(function(){
    document.body.style.overflow='';document.body.style.position='';document.body.style.width='';
  }, 50);
}
function _lbKey(e){if(e.key==='Escape')closeLightbox();}

function clearChatFile() { _chatFile=null; document.getElementById('chat-file-preview').style.display='none'; }

function _scrollToMsg(msgId) {
  if(!msgId) return;
  var el = document.querySelector('[data-lp="'+msgId+'"]');
  if(!el) return;
  el.scrollIntoView({behavior:'smooth', block:'center'});
  el.style.transition = 'background .3s';
  el.style.background = 'rgba(var(--ac-rgb),.15)';
  setTimeout(function(){ el.style.background = ''; }, 1500);
}

// ── Online presence ──
var _presenceInterval = null;

function _startPresence() {
  if(!window._db || !window._fb || !userData) return;
  function beat() {
    try {
      const {doc, setDoc} = window._fb;
      setDoc(doc(window._db, 'presence', String(userData.userid)), {
        uid: String(userData.userid),
        name: userData.nickname || userData.fullname || '?',
        lastSeen: Date.now(),
        room: currentChatRoom || null
      }, {merge: true});
    } catch(e) {}
  }
  beat();
  if(_presenceInterval) clearInterval(_presenceInterval);
  _presenceInterval = setInterval(beat, 30000);
}

// Presence was already written by everyone every 30s but only ever read
// on the chat page. The dashboard reads the same collection - no extra
// writes - so the group can see who is around before asking in chat.
var PRESENCE_FRESH_MS = 90000;   // same window the chat page treats as online
var _onlineUnsub = null;
function _startOnlineWidget() {
  var card = document.getElementById('online-card');
  if(!card || !window._db || !window._fb) return;
  if(_guestMode) { card.style.display = 'none'; return; }
  if(_onlineUnsub) { _onlineUnsub(); _onlineUnsub = null; }
  var { collection, onSnapshot } = window._fb;
  _onlineUnsub = onSnapshot(collection(window._db, 'presence'), function(snap){
    var cutoff = Date.now() - PRESENCE_FRESH_MS;
    var me = String(userData && userData.userid || '');
    var people = snap.docs.map(function(d){ return d.data(); })
      .filter(function(p){ return p && p.lastSeen > cutoff && p.name; })
      .sort(function(a,b){
        // Yourself first, then most recently active.
        if(String(a.uid) === me) return -1;
        if(String(b.uid) === me) return 1;
        return (b.lastSeen||0) - (a.lastSeen||0);
      });
    _renderOnlineWidget(people, me);
  }, function(err){
    console.warn('[presence] online widget listener failed:', (err && err.code) || '', err && err.message);
    card.style.display = 'none';
  });
}
function _renderOnlineWidget(people, me) {
  var card = document.getElementById('online-card');
  var list = document.getElementById('online-list');
  var count = document.getElementById('online-count');
  if(!card || !list) return;
  card.style.display = '';
  if(count) count.textContent = people.length;
  if(!people.length) {
    list.innerHTML = '<div class="online-empty">Зараз нікого немає</div>';
    return;
  }
  list.innerHTML = people.map(function(p){
    var name = String(p.name || '?');
    var isMe = String(p.uid) === me;
    return '<div class="online-person"' + (isMe ? ' data-me="1"' : '') + '>' +
      '<span class="online-av">' + escHtml(name.trim().charAt(0).toUpperCase() || '?') + '</span>' +
      '<span class="online-name">' + escHtml(name) + (isMe ? ' <span class="online-you">(ви)</span>' : '') + '</span>' +
    '</div>';
  }).join('');
}

var _presenceUnsub = null;
var _dmOtherReadTs = 0;
function _listenRoomPresence(roomId) {
  if(_presenceUnsub) { _presenceUnsub(); _presenceUnsub = null; }
  var cnt = document.getElementById('chat-online-count');
  var typingEl = document.getElementById('chat-typing-indicator');
  _dmOtherReadTs = 0;
  if(!roomId) { if(cnt) cnt.style.display='none'; if(typingEl) typingEl.style.display='none'; return; }
  var isDmRoom = roomId.indexOf('dm-')===0;
  var otherUid = isDmRoom ? _dmOtherUid(roomId, userData.userid) : null;
  const {collection, onSnapshot} = window._fb;
  _presenceUnsub = onSnapshot(collection(window._db, 'presence'), function(snap) {
    var online = snap.docs.filter(function(d){
      var p = d.data(); return p.lastSeen > Date.now() - 90000;
    });
    if(cnt) {
      cnt.textContent = online.length + ' онлайн';
      cnt.style.display = online.length ? '' : 'none';
    }
    var nameMap = {};
    online.forEach(function(d){ nameMap[d.data().name] = true; });
    document.querySelectorAll('.msg-author').forEach(function(el){
      var name = el.dataset.name || el.textContent.replace('🟢','').trim();
      el.dataset.name = name;
      var dot = el.querySelector('.online-dot');
      if(nameMap[name] && !dot){
        var d = document.createElement('span');
        d.className = 'online-dot'; el.appendChild(d);
      } else if(!nameMap[name] && dot){ dot.remove(); }
    });

    if(typingEl) {
      var typingNames = snap.docs
        .filter(function(d){
          if(d.id===String(userData.userid)) return false;
          var p = d.data();
          return p.typing && p.typingRoom===roomId && p.typingAt > Date.now()-4000;
        })
        .map(function(d){ return d.data().name || 'Хтось'; });
      if(typingNames.length) {
        typingEl.textContent = typingNames.join(', ') + (typingNames.length>1 ? ' пишуть...' : ' пише...');
        typingEl.style.display = '';
      } else {
        typingEl.style.display = 'none';
      }
    }

    if(isDmRoom && otherUid) {
      var otherDoc = snap.docs.find(function(d){ return d.id===String(otherUid); });
      var p = otherDoc ? otherDoc.data() : null;
      _dmOtherReadTs = (p && p.lastRead && p.lastRead[roomId]) || 0;
      _updateReadReceiptMarks();
    }
  });
}
function _updateReadReceiptMarks() {
  document.querySelectorAll('.msg.me[data-ts]').forEach(function(el){
    var tick = el.querySelector('.msg-read-tick');
    if(!tick) return;
    var ts = Number(el.dataset.ts)||0;
    tick.textContent = (ts && ts<=_dmOtherReadTs) ? '✓✓' : '✓';
    tick.classList.toggle('read', ts && ts<=_dmOtherReadTs);
  });
}
var _lastReadSentTs = {};
async function _markDmRead(roomId, latestTs) {
  if(!window._db || !window._fb || !userData.userid || !latestTs) return;
  if((_lastReadSentTs[roomId]||0) >= latestTs) return;
  _lastReadSentTs[roomId] = latestTs;
  try {
    var {doc, updateDoc, setDoc} = window._fb;
    var ref = doc(window._db,'presence',String(userData.userid));
    var patch = {};
    patch['lastRead.'+roomId] = latestTs;
    // updateDoc() is what actually honors dot-path keys as a nested-field
    // write; set(...,{merge:true}) stores the key literally, dot and all.
    // Fall back to set() only if the presence doc doesn't exist yet.
    try { await updateDoc(ref, patch); }
    catch(e) { await setDoc(ref, {uid:String(userData.userid), lastRead:{[roomId]:latestTs}}, {merge:true}); }
  } catch(e) {}
}

window.addEventListener('resize', function() {
  _applySidebarWidth();
  _applyDynamicLayouts();
  _applyAdminDesktopLayout();
  _applyDeadlinesWidth();
});

async function sendMsg() {
  if(!currentChatRoom)return;
  const inp=document.getElementById('chat-inp');
  const text=inp.value.trim();
  if(!text&&!_chatFile)return;
  _clearTypingStatus();

  if(_editingMsgId) {
    const {doc,updateDoc}=window._fb;
    try { await updateDoc(doc(window._db,'messages',_editingMsgId),{text,edited:true}); } catch(e){}
    _cancelReply();
    return;
  }

  inp.value=''; inp.style.height='40px';
  const {collection,addDoc}=window._fb;
  let fileData=null;
  if(_chatFile) {
    fileData=await new Promise((res,rej)=>{
      const r=new FileReader();
      r.onload=ev=>res({name:_chatFile.name||'file',type:_chatFile.type||'',data:ev.target.result});
      r.onerror=rej; r.readAsDataURL(_chatFile);
    });
    clearChatFile();
  }
  const dmOtherUid = _dmOtherUid(currentChatRoom, userData.userid);
  const payload = {
    room:currentChatRoom, text:text||'',
    author:userData.nickname||userData.fullname||'?',
    uid:String(userData.userid),
    groupId:group.id,
    ts:Date.now(),
    ...(fileData?{file:fileData}:{}),
    ...(_replyTo?{replyTo:_replyTo}:{}),
    ...(dmOtherUid?{toUid:dmOtherUid}:{})
  };
  await addDoc(collection(window._db,'messages'), payload);
  _cancelReply();
}

async function delMsg(id) {
  if(!confirm(canMod() ? 'Видалити це повідомлення?' : 'Видалити своє повідомлення?')) return;
  try {
    const {doc,deleteDoc}=window._fb;
    await deleteDoc(doc(window._db,'messages',id));
    if(canMod()) logAdminAction('delete_message', 'ID: '+id);
  }
  catch(e){ alert('Помилка: '+e.message); }
}

// ── ADMIN ──
// A bare "Помилка" is unactionable - you cannot tell a permissions
// problem from a missing index from a dropped connection. Show the code
// Firestore actually returned, and explain the two that mean something
// specific here.
function _adminListError(elId, what, err){
  var code = (err && err.code) || 'unknown';
  console.error('[admin] "' + what + '" listener failed:', code, err && err.message);
  var hint = '';
  if(code === 'permission-denied') {
    // Blaming the rules is only right when the session is actually the
    // one they are written for. An anonymous session, or a user document
    // without a role, fails the very same check for a different reason.
    var info = null;
    try { info = window._authInfo ? window._authInfo() : null; } catch(e) {}
    if(info && info.isAnonymous) {
      hint = 'Сесія Firebase анонімна — правила не бачать, що ви адміністратор. Вийдіть і увійдіть знову.';
    } else if(userRole !== 'superadmin' && userRole !== 'admin') {
      hint = 'Поточна роль «' + (ROLES[userRole] || userRole) + '» не дає доступу до цієї колекції.';
    } else {
      hint = 'Правила доступу Firestore не дозволяють читати цю колекцію. Перевірте, що поле role у вашому документі users/' +
        ((userData && userData.userid) || '?') + ' на місці — правило читає саме його.';
    }
  }
  else if(code === 'failed-precondition') hint = 'Firestore потребує індексу для цього запиту — посилання у консолі.';
  var el = document.getElementById(elId);
  if(el) el.innerHTML = '<div class="empty"><p>Помилка: ' + escHtml(code) + '</p>' +
    (hint ? '<p style="font-size:11px;color:var(--text2);margin-top:4px;">' + escHtml(hint) + '</p>' : '') + '</div>';
}

function listenAdminData() {
  if(!window._db)return;
  const {collection,query,onSnapshot,orderBy,limit}=window._fb;
  onSnapshot(query(collection(window._db,'groups'),orderBy('name')),snap=>{
    const groups=snap.docs.map(d=>({id:d.id,...d.data()}));
    _adminGroups = groups;
    renderAdminGroups(groups);
    renderAdminStats();
  },err=>{ _adminListError('admin-groups-list','групи',err); });
  onSnapshot(collection(window._db,'users'),snap=>{
    const users=snap.docs.map(d=>({id:d.id,...d.data()}));
    _allAdminUsers=users;
    const q=(document.getElementById('users-search')||{value:''}).value;
    filterAdminUsers(q);
    renderAdminStats();
  },err=>{ _adminListError('admin-users-list','користувачі',err); });
  // Raised from 30: logins are far more frequent than administrative
  // actions and would otherwise push everything else out of the window.
  onSnapshot(query(collection(window._db,'auditLog'),orderBy('ts','desc'),limit(80)),snap=>{
    const entries=snap.docs.map(d=>({id:d.id,...d.data()}));
    renderAdminAuditLog(entries);
  },err=>{ _adminListError('admin-audit-log','журнал дій',err); });
}
function renderAdminAuditLog(entries) {
  const el = document.getElementById('admin-audit-log');
  if(!el) return;
  if(!entries.length){ el.innerHTML='<div class="empty"><p>Поки що порожньо</p></div>'; return; }
  el.innerHTML = entries.map(function(e){
    var label = ADMIN_ACTION_LABELS[e.action] || e.action;
    var ico = ADMIN_ACTION_ICONS[e.action] || '•';
    var time = new Date(e.ts).toLocaleString('uk-UA',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
    return '<div style="display:flex;gap:8px;padding:8px 0;border-bottom:1px solid var(--border);font-size:12px;">'+
      '<span style="flex-shrink:0;font-size:13px;line-height:1.4;">'+ico+'</span>'+
      '<div style="min-width:0;flex:1;">'+
        '<div style="word-break:break-word;"><b>'+escHtml(e.actorName||'?')+'</b> '+escHtml(label)+(e.detail?': '+escHtml(e.detail):'')+'</div>'+
        '<div style="color:var(--text2);font-size:11px;margin-top:2px;">'+escHtml(time)+'</div>'+
      '</div>'+
    '</div>';
  }).join('');
}
function renderAdminStats() {
  const el = document.getElementById('admin-stats');
  if(!el) return;
  const groupsCount = _adminGroups.length;
  const usersCount = _allAdminUsers.length;
  const filesCount = Array.isArray(cachedFiles) ? cachedFiles.length : 0;
  el.innerHTML =
    '<div class="admin-stat">'+
      '<div class="admin-stat-label"><i class=ic-users></i> <span>Користувачів</span></div>'+
      '<div class="admin-stat-value">'+usersCount+'</div>'+
    '</div>'+
    '<div class="admin-stat">'+
      '<div class="admin-stat-label"><i class=ic-school></i> <span>Груп</span></div>'+
      '<div class="admin-stat-value">'+groupsCount+'</div>'+
    '</div>'+
    '<div class="admin-stat">'+
      '<div class="admin-stat-label"><i class=ic-folder></i> <span>Файлів</span></div>'+
      '<div class="admin-stat-value">'+filesCount+'</div>'+
    '</div>'+
    _renderAdminGroupBreakdown();
}
function _renderAdminGroupBreakdown() {
  if(!_adminGroups.length) return '';
  var counts = {};
  _allAdminUsers.forEach(function(u){
    var key = u.groupId || u.groupName || '—';
    counts[key] = (counts[key]||0) + 1;
  });
  var rows = _adminGroups.map(function(g){
    return { name: g.name, count: counts[g.id] || 0 };
  }).sort(function(a,b){ return b.count - a.count; });
  if(!rows.length) return '';
  return '<div style="grid-column:1/-1;margin-top:4px;">'+
    '<div style="font-size:11px;font-weight:700;color:var(--text2);text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px;">Студентів по групах</div>'+
    rows.map(function(r){
      return '<div style="display:flex;justify-content:space-between;font-size:12px;padding:4px 0;border-bottom:1px solid var(--border);">'+
        '<span>'+escHtml(r.name)+'</span><span style="color:var(--text2);">'+r.count+'</span>'+
      '</div>';
    }).join('') +
  '</div>';
}
function renderAdminGroups(groups) {
  const el=document.getElementById('admin-groups-list');
  if(!groups.length){el.innerHTML='<div class="empty"><p>Груп ще немає</p></div>';return;}
  el.innerHTML=groups.map(g=>
    '<div class="group-item">'+
    '<div><div class="gname">'+escHtml(g.name)+'</div><div class="gcnt">'+escHtml(g.faculty||'—')+' • Курс '+escHtml(String(getGroupCourse(g)))+'</div></div>'+
    '<div style="display:flex;gap:3px;flex-shrink:0;">'+
    '<button class="btn" onclick="editGroup(this.dataset.id,this.dataset.name,this.dataset.faculty,this.dataset.course)" data-id="'+escHtml(g.id)+'" data-name="'+escHtml(g.name)+'" data-faculty="'+escHtml(g.faculty||'')+'" data-course="'+escHtml(String(g.course||'1'))+'"><i class=ic-pencil></i></button>'+
    '<button class="btn d" onclick="delGroup(this.dataset.id)" data-id="'+escHtml(g.id)+'"><i class=ic-trash-2></i></button>'+
    '</div></div>'
  ).join('');
}
function filterAdminUsers(q){ const filtered=q?_allAdminUsers.filter(u=>(u.name||'').toLowerCase().includes((q||'').toLowerCase())):_allAdminUsers; renderAdminUsers(filtered); }
function renderAdminUsers(users) {
  const el=document.getElementById('admin-users-list');
  if(!users.length){el.innerHTML='<div class="empty"><p>Користувачів ще немає</p></div>';return;}
  // Роль може бути відсутня: клієнт більше не створює це поле, і для
  // нового користувача його просто немає. Без нормалізації жоден <option>
  // не отримував selected, і список показував першу роль з ROLES —
  // тобто кожен новачок виглядав як Супер-адмін, хоча прав не мав.
  el.innerHTML=users.map(u=>{
    const role = (u.role && ROLES[u.role]) ? u.role : 'student';
    return '<div class="user-row">'+
    '<div class="uav" style="background:'+escHtml(ROLE_COLORS[role]||'#8888aa')+'">'+escHtml((u.name||'?')[0].toUpperCase())+'</div>'+
    '<div style="flex:1;min-width:0;"><div class="uname" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">'+escHtml(u.name||'?')+(u.nickname?' <span style="color:var(--text2);font-weight:400;">('+escHtml(u.nickname)+')</span>':'')+'</div>'+
    '<div style="font-size:11px;color:var(--text2);">'+escHtml(u.groupName||'')+(u.banned?' • <span style="color:var(--accent2);font-weight:700;">заблоковано</span>':'')+'</div></div>'+
    (canAdmin()?'<select class="role-sel" data-uid="'+escHtml(u.id)+'" onchange="setRole(this.dataset.uid,this.value)">'+
      Object.keys(ROLES).map(r=>'<option value="'+escHtml(r)+'"'+(role===r?' selected':'')+'>'+escHtml(ROLES[r])+'</option>').join('')+
    '</select>':'')+
    (canAdmin()?'<button class="btn ban-toggle-btn'+(u.banned?' a':' d')+'" style="font-size:11px;" data-uid="'+escHtml(u.id)+'" data-uname="'+escHtml(u.name||'')+'" data-banned="'+(u.banned?'1':'0')+'" onclick="toggleBanUser(this.dataset.uid,this.dataset.uname,this.dataset.banned===\'1\')" title="'+(u.banned?'Розблокувати':'Заблокувати')+'">'+(u.banned?'<i class=ic-circle-check></i>':'<i class=ic-ban></i>')+'</button>':'')+
    '</div>';
  }).join('');
}
async function setRole(uid,role){
  const target = _allAdminUsers.find(u=>u.id===uid);
  const {doc,updateDoc}=window._fb;
  await updateDoc(doc(window._db,'users',uid),{role});
  logAdminAction('set_role', (target?target.name:uid)+' → '+(ROLES[role]||role));
}
async function toggleBanUser(uid, uname, currentlyBanned){
  if(!currentlyBanned && !confirm('Заблокувати '+uname+'? Ця людина більше не зможе увійти на сайт.')) return;
  const newState = !currentlyBanned;
  const {doc,updateDoc}=window._fb;
  await updateDoc(doc(window._db,'users',uid),{banned:newState});
  logAdminAction(newState?'ban_user':'unban_user', uname);
}

// ── ANNOUNCEMENTS ──
async function publishAnnouncement() {
  const inp = document.getElementById('ann-text');
  const text = inp ? inp.value.trim() : '';
  const status = document.getElementById('ann-status');
  if(!text) { if(status) status.textContent = 'Введіть текст оголошення.'; return; }
  const durSel = document.getElementById('ann-duration');
  const hours = durSel ? parseInt(durSel.value) : 24;
  const publishedAt = Date.now();
  const expiresAt = hours > 0 ? publishedAt + hours*3600000 : null;
  const {doc,setDoc}=window._fb;
  await setDoc(doc(window._db,'settings','announcement'), { text, active:true, publishedAt, expiresAt });
  logAdminAction('publish_announcement', text.slice(0,80)+(hours>0?' (на '+hours+' год.)':' (без обмеження)'));
  if(status) status.textContent = 'Опубліковано ✓';
}
async function clearAnnouncement() {
  if(!confirm('Зняти поточне оголошення для всіх?')) return;
  const {doc,updateDoc}=window._fb;
  await updateDoc(doc(window._db,'settings','announcement'), { active:false });
  logAdminAction('clear_announcement');
  const status = document.getElementById('ann-status');
  if(status) status.textContent = 'Знято.';
}
function _initAnnouncementSync() {
  if(!window._db) return;
  const {doc,onSnapshot}=window._fb;
  onSnapshot(doc(window._db,'settings','announcement'), snap=>{
    if(!snap.exists()) return;
    const data = snap.data();
    const inp = document.getElementById('ann-text');
    if(inp && document.activeElement !== inp) inp.value = data.text || '';
    if(!data.active || !data.text) { _hideAnnouncementBanner(); return; }
    if(data.expiresAt && Date.now() > data.expiresAt) { _hideAnnouncementBanner(); return; }
    const dismissedAt = localStorage.getItem('sh_ann_dismissed');
    if(dismissedAt && Number(dismissedAt) === data.publishedAt) return;
    _showAnnouncementBanner(data.text, data.publishedAt);
  });
}
function _showAnnouncementBanner(text, publishedAt) {
  let banner = document.getElementById('announcement-banner');
  if(!banner) {
    banner = document.createElement('div');
    banner.id = 'announcement-banner';
    banner.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9000;background:rgba(240,192,64,.95);color:#0a0a0f;font-size:12px;font-weight:600;padding:calc(env(safe-area-inset-top, 0px) + 7px) 14px 7px;text-align:center;display:flex;align-items:center;justify-content:center;gap:8px;';
    document.body.prepend(banner);
  }
  banner.innerHTML = '<i class=ic-megaphone></i> ' + escHtml(text) + ' <button onclick="_dismissAnnouncementBanner(' + (Number(publishedAt) || 0) + ')" style="background:none;border:none;cursor:pointer;font-size:16px;line-height:1;margin-left:4px;">✕</button>';
}
function _hideAnnouncementBanner() {
  const banner = document.getElementById('announcement-banner');
  if(banner) banner.remove();
}
function _dismissAnnouncementBanner(publishedAt) {
  localStorage.setItem('sh_ann_dismissed', String(publishedAt));
  _hideAnnouncementBanner();
}
async function createGroup() {
  const name=document.getElementById('gn').value.trim();
  const faculty=document.getElementById('gf').value.trim();
  const course=parseInt(document.getElementById('gc').value)||1;
  if(!name)return;
  const {collection,addDoc}=window._fb;
  const now=new Date();
  const acadYear=now.getMonth()>=7?now.getFullYear():now.getFullYear()-1;
  const entryYear=course<=4?acadYear-course+1:null;
  const manualCourse=course>4?course:null;
  await addDoc(collection(window._db,'groups'),{name,faculty,course,entryYear,manualCourse,createdAt:Date.now()});
  closeModal('add-group');
  ['gn','gf','gc'].forEach(id=>document.getElementById(id).value='');
}
function editGroup(id,name,faculty,course){
  _groupModalMode='edit'; _groupEditId=id;
  document.getElementById('gn').value=name; document.getElementById('gf').value=faculty; document.getElementById('gc').value=course;
  document.querySelector('#modal-add-group h3').textContent='Редагувати групу';
  document.getElementById('group-modal-btn').textContent='Зберегти';
  document.getElementById('modal-add-group').classList.add('show');
}
async function delGroup(id){
  if(!confirm('Видалити групу?'))return;
  const target = _adminGroups.find(g=>g.id===id);
  const {doc,deleteDoc}=window._fb;
  await deleteDoc(doc(window._db,'groups',id));
  logAdminAction('delete_group', target?target.name:id);
}

// ── NAV ──
var PAGE_TITLES={dashboard:'Головна',deadlines:'Дедлайни',courses:'Курси',grades:'Оцінки',files:'Файли',materials:'Матеріали',chat:'Чати',admin:'Адмін-панель',calendar:'Календар',notes:'Нотатки',assistant:'Асистент',notifications:'Сповіщення'};
const PAGE_ORDER = ['dashboard','deadlines','courses','grades','calendar','assistant','chat','schedule','files','materials','notes','notifications','admin'];
let _currentPage = 'dashboard';
PAGE_TITLES.schedule = 'Розклад';

function go(name) {
  const prevName = _currentPage;
  if(prevName === name) return;
  const nextPg = document.getElementById('page-' + name);
  if(!nextPg) return;
  const isGuestLocked = _guestMode && GUEST_RESTRICTED.includes(name);
  if(!isGuestLocked) {
    const prevIdx = PAGE_ORDER.indexOf(prevName);
    const nextIdx = PAGE_ORDER.indexOf(name);
    const forward = nextIdx === -1 || prevIdx === -1 || nextIdx > prevIdx;
    const enterCls = forward ? 'pg-enter-right' : 'pg-enter-left';
    document.querySelectorAll('.page').forEach(p => {
      p.classList.remove('active','pg-enter-right','pg-enter-left');
    });
    nextPg.classList.add('active');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        nextPg.classList.add(enterCls);
        nextPg.addEventListener('animationend', () => nextPg.classList.remove(enterCls), {once:true});
      });
    });
  }
  showGuestLock(isGuestLocked, name);
  _currentPage = name;
  setBnav(document.getElementById('bn-' + name) ? name : 'more');
  // Show back arrow instead of hamburger when in chat (mobile)
  const backBtn = document.getElementById('topbar-back');
  const hamburger = document.getElementById('topbar-hamburger');
  const inChat = name === 'chat';
  if(backBtn) backBtn.style.display = inChat ? '' : 'none';
  if(hamburger) hamburger.style.display = inChat ? 'none' : '';
  const labels={dashboard:'Голов',deadlines:'Дедл',courses:'Курс',grades:'Оцін',files:'Файл',materials:'Матер',chat:'Чат',admin:'Адмін',calendar:'Календ',notes:'Нотат',assistant:'Асист',notifications:'Сповіщ'};
  document.querySelectorAll('.nav-item').forEach(n=>n.classList.toggle('active',n.textContent.trim().startsWith(labels[name]||'_')));
  document.querySelectorAll('.nav-item[data-page]').forEach(function(n){ n.classList.toggle('active', n.dataset.page === name); });
  document.getElementById('topbar-title').textContent=PAGE_TITLES[name]||name;
  if(!isGuestLocked) {
    if(name==='calendar') renderCalendar();
    if(name==='chat') _clearChatBadge();
    if(name==='assistant'||name==='notes') _loadKaTeX();
    if(name==='notes') loadNotes();
    if(name==='grades') loadGrades();
    if(name==='admin') _refreshAdminLayoutOnOpen();
    if(name==='notifications') markAllRead();
  }
  _applyDynamicLayouts();
  closeSidebar();
}
function setBnav(name){
  document.querySelectorAll('.bnav-item').forEach(b=>b.classList.remove('active'));
  const el=document.getElementById('bn-'+name);
  if(el) el.classList.add('active');
  updateBnavSlider();
}

function _ensureMovingSlider(parent, className) {
  if(!parent) return null;
  var slider = parent.querySelector('.' + className);
  if(!slider) {
    slider = document.createElement('span');
    slider.className = className + (className === 'theme-slider' ? ' floating-slider' : '');
    slider.setAttribute('aria-hidden', 'true');
    parent.insertBefore(slider, parent.firstChild);
  }
  parent.classList.add('has-slider');
  return slider;
}

function _moveSlider(parent, active, className) {
  if(!parent || !active) return;
  var slider = _ensureMovingSlider(parent, className);
  if(!slider) return;
  requestAnimationFrame(function() {
    slider.style.width = active.offsetWidth + 'px';
    slider.style.transform = 'translate3d(' + active.offsetLeft + 'px,0,0)';
    slider.style.opacity = '1';
  });
}

function updateThemeSlider() {
  var parent = document.getElementById('theme-swatches');
  if(!parent) return;
  _moveSlider(parent, parent.querySelector('.theme-swatch.active'), 'theme-slider');
}

function updateBnavSlider() {
  var parent = document.querySelector('#bottom-nav .bottom-nav-inner');
  if(!parent) return;
  _moveSlider(parent, parent.querySelector('.bnav-item.active'), 'bnav-slider');
}

function _initMovingSliders() {
  updateThemeSlider();
  updateBnavSlider();
  setTimeout(function() {
    updateThemeSlider();
    updateBnavSlider();
  }, 80);
}

window.addEventListener('resize', debounce(function() {
  updateThemeSlider();
  updateBnavSlider();
}, 120));

function topbarBack() {
  go('dashboard'); setBnav('dashboard');
}


// Swipe right to go back (from chat to dashboard)
(function() {
  var _swipeStartX = 0, _swipeStartY = 0;
  document.addEventListener('touchstart', function(e) {
    _swipeStartX = e.touches[0].clientX;
    _swipeStartY = e.touches[0].clientY;
  }, {passive: true});
  document.addEventListener('touchend', function(e) {
    if(_currentPage !== 'chat') return;
    var dx = e.changedTouches[0].clientX - _swipeStartX;
    var dy = Math.abs(e.changedTouches[0].clientY - _swipeStartY);
    // Swipe right from left edge (like iOS back gesture)
    if(_swipeStartX < 40 && dx > 60 && dy < 80) {
      go('dashboard'); setBnav('dashboard');
    }
  }, {passive: true});
})();

function openSidebar(){document.getElementById('sidebar').classList.add('open');document.getElementById('sov').classList.add('show');}
function closeSidebar(){document.getElementById('sidebar').classList.remove('open');document.getElementById('sov').classList.remove('show');}

const THEMES = {
  dark:      { icon:'<i class=ic-moon></i>', label:'Темна' },
  light:     { icon:'<i class=ic-sun></i>', label:'Світла' },
  midnight:  { icon:'<i class=ic-moon-star></i>', label:'Північ' },
  violet:    { icon:'<i class=ic-gem></i>', label:'Фіолетова' },
  forest:    { icon:'<i class=ic-leaf></i>', label:'Ліс' },
  custom:    { icon:'<i class=ic-palette></i>', label:'Своя' },
};

function setTheme(t) {
  if(!THEMES[t]) t = 'dark';
  if(t === 'custom') { _applyCustomThemeVars(); }
  document.documentElement.setAttribute('data-theme', t);
  localStorage.setItem('sh_theme', t);
  updateThemeIcon(t);
  document.querySelectorAll('.theme-swatch').forEach(el => {
    el.classList.toggle('active', el.dataset.theme === t);
  });
  updateThemeSlider();
}

// «Неон» — не окрема тема, а світіння поверх будь-якої, у її ж кольорі.
function setNeon(on) {
  document.documentElement.toggleAttribute('data-neon', !!on);
  localStorage.setItem('sh_neon', on ? '1' : '0');
  const box = document.getElementById('neon-toggle');
  if(box) box.checked = !!on;
}

function toggleTheme() {
  const keys = Object.keys(THEMES);
  const cur = document.documentElement.getAttribute('data-theme') || 'dark';
  const next = keys[(keys.indexOf(cur) + 1) % keys.length];
  setTheme(next);
}

function updateThemeIcon(t) {
  const icon = THEMES[t]?.icon || '<i class=ic-moon></i>';
  const b1 = document.getElementById('theme-btn');
  const b2 = document.getElementById('theme-btn-top');
  if(b1) b1.innerHTML = icon;
  if(b2) b2.innerHTML = icon;
}


// ── CUSTOM THEME ──
function _hexToRgbCt(hex) {
  if(!hex||hex.length<7) return {r:0,g:0,b:0};
  return {r:parseInt(hex.slice(1,3),16),g:parseInt(hex.slice(3,5),16),b:parseInt(hex.slice(5,7),16)};
}
function _isDarkCt(hex) {
  var c=_hexToRgbCt(hex);
  return (c.r*0.299+c.g*0.587+c.b*0.114)<140;
}
function _mixHex(hex,target,amt) {
  var a=_hexToRgbCt(hex),b=_hexToRgbCt(target);
  return '#'+['r','g','b'].map(function(k){return Math.round(a[k]+(b[k]-a[k])*amt).toString(16).padStart(2,'0');}).join('');
}
function _isDark(hex){return _isDarkCt(hex);}
function _lighten(hex,a){return _mixHex(hex,'#ffffff',a);}
function _darken(hex,a){return _mixHex(hex,'#000000',a);}
function _hexToRgb(hex){return _hexToRgbCt(hex);}

function _updateCtPreview() {
  var bg=(document.getElementById('ct-bg')||{value:'#0a0a18'}).value;
  var ac=(document.getElementById('ct-ac')||{value:'#f0c040'}).value;
  var dark=_isDarkCt(bg);
  var bg3=dark?_mixHex(bg,'#ffffff',.09):_mixHex(bg,'#000000',.09);
  var text=dark?'#eeeef5':'#14142a';
  var p=document.getElementById('ct-preview');
  if(!p) return;
  p.style.background=bg3; p.style.color=text;
  var t=document.getElementById('ct-prev-title'); if(t) t.style.color=text;
  var s=document.getElementById('ct-prev-sub'); if(s) s.style.color=text;
  var btn=document.getElementById('ct-prev-btn');
  if(btn){btn.style.background=ac;btn.style.color=_isDarkCt(ac)?'#fff':'#000';}
  var tag=document.getElementById('ct-prev-tag');
  if(tag){tag.style.borderColor=ac+'99';tag.style.color=ac;tag.style.background=ac+'22';}
  var sw=document.getElementById('custom-swatch');
  if(sw) sw.style.background='linear-gradient(135deg,'+bg+','+ac+'66)';
}
function ctColorChange() {
  var bg=document.getElementById('ct-bg').value;
  var ac=document.getElementById('ct-ac').value;
  var bh=document.getElementById('ct-bg-hex'); if(bh) bh.value=bg;
  var ah=document.getElementById('ct-ac-hex'); if(ah) ah.value=ac;
  _updateCtPreview();
}
function ctHexChange(which) {
  var val=document.getElementById('ct-'+which+'-hex').value;
  if(/^#[0-9a-fA-F]{6}$/.test(val)) {
    document.getElementById('ct-'+which).value=val;
    _updateCtPreview();
  }
}
function ctPreset(bg,ac) {
  document.getElementById('ct-bg').value=bg;
  var bh=document.getElementById('ct-bg-hex'); if(bh) bh.value=bg;
  document.getElementById('ct-ac').value=ac;
  var ah=document.getElementById('ct-ac-hex'); if(ah) ah.value=ac;
  _updateCtPreview();
}
function applyCtPreset(bg,ac){ctPreset(bg,ac);}
function openCustomTheme() {
  var bg=localStorage.getItem('sh_ct_bg')||'#0a0a18';
  var ac=localStorage.getItem('sh_ct_ac')||'#f0c040';
  document.getElementById('ct-bg').value=bg;
  var bh=document.getElementById('ct-bg-hex'); if(bh) bh.value=bg;
  document.getElementById('ct-ac').value=ac;
  var ah=document.getElementById('ct-ac-hex'); if(ah) ah.value=ac;
  document.getElementById('modal-custom-theme').style.display='flex';
  _updateCtPreview();
}
function closeCustomTheme() {
  document.getElementById('modal-custom-theme').style.display='none';
}
function saveCustomTheme() {
  var bg=document.getElementById('ct-bg').value;
  var ac=document.getElementById('ct-ac').value;
  localStorage.setItem('sh_ct_bg',bg);
  localStorage.setItem('sh_ct_ac',ac);
  _applyCustomThemeVars(bg,ac);
  setTheme('custom');
  closeCustomTheme();
}
function _applyCustomThemeVars(bg,ac) {
  var storedBg=localStorage.getItem('sh_ct_bg')||'#0a0a18';
  var storedAc=localStorage.getItem('sh_ct_ac')||'#f0c040';
  bg=bg||storedBg; ac=ac||storedAc;
  var dark=_isDarkCt(bg);
  var root=document.documentElement;
  root.toggleAttribute('data-ct-light',!dark);
  root.style.setProperty('--ct-bg',bg);
  root.style.setProperty('--ct-bg2',dark?_mixHex(bg,'#ffffff',.04):_mixHex(bg,'#000000',.04));
  root.style.setProperty('--ct-bg3',dark?_mixHex(bg,'#ffffff',.09):_mixHex(bg,'#000000',.09));
  root.style.setProperty('--ct-border',dark?_mixHex(bg,'#ffffff',.16):_mixHex(bg,'#000000',.16));
  root.style.setProperty('--ct-card',dark?_mixHex(bg,'#ffffff',.02):_mixHex(bg,'#ffffff',.06));
  root.style.setProperty('--ct-text',dark?'#eeeef5':'#14142a');
  root.style.setProperty('--ct-text2',dark?'#9395b8':'#5858a0');
  root.style.setProperty('--ct-ac',ac);
  var acRgb=_hexToRgbCt(ac);
  root.style.setProperty('--ct-ac-rgb',acRgb.r+','+acRgb.g+','+acRgb.b);
  root.style.setProperty('--ct-ac2',_mixHex(ac,'#000000',.2));
}
(function(){
  var st2=localStorage.getItem('sh_theme');
  if(st2==='custom') _applyCustomThemeVars();
  var sw=document.getElementById('custom-swatch');
  if(sw){
    var bg=localStorage.getItem('sh_ct_bg')||'#0a0a18';
    var ac=localStorage.getItem('sh_ct_ac')||'#f0c040';
    sw.style.background='linear-gradient(135deg,'+bg+','+ac+'66)';
  }
})();

// Тему Solarized прибрано: хто нею користувався, отримує світлу.
if(localStorage.getItem('sh_theme') === 'solarized') localStorage.setItem('sh_theme', 'light');
if(localStorage.getItem('sh_neon') === '1') setNeon(true);
const st = localStorage.getItem('sh_theme');
if(st) { document.documentElement.setAttribute('data-theme', st); updateThemeIcon(st); }
_applyUiFontScale();
document.addEventListener('DOMContentLoaded', () => {
  const cur = localStorage.getItem('sh_theme') || 'dark';
  document.querySelectorAll('.theme-swatch').forEach(el => el.classList.toggle('active', el.dataset.theme === cur));
  _initMovingSliders();
});

// ═══ CALENDAR ═══
var calDate = new Date();
var currentYear = calDate.getFullYear();
var currentMonth = calDate.getMonth();
var CAL_DAYS = ['Пн','Вт','Ср','Чт','Пт','Сб','Нд'];
var CAL_MONTHS = ['Січень','Лютий','Березень','Квітень','Травень','Червень','Липень','Серпень','Вересень','Жовтень','Листопад','Грудень'];

setInterval(() => {
  const now = new Date();
  if (now.getDate() !== calDate.getDate() || now.getMonth() !== calDate.getMonth()) {
    if (currentYear === calDate.getFullYear() && currentMonth === calDate.getMonth()) {
      calDate = now;
      currentYear = now.getFullYear();
      currentMonth = now.getMonth();
      renderCalendar();
    }
  }
}, 60000);

setInterval(() => { renderCalendar(); }, 5 * 60 * 1000);

function renderCalendar() {
  const year=calDate.getFullYear(), month=calDate.getMonth();
  document.getElementById('cal-title').textContent=CAL_MONTHS[month]+' '+year;
  const firstDay=new Date(year,month,1);
  const lastDay=new Date(year,month+1,0);
  const startDow=(firstDay.getDay()+6)%7;
  const today=new Date(); today.setHours(0,0,0,0);
  const nowTs=Date.now()/1000;
  const dlDeleted=typeof _dlDeleted!=='undefined'?_dlDeleted:[];
  const urgH=typeof _dlUrgentH!=='undefined'?_dlUrgentH:48;
  const warnD=typeof _dlWarnD!=='undefined'?_dlWarnD:7;
  const MAX_VISIBLE=4;

  function cellHtml(dateObj, otherMonth) {
    const d2=new Date(dateObj); d2.setHours(0,0,0,0);
    const isToday=d2.getTime()===today.getTime();
    const dateStr=d2.getFullYear()+'-'+String(d2.getMonth()+1).padStart(2,'0')+'-'+String(d2.getDate()).padStart(2,'0');
    const dayStart=d2.getTime()/1000, dayEnd=dayStart+86400;
    // Використовуємо ефективний due (override або оригінальний)
    const dls=allDl.filter(dl=>{
      if(dlDeleted.includes(String(dl.id))) return false;
      if(dl.submitted==='submitted') return false;
      const eff = (typeof _dlOverrides!=='undefined'&&_dlOverrides[String(dl.id)]&&_dlOverrides[String(dl.id)].due)
        ? _dlOverrides[String(dl.id)].due : dl.due;
      if(!eff) return false;
      return eff>=dayStart&&eff<dayEnd&&eff>=nowTs;
    }).map(dl=>{
      const eff = (typeof _dlOverrides!=='undefined'&&_dlOverrides[String(dl.id)]&&_dlOverrides[String(dl.id)].due)
        ? _dlOverrides[String(dl.id)].due : dl.due;
      return {...dl, due: eff};
    });
    const nts=getCalNotes(dateStr);
    const hasEvents=dls.length>0||nts.length>0;

    const allItems=[];
    nts.forEach(function(un){
      const tpfx=un.time?un.time+' ':'';
      const txt=(tpfx+un.text).length>18?(tpfx+un.text).slice(0,18)+'…':(tpfx+un.text);
      allItems.push({type:'note',html:'<div class="cal-event cal-ev-note" data-date="'+dateStr+'" data-nid="'+escHtml(un.id)+'" onclick="event.stopPropagation();openCalNoteModal(this.dataset.date,event,this.dataset.nid)" title="'+escHtml(un.text)+'"><i class=ic-pencil></i> '+escHtml(txt)+'</div>'});
    });
    dls.forEach(function(dl){
      const diff=dl.due-nowTs;
      const cls=diff<urgH*3600?'cal-ev-urgent':diff<warnD*86400?'cal-ev-soon':'cal-ev-ok';
      const name=dl.name.length>18?dl.name.slice(0,18)+'…':dl.name;
      const urlData=dl.url&&dl.url!=='#'?' data-url="'+escHtml(dl.url)+'"':'';
      allItems.push({type:'dl',html:'<div class="cal-event '+cls+'"'+urlData+' onclick="event.stopPropagation();openSafeUrl(this.dataset.url)" title="'+escHtml(dl.name)+'">'+escHtml(name)+'</div>'});
    });

    let h='<div class="cal-cell'+(otherMonth?' other-month':'')+(isToday?' today':'')+(hasEvents?' has-events':'')+'" data-date="'+dateStr+'" onclick="openCalDayPopup(this.dataset.date)">';
    h+='<div class="cal-day-num">'+d2.getDate()+'<span class="cal-add-btn" onclick="event.stopPropagation();openCalNoteModal(\''+dateStr+'\',event)" title="Додати нотатку">+</span></div>';
    allItems.slice(0,MAX_VISIBLE).forEach(function(it){ h+=it.html; });
    if(allItems.length>MAX_VISIBLE){
      const hidden=allItems.length-MAX_VISIBLE;
      h+='<div class="cal-more" onclick="event.stopPropagation();openCalDayPopup(\''+dateStr+'\')">+'+hidden+' ще</div>';
    }
    h+='</div>';
    return h;
  }

  let html='<div class="cal-grid">';
  CAL_DAYS.forEach(function(d){html+='<div class="cal-header-cell">'+d+'</div>';});
  for(let i=0;i<startDow;i++) html+=cellHtml(new Date(year,month,i-startDow+1),true);
  for(let d=1;d<=lastDay.getDate();d++) html+=cellHtml(new Date(year,month,d),false);
  const rem=(startDow+lastDay.getDate())%7;
  if(rem>0) for(let i=1;i<=7-rem;i++) html+=cellHtml(new Date(year,month+1,i),true);
  html+='</div>';
  document.getElementById('cal-grid').innerHTML=html;
}

function _closeCalPopup(){
  var p=document.getElementById('cal-popup');
  if(p)p.remove();
  var o=document.querySelector('.cal-popup-overlay');
  if(o)o.remove();
}
function openCalDayPopup(dateStr) {
  _closeCalPopup();
  const nowTs=Date.now()/1000;
  const dlDeleted=typeof _dlDeleted!=='undefined'?_dlDeleted:[];
  const urgH=typeof _dlUrgentH!=='undefined'?_dlUrgentH:48;
  const warnD=typeof _dlWarnD!=='undefined'?_dlWarnD:7;
  const d2=new Date(dateStr); d2.setHours(0,0,0,0);
  const dayStart=d2.getTime()/1000, dayEnd=dayStart+86400;
  const dls=allDl.filter(dl=>{
    if(dlDeleted.includes(String(dl.id))) return false;
    if(dl.submitted==='submitted') return false;
    const eff = (typeof _dlOverrides!=='undefined'&&_dlOverrides[String(dl.id)]&&_dlOverrides[String(dl.id)].due)
      ? _dlOverrides[String(dl.id)].due : dl.due;
    if(!eff) return false;
    return eff>=dayStart&&eff<dayEnd&&eff>=nowTs;
  }).map(dl=>{
    const eff = (typeof _dlOverrides!=='undefined'&&_dlOverrides[String(dl.id)]&&_dlOverrides[String(dl.id)].due)
      ? _dlOverrides[String(dl.id)].due : dl.due;
    return {...dl, due: eff};
  });
  const nts=getCalNotes(dateStr);
  if(!dls.length&&!nts.length) {
    openCalNoteModal(dateStr, {stopPropagation:function(){}});
    return;
  }

  const cell=document.querySelector('[data-date="'+dateStr+'"]');
  const overlay=document.createElement('div');
  overlay.className='cal-popup-overlay';
  overlay.onclick=_closeCalPopup;
  document.body.appendChild(overlay);

  const popup=document.createElement('div');
  popup.className='cal-popup';
  popup.id='cal-popup';

  const DAY_NAMES=['\u041d\u0434','\u041f\u043d','\u0412\u0442','\u0421\u0440','\u0427\u0442','\u041f\u0442','\u0421\u0431'];
  const title=document.createElement('div');
  title.className='cal-popup-title';
  title.innerHTML='<span>'+dateStr.split('-').reverse().slice(0,2).join('.')+'</span>'
    +'<span style="color:var(--text2);font-weight:400">'+DAY_NAMES[d2.getDay()]+'</span>'
    +'<button onclick="_closeCalPopup()" style="margin-left:auto;background:none;border:none;color:var(--text2);cursor:pointer;font-size:14px;padding:0 2px;">✕</button>';
  popup.appendChild(title);

  nts.forEach(function(un){
    const row=document.createElement('div');
    row.className='cal-popup-row cal-popup-note';
    row.innerHTML='<span class="cal-dot cal-dot-note" style="flex-shrink:0"></span>'
      +'<span class="cal-popup-row-text">'+(un.time?'<b>'+escHtml(un.time)+'</b> ':'')+escHtml(un.text)+'</span>'
      +'<button onclick="_closeCalPopup();openCalNoteModal(\''+dateStr+'\',{stopPropagation:function(){}},\''+escJs(un.id)+'\')" class="cal-popup-edit">\u270f\ufe0f</button>';
    popup.appendChild(row);
  });

  dls.forEach(function(dl){
    const diff=dl.due-nowTs;
    const color=diff<urgH*3600?'var(--accent2)':diff<warnD*86400?'var(--warning)':'var(--success)';
    const time=new Date(dl.due*1000).toLocaleTimeString('uk-UA',{hour:'2-digit',minute:'2-digit'});
    const row=document.createElement('div');
    row.className='cal-popup-row';
    row.innerHTML='<span class="cal-dot" style="background:'+color+';flex-shrink:0"></span>'
      +'<span class="cal-popup-row-text"><b>'+time+'</b> '+escHtml(dl.name)+'</span>'
      +(dl.url&&dl.url!=='#'?'<button data-url="'+escHtml(dl.url)+'" onclick="openSafeUrl(this.dataset.url)" class="cal-popup-edit">\u2197\ufe0f</button>':'');
    popup.appendChild(row);
  });

  const addBtn=document.createElement('div');
  addBtn.className='cal-popup-add';
  addBtn.innerHTML='+ \u0414\u043e\u0434\u0430\u0442\u0438 \u043d\u043e\u0442\u0430\u0442\u043a\u0443';
  addBtn.onclick=function(){_closeCalPopup();openCalNoteModal(dateStr,{stopPropagation:function(){}});};
  popup.appendChild(addBtn);

  document.body.appendChild(popup);

  const rect=cell?cell.getBoundingClientRect():{left:window.innerWidth/2,bottom:window.innerHeight/2};
  popup.style.cssText='position:fixed;z-index:901;';
  document.body.appendChild(popup);
  const pw=popup.offsetWidth, ph=popup.offsetHeight;
  const vw=window.innerWidth, vh=window.innerHeight;
  let left=rect.left, top=(rect.bottom||rect.top)+4;
  if(left+pw>vw-8) left=vw-pw-8;
  if(left<8) left=8;
  if(top+ph>vh-8) top=(rect.top||0)-ph-4;
  if(top<8) top=8;
  popup.style.left=left+'px';
  popup.style.top=top+'px';
}

function calPrev(){
  calDate.setMonth(calDate.getMonth()-1);
  currentYear=calDate.getFullYear(); currentMonth=calDate.getMonth();
  renderCalendar();
}
function calNext(){
  calDate.setMonth(calDate.getMonth()+1);
  currentYear=calDate.getFullYear(); currentMonth=calDate.getMonth();
  renderCalendar();
}
function calToday(){
  calDate=new Date();
  currentYear=calDate.getFullYear(); currentMonth=calDate.getMonth();
  renderCalendar();
}

// ═══ NOTES ═══
var notes=[], currentNoteId=null;

// ✅ IMPROVEMENT 7: notes cache flag — only load from localStorage once unless data changes
var _notesLoaded = false;

function loadNotes(force){
  // Only re-parse localStorage when forced or on first load
  if(!_notesLoaded || force) {
    const raw=localStorage.getItem('sh_notes_'+String(userData.userid||'local'));
    notes=raw?JSON.parse(raw):[];
    _notesLoaded = true;
  }
  renderNotesList(notes);
  renderDashboardEvents();
  renderWidgetNotes();
  const sel=document.getElementById('note-course-sel');
  sel.innerHTML='<option value="">Без курсу</option>';
  courses.forEach(c=>sel.innerHTML+='<option value="'+escHtml(c.id)+'">'+escHtml(c.shortname||c.fullname)+'</option>');
}

function saveNotesToLS(){
  localStorage.setItem('sh_notes_'+String(userData.userid||'local'),JSON.stringify(notes));
  // ✅ Invalidate cache after save so next loadNotes() re-reads
  _notesLoaded = false;
}

function renderNotesList(list){
  const el=document.getElementById('notes-container');
  if(!list.length){el.innerHTML='<div class="empty" style="width:100%"><div class="emo"><i class=ic-notebook-pen></i></div><p>Нотаток ще немає. Створіть першу!</p></div>';return;}
  el.innerHTML=list.map(n=>
    '<div class="note-card" onclick="openNote(this.dataset.id)" data-id="'+escHtml(n.id)+'">'+
    '<button class="btn note-card-del" onclick="event.stopPropagation();deleteNote(this.closest(\'[data-id]\').dataset.id)" style="font-size:11px;padding:3px 6px;"><i class=ic-trash-2></i></button>'+
    '<div class="note-card-title">'+escHtml(n.title||'Без назви')+'</div>'+
    '<div class="note-card-preview">'+escHtml((n.content||'').slice(0,200))+'</div>'+
    '<div class="note-card-meta"><span>'+escHtml(n.course||'')+'</span><span>'+new Date(n.updated||n.created).toLocaleDateString('uk-UA')+'</span></div>'+
    '</div>'
  ).join('');
}

function searchNotes(q){
  const lq=(q||'').toLowerCase();
  renderNotesList(lq?notes.filter(n=>(n.title||'').toLowerCase().includes(lq)||(n.content||'').toLowerCase().includes(lq)):notes);
}

function showNewNote(){
  currentNoteId=null;
  document.getElementById('note-title').value='';
  document.getElementById('note-md').value='';
  document.getElementById('note-preview').innerHTML='<p style="color:var(--text2);font-size:12px;">Попередній перегляд...</p>';
  document.getElementById('note-editor-overlay').classList.add('show');
}

function openNote(id){
  const n=notes.find(x=>x.id===id);
  if(!n) return;
  currentNoteId=id;
  document.getElementById('note-title').value=n.title||'';
  document.getElementById('note-md').value=n.content||'';
  document.getElementById('note-course-sel').value=n.courseId||'';
  updateNotePreview();
  document.getElementById('note-editor-overlay').classList.add('show');
}

function closeNoteEditor(){document.getElementById('note-editor-overlay').classList.remove('show');}

function saveNote(){
  const title=document.getElementById('note-title').value.trim()||'Без назви';
  const content=document.getElementById('note-md').value;
  const courseId=document.getElementById('note-course-sel').value;
  const courseSel=document.getElementById('note-course-sel');
  const courseText=courseSel.options[courseSel.selectedIndex]?.text||'';
  if(currentNoteId){
    const n=notes.find(x=>x.id===currentNoteId);
    if(n){n.title=title;n.content=content;n.courseId=courseId;n.course=courseText;n.updated=Date.now();}
  } else {
    notes.unshift({id:Date.now().toString(36)+Math.random().toString(36).slice(2),title,content,courseId,course:courseText,created:Date.now(),updated:Date.now()});
  }
  saveNotesToLS();
  renderNotesList(notes);
  closeNoteEditor();
}

function deleteNote(id){
  if(!confirm('Видалити нотатку?'))return;
  notes=notes.filter(n=>n.id!==id);
  saveNotesToLS();
  renderNotesList(notes);
}

function parseMarkdown(md){
  let s=md.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  s=s.replace(/^### (.+)$/gm,'<h3>$1</h3>');
  s=s.replace(/^## (.+)$/gm,'<h2>$1</h2>');
  s=s.replace(/^# (.+)$/gm,'<h1>$1</h1>');
  s=s.replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>');
  s=s.replace(/\*(.+?)\*/g,'<em>$1</em>');
  s=s.replace(/`([^`]+)`/g,'<code>$1</code>');
  s=s.replace(/^> (.+)$/gm,'<blockquote>$1</blockquote>');
  s=s.replace(/^- (.+)$/gm,'<li>$1</li>');
  s=s.replace(/\n\n/g,'</p><p>');
  s=s.replace(/^(?!<[hupbl])(.+)$/gm,'<p>$1</p>');
  return s;
}

function updateNotePreview(){
  const md=document.getElementById('note-md').value;
  document.getElementById('note-preview').innerHTML=md?parseMarkdown(md):'<p style="color:var(--text2)">Попередній перегляд...</p>';
}

// ═══ AI ASSISTANT ═══
var aiHistory=[];
var aiImageBase64=null, aiImageMime='image/jpeg';
var aiDocAttachment=null, aiAttachmentBusy=false;
var _pdfJsLoaded=false, _pdfJsLoading=false, _pdfJsQueue=[];
var _mammothLoaded=false, _mammothLoading=false, _mammothQueue=[];

// ── Що асистент знає про студента ────────────────────────────────────
// Дані беремо лише під питання: про пари — розклад, про бали — оцінки.
// Так відповідь точніша, коротший запит влазить у ліміт моделі, а
// особисте не їде до сервісу ШІ без потреби.
var _AI_L = 'а-яіїєґёa-z';
function _aiWord(list){ return new RegExp('(^|[^' + _AI_L + '])(' + list + ')', 'i'); }
var _AI_TOPICS = {
  schedule:  _aiWord('розклад|расписан|пар[аиуі](?![' + _AI_L + '])|пар(?![' + _AI_L + '])|занятт|занять|заняти|лекці[яїюй]|лекци|аудитор|викладач|преподават|парн|непарн|чисельник|знаменник'),
  grades:    _aiWord('оцінк|оценк|бал(?![' + _AI_L + '])|бал[иіау](?![' + _AI_L + '])|балів|балл|рейтинг|успішн|ects|модул|стипенд|борг|долг'),
  deadlines: _aiWord('дедлайн|здати|здава|здач|сдать|сдава|термін|строк|срок|завдан|задани|курсов|лабораторн|лабк|встиг|успе[тв]'),
  exams:     _aiWord('сесі|сесси|екзамен|экзамен|іспит|залік|зачет|зачёт'),
  files:     _aiWord('файл|матеріал|материал|нотатк|заметк'),
  plan:      _aiWord('план|що мені робити|що робити|что делать|з чого почати|с чего начать|сьогодні|сегодня|завтра|післязавтра|послезавтра|тижд|тижн|недел|вихідн|выходн|підготу|подготов')
};
function _aiTopics(text){
  var out = {};
  Object.keys(_AI_TOPICS).forEach(function(k){ if(_AI_TOPICS[k].test(text)) out[k] = true; });
  if(out.plan){ out.schedule = out.deadlines = out.exams = true; }
  return out;
}

// Тиждень від 28.09.2026 — парний, далі чергуються. Для наступного
// семестру відлік може бути іншим, тож після січня парність не вгадуємо.
function _aiMonday(d){
  var m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  m.setDate(m.getDate() - (m.getDay() + 6) % 7);
  return m;
}
function _aiParity(d){
  if(d < new Date(2026, 7, 31) || d >= new Date(2027, 1, 1)) return '';
  var weeks = Math.round((_aiMonday(d) - new Date(2026, 8, 28)) / 604800000);
  return weeks % 2 === 0 ? 'парний' : 'непарний';
}
var _AI_DAYS = ['Неділя','Понеділок','Вівторок','Середа','Четвер','П\'ятниця','Субота'];
function _aiDate(d){ return d.toLocaleDateString('uk-UA', {weekday:'long', day:'numeric', month:'long'}); }

var _aiSchedule = null;
async function _aiLoadSchedule(){
  if(_aiSchedule) return _aiSchedule;
  try {
    var r = await fetch('schedule/unihub.json?v=' + (typeof APP_BUILD !== 'undefined' ? APP_BUILD : '1'));
    if(r.ok) _aiSchedule = await r.json();
  } catch(e) { console.warn('[ai] schedule not loaded:', e && e.message); }
  return _aiSchedule;
}
function _aiLesson(l){
  return l.num + ') ' + (l.time || [l.start, l.end].filter(Boolean).join(' - ')) + ' ' + l.subject +
    (l.kind ? ' (' + String(l.kind).toLowerCase() + ')' : '') + (l.teacher ? ', ' + l.teacher : '') +
    (l.place ? ', ' + l.place : '') + (l.parity ? ' [' + String(l.parity).toLowerCase() + ' тиждень]' : '');
}
async function _aiScheduleText(now){
  var out = [], name = (group && group.name) || '';
  var data = await _aiLoadSchedule();
  var mine = data && data.groups && data.groups[name];
  var parity = _aiParity(now);
  if(parity) out.push('Цей тиждень ' + parity + ', наступний ' + (parity === 'парний' ? 'непарний' : 'парний') + '.');

  var w = _unihubData && _unihubData.week;
  if(w && w.items && w.items.length && +_aiMonday(new Date(w.at || 0)) === +_aiMonday(now)){
    var by = {};
    w.items.forEach(function(l){ (by[l.day] = by[l.day] || []).push(_aiLesson(l)); });
    out.push('Особистий розклад студента з UniHub на цей тиждень (найточніший):\n' +
      Object.keys(by).map(function(d){ return d + ': ' + by[d].join('; '); }).join('\n'));
  }
  if(!mine){
    out.push('Розкладу групи ' + (name || 'студента') + ' на сайті немає.');
    return out.join('\n');
  }
  var onDay = function(d){
    var p = _aiParity(d);
    var day = (mine.days || []).filter(function(x){ return String(x.day).replace(/[ʼ’`]/g, '\'') === _AI_DAYS[d.getDay()]; })[0];
    return ((day && day.lessons) || []).filter(function(l){ var q = String(l.parity || '').toLowerCase(); return !q || !p || q === p; });
  };
  [['Сьогодні', 0], ['Завтра', 1], ['Післязавтра', 2]].forEach(function(x){
    var d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + x[1]), l = onDay(d);
    out.push(x[0] + ', ' + _aiDate(d) + ': ' + (l.length ? l.map(_aiLesson).join('; ') : 'пар немає') + '.');
  });
  out.push('Увесь тиждень групи ' + name + ' (' + (data.semester || 'поточний семестр') + '; пара без позначки йде щотижня):\n' +
    (mine.days || []).map(function(d){ return d.day + ': ' + ((d.lessons || []).map(_aiLesson).join('; ') || 'пар немає'); }).join('\n'));
  out.push('Це розклад семестру' + (data.builtAt ? ', зібраний ' + new Date(data.builtAt).toLocaleDateString('uk-UA') : '') +
    '. Під час сесії, канікул і свят пар за ним може не бути.');
  return out.join('\n');
}
function _aiGradesText(){
  var g = _unihubData && _unihubData.grades;
  if(g && g.items && g.items.length){
    var mod = function(n, m){
      if(!m) return '';
      var p = [m.current && 'поточна ' + m.current, m.mk && 'МК ' + m.mk, m.total && 'разом ' + m.total, m.ects].filter(Boolean).join(', ');
      return p ? 'модуль ' + n + ': ' + p : '';
    };
    return 'Оцінки з UniHub, оновлено ' + new Date(g.at || 0).toLocaleDateString('uk-UA') +
      (g.meta && g.meta.average ? ', середній бал ' + g.meta.average : '') + ' (поточна до 60, МК до 40):\n' +
      g.items.map(function(x){
        return x.subject + (x.control ? ' [' + x.control + ']' : '') + ' — ' +
          ([mod(1, x.m1), mod(2, x.m2), x.exam && 'екзамен ' + x.exam, x.final && 'підсумок ' + x.final].filter(Boolean).join('; ') || 'оцінок ще немає');
      }).join('\n');
  }
  var own = (_grSubjects || []).map(function(s){
    var it = (s.items || []).filter(function(i){ return i.grade !== '' && i.grade != null; });
    return it.length ? s.name + ': ' + it.map(function(i){ return i.name + ' ' + i.grade + (i.max ? '/' + i.max : ''); }).join(', ') : '';
  }).filter(Boolean);
  return own.length ? 'Оцінки, які студент вписав сам:\n' + own.join('\n')
                    : 'Оцінок на сайті немає. Їх можна підтягнути з UniHub у розділі «Оцінки».';
}
function _aiDeadlinesText(now){
  var left = (allDl || []).filter(function(d){ return d && d.due && !d.submitted && (typeof _dlDeleted === 'undefined' || _dlDeleted.indexOf(String(d.id)) === -1); });
  var t = now / 1000, line = function(d){ return d.name + (d.course && d.course !== '—' ? ' [' + d.course + ']' : '') + ' — ' + fmtDate(d.due); };
  var next = left.filter(function(d){ return d.due >= t; }).slice(0, 10), late = left.filter(function(d){ return d.due < t; }).slice(-4);
  return (next.length ? 'Найближчі дедлайни:\n' + next.map(line).join('\n') : 'Найближчих дедлайнів у Moodle немає.') +
    (late.length ? '\nТермін минув, позначки про здачу немає:\n' + late.map(line).join('\n') : '');
}
function _aiExamsText(now){
  var ex = _unihubData && _unihubData.exams;
  if(!ex || !ex.items || !ex.items.length) return 'Розкладу сесії на сайті немає. Його можна підтягнути з UniHub у розділі «Оцінки».';
  return 'Сесія:\n' + ex.items.slice().sort(function(a, b){ return _unihubParseWhen(a.when) - _unihubParseWhen(b.when); }).map(function(x){
    return x.when + ' ' + x.subject + (x.type ? ' (' + x.type + ')' : '') + (x.teacher ? ', ' + x.teacher : '') + (x.room ? ', ауд. ' + x.room : '') +
      (_unihubParseWhen(x.when) < +now ? ' — уже минув' : '');
  }).join('\n');
}
async function _aiSiteContext(topics, now){
  var out = [];
  if(topics.schedule) out.push(await _aiScheduleText(now));
  if(topics.exams) out.push(_aiExamsText(now));
  if(topics.deadlines) out.push(_aiDeadlinesText(now));
  if(topics.grades) out.push(_aiGradesText());
  if(topics.files){
    var names = function(a, k){ return (a || []).slice(0, 8).map(function(x){ return x[k] || x.name || x.subject; }).filter(Boolean).join(', '); };
    out.push('Файли групи: ' + (names(cachedFiles, 'name') || 'немає') + '. Матеріали: ' + (names(cachedMats, 'name') || 'немає') +
      '. Нотатки: ' + (names(typeof notes !== 'undefined' ? notes : [], 'title') || 'немає') + '. Їхнього вмісту ти не бачиш.');
  }
  return out.join('\n\n');
}

// ── Пошук потрібних уривків ──────────────────────────────────────────
// Українські слова відмінюються, тож порівнюємо основи («сигналів» і
// «сигнали» — одне), а рідкісне слово важить більше за часте.
function _aiStems(s){
  return (String(s || '').toLowerCase().replace(/[ʼ’`]/g, '\'').match(/[a-zа-яіїєґё0-9']+/g) || [])
    .filter(function(w){ return w.length > 3 && !/^(який|яка|яке|які|якого|якій|коли|чому|треба|потрібно|можна|мені|тобі|цьому|цього|розкажи|поясни|скажи|напиши|будь|ласка|означає|таке|какой|какая|какие|когда|почему|нужно|можно|расскажи|объясни|такое|have|what|that|this|with)$/.test(w); })
    .map(function(w){ return w.length > 5 ? w.slice(0, Math.max(5, w.length - 3)) : w.slice(0, 4); })
    .filter(function(w, i, a){ return a.indexOf(w) === i; });
}
function _aiRank(texts, query){
  var stems = _aiStems(query), low = texts.map(function(t){ return ' ' + String(t).toLowerCase().replace(/[ʼ’`]/g, '\''); });
  var score = texts.map(function(){ return 0; });
  stems.forEach(function(w){
    var re = new RegExp('[^a-zа-яіїєґё0-9\']' + w, 'g');
    var n = low.map(function(t){ return (t.match(re) || []).length; });
    var df = n.filter(Boolean).length;
    if(!df) return;
    var idf = Math.log(1 + texts.length / df);
    n.forEach(function(c, i){ if(c) score[i] += idf * (c / (c + 1.2 + 0.2 * low[i].length / 1000)); });
  });
  return score;
}
// Великий документ у запит не влазить: беремо початок і те, що
// стосується питання, у порядку, як у документі.
function _aiDocExcerpt(text, query, budget){
  if(text.length <= budget) return { text: text, whole: true };
  var parts = [];
  for(var i = 0; i < text.length; i += 900) parts.push(text.slice(i, i + 1000));
  var score = _aiRank(parts, query), any = score.some(function(s){ return s > 0; });
  var room = Math.max(1, Math.floor(budget / 1010));
  var order = parts.map(function(_, i){ return i; });
  if(any) order.sort(function(a, b){ return score[b] - score[a] || a - b; });
  else order = order.filter(function(i){ return i % Math.ceil(parts.length / room) === 0; });
  var pick = [0].concat(order.filter(function(i){ return i !== 0; })).slice(0, room).sort(function(a, b){ return a - b; });
  return { whole: false, text: pick.map(function(i){ return parts[i]; }).join('\n[…]\n') };
}

function _loadPdfJs(){
  return new Promise(function(resolve, reject){
    if(window.pdfjsLib) {
      if(window.pdfjsLib.GlobalWorkerOptions) window.pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      _pdfJsLoaded = true;
      resolve();
      return;
    }
    _pdfJsQueue.push({resolve:resolve,reject:reject});
    if(_pdfJsLoading) return;
    _pdfJsLoading = true;
    var s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
    s.integrity = 'sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e';
    s.crossOrigin = 'anonymous';
    s.onload = function(){
      _pdfJsLoaded = true;
      _pdfJsLoading = false;
      if(window.pdfjsLib && window.pdfjsLib.GlobalWorkerOptions) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      }
      _pdfJsQueue.splice(0).forEach(function(item){ item.resolve(); });
    };
    s.onerror = function(err){
      _pdfJsLoading = false;
      _pdfJsQueue.splice(0).forEach(function(item){ item.reject(err || new Error('PDF loader failed')); });
    };
    document.head.appendChild(s);
  });
}

function _loadMammoth(){
  return new Promise(function(resolve, reject){
    if(window.mammoth) {
      _mammothLoaded = true;
      resolve();
      return;
    }
    _mammothQueue.push({resolve:resolve,reject:reject});
    if(_mammothLoading) return;
    _mammothLoading = true;
    var s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js';
    s.integrity = 'sha384-/cXAMbzovUIKbBERjPmR3SnPTh8siWr5lsvFYj1Uq4XP0yaJUZJmsh0YXyGv5P0y';
    s.crossOrigin = 'anonymous';
    s.onload = function(){
      _mammothLoaded = true;
      _mammothLoading = false;
      _mammothQueue.splice(0).forEach(function(item){ item.resolve(); });
    };
    s.onerror = function(err){
      _mammothLoading = false;
      _mammothQueue.splice(0).forEach(function(item){ item.reject(err || new Error('DOCX loader failed')); });
    };
    document.head.appendChild(s);
  });
}

var AI_DOC_MAX = 200000;
async function _extractPdfText(file){
  await _loadPdfJs();
  var data = await file.arrayBuffer();
  var pdf = await window.pdfjsLib.getDocument({ data: data }).promise;
  var textParts = [], size = 0;
  var pages = Math.min(pdf.numPages || 0, 150);
  for(var pageNum=1; pageNum<=pages; pageNum++){
    var page = await pdf.getPage(pageNum);
    var content = await page.getTextContent();
    var pageText = (content.items || []).map(function(item){ return item && item.str ? item.str : ''; }).join(' ').replace(/\s+/g,' ').trim();
    if(pageText){ textParts.push('[Сторінка ' + pageNum + '] ' + pageText); size += pageText.length; }
    if(size > AI_DOC_MAX) break;
  }
  return textParts.join('\n').slice(0, AI_DOC_MAX);
}

async function _extractDocxText(file){
  await _loadMammoth();
  var data = await file.arrayBuffer();
  var result = await window.mammoth.extractRawText({ arrayBuffer: data });
  return String((result && result.value) || '').replace(/\n{3,}/g, '\n\n').trim().slice(0, AI_DOC_MAX);
}

async function _extractTextFile(file){
  return String(await file.text()).replace(/\u0000/g,'').trim().slice(0, AI_DOC_MAX);
}

function _showAIDocPreview(name, meta){
  var box = document.getElementById('ai-doc-preview');
  var nameEl = document.getElementById('ai-doc-name');
  var metaEl = document.getElementById('ai-doc-meta');
  if(nameEl) nameEl.textContent = name || 'Документ';
  if(metaEl) metaEl.textContent = meta || '';
  if(box) box.style.display = 'block';
}

async function _attachAIDocument(file){
  var ext = ((file.name || '').split('.').pop() || '').toLowerCase();
  if(file.size > 6 * 1024 * 1024) {
    alert('Для асистента документ має бути до 6 МБ.');
    return;
  }
  aiAttachmentBusy = true;
  _showAIDocPreview(file.name, 'Обробка документа...');
  try {
    clearAIImg();
    var extracted = '';
    if(file.type === 'application/pdf' || ext === 'pdf') {
      extracted = await _extractPdfText(file);
    } else if(file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || ext === 'docx') {
      extracted = await _extractDocxText(file);
    } else if(file.type.indexOf('text/') === 0 || ext === 'txt') {
      extracted = await _extractTextFile(file);
    } else if(ext === 'doc') {
      throw new Error('Формат .doc поки не підтримується. Краще зберегти файл як .docx або PDF.');
    } else {
      throw new Error('Асистент зараз підтримує PDF, DOCX і TXT.');
    }
    if(!extracted) throw new Error('Не вдалося витягнути текст із документа.');
    aiDocAttachment = {
      name: file.name || 'Документ',
      type: (ext || file.type || 'document').toUpperCase(),
      text: extracted
    };
    _showAIDocPreview(aiDocAttachment.name, aiDocAttachment.type + ' • ' + extracted.length + ' символів витягнутого тексту');
  } catch(err) {
    aiDocAttachment = null;
    var box = document.getElementById('ai-doc-preview');
    if(box) box.style.display = 'none';
    alert(err && err.message ? err.message : 'Не вдалося обробити документ.');
  } finally {
    aiAttachmentBusy = false;
  }
}

// ── Normative railway documents ──────────────────────────────────────
// ПТЕ, ІСІ and ІРП are the three acts the transport-management course
// runs on. No general model knows them clause by clause, and asking one
// to recall them produces confident invention - so the full texts ship
// with the app (zakon.rada.gov.ua, CC BY 4.0) and the matching clauses
// are retrieved locally and handed to the model as source material.
// Loaded lazily: it's ~1.2MB raw, and nothing else in the app needs it.
var _railKB = null, _railKBLoading = null;
function _loadRailKB(){
  if(_railKB) return Promise.resolve(_railKB);
  if(_railKBLoading) return _railKBLoading;
  _railKBLoading = fetch('knowledge/rail-docs.json?v=' + (typeof APP_BUILD!=='undefined'?APP_BUILD:'1'))
    .then(function(r){ if(!r.ok) throw new Error('HTTP '+r.status); return r.json(); })
    .then(function(d){ _railKB = d; return d; })
    .catch(function(e){ _railKBLoading = null; console.error('[kb] rail docs failed to load:', e.message); return null; });
  return _railKBLoading;
}

// Broad on purpose: this is a railway university, and a false positive
// only costs one local lookup that finds nothing.
// NB: no \w or \b anywhere below - in JS neither covers Cyrillic, so
// `правил\w*\s+технічн` never matched "правила технічної" and `\bпте\b`
// never matched "ПТЕ".
var _CYR = '[а-яіїєґёА-ЯІЇЄҐЁ]';
var RAIL_ABBR = new RegExp('(^|[^' + _CYR.slice(1,-1) + 'a-zA-Z])(пте|ісі|ірп)([^' + _CYR.slice(1,-1) + 'a-zA-Z]|$)', 'i');
var RAIL_TOPIC = /(правил\S*\s+технічн|сигнал|світлофор|семафор|маневров|роздільн\S*\s+пункт|автоблокуванн|блок-ділянк|стрілочн|стрілк|гальмів|башмак|локомотив|вагон|поїзд|проїзд|перегін|переїзд|габарит|колійн|жезл|диспетчер|станційн|сортувальн|розпорядч|заборонн|дозвільн|червон\S*\s*вогон|вогон|наказ\s*747|наказ\s*507|наказ\s*411)/i;

// Injected on EVERY assistant turn, retrieval or not. Without it the
// model happily expanded ПТЕ as "Правила дорожнього руху" - road traffic
// rules - and invented a clause to match. Three lines is a cheap price
// for never getting the identity of the act wrong.
var RAIL_DOC_IDENTITIES =
  'ПТЕ = Правила технічної експлуатації залізниць України (наказ Мінтрансу України від 20.12.1996 № 411, z0050-97). ' +
  'ІСІ = Інструкція з сигналізації на залізницях України (наказ Мінтрансзв\'язку України від 23.06.2008 № 747). ' +
  'ІРП = Інструкція з руху поїздів і маневрової роботи на залізницях України (наказ Мінтрансзв\'язку України від 31.08.2005 № 507). ' +
  'Це залізничні акти. ПТЕ - це НЕ правила дорожнього руху.';
function _isRailTopic(text){
  var t = String(text||'');
  return RAIL_TOPIC.test(t) || RAIL_ABBR.test(t);
}

function _railClauseLabel(c){
  // A few reference-list lines start with a date, which the clause
  // parser picked up as a number. Don't cite those as clauses.
  return (c.clause && !/^\d{4}/.test(c.clause) && !/^\d{2}\.\d{2}\.\d{4}$/.test(c.clause)) ? c.clause : '';
}

function _railSearch(query, limit){
  if(!_railKB || !_railKB.chunks) return [];
  var q = String(query||'').toLowerCase();
  var docFilter = null;
  if(/пте|правил\S*\s+технічн/.test(q)) docFilter = 'ПТЕ';
  else if(/ісі|сигналізац|світлофор|семафор/.test(q)) docFilter = 'ІСІ';
  else if(/ірп|рух\S*\s+поїзд|маневров/.test(q)) docFilter = 'ІРП';
  var askedClauses = q.match(/\b\d{1,2}\.\d{1,2}(?:\.\d{1,2})?\b/g) || [];
  var rank = _aiRank(_railKB.chunks.map(function(c){ return (c.section||'') + ' ' + c.text; }), q);
  var scored = [];
  _railKB.chunks.forEach(function(c, i){
    var s = rank[i];
    if(askedClauses.indexOf(c.clause) !== -1) s += 20;
    if(!s) return;
    if(docFilter && c.doc === docFilter) s *= 1.6;
    scored.push({c:c, s:s});
  });
  scored.sort(function(a,b){ return b.s - a.s; });
  var hits = scored.slice(0, limit || 5).map(function(x){ return x.c; });
  // "Розкажи про ІРП" names a document but shares no vocabulary with it.
  // Fall back to that act's opening clauses, which are its scope.
  if(!hits.length && docFilter){
    hits = _railKB.chunks.filter(function(c){ return c.doc === docFilter; }).slice(0, 3);
  }
  return hits;
}

// The block handed to the model: verbatim clauses plus the exact act
// they came from, so a citation can be checked against the real thing.
function _railContextBlock(hits){
  if(!hits.length || !_railKB) return '';
  var byKey = {};
  (_railKB.docs||[]).forEach(function(d){ byKey[d.key] = d; });
  var body = hits.map(function(c){
    var d = byKey[c.doc] || {};
    var label = _railClauseLabel(c);
    return '--- ' + c.doc + (label ? ', п. ' + label : '') + (c.section ? ' (' + c.section + ')' : '') + '\n' + c.text;
  }).join('\n\n');
  var refs = Object.keys(byKey).map(function(k){
    return byKey[k].key + ' = ' + byKey[k].title + ' (' + byKey[k].meta + '), ' + byKey[k].url;
  }).join('\n');
  return '\n\nВИТЯГИ З ЧИННИХ НОРМАТИВНИХ АКТІВ (дослівно):\n' + body +
         '\n\nПОВНІ НАЗВИ АКТІВ:\n' + refs;
}

// ── Моделі ───────────────────────────────────────────────────────────
// Groq час від часу вимикає моделі. Список живих:
// https://console.groq.com/docs/models — і той самий перелік має бути
// дозволений у workers/groq-proxy.js.
// Йдемо згори вниз: наступна — лише коли попередня зайнята.
var AI_TEXT  = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'];
var AI_WEB   = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'];   // уміють шукати в інтернеті
var AI_PHOTO = ['qwen/qwen3.8-27b'];                            // бачить зображення

var _aiWebForced = false;
function toggleAIWeb(){
  _aiWebForced = !_aiWebForced;
  var b = document.getElementById('ai-web-btn');
  if(b){
    b.classList.toggle('on', _aiWebForced);
    b.title = _aiWebForced ? 'Пошук в інтернеті: увімкнено' : 'Пошук в інтернеті: авто';
  }
}
// Сам іде в інтернет лише за тим, чого точно немає ні на сайті, ні в
// голові моделі. «Сьогодні» і «завтра» сюди не входять: це про розклад.
var _AI_WEB_RE = _aiWord('погугл|загугл|гугл|інтернет|интернет|новин|новост|курс (валют|долар|доллар|євро|евро)|скільки (зараз )?коштує|сколько (сейчас )?стоит|яка (зараз )?ціна|погод|(розклад|расписание) (руху|поїзд|поезд|електрич|электрич|автобус)|(хто|кто) (зараз|сейчас)');
function _aiWantsWeb(text){ return _aiWebForced || _AI_WEB_RE.test(text); }

var _AI_CALC_RE = _aiWord('задач|розрахуй|розрахун|обчисл|порахуй|рассчитай|вычисли|посчитай|розв\'яж|реши|знайти|знайди|доведи|докажи');
function _aiIsCalc(text){ return _AI_CALC_RE.test(text) || /\d\s*(км|м|кг|т|с|год|хв|н|кн|вт|квт|в|а|ом|%)([^а-яіїєґ]|$)/i.test(text); }

// Проксі (workers/groq-proxy.js) пускає лише студентів, тож показуємо йому
// підтвердження входу від Firebase. Ключа Groq на сайті немає.
var _AI_PROXY = 'https://groq-proxy.dvdkunec.workers.dev';
async function _getAIToken() {
  try { return (window._getIdToken && await window._getIdToken()) || ''; } catch(e) { return ''; }
}

function setAIImage(base64,mime){
  aiDocAttachment = null;
  aiImageBase64=base64; aiImageMime=mime||'image/jpeg';
  document.getElementById('ai-img-thumb').src='data:'+aiImageMime+';base64,'+base64;
  document.getElementById('ai-img-preview').style.display='block';
  var docBox = document.getElementById('ai-doc-preview');
  if(docBox) docBox.style.display='none';
}
// Фото з телефона важить кілька мегабайтів. Зменшуємо до розміру, на
// якому дрібний текст іще читається.
async function _aiTakePhoto(file){
  aiAttachmentBusy = true;
  var url = URL.createObjectURL(file);
  try {
    var img = new Image();
    await new Promise(function(ok, no){ img.onload = ok; img.onerror = function(){ no(new Error('Не вдалося відкрити фото. Спробуй JPG або PNG.')); }; img.src = url; });
    var data = '', side = 1600, quality = 0.85;
    do {
      var k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      var x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(img, 0, 0, c.width, c.height);
      data = c.toDataURL('image/jpeg', quality).split(',')[1];
      side = Math.round(side * 0.8); quality = Math.max(0.6, quality - 0.08);
    } while(data.length > 900000 && side > 500);
    setAIImage(data, 'image/jpeg');
  } catch(e) { alert(e.message || 'Не вдалося відкрити фото.'); }
  finally { URL.revokeObjectURL(url); aiAttachmentBusy = false; }
}
async function handleAIImg(inp){
  const file=inp.files[0]; if(!file)return;
  if((file.type||'').startsWith('image/')) await _aiTakePhoto(file);
  else await _attachAIDocument(file);
  inp.value='';
}
function handleAIPaste(e){
  const items=(e.clipboardData||e.originalEvent.clipboardData).items;
  for(const item of items){
    if(item.type.startsWith('image/')){
      e.preventDefault();
      _aiTakePhoto(item.getAsFile()); break;
    }
  }
}
function clearAIImg(){
  aiImageBase64=null;
  aiDocAttachment=null;
  var imgBox = document.getElementById('ai-img-preview');
  var docBox = document.getElementById('ai-doc-preview');
  if(imgBox) imgBox.style.display='none';
  if(docBox) docBox.style.display='none';
}
function aiKey(e){if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendAI();}}

// Документ і фото лишаються в розмові: «а що там у другому пункті?»
// має працювати й після першої відповіді.
var _aiDoc = null, _aiPhoto = null, _aiPhotoTurns = 0, _aiBusy = false, _aiChatId = 0;
function aiNewChat(){
  _aiChatId++; _aiBusy = false;
  aiHistory = []; _aiDoc = null; _aiPhoto = null; _aiPhotoTurns = 0;
  clearAIImg();
  var box = document.getElementById('ai-msgs');
  while(box && box.children.length > 1) box.removeChild(box.lastChild);
  var btn = document.getElementById('ai-send');
  if(btn) btn.disabled = false;
}

function _aiSystemPrompt(o){
  var name = userData.firstname || '';
  return [
    'Ти — асистент StudentHub, сайту студентів УкрДУЗТ (Український державний університет залізничного транспорту, Харків). Допомагаєш вчитися: пояснюєш, розв\'язуєш, перевіряєш, готуєш до екзаменів.',
    'Зараз ' + _aiDate(o.now) + ' ' + o.now.getFullYear() + ' року, ' + o.now.toLocaleTimeString('uk-UA', {hour:'2-digit', minute:'2-digit'}) + '.' +
      (name ? ' Студента звати ' + name + '.' : '') + (group && group.name ? ' Група ' + group.name + (group.faculty ? ', ' + group.faculty : '') + '.' : ''),
    '',
    'ЯК ВІДПОВІДАТИ',
    '- Українською, навіть якщо питають російською. Інша мова — лише на прохання або коли треба перекласти чи виконати вправу з іноземної.',
    '- Спершу сама відповідь, потім пояснення. На просте питання вистачить одного-трьох речень. Без вступів, без переказу питання, без фраз «звертайся» наприкінці.',
    '- На «ти», просто й по суті, як старшокурсник, що добре знає предмет.',
    '- Питання нечітке, але зрозуміле — відповідай на найімовірніше. Уточнюй одним питанням лише тоді, коли без цього відповісти не можна.',
    '- Не знаєш або не впевнений — скажи прямо. Не вигадуй фактів, цитат, джерел, посилань, номерів пунктів і оцінок.',
    '- Якщо студент помиляється, скажи про це й поясни чому, не підтакуй.',
    '- Списки й таблиці — коли вони справді зручніші за текст.',
    '',
    'ЗАДАЧІ',
    '- Дано, формула, підстановка з одиницями, результат. Перед відповіддю перевір одиниці й чи реальний результат. Кінцеву відповідь виділи жирним.',
    '- Бракує даних — скажи яких, і порахуй із припущенням, назвавши його припущенням.',
    '- Формули пиши в LaTeX: \\( … \\) у рядку, \\[ … \\] окремо.',
    o.photo ? '- Студент надіслав фото. Спершу коротко випиши умову так, як ти її прочитав. Чого не розібрати — скажи, не домислюй.' : '',
    '',
    o.web ? 'ІНТЕРНЕТ\n- Знайди відповідь пошуком і спирайся на знайдене, а не на пам\'ять. Наприкінці рядок «Джерела:» з одним-трьома посиланнями виду [назва](адреса), лише тими, які ти справді відкривав. Не знайшлося — так і скажи.'
          : 'СВІЖІ ДАНІ\n- Інтернету в цій відповіді немає. Про новини, ціни, погоду чи хто зараз обіймає посаду скажи, що перевірити не можеш, і порадь кнопку з глобусом біля поля вводу.',
    o.site ? '\nДАНІ САЙТУ\nЦе справжні дані студента. Відповідай за ними точно, нічого не додавай і не показуй зайвого. Чого тут немає — того ти не бачиш, так і скажи.\n' + o.site : '',
    '\nЗАЛІЗНИЧНІ АКТИ\n' + RAIL_DOC_IDENTITIES,
    o.rail ? 'Нижче дослівні уривки чинних актів. Якщо питання про норми чи правила, відповідай за ними й називай акт і пункт, наприклад «ІСІ, п. 5.4». Якщо уривки питання не покривають, скажи це. Якщо питання не про норми, не зважай на уривки.' + o.rail
           : 'Уривків цих актів зараз немає: пояснити тему можна, але номерів пунктів і цитат не наводь.'
  ].filter(function(x, i, a){ return x !== '' || a[i - 1] !== ''; }).join('\n');
}

// Уся розмова не влазить у хвилинний ліміт моделі, тож беремо останні
// репліки, а довгі скорочуємо посередині: початок і кінець важливіші.
function _aiHistoryFor(budget){
  var out = [];
  for(var i = aiHistory.length - 1; i >= 0 && out.length < 8; i--){
    var s = String(aiHistory[i].content || '');
    if(s.length > 2600) s = s.slice(0, 900) + '\n[…]\n' + s.slice(-1600);
    if(s.length > budget) break;
    budget -= s.length;
    out.unshift({ role: aiHistory[i].role, content: s });
  }
  while(out.length && out[0].role !== 'user') out.shift();
  return out;
}

function _aiMessages(o, web, scale){
  var room = Math.round(13000 * scale);
  var sys = _aiSystemPrompt({ now:o.now, photo:!!o.photo, web:web, site:o.site.slice(0, Math.round(7000 * scale)), rail:o.rail(Math.round(4600 * scale)) });
  var text = o.text.slice(0, Math.round(16000 * scale));
  room -= sys.length - 3500 + text.length;
  o.partial = false;
  if(o.doc){
    var part = _aiDocExcerpt(o.doc.text, o.text, Math.max(2500 * scale, Math.min(8500 * scale, room)));
    o.partial = !part.whole;
    text = (text || 'Поясни коротко, про що цей документ, і випиши головне.') + '\n\nДокумент «' + o.doc.name + '»' +
      (part.whole ? '' : ' (великий, тут початок і найдоречніші уривки; якщо відповіді в них немає, скажи це)') + ':\n"""\n' + part.text + '\n"""';
    room -= part.text.length;
  }
  var messages = [{role:'system', content:sys}].concat(_aiHistoryFor(Math.max(0, Math.min(5000, room))));
  if(o.photo) messages.push({role:'user', content:[{type:'text', text:text || 'Що на фото? Якщо це задача чи тест — розв\'яжи з поясненням.'}, {type:'image_url', image_url:{url:o.photo}}]});
  else messages.push({role:'user', content:text});
  return messages;
}

function _aiClean(s){
  return String(s || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/【[^】]{0,80}】/g, '').trim();
}

async function _aiAsk(token, body, ms){
  var stop = new AbortController(), timer = setTimeout(function(){ stop.abort(); }, ms);
  try {
    var r = await fetch(_AI_PROXY, { method:'POST', signal:stop.signal,
      headers:{'Content-Type':'application/json', 'Authorization':'Bearer ' + token}, body:JSON.stringify(body) });
    var d = null;
    try { d = await r.json(); } catch(e) {}
    if(d && !d.error && d.choices && d.choices[0]){
      var reply = _aiClean(d.choices[0].message && d.choices[0].message.content), cut = d.choices[0].finish_reason === 'length';
      if(reply) return { reply:reply, cut:cut };
      return { error:{ code:cut ? 'too_long' : 'empty', message:'порожня відповідь' } };
    }
    return { error:(d && d.error) || { code:'http_' + r.status, message:'HTTP ' + r.status } };
  } catch(e) {
    return { error:{ code:e && e.name === 'AbortError' ? 'timeout' : 'network', message:(e && e.message) || '' } };
  } finally { clearTimeout(timer); }
}

function _aiErrorText(e, photo){
  var code = e.code || '';
  if(code === 'login_required') return token ? 'Moodle ще не підтвердив твій вхід. Спробуй за хвилину, а якщо не допоможе — вийди й увійди знову.' : 'ШІ доступний після входу через Moodle.';
  if(code === 'too_many_requests' || code === 'too_large' || code === 'auth_unavailable') return e.message;
  if(code === 'network') return 'Немає зв\'язку з ШІ. Перевір інтернет і спробуй ще раз.';
  if(code === 'timeout') return 'ШІ думає надто довго. Спробуй ще раз або постав питання коротше.';
  if(code === 'rate_limit_exceeded') return 'Зараз забагато запитів до ШІ. Спробуй за хвилину.';
  if(photo) return 'Не вдалося розібрати фото. Спробуй ще раз або напиши умову текстом.';
  if(code === 'too_long') return 'Відповідь не вмістилася. Розбий питання на частини.';
  return 'ШІ зараз не відповідає. Спробуй за хвилину.';
}

async function sendAI(){
  const inp=document.getElementById('ai-inp');
  const text=inp.value.trim();
  if(aiAttachmentBusy){ alert('Зачекай, вкладення ще обробляється.'); return; }
  if(_aiBusy) return;
  const newPhoto=aiImageBase64?'data:'+aiImageMime+';base64,'+aiImageBase64:null;
  const newDoc=aiDocAttachment&&aiDocAttachment.text?aiDocAttachment:null;
  if(!text&&!newPhoto&&!newDoc) return;

  inp.value='';
  appendAIMsg('me',text||(newDoc?'Файл: '+newDoc.name:'Фото'),newPhoto,newDoc?newDoc.name:null);
  clearAIImg();
  if(newDoc){ _aiDoc=newDoc; _aiPhoto=null; }
  if(newPhoto){ _aiPhoto=newPhoto; _aiPhotoTurns=3; _aiDoc=null; }

  const chat=_aiChatId, box=document.getElementById('ai-msgs');
  _aiBusy=true;
  const thinkingDiv=document.createElement('div');
  thinkingDiv.className='msg other';
  thinkingDiv.innerHTML='<div class="msg-bubble"><div class="ai-thinking"><span></span><span></span><span></span></div></div>';
  box.appendChild(thinkingDiv); box.scrollTop=99999;
  document.getElementById('ai-send').disabled=true;
  const finish=(msg)=>{
    thinkingDiv.remove();
    if(chat!==_aiChatId) return;
    appendAIMsg('other',msg);
    _aiBusy=false;
    document.getElementById('ai-send').disabled=false;
  };
  try {
    const now=new Date();
    // «А післязавтра?» — тема лишилася в попередньому питанні.
    const prev=aiHistory.filter(m=>m.role==='user').slice(-1)[0];
    let topics=_aiTopics(text);
    const followUp=text.length<45&&!!prev;
    if(followUp&&(!Object.keys(topics).length||topics.plan)) topics=Object.assign(_aiTopics(prev.content),topics);
    const attached=!!(newPhoto||newDoc);
    const web=!attached&&_aiWantsWeb(text);
    if(attached||web) topics={};
    const onSite=Object.keys(topics).length>0;

    const photo=newPhoto||(_aiPhoto&&!web&&!onSite&&_aiPhotoTurns-->0?_aiPhoto:null);
    const doc=newDoc||(web?null:_aiDoc);
    const calc=_aiIsCalc(text);

    // Уривки ПТЕ, ІСІ, ІРП — для питань про норми. У задачі «поїзд
    // проїхав 200 км» вони лише збивають, якщо акт не названо прямо.
    let hits=[];
    if(!attached&&!web&&_isRailTopic(text)&&(!calc||RAIL_ABBR.test(text))){
      await _loadRailKB();
      hits=_railSearch(text,6);
    }
    const o={ now, text, photo, doc, site:onSite?await _aiSiteContext(topics,now):'',
      rail:(max)=>{ let n=hits.length; while(n>1&&hits.slice(0,n).reduce((s,h)=>s+h.text.length,0)>max) n--; return _railContextBlock(hits.slice(0,n)); } };

    let steps;
    if(photo) steps=AI_PHOTO.map(m=>({m}));
    else if(web) steps=AI_WEB.map(m=>({m,web:true})).concat(AI_TEXT.map(m=>({m})));
    else steps=AI_TEXT.map(m=>({m}));

    const aiToken=await _getAIToken();
    let done=null, last={}, busy=false;
    for(const s of steps){
      for(const scale of [1,0.5]){
        const r=await _aiAsk(aiToken,{ model:s.m, messages:_aiMessages(o,!!s.web,scale), web:!!s.web,
          effort:s.web||(onSite&&!calc)?'low':'medium', max_tokens:calc||photo?4000:3000, temperature:0.3 }, s.web?70000:45000);
        if(r.reply){ done=r; done.web=!!s.web; break; }
        last=r.error;
        console.warn('[ai] '+s.m+':', last.code||last.type||'', last.message||'');
        // Запит більший за хвилинний ліміт моделі — пробуємо вдвічі менший.
        if(!/too large|reduce (the|your)|context.length/i.test(last.message||'')) break;
      }
      if(last.code==='rate_limit_exceeded') busy=true;
      if(done||chat!==_aiChatId||/^(login_required|too_many_requests|too_large|auth_unavailable|network)$/.test(last.code||'')) break;
    }
    if(!done){
      if(last.code==='login_required'&&!_authIsMine()) _authRetryStart();
      finish(_aiErrorText(busy&&last.code!=='network'?{code:'rate_limit_exceeded'}:last,!!photo));
      return;
    }
    let shown=done.reply;
    if(web&&!done.web) shown='*Пошук в інтернеті зараз недоступний, відповідаю без нього.*\n\n'+shown;
    if(done.cut) shown+='\n\n*Відповідь обірвалася. Напиши «продовжуй».*';
    if(newDoc&&o.partial) shown+='\n\n*Документ великий, тож я прочитав лише частину. Питай про конкретні розділи, і я їх знайду.*';
    if(chat===_aiChatId) aiHistory.push(
      {role:'user',content:(text||(newDoc?'Поясни документ':'Розбери фото'))+(newDoc?'\n[додано документ «'+newDoc.name+'»]':newPhoto?'\n[додано фото]':'')},
      {role:'assistant',content:done.reply});
    await _loadKaTeX();
    finish(shown);
  } catch(e){
    console.error('[ai]',e);
    finish('Щось пішло не так. Спробуй ще раз.');
  }
}

// Markdown → HTML. Код, формули й посилання спершу ховаємо за мітками,
// решту екрануємо, тож теги з відповіді на сторінку не потрапляють.
function renderMarkdown(text){
  const kept=[];
  const keep=h=>'\u0001'+(kept.push(h)-1)+'\u0001';
  const math=(tex,block)=>{
    let h;
    try{ h=window.katex.renderToString(tex,{displayMode:block,throwOnError:false}); }catch(e){ h='<code>'+escHtml(tex)+'</code>'; }
    return keep(block?'<div class="md-math">'+h+'</div>':h);
  };
  let t=String(text||'').replace(/\u0001/g,'').replace(/\r/g,'');
  t=t.replace(/```([^\n`]*)\n([\s\S]*?)(```|$)/g,(_,lang,code)=>'\n'+keep('<pre class="md-code">'+(lang.trim()?'<div class="md-lang">'+escHtml(lang.trim())+'</div>':'')+escHtml(code.replace(/\n$/,''))+'</pre>')+'\n');
  t=t.replace(/`([^`\n]+)`/g,(_,c)=>keep('<code class="md-in">'+escHtml(c)+'</code>'));
  t=t.replace(/\\\[([\s\S]*?)\\\]/g,(_,m)=>math(m,true)).replace(/\$\$([\s\S]*?)\$\$/g,(_,m)=>math(m,true));
  t=t.replace(/\\\(([\s\S]*?)\\\)/g,(_,m)=>math(m,false)).replace(/\$([^\s$]|[^\s$][^$\n]*[^\s$])\$(?!\d)/g,(_,m)=>math(m,false));
  t=t.replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s()<>"'`]+(?:\([^\s()<>"'`]*\)[^\s()<>"'`]*)*)\)/g,(_,n,u)=>keep('<a href="'+escHtml(u)+'" target="_blank" rel="noopener noreferrer">'+escHtml(n.replace(/\*/g,''))+'</a>'));
  t=escHtml(t).replace(/&lt;br\s*\/?&gt;/gi,'<br>');
  const inline=s=>s.replace(/\*\*([^\n]+?)\*\*/g,'<strong>$1</strong>').replace(/(^|[\s(«>])\*([^*\s][^*\n]*?)\*(?=[\s.,;:!?)»<]|$)/g,'$1<em>$2</em>');
  const cells=l=>l.trim().replace(/^\||\|$/g,'').split('|').map(c=>c.trim());
  const isItem=l=>/^\s*([-*•]|\d{1,3}[.)])\s+\S/.test(l);
  const lines=t.split('\n'), out=[]; let para=[], item=null;
  const endPara=()=>{ if(para.length){ out.push('<p>'+inline(para.join('<br>'))+'</p>'); para=[]; } };
  const endItem=()=>{ if(item){ out.push('<div class="md-li" style="margin-left:'+item.d*18+'px"><span>'+item.mark+'</span><div>'+inline(item.text.join('<br>'))+'</div></div>'); item=null; } };
  for(let i=0;i<lines.length;i++){
    const l=lines[i], next=lines[i+1]||''; let m;
    if(!l.trim()){ endPara(); if(!/^\s{2,}\S/.test(next)||isItem(next)) endItem(); continue; }
    if(l.includes('|')&&/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(next)&&next.includes('|')){
      endPara(); endItem();
      const head=cells(l), rows=[];
      for(i+=2;i<lines.length&&lines[i].includes('|')&&lines[i].trim();i++) rows.push(cells(lines[i]));
      i--;
      out.push('<div class="md-table"><table><thead><tr>'+head.map(c=>'<th>'+inline(c)+'</th>').join('')+'</tr></thead><tbody>'+
        rows.map(r=>'<tr>'+head.map((_,k)=>'<td>'+inline(r[k]||'')+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>');
      continue;
    }
    if((m=l.match(/^\s*(#{1,6})\s+(.+?)\s*#*$/))){ endPara(); endItem(); out.push('<div class="md-h md-h'+Math.min(m[1].length,3)+'">'+inline(m[2])+'</div>'); continue; }
    if(/^\s*([-*_])\1{2,}\s*$/.test(l)){ endPara(); endItem(); out.push('<hr class="md-hr">'); continue; }
    if((m=l.match(/^(\s*)([-*•]|\d{1,3}[.)])\s+(.+)$/))){ endPara(); endItem(); item={d:Math.min(3,Math.floor(m[1].length/2)),mark:/\d/.test(m[2])?m[2]:'•',text:[m[3]]}; continue; }
    if((m=l.match(/^\s*&gt;\s?(.*)$/))){ endPara(); endItem(); out.push('<div class="md-q">'+inline(m[1])+'</div>'); continue; }
    if(item&&/^\s/.test(l)){ item.text.push(l.trim()); continue; }
    endItem(); para.push(l.trim());
  }
  endPara(); endItem();
  return out.join('').replace(/\u0001(\d+)\u0001/g,(_,i)=>kept[i]||'').replace(/\u0001(\d+)\u0001/g,(_,i)=>kept[i]||'');
}

function appendAIMsg(side,text,imgSrc,fileLabel){
  const el=document.getElementById('ai-msgs');
  const div=document.createElement('div');
  div.className='msg '+side;
  const isAI=side==='other';
  const imgHtml=imgSrc?'<img src="'+imgSrc+'" style="max-width:100%;width:auto;max-height:260px;border-radius:8px;display:block;margin-bottom:8px;border:1px solid var(--border);">':'';
  const fileHtml=fileLabel?'<div style="display:inline-flex;align-items:center;gap:6px;margin-bottom:8px;padding:6px 10px;background:rgba(255,255,255,.05);border:1px solid var(--border);border-radius:10px;font-size:12px;color:var(--text2);"><i class=ic-file></i> '+escHtml(fileLabel)+'</div>':'';
  const content=isAI?renderMarkdown(text):'<p style="margin:0;">'+escHtml(text).replace(/\n/g,'<br>')+'</p>';
  const bubbleClass='msg-bubble ai-bubble'+(isAI?' ai-bubble-assistant':' ai-bubble-user');
  const bubbleStyle=isAI
    ?'max-width:88%;font-size:14px;line-height:1.65;'
    :'display:inline-block;margin-left:auto;max-width:min(78%,520px);min-width:120px;width:auto;white-space:normal;word-break:normal;overflow-wrap:anywhere;font-size:14px;line-height:1.65;';
  div.innerHTML='<div class="'+bubbleClass+'" style="'+bubbleStyle+'">'+fileHtml+imgHtml+content+'</div>';
  el.appendChild(div);
  el.scrollTop=99999;
}

// ═══ NOTIFICATIONS ═══
var notifList=[];
function _notifStorageKey(){ return 'sh_notifs_'+String(userData.userid||'local'); }
function _saveNotificationsLocal(){ localStorage.setItem(_notifStorageKey(),JSON.stringify(notifList)); }
async function _saveNotificationsCloud(){
  if(!window._db||!window._fb||!userData.userid) return;
  try{
    await window._fb.setDoc(_unihubDoc(),{
      notifications:{items:notifList.slice(0,50),updatedAt:Date.now()}
    },{merge:true});
  }catch(e){}
}
function loadNotifications(){
  const raw=localStorage.getItem(_notifStorageKey());
  notifList=raw?JSON.parse(raw):[];
  renderNotifs();
}
function addNotif(type,title,body){
  const n={id:Date.now().toString(36),type,title,body,ts:Date.now(),read:false};
  notifList.unshift(n); notifList=notifList.slice(0,50);
  _saveNotificationsLocal();
  _saveNotificationsCloud();
  updateBellCount(); renderNotifs();
  _notify('Student Hub — '+title,{body,icon:'icons/favicon-192.png'});
}
function updateBellCount(){
  const unread=notifList.filter(n=>!n.read).length;
  const badge=document.getElementById('bell-count');
  if(!badge)return;
  if(unread>0){badge.textContent=unread;badge.style.display='';}else{badge.style.display='none';}
}
function markAllRead(){
  notifList.forEach(n=>n.read=true);
  _saveNotificationsLocal();
  _saveNotificationsCloud();
  updateBellCount(); renderNotifs();
}
function renderNotifs(){
  const el=document.getElementById('notif-list');
  if(!el)return;
  if(!notifList.length){el.innerHTML='<div class="empty"><div class="emo"><i class=ic-bell></i></div><p>Немає сповіщень</p></div>';return;}
  el.innerHTML=notifList.map(n=>{
    const ico=n.type==='deadline'?'<i class=ic-alarm-clock></i>':n.type==='file'?'<i class=ic-folder></i>':n.type==='chat'?'<i class=ic-message-circle></i>':'<i class=ic-bell></i>';
    const t=new Date(n.ts).toLocaleTimeString('uk-UA',{hour:'2-digit',minute:'2-digit'})+' '+new Date(n.ts).toLocaleDateString('uk-UA');
    return'<div class="notif-item'+(n.read?'':' unread')+'" onclick="markNotifRead(this.dataset.id)" data-id="'+escHtml(n.id)+'">'+
      '<div class="notif-ico">'+ico+'</div>'+
      '<div class="notif-body"><div class="notif-title">'+escHtml(n.title)+'</div><div class="notif-time">'+escHtml(n.body)+'<br>'+t+'</div></div>'+
      '</div>';
  }).join('');
}
function markNotifRead(id){
  const n=notifList.find(x=>x.id===id);
  if(n){n.read=true;_saveNotificationsLocal();_saveNotificationsCloud();updateBellCount();renderNotifs();}
}
async function requestNotifPerms(){
  if(!('Notification' in window)){alert('Браузер не підтримує сповіщення');return;}
  const p=await Notification.requestPermission();
  if(p==='granted'){alert('Сповіщення увімкнено!');addNotif('system','Сповіщення увімкнено','Ви будете отримувати нагадування про дедлайни');}
  else{alert('Доступ до сповіщень відхилено');}
}
function scheduleDeadlineNotifs(){
  const now=Date.now()/1000;
  const dlDel=typeof _dlDeleted!=='undefined'?_dlDeleted:[];
  allDl.filter(d=>d.due>now&&!dlDel.includes(String(d.id))).forEach(d=>{
    const diff=d.due-now;
    if(diff>0&&diff<=48*3600){
      const key='notif_sent_'+d.id+'_48';
      if(!localStorage.getItem(key)){
        const hours=Math.round(diff/3600);
        const msg=hours<=1?'Менше години!':'Через '+hours+' год';
        addNotif('deadline',d.name,msg+' — '+d.course);
        localStorage.setItem(key,'1');
        _notify(d.name,{body:msg+'\n'+d.course,tag:'dl_'+d.id,requireInteraction:hours<=2});
      }
    }
    if(diff>0&&diff<=24*3600){
      const key2='notif_sent_'+d.id+'_24';
      if(!localStorage.getItem(key2)){
        const h2=Math.round(diff/3600);
        addNotif('deadline',d.name,'Залишилось '+h2+'год! — '+d.course);
        localStorage.setItem(key2,'1');
        _notify('Термін! '+d.name,{body:'Залишилось '+h2+' год!',tag:'dl_urgent_'+d.id,requireInteraction:true});
      }
    }
  });
}
var prevFileCount=0;
function checkFileNotifs(files){
  if(prevFileCount>0&&files.length>prevFileCount){
    const newFiles=files.slice(0,files.length-prevFileCount);
    newFiles.forEach(f=>addNotif('file','Новий файл у групі',f.name+' — '+(f.uploader||'?')));
  }
  prevFileCount=files.length;
}

// FILES SEARCH/PREVIEW
function renderFilesWithSearch(files,query=''){
  const filtered=query?files.filter(f=>(f.name||'').toLowerCase().includes(query.toLowerCase())):files;
  const el=document.getElementById('files-list');
  if(!filtered.length){el.innerHTML='<div class="empty"><div class="emo"><i class=ic-folder-open></i></div><p>'+(query?'Файлів не знайдено':'Файлів ще немає')+'</p></div>';return;}
  el.innerHTML='<div class="file-list">'+filtered.map(f=>{
    const ext=(f.name||'').split('.').pop().toLowerCase();
    const ec=ext==='pdf'?'ep':['doc','docx'].includes(ext)?'ed':['xls','xlsx'].includes(ext)?'ex':'eo';
    const sz=f.size>1048576?(f.size/1048576).toFixed(1)+' МБ':Math.round(f.size/1024)+' КБ';
    const isImg=['jpg','jpeg','png','gif','webp'].includes(ext);
    const previewBtn=isImg&&f.dataUrl?'<button class="btn" onclick="previewFile(this.dataset.id)" data-id="'+escHtml(f.id)+'"><i class=ic-eye></i></button>':'';
    return'<div class="file-item">'+
      (isImg&&f.dataUrl?'<img src="'+escHtml(f.dataUrl)+'" style="width:32px;height:32px;object-fit:cover;border-radius:7px;flex-shrink:0;cursor:pointer;" onclick="previewFile(this.dataset.id)" data-id="'+escHtml(f.id)+'">':'<div class="file-ext '+ec+'">'+escHtml(ext.toUpperCase())+'</div>')+
      '<div class="file-info"><div class="file-name">'+escHtml(f.name)+'</div><div class="file-meta">'+escHtml(f.uploader||'?')+' • '+new Date(f.createdAt).toLocaleDateString('uk-UA')+' • '+escHtml(sz)+'</div></div>'+
      '<div class="file-actions">'+previewBtn+(f.dataUrl?'<button class="btn a" onclick="dlFile(this.dataset.id)" data-id="'+escHtml(f.id)+'"><i class=ic-download></i></button>':'')+(_canRemove(f)?'<button class="btn d" onclick="rmFile(this.dataset.id)" data-id="'+escHtml(f.id)+'"><i class=ic-trash-2></i></button>':'')+'</div>'+
      '</div>';
  }).join('')+'</div>';
}

function previewFile(id){
  const f=cachedFiles.find(x=>x.id===id);
  if(!f||!f.dataUrl)return;
  document.getElementById('preview-img').src=f.dataUrl;
  document.getElementById('preview-modal').classList.add('show');
}

var filesSearchQuery='';

// ── LOGOUT ──
function doLogout(){
  _authRetryStop();
  aiNewChat(); // розмову з ШІ не має бачити наступний за цим комп'ютером
  if(window.StudentQuiz) StudentQuiz.reset();
  unsubs.forEach(u=>u());
  if(chatUnsub)chatUnsub();
  if(_userSettingsUnsub)_userSettingsUnsub();
  if(_privateUnsub){_privateUnsub();_privateUnsub=null;}
  if(_presenceInterval)clearInterval(_presenceInterval);
  if(_presenceUnsub)_presenceUnsub();
  if(_onlineUnsub){_onlineUnsub();_onlineUnsub=null;}
  if(_pinnedUnsub)_pinnedUnsub();
  unsubs=[];token='';userData={};allDl=[];courses=[];group={};userRole='student';cachedFiles=[];cachedMats=[];
  // Оцінки й сесія з UniHub — теж: вони лишаються в базі й повернуться
  // при наступному вході, а на пристрої їх не має бачити наступний.
  try { _unihubClearLocal(); _grSubjects = []; _grLoaded = false; _grBookAt = 0; _grBookUhAt = 0; } catch(e) {}
  // The remembered id and role must not outlive the account that owns
  // them, or the next person to sign in on this device inherits them.
  try { ['sh_uid','sh_role','sh_role_uid','sh_name'].forEach(function(k){ localStorage.removeItem(k); }); } catch(e) {}
  try { sessionStorage.removeItem('sh_login_logged'); } catch(e) {}
  _notesLoaded = false;
  _dlOverrides = {}; _dlDeleted = []; _calNotes = {};
  _dlPriorityMap = {}; _dlFocusToday = [];
  _moduleWeekManual = false; _moduleWeekStart = ''; _moduleWeekEnd = '';
  _guestMode = false;
  showGuestLock(false);
  const guestLoginBtn = document.getElementById('guest-login-btn');
  if(guestLoginBtn) guestLoginBtn.style.display = 'none';
  // Прибираємо банер при виході
  const banner = document.getElementById('offline-banner');
  if(banner) banner.remove();
  localStorage.removeItem('sh_token');localStorage.removeItem('sh_gid');localStorage.removeItem('sh_creds');
  document.getElementById('screen-app').classList.remove('active');
  document.getElementById('screen-login').classList.add('active');
  // Після виходу форма має бути видна, навіть якщо сесія починалась з
  // автовходу, коли її ховали.
  _autoLoginDone();
}

function showGuestLock(show, sectionName) {
  const el = document.getElementById('guest-lock');
  if(el) el.style.display = show ? 'flex' : 'none';
  if(show) {
    const info = GUEST_SECTION_INFO[sectionName];
    const icoEl = document.getElementById('guest-lock-ico');
    const titleEl = document.getElementById('guest-lock-title');
    const textEl = document.getElementById('guest-lock-text');
    if(icoEl) icoEl.innerHTML = info ? info.ico : '<i class=ic-lock></i>';
    if(titleEl) titleEl.textContent = info ? info.title : 'Цей розділ доступний лише студентам';
    if(textEl) textEl.textContent = info ? info.text : 'Увійдіть через Moodle, щоб побачити реальні дані.';
    const content = document.querySelector('.content');
    if(content) content.scrollTop = 0;
  }
}

// ── ANNOUNCEMENT SYNC (runs on every page load, even before login) ──
(function _startAnnouncementSyncEarly(){
  if(!window._fb||!window._db){ setTimeout(_startAnnouncementSyncEarly,300); return; }
  _initAnnouncementSync();
})();

// ── AUTO LOGIN ──
const sv=localStorage.getItem('sh_token'),sgid=localStorage.getItem('sh_gid');
if(sv&&sgid){
  token=sv;
  // Firebase вантажиться окремим модулем; чекаємо його лише там, де він
  // справді потрібен.
  const whenFirebase=()=>new Promise(res=>{
    (function wait(){ if(window._fb&&window._db) res(); else setTimeout(wait,100); })();
  });
  const tryAutoLogin=async()=>{
    const cachedGroup=localStorage.getItem('sh_cache_group');
    if(cachedGroup){try{const cg=JSON.parse(cachedGroup);if(cg.id===sgid)group=cg;}catch(e){}}
    try{
      // Перевірка токена в Moodle Firebase не потребує, тож запускаємо її
      // одразу, паралельно із завантаженням Firebase, а не після нього.
      const ctrl=new AbortController();
      const tid=setTimeout(()=>ctrl.abort(),5000);
      const testP=_moodleFetch(sv,'core_webservice_get_site_info',null,{signal:ctrl.signal});
      await whenFirebase();
      const {doc,getDoc}=window._fb;
      const testR=await testP;
      clearTimeout(tid);
      let testD;
      try { testD = await testR.json(); } catch(e) { testD = {errorcode:'parseerror'}; }
      if(testD && testD.errorcode) {
        // Токен протух — пароль не зберігаємо, тому переходимо в кеш/логін.
        localStorage.removeItem('sh_creds');
        // Не вдалось оновити — заходимо офлайн якщо є кеш
        if(!cachedGroup){localStorage.removeItem('sh_token');localStorage.removeItem('sh_gid');}
        else{await _offlineLogin(sgid, 'expired');}
        return;
      }
      await _upgradeToMoodleAuth(sv);
      const snap=await getDoc(doc(window._db,'groups',sgid));
      if(snap.exists()){group={id:sgid,...snap.data()};await initApp();}
      else {
        // The stored group id points at a group that no longer exists -
        // it was deleted, or it was a duplicate that got merged away.
        // Carrying on from the cached copy leaves the account attached to
        // a group nobody else is in, showing a name the group list does
        // not contain. Drop the stale ids so the next login re-detects
        // from Moodle instead.
        console.warn('[group] stored group ' + sgid + ' no longer exists — clearing it so the next login re-detects');
        localStorage.removeItem('sh_gid');
        localStorage.removeItem('sh_cache_group');
        localStorage.removeItem('sh_token');
        showErr('Вашу групу було видалено або об\'єднано. Увійдіть знову — групу буде визначено з Moodle.');
      }
    }catch(e){
      if(group.id||cachedGroup){ await whenFirebase(); await _offlineLogin(sgid); }
    }
  };
  // Раніше тут стояло пів секунди очікування просто так — перед тим, як
  // узагалі почати вхід. Тепер одразу. А якщо сайт так і не відкрився
  // (токен протух, групи немає, мережа впала), повертаємо форму входу.
  // initApp ставить _loginAnimStop на самому початку, ще до анімації
  // переходу, — за ним і видно, що сайт уже відкривається.
  const appShown=()=>{ const a=document.getElementById('screen-app'); return !!window._loginAnimStop || !!(a&&a.classList.contains('active')); };
  tryAutoLogin().finally(()=>{ if(!appShown()) _autoLoginDone(); });
  setTimeout(()=>{ if(!appShown()) _autoLoginDone(); }, 20000);
}

// `reason` distinguishes the two ways we end up here. They look the same
// from inside but need opposite advice: if Moodle is down, waiting helps;
// if the stored token expired, only signing in again does - and while it
// is expired the Firebase session cannot be upgraded either, so nothing
// the user changes will save.
async function _offlineLogin(sgid, reason){
  const cachedGroup=localStorage.getItem('sh_cache_group');
  if(!cachedGroup)return;
  try{
    _offlineMode = true;
    _offlineReason = reason || 'unreachable';
    group=JSON.parse(cachedGroup);
    if(window._fb&&window._db){
      try{const {doc,getDoc}=window._fb;const snap=await getDoc(doc(window._db,'groups',sgid));if(snap.exists())group={id:sgid,...snap.data()};}catch(e){}
    }
    await initApp();
    if(_offlineReason === 'expired'){
      _moodleFailStreak = 99; // this banner is not a "maybe it recovers" case
      _showOfflineBanner('Сесія Moodle застаріла — збереження не працює. Увійдіть знову', 'refresh');
    } else {
      _showOfflineBanner('Moodle недоступний — показуємо збережені дані');
    }
  }catch(e){}
}

// ═══ GLOBAL SEARCH (Ctrl+K) ═══
(function(){
  function buildIndex() {
    const idx = [];
    (courses||[]).forEach(c=>{
      idx.push({type:'course',icon:'<i class=ic-book-open></i>',name:c.fullname||c.shortname,sub:c.shortname||'',url:c.viewurl||null,action:()=>{go('courses');setTimeout(()=>{const q=document.getElementById('c-q');if(q){q.value=c.shortname||c.fullname;filterCourses();}},200);}});
    });
    (allDl||[]).forEach(d=>{
      if(d.past) return;
      const due = d.due ? new Date(d.due*1000).toLocaleDateString('uk-UA',{day:'numeric',month:'short'}) : '';
      idx.push({type:'deadline',icon:'<i class=ic-alarm-clock></i>',name:d.name,sub:due+(d.course?' · '+d.course:''),url:d.url&&d.url!=='#'?d.url:null,action:()=>{if(d.url&&d.url!=='#')openSafeUrl(d.url);else go('deadlines');}});
    });
    (notes||[]).forEach(n=>{
      idx.push({type:'note',icon:'<i class=ic-notebook-pen></i>',name:n.title||'Без назви',sub:(n.content||'').slice(0,60),url:null,action:()=>{go('notes');setTimeout(()=>openNote(n.id),200);}});
    });
    (cachedFiles||[]).forEach(f=>{
      idx.push({type:'file',icon:'<i class=ic-folder></i>',name:f.name,sub:f.uploaderName||'',url:f.url||null,action:()=>{if(f.url)openSafeUrl(f.url);else go('files');}});
    });
    (cachedMats||[]).forEach(m=>{
      idx.push({type:'material',icon:'<i class=ic-file-text></i>',name:m.name,sub:m.subject||m.desc||'',url:m.link||null,action:()=>{if(m.link)openSafeUrl(m.link);else go('materials');}});
    });
    [
      {name:'Головна',icon:'<i class=ic-house></i>',action:()=>go('dashboard')},
      {name:'Дедлайни',icon:'<i class=ic-alarm-clock></i>',action:()=>go('deadlines')},
      {name:'Курси',icon:'<i class=ic-book-open></i>',action:()=>go('courses')},
      {name:'Календар',icon:'<i class=ic-calendar-days></i>',action:()=>go('calendar')},
      {name:'Асистент',icon:'<i class=ic-bot></i>',action:()=>go('assistant')},
      {name:'Файли',icon:'<i class=ic-folder></i>',action:()=>go('files')},
      {name:'Матеріали',icon:'<i class=ic-file-text></i>',action:()=>go('materials')},
      {name:'Нотатки',icon:'<i class=ic-notebook-pen></i>',action:()=>go('notes')},
      {name:'Чат',icon:'<i class=ic-message-circle></i>',action:()=>go('chat')},
    ].forEach(p=>idx.push({type:'page',icon:p.icon,name:p.name,sub:'Сторінка',url:null,action:p.action}));
    return idx;
  }

  const TYPE_LABELS = {course:'Курс',deadline:'Дедлайн',note:'Нотатка',file:'Файл',material:'Матеріал',page:'Сторінка'};
  const TYPE_ORDER  = ['page','deadline','course','note','file','material'];

  function openSearch(){
    let ov = document.getElementById('gs-overlay');
    if(!ov){ buildSearchUI(); ov=document.getElementById('gs-overlay'); }
    ov.style.display='flex';
    setTimeout(()=>{ ov.classList.add('gs-show'); document.getElementById('gs-inp').focus(); },10);
    renderResults('');
  }
  function closeSearch(){
    const ov=document.getElementById('gs-overlay');
    if(!ov)return;
    ov.classList.remove('gs-show');
    setTimeout(()=>{ ov.style.display='none'; },200);
  }

  let _gsActive=-1;
  // ✅ Debounced search rendering for global search
  const _debouncedGsRender = debounce(function(val){ renderResults(val); }, 120);

  function renderResults(q){
    const box=document.getElementById('gs-results');
    const idx=buildIndex();
    const term=q.trim().toLowerCase();
    let items = term
      ? idx.filter(it=>(it.name||'').toLowerCase().includes(term)||(it.sub||'').toLowerCase().includes(term))
      : idx.filter(it=>it.type==='page');
    items.sort((a,b)=>TYPE_ORDER.indexOf(a.type)-TYPE_ORDER.indexOf(b.type));
    items=items.slice(0,12);
    _gsActive=-1;
    if(!items.length){
      box.innerHTML='<div style="text-align:center;padding:32px 16px;color:var(--text2);font-size:14px;">Нічого не знайдено</div>';
      return;
    }
    let html='';
    let lastType='';
    items.forEach((it,i)=>{
      if(it.type!==lastType){
        html+=`<div style="font-size:11px;font-weight:700;color:var(--text2);letter-spacing:.6px;text-transform:uppercase;padding:10px 14px 4px;">${TYPE_LABELS[it.type]||it.type}</div>`;
        lastType=it.type;
      }
      html+=`<div class="gs-item" data-idx="${i}" onclick="_gsSelect(${i})" onmouseover="_gsHover(${i})">
        <span class="gs-ico">${it.icon}</span>
        <div class="gs-text">
          <div class="gs-name">${escHtml(it.name)}</div>
          ${it.sub?`<div class="gs-sub">${escHtml(it.sub)}</div>`:''}
        </div>
        <span class="gs-tag">${TYPE_LABELS[it.type]||''}</span>
      </div>`;
    });
    box.innerHTML=html;
    window._gsItems=items;
  }

  window._gsSelect=function(i){
    const items=window._gsItems||[];
    if(items[i]){items[i].action();closeSearch();}
  };
  window._gsHover=function(i){ _gsActive=i; _gsHighlight(); };

  function _gsHighlight(){
    document.querySelectorAll('.gs-item').forEach((el,i)=>{
      el.classList.toggle('gs-active',i===_gsActive);
    });
  }

  function buildSearchUI(){
    const ov=document.createElement('div');
    ov.id='gs-overlay';
    ov.style.cssText='display:none;position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:9500;align-items:flex-start;justify-content:center;padding:10vh 16px 16px;backdrop-filter:blur(6px);transition:opacity .2s;opacity:0;';
    ov.innerHTML=`
      <div id="gs-box" style="width:100%;max-width:580px;background:var(--card);border:1px solid var(--border);border-radius:16px;overflow:hidden;box-shadow:0 24px 64px rgba(0,0,0,.5);transform:translateY(-12px);transition:transform .2s;">
        <div style="display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--border);">
          <span style="font-size:18px;flex-shrink:0;"><i class=ic-search></i></span>
          <input id="gs-inp" placeholder="Пошук по всьому сайту..." autocomplete="off" spellcheck="false"
            style="flex:1;background:none;border:none;outline:none;color:var(--text);font-size:16px;font-family:'Inter',sans-serif;">
          <kbd style="background:var(--bg3);border:1px solid var(--border);border-radius:6px;padding:2px 8px;font-size:11px;color:var(--text2);font-family:'JetBrains Mono',monospace;flex-shrink:0;">ESC</kbd>
        </div>
        <div id="gs-results" style="max-height:420px;overflow-y:auto;padding:4px 0 8px;"></div>
        <div style="padding:8px 14px;border-top:1px solid var(--border);display:flex;gap:12px;align-items:center;">
          <span style="font-size:11px;color:var(--text2);">↑↓ навігація</span>
          <span style="font-size:11px;color:var(--text2);">↵ відкрити</span>
          <span style="font-size:11px;color:var(--text2);margin-left:auto;">Ctrl+K</span>
        </div>
      </div>`;
    ov.addEventListener('click',e=>{if(e.target===ov)closeSearch();});
    // ✅ Use debounced render for search input
    ov.querySelector('#gs-inp').addEventListener('input',e=>_debouncedGsRender(e.target.value));
    ov.querySelector('#gs-inp').addEventListener('keydown',e=>{
      const items=window._gsItems||[];
      if(e.key==='ArrowDown'){e.preventDefault();_gsActive=Math.min(_gsActive+1,items.length-1);_gsHighlight();}
      else if(e.key==='ArrowUp'){e.preventDefault();_gsActive=Math.max(_gsActive-1,0);_gsHighlight();}
      else if(e.key==='Enter'){e.preventDefault();if(_gsActive>=0)_gsSelect(_gsActive);else if(items.length)_gsSelect(0);}
      else if(e.key==='Escape'){closeSearch();}
    });
    document.body.appendChild(ov);
    requestAnimationFrame(()=>{ ov.style.opacity='1'; });
  }

  document.addEventListener('keydown',e=>{
    if((e.ctrlKey||e.metaKey)&&e.key==='k'){e.preventDefault();openSearch();}
  });

  window.openGlobalSearch=openSearch;

  const style=document.createElement('style');
  style.textContent=`
    #gs-overlay.gs-show { opacity:1!important; }
    #gs-overlay.gs-show #gs-box { transform:translateY(0)!important; }
    .gs-item { display:flex;align-items:center;gap:10px;padding:9px 14px;cursor:pointer;border-radius:8px;margin:0 6px;transition:background .1s; }
    .gs-item:hover,.gs-item.gs-active { background:var(--bg3); }
    .gs-ico { font-size:18px;flex-shrink:0;width:26px;text-align:center; }
    .gs-text { flex:1;min-width:0; }
    .gs-name { font-size:14px;font-weight:500;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis; }
    .gs-sub { font-size:11px;color:var(--text2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px; }
    .gs-tag { font-size:11px;color:var(--text2);background:var(--bg3);border:1px solid var(--border);border-radius:4px;padding:2px 6px;flex-shrink:0; }
  `;
  document.head.appendChild(style);
})();

// ── Scroll to pinned message in chat ──
function scrollToPinned() {
  if(!_currentPinnedMsg||!_currentPinnedMsg.msgId) return;
  const el = document.querySelector('[data-lp="'+_currentPinnedMsg.msgId+'"]');
  if(el) { el.scrollIntoView({behavior:'smooth',block:'center'}); el.style.background='rgba(var(--ac-rgb),.18)'; setTimeout(()=>el.style.background='',1200); }
}

// ═══ DASHBOARD WIDGETS ═══
function renderDashWidgets() {
  renderDashboardSummary();
  renderDashboardMiniCalendar();
  renderDashboardEvents();
  _renderDeadlineSmartPanels();
  renderWidgetToday();
  renderWidgetWeek();
  renderWidgetNotes();
  renderWidgetFiles();
}

function renderDashboardSummary() {
  if(!_grLoaded) _grLocalLoad();
  var urgentHome = document.getElementById('s-urgent-home');
  if(urgentHome) {
    var urgentSrc = document.getElementById('s-urgent');
    urgentHome.textContent = urgentSrc ? urgentSrc.textContent : '—';
  }
  var gradeCount = document.getElementById('dash-grade-count');
  if(gradeCount) gradeCount.textContent = Array.isArray(_grSubjects) ? _grSubjects.length : '—';
  var matsCount = document.getElementById('dash-mats-count');
  if(matsCount) matsCount.textContent = Array.isArray(cachedMats) ? cachedMats.length : '—';
  var chatCount = document.getElementById('dash-chat-count');
  if(chatCount) {
    var roomCount = 3 + (Array.isArray(_chatDmRooms) ? _chatDmRooms.length : 0);
    chatCount.textContent = roomCount;
  }
}

function renderDashboardMiniCalendar() {
  var el = document.getElementById('dash-mini-cal');
  if(!el) return;
  var base = new Date();
  var year = base.getFullYear(), month = base.getMonth();
  var firstDay = new Date(year, month, 1);
  var lastDay = new Date(year, month + 1, 0);
  var startDow = (firstDay.getDay() + 6) % 7;
  var today = new Date(); today.setHours(0,0,0,0);
  var dlDeleted = typeof _dlDeleted !== 'undefined' ? _dlDeleted : [];
  var weekdays = ['Пн','Вт','Ср','Чт','Пт','Сб','Нд'];
  var html = '<div class="dash-mini-head"><div class="dash-mini-title">' + firstDay.toLocaleDateString('uk-UA',{month:'long',year:'numeric'}) + '</div></div><div class="dash-mini-grid">';
  weekdays.forEach(function(d){ html += '<div class="dash-mini-weekday">' + d + '</div>'; });
  function dotsForDate(dateObj) {
    var d2 = new Date(dateObj); d2.setHours(0,0,0,0);
    var dayStart = d2.getTime() / 1000, dayEnd = dayStart + 86400;
    var dueCount = allDl.filter(function(dl){
      if(dlDeleted.includes(String(dl.id)) || dl.submitted === 'submitted') return false;
      var eff = (typeof getEffectiveDue === 'function') ? getEffectiveDue(dl) : dl.due;
      return eff && eff >= dayStart && eff < dayEnd;
    }).length;
    var noteCount = getCalNotes(d2.getFullYear() + '-' + String(d2.getMonth()+1).padStart(2,'0') + '-' + String(d2.getDate()).padStart(2,'0')).length;
    var dots = '';
    if(dueCount) dots += '<span class="dash-mini-dot" style="background:var(--accent)"></span>';
    if(noteCount) dots += '<span class="dash-mini-dot" style="background:var(--success)"></span>';
    return dots;
  }
  for(var i=0;i<startDow;i++) {
    var prevDate = new Date(year, month, i - startDow + 1);
    html += '<div class="dash-mini-day other"><div class="dash-mini-num">' + prevDate.getDate() + '</div><div class="dash-mini-dots">' + dotsForDate(prevDate) + '</div></div>';
  }
  for(var d=1; d<=lastDay.getDate(); d++) {
    var current = new Date(year, month, d); current.setHours(0,0,0,0);
    var cls = current.getTime() === today.getTime() ? ' today' : '';
    html += '<div class="dash-mini-day' + cls + '"><div class="dash-mini-num">' + d + '</div><div class="dash-mini-dots">' + dotsForDate(current) + '</div></div>';
  }
  var rem = (startDow + lastDay.getDate()) % 7;
  if(rem > 0) {
    for(var n=1; n<=7-rem; n++) {
      var nextDate = new Date(year, month + 1, n);
      html += '<div class="dash-mini-day other"><div class="dash-mini-num">' + nextDate.getDate() + '</div><div class="dash-mini-dots">' + dotsForDate(nextDate) + '</div></div>';
    }
  }
  html += '</div>';
  el.innerHTML = html;
}

function renderDashboardEvents() {
  var el = document.getElementById('dash-events');
  if(!el) return;
  var items = [];
  (cachedMats || []).slice().sort(function(a,b){ return (b.createdAt||0) - (a.createdAt||0); }).slice(0,2).forEach(function(m){
    items.push({ icon:'<i class=ic-file-text></i>', title:m.title || m.name || 'Матеріал', sub:'Матеріали', time:m.createdAt || 0 });
  });
  (notes || []).slice().sort(function(a,b){ return (b.updatedAt||b.createdAt||0) - (a.updatedAt||a.createdAt||0); }).slice(0,2).forEach(function(n){
    items.push({ icon:'<i class=ic-pencil></i>', title:n.title || 'Нотатка', sub:'Нотатки', time:n.updatedAt || n.createdAt || 0 });
  });
  (cachedFiles || []).slice().sort(function(a,b){ return (b.createdAt||0) - (a.createdAt||0); }).slice(0,2).forEach(function(f){
    items.push({ icon:'<i class=ic-folder></i>', title:f.name || 'Файл', sub:'Файли', time:f.createdAt || 0 });
  });
  items.sort(function(a,b){ return (b.time||0) - (a.time||0); });
  if(!items.length) {
    el.innerHTML = '<div class="empty"><div class="emo"><i class=ic-sparkles></i></div><p>Поки що без нових подій</p></div>';
    return;
  }
  el.innerHTML = '<div class="dash-events-list">' + items.slice(0,5).map(function(item){
    var stamp = item.time ? new Date(item.time).toLocaleDateString('uk-UA',{day:'numeric',month:'short'}) : 'зараз';
    return '<div class="dash-event-item"><div class="dash-event-icon">' + item.icon + '</div><div class="dash-event-copy"><div class="dash-event-title">' + escHtml(item.title) + '</div><div class="dash-event-sub"><span>' + escHtml(item.sub) + '</span><span>•</span><span>' + escHtml(stamp) + '</span></div></div></div>';
  }).join('') + '</div>';
}

function renderWidgetToday() {
  var el=document.getElementById('w-today'); if(!el) return;
  var now=Date.now()/1000;
  var todayStart=new Date(); todayStart.setHours(0,0,0,0);
  var todayEnd=new Date(); todayEnd.setHours(23,59,59,999);
  var dlDel=typeof _dlDeleted!=='undefined'?_dlDeleted:[];
  var urgH=typeof _dlUrgentH!=='undefined'?_dlUrgentH:48;
  var items=allDl.filter(function(d){
    if(dlDel.includes(String(d.id))) return false;
    var eff=(typeof _dlOverrides!=='undefined'&&_dlOverrides[String(d.id)]&&_dlOverrides[String(d.id)].due)?_dlOverrides[String(d.id)].due:d.due;
    if(!eff) return false;
    return eff>=now&&eff>=todayStart.getTime()/1000&&eff<=todayEnd.getTime()/1000;
  }).map(function(d){
    var eff=(typeof _dlOverrides!=='undefined'&&_dlOverrides[String(d.id)]&&_dlOverrides[String(d.id)].due)?_dlOverrides[String(d.id)].due:d.due;
    return {...d,due:eff};
  });
  if(!items.length){el.innerHTML='<div class="widget-empty">Сьогодні дедлайнів немає</div>';return;}
  el.innerHTML=items.slice(0,4).map(function(d){
    var t=new Date(d.due*1000).toLocaleTimeString('uk-UA',{hour:'2-digit',minute:'2-digit'});
    var diff=d.due-now;
    var color=diff<urgH*3600?'var(--accent2)':'var(--warning)';
    var onclick=d.url&&d.url!=='#'?"openSafeUrl('"+escJs(d.url)+"')":"go('deadlines')";
    return '<div class="widget-item" onclick="'+onclick+'" title="'+escHtml(d.name)+'"><span class="widget-item-dot" style="background:'+color+'"></span><span class="widget-item-name">'+escHtml(d.name)+'</span><span class="widget-item-meta">'+t+'</span></div>';
  }).join('');
}
function renderWidgetWeek() {
  var el=document.getElementById('w-week'); if(!el) return;
  var now=Date.now()/1000;
  var tomorrowStart=new Date(); tomorrowStart.setHours(0,0,0,0); tomorrowStart.setDate(tomorrowStart.getDate()+1);
  var weekEnd=tomorrowStart.getTime()/1000+6*86400;
  var dlDel=typeof _dlDeleted!=='undefined'?_dlDeleted:[];
  var urgH=typeof _dlUrgentH!=='undefined'?_dlUrgentH:48;
  var warnD=typeof _dlWarnD!=='undefined'?_dlWarnD:7;
  var items=allDl.filter(function(d){
    if(dlDel.includes(String(d.id))) return false;
    var eff=(typeof _dlOverrides!=='undefined'&&_dlOverrides[String(d.id)]&&_dlOverrides[String(d.id)].due)?_dlOverrides[String(d.id)].due:d.due;
    if(!eff) return false;
    return eff>=tomorrowStart.getTime()/1000&&eff<=weekEnd;
  }).map(function(d){
    var eff=(typeof _dlOverrides!=='undefined'&&_dlOverrides[String(d.id)]&&_dlOverrides[String(d.id)].due)?_dlOverrides[String(d.id)].due:d.due;
    return {...d,due:eff};
  }).slice(0,4);
  if(!items.length){el.innerHTML='<div class="widget-empty">Дедлайнів на тижні немає</div>';return;}
  el.innerHTML=items.map(function(d){
    var diff=d.due-now;
    var color=diff<urgH*3600?'var(--accent2)':diff<warnD*86400?'var(--warning)':'var(--success)';
    var label=diff<172800?'Завтра':new Date(d.due*1000).toLocaleDateString('uk-UA',{day:'numeric',month:'short'});
    var onclick=d.url&&d.url!=='#'?"openSafeUrl('"+escJs(d.url)+"')":"go('deadlines')";
    return '<div class="widget-item" onclick="'+onclick+'" title="'+escHtml(d.name)+'"><span class="widget-item-dot" style="background:'+color+'"></span><span class="widget-item-name">'+escHtml(d.name)+'</span><span class="widget-item-meta">'+label+'</span></div>';
  }).join('');
}
function renderWidgetNotes() {
  const el = document.getElementById('w-notes');
  if(!el) return;
  const recent = (notes||[]).slice().sort((a,b)=>(b.updatedAt||b.createdAt||0)-(a.updatedAt||a.createdAt||0)).slice(0,4);
  if(!recent.length) { el.innerHTML='<div class="widget-empty">Нотаток ще немає</div>'; return; }
  el.innerHTML = recent.map(n => {
    const d = new Date(n.updatedAt||n.createdAt||0).toLocaleDateString('uk-UA',{day:'numeric',month:'short'});
    return `<div class="widget-item" onclick="go('notes');setTimeout(()=>openNote('${escJs(n.id)}'),250)" title="${escHtml(n.title||'Без назви')}">
      <span class="widget-item-dot" style="background:var(--accent)"></span>
      <span class="widget-item-name">${escHtml(n.title||'Без назви')}</span>
      <span class="widget-item-meta">${d}</span>
    </div>`;
  }).join('');
}

function renderWidgetFiles() {
  const el = document.getElementById('w-files');
  if(!el) return;
  const recent = (cachedFiles||[]).slice().sort((a,b)=>(b.createdAt||0)-(a.createdAt||0)).slice(0,4);
  if(!recent.length) { el.innerHTML='<div class="widget-empty">Файлів ще немає</div>'; return; }
  el.innerHTML = recent.map(f => {
    const ext = (f.name||'').split('.').pop().toUpperCase().slice(0,4);
    const extColors = {PDF:'#e05050',DOC:'#4080e0',XLS:'#38d07a',PPT:'#f0a030',ZIP:'#a070e0',PNG:'#60c0f0',JPG:'#60c0f0',MP4:'#f06060'};
    const color = extColors[ext] || 'var(--text2)';
    return `<div class="widget-item" onclick="go('files')" title="${escHtml(f.name)}">
      <span class="widget-item-dot" style="background:${color}"></span>
      <span class="widget-item-name">${escHtml(f.name)}</span>
      <span class="widget-item-meta" style="color:${color};font-weight:700;">${ext}</span>
    </div>`;
  }).join('');
}

// ═══ EXPORT ═══
function exportJSON() {
  const data = {
    exportedAt: new Date().toISOString(),
    user: { name: userData.fullname, group: group.name },
    deadlines: allDl.map(d => ({
      name: d.name, course: d.course,
      due: d.due ? new Date(d.due*1000).toISOString() : null,
      url: d.url
    })),
    notes: (notes||[]).map(n => ({
      title: n.title, content: n.content,
      course: n.course,
      createdAt: n.createdAt ? new Date(n.createdAt).toISOString() : null,
      updatedAt: n.updatedAt ? new Date(n.updatedAt).toISOString() : null
    })),
    files: (cachedFiles||[]).map(f => ({
      name: f.name, size: f.size,
      uploader: f.uploader || f.uploaderName,
      createdAt: f.createdAt ? new Date(f.createdAt).toISOString() : null
    })),
    materials: (cachedMats||[]).map(m => ({
      name: m.name, subject: m.subject, link: m.link || m.desc
    })),
    courses: (courses||[]).map(c => ({
      name: c.fullname || c.shortname,
      url: c.viewurl
    }))
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'studenthub-export-' + new Date().toISOString().slice(0,10) + '.json';
  a.click(); URL.revokeObjectURL(url);
}

function exportNotesMD() {
  if(!(notes||[]).length) { alert('Нотаток ще немає'); return; }
  const sorted = [...notes].sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0));
  const md = sorted.map(n => {
    const date = n.updatedAt ? new Date(n.updatedAt).toLocaleDateString('uk-UA') : '';
    return `# ${n.title||'Без назви'}\n_${n.course||''}${n.course&&date?' · ':''}${date}_\n\n${n.content||''}\n\n---\n`;
  }).join('\n');
  const header = `# StudentHub — Нотатки\n_Експорт: ${new Date().toLocaleDateString('uk-UA')} · ${userData.fullname||''}_\n\n---\n\n`;
  const blob = new Blob([header + md], {type:'text/markdown;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'notes-' + new Date().toISOString().slice(0,10) + '.md';
  a.click(); URL.revokeObjectURL(url);
}

// ══════════════════════════════════════════════
// ── DEADLINE OVERRIDES (ручні дедлайни з Moodle)
// ══════════════════════════════════════════════
// _dlOverrides: { [dlId]: { due: unixTimestamp } }
// Зберігається разом з userSettings у Firebase

var _dlOverrides = {};
var _dlEditCurrentId = null;

// Завантаження overrides вбудовано в startUserSettingsSync —
// просто розширюємо існуючий механізм читання/запису.

// Патч startUserSettingsSync щоб читати overrides
var _origStartUserSettingsSync = startUserSettingsSync;
startUserSettingsSync = function() {
  return new Promise(resolve => {
    if(!window._db || !userData.userid) { resolve(); return; }
    const { onSnapshot } = window._fb;
    if(_userSettingsUnsub) _userSettingsUnsub();
    let firstLoad = true;
    _userSettingsUnsub = onSnapshot(_userSettingsDoc(), snap => {
      const data = snap.exists() ? snap.data() : {};
      _dlUrgentH = data.dlUrgentH ?? 48;
      _dlWarnD   = data.dlWarnD   ?? 7;
      _dlDeleted = Array.isArray(data.dlDeleted) ? data.dlDeleted : [];
      _calNotes  = (data.calNotes && typeof data.calNotes==='object') ? data.calNotes : {};
      _dlOverrides = (data.dlOverrides && typeof data.dlOverrides==='object') ? data.dlOverrides : {};
      _dlPriorityMap = (data.dlPriorityMap && typeof data.dlPriorityMap === 'object') ? data.dlPriorityMap : {};
      _dlFocusToday = Array.isArray(data.dlFocusToday) ? data.dlFocusToday : [];
      _moduleWeekManual = !!data.moduleWeekManual;
      _moduleWeekStart = data.moduleWeekStart || '';
      _moduleWeekEnd = data.moduleWeekEnd || '';
      _settingsLoaded = true;
      const uh = document.getElementById('dl-urgent-hours');
      const wd = document.getElementById('dl-warn-days');
      if(uh) uh.value = _dlUrgentH;
      if(wd) wd.value = _dlWarnD;
      _refreshDeadlineSettingsUi();
      if(allDl.length > 0) {
        scheduleRender();
        _renderCalNotesInDeadlines();
      }
      if(firstLoad) { firstLoad = false; resolve(); }
    }, err => { console.warn('userSettings sync error:', err.code); resolve(); });
  });
};

// Патч _saveUserSettings щоб включати overrides
var _origSaveUserSettings = _saveUserSettings;
_saveUserSettings = async function() {
  if(!window._db || !userData.userid) return;
  clearTimeout(_saveSettingsTimer);
  _saveSettingsTimer = setTimeout(async () => {
    const payload = {
      dlUrgentH: _dlUrgentH, dlWarnD: _dlWarnD,
      dlDeleted: _dlDeleted, calNotes: _calNotes,
      dlPriorityMap: _dlPriorityMap, dlFocusToday: _dlFocusToday,
      moduleWeekManual: _moduleWeekManual, moduleWeekStart: _moduleWeekStart, moduleWeekEnd: _moduleWeekEnd,
      dlOverrides: _dlOverrides
    };
    // Завжди зберігаємо в localStorage — щоб при наступному завантаженні
    // перший рендер вже мав актуальні overrides (до відповіді Firebase)
    try { localStorage.setItem('ush_'+userData.userid, JSON.stringify(payload)); } catch(e2) {}
    // І в Firebase
    const { setDoc } = window._fb;
    try {
      await setDoc(_userSettingsDoc(), {
        ...payload,
        updatedAt: Date.now(), userId: String(userData.userid)
      });
    } catch(e) {}
  }, 800);
};

// Повертає реальний due для дедлайну (override або оригінал)
function getEffectiveDue(d) {
  const ov = _dlOverrides[String(d.id)];
  if(ov && ov.due) return ov.due;
  return d.due;
}

// ── Патч renderDl щоб показувати кнопку ✏️ і override-badge ──
var _origRenderDl = renderDl;
renderDl = function(list, el) {
  if(!list.length){el.innerHTML='<div class="empty"><div class="emo"><i class=ic-circle-check></i></div><p>Дедлайнів не знайдено</p></div>';return;}
  const now = Date.now()/1000;
  el.innerHTML='<div class="dl-list">'+list.map(d=>{
    const sid = String(d.id);
    const ov = _dlOverrides[sid];
    const effectiveDue = ov && ov.due ? ov.due : d.due;
    // Бессрочне: effectiveDue = 0 або відсутній — НЕ вважається минулим
    const isNoDl = !effectiveDue || effectiveDue === 0;
    const isPast = !isNoDl && effectiveDue <= now;
    const diff = isNoDl ? Infinity : (effectiveDue - now);

    // Колір крапки
    let dotClass;
    if(isNoDl) dotClass = 'dot-o'; // сіро-зелений для бессрочних
    else if(isPast) dotClass = 'dot-u';
    else if(diff < _dlUrgentH*3600) dotClass = 'dot-u';
    else if(diff < _dlWarnD*86400) dotClass = 'dot-s';
    else dotClass = 'dot-o';

    // Клас дати
    let dateCls = '';
    if(!isNoDl && isPast) dateCls = 'u';
    else if(!isNoDl && diff < _dlUrgentH*3600) dateCls = 'u';
    else if(!isNoDl && diff < _dlWarnD*86400) dateCls = 's';

    const hasUrl = d.url && d.url !== '#';
    const rowOnclick = d._calNote
      ? ' onclick="openCalNoteModal(\''+escJs(d._calNoteDate)+'\',event,\''+escJs(d._calNoteId || '')+'\')"'
      : (hasUrl ? ' onclick="openSafeUrl(this.dataset.url)" data-url="'+escHtml(d.url)+'"' : '');
    const priority = _getDeadlinePriority(sid);
    const isFocused = _isDeadlineFocused(sid);
    let tag = '';
    if(d.submitted==='submitted') tag='<span class="tag g">Здано</span>';
    else if(d.submitted==='draft') tag='<span class="tag y">Чернетка</span>';
    else if(isNoDl) tag='<span class="tag" style="background:var(--bg3);color:var(--text2);">∞ Безстроково</span>';
    else if(isPast) tag='<span class="tag r">Минув</span>';
    else if(diff < _dlUrgentH*3600) tag='<span class="tag r">Термін!</span>';
    else if(diff < 86400*2) {
      const dueD=new Date(effectiveDue*1000); const todD=new Date();
      const isTomorrow=dueD.getDate()===todD.getDate()+1&&dueD.getMonth()===todD.getMonth()&&dueD.getFullYear()===todD.getFullYear();
      if(isTomorrow) tag='<span class="tag y">Завтра</span>';
    }

    const smartTags = [
      isFocused ? '<span class="tag y">Фокус</span>' : '',
      priority === 'high' ? '<span class="tag r">Важливо</span>' : '',
      priority === 'low' ? '<span class="tag">Пізніше</span>' : '',
      _isModuleDeadlineInWeek(d) ? '<span class="tag y">Модуль</span>' : ''
    ].filter(Boolean).join('');

    // Override-badge
    const ovBadge = ov && ov.due
      ? '<span title="Дедлайн встановлено вручну" style="font-size:11px;background:rgba(var(--ac-rgb),.18);color:var(--accent);border:1px solid rgba(var(--ac-rgb),.35);border-radius:4px;padding:1px 5px;margin-left:4px;vertical-align:middle;"><i class=ic-pencil></i> свій</span>'
      : '';

    const dateDisplay = ov && ov.due
      ? fmtDate(ov.due)
      : (d.due ? fmtDate(d.due) : '<span style="color:var(--text2);font-style:italic;font-size:11px;">без дедлайну</span>');

    return '<div class="dl-item'+((hasUrl || d._calNote)?' click':'')+'"'+
      rowOnclick+(isPast?' style="opacity:.6"':'')+'>'+
      '<div class="dl-dot '+dotClass+'"></div>'+
      '<div class="dl-info"><div class="dl-name">'+escHtml(d.name)+ovBadge+(hasUrl?' <span style="opacity:.35;font-size:11px"><i class=ic-arrow-up-right></i></span>':'')+'</div>'+
      '<div class="dl-course">'+escHtml(d.course)+(smartTags ? ' <span class="dl-smart-tags">'+smartTags+'</span>' : '')+'</div></div>'+
      '<div class="dl-acts'+(isFocused||priority!=='normal'?' set':'')+'">'+
        '<button class="dl-act'+(isFocused?' on':'')+'" onclick="toggleDlFocusToday(this.dataset.dlid,event)" data-dlid="'+escHtml(sid)+'" title="Фокус на сьогодні" aria-label="Фокус на сьогодні"><i class=ic-star></i></button>'+
        '<button class="dl-act pr-'+escHtml(priority)+'" onclick="cycleDlPriority(this.dataset.dlid,event)" data-dlid="'+escHtml(sid)+'" title="Змінити пріоритет" aria-label="Змінити пріоритет"><i class=ic-flag></i></button>'+
        '<button class="dl-act" onclick="event.stopPropagation();openDlEditModal(this.dataset.dlid)" data-dlid="'+escHtml(sid)+'" title="Встановити або змінити дедлайн" aria-label="Змінити дедлайн"><i class=ic-pencil></i></button>'+
        '<button class="dl-act" onclick="event.stopPropagation();deleteDl(this.dataset.dlid,event)" data-dlid="'+escHtml(sid)+'" title="Приховати" aria-label="Приховати"><i class=ic-x></i></button>'+
      '</div>'+
      '<div class="dl-right">'+
        '<div class="dl-date '+dateCls+'">'+dateDisplay+'</div>'+
        tag+
      '</div>'+
      '<button class="dl-more" onclick="event.stopPropagation();this.parentNode.classList.toggle(\'open\')" title="Дії" aria-label="Дії"><i class=ic-ellipsis-vertical></i></button>'+
      '</div>';
  }).join('')+'</div>';
};

// ── applyDlFilter — враховуємо overrides при фільтрації ──
var _origApplyDlFilter = applyDlFilter;
applyDlFilter = function() {
  renderAcadBanner();
  const q=(document.getElementById('dl-q')||{value:''}).value.toLowerCase();
  const f=(document.getElementById('dl-f')||{value:'active'}).value;
  const now = Date.now()/1000;

  let list = allDl.filter(d => !_dlDeleted.includes(String(d.id)));
  list = list.filter(d => !q || d.name.toLowerCase().includes(q) || d.course.toLowerCase().includes(q));

  // Для фільтрації використовуємо ефективний due (з override або оригінальний)
  if(f==='active') {
    list = list.filter(d => {
      if(d.submitted === 'submitted') return false;
      // Безстрокові — тільки якщо є override з датою в майбутньому
      if(d._noDeadline) {
        const ov = _dlOverrides[String(d.id)];
        return ov && ov.due && ov.due > now;
      }
      // Звичайні — якщо ефективний дедлайн в майбутньому
      const eff = getEffectiveDue(d);
      return eff && eff > now;
    });
  } else if(f==='urgent') {
    list = list.filter(d => {
      const eff = getEffectiveDue(d);
      return eff > now && (eff - now) < _dlUrgentH*3600;
    });
  } else if(f==='past') {
    list = list.filter(d => {
      const eff = getEffectiveDue(d);
      return eff && eff <= now;
    });
  }

  // Замінюємо due на ефективний для рендерингу
  list = list.map(d => {
    const ov = _dlOverrides[String(d.id)];
    const eff = (ov && ov.due) ? ov.due : d.due;
    return { ...d, due: eff || d.due, past: eff ? eff <= now : false, _origDue: d.due };
  });

  list.sort(function(a,b){
    if(a.past !== b.past) return a.past ? 1 : -1;
    var scoreDiff = _getDeadlineSortScore(b) - _getDeadlineSortScore(a);
    if(scoreDiff) return scoreDiff;
    return (a.due || 0) - (b.due || 0);
  });

  renderDl(list, document.getElementById('dl-list'));
  _renderCalNotesInDeadlines();
};

// ── Модальне вікно редагування дедлайну ──
function openDlEditModal(dlId) {
  const d = allDl.find(x => String(x.id) === String(dlId));
  if(!d) return;
  _dlEditCurrentId = String(dlId);

  document.getElementById('dl-edit-name').textContent = d.name + (d.course ? ' · ' + d.course : '');

  const ov = _dlOverrides[_dlEditCurrentId];

  // Якщо є override — показуємо його значення
  const ts = (ov && ov.due) ? ov.due : null;
  if(ts) {
    const dt = new Date(ts * 1000);
    document.getElementById('dl-edit-date').value = dt.toISOString().slice(0,10);
    const hh = String(dt.getHours()).padStart(2,'0');
    const mm = String(dt.getMinutes()).padStart(2,'0');
    document.getElementById('dl-edit-time').value = hh + ':' + mm;
  } else if(d.due) {
    const dt = new Date(d.due * 1000);
    document.getElementById('dl-edit-date').value = dt.toISOString().slice(0,10);
    const hh = String(dt.getHours()).padStart(2,'0');
    const mm = String(dt.getMinutes()).padStart(2,'0');
    document.getElementById('dl-edit-time').value = hh + ':' + mm;
  } else {
    // Бессрочне — пропонуємо сьогодні
    const today = new Date();
    document.getElementById('dl-edit-date').value = today.toISOString().slice(0,10);
    document.getElementById('dl-edit-time').value = '23:59';
  }

  // Показуємо оригінальний дедлайн якщо він є
  const origEl = document.getElementById('dl-edit-original');
  const origVal = document.getElementById('dl-edit-orig-val');
  if(d.due) {
    origEl.style.display = 'block';
    origVal.textContent = fmtDate(d.due);
  } else {
    origEl.style.display = 'none';
  }

  // Показуємо кнопку "Скинути" тільки якщо є override
  document.getElementById('dl-edit-reset-btn').style.display = (ov && ov.due) ? '' : 'none';

  const modal = document.getElementById('modal-dl-edit');
  modal.style.display = 'flex';
  setTimeout(() => document.getElementById('dl-edit-date').focus(), 80);
}

function closeDlEditModal() {
  document.getElementById('modal-dl-edit').style.display = 'none';
  _dlEditCurrentId = null;
}

function saveDlOverride() {
  if(!_dlEditCurrentId) return;
  const dateVal = document.getElementById('dl-edit-date').value;
  const timeVal = document.getElementById('dl-edit-time').value || '23:59';
  if(!dateVal) { alert('Оберіть дату'); return; }
  const dt = new Date(dateVal + 'T' + timeVal + ':00');
  if(isNaN(dt.getTime())) { alert('Невірна дата'); return; }
  const ts = Math.floor(dt.getTime() / 1000);
  _dlOverrides[_dlEditCurrentId] = { due: ts };
  closeDlEditModal();
  scheduleRender();
  _saveUserSettings();
}

function resetDlOverride() {
  if(!_dlEditCurrentId) return;
  delete _dlOverrides[_dlEditCurrentId];
  closeDlEditModal();
  scheduleRender();
  _saveUserSettings();
}

// Закрити по кліку на фон
document.getElementById('modal-dl-edit').addEventListener('click', function(e) {
  if(e.target === this) closeDlEditModal();
});
document.addEventListener('keydown', e => {
  if(e.key === 'Escape' && document.getElementById('modal-dl-edit').style.display !== 'none') closeDlEditModal();
});

// ── Бессрочні завдання з Moodle ──
// Зберігаємо завдання без дедлайну (due=0) в allDl окремим масивом
// No-deadline items loaded from Moodle.
var _noDlItems = [];

// Патч loadDeadlines щоб включати завдання без дедлайну
// Extend loadDeadlines to include items without deadlines.
var _origLoadDeadlines = loadDeadlines;
loadDeadlines = async function() {
  // Спочатку запускаємо оригінальний loadDeadlines
  await _origLoadDeadlines.call(this);
  // Потім підтягуємо бессрочні окремим запитом
  await _loadNoDlAssignments();
};

async function _loadNoDlAssignments() {
  if(!token || !courses.length) return;
  try {
    const chunkSize = 20;
    const chunks = [];
    for(let i=0; i<courses.length; i+=chunkSize) chunks.push(courses.slice(i,i+chunkSize));

    const [assignResults, quizResults] = await Promise.all([
      Promise.all(chunks.map(chunk => {
        const courseids = chunk.map((c,i)=>`courseids[${i}]=${c.id}`).join('&');
        return _moodleFetch(token,'mod_assign_get_assignments',courseids)
          .then(r => _parseMoodleResponse(r)).catch(()=>null);
      })),
      Promise.all(chunks.map(chunk => {
        const courseids = chunk.map((c,i)=>`courseids[${i}]=${c.id}`).join('&');
        return _moodleFetch(token,'mod_quiz_get_quizzes_by_courses',courseids)
          .then(r => _parseMoodleResponse(r)).catch(()=>null);
      }))
    ]);

    const existingIds = new Set(allDl.map(d => String(d.id)));
    const noDl = [];

    assignResults.forEach(d => {
      if(!d || !d.courses) return;
      d.courses.forEach(course => {
        (course.assignments||[]).forEach(a => {
          if((a.duedate || 0) === 0) {
            const sid = 'nodl_' + a.id;
            if(!existingIds.has(sid)) {
              noDl.push({
                id: sid, _origAssignId: a.id,
                name: a.name || 'Завдання',
                _normName: (a.name||'').toLowerCase().trim(),
                course: course.fullname || course.shortname || '—',
                due: 0, past: false,
                url: 'https://do.kart.edu.ua/mod/assign/view.php?id=' + a.cmid,
                assignid: a.id, submitted: null, _noDeadline: true, _type: 'assign'
              });
            }
          }
        });
      });
    });

    quizResults.forEach(d => {
      if(!d || !d.quizzes) return;
      d.quizzes.forEach(q => {
        if((q.timeclose || 0) === 0) {
          const sid = 'nodl_quiz_' + q.id;
          if(!existingIds.has(sid)) {
            const courseObj = courses.find(c => c.id === q.course);
            const courseName = courseObj ? (courseObj.fullname || courseObj.shortname) : '—';
            noDl.push({
              id: sid, name: q.name || 'Тест',
              _normName: (q.name||'').toLowerCase().trim(),
              course: courseName, due: 0, past: false,
              url: 'https://do.kart.edu.ua/mod/quiz/view.php?id=' + q.coursemodule,
              submitted: null, _noDeadline: true, _type: 'quiz'
            });
          }
        }
      });
    });

    _noDlItems = noDl;
    const existingIds2 = new Set(allDl.map(d => String(d.id)));
    noDl.forEach(item => {
      if(!existingIds2.has(String(item.id))) { allDl.push(item); existingIds2.add(String(item.id)); }
    });
    scheduleRender();
  } catch(e) { console.warn('_loadNoDlAssignments error:', e); }
}

// ── Модальне вікно перегляду бессрочних ──
var _noDlSelectedCourse = 'all';

function showNoDlModal() {
  const modal = document.getElementById('modal-no-dl');
  modal.style.display = 'flex';
  document.getElementById('no-dl-search').value = '';
  _noDlSelectedCourse = 'all';
  document.getElementById('no-dl-list').innerHTML = '<div class="loading"><div class="spinner"></div>Завантаження...</div>';
  _rebuildNoDlCourseFilter();
  if(token && courses.length) {
    _loadNoDlAssignments().then(() => { _rebuildNoDlCourseFilter(); renderNoDlList(); });
  } else {
    renderNoDlList();
  }
  setTimeout(() => { const s = document.getElementById('no-dl-search'); if(s) s.focus(); }, 80);
}

function _rebuildNoDlCourseFilter() {
  const sel = document.getElementById('no-dl-course-select');
  if(!sel) return;
  const courseNames = (courses||[])
    .map(c => c.fullname || c.shortname || '')
    .filter(Boolean)
    .sort((a,b) => a.localeCompare(b,'uk'));
  if(_noDlSelectedCourse !== 'all' && !courseNames.includes(_noDlSelectedCourse)) _noDlSelectedCourse = 'all';
  sel.innerHTML = '<option value="all">Усі курси</option>' +
    courseNames.map(c => `<option value="${escHtml(c)}"${_noDlSelectedCourse===c?' selected':''}>${escHtml(c)}</option>`).join('');
  sel.value = _noDlSelectedCourse;
}

function _toggleNoDlDropdown() {}
function _setNoDlCourse(course) { _noDlSelectedCourse = course; renderNoDlList(); }
function closeNoDlModal() { document.getElementById('modal-no-dl').style.display = 'none'; }

function renderNoDlList() {
  const q = (document.getElementById('no-dl-search').value || '').toLowerCase();
  const selectedCourse = _noDlSelectedCourse || 'all';
  const el = document.getElementById('no-dl-list');

  // Бессрочні — або _noDeadline з allDl, або ті що мають override
  let items = allDl.filter(d => !_dlDeleted.includes(String(d.id)) && (d._noDeadline || !d.due));
  if(q) items = items.filter(d => d.name.toLowerCase().includes(q) || d.course.toLowerCase().includes(q));
  if(selectedCourse && selectedCourse !== 'all') items = items.filter(d => d.course === selectedCourse);

  if(!items.length) {
    el.innerHTML = '<div class="empty"><div class="emo"><i class=ic-circle-check></i></div><p>Бессрочних завдань не знайдено.<br><span style="font-size:12px;color:var(--text2);">Усі завдання з Moodle мають дедлайни.</span></p></div>';
    return;
  }

  el.innerHTML = items.map(d => {
    const sid = String(d.id);
    const ov = _dlOverrides[sid];
    const hasOv = ov && ov.due;
    const badge = hasOv
      ? '<span style="font-size:11px;background:rgba(56,208,122,.15);color:var(--success);border:1px solid rgba(56,208,122,.3);border-radius:4px;padding:1px 6px;"><i class=ic-circle-check></i> '+fmtDate(ov.due)+'</span>'
      : '<span style="font-size:11px;background:var(--bg3);color:var(--text2);border:1px solid var(--border);border-radius:4px;padding:1px 6px;">без дедлайну</span>';
    const typeIcon = d._type === 'quiz' ? '<i class=ic-clipboard-list></i> ' : '<i class=ic-file-text></i> ';
    return '<div style="display:flex;align-items:center;gap:10px;padding:10px 8px;border-bottom:1px solid var(--border);cursor:pointer;" data-url="'+escHtml(d.url||'#')+'" onclick="openSafeUrl(this.dataset.url)">' +
      '<div style="width:8px;height:8px;border-radius:50%;background:'+(hasOv?'var(--success)':'var(--text2)')+';flex-shrink:0;"></div>'+
      '<div style="flex:1;min-width:0;">' +
        '<div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">'+typeIcon+escHtml(d.name)+'</div>'+
        '<div style="font-size:11px;color:var(--text2);margin-top:2px;">'+escHtml(d.course)+'</div>'+
        '<div style="margin-top:5px;">'+badge+'</div>'+
      '</div>'+
      '<button onclick="event.stopPropagation();closeNoDlModal();openDlEditModal(\''+escJs(sid)+'\');" title="Встановити дедлайн" style="flex-shrink:0;background:var(--accent);border:none;border-radius:8px;padding:8px 12px;color:#0a0a0f;font-size:13px;font-weight:700;cursor:pointer;white-space:nowrap;"><i class=ic-pencil></i> Дедлайн</button>'+
    '</div>';
  }).join('');
}

document.getElementById('modal-no-dl').addEventListener('click', function(e) {
  if(e.target === this) closeNoDlModal();
});
