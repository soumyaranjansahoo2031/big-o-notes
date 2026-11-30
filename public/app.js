(() => {
'use strict';
const { esc, fmtClock, fmtDay, short, fmtWhen, addDays, store, avatar, icon, miniRing, toast } = UI;
const $app = document.getElementById('app');
const L = 'ABCDEF';
const ME_KEY = 'dq-me';
const ADMIN_KEY = 'dq-admin'; // the admin site's saved sign-in (admin.js KEY): one sign-in page serves both

/* ---------- Admin preview ("view as student") ----------
   Opened from the admin pages as #/preview/<roll>/<admin token>. Lives in this tab only (sessionStorage), never
   replaces the student sign-in saved on this device, and the server treats it as read-only. */
const PV_KEY = 'dq-preview';
const ss = {
  get() { try { return JSON.parse(sessionStorage.getItem(PV_KEY) || 'null'); } catch (e) { return null; } },
  set(v) { try { sessionStorage.setItem(PV_KEY, JSON.stringify(v)); } catch (e) {} },
  del() { try { sessionStorage.removeItem(PV_KEY); } catch (e) {} },
};
let preview = ss.get();
const pvm = location.hash.match(/^#\/preview\/([^/]+)\/([^/]+)(\/.*)?$/); // optional page after the token, e.g. /test/<id>
if (pvm) {
  // ?back=#/analysis/... : the admin page that opened this preview (only an admin page path is accepted).
  const back = new URLSearchParams(location.search).get('back') || '';
  preview = { roll: decodeURIComponent(pvm[1]).toUpperCase(), token: pvm[2], name: '', back: /^#\/[\w\/%.-]*$/.test(back) ? back : '' };
  ss.set(preview);
  const to = '#' + (pvm[3] || '/home');
  try { history.replaceState(null, '', location.pathname + to); } catch (e) { location.replace(to); }
}

/* ---------- State ---------- */
// BigO Assistant (chat.js) asks with the same sign-in as the rest of the site.
Assistant.init({
  headers: () => ({ 'X-Roll': me ? me.roll : '', 'X-Token': me && me.token ? me.token : '', ...(preview ? { 'X-Preview': preview.token } : {}) }),
  name: () => (me && me.name) || '',
  student: true,
});
let me = preview ? { roll: preview.roll, name: preview.name || preview.roll } : store.get(ME_KEY);
// A saved sign-in from before passwords (no token) counts as signed out.
if (!me || !me.roll || (!preview && !me.token)) me = null;

const V = {
  page: '', loading: false, loadErr: '',
  home: null, board: null, skew: 0,
  quiz: null, cur: 0, byQ: {}, qlb: null, lb: null, locked: null,
  confirm: false, busy: false, subErr: '', welcome: '', saving: 0, saveErr: false,
  login: { step: 'roll', roll: '', password: '', name: '', err: '', busy: false },
  filter: 'all', pastFilter: 'all', open: new Set(), flags: new Set(),
};
let navSeq = 0, autoSubmitting = false, reloadAt = 0, gAt = 0;
const now = () => Date.now() + V.skew;

/* ---------- Full screen (tests that require it) ---------- */
const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;
const fsSupported = () => !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
function enterFs() {
  const el = document.documentElement, fn = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!fn) return Promise.reject(new Error('unsupported'));
  try { const r = fn.call(el, { navigationUI: 'hide' }); return r && r.then ? r : Promise.resolve(); } catch (e) { return Promise.reject(e); }
}
function exitFs() {
  if (!fsEl()) return;
  const fn = document.exitFullscreen || document.webkitExitFullscreen;
  try { const r = fn && fn.call(document); if (r && r.catch) r.catch(() => {}); } catch (e) {}
}
const needsFs = () => !!(V.quiz && V.quiz.state === 'started' && V.quiz.fullscreen && fsSupported());

async function api(url, body) {
  const r = await fetch(window.API_BASE + url, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Roll': me ? me.roll : '', 'X-Token': me && me.token ? me.token : '', ...(preview ? { 'X-Preview': preview.token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await r.json(); } catch (e) {}
  if (r.status === 401 && preview) throw Object.assign(new Error(data.error || 'This student no longer exists, or your admin preview expired.'), { status: 401 });
  if (r.status === 401 && me) { logout(); throw new Error('Please sign in again.'); }
  if (r.status === 403 && data.mustReset && me && !preview) { if (!V.mustReset) { V.mustReset = true; setTimeout(route); } throw Object.assign(new Error(data.error), { status: 403, data }); }
  if (data && typeof data.now === 'number') V.skew = data.now - Date.now();
  if (!r.ok) throw Object.assign(new Error(data.error || `Something went wrong (${r.status}).`), { data, status: r.status });
  return data;
}

function setMe(s, token) {
  if (!s) return;
  me = { name: s.name, roll: s.roll, token: token || (me && me.token) || '' };
  if (preview) { preview.name = s.name; ss.set(preview); } else store.set(ME_KEY, me);
}

// Exit: close this tab (it was opened from the admin pages, which are still open), else go back to that admin page.
function exitPreview() {
  const back = (preview && preview.back) || '#/students';
  ss.del();
  try { window.close(); } catch (e) {}
  setTimeout(() => { location.href = '/admin' + back; }, 200);
}

function logout() {
  if (preview) return exitPreview();
  me = null; store.del(ME_KEY);
  Assistant.reset();
  Object.assign(V, { home: null, board: null, quiz: null, welcome: '' });
  V.login = { step: 'roll', roll: '', password: '', name: '', err: '', busy: false };
  V.showPw = false;
  if (location.hash !== '#/login') location.hash = '#/login'; else route();
}

/* ---------- Time helpers ---------- */
const fmtTime = ms => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
function dayLabel(date) {
  const t = V.home ? V.home.today : '';
  if (date === t) return 'Today';
  if (t && date === addDays(t, 1)) return 'Tomorrow';
  return fmtDay(date, { weekday: 'short', day: 'numeric', month: 'short' });
}
const hallName = h => /^\d+$/.test(h) ? 'Hall ' + h : h;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const mmss = s => fmtClock(Number(s) || 0);

function cdParts(target) {
  const s = Math.max(0, Math.floor((target - now()) / 1000));
  const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60, x = s % 60;
  return [...(d ? [[d, d === 1 ? 'day' : 'days']] : []), [h, 'hrs'], [m, 'min'], [x, 'sec']];
}
const cdInner = target => cdParts(target).map(([v, l]) => `<div><b>${String(v).padStart(2, '0')}</b><span>${l}</span></div>`).join('<i>:</i>');
const countdown = (target, cls = '') => `<div class="cd ${cls}" data-cd="${target}" role="timer" aria-label="Starts ${esc(new Date(target).toLocaleString())}">${cdInner(target)}</div>`;

/* ---------- Routing ---------- */
function route() {
  const h = location.hash.slice(1);
  if (!me) {
    if (store.get(ADMIN_KEY)) { location.replace('/admin'); return; }
    if (h !== '/login') { location.replace('#/login'); return; }
    navSeq++; V.page = 'login'; render(); return;
  }
  // Must choose a new password: only that page until it is done. #/password is also the voluntary change.
  if (!preview && (V.mustReset || h === '/password')) {
    navSeq++; V.loading = false; V.loadErr = ''; V.page = 'setpw';
    V.setpw = V.setpw || { current: '', p1: '', p2: '', err: '', field: '', busy: false };
    render(); return;
  }
  let m;
  if (h === '/home') return load('home', loadHome);
  if (h === '/upcoming') return location.replace('#/home');
  if (h === '/profile') return load('profile', loadHome);
  if (h === '/past') return load('past', loadHome);
  if (h === '/leaderboard') return openBoard('');
  if ((m = h.match(/^\/leaderboard\/([\w-]+)$/))) return openBoard(m[1]);
  if ((m = h.match(/^\/(?:test|quiz)\/([\w-]+)$/))) return load('quiz', stale => openQuiz(m[1], stale));
  if ((m = Notes.parse(h))) return openNotes(m);
  if ((m = Notes.parseTests(h))) return openTests(m);
  if ((m = Notes.parseArticles(h))) return openArticles(m);
  if (h === '/sheets') return load('sheets', async stale => { const d = await Sheet.list(); if (!stale()) V.sheets = d; });
  if ((m = h.match(/^\/sheets\/([\w-]+)$/))) { const id = m[1]; return load('sheet', async stale => { const d = await Sheet.load(id); if (!stale()) V.sheet = d; }); }
  if (h === '/revisit') return load('revisit', async stale => { const st = await Notes.loadRevisit(); if (!stale()) V.revisit = st; });
  location.replace('#/home');
}

async function load(page, fn) {
  const seq = ++navSeq;
  if (page !== 'home') V.welcome = '';
  Object.assign(V, { page, loading: true, loadErr: '', subErr: '', confirm: false, quiz: null, qlb: null, lb: null, locked: null, filter: 'all' });
  render();
  const stale = () => seq !== navSeq;
  try { await fn(stale); } catch (e) { if (stale()) return; V.loadErr = e.message; }
  if (stale()) return;
  V.loading = false;
  render();
  window.scrollTo(0, 0);
}

async function loadHome(stale) {
  const prof = V.page === 'profile';
  const [d, b, s, q, pf] = await Promise.all([api('/api/home'), prof ? api('/api/leaderboard').catch(() => null) : null, prof ? api('/api/solved').catch(() => null) : null,
    prof ? api('/api/practice?board=1').catch(() => null) : null, prof ? api('/api/profile').catch(() => null) : null]);
  if (stale()) return;
  V.home = d; V.board = b; V.solved = s; V.qz = q; V.pf = pf; setMe(d.me);
  if (prof) V.pages = {};
  watchUnlocks(d.items);
}

async function fetchBoard(id, stale, keep) {
  const pm = id === 'practice', qz = id === 'quizzes';
  const shb = id === 'sheets', ovb = id === 'overall';
  const [all, one] = await Promise.all([keep && id ? keep : api('/api/leaderboard'),
    pm ? api('/api/practice-board') : qz ? api('/api/quiz-board') : shb ? api('/api/sheet-board') : ovb ? api('/api/overall-board') : id ? api('/api/leaderboard/' + encodeURIComponent(id)) : null]);
  if (stale()) return;
  V.lb = pm ? { all, practice: one, quiz: null, rows: one.rows } : qz ? { all, quizzes: one, quiz: null, rows: one.rows } : shb ? { all, sheets: one, quiz: null, rows: one.rows } : ovb ? { all, overall: one, quiz: null, rows: one.rows }
    : { all, quiz: one ? one.test : null, rows: one ? one.rows : all.rows };
}
async function openBoard(id) {
  if (V.page !== 'lb' || !V.lb || V.loading) return load('lb', stale => fetchBoard(id, stale));
  const seq = ++navSeq, stale = () => seq !== navSeq;
  try { await fetchBoard(id, stale, V.lb.all); } catch (e) { if (!stale()) toast(e.message, true); return; }
  if (!stale()) render();
}

/* ---------- Notes (shared with the admin site: notes.js) ---------- */
const openNotes = parts => load('notes', async stale => {
  const st = await Notes.load(...parts);
  if (stale()) return;
  if (st.redirect) { location.replace(st.redirect); return; }
  V.notes = st;
});
const openArticles = parts => load('articles', async stale => {
  const st = await Notes.loadArticles(...parts);
  if (stale()) return;
  if (st.redirect) { location.replace(st.redirect); return; }
  V.articles = st;
});
const openTests = parts => load('stests', async stale => {
  const st = await Notes.loadTests(...parts);
  if (stale()) return;
  if (st.redirect) { location.replace(st.redirect); return; }
  V.stests = st;
});

async function openQuiz(id, stale) {
  try {
    const z = await api('/api/tests/' + encodeURIComponent(id));
    if (stale()) return;
    setQuiz(z);
  } catch (e) {
    if (e.status === 403 && e.data && e.data.startsAt) { if (!stale()) V.locked = { id, startsAt: e.data.startsAt }; return; }
    // The test was deleted (or no longer goes to this student): back to Results.
    if (e.status === 404) { if (!stale()) { toast('This test was removed.', false, { top: true, ms: 6000 }); location.replace('#/past'); } return; }
    throw e;
  }
}

const flagKey = id => 'dq-flags:' + (me ? me.roll : '') + ':' + id;
const kindOf = (Q, ans, i) => ans[i] < 0 ? 'skip' : ans[i] === Q[i].a ? 'ok' : 'bad';

/* When a submitted test's answer keys open (its window closes), say so at the top, once per test, on whatever page
   is open; Home and Results refresh to show it. The result page reloads itself at its own countdown. */
const unlockShown = new Set(), unlockTimers = new Map();
function noteUnlocked(id, title) {
  if (unlockShown.has(id)) return;
  unlockShown.add(id);
  toast(`Answer keys and analysis for "${title}" are open now.`, false, { top: true, ms: 8000 });
}
function watchUnlocks(items) {
  for (const it of items || []) {
    const a = it.attempt;
    if (!a || !a.locked || !a.revealAt || unlockTimers.has(it.id) || unlockShown.has(it.id)) continue;
    const wait = a.revealAt - now() + 1500;
    if (wait > 864e5) continue;                          // more than a day away: picked up on a later visit
    unlockTimers.set(it.id, setTimeout(() => {
      unlockTimers.delete(it.id);
      noteUnlocked(it.id, it.title);
      if (['home', 'past', 'profile'].includes(V.page)) route();
    }, Math.max(0, wait)));
  }
}

function setQuiz(z) {
  const was = V.quiz;
  V.quiz = z;
  V.fsGate = false;
  if (z.state === 'done' && z.attempt) {
    if (z.attempt.locked) watchUnlocks([{ id: z.id, title: z.title, attempt: z.attempt }]);
    else if (was && was.id === z.id && was.attempt && was.attempt.locked) noteUnlocked(z.id, z.title);
  }
  if (needsFs() && !fsEl()) {
    V.fsGate = true; // came back to a running test without full screen (reload, crash, new tab)
    api(`/api/tests/${encodeURIComponent(z.id)}/flag`, { type: 'reload' }).catch(() => {});
  }
  if (z.state === 'started') {
    V.byQ = { ...(z.attempt.byQ || {}) };
    V.cur = Math.max(0, Math.min(V.cur || 0, z.questions.length - 1));
    V.flags = new Set(store.get(flagKey(z.id)) || []);
  }
  if (z.state === 'done' && z.attempt.locked) { store.del(flagKey(z.id)); loadQuizBoard(z.id); return; }
  if (z.state === 'done') {
    const Q = z.questions, ans = z.attempt.ans;
    const firstWrong = Q.findIndex((_, i) => kindOf(Q, ans, i) === 'bad');
    V.filter = 'all';
    V.open = new Set(Q.map((_, i) => i));
    store.del(flagKey(z.id));
    loadQuizBoard(z.id);
  }
}

async function loadQuizBoard(id) {
  try { const d = await api('/api/leaderboard/' + encodeURIComponent(id)); if (V.quiz && V.quiz.id === id) { V.qlb = d.rows; render(); } } catch (e) {}
}

/* ---------- Shell ---------- */
// Shorter labels for the phone's bottom bar, where seven items share the width.
const BNAV_SHORT = { lb: 'Ranks' };
const NAV = [['home', '#/home', 'home', 'Home', 'H'], ['past', '#/past', 'bars', 'Results', 'R'], ['notes', '#/notes', 'book', 'Notes', 'N'], ['stests', '#/practice', 'target', 'Practice', 'T'], ['revisit', '#/revisit', 'bookmark', 'Revisit', 'V'], ['lb', '#/leaderboard', 'trophy', 'Leaderboard', 'L'], ['profile', '#/profile', 'user', 'Profile', 'P'],
  ['sheets', '#/sheets', 'checklist', 'Sheets', 'S'], ['articles', '#/articles', 'bulb', 'Articles', 'A']];
const NAV_SPLIT = 'sheets';   // a line above this item in the side menu: your own pages above, sheets and articles below

function crumbFor(active) {
  const z = V.quiz;
  if (V.page === 'quiz' && z) {
    const up = z.isToday && z.state !== 'done' ? ['#/home', 'Home'] : ['#/past', 'Results'];
    return `<a href="${up[0]}">${up[1]}</a><span>/</span><b>${esc(z.title)}</b>`;
  }
  if (V.page === 'notes' && V.notes && V.notes.level) return Notes.crumb(V.notes);
  if (V.page === 'stests' && V.stests && V.stests.level) return Notes.crumbTests(V.stests);
  if (V.page === 'articles' && V.articles && V.articles.article) return Notes.crumbArticles(V.articles);
  if (V.page === 'sheet' && V.sheet) return `<a href="#/sheets">Sheets</a><span>/</span><b>${esc(Sheet.title(V.sheet))}</b>`;
  return `<b>${(NAV.find(n => n[0] === active) || NAV[0])[3]}</b>`;
}

function shell(content) {
  const z = V.quiz;
  const active = V.page === 'quiz' ? (z && z.isToday && z.state !== 'done' ? 'home' : 'past') : V.page === 'sheet' ? 'sheets' : V.page;
  const up = V.home ? V.home.items.filter(i => i.state === 'upcoming' || (i.state === 'open' && i.isToday) || i.state === 'started').length : 0;
  const badge = k => k === 'home' && up ? `<span class="pill" title="${up} upcoming or live">${up}</span>` : '';
  const today = V.home ? fmtDay(V.home.today, { weekday: 'short', day: 'numeric', month: 'short' }) : new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  return `<div class="shell${UI.sideMini() ? ' mini' : ''}">${UI.sideEdge()}
    <aside class="side card">
      <a class="brand" href="#/home"><span class="logo">bo</span><span>BigONotebook</span></a>
      <nav aria-label="Main" style="display:grid;gap:2px">${NAV.map(([k, h, i, t, key]) => `${k === NAV_SPLIT ? '<hr class="nv-sep">' : ''}<a class="nv${active === k ? ' on' : ''}" href="${h}" title="${t} (press G then ${key})"${active === k ? ' aria-current="page"' : ''}>${icon(i)}<span>${t}</span>${badge(k) || `<kbd>G ${key}</kbd>`}</a>`).join('')}</nav>
      <div class="side-me">
        <a class="side-foot" href="#/profile" title="Your profile">${avatar(me.name, 'sm')}<div class="t"><b>${esc(me.name)}</b><span>${esc(me.roll)}</span></div></a>
        <button type="button" class="side-out" data-act="askLogout" title="${preview ? 'Exit preview' : 'Log out'}" aria-label="${preview ? 'Exit preview' : 'Log out'}">${icon('logout')}</button>
      </div>
    </aside>
    <main class="main">
      <header class="mtop"><a class="brand" href="#/home"><span class="logo">bo</span><span>BigONotebook</span></a><div class="mtop-r">${UI.modeBtn()}<a class="who" href="#/profile" aria-label="Your profile"><span>${esc(me.roll)}</span>${avatar(me.name, 'sm')}</a></div></header>
      <div class="topbar"><div class="crumb">${crumbFor(active)}</div><div class="tb-r"><span class="when">${esc(today)}</span>${UI.modeBtn()}</div></div>
      <div class="content">${content}</div>
    </main>
  </div>
  <nav class="bnav" aria-label="Main">${NAV.filter(n => n[0] !== 'revisit' && n[0] !== 'profile').map(([k, h, i, t]) => `<a href="${h}" class="${active === k ? 'on' : ''}"${active === k ? ' aria-current="page"' : ''} aria-label="${t}">${icon(i)}${BNAV_SHORT[k] || t}</a>`).join('')}</nav>
  ${V.askOut ? `<div class="overlay" data-act="noLogout"><div class="dialog slide-in" role="dialog" aria-modal="true" aria-labelledby="loh">
    <h2 id="loh">${preview ? 'Exit preview?' : 'Log out?'}</h2>
    <p>${preview ? 'You will go back to the admin dashboard.' : `You're signed in as <b>${esc(me.name)}</b> (${esc(me.roll)}). Sign in again with your roll number any time.`}</p>
    <div class="row"><button type="button" class="btn" data-act="noLogout">Cancel</button><button type="button" class="btn btn-danger armed" data-act="logout">${icon('logout')}${preview ? 'Exit preview' : 'Log out'}</button></div>
  </div></div>` : ''}`;
}

/* ---------- Sign in ---------- */
function viewLogin() {
  // The one sign-in page for everyone: a roll number signs in a student, an admin email opens the admin site.
  const S = V.login;
  return `${UI.modeBtn('corner')}<div class="auth-page">
  <main class="auth-main">
    <form class="card pad slide-in" id="lf" novalidate style="width:min(100%,420px);padding:32px">
      <a class="brand" href="#/login" style="margin-bottom:22px;padding:0"><span class="logo">bo</span>BigONotebook</a>
      <h2 style="font-size:26px;font-weight:800;margin:4px 0 22px">Sign in</h2>
      <div class="stack" style="gap:14px">
        <div class="field"><label for="rl">Username</label><input class="input mono" id="rl" value="${esc(S.roll)}" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="100" inputmode="text"></div>
        <div class="field"><label for="pw">Password</label>
          <div class="pw-wrap"><input class="input" id="pw" type="${V.showPw ? 'text' : 'password'}" value="${esc(S.password)}" autocomplete="current-password" maxlength="100" autocapitalize="off" spellcheck="false">
            <button type="button" class="pw-eye" data-act="togglePw" aria-label="${V.showPw ? 'Hide password' : 'Show password'}" aria-pressed="${!!V.showPw}" title="${V.showPw ? 'Hide password' : 'Show password'}">${icon(V.showPw ? 'eyeOff' : 'eye')}</button></div></div>
      </div>
      ${S.err ? `<p class="err" role="alert" style="margin-top:12px">${esc(S.err)}</p>` : ''}
      <button class="btn btn-primary btn-lg btn-block" style="margin-top:22px"${S.busy ? ' disabled' : ''}>${S.busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  </main>
  <footer class="auth-foot"><span>Tests run in full screen. Use a laptop or an Android phone.</span><span class="mono">Times in IST</span></footer>
</div>`;
}

/* ---------- Set a new password (required on first sign-in and after a reset; also the voluntary change) ---------- */
function viewSetPw() {
  const P = V.setpw, forced = !!V.mustReset;
  const field = (id, key, label, auto, hint) => `<div class="field"><label for="${id}">${label}</label>
      <input class="input" id="${id}" type="${V.showPw ? 'text' : 'password'}" value="${esc(P[key])}" autocomplete="${auto}" maxlength="100" autocapitalize="off" spellcheck="false"${P.field === key ? ' aria-invalid="true"' : ''}>${hint ? `<small class="muted" style="font-size:12.5px">${hint}</small>` : ''}</div>`;
  return `${UI.modeBtn('corner')}<div class="auth-page">
  <main class="auth-main">
    <form class="card pad slide-in" id="spf" novalidate style="width:min(100%,440px);padding:32px">
      <a class="brand" href="#/home" style="margin-bottom:22px;padding:0"><span class="logo">bo</span>BigONotebook</a>
      <h2 style="font-size:24px;font-weight:800;margin:4px 0 8px">${forced ? 'Set your own password' : 'Change your password'}</h2>
      <p class="muted" style="margin-bottom:20px;line-height:1.55">${forced
        ? `Hi ${esc(me.name)}. Before you start, choose a new password that only you know. You'll sign in with it from now on.`
        : 'Enter your current password, then choose a new one.'}</p>
      <div class="stack" style="gap:14px">
        ${forced ? '' : field('spc', 'current', 'Current password', 'current-password')}
        ${field('sp1', 'p1', 'New password', 'new-password', `At least 6 characters. Not your roll number.`)}
        ${field('sp2', 'p2', 'Type it again', 'new-password')}
        <label class="row" style="gap:8px;font-size:13.5px;color:var(--mute);cursor:pointer"><input type="checkbox" data-act="spShow"${V.showPw ? ' checked' : ''}> Show passwords</label>
      </div>
      ${P.err ? `<p class="err" role="alert" style="margin-top:12px">${esc(P.err)}</p>` : ''}
      <button class="btn btn-primary btn-lg btn-block" style="margin-top:22px"${P.busy ? ' disabled' : ''}>${P.busy ? 'Saving…' : 'Save password'}</button>
      <p style="text-align:center;margin-top:14px">${forced
        ? '<button type="button" class="back-link" data-act="spLogout">Not you? Log out</button>'
        : '<a class="back-link" href="#/profile">← Back to profile</a>'}</p>
    </form>
  </main>
  <footer class="auth-foot"><span>Keep your password to yourself. If you forget it, ask your teacher to reset it.</span></footer>
</div>`;
}
async function savePassword() {
  const P = V.setpw, forced = !!V.mustReset;
  if (P.busy) return;
  const fail = (msg, key, id) => { P.err = msg; P.field = key; P.busy = false; render(); const el = document.getElementById(id); if (el) el.focus(); };
  if (!forced && !P.current) return fail('Enter your current password.', 'current', 'spc');
  if (P.p1.length < 6) return fail('Use at least 6 characters.', 'p1', 'sp1');
  if (P.p1 !== P.p2) return fail("The two passwords don't match.", 'p2', 'sp2');
  P.busy = true; P.err = ''; P.field = ''; render();
  try {
    await api('/api/password', forced ? { password: P.p1 } : { password: P.p1, current: P.current });
    V.mustReset = false; V.setpw = null; V.showPw = false;
    toast(forced ? `Password saved. Welcome, ${me.name}!` : 'Password changed.');
    location.hash = '#/home';
    route();
  } catch (e) {
    const d = e.data || {};
    fail(e.message, d.field === 'current' ? 'current' : 'p1', d.field === 'current' ? 'spc' : 'sp1');
  }
}

/* ---------- Shared pieces ---------- */
const chips = list => list.map(t => `<span class="chip">${esc(t)}</span>`).join('');

function rulesList(it) {
  const fs = it.fullscreen;
  return `<ul class="rules">
    ${fs ? (fsSupported()
      ? `<li>${icon('expand')}<div><b>Runs in full screen</b><span>Pressing Esc or switching apps submits your test.</span></div></li>`
      : `<li class="warn">${icon('expand')}<div><b>Full screen isn't available here</b><span>This device can't go full screen, so the test runs normally. A laptop or Android phone is better.</span></div></li>`) : ''}
    <li>${icon('clock')}<div><b>${it.duration} minutes, then it submits</b><span>The clock starts when you press Start. There's no pause.</span></div></li>
    <li>${icon('check')}<div><b>Every answer saves instantly</b><span>A dropped connection won't lose your work.</span></div></li>
  </ul>`;
}

const metaLine = it => [`${it.duration} min`, plural(it.count, 'question'), it.fullscreen ? 'full screen' : ''].filter(Boolean).join(' · ');

function laterRow(it) {
  const live = it.state === 'open' || it.state === 'started';
  return `<a class="later-row" href="#/test/${encodeURIComponent(it.id)}">
    <div class="date-b"><span>${esc(fmtDay(it.date, { weekday: 'short' }))}</span><b>${Number(it.date.slice(8))}</b></div>
    <div class="t"><b>${esc(it.title)}</b><span>${esc(fmtTime(it.startsAt))} · ${esc(metaLine(it))}</span></div>
    ${live ? `<span class="btn btn-sm btn-primary">${it.state === 'started' ? 'Resume' : 'Start'}</span>` : countdown(it.startsAt, 'sm')}
  </a>`;
}

/* ---------- Home: what's next ---------- */
function viewHome() {
  const d = V.home, items = d.items;
  const first = me.name.split(' ')[0];
  const hr = new Date().getHours();
  const greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  const started = items.filter(i => i.state === 'started');
  const live = items.filter(i => i.state === 'open' && i.isToday);
  const upcoming = items.filter(i => i.state === 'upcoming').sort((a, b) => a.startsAt - b.startsAt);
  const welcome = V.welcome ? `<p class="note ok slide-in">${esc(V.welcome)}</p>` : '';

  const it = started[0] || live[0] || upcoming[0];
  if (!it) {
    return `${welcome}<div class="hero"><p class="hello">${greet}, ${esc(first)}</p><h1>No tests scheduled</h1><p class="meta">When your teacher schedules a test, it shows up here with a countdown.</p></div>
    <div class="dashed"><span>Nothing coming up right now.</span><a href="#/past">Past results →</a></div>`;
  }
  const link = `#/test/${encodeURIComponent(it.id)}`;
  let eyebrow, clock;
  if (it.state === 'started') {
    eyebrow = `<span class="live" style="color:var(--warn)"><span class="dot"></span>In progress</span>`;
    clock = `<div class="card panel"><span class="panel-label">Time left on your test</span><div class="cd" data-left="${it.attempt.deadline}">${cdInner(it.attempt.deadline)}</div>
      <div class="row"><a class="btn btn-primary btn-lg" href="${link}">Resume test ${icon('right')}</a></div></div>`;
  } else if (it.state === 'open') {
    eyebrow = `<span class="live"><span class="dot"></span>Live now</span>`;
    clock = `<div class="card panel"><span class="panel-label">Your clock starts when you press Start</span><div class="bigclock">${it.duration}:00<small>min</small></div>
      <div class="row"><a class="btn btn-primary btn-lg" href="${link}">Start test ${icon('right')}</a>${it.fullscreen && fsSupported() ? '<span class="muted" style="font-size:13px">Opens full screen</span>' : ''}</div></div>`;
  } else {
    eyebrow = `<span class="eyebrow">Next test · ${esc(dayLabel(it.date))}</span>`;
    clock = `<div class="card panel"><span class="panel-label">Opens in</span>${countdown(it.startsAt)}
      <div class="row"><button class="btn btn-primary btn-lg" disabled>Start test · ${esc(fmtTime(it.startsAt))}</button></div></div>`;
  }
  const alsoOpen = [...started, ...live].filter(i => i !== it), later = upcoming.filter(i => i !== it);
  return `${welcome}
  <div class="hero">
    <p class="hello">${greet}, ${esc(first)}</p>
    ${eyebrow}
    <h1>${esc(it.title)}</h1>
    <div class="meta">${it.state === 'upcoming' ? esc(fmtTime(it.startsAt)) + ' · ' : it.state === 'open' ? `Opened ${esc(fmtTime(it.startsAt))} · ` : ''}${esc(metaLine(it))}</div>
    ${it.description ? `<p class="muted" style="max-width:60ch;margin-top:4px">${esc(it.description)}</p>` : ''}
  </div>
  <div class="duo">${clock}<div class="card panel"><span class="panel-label">Before you start</span>${rulesList(it)}</div></div>
  ${it.topics.length ? `<div style="display:grid;gap:10px"><span class="panel-label">Covers</span><div class="chips">${chips(it.topics)}</div></div>` : ''}
  ${alsoOpen.length ? `<div style="display:grid;gap:12px;border-top:1px solid var(--line);padding-top:24px">
    <span class="panel-label">Also open now</span><div class="later">${alsoOpen.map(laterRow).join('')}</div>
  </div>` : ''}
  <div style="display:grid;gap:12px;border-top:1px solid var(--line);padding-top:24px">
    <span class="panel-label">Coming up</span>
    ${later.length ? `<div class="later">${later.map(laterRow).join('')}</div>` : '<div class="dashed"><span>Nothing else scheduled. New tests appear here the moment they\x27re published.</span><a href="#/past">Past results →</a></div>'}
  </div>`;
}

/* ---------- Results (history) ---------- */
function resultRow(z) {
  const a = z.state === 'done' ? z.attempt : null, f = a ? a.score / a.total : 0;
  return `<a class="rrow" href="#/test/${encodeURIComponent(z.id)}">
    <div class="date-b"><span>${esc(fmtDay(z.date, { month: 'short' }))}</span><b>${Number(z.date.slice(8))}</b></div>
    <div class="t"><b>${esc(z.title)}</b><span>${esc(fmtDay(z.date, { weekday: 'short', day: 'numeric', month: 'short' }))} · ${esc(metaLine(z))}</span></div>
    <div class="sc">${a ? `<span>${a.score}/${a.total}</span><div class="progress"><i style="width:${f * 100}%"></i></div>`
      : z.state === 'started' ? '<span class="badge warn"><span class="dot"></span>In progress</span>'
      : '<span class="badge">Not taken</span>'}</div>
    <span class="go">${a && a.locked ? `Answers at ${esc(fmtTime(a.revealAt))}` : a ? 'Review' : z.state === 'started' ? 'Resume' : 'Take it'}${icon('chev')}</span>
  </a>`;
}

function viewPast() {
  const P = V.home.items.filter(i => i.state !== 'upcoming' && !(i.isToday && i.state === 'open')).sort((a, b) => b.startsAt - a.startsAt);
  const head = `<div class="page-head"><h1>Results</h1><p>Every test you've been given. Open one to see your answers and the explanations, or take one you missed. Late attempts still count.</p></div>`;
  if (!P.length) return head + `<div class="dashed"><span>No results yet. Tests you've been given will show up here.</span><a href="#/home">Go home →</a></div>`;
  const done = P.filter(z => z.state === 'done'), todo = P.filter(z => z.state !== 'done');
  const scored = done;
  const avg = scored.length ? Math.round(scored.reduce((s, z) => s + z.attempt.score / z.attempt.total, 0) / scored.length * 100) : null;
  const list = V.pastFilter === 'todo' ? todo : V.pastFilter === 'done' ? done : P;
  return `${head}
  <div class="kpis">
    <div class="card kpi"><span class="k-label">Tests given</span><span class="k-val">${P.length}</span></div>
    <div class="card kpi"><span class="k-label">Completed</span><span class="k-val">${done.length}</span></div>
    <div class="card kpi"><span class="k-label">To do</span><span class="k-val">${todo.length}</span></div>
    <div class="card kpi"><span class="k-label">Your average</span><span class="k-val">${avg === null ? '–' : avg + '%'}</span></div>
  </div>
  <div class="toolbar" style="margin:0"><div class="seg" role="tablist" aria-label="Filter">${[['all', 'All', P.length], ['todo', 'To do', todo.length], ['done', 'Completed', done.length]].map(([k, t, n]) => `<button class="${V.pastFilter === k ? 'on' : ''}" role="tab" aria-selected="${V.pastFilter === k}" data-act="pfilter" data-f="${k}">${t} <span class="n">${n}</span></button>`).join('')}</div></div>
  ${list.length ? `<div class="card rlist">${list.map(resultRow).join('')}</div>` : `<div class="dashed"><span>${V.pastFilter === 'todo' ? "You're all caught up." : 'Nothing completed yet.'}</span></div>`}`;
}

/* ---------- Profile ----------
   Who you are and your streak, test scores, a year of activity (like GitHub's calendar), your numbers at a glance, the sheets
   with recent activity, then practice and quizzes: each a summary on the left and a list you page through (‹ ›) on the right. */
function viewProfile() {
  const d = V.home, items = d.items, pf = V.pf;
  const mine = V.board && V.board.rows.find(r => r.me);
  const done = items.filter(i => i.state === 'done').sort((a, b) => b.startsAt - a.startsAt);
  const todo = items.filter(i => i.state === 'open' && !i.isToday);
  const avg = done.length ? Math.round(done.reduce((s, i) => s + i.attempt.score / i.attempt.total, 0) / done.length * 100) : null;
  const st = pf ? pf.streak : null, hall = pf ? pf.hall : null;
  const sv = V.solved, prDone = sv ? Object.values(sv.solved).reduce((n, a) => n + a.length, 0) : 0;
  const qz = V.qz, qTaken = qz && qz.scores ? Object.values(qz.scores) : [];
  const qPts = qTaken.reduce((n, r) => n + (r.best || r).score, 0), qPoss = qTaken.reduce((n, r) => n + (r.best || r).total, 0);

  const hero = `<section class="card pf-hero">
    <div class="pf-id">${avatar(me.name, 'lg')}
      <div class="pf-who"><h1>${esc(me.name)}</h1>
        <div class="pf-sub"><span class="mono">${esc(me.roll)}</span>${hall ? `<span class="pf-dot"></span><span>${esc(hallName(hall))}</span>` : ''}</div>
        <div class="pf-acts">${preview ? '' : `<a class="btn btn-sm" href="#/password">${icon('lock')}Change password</a>`}<button class="btn btn-sm pf-out" data-act="askLogout">${icon('logout')}${preview ? 'Exit preview' : 'Log out'}</button></div>
      </div>
    </div>
    ${st ? `<div class="pf-streak${st.cur ? ' on' : ''}${st.today ? ' today' : ''}" data-tip="Days in a row with something done: a sheet problem or practice question ticked, a quiz or a test taken.">
      <span class="pf-flame" aria-hidden="true">${icon('flame')}</span>
      <div class="pf-sn"><b>${st.cur}</b><span>day streak</span></div>
      <div class="pf-sx"><span>Best <b>${st.best}</b></span><span>Active days <b>${st.active}</b></span></div>
      <p class="pf-nudge">${st.today ? 'Done for today. Keep it going tomorrow.' : st.cur ? 'Do one thing today to keep your streak.' : 'Solve one problem today to start a streak.'}</p>
    </div>` : ''}
  </section>`;

  const tile = (ic, label, val, sub, href, tip) => `<a class="card pf-tile" href="${href}" data-tip="${esc(tip)}"><span class="pf-ti">${icon(ic)}</span><span class="pf-tl">${label}</span><span class="pf-tv">${val}</span><span class="pf-ts">${sub}</span></a>`;
  const sh = pf && pf.sheets;
  const tiles = `<div class="pf-tiles">
    ${tile('checklist', 'Sheet problems', sh ? `${sh.solved}<small>/${sh.total}</small>` : '–', sh && sh.rank ? `#${sh.rank.rank} of ${sh.rank.of} · all halls` : 'Tick one to get ranked', '#/leaderboard/sheets', 'Different problems ticked across the sheets. A problem in two sheets counts once.')}
    ${tile('calendar', 'Tests', `${done.length}<small>${avg === null ? '' : ` · ${avg}%`}</small>`, mine ? `#${mine.rank} of ${V.board.rows.length} in your hall` : 'Take a test to get ranked', '#/leaderboard', 'Tests taken, with your average score. The rank is by test points in your hall.')}
    ${tile('target', 'Practice', sv ? `${prDone}<small>/${sv.total}</small>` : '–', sv && sv.rank ? `#${sv.rank.rank} of ${sv.rank.of} in your hall` : 'Mark one to get ranked', '#/leaderboard/practice', 'Practice questions marked as solved, out of all of them.')}
    ${tile('book', 'Quizzes', qTaken.length ? `${qPts}<small>/${qPoss}</small>` : '0', qz && qz.rank ? `#${qz.rank.rank} of ${qz.rank.of} in your hall` : 'Take one to get ranked', '#/leaderboard/quizzes', 'Your best score on each “Test yourself” quiz, added up.')}
  </div>`;

  return `<div class="pf">
  ${hero}
  ${scoreChart(done)}
  ${pf ? heatmap(pf) : ''}
  ${tiles}
  ${pf ? `<div class="pf-duo pf-top">${sheetsCard(pf)}${recentCard(pf)}</div>` : ''}
  ${practiceCard()}
  ${quizCard()}
  ${todo.length ? `<section style="display:grid;gap:12px">
    <div class="card-head" style="margin:0"><h2 style="font-size:16px">Catch up</h2><span class="muted" style="font-size:13px">Missed tests you can still take. They count as late.</span></div>
    <div class="card rlist">${todo.map(resultRow).join('')}</div>
  </section>` : ''}
  </div>`;
}

/* A year of activity, one square a day (weeks as columns, like GitHub). The darker, the more done that day.
   The squares share the card's width (no scrolling); a phone shows the last 4 or 5 months so they stay big enough to tap. */
const hmWeeks = () => innerWidth < 420 ? 17 : innerWidth < 640 ? 22 : 53;
const HM_KINDS = [['sheet problem', 'sheet problems'], ['practice question', 'practice questions'], ['quiz', 'quizzes'], ['test', 'tests']];
function heatmap(pf) {
  const D = x => new Date(x + 'T00:00:00Z'), iso = x => x.toISOString().slice(0, 10);
  const end = D(pf.today), start = new Date(end);
  const weeks = hmWeeks();
  start.setUTCDate(start.getUTCDate() - (weeks - 1) * 7 - end.getUTCDay());   // the Sunday that many weeks back
  const cells = [], months = [];
  let total = 0, i = 0, lastMonth = -1;
  for (const x = new Date(start); x <= end; x.setUTCDate(x.getUTCDate() + 1), i++) {
    const day = iso(x), c = pf.days[day], n = c ? c.reduce((a, b) => a + b, 0) : 0;
    total += n;
    const lvl = !n ? 0 : n <= 2 ? 1 : n <= 5 ? 2 : n <= 9 ? 3 : 4;
    const when = x.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const what = c ? c.map((k, j) => k ? `${k} ${HM_KINDS[j][k === 1 ? 0 : 1]}` : '').filter(Boolean).join(' · ') : '';
    cells.push(`<i class="hm-c l${lvl}${day === pf.today ? ' now' : ''}" data-tip="${esc(n ? `${plural(n, 'activity').replace('activitys', 'activities')} on ${when}: ${what}` : `Nothing on ${when}`)}"></i>`);
    if (x.getUTCDay() === 0 && x.getUTCMonth() !== lastMonth) { months.push([Math.floor(i / 7), x.toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' })]); lastMonth = x.getUTCMonth(); }
  }
  for (let k = months.length - 1; k > 0; k--) if (months[k][0] - months[k - 1][0] < 3) months.splice(k - 1, 1);   // no labels on top of each other
  const st = pf.streak;
  return `<section class="card pf-hm">
    <div class="pf-hm-top"><h2><b>${total}</b> ${total === 1 ? 'activity' : 'activities'} in the past ${weeks === 53 ? 'year' : Math.round(weeks * 7 / 30) + ' months'}</h2>
      <div class="pf-hm-k"><span>Active days <b>${st.active}</b></span><span>Max streak <b>${st.best}</b></span><span>Current <b>${st.cur}</b></span></div></div>
    <div class="hm">
      <div class="hm-d"><span></span><span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span></div>
      <div class="hm-r">
        <div class="hm-m">${months.map(([col, m]) => `<span style="left:${(col / weeks * 100).toFixed(2)}%">${esc(m)}</span>`).join('')}</div>
        <div class="hm-g" style="--cols:${weeks}">${cells.join('')}</div>
      </div>
    </div>
    <div class="pf-hm-foot"><span class="muted" data-tip="Each sheet problem or practice question ticked, each quiz and each test taken is one activity.">How is this counted?</span>
      <span class="hm-leg">Less<i class="hm-c l0"></i><i class="hm-c l1"></i><i class="hm-c l2"></i><i class="hm-c l3"></i><i class="hm-c l4"></i>More</span></div>
  </section>`;
}

/* Sheets: distinct problems solved (a ring split by level, like LeetCode), and each sheet's progress. */
function sheetsCard(pf) {
  const s = pf.sheets, f = s.total ? s.solved / s.total : 0, R = 52, C = 2 * Math.PI * R;
  const L = [['E', 'Easy', 'ok'], ['M', 'Medium', 'warn'], ['H', 'Hard', 'bad']];
  // the ring: one arc per level, in proportion to what was solved
  let off = 0;
  const arcs = L.map(([k, , c]) => { const len = s.total ? s.levels[k][0] / s.total * C : 0; const a = len ? `<circle class="pf-arc ${c}" r="${R}" cx="60" cy="60" stroke-dasharray="${len.toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}"/>` : ''; off += len; return a; }).join('');
  return `<section class="card pf-sheets">
    <div class="card-head" style="margin:0"><h2 style="font-size:16px">Sheets</h2><a class="btn btn-sm" href="#/sheets">Open sheets</a></div>
    <div class="pf-sh">
      <div class="pf-ring"><svg viewBox="0 0 120 120" aria-hidden="true"><circle class="pf-arc bg" r="${R}" cx="60" cy="60"/>${arcs}</svg>
        <div><b>${s.solved}</b><span>of ${s.total}</span><small>${Math.round(f * 100)}% solved</small></div></div>
      <div class="pf-lv">${L.map(([k, n, c]) => `<div class="pf-lvr"><span class="sh-lv ${c}">${n}</span><span class="mono">${s.levels[k][0]}<small>/${s.levels[k][1]}</small></span><span class="progress sh-pr ${c}"><i style="width:${s.levels[k][1] ? s.levels[k][0] / s.levels[k][1] * 100 : 0}%"></i></span></div>`).join('')}</div>
    </div>
    <div class="pf-shl">${s.list.map(x => `<a href="#/sheets/${encodeURIComponent(x.id)}"><span>${esc(x.title)}</span><span class="progress"><i style="width:${x.count ? x.done / x.count * 100 : 0}%"></i></span><span class="mono">${x.done}/${x.count}</span></a>`).join('')}</div>
    <a class="pf-rank" href="#/leaderboard/sheets">${icon('trophy')}${s.rank ? `<span><b>#${s.rank.rank}</b> of ${s.rank.of} on the sheets leaderboard · all halls</span>` : '<span>Tick a sheet problem to join the sheets leaderboard</span>'}${icon('chev')}</a>
  </section>`;
}

/* Recent activity: the latest problems, quizzes and tests, newest first. */
function topicOf(key) {
  for (const l of Notes.CATALOG) for (const sub of l.subjects) for (const t of sub.topics) {
    if (t.files && t.files.quiz === key) return { t: t.title, href: `#/notes/${l.id}/${sub.id}/${t.id}/quiz` };
    if (t.files && t.files.test === key) return { t: t.title, href: `#/practice/${l.id}/${sub.id}/${t.id}` };
  }
  return { t: key, href: '#/notes' };
}
function ago(ms) {
  const s = Math.max(0, (Date.now() + (V.skew || 0) - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return plural(Math.floor(s / 3600), 'hour') + ' ago';
  if (s < 86400 * 7) { const d = Math.floor(s / 86400); return d === 1 ? 'yesterday' : `${d} days ago`; }
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
function recentCard(pf) {
  const LV = { E: ['Easy', 'ok'], M: ['Medium', 'warn'], H: ['Hard', 'bad'] };
  const row = r => {
    if (r.type === 'sheet') return `<a class="pf-ra" href="${esc(r.u)}" target="_blank" rel="noopener noreferrer"><span class="pf-ri ok">${icon('check')}</span><span class="pf-rt"><b>${esc(r.t)}</b><small>Solved · <span class="sh-lv ${LV[r.l][1]}">${LV[r.l][0]}</span></small></span><span class="pf-rw">${esc(ago(r.at))}</span></a>`;
    if (r.type === 'test') return `<a class="pf-ra" href="#/test/${encodeURIComponent(r.id)}"><span class="pf-ri">${icon('calendar')}</span><span class="pf-rt"><b>${esc(r.t)}</b><small>Test · ${r.s}/${r.n}</small></span><span class="pf-rw">${esc(ago(r.at))}</span></a>`;
    const tp = topicOf(r.key);
    if (r.type === 'quiz') return `<a class="pf-ra" href="${tp.href}"><span class="pf-ri">${icon('book')}</span><span class="pf-rt"><b>${esc(tp.t)}</b><small>Test yourself quiz · ${r.s}/${r.n}</small></span><span class="pf-rw">${esc(ago(r.at))}</span></a>`;
    return `<a class="pf-ra" href="${tp.href}"><span class="pf-ri">${icon('target')}</span><span class="pf-rt"><b>${esc(tp.t)}</b><small>Practice · ${plural(r.n, 'question')} marked</small></span><span class="pf-rw">${esc(ago(r.at))}</span></a>`;
  };
  return pagerCard('recent', 'Recent activity', pf.recent, row, '<div class="dashed"><span>What you solve and take shows up here.</span></div>', 'pf-recent');
}

// Profile: every test's score in date order, as a line (the latest score is called out above it).
function scoreChart(done) {
  const pts = done.slice().sort((a, b) => a.startsAt - b.startsAt).map(i => ({ t: i.title, d: i.date, s: i.attempt.score, n: i.attempt.total, p: i.attempt.score / i.attempt.total * 100 }));
  if (!pts.length) return '';
  const W = 600, H = 170, n = pts.length;
  const x = i => n === 1 ? W / 2 : 14 + i * (W - 28) / (n - 1), y = p => 8 + (100 - p) / 100 * (H - 16);
  const line = pts.map((q, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(q.p).toFixed(1)}`).join(' ');
  const area = n > 1 ? `${line} L${x(n - 1).toFixed(1)} ${y(0).toFixed(1)} L${x(0).toFixed(1)} ${y(0).toFixed(1)} Z` : '';
  const last = pts[n - 1], prev = pts[n - 2];
  const diff = prev ? Math.round(last.p - prev.p) : null;
  return `<section style="display:grid;gap:12px">
    <div class="card-head" style="margin:0"><h2 style="font-size:16px">Test scores</h2></div>
    <div class="card sc-card">
      <div class="sc-top"><div><span class="panel-label">Latest</span><span class="sc-big">${Math.round(last.p)}%<small>${last.s}/${last.n}</small></span></div>
        ${diff !== null ? `<span class="sc-diff ${diff > 0 ? 'up' : diff < 0 ? 'down' : ''}">${diff > 0 ? '▲ ' + diff : diff < 0 ? '▼ ' + -diff : '±0'}% vs previous test</span>` : ''}</div>
      <div class="sc-plot">
        <div class="sc-grid"><span style="top:0%">100%</span><span style="top:50%">50%</span><span style="top:100%">0%</span></div>
        <div class="sc-area">
          <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${area ? `<path class="sc-fill" d="${area}"/>` : ''}<path class="sc-line" d="${line}" vector-effect="non-scaling-stroke"/></svg>
          ${pts.map((q, i) => `<button type="button" class="sc-pt${i === n - 1 ? ' last' : ''}" style="left:${x(i) / W * 100}%;top:${y(q.p) / H * 100}%" aria-label="${esc(q.t)}, ${esc(short(q.d))}: ${q.s} of ${q.n}"><i></i><span class="sc-tip"><span><b>${q.s}/${q.n}</b> · ${Math.round(q.p)}%</span><small>${esc(q.t)}</small><small>${esc(short(q.d))}</small></span></button>`).join('')}
        </div>
      </div>
      ${n > 1 ? `<div class="sc-x"><span>${esc(short(pts[0].d))}</span><span>${esc(short(last.d))}</span></div>` : ''}
    </div>
  </section>`;
}

/* A card with a list shown five at a time; ‹ › page through it. Only the card redraws when paging (see 'pgGo'). */
const PAGE_SIZE = 5, PAGERS = {};
function pagerCard(id, title, items, row, emptyHtml = '', cls = '') {
  const make = () => {
    V.pages = V.pages || {};
    const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    const pg = V.pages[id] = Math.min(Math.max(0, V.pages[id] || 0), pages - 1), from = pg * PAGE_SIZE, list = items.slice(from, from + PAGE_SIZE);
    return `<section class="card pf-list ${cls}" data-pager="${id}">
      <div class="card-head" style="margin:0"><h2 style="font-size:16px">${title}</h2>
        ${pages > 1 ? `<div class="pf-pg"><span class="mono">${list.length > 1 ? `${from + 1}–${from + list.length}` : from + 1} of ${items.length}</span>
          <button type="button" class="pf-pgb" data-act="pgGo" data-id="${id}" data-d="-1" aria-label="Previous"${pg === 0 ? ' disabled' : ''}>${icon('chevl')}</button>
          <button type="button" class="pf-pgb" data-act="pgGo" data-id="${id}" data-d="1" aria-label="Next"${pg === pages - 1 ? ' disabled' : ''}>${icon('chev')}</button></div>` : ''}</div>
      ${items.length ? `<div class="pf-rl">${list.map(row).join('')}</div>` : emptyHtml}
    </section>`;
  };
  PAGERS[id] = make;
  return make();
}

// Profile: practice. Left, questions completed (ring by subject, hall rank); right, each topic, paged.
function practiceCard() {
  const s = V.solved;
  if (!s) return '';
  const rows = [];
  for (const l of Notes.CATALOG) for (const sub of l.subjects) for (const t of sub.topics) {
    const key = t.files && t.files.test, n = key && s.totals[key];
    if (n) rows.push({ l, sub, t, n, k: (s.solved[key] || []).length });
  }
  if (!rows.length) return '';
  return `<div class="pf-duo pf-top">
    <section class="card pf-sum"><div class="card-head" style="margin:0"><h2 style="font-size:16px">Practice</h2><a class="btn btn-sm" href="#/practice">Open practice</a></div>
      ${Notes.progressCard(s, '#/leaderboard/practice')}</section>
    ${pagerCard('practice', 'Practice by topic', rows, r => `<a class="pr-row" href="#/practice/${r.l.id}/${r.sub.id}/${r.t.id}">
        <span class="pr-t"><b>${esc(r.t.title)}</b><small>${esc(r.l.name)} · ${esc(r.sub.title)}</small></span>
        <span class="pr-bar"><i style="width:${r.k / r.n * 100}%"></i></span>
        <span class="pr-v${r.k === r.n ? ' all' : ''}">${r.k}/${r.n}</span></a>`)}
  </div>`;
}

// Profile: the notes "Test yourself" quizzes. Left, the totals and hall rank; right, the best score on each, paged.
function quizCard() {
  const q = V.qz;
  if (!q || !q.keys) return '';
  const have = new Set(q.keys), rows = [];
  for (const l of Notes.CATALOG) for (const sub of l.subjects) for (const t of sub.topics) {
    const key = t.files && t.files.quiz;
    if (key && have.has(key)) { const r = q.scores[key]; rows.push({ l, sub, t, b: r ? r.best || r : null }); }
  }
  if (!rows.length) return '';
  const taken = rows.filter(r => r.b), pts = taken.reduce((n, r) => n + r.b.score, 0), poss = taken.reduce((n, r) => n + r.b.total, 0);
  return `<div class="pf-duo pf-top">
    <section class="card pf-sum"><div class="card-head" style="margin:0"><h2 style="font-size:16px">Test yourself quizzes</h2><a class="btn btn-sm" href="#/notes">Open notes</a></div>
      <div class="pf-mini">
        <div data-tip="Notes quizzes you have taken, out of all of them."><span>Quizzes taken</span><b>${taken.length}<small>/${rows.length}</small></b></div>
        <div data-tip="Your best score on each quiz you took, added up."><span>Points</span><b>${pts}<small>/${poss}</small></b></div>
        <div data-tip="Share of answers right on your best attempts."><span>Right answers</span><b>${poss ? Math.round(pts / poss * 100) + '%' : '–'}</b></div>
        <div data-tip="Your place on the quizzes leaderboard in your hall."><span>Hall rank</span><b>${q.rank ? `#${q.rank.rank}<small> of ${q.rank.of}</small>` : '–'}</b></div>
      </div>
      <a class="pf-rank" href="#/leaderboard/quizzes">${icon('trophy')}<span>${q.rank ? `<b>#${q.rank.rank}</b> of ${q.rank.of} on the quizzes leaderboard in your hall` : 'Take a quiz to join the quizzes leaderboard'}</span>${icon('chev')}</a>
    </section>
    ${pagerCard('quizzes', 'Quizzes by topic', rows, r => `<a class="pr-row" href="#/notes/${r.l.id}/${r.sub.id}/${r.t.id}/quiz">
        <span class="pr-t"><b>${esc(r.t.title)}</b><small>${esc(r.l.name)} · ${esc(r.sub.title)}${r.b ? '' : ' · Not taken yet'}</small></span>
        <span class="pr-bar"><i style="width:${r.b ? r.b.score / r.b.total * 100 : 0}%"></i></span>
        <span class="pr-v${r.b && r.b.score === r.b.total ? ' all' : ''}">${r.b ? `${r.b.score}/${r.b.total}` : '–'}</span></a>`)}
  </div>`;
}

/* ---------- Quiz: before start ---------- */
function viewIntro() {
  const z = V.quiz, tl = z.topicList || [];
  return `<div class="hero">
    <span class="eyebrow">${z.isToday ? "Today's test" : 'Past test · ' + esc(short(z.date)) + ' · counts as late'}</span>
    <h1>${esc(z.title)}</h1>
    <div class="meta">${esc(metaLine(z))} · 1 attempt</div>
    ${z.description ? `<p class="muted" style="max-width:60ch;margin-top:4px">${esc(z.description)}</p>` : ''}
  </div>
  <div class="duo">
    <div class="card panel">
      <span class="panel-label">Your clock starts when you press Start</span>
      <div class="bigclock">${z.duration}:00<small>min</small></div>
      ${z.fullscreen ? `<div class="note warn">${fsSupported() ? '<b>This test runs in full screen.</b> Pressing Esc, switching apps or leaving full screen in any way <b>submits your test immediately</b>.' : 'This test normally runs in full screen, but this device doesn\x27t support it, so it will run normally.'}</div>` : ''}
      <div class="row"><button class="btn btn-primary btn-lg" data-act="start"${V.busy || preview ? ' disabled' : ''}>${V.busy ? 'Starting…' : 'Start test ' + icon('right')}</button>${preview ? '<span class="muted" style="font-size:13px">Disabled in admin preview</span>' : ''}</div>
      ${V.subErr ? `<p class="err" role="alert">${esc(V.subErr)}</p>` : ''}
    </div>
    <div class="card panel"><span class="panel-label">Before you start</span>${rulesList(z)}</div>
  </div>
  ${tl.length ? `<div style="display:grid;gap:10px"><span class="panel-label">Covers</span>${z.topics && tl.some(t => z.topics[t]) ? `<div class="topics">${tl.map(t => `<div class="topic"><div><b>${esc(t)}</b>${z.topics[t] ? `<small>${esc(z.topics[t])}</small>` : ''}</div></div>`).join('')}</div>` : `<div class="chips">${chips(tl)}</div>`}</div>` : ''}`;
}

function viewLocked() {
  const it = V.home && V.home.items.find(i => i.id === V.locked.id);
  return `<div class="hero"><span class="eyebrow">Not open yet</span><h1>${it ? esc(it.title) : 'This test'}</h1>
    <div class="meta">Opens ${esc(new Date(V.locked.startsAt).toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' }))}</div></div>
  <div class="card panel" style="max-width:520px"><span class="panel-label">Opens in</span>${countdown(V.locked.startsAt)}<div class="row"><a class="btn" href="#/home">Back to home</a></div></div>`;
}

/* ---------- Quiz: taking ---------- */
const optHtml = (q, j) => q.p ? `<pre>${esc(q.o[j])}</pre>` : esc(q.o[j]);
const answered = q => Number.isInteger(V.byQ[q.id]);
const leftMs = () => V.quiz && V.quiz.attempt ? V.quiz.attempt.deadline - now() : 0;
const saveText = () => V.saveErr ? 'Not saved, retrying' : V.saving ? 'Saving…' : `${icon('check')}Saved`;
const flagBtn = q => { const on = V.flags.has(q.id); return `<button type="button" class="flag-btn${on ? ' on' : ''}" data-act="flag" aria-pressed="${on}" aria-label="${on ? 'Flagged for review' : 'Flag for review'}">${icon('flag')}<span class="lbl-t">${on ? 'Flagged' : 'Flag for review'}</span></button>`; };

function viewTake() {
  const z = V.quiz, Q = z.questions, N = Q.length, q = Q[V.cur];
  const done = Q.filter(answered).length, left = N - done, last = V.cur === N - 1;
  const nflag = Q.filter(x => V.flags.has(x.id)).length;
  const ms = leftMs(), fs = z.fullscreen && fsSupported();
  return `<div class="thead"><header class="tbar">
    <div class="tbar-l"><h1>${esc(z.title)}</h1><span class="save-state${V.saveErr ? ' off' : ''}" id="savestate">${saveText()}</span></div>
    ${fs ? '<div class="fs-on"><span class="dot"></span>Full screen on · leaving it submits your test</div>' : ''}
    <div class="tbar-r">
      <div class="timer${ms < 60_000 ? ' low' : ''}" id="timerBox" role="timer" aria-label="Time left">${icon('clock')}<span id="timer">${fmtClock(Math.max(0, ms) / 1000)}</span></div>
      <button class="btn btn-primary btn-sm" data-act="submit"${V.busy ? ' disabled' : ''}>${V.busy ? 'Submitting…' : 'Submit'}</button>
    </div>
  </header>
  ${N <= 60 ? `<div class="segbar" aria-hidden="true">${Q.map((qq, i) => `<i class="${i === V.cur ? 'cur' : answered(qq) ? 'done' : ''}"></i>`).join('')}</div>` : ''}</div>
  <div class="take">
    <section class="qmain" aria-label="Question"><div class="qwrap" id="qcard">
      <div class="qhead"><span class="q-count">Question <b>${V.cur + 1}</b> of ${N}${q.t ? ' · ' + esc(q.t) : ''}</span>${flagBtn(q)}</div>
      <h2 class="q-text">${esc(q.q)}</h2>
      ${q.c ? `<pre class="code"><code>${esc(q.c)}</code></pre>` : ''}
      <div class="options" role="radiogroup" aria-label="Answers">${q.o.map((o, i) => `<button class="option${V.byQ[q.id] === i ? ' sel' : ''}" role="radio" aria-checked="${V.byQ[q.id] === i}" data-act="pick" data-i="${i}"><span class="k">${L[i]}</span><span class="b">${optHtml(q, i)}</span></button>`).join('')}</div>
      ${V.subErr ? `<p class="err" role="alert">${esc(V.subErr)}</p>` : ''}
      <div class="q-nav">
        <button class="btn" data-act="go" data-q="${V.cur - 1}"${V.cur ? '' : ' disabled'} aria-label="Previous question">${icon('left')}<span class="prev-t">Previous</span></button>
        ${flagBtn(q)}
        ${last ? `<button class="btn btn-primary" data-act="submit"${V.busy ? ' disabled' : ''}>Submit test ${icon('check')}</button>` : `<button class="btn btn-primary" data-act="go" data-q="${V.cur + 1}">Next ${icon('right')}</button>`}
      </div>
    </div></section>
    <aside class="rail" aria-label="All questions"><div class="rail-sticky">
      <div class="pal-head"><b>Questions</b><span>${done} done${nflag ? ` · ${nflag} flagged` : ''}</span></div>
      <div class="pal-grid">${Q.map((qq, i) => `<button class="pal${answered(qq) ? ' done' : ''}${i === V.cur ? ' cur' : ''}${V.flags.has(qq.id) ? ' flag' : ''}" data-act="go" data-q="${i}" aria-label="Question ${i + 1}${answered(qq) ? ', answered' : ''}${V.flags.has(qq.id) ? ', flagged' : ''}"${i === V.cur ? ' aria-current="step"' : ''}>${i + 1}</button>`).join('')}</div>
      <div class="legend"><span><i style="background:var(--line-2)"></i>Answered</span><span><i style="border:1px solid var(--line-3)"></i>Not yet</span><span><i class="dotw"></i>Flagged</span></div>
      <div class="keys"><b>Keyboard</b><span><kbd>1</kbd>–<kbd>${q.o.length}</kbd> choose · ${q.o.length < 6 ? '<kbd>F</kbd> flag · ' : ''}<kbd>←</kbd> <kbd>→</kbd> move</span>${fs ? '<span class="esc"><kbd>Esc</kbd> submits the test</span>' : ''}</div>
    </div></aside>
  </div>
  ${V.confirm ? `<div class="overlay"><div class="dialog confirm slide-in" role="dialog" aria-modal="true" aria-labelledby="cfh">
    <h2 id="cfh">${left ? `Submit with ${plural(left, 'question')} unanswered?` : 'Submit your test?'}</h2>
    <p>${nflag ? `You flagged ${plural(nflag, 'question')} to look at again. ` : ''}You can't change your answers after submitting. There's ${fmtClock(Math.max(0, ms) / 1000)} left.</p>
    <div class="row"><button class="btn" data-act="noconfirm">Keep going</button><button class="btn btn-primary" data-act="finish">Submit now</button></div>
  </div></div>` : ''}`;
}

function viewFsGate() {
  const z = V.quiz, n = z.questions.length, done = z.questions.filter(answered).length;
  return `<div class="card empty fs-gate" role="alertdialog" aria-labelledby="fsh" aria-describedby="fsd"><div class="ico">${icon('expand')}</div>
    <h3 id="fsh">${V.fsGate === 'left' ? "Your test couldn't be submitted" : 'Your test is still running'}</h3>
    <p id="fsd">${V.fsGate === 'left' ? 'You left full screen, so your test is being submitted, but it didn\'t go through. Check your connection and submit again.'
      : 'This test must be taken in full screen. Return to full screen to keep answering. Leaving full screen again will submit your test.'}</p>
    <p class="fs-stat"><span>Time left <b id="timer">${fmtClock(Math.max(0, leftMs()) / 1000)}</b></span><span>Answered <b>${done} of ${n}</b></span></p>
    <div class="row fs-acts">
      <button class="btn btn-primary btn-lg" data-act="fsResume"${V.busy ? ' disabled' : ''}>${icon('expand')}Return to full screen</button>
      <button class="btn btn-danger btn-lg" data-act="fsSubmit"${V.busy ? ' disabled' : ''}>${V.busy ? 'Submitting…' : 'Submit my test'}</button>
    </div>
    ${V.subErr ? `<p class="err" role="alert">${esc(V.subErr)}</p>` : ''}
    <p class="muted" style="font-size:13px;margin-top:14px">The timer keeps running and your answers are saved. ${done < n ? `${plural(n - done, 'question')} still unanswered.` : ''}</p></div>`;
}

/* ---------- Result ---------- */
function topicsOf(Q) {
  const m = new Map();
  Q.forEach(q => { if (q.t) m.set(q.t, (m.get(q.t) || 0) + 1); });
  return [...m.keys()];
}

function standing(rows, mine, quizMode) {
  if (!mine) return '';
  if (mine.rank === 1) return rows.length > 1 ? 'Top of the class.' : 'Only one on the board so far.';
  const above = rows[mine.rank - 2];
  if (!above) return '';
  if (quizMode) {
    if (above.score === mine.score) return `Same score as #${above.rank}. They finished ${Math.max(1, Math.round((mine.secs || 0) - (above.secs || 0)))} s sooner.`;
    const d = above.score - mine.score;
    return `${plural(d, 'more correct answer')} to reach #${above.rank}.`;
  }
  const d = above.points - mine.points;
  return d > 0 ? `${plural(d, 'more point')} to pass #${above.rank}.` : `Level on points with #${above.rank}; they were faster.`;
}

const endNoteOf = A => A.endReason === 'left-fullscreen' ? `<span class="badge bad end-note">Submitted because you left full screen</span>`
  : A.auto ? `<span class="badge warn end-note">${icon('clock')}Auto-submitted when time ran out</span>` : '';

/** Score, rank, time and class average: shown as soon as the student submits (the board is live). */
function scoreTiles(z, A) {
  const N = A.total, rows = V.qlb, mine = rows && rows.find(r => r.me);
  const avg = rows && rows.length ? rows.reduce((s, r) => s + r.score, 0) / rows.length : null;
  return `<div class="kpis">
    <div class="card kpi"><span class="k-label">Score</span><span class="k-val">${A.score}<small>/${N}</small></span><span class="k-sub">${N ? Math.round(A.score / N * 100) : 0}%</span></div>
    <a class="card kpi" href="#/leaderboard/${encodeURIComponent(z.id)}" style="text-decoration:none;color:inherit"><span class="k-label">Rank in your hall</span><span class="k-val">${mine ? `#${mine.rank}<small> of ${rows.length}</small>` : '–'}</span><span class="k-sub">${rows ? esc(standing(rows, mine, true)) || 'See the leaderboard' : 'Loading…'}</span></a>
    <div class="card kpi"><span class="k-label">Time taken</span><span class="k-val">${mmss(A.secs)}</span><span class="k-sub">of ${z.duration}:00</span></div>
    <div class="card kpi"><span class="k-label">Hall average</span><span class="k-val">${avg === null ? '–' : avg.toFixed(1)}</span><span class="k-sub">${rows ? plural(rows.length, 'student') + ' so far' : 'Loading…'}</span></div>
  </div>`;
}

/** Submitted while the test window is still open: score and rank show now; the answer review waits until it closes. */
function viewHeld() {
  const z = V.quiz, A = z.attempt, endNote = endNoteOf(A);
  return `<div class="hero">
    <span class="live"><span class="dot"></span>Submitted</span>
    <h1>${esc(z.title)}</h1>
    <div class="meta">${esc(fmtWhen(A.at))} · you took ${mmss(A.secs)}</div>
    ${endNote ? `<div style="margin-top:6px">${endNote}</div>` : ''}
  </div>
  ${scoreTiles(z, A)}
  <div class="card panel unlock">
    <div class="unlock-head"><span class="unlock-ico">${icon('lock')}</span>
      <div><h2>Answer keys and analysis unlock at ${esc(fmtTime(A.revealAt))}</h2><span>when the test closes for everyone</span></div></div>
    <div class="unlock-cd"><span class="panel-label">Unlocks in</span>${countdown(A.revealAt)}</div>
    <p class="unlock-why">Others may still be writing, so the answer review opens for everyone at the same time. This page updates by itself.</p>
  </div>`;
}

function viewResult() {
  if (V.quiz.attempt.locked) return viewHeld();
  const z = V.quiz, Q = z.questions, N = Q.length, A = z.attempt, ans = A.ans, sc = A.score;
  const kind = i => kindOf(Q, ans, i);
  const counts = { all: N, wrong: 0, right: 0, skip: 0 };
  Q.forEach((_, i) => { const k = kind(i); counts[k === 'ok' ? 'right' : k === 'bad' ? 'wrong' : 'skip']++; });
  const topicStats = topicsOf(Q).map(t => {
    const ix = Q.map((q, i) => q.t === t ? i : -1).filter(i => i >= 0);
    const r = ix.filter(i => kind(i) === 'ok').length;
    return { t, r, n: ix.length, f: r / ix.length };
  });
  const weak = topicStats.filter(s => s.f < .67).sort((a, b) => a.f - b.f).slice(0, 2).map(s => s.t);
  const show = i => V.filter === 'all' || (V.filter === 'right' && kind(i) === 'ok') || (V.filter === 'wrong' && kind(i) === 'bad') || (V.filter === 'skip' && kind(i) === 'skip');
  const item = i => {
    const q = Q[i], a = ans[i], k = kind(i), open = V.open.has(i);
    return `<article class="card rvx${open ? ' open' : ''}" id="r${i}">
      <button class="rvx-h" data-act="rv" data-q="${i}" aria-expanded="${open}"><span class="n ${k}">Q${i + 1}</span><span class="t"><b>${esc(q.q)}</b><span>${q.t ? esc(q.t) + ' · ' : ''}${k === 'ok' ? 'Correct' : k === 'bad' ? 'Wrong' : 'Not answered'}</span></span>${icon('chevd')}</button>
      ${open ? `<div class="rvx-b">
        ${q.c ? `<pre class="code"><code>${Notes.hlCpp(q.c)}</code></pre>` : ''}
        <ol class="rv-opts">${q.o.map((_, j) => {
          const right = j === q.a, mine = j === a;
          const tag = right && mine ? `${icon('check')}Your answer · correct` : right ? `${icon('check')}Correct answer` : mine ? 'Your answer' : '';
          return `<li class="${right ? 'ok' : mine ? 'bad' : ''}"${mine && !right ? ` title="You picked ${L[j]}; the right answer is ${L[q.a]}"` : ''}><span class="k">${L[j]}</span><span class="v">${optHtml(q, j)}</span>${tag ? `<span class="rv-tag">${tag}</span>` : ''}</li>`;
        }).join('')}</ol>
        ${k === 'skip' ? `<p class="rv-skip">${icon('minus')}You did not answer this one.</p>` : ''}
        ${q.e ? `<div class="why">
          <div class="why-h">${icon('bulb')}<b>Explanation</b><span class="why-a">Answer <b>${L[q.a]}</b> · ${q.p ? `<code>${esc(q.o[q.a])}</code>` : esc(q.o[q.a])}</span></div>
          <p>${esc(q.e)}</p>
        </div>` : ''}
      </div>` : ''}
    </article>`;
  };
  const shown = Q.map((_, i) => i).filter(show);
  const endNote = endNoteOf(A);
  return `<div class="hero">
    <span class="eyebrow">${z.isToday ? "Today's test" : 'Past test · ' + esc(short(z.date))} · submitted</span>
    <h1>${esc(z.title)}</h1>
    <div class="meta">${esc(fmtWhen(A.at))} · you took ${mmss(A.secs)}</div>
    ${endNote ? `<div style="margin-top:6px">${endNote}</div>` : ''}
  </div>
  ${scoreTiles(z, A)}
  <div class="duo">
    <section class="card panel">
      <div class="card-head" style="margin:0"><h2>Your answers</h2><span class="muted" style="font-size:12px">in the order you saw them</span></div>
      <div class="amap">${Q.map((_, i) => { const k = kind(i); return `<button class="am ${k}" data-act="jump" data-q="${i}" aria-label="Question ${i + 1}, ${k === 'ok' ? 'correct' : k === 'bad' ? 'wrong' : 'not answered'}" title="Q${i + 1} · ${k === 'ok' ? 'correct' : k === 'bad' ? `wrong: you picked ${L[ans[i]]}, answer ${L[Q[i].a]}` : 'not answered'}">${i + 1}${k === 'ok' ? icon('check') : k === 'bad' ? '' : icon('minus')}</button>`; }).join('')}</div>
    </section>
    ${topicStats.length ? `<section class="card panel">
      <div class="card-head" style="margin:0"><h2>By topic</h2><span class="muted" style="font-size:12px">correct / asked</span></div>
      <div class="bars">${topicStats.map(s => `<div class="bar"><span class="lab">${esc(s.t)}</span><div class="track"><i class="${s.f < .5 ? 'low' : ''}" style="width:${s.f * 100}%"></i></div><span class="v">${s.r}/${s.n}</span></div>`).join('')}</div>
      ${weak.length ? `<p class="muted" style="font-size:13px;border-top:1px solid var(--line);padding-top:12px">Practise next: ${weak.map(t => `<span style="color:var(--ink)">${esc(t)}</span>`).join(' and ')}.</p>` : ''}
    </section>` : ''}
  </div>
  <section style="display:grid;gap:12px">
    <div class="section-head" style="margin:0"><h2>${V.filter === 'wrong' ? `The ${counts.wrong} you missed` : 'Review answers'}</h2>
      <div class="seg" role="tablist" aria-label="Show">${[['wrong', 'Wrong'], ['all', 'All'], ['right', 'Correct'], ['skip', 'Skipped']].filter(([k]) => k === 'all' || counts[k]).map(([k, t]) => `<button class="${V.filter === k ? 'on' : ''}" role="tab" aria-selected="${V.filter === k}" data-act="filter" data-f="${k}">${t} <span class="n">${counts[k]}</span></button>`).join('')}</div>
    </div>
    ${shown.length ? shown.map(item).join('') : '<div class="dashed"><span>Nothing here.</span></div>'}
  </section>`;
}

/* ---------- Leaderboard ---------- */
const BOARD_TIPS = {
  tests: 'Everyone in your hall, ranked by test points: one point for every right answer across all tests. Pick a single test to see its own board.',
  practice: 'Everyone in your hall, ranked by how many practice problems they have marked as solved.',
  quizzes: 'Everyone in your hall, ranked by the “Test yourself” quizzes at the end of each notes topic: the best score on each quiz, added up.',
  sheets: 'Everyone, from every hall, ranked by the sheet problems they have ticked. A problem that is in two sheets counts once.',
  overall: 'Everyone, from every hall, on one score: right answers in tests, practice questions done, quiz points and sheet problems ticked, one point each.',
};
const boardTabs = mode => `<div class="seg lb-tabs" role="tablist">${[['tests', '#/leaderboard', 'Tests'], ['practice', '#/leaderboard/practice', 'Practice'], ['quizzes', '#/leaderboard/quizzes', 'Quizzes'], ['sheets', '#/leaderboard/sheets', 'Sheets'], ['overall', '#/leaderboard/overall', 'Overall']]
  .map(([k, h, x]) => `<a href="${h}" role="tab" aria-selected="${mode === k}" class="${mode === k ? 'on' : ''}" data-tip="${BOARD_TIPS[k]}">${x}</a>`).join('')}</div>`;
const RANK_TIP = 'Position in your hall. The same score shares the same position.';
const boardHead = (hall, line, ctl, raw) => `<div class="page-head lb-headx"><h1>Leaderboard</h1>
    <div class="lb-ctl">${ctl}</div>
    <p>${hall ? `<span style="color:var(--ink)">${esc(hallName(hall))}</span> only. ` : ''}${raw ? line : esc(line)}</p></div>`;
function viewPracticeBoard() {
  const { all, practice: p, rows } = V.lb, mine = rows.find(r => r.me);
  const top = Math.max(1, ...rows.map(r => r.solved));
  const shown = rows.slice(0, 50), extra = mine && !shown.includes(mine) ? mine : null;
  const row = r => `<div class="lb-row${r.me ? ' me' : ''}"><span class="lb-rank">${r.rank}</span>
      <span class="lb-name">${avatar(r.name, 'sm' + (r.me ? ' me' : ''))}<span>${esc(r.name)}</span>${r.me ? '<span class="you">you</span>' : ''}</span>
      <span class="lb-sc"><span>${r.solved}</span><span class="progress" style="flex:1"><i style="width:${r.solved / top * 100}%"></i></span></span>
      <span class="lb-t">${plural(r.topics, 'topic')}</span></div>`;
  let line = '';
  if (mine) {
    const above = rows.find(r => r.rank === mine.rank - 1) || rows.filter(r => r.rank < mine.rank).pop();
    line = mine.rank === 1 ? (rows.length > 1 ? 'Top of the hall.' : 'Only one on the board so far.')
      : above ? `${plural(above.solved - mine.solved + 1, 'more problem')} to pass #${above.rank}.` : '';
  }
  return `${boardHead(p.hall, 'Ranked by practice problems solved.', boardTabs('practice'))}
  ${rows.length ? `<div class="lb-wrap">
    <div class="card lb-main">
      <div class="lb-head"><span data-tip="${RANK_TIP}">#</span><span>Student</span><span class="h-sc"><span data-tip="Practice problems marked as solved, across all topics.">Solved</span></span><span class="lb-t"><span data-tip="Topics with at least one practice problem solved.">Topics</span></span></div>
      ${shown.map(row).join('')}${extra ? `<div class="lb-gap">⋯</div>${row(extra)}` : ''}
    </div>
    <aside class="lb-side">
      <div class="card panel" style="gap:10px"><span class="panel-label">Your position</span>
        ${mine ? `<span class="bigrank">#${mine.rank}<small> of ${rows.length}</small></span><span style="font-size:14px;line-height:1.5;color:var(--ink-2)">${esc(line)}</span>`
          : '<span style="font-size:14px;color:var(--ink-2)">Solve a practice problem to get on the board.</span>'}
        <a href="#/practice" style="font-size:13px;text-decoration:none">Go to practice →</a>
      </div>
    </aside>
  </div>` : '<div class="dashed"><span>No one has solved a practice problem yet. Be the first on the board.</span></div>'}`;
}
/** Notes "Test yourself" quizzes: the best score on each quiz, added up. */
function viewQuizBoard() {
  const { quizzes: q, rows } = V.lb, mine = rows.find(r => r.me);
  const top = Math.max(1, ...rows.map(r => r.points));
  const shown = rows.slice(0, 50), extra = mine && !shown.includes(mine) ? mine : null;
  const row = r => `<div class="lb-row${r.me ? ' me' : ''}"><span class="lb-rank">${r.rank}</span>
      <span class="lb-name">${avatar(r.name, 'sm' + (r.me ? ' me' : ''))}<span>${esc(r.name)}</span>${r.me ? '<span class="you">you</span>' : ''}</span>
      <span class="lb-sc"><span>${r.points} pts</span><span class="progress" style="flex:1"><i style="width:${r.points / top * 100}%"></i></span></span>
      <span class="lb-t" title="${r.quizzes} of ${q.total} quizzes taken, ${r.avgPct}% right">${r.quizzes}/${q.total}</span></div>`;
  let line = '';
  if (mine) {
    const above = rows.filter(r => r.rank < mine.rank).pop();
    line = mine.rank === 1 ? (rows.length > 1 ? 'Top of the hall.' : 'Only one on the board so far.')
      : above ? `${plural(above.points - mine.points + 1, 'more point')} to pass #${above.rank}. Take a new quiz, or retake one to beat your best.` : '';
  }
  return `${boardHead(q.hall, 'Your best score on each “Test yourself” quiz in the notes, added up. Same points: the better average ranks higher.', boardTabs('quizzes'))}
  ${rows.length ? `<div class="lb-wrap">
    <div class="card lb-main">
      <div class="lb-head"><span data-tip="${RANK_TIP}">#</span><span>Student</span><span class="h-sc"><span data-tip="The best score on each notes quiz, added up. A retake only counts if it beats the best.">Points</span></span><span class="lb-t"><span data-tip="Quizzes taken, out of all the “Test yourself” quizzes in the notes.">Quizzes</span></span></div>
      ${shown.map(row).join('')}${extra ? `<div class="lb-gap">⋯</div>${row(extra)}` : ''}
    </div>
    <aside class="lb-side">
      <div class="card panel" style="gap:10px"><span class="panel-label">Your position</span>
        ${mine ? `<span class="bigrank">#${mine.rank}<small> of ${rows.length}</small></span><span style="font-size:14px;line-height:1.5;color:var(--ink-2)">${esc(line)}</span>
          <span style="font-size:13px;color:var(--mute)">${mine.quizzes} of ${q.total} quizzes taken · ${mine.avgPct}% right</span>`
          : '<span style="font-size:14px;color:var(--ink-2)">Take a “Test yourself” quiz at the end of a notes topic to get on the board.</span>'}
        <a href="#/notes" style="font-size:13px;text-decoration:none">Go to notes →</a>
      </div>
    </aside>
  </div>` : '<div class="dashed"><span>No one has taken a notes quiz yet. Be the first on the board.</span></div>'}`;
}
/** Sheets: every student from every hall, by distinct sheet problems ticked. */
function viewSheetBoard() {
  const { sheets: q, rows } = V.lb, mine = rows.find(r => r.me);
  const top = Math.max(1, ...rows.map(r => r.solved));
  const shown = rows.slice(0, 50), extra = mine && !shown.includes(mine) ? mine : null;
  const row = r => `<div class="lb-row${r.me ? ' me' : ''}"><span class="lb-rank">${r.rank}</span>
      <span class="lb-name">${avatar(r.name, 'sm' + (r.me ? ' me' : ''))}<span>${esc(r.name)}${r.hall ? `<small class="lb-hall">${esc(hallName(r.hall))}</small>` : ''}</span>${r.me ? '<span class="you">you</span>' : ''}</span>
      <span class="lb-sc"><span>${r.solved}</span><span class="progress" style="flex:1"><i style="width:${r.solved / top * 100}%"></i></span></span>
      <span class="lb-t lb-lv" title="Easy · Medium · Hard"><span class="sh-lv ok">${r.E}</span><span class="sh-lv warn">${r.M}</span><span class="sh-lv bad">${r.H}</span></span></div>`;
  let line = '';
  if (mine) {
    const above = rows.filter(r => r.rank < mine.rank).pop();
    line = mine.rank === 1 ? (rows.length > 1 ? 'Top of the board.' : 'Only one on the board so far.')
      : above ? `${plural(above.solved - mine.solved + 1, 'more problem')} to pass #${above.rank}.` : '';
  }
  return `${boardHead(null, 'Everyone from every hall, ranked by sheet problems ticked.', boardTabs('sheets'))}
  ${rows.length ? `<div class="lb-wrap">
    <div class="card lb-main">
      <div class="lb-head"><span data-tip="Position among all students. The same count shares the same position.">#</span><span>Student</span><span class="h-sc"><span data-tip="Different sheet problems ticked as solved.">Solved</span></span><span class="lb-t lb-lv" data-tip="Of those: Easy, Medium and Hard."><span class="sh-lv ok">E</span><span class="sh-lv warn">M</span><span class="sh-lv bad">H</span></span></div>
      ${shown.map(row).join('')}${extra ? `<div class="lb-gap">⋯</div>${row(extra)}` : ''}
    </div>
    <aside class="lb-side">
      <div class="card panel" style="gap:10px"><span class="panel-label">Your position</span>
        ${mine ? `<span class="bigrank">#${mine.rank}<small> of ${rows.length}</small></span><span style="font-size:14px;line-height:1.5;color:var(--ink-2)">${esc(line)}</span>`
          : '<span style="font-size:14px;color:var(--ink-2)">Tick a sheet problem as solved to get on the board.</span>'}
        <a href="#/sheets" style="font-size:13px;text-decoration:none">Go to sheets →</a>
      </div>
    </aside>
  </div>` : '<div class="dashed"><span>No one has ticked a sheet problem yet. Be the first on the board.</span></div>'}`;
}
/** Overall: every student from every hall on one score (tests + practice + quizzes + sheets, one point each). */
const OV_PARTS = [['tests', 'Tests', 'right answers in tests'], ['practice', 'Practice', 'practice questions done'], ['quizzes', 'Quizzes', 'quiz points (best score on each)'], ['sheets', 'Sheets', 'sheet problems ticked']];
function viewOverallBoard() {
  const { rows } = V.lb, mine = rows.find(r => r.me);
  const top = Math.max(1, ...rows.map(r => r.total));
  const shown = rows.slice(0, 50), extra = mine && !shown.includes(mine) ? mine : null;
  const parts = r => OV_PARTS.map(([k, n]) => `${n} ${r[k]}`).join(' · ');
  const row = r => `<div class="lb-row${r.me ? ' me' : ''}"><span class="lb-rank">${r.rank}</span>
      <span class="lb-name">${avatar(r.name, 'sm' + (r.me ? ' me' : ''))}<span>${esc(r.name)}<small class="lb-hall">${esc(parts(r))}</small></span>${r.me ? '<span class="you">you</span>' : ''}</span>
      <span class="lb-sc"><span>${r.total}</span><span class="progress" style="flex:1"><i style="width:${r.total / top * 100}%"></i></span></span>
      <span class="lb-t">${r.hall ? esc(hallName(r.hall)) : ''}</span></div>`;
  let line = '';
  if (mine) {
    const above = rows.filter(r => r.rank < mine.rank).pop();
    line = mine.rank === 1 ? (rows.length > 1 ? 'Top of the whole class.' : 'Only one on the board so far.')
      : above ? `${plural(above.total - mine.total + 1, 'more point')} to pass #${above.rank}.` : '';
  }
  return `${boardHead(null, 'Everyone from every hall on one score: one point for each right answer in a test, practice question done, quiz point and sheet problem ticked.', boardTabs('overall'))}
  ${rows.length ? `<div class="lb-wrap">
    <div class="card lb-main">
      <div class="lb-head"><span data-tip="Position among all students. The same score shares the same position.">#</span><span>Student</span><span class="h-sc"><span data-tip="Tests + practice + quizzes + sheets, one point each.">Score</span></span><span class="lb-t">Hall</span></div>
      ${shown.map(row).join('')}${extra ? `<div class="lb-gap">⋯</div>${row(extra)}` : ''}
    </div>
    <aside class="lb-side">
      <div class="card panel" style="gap:10px"><span class="panel-label">Your position</span>
        ${mine ? `<span class="bigrank">#${mine.rank}<small> of ${rows.length}</small></span><span style="font-size:14px;line-height:1.5;color:var(--ink-2)">${esc(line)}</span>
          <div class="ov-parts">${OV_PARTS.map(([k, n, tip]) => `<div data-tip="${esc(tip)}"><span>${n}</span><b>${mine[k]}</b></div>`).join('')}<div class="ov-sum"><span>Total</span><b>${mine.total}</b></div></div>`
          : '<span style="font-size:14px;color:var(--ink-2)">Take a test, mark a practice question, take a quiz or tick a sheet problem to get on the board.</span>'}
      </div>
    </aside>
  </div>` : '<div class="dashed"><span>No scores yet. Be the first on the board.</span></div>'}`;
}
function viewBoard() {
  if (V.lb.overall) return viewOverallBoard();
  if (V.lb.sheets) return viewSheetBoard();
  if (V.lb.practice) return viewPracticeBoard();
  if (V.lb.quizzes) return viewQuizBoard();
  const { all, quiz, rows } = V.lb, qm = !!quiz;
  const mine = rows.find(r => r.me);
  const opts = all.tests.map(z => `<option value="${esc(z.id)}"${quiz && quiz.id === z.id ? ' selected' : ''}>${esc(short(z.date))} · ${esc(z.title)}${z.isToday ? ' (today)' : ''}</option>`).join('');
  const maxPts = Math.max(1, ...rows.map(r => r.points || 0));
  const shown = rows.slice(0, 50), extra = mine && !shown.includes(mine) ? mine : null;
  const row = r => {
    const f = qm ? (r.total ? r.score / r.total : 0) : (r.points || 0) / maxPts;
    return `<div class="lb-row${r.me ? ' me' : ''}"><span class="lb-rank">${r.rank}</span>
      <span class="lb-name">${avatar(r.name, 'sm' + (r.me ? ' me' : ''))}<span>${esc(r.name)}</span>${r.me ? '<span class="you">you</span>' : ''}</span>
      <span class="lb-sc"><span>${qm ? `${r.score}/${r.total}` : `${r.points} pts`}</span><span class="progress" style="flex:1"><i style="width:${f * 100}%"></i></span></span>
      <span class="lb-t">${qm ? mmss(r.secs) : `${r.avgPct}%`}</span></div>`;
  };
  return `${boardHead(all.hall, quiz ? `<b>${esc(quiz.title)}</b> · ${esc(fmtDay(quiz.date))}. Higher score first; on the same score, the faster time ranks higher.` : 'One point for every right answer across every test. Ties go to the faster total time.',
    `${boardTabs('tests')}<label class="sr" for="lbq">Choose a leaderboard</label><select class="input lb-pick" id="lbq" data-tip="All tests adds up every test. Pick one test to see the board for just that test."><option value="">All tests</option>${opts}</select>`, true)}
  ${rows.length ? `<div class="lb-wrap">
    <div class="card lb-main">
      <div class="lb-head"><span data-tip="${RANK_TIP}">#</span><span>Student</span>
        <span class="h-sc"><span data-tip="${qm ? 'Right answers out of the questions in this test.' : 'One point for every right answer, across every test taken.'}">${qm ? 'Score' : 'Points'}</span></span>
        <span class="lb-t"><span data-tip="${qm ? 'How long they took. On the same score, the faster time ranks higher.' : 'Share of answers right, across all the tests they took.'}">${qm ? 'Time' : 'Average'}</span></span></div>
      ${shown.map(row).join('')}${extra ? `<div class="lb-gap">⋯</div>${row(extra)}` : ''}
    </div>
    <aside class="lb-side">
      <div class="card panel" style="gap:10px"><span class="panel-label">Your position</span>
        ${mine ? `<span class="bigrank">#${mine.rank}<small> of ${rows.length}</small></span><span style="font-size:14px;line-height:1.5;color:var(--ink-2)">${esc(standing(rows, mine, qm))}</span>`
          : `<span style="font-size:14px;color:var(--ink-2)">${quiz ? "You haven't taken this test yet." : 'Take a test to get on the board.'}</span>`}
        ${mine && qm ? `<a href="#/test/${encodeURIComponent(quiz.id)}" style="font-size:13px;text-decoration:none">Review your answers →</a>` : ''}
      </div>
      <p class="muted" style="font-size:12px;line-height:1.5;padding:0 4px">Only names and scores are shown. Roll numbers stay private.</p>
    </aside>
  </div>` : '<div class="dashed"><span>No scores yet. Be the first on the board.</span></div>'}`;
}

/* ---------- Render ---------- */
function render() {
  // The assistant is off when signed out and while a test is running (the server checks that too).
  Assistant.setEnabled(!!me && V.page !== 'login' && V.page !== 'setpw' && !V.mustReset && !(V.quiz && V.quiz.state === 'started'));
  if (V.page === 'login' || !me) { $app.innerHTML = viewLogin(); document.title = 'Sign in · BigONotebook'; return; }
  if (V.page === 'setpw') { $app.innerHTML = viewSetPw(); document.title = 'Set your password · BigONotebook'; return; }
  if (!V.loading && !V.loadErr && V.quiz && V.quiz.state === 'started' && V.page === 'quiz') {
    // Focus mode: no sidebar or menus while a test is running.
    $app.innerHTML = `<div class="focus">${V.fsGate ? viewFsGate() : viewTake()}</div>`;
    document.title = V.quiz.title + ' · BigONotebook';
    return;
  }
  let html;
  if (V.loading) html = `<div class="skel" style="height:44px;width:50%"></div><div class="duo"><div class="skel" style="height:240px"></div><div class="skel" style="height:240px"></div></div>`;
  else if (V.loadErr) html = `<div class="card empty"><h3>Couldn't load this page</h3><p>${esc(V.loadErr)}</p><button class="btn btn-primary" data-act="retry">Try again</button></div>`;
  else if (V.page === 'home') html = viewHome();
  else if (V.page === 'profile') html = viewProfile();
  else if (V.page === 'past') html = viewPast();
  else if (V.page === 'lb') html = viewBoard();
  else if (V.page === 'notes') html = V.notes ? Notes.view(V.notes) : '';
  else if (V.page === 'stests') html = V.stests ? Notes.viewTests(V.stests) : '';
  else if (V.page === 'revisit') html = V.revisit ? Notes.viewRevisit(V.revisit) : '';
  else if (V.page === 'articles') html = V.articles ? Notes.viewArticles(V.articles) : '';
  else if (V.page === 'sheets') html = V.sheets ? Sheet.listView(V.sheets) : '';
  else if (V.page === 'sheet') html = V.sheet ? Sheet.view(V.sheet) : '';
  else if (V.locked) html = viewLocked();
  else if (V.quiz && V.quiz.state === 'started') html = viewTake();
  else if (V.quiz && V.quiz.state === 'done') html = `<div data-ai-page style="display:contents">${viewResult()}</div>`;
  else if (V.quiz) html = viewIntro();
  else html = '';
  $app.innerHTML = shell(html) + noticeView() + (preview ? `<div class="pv-bar" role="status">${icon('user')}<span>Viewing as <b>${esc(me.name)}</b> <span class="mono">${esc(me.roll)}</span> · read-only</span><button class="btn btn-sm" data-act="exitPreview">Exit</button></div>` : '');
  const nt = V.page === 'notes' ? Notes.title(V.notes) : V.page === 'stests' ? Notes.titleTests(V.stests) : V.page === 'revisit' ? 'Revisit' : V.page === 'articles' ? Notes.titleArticles(V.articles) : V.page === 'sheets' ? 'Sheets' : V.page === 'sheet' ? Sheet.title(V.sheet) : '';
  document.title = (preview ? 'Preview · ' : '') + (V.quiz ? `${V.quiz.title} · BigONotebook` : nt ? `${nt} · BigONotebook` : 'BigONotebook');
}

/* Clocks: countdowns to start, and the time left in a running test. */
setInterval(() => {
  let hitZero = false;
  document.querySelectorAll('[data-cd]').forEach(el => {
    const t = +el.dataset.cd;
    el.innerHTML = cdInner(t);
    if (t - now() <= 0) hitZero = true;
  });
  document.querySelectorAll('[data-left]').forEach(el => { el.innerHTML = cdInner(+el.dataset.left); });
  if (hitZero && Date.now() - reloadAt > 5000) { reloadAt = Date.now(); setTimeout(route, 1200); }
  if (V.quiz && V.quiz.state === 'started') {
    const ms = leftMs();
    const el = document.getElementById('timer'), box = document.getElementById('timerBox');
    if (el) el.textContent = fmtClock(Math.max(0, ms) / 1000);
    if (box) box.classList.toggle('low', ms < 60_000);
    document.title = `${fmtClock(Math.max(0, ms) / 1000)} · ${V.quiz.title}`;
    if (ms <= 0 && !autoSubmitting) {
      autoSubmitting = true;
      syncClock().then(() => {
        if (V.quiz && V.quiz.state === 'started' && leftMs() > 1500) return; // more time was added
        toast("Time's up! Submitting your answers…");
        return finish(true);
      }).finally(() => { autoSubmitting = false; });
    } else if (Date.now() - clockAt > 15_000) syncClock();
  } else if (V.quiz && V.quiz.state === 'done' && (V.quiz.isToday || (V.quiz.attempt && V.quiz.attempt.locked)) && Date.now() - clockAt > 15_000) syncClock();
}, 1000);

/* Live clock: an open test checks its deadline every 15 s, so time the teacher adds (or a reopened test) shows up here. */
let clockAt = 0, clockBusy = false;
async function syncClock() {
  const z = V.quiz;
  if (!z || clockBusy || preview) return null;
  clockBusy = true; clockAt = Date.now();
  try {
    const c = await api('/api/tests/' + encodeURIComponent(z.id) + '/clock');
    if (V.quiz !== z) return c;
    if (z.state === 'started' && c.status === 'started' && c.deadline && c.deadline !== z.attempt.deadline) {
      const added = Math.round((c.deadline - z.attempt.deadline) / 60_000);
      z.attempt.deadline = c.deadline;
      toast(added > 0 ? `${added} more minute${added === 1 ? '' : 's'} added to your test.` : 'Your test time was updated.', false, { top: true, ms: 8000 });
    } else if ((z.state === 'started' && c.status === 'done') || (z.state === 'done' && c.status === 'started')) {
      route(); // finished elsewhere, or reopened by the teacher
    } else if (z.state === 'done' && z.attempt && z.attempt.locked && c.status === 'done' && c.locked === false) {
      route(); // the teacher unlocked the answer keys early
    } else if (c.status === 'none') {
      route(); // the test was deleted: the page reload sends them back to Results
    }
    return c;
  } catch (e) { return null; } finally { clockBusy = false; }
}

/* ---------- Actions ---------- */
function goTo(q) {
  if (!V.quiz || V.quiz.state !== 'started' || q < 0 || q >= V.quiz.questions.length) return;
  V.cur = q; render();
  const c = document.getElementById('qcard');
  if (c && c.getBoundingClientRect().top < 0) c.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

function toggleFlag() {
  const z = V.quiz; if (!z || z.state !== 'started') return;
  const id = z.questions[V.cur].id;
  if (V.flags.has(id)) V.flags.delete(id); else V.flags.add(id);
  store.set(flagKey(z.id), [...V.flags]);
  render();
}

function setSaveState() {
  const el = document.getElementById('savestate');
  if (el) { el.innerHTML = saveText(); el.classList.toggle('off', V.saveErr); }
}

async function saveAnswer(qid, choice) {
  const z = V.quiz;
  V.saving++; setSaveState();
  try {
    await api(`/api/tests/${encodeURIComponent(z.id)}/answer`, { qid, choice });
    V.saveErr = false;
  } catch (e) {
    if (e.data && e.data.done) { toast(e.message, true); V.saving--; route(); return; }
    V.saveErr = true; // the full answer set is sent again on submit
  }
  V.saving--; setSaveState();
}

function pick(i) {
  const q = V.quiz.questions[V.cur];
  if (V.byQ[q.id] === i) return;
  V.byQ[q.id] = i; V.confirm = false; V.subErr = '';
  render();
  saveAnswer(q.id, i);
}

async function finish(auto = false, reason = null) {
  if (V.busy) return;
  const z = V.quiz, seq = navSeq;
  V.busy = true; V.confirm = false; V.subErr = ''; render();
  try {
    const res = await api(`/api/tests/${encodeURIComponent(z.id)}/submit`, { byQ: V.byQ, auto, reason });
    if (res.state === 'started') { // the teacher added time just now
      if (seq === navSeq) { setQuiz(res); toast('More time was added. Keep going.', false, { top: true, ms: 8000 }); }
    } else {
      // Every finished test ends with the same clear popup (leaving full screen shows its own, from onFsChange).
      if (seq === navSeq) { V.qlb = null; setQuiz(res); window.scrollTo(0, 0);
        if (!reason) showNotice(auto ? "Time's up" : 'Test submitted', auto ? 'Your test was submitted automatically. Your answers were saved.' : 'Your answers were saved.'); }
      exitFs();
    }
  } catch (e) {
    V.subErr = e.message + ' Your answers are saved. Try again.';
  }
  V.busy = false;
  if (seq === navSeq) render();
}

async function startQuiz() {
  if (V.busy || preview) return;
  if (V.quiz.fullscreen && fsSupported() && !fsEl()) {
    try { await enterFs(); }
    catch (e) { V.subErr = 'This test must be taken in full screen. Allow full screen when your browser asks, then press Start again.'; render(); return; }
  }
  V.busy = true; V.subErr = ''; render();
  try { const z = await api(`/api/tests/${encodeURIComponent(V.quiz.id)}/start`, {}); V.cur = 0; setQuiz(z); window.scrollTo(0, 0); }
  catch (e) { V.subErr = e.message; exitFs(); }
  V.busy = false; render();
}

async function signIn() {
  const S = V.login;
  if (S.busy) return;
  const fail = (msg, id) => { S.err = msg; S.busy = false; render(); const el = document.getElementById(id); if (el) el.focus(); };
  const id = S.roll.replace(/\s+/g, '');
  if (!id) return fail('Enter your username.', 'rl');
  if (!S.password) return fail('Enter the password.', 'pw');
  // An email is an admin: sign in with the admin credentials and open the admin site.
  if (id.includes('@')) {
    S.busy = true; S.err = ''; S.roll = id; render();
    try {
      const r = await api('/api/admin/login', { email: id, password: S.password });
      store.set(ADMIN_KEY, { token: r.token, email: r.email });
      location.href = '/admin#/';
    } catch (e) { S.password = ''; fail(e.message, 'pw'); }
    return;
  }
  const roll = id.toUpperCase();
  S.busy = true; S.err = ''; S.roll = roll; render();
  try {
    const d = await api('/api/login', { roll, password: S.password });
    setMe(d.student, d.token);
    V.mustReset = !!d.mustReset;
    V.welcome = '';
    V.login = { step: 'roll', roll: '', password: '', name: '', err: '', busy: false };
    V.showPw = false;
    if (V.mustReset) { location.hash = '#/home'; route(); return; }
    toast(`Welcome back, ${me.name}`);
    location.hash = '#/home';
  } catch (e) {
    // Wrong password: cleared, to type again. Not registered: back to the roll number.
    if (e.data && e.data.badPassword) { S.password = ''; return fail(e.message, 'pw'); }
    fail(e.message, 'rl');
  }
}

$app.addEventListener('input', e => {
  const t = e.target;
  if (Sheet.onInput(t)) return;
  if (t.id === 'rl') { if (!t.value.includes('@')) { const pos = t.selectionStart; t.value = t.value.toUpperCase(); t.setSelectionRange(pos, pos); } V.login.roll = t.value; }
  else if (t.id === 'nm') V.login.name = t.value;
  else if (V.setpw && (t.id === 'spc' || t.id === 'sp1' || t.id === 'sp2')) V.setpw[{ spc: 'current', sp1: 'p1', sp2: 'p2' }[t.id]] = t.value;
  else if (t.id === 'pw') V.login.password = t.value;
});
$app.addEventListener('change', e => {
  if (Sheet.onChange(e.target)) return;
  if (e.target.id === 'lbq') location.hash = e.target.value ? '#/leaderboard/' + encodeURIComponent(e.target.value) : '#/leaderboard';
});
$app.addEventListener('submit', e => { e.preventDefault(); if (e.target.id === 'lf') signIn(); else if (e.target.id === 'spf') savePassword(); });

document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const a = b.dataset.act;
  if (Sheet.onClick(b, a)) return;
  // Log out asks first. Clicks inside the dialog box don't count as clicking the backdrop.
  if (a === 'togglePw') {
    // Flip the box in place (no re-render) so the cursor and typed text stay put.
    V.showPw = !V.showPw;
    const pw = document.getElementById('pw'), label = V.showPw ? 'Hide password' : 'Show password';
    if (pw) { pw.type = V.showPw ? 'text' : 'password'; pw.focus(); const n = pw.value.length; try { pw.setSelectionRange(n, n); } catch (err) {} }
    b.innerHTML = icon(V.showPw ? 'eyeOff' : 'eye'); b.setAttribute('aria-label', label); b.title = label; b.setAttribute('aria-pressed', V.showPw);
  }
  else if (a === 'pgGo') {
    // Only that card changes: the new page slides in from the side it came from.
    const id = b.dataset.id, d = Number(b.dataset.d);
    V.pages = V.pages || {}; V.pages[id] = (V.pages[id] || 0) + d;
    const card = document.querySelector(`[data-pager="${id}"]`);
    if (!card || !PAGERS[id]) return render();
    const t = document.createElement('template'); t.innerHTML = PAGERS[id]().trim();
    const next = t.content.firstElementChild; card.replaceWith(next);
    const rl = next.querySelector('.pf-rl'); if (rl) rl.classList.add(d > 0 ? 'in-r' : 'in-l');
    const same = next.querySelector(`[data-act="pgGo"][data-d="${d}"]`);
    (same && !same.disabled ? same : next.querySelector('[data-act="pgGo"]:not([disabled])'))?.focus();
  }
  else if (a === 'spShow') { V.showPw = b.checked; document.querySelectorAll('#spf input.input').forEach(i => { i.type = V.showPw ? 'text' : 'password'; }); }
  else if (a === 'spLogout') { V.mustReset = false; V.setpw = null; logout(); }
  else if (a === 'askLogout') { V.askOut = true; render(); const c = document.querySelector('.dialog [data-act="noLogout"]'); if (c) c.focus(); }
  else if (a === 'noLogout') { if (b.classList.contains('overlay') && e.target.closest('.dialog')) return; V.askOut = false; render(); }
  else if (a === 'logout') { V.askOut = false; logout(); }
  else if (a === 'exitPreview') exitPreview();
  else if (a === 'retry') route();
  else if (a === 'changeRoll') { V.login.step = 'roll'; V.login.err = ''; render(); const el = document.getElementById('rl'); if (el) el.focus(); }
  else if (a === 'start') startQuiz();
  else if (a === 'fsSubmit') finish(false, 'left-fullscreen');
  else if (a === 'noticeOk') { clearTimeout(noticeT); V.notice = null; render(); }
  else if (a === 'fsResume') enterFs().then(() => { V.fsGate = false; render(); }).catch(() => toast('Allow full screen to continue your test.', true));
  else if (a === 'pick') pick(+b.dataset.i);
  else if (a === 'go') goTo(+b.dataset.q);
  else if (a === 'flag') toggleFlag();
  else if (a === 'rv') { const i = +b.dataset.q; if (V.open.has(i)) V.open.delete(i); else V.open.add(i); render(); }
  else if (a === 'jump') {
    const i = +b.dataset.q, Q = V.quiz.questions, k = kindOf(Q, V.quiz.attempt.ans, i);
    const fits = V.filter === 'all' || (V.filter === 'wrong' && k === 'bad') || (V.filter === 'right' && k === 'ok') || (V.filter === 'skip' && k === 'skip');
    if (!fits) V.filter = 'all';
    V.open.add(i); render();
    const el = document.getElementById('r' + i); if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  else if (a === 'submit') {
    const Q = V.quiz.questions;
    if (Q.some(q => !answered(q)) || Q.some(q => V.flags.has(q.id))) { V.confirm = true; render(); const c = document.querySelector('.confirm .btn-primary'); if (c) c.focus(); }
    else finish();
  }
  else if (a === 'noconfirm') { V.confirm = false; render(); }
  else if (a === 'finish') finish();
  else if (a === 'filter') { V.filter = b.dataset.f; render(); }
  else if (a === 'pfilter') { V.pastFilter = b.dataset.f; render(); }
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && V.askOut) { V.askOut = false; render(); return; }
  if (Sheet.onKey(e)) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest && e.target.closest('input,textarea,select')) return;
  const k = e.key.toLowerCase();
  if (V.quiz && V.quiz.state === 'started' && V.page === 'quiz') {
    if (V.busy || V.fsGate || V.confirm) return;
    const q = V.quiz.questions[V.cur];
    if (k === 'f' && q.o.length < 6) { toggleFlag(); return; }
    let i = k.length === 1 ? 'abcdef'.indexOf(k) : -1;
    if (i < 0 && k.length === 1) i = '123456'.indexOf(k);
    if (i >= 0 && i < q.o.length) { pick(i); return; }
    if (e.key === 'ArrowRight') goTo(V.cur + 1);
    else if (e.key === 'ArrowLeft') goTo(V.cur - 1);
    return;
  }
  if (!me) return;
  // "G then a letter" jumps between pages (letters as shown in the sidebar).
  if (k === 'g') { gAt = Date.now(); return; }
  if (Date.now() - gAt < 1200) {
    const to = { h: '#/home', r: '#/past', n: '#/notes', a: '#/articles', t: '#/practice', s: '#/sheets', v: '#/revisit', l: '#/leaderboard', p: '#/profile' }[k];
    gAt = 0;
    if (to) location.hash = to;
  }
});

// Warn before leaving a running test (the clock keeps going, answers are saved).
window.addEventListener('beforeunload', e => { if (V.quiz && V.quiz.state === 'started') { e.preventDefault(); e.returnValue = ''; } });
// Leaving full screen during a full-screen test submits it straight away, then says so in a popup for a few
// seconds. If the submit fails (no connection), the questions stay hidden until they retry or go back.
function onFsChange() {
  if (fsEl()) { if (V.fsGate) { V.fsGate = false; render(); } return; }
  if (!needsFs() || V.fsGate || V.busy || autoSubmitting) return;
  autoSubmitting = true; V.confirm = false;
  finish(false, 'left-fullscreen').then(() => {
    if (V.quiz && V.quiz.state === 'started') { V.fsGate = 'left'; render(); return; }
    showNotice('Test submitted', 'You left full screen, so your test was submitted. Your answers were saved.');
  }).finally(() => { autoSubmitting = false; });
}
/* A popup that matters (the test was submitted): centred, stays NOTICE_MS or until OK. */
const NOTICE_MS = 4000;
let noticeT = 0;
function showNotice(title, text) {
  V.notice = { title, text }; render();
  clearTimeout(noticeT); noticeT = setTimeout(() => { V.notice = null; render(); }, NOTICE_MS);
  const b = document.querySelector('[data-act="noticeOk"]'); if (b) b.focus();
}
const noticeView = () => V.notice ? `<div class="overlay notice-ov"><div class="dialog notice slide-in" role="alertdialog" aria-modal="true" aria-labelledby="nth" aria-describedby="ntd">
    <div class="ico">${icon('check')}</div><h2 id="nth">${esc(V.notice.title)}</h2><p id="ntd">${esc(V.notice.text)}</p>
    <button type="button" class="btn btn-primary" data-act="noticeOk">OK</button></div></div>` : '';
document.addEventListener('fullscreenchange', onFsChange);
document.addEventListener('webkitfullscreenchange', onFsChange);

// Notes "Test yourself": the student's latest scores, and saving a new one (not in admin preview).
let hmW = hmWeeks();
addEventListener('resize', () => { const w = hmWeeks(); if (w !== hmW) { hmW = w; if (V.page === 'profile' && !V.loading) render(); } });
Sheet.init({ base: '/api/sheets', get: url => api(url), post: (url, body) => api(url, body), render });
Notes.init({
  scores: () => (me ? api('/api/practice').then(d => d.scores) : Promise.resolve({})),
  save: preview ? null : (key, answers) => api('/api/practice/' + encodeURIComponent(key), { answers }),
  solved: () => (me ? api('/api/solved') : Promise.resolve(null)),
  mark: preview ? null : (key, i, done) => api('/api/solved/' + encodeURIComponent(key), { i, done }),
  revisit: preview ? null : (key, i, on) => api('/api/revisit/' + encodeURIComponent(key), { i, on }),
});
window.addEventListener('hashchange', route);
route();
// An admin preview opened straight on a result page: fetch the student's name for the "Viewing as" bar.
if (preview && !preview.name) api('/api/home').then(d => { setMe(d.me); render(); }).catch(() => {});

/* Time on the site, counted here a second at a time. A second counts while the tab is visible, the window is in
   front and the student did something (scroll, key, click, touch) in the last 2 minutes. Seconds since the last
   input wait in `quiet`: the next input confirms them, and 2 minutes of nothing (walked away) drops them. During a
   running test, being on it is enough. Counted seconds wait in localStorage until the server has them. */
const IDLE_MS = 120_000, TKEY = 'dq-time';
const SECTION = { home: 'home', past: 'results', notes: 'notes', articles: 'articles', practice: 'practice', revisit: 'revisit', leaderboard: 'leaderboard', profile: 'profile' };
let lastInput = Date.now(), quiet = {}, held = {}, heldRoll = null;
const addTo = (a, b) => { for (const k in b) a[k] = (a[k] || 0) + b[k]; return a; };
const none = o => !Object.keys(o).length;
try { const s = JSON.parse(localStorage.getItem(TKEY) || 'null'); if (s && s.roll && s.t) { held = s.t; heldRoll = s.roll; } } catch (e) {}
function keepTime() { try { if (heldRoll) localStorage.setItem(TKEY, JSON.stringify({ roll: heldRoll, t: held })); } catch (e) {} }
function section() {
  const p = location.hash.split('/')[1] || 'home';
  if (p === 'test' || p === 'quiz') return V.quiz && V.quiz.state === 'started' ? 'test' : 'results';
  return SECTION[p] || 'home';
}
for (const ev of ['pointerdown', 'pointermove', 'keydown', 'scroll', 'wheel', 'touchstart']) addEventListener(ev, () => {
  lastInput = Date.now();
  if (!none(quiet)) { addTo(held, quiet); quiet = {}; }
}, { capture: true, passive: true });
setInterval(() => {
  if (!me || preview) return;
  if (heldRoll !== me.roll) { held = {}; quiet = {}; heldRoll = me.roll; }   // another student on this browser
  if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
  const k = section();
  if (k === 'test') { held.test = (held.test || 0) + 1; return; }
  if (Date.now() - lastInput > IDLE_MS) { quiet = {}; return; }
  quiet[k] = (quiet[k] || 0) + 1;
}, 1000);
setInterval(keepTime, 5000);

/* Heartbeat: an open, visible page tells the server every minute (admin Activity → Online now) and hands over the
   seconds counted since. Leaving the page (tab hidden or closed) sends what is left straight away. */
let beatAt = 0, sending = false;
function beat(leaving) {
  if (!me || preview || sending || heldRoll !== me.roll) return;
  if (leaving ? none(held) : document.visibilityState !== 'visible' || Date.now() - beatAt < 55_000) return;
  beatAt = Date.now();
  const t = held;
  held = {}; sending = true; keepTime();
  fetch(window.API_BASE + '/api/ping', {
    method: 'POST', keepalive: !!leaving,
    headers: { 'Content-Type': 'application/json', 'X-Roll': me.roll, 'X-Token': me.token || '' },
    body: JSON.stringify({ page: location.hash.split('/')[1] || '', t }),
  }).then(r => { if (!r.ok) throw new Error(r.status); })
    .catch(() => { addTo(held, t); keepTime(); })      // try again with the next one
    .finally(() => { sending = false; });
}
function leave() {
  // Left by switching tab or app: the quiet seconds just before were still use, unless it had gone quiet a while.
  if (!none(quiet) && Date.now() - lastInput < 60_000) addTo(held, quiet);
  quiet = {};
  keepTime(); beat(true);
}
setInterval(beat, 15_000);
document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? leave() : beat()));
addEventListener('pagehide', leave);
setTimeout(beat, 1500);
})();
