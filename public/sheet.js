/* Problem sheets (pattern-wise lists like the SDE Sheet and Interview 250): Topics -> Subtopics -> Patterns -> Problems.
   Shared by the student site and the admin dashboard. Each person keeps their own ticks, stars and notes (saved by the server).
   One topic is open at a time; inside it, subtopics and patterns open and close on their own (several can be open), and a
   closed parent closes everything inside it. Opening and closing slide without redrawing the page.
   The host calls Sheet.init({ get, post, render }), shows Sheet.listView / Sheet.view, and passes its input, change,
   keydown and click events to Sheet.onInput / onChange / onKey / onClick (each returns true when it handled the event). */
window.Sheet = (() => {
  'use strict';
  const { esc, icon, store, toast } = UI;
  let host = { get: null, post: null, render: () => {}, base: '' };
  let D = null;   // the sheet on screen: { id, sheet, marks, readOnly }
  const plu = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const LVL = { E: ['Easy', 'ok'], M: ['Medium', 'warn'], H: ['Hard', 'bad'] };
  const problems = sheet => sheet.topics.flatMap(t => t.subs.flatMap(s => s.pats.flatMap(p => p.p)));
  const count = (ps, M) => `${ps.filter(p => M[p.n] && M[p.n].d).length}/${ps.length}`;
  const frac = (ps, M) => ps.length ? ps.filter(p => M[p.n] && M[p.n].d).length / ps.length : 0;
  const motion = () => !matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- What is open and the filters, per sheet, kept on this device ---------- */
  const ST = {};
  const MANY = { subs: true, pats: true };
  function state(id) {
    if (!ST[id]) {
      const s = Object.assign({ lvl: 'all', show: 'all', plat: 'all', tier: 'all', open: [0], subs: [], pats: [] }, store.get('dq-sheet:' + id) || {}, { q: '', note: null, draft: '' });
      s.open = (s.open || []).slice(0, 1); s.subs = s.subs || []; s.pats = s.pats || [];
      ST[id] = s; prune(s);
    }
    return ST[id];
  }
  const S = () => state(D.id);
  const save = () => { const s = S(); store.set('dq-sheet:' + D.id, { lvl: s.lvl, show: s.show, plat: s.plat, tier: s.tier, open: s.open, subs: s.subs, pats: s.pats }); };
  /** A closed parent closes everything inside it. */
  function prune(s) {
    s.subs = s.subs.filter(k => s.open.includes(+k.split('.')[0]));
    s.pats = s.pats.filter(k => s.subs.includes(k.split('.').slice(0, 2).join('.')));
  }

  /* ---------- Sliding sections open and shut ---------- */
  const EASE = 'cubic-bezier(.25,.8,.25,1)';
  function slide(body, open, fromH = 0) {
    const h = body.getBoundingClientRect().height;
    body.getAnimations().forEach(x => x.cancel());
    if (!open) body.classList.add('sh-closing');
    const start = open ? fromH : h, end = open ? h : 0;
    const dur = motion() ? Math.round(Math.min(420, 200 + Math.abs(end - start) * 0.22)) : 0;
    body.style.overflow = 'hidden';
    // padding goes too, so nothing is left to snap away at the end
    const cs = getComputedStyle(body), full = { paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom }, none = { paddingTop: '0px', paddingBottom: '0px' };
    const anim = body.animate([{ height: start + 'px', opacity: open ? Math.min(1, fromH / (h || 1)) : 1, ...(open && !fromH ? none : full) }, { height: end + 'px', opacity: open ? 1 : 0, ...(open ? full : none) }],
      { duration: dur, easing: EASE, fill: open ? 'none' : 'forwards' });
    return anim.finished.then(() => { if (open) body.style.overflow = ''; else body.remove(); }, () => {});
  }
  /** Keep el at the same height on screen until p settles (content closing above it would pull it up). */
  function hold(el, p) {
    const top = el.getBoundingClientRect().top;
    let on = true;
    const tick = () => { if (!on || !el.isConnected) return; const d = el.getBoundingClientRect().top - top; if (Math.abs(d) >= 1) scrollBy(0, d); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    return p.then(() => { on = false; });
  }
  function toggle(btn, a) {
    const s = S(), key = { shTopic: 'open', shSub: 'subs', shPat: 'pats' }[a], attr = a === 'shTopic' ? 'data-i' : 'data-k';
    const v = a === 'shTopic' ? +btn.dataset.i : btn.dataset.k;
    const wasOpen = s[key].includes(v), prev = s[key][0];
    s[key] = MANY[key] ? (wasOpen ? s[key].filter(x => x !== v) : [...s[key], v]) : wasOpen ? [] : [v];
    prune(s); save();
    const tpl = document.createElement('template');
    tpl.innerHTML = view(D, lastOpts);
    const slides = [];
    const close = h => {
      if (!h) return;
      h.parentElement.classList.remove('open'); h.setAttribute('aria-expanded', 'false');
      const b = h.nextElementSibling;
      if (b && !b.classList.contains('sh-closing')) slides.push(slide(b, false));
    };
    if (wasOpen) close(btn);
    else {
      if (!MANY[key] && prev != null && prev !== v) close(document.querySelector(`[data-act="${a}"][${attr}="${prev}"]`));
      const nb = (tpl.content.querySelector(`[data-act="${a}"][${attr}="${v}"]`) || {}).nextElementSibling;
      if (nb) {
        let fromH = 0;
        const old = btn.nextElementSibling;   // still closing from a quick click before: carry on from its height
        if (old && old.classList.contains('sh-closing')) { fromH = old.getBoundingClientRect().height; old.remove(); }
        btn.after(nb);
        btn.parentElement.classList.add('open'); btn.setAttribute('aria-expanded', 'true');
        slides.push(slide(nb, true, fromH));
      }
    }
    const na = tpl.content.querySelector('.sh-head'), oa = document.querySelector('.sh-head');   // the Collapse button comes and goes
    if (na && oa) oa.replaceWith(na);
    hold(btn, Promise.all(slides)).then(() => {
      // Opened near the bottom of the screen: bring some of it into view.
      if (wasOpen || !btn.isConnected) return;
      const body = btn.nextElementSibling, top = btn.getBoundingClientRect().top;
      if (!body) return;
      const over = body.getBoundingClientRect().bottom - innerHeight + 24;
      if (over > 0 && top > 90) scrollBy({ top: Math.min(over, top - 90), behavior: motion() ? 'smooth' : 'auto' });
    });
  }

  /* ---------- Ticks, stars and notes ---------- */
  /** Save one change (done / star / note) for problem n: shown at once, undone if the server says no. */
  async function mark(n, change, focusSel) {
    if (D.readOnly) { toast('Read-only preview: nothing is saved.', true); return; }
    const d = D, M = d.marks, before = M[n] ? { ...M[n] } : null, m = { d: 0, s: false, t: '', ...(M[n] || {}) };
    if ('done' in change) m.d = change.done ? Date.now() : 0;
    if ('star' in change) m.s = change.star;
    if ('note' in change) m.t = change.note.trim();
    M[n] = m;
    const sel = focusSel || `[data-sh="done"][data-n="${n}"]`;
    const keep = () => { const el = document.querySelector(sel); if (el) el.focus({ preventScroll: true }); };
    host.render(); keep();
    try { await host.post(`${host.base}/${encodeURIComponent(d.id)}/mark`, { n, ...change }); }
    catch (err) { if (before) M[n] = before; else delete M[n]; host.render(); keep(); toast(err.message, true); }
  }
  function noteClose() { const s = S(), n = s.note; s.note = null; s.draft = ''; host.render(); const b = document.querySelector(`[data-act="shNote"][data-n="${n}"]`); if (b) b.focus({ preventScroll: true }); }
  async function noteSave() {
    const s = S(), n = s.note, t = s.draft.trim();
    if (n == null) return;
    s.note = null; s.draft = '';
    if (t === ((D.marks[n] || {}).t || '')) { host.render(); return; }
    await mark(n, { note: t }, `[data-act="shNote"][data-n="${n}"]`);
  }
  function csv() {
    const { sheet, marks: M } = D, rows = [];
    sheet.topics.forEach(t => t.subs.forEach(s => s.pats.forEach(pt => pt.p.forEach(p => {
      const m = M[p.n] || {};
      rows.push([p.n, `${t.n}. ${t.t}`, `${s.n} ${s.t}`, `${pt.n} ${pt.t}`, p.t, LVL[p.l][0], ...(sheet.tiers ? [sheet.tiers[p.x ? 1 : 0]] : []), p.s, p.u, m.d ? 'Done' : '', m.s ? 'Yes' : '', m.t || '']);
    }))));
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const blob = new Blob(['﻿' + [['#', 'Topic', 'Subtopic', 'Pattern', 'Problem', 'Level', ...(sheet.tiers ? ['Tier'] : []), 'Platform', 'Link', 'Status', 'Starred', 'Notes'], ...rows].map(r => r.map(q).join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${D.id}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ---------- Views ---------- */
  /** The list of sheets, with this person's progress on each. d = { sheets: [{ id, title, about, everyone, count, topics, done }] } */
  function listView(d, opts = {}) {
    const cards = d.sheets.map(x => {
      const f = x.count ? x.done / x.count : 0;
      return `<a class="card lvl sh-card" href="#/sheets/${encodeURIComponent(x.id)}">
        <div class="lvl-top"><h2>${esc(x.title)}</h2>${opts.admin ? `<span class="badge${x.everyone ? ' ok' : ''}">${x.everyone ? 'Everyone' : 'Admins only'}</span>` : ''}</div>
        <p class="sh-card-d">${esc(x.about)}</p>
        <div class="sh-card-p"><span class="progress"><i style="width:${f * 100}%"></i></span><span class="mono">${x.done}/${x.count}</span></div>
        <div class="sh-card-m">${plu(x.topics, 'topic')} · ${plu(x.count, 'problem')}${x.done ? ` · ${Math.round(f * 100)}% solved` : ''}</div>
      </a>`;
    }).join('');
    return `<div class="ahead sh-head"><div><h1>Sheets</h1><p>Problem lists by pattern. Tick a problem when you solve it, star the ones to come back to, and keep notes. Your progress is saved to your account.</p></div></div>
      ${cards ? `<div class="lvls sh-cards">${cards}</div>` : '<div class="card empty"><h3>No sheets yet</h3><p>Sheets will show up here.</p></div>'}`;
  }

  let lastOpts = {};
  /** One sheet. d = { id, sheet, marks, readOnly }. opts.crumb: a "Sheets" link above the title; opts.platforms: the platform filter. */
  function view(d, opts = {}) {
    D = d; lastOpts = opts;
    const SS = state(d.id), { sheet, marks: M } = d, all = problems(sheet);
    const q = SS.q.trim().toLowerCase(), qNo = q.replace(/^#/, '');
    const tiers = sheet.tiers || null;   // e.g. ['Core 250', 'Extended +50']: problems marked x are in the second
    SS.tier = 'all';   // no tier filter (kept in the code in case it comes back)
    const platforms = [...new Set(all.map(p => p.s))];
    const showPlat = !!opts.platforms && platforms.length > 1;   // the platform filter is for admins only
    if (!showPlat) SS.plat = 'all';
    const filtering = !!q || SS.lvl !== 'all' || SS.show !== 'all' || SS.plat !== 'all' || SS.tier !== 'all';
    const passes = p => {
      const m = M[p.n] || {};
      return (SS.lvl === 'all' || p.l === SS.lvl) && (SS.plat === 'all' || p.s === SS.plat) && (SS.tier === 'all' || (SS.tier === 'x') === !!p.x)
        && (SS.show === 'all' || (SS.show === 'todo' ? !m.d : SS.show === 'done' ? !!m.d : SS.show === 'star' ? !!m.s : !!m.t));
    };
    const hit = p => !q || p.t.toLowerCase().includes(q) || (p.q && String(p.q) === qNo) || ((M[p.n] || {}).t || '').toLowerCase().includes(q);
    const doneN = all.filter(p => M[p.n] && M[p.n].d).length, pct = all.length ? doneN / all.length : 0;
    const starN = all.filter(p => M[p.n] && M[p.n].s).length, noteN = all.filter(p => M[p.n] && M[p.n].t).length;
    const ro = !!d.readOnly;

    const sum = `<div class="card sh-sum">
      <div class="sh-ring" style="--p:${(pct * 100).toFixed(2)}" role="img" aria-label="${doneN} of ${all.length} solved"><div><b>${doneN}</b><span>of ${all.length}</span></div></div>
      <div class="sh-sum-r">
        <div class="sh-sum-t"><b>${Math.round(pct * 100)}% solved</b><span class="muted">${plu(sheet.topics.length, 'topic')} · ${plu(all.length, 'problem')}${starN ? ` · ${starN} starred` : ''}${noteN ? ` · ${plu(noteN, 'note')}` : ''}</span></div>
        ${['E', 'M', 'H'].map(l => { const ps = all.filter(p => p.l === l); return `<div class="sh-lvl"><span class="sh-lv ${LVL[l][1]}">${LVL[l][0]}</span><span class="progress sh-pr ${LVL[l][1]}"><i style="width:${frac(ps, M) * 100}%"></i></span><span class="mono">${count(ps, M)}</span></div>`; }).join('')}
      </div>
    </div>`;

    const segBtn = (k, v, label, n) => `<button type="button" class="${SS[k] === v ? 'on' : ''}" data-act="shF" data-k="${k}" data-v="${v}" aria-pressed="${SS[k] === v}">${label}${n != null ? ` <span class="n">${n}</span>` : ''}</button>`;
    const tools = `<div class="toolbar sh-tools">
      <div class="search sh-search">${icon('search')}<input class="input" id="shq" type="search" placeholder="Search a problem, pattern or LeetCode number" value="${esc(SS.q)}" autocomplete="off"></div>
      <div class="seg" role="group" aria-label="Level">${segBtn('lvl', 'all', 'All levels')}${['E', 'M', 'H'].map(l => segBtn('lvl', l, LVL[l][0])).join('')}</div>
      <div class="seg" role="group" aria-label="Show">${segBtn('show', 'all', 'All')}${segBtn('show', 'todo', 'To do', all.length - doneN)}${segBtn('show', 'done', 'Solved', doneN)}${segBtn('show', 'star', 'Starred', starN)}${segBtn('show', 'notes', 'Notes', noteN)}</div>
      ${showPlat ? `<select class="input sh-plat" id="shPlat" aria-label="Platform"><option value="all">All platforms</option>${platforms.map(s => `<option${SS.plat === s ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select>` : ''}
    </div>`;

    let shownN = 0;
    const row = p => {
      const m = M[p.n] || {}, [lv, lc] = LVL[p.l], editing = SS.note === p.n;
      return `<li class="sh-row${m.d ? ' done' : ''}">
        <label class="sh-ck" title="${ro ? 'Read-only preview' : m.d ? 'Solved. Click to undo.' : 'Mark as solved'}"><input type="checkbox" data-sh="done" data-n="${p.n}"${m.d ? ' checked' : ''}${ro ? ' disabled' : ''} aria-label="Solved: ${esc(p.t)}"><span class="sh-box">${icon('check')}</span></label>
        <div class="sh-main">
          <a class="sh-name" href="${esc(p.u)}" target="_blank" rel="noopener noreferrer">${esc(p.t)}${icon('external')}</a>
          <div class="sh-meta"><span class="sh-num">#${p.n}</span><span class="sh-lv ${lc}">${lv}</span><span class="sh-pf">${esc(p.s)}${p.q ? ` ${p.q}` : ''}</span>${p.x && tiers ? `<span class="sh-x" title="${esc(tiers[1])}">${esc(tiers[1].split(' ')[0])}</span>` : ''}${m.d ? `<span class="sh-at">${icon('check')}${esc(new Date(m.d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: new Date(m.d).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }))}</span>` : ''}</div>
          ${editing ? `<div class="sh-noteed"><textarea class="input" id="shNoteEd" rows="3" maxlength="2000" placeholder="Approach, trick to remember, mistake made…">${esc(SS.draft)}</textarea><div class="row"><button type="button" class="btn btn-primary btn-sm" data-act="shNoteSave">Save note</button><button type="button" class="btn btn-sm" data-act="shNoteCancel">Cancel</button><span class="muted sh-hint">Ctrl + Enter saves · Esc cancels</span></div></div>`
            : m.t ? `<p class="sh-note">${esc(m.t)}</p>` : ''}
        </div>
        ${ro ? '' : `<button type="button" class="sh-ib${m.s ? ' on star' : ''}" data-act="shStar" data-n="${p.n}" aria-pressed="${!!m.s}" title="${m.s ? 'Starred. Click to unstar.' : 'Star it to come back to'}" aria-label="Star ${esc(p.t)}">${icon('bookmark')}</button>
        <button type="button" class="sh-ib${m.t ? ' on' : ''}${editing ? ' open' : ''}" data-act="shNote" data-n="${p.n}" title="${m.t ? 'Edit your note' : 'Add a note'}" aria-label="Note for ${esc(p.t)}" aria-expanded="${editing}">${icon('edit')}</button>`}
      </li>`;
    };

    const topics = sheet.topics.map((t, i) => {
      const tAll = t.subs.flatMap(s => s.pats.flatMap(p => p.p));
      let tShown = 0;
      const subs = t.subs.map((s, j) => {
        const key = `${i}.${j}`, sOpen = filtering || SS.subs.includes(key), sAll = s.pats.flatMap(p => p.p);
        const pats = !sOpen ? '' : s.pats.map((pt, k) => {
          const ctx = !q || `${t.t} ${s.t} ${pt.t}`.toLowerCase().includes(q);
          const ps = pt.p.filter(p => passes(p) && (ctx || hit(p)));
          if (!ps.length) return '';
          tShown += ps.length;
          const pk = `${i}.${j}.${k}`, pOpen = filtering || SS.pats.includes(pk);
          return `<div class="sh-pat${pOpen ? ' open' : ''}${frac(pt.p, M) === 1 ? ' full' : ''}">
            <button type="button" class="sh-ph" data-act="shPat" data-k="${pk}" aria-expanded="${pOpen}"${filtering ? ' disabled' : ''}>${filtering ? '' : `<span class="sh-schev">${icon('chev')}</span>`}<span class="sh-no">${esc(pt.n)}</span><span class="sh-pt">${esc(pt.t)}</span><span class="sh-pc mono">${count(pt.p, M)}</span></button>
            ${pOpen ? `<ul class="sh-list">${ps.map(row).join('')}</ul>` : ''}
          </div>`;
        }).join('');
        if (filtering && !pats) return '';
        const sf = frac(sAll, M);
        return `<div class="sh-sub${sOpen ? ' open' : ''}${sf === 1 ? ' full' : ''}">
          <button type="button" class="sh-sh" data-act="shSub" data-k="${key}" aria-expanded="${sOpen}"${filtering ? ' disabled' : ''}>
            ${filtering ? '' : `<span class="sh-schev">${icon('chev')}</span>`}<span class="sh-no">${esc(s.n)}</span><span class="sh-st">${esc(s.t)}</span>
            <span class="sh-sm">${plu(s.pats.length, 'pattern')}</span><span class="sh-sc mono">${count(sAll, M)}</span><span class="progress sh-sp"><i style="width:${sf * 100}%"></i></span>
          </button>
          ${sOpen ? `<div class="sh-sb">${pats}</div>` : ''}
        </div>`;
      }).join('');
      if (filtering && !tShown) return '';
      shownN += tShown;
      const open = filtering || SS.open.includes(i);
      const f = frac(tAll, M);
      const meta = filtering ? `${tShown} ${tShown === 1 ? 'match' : 'matches'}` : `${plu(t.subs.length, 'subtopic')} · ${plu(tAll.length, 'problem')}`;
      return `<section class="card sh-topic${open ? ' open' : ''}${f === 1 ? ' full' : ''}">
        <button type="button" class="sh-th" data-act="shTopic" data-i="${i}" aria-expanded="${open}"${filtering ? ' disabled' : ''}>
          <span class="sh-tno">${esc(t.n || String(i + 1).padStart(2, '0'))}</span>
          <span class="sh-tt"><b>${esc(t.t)}</b><small>${meta}</small></span>
          <span class="sh-tp"><span class="mono">${count(tAll, M)}</span><span class="progress"><i style="width:${f * 100}%"></i></span></span>
          ${filtering ? '' : `<span class="sh-chev">${icon('chevd')}</span>`}
        </button>
        ${open ? `<div class="sh-tb">${subs}</div>` : ''}
      </section>`;
    }).join('');

    const actions = `<button type="button" class="btn btn-sm" data-act="shCsv" title="Download the sheet with your status and notes">${icon('download')}CSV</button>${filtering || !SS.open.length ? '' : `<button type="button" class="btn btn-sm" data-act="shAll">${icon('shrink')}Collapse</button>`}`;
    const filterNote = filtering ? `<div class="sh-fnote"><span>${shownN ? `${plu(shownN, 'problem')} shown` : 'No problems match'}</span><button type="button" class="btn btn-ghost btn-sm" data-act="shClear">${icon('x')}Clear filters</button></div>` : '';
    return `<div class="ahead sh-head"><div>${opts.crumb ? `<div class="crumb"><a href="#/sheets">Sheets</a> /</div>` : ''}<h1>${esc(sheet.title)}</h1>${sheet.about ? `<p>${esc(sheet.about)}</p>` : ''}</div><div class="row">${actions}</div></div>
      ${sum}${tools}${filterNote}<div class="sh-topics">${topics || (filtering ? '' : '<div class="card empty"><h3>The sheet is empty</h3></div>')}</div>`;
  }

  /* ---------- Events (the host passes them on) ---------- */
  const onSheet = () => !!D && !!document.querySelector('.sh-topics');
  function onInput(el) {
    if (!onSheet()) return false;
    if (el.id === 'shq') {
      S().q = el.value;
      const pos = el.selectionStart;
      host.render();
      const n = document.getElementById('shq');
      if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (e) {} }
      return true;
    }
    if (el.id === 'shNoteEd') { S().draft = el.value; return true; }
    return false;
  }
  function onChange(el) {
    if (!onSheet()) return false;
    if (el.id === 'shPlat') { S().plat = el.value; save(); host.render(); return true; }
    if (el.dataset && el.dataset.sh === 'done') { mark(+el.dataset.n, { done: el.checked }); return true; }
    return false;
  }
  function onKey(e) {
    if (!onSheet() || e.target.id !== 'shNoteEd') return false;
    if (e.key === 'Escape') { e.preventDefault(); noteClose(); return true; }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); noteSave(); return true; }
    return false;
  }
  function onClick(b, a) {
    if (!a || !a.startsWith('sh') || !onSheet()) return false;
    const s = S();
    if (a === 'shTopic' || a === 'shSub' || a === 'shPat') toggle(b, a);
    else if (a === 'shAll') {
      const h = document.querySelector('.sh-topic.open > .sh-th');
      s.subs = []; s.pats = [];
      if (h) toggle(h, 'shTopic'); else { s.open = []; save(); host.render(); }
    }
    else if (a === 'shF') { s[b.dataset.k] = b.dataset.v; save(); host.render(); }
    else if (a === 'shClear') { Object.assign(s, { q: '', lvl: 'all', show: 'all', plat: 'all', tier: 'all' }); save(); host.render(); }
    else if (a === 'shStar') { const n = +b.dataset.n; mark(n, { star: !(D.marks[n] || {}).s }, `[data-act="shStar"][data-n="${n}"]`); }
    else if (a === 'shNote') {
      const n = +b.dataset.n;
      if (s.note === n) { noteClose(); return true; }
      s.note = n; s.draft = (D.marks[n] || {}).t || ''; host.render();
      const t = document.getElementById('shNoteEd');
      if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); }
    }
    else if (a === 'shNoteSave') noteSave();
    else if (a === 'shNoteCancel') noteClose();
    else if (a === 'shCsv') csv();
    else return false;
    return true;
  }

  /** host: { base: '/api/sheets' or '/api/admin/sheets', get(url), post(url, body), render() } */
  function init(h) { host = { ...host, ...h }; }
  const list = () => host.get(host.base);
  const load = id => host.get(`${host.base}/${encodeURIComponent(id)}`);
  const title = d => d && d.sheet ? d.sheet.title : 'Sheets';
  return { init, list, load, listView, view, title, onInput, onChange, onKey, onClick };
})();
