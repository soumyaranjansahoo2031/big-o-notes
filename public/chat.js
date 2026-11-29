/* BigO Assistant: the AI chat panel on the student and admin sites (server side: /api/assistant, assistant.js).
   - Every answered chat is saved on the server for its owner only (History in the header lists, reopens and deletes
     them). Closing the panel keeps the open chat; "New chat" starts a fresh one; a saved chat can be continued
     until it holds TURNS questions.
   - One chat holds up to TURNS questions; the whole chat is sent with each question so answers keep the context.
   - Page context: only the reading area of notes, practice, articles and test reviews ([data-ai-page]) is shared,
     never pages with other students' names or scores.
   - Answers stream in as Markdown. Everything is escaped before it is shown, so model output can never inject HTML.
   - The panel always opens at the bottom right. It can be dragged while open, and resized from its top-left corner
     or top/left edges; only its size is remembered on this device (double-click the header to reset it).
     The button can be dragged too, and stays where it was left.
   - Students have a daily and a monthly question limit (kept by the server); the footer shows what's left.
   - Selecting text on the page shows "Explain" / "Ask AI" next to it; the selection goes with the question.
   - Notes, articles and practice pages send only the names of their content files: the server keeps its own index
     of those files and sends the model just the sections that match the question (fewer tokens).
   The app calls Assistant.init({ headers }) once, setEnabled(bool) on every render, and reset() on log out. */
window.Assistant = (() => {
  'use strict';
  const { esc, icon } = UI;
  const TURNS = 15, Q_MAX = 1500, PAGE_MAX = 12000, QUOTE_MAX = 1200;
  const SPARK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/></svg>';
  const STOP = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/></svg>';

  let cfg = { headers: () => ({}), name: () => '', student: false };
  // The name for the greeting, shown only in the panel (never sent to the AI). Initials are dropped, then the last
  // two words are used, since many names start with the family name: "KANDULA VENKATA SAI RAJVEER" -> "Sai Rajveer",
  // "K. Sai Rajveer" -> "Sai Rajveer", "Rajveer" -> "Rajveer".
  const firstName = () => {
    const words = String(cfg.name() || '').trim().split(/\s+/).filter(w => w.replace(/\./g, '').length > 1);
    return words.slice(-2).map(w => w[0].toUpperCase() + (w === w.toUpperCase() ? w.slice(1).toLowerCase() : w.slice(1))).join(' ');
  };
  let enabled = false, isOpen = false, busy = false, ctrl = null, limitHit = false, note = null;   // note: { kind, text }
  let left = null;        // { day, month } questions left for a student, null for admins or before it is known
  let limits = null;      // { day, month } a student's daily and monthly allowance (from the server)
  let quote = '';         // selected page text that goes with the next question
  let sel, selText = '', qbox;
  const POS_KEY = 'dq-ai-pos';
  let pos = (() => { try { return JSON.parse(localStorage.getItem(POS_KEY)) || {}; } catch (e) { return {}; } })();
  delete pos.panel;       // the panel's position is never kept: it opens at the bottom right every time
  let msgs = [];          // { role: 'user' | 'model', text, failed, cut, err, stopped }
  let chatId = null;      // the saved chat this is (the server gives the id with the first answer)
  let view = 'chat';      // 'chat' | 'history'
  let hist = null;        // { loading, err, chats: [{ id, title, n, at }] } while History is shown
  let delArm = null;      // the history row whose delete button was pressed once (press again to delete)
  let fab, panel, log, ta, sendBtn, countEl, credEl, histBtn, mounted = false, raf = 0;

  /* ---------- Markdown (safe: escape first, then add a small set of tags) ---------- */
  const TEX = { le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', times: '×', cdot: '·', to: '→', rightarrow: '→', infty: '∞', approx: '≈', log: 'log', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉' };
  const unTex = s => s.replace(/\$\$?([^$\n]{1,80}?)\$\$?/g, (m, x) => !/[\\^_{]/.test(x) ? m : x
    .replace(/\\sqrt\{([^}]*)\}/g, '√($1)').replace(/\\(?:text|mathrm|mathbf)\{([^}]*)\}/g, '$1')
    .replace(/\\([a-zA-Z]+)/g, (t, w) => TEX[w] !== undefined ? TEX[w] : w).replace(/[{}]/g, '').replace(/\s+/g, ' ').trim());
  function inline(s) {
    return s.split(/(`[^`\n]+`)/g).map((part, i) => {
      if (i % 2) return `<code>${esc(part.slice(1, -1))}</code>`;
      return esc(unTex(part))
        .replace(/\*\*([^*\n]+?)\*\*/g, '<b>$1</b>')
        .replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\w)/g, '$1<i>$2</i>')
        .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    }).join('');
  }
  const LANGS = { cpp: 'C++', 'c++': 'C++', cc: 'C++', c: 'C', python: 'Python', py: 'Python', java: 'Java', javascript: 'JavaScript', js: 'JavaScript' };
  function codeBlock(code, lang) {
    const cpp = !lang || /^(cpp|c\+\+|cc|c|h|hpp)$/.test(lang);
    const body = cpp && window.Notes ? Notes.hlCpp(code) : esc(code);
    const label = LANGS[lang] || (lang && lang !== 'text' && lang !== 'plaintext' ? lang : '');
    return `<div class="nt-code ai-code">${label ? `<span class="ai-lang">${esc(label)}</span>` : ''}<button type="button" class="nt-copy" data-nt="copy" aria-label="Copy code">${icon('copy')}<span>Copy</span></button><pre><code>${body}</code></pre></div>`;
  }
  const FENCE = /^\s*```/, LIST = /^\s*(?:[-*+]|\d+[.)])\s+/, SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  const lead = l => l.match(/^\s*/)[0].length;
  const startsBlock = (L, i) => FENCE.test(L[i]) || LIST.test(L[i]) || /^\s*#{1,6}\s/.test(L[i]) || /^\s*>/.test(L[i]) || (L[i].includes('|') && i + 1 < L.length && SEP.test(L[i + 1]));
  function md(src) {
    const L = src.replace(/\r/g, '').split('\n'), out = [];
    let i = 0;
    while (i < L.length) {
      const l = L[i];
      if (FENCE.test(l)) {                       // code block (may still be open while the answer streams in)
        const ind = lead(l), lang = l.trim().slice(3).trim().toLowerCase(), code = [];
        for (i++; i < L.length && !/^\s*```\s*$/.test(L[i]); i++) code.push(L[i].slice(Math.min(ind, lead(L[i]))));
        i++;
        out.push(codeBlock(code.join('\n').replace(/\s+$/, ''), lang));
        continue;
      }
      if (!l.trim()) { i++; continue; }
      const h = l.match(/^\s*#{1,6}\s+(.*)$/);
      if (h) { out.push(`<p class="ai-h">${inline(h[1].replace(/\s*#+\s*$/, ''))}</p>`); i++; continue; }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
      if (l.includes('|') && i + 1 < L.length && SEP.test(L[i + 1])) {
        const row = r => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => inline(c.trim()));
        const head = row(l), body = [];
        for (i += 2; i < L.length && L[i].includes('|') && L[i].trim(); i++) body.push(row(L[i]));
        out.push(`<div class="nt-table"><table><thead><tr>${head.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }
      if (/^\s*>/.test(l)) {
        const q = [];
        for (; i < L.length && /^\s*>/.test(L[i]); i++) q.push(inline(L[i].replace(/^\s*>\s?/, '')));
        out.push(`<blockquote>${q.join('<br>')}</blockquote>`);
        continue;
      }
      if (LIST.test(l)) {                        // a list, with one level of nested items
        const base = lead(l), ordered = /^\s*\d/.test(l), start = parseInt(l, 10), items = [];
        for (; i < L.length && L[i].trim() && !FENCE.test(L[i]) && (LIST.test(L[i]) || lead(L[i]) > base); i++) {
          const ln = L[i], text = ln.replace(LIST, '');
          if (LIST.test(ln) && lead(ln) <= base + 1) items.push({ text, sub: [] });
          else if (LIST.test(ln)) items[items.length - 1].sub.push(text);
          else items[items.length - 1].text += ' ' + ln.trim();
        }
        const tag = ordered ? 'ol' : 'ul';
        out.push(`<${tag}${ordered && start > 1 ? ` start="${start}"` : ''}>${items.map(it => `<li>${inline(it.text)}${it.sub.length ? `<ul>${it.sub.map(s => `<li>${inline(s)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</${tag}>`);
        continue;
      }
      const p = [l.trim()];
      for (i++; i < L.length && L[i].trim() && !startsBlock(L, i); i++) p.push(L[i].trim());
      out.push(`<p>${p.map(inline).join('<br>')}</p>`);
    }
    return out.join('');
  }

  /* ---------- Page context ---------- */
  function pageInfo() {
    const title = document.title.replace(/\s*·\s*BigONotebook.*$/, '');
    const files = window.Notes && Notes.aiFiles ? Notes.aiFiles(location.hash) : null;
    if (files) return { title, files };
    const el = document.querySelector('.nt-scope, [data-ai-page]');
    return { title, text: el ? el.innerText.replace(/\n{3,}/g, '\n\n').trim().slice(0, PAGE_MAX) : '' };
  }
  // What the model gets for a question with a selection attached.
  const wire = m => m.quote ? `About this selected part of the page:\n<<<\n${m.quote}\n>>>\n\n${m.text}` : m.text;
  const hasPage = () => !!document.querySelector('.nt-scope, [data-ai-page]');
  const unwire = t => { const m = /^About this selected part of the page:\n<<<\n([\s\S]*?)\n>>>\n\n([\s\S]*)$/.exec(t); return m ? { quote: m[1], text: m[2] } : { quote: '', text: t }; };

  /* ---------- Views ---------- */
  const used = () => msgs.filter(m => m.role === 'user' && !m.failed && !m.local).length;
  const full = () => limitHit || used() >= TURNS;
  const outOf = () => !!left && (left.day <= 0 || left.month <= 0);
  const outText = () => left.month <= 0 ? "You've used all your questions for this month. BigO Assistant will be back next month."
    : "You've used all your questions for today. BigO Assistant will be back tomorrow.";
  function emptyView() {
    const sugs = hasPage()
      ? ['Explain this page in simple words', 'Give me another example', 'What mistakes should I avoid here?']
      : cfg.student ? ['How did I do in my last test?', 'Which questions did I get wrong?', 'When is my next test?']
      : ['How do I check if a number is prime?', 'What is time complexity?', 'How do I start a new DSA problem?'];
    return `<div class="ai-empty"><div class="ai-empty-ico">${SPARK}</div><h3>Hi${firstName() ? ' ' + esc(firstName()) : ''}! I'm BigO Assistant.</h3>
      <p>Ask me about this page, or any DSA or C++ question.</p>
      <div class="ai-sugs">${sugs.map(s => `<button type="button" class="ai-sug" data-ai="sug">${esc(s)}</button>`).join('')}</div></div>`;
  }
  function msgView(m, last) {
    if (m.role === 'user') return `<div class="ai-msg me${m.failed ? ' failed' : ''}">${m.quote ? `<div class="ai-bq">${esc(clipQ(m.quote, 220))}</div>` : ''}<div class="ai-bub">${esc(m.text)}</div>${m.failed ? '<small class="ai-fail">Not answered</small>' : ''}</div>`;
    const typing = !m.text && busy && last;
    return `<div class="ai-msg bot"><div class="ai-md">${typing ? '<span class="ai-dots" aria-label="Thinking"><i></i><i></i><i></i></span>' : md(m.text)}</div>
      ${m.cut ? '<small class="ai-tail">The answer was long, so it was cut short. Ask “continue” for the rest.</small>' : ''}
      ${m.stopped ? '<small class="ai-tail">Stopped.</small>' : ''}${m.err ? `<small class="ai-tail warn">${esc(m.err)}</small>` : ''}</div>`;
  }
  function noteView() {
    if (outOf() && !busy) return `<div class="ai-note daily" role="alert"><b>No questions left.</b><span>${esc(outText())}</span></div>`;
    if (full() && !busy) return `<div class="ai-note limit"><b>This chat is full.</b><span>A chat holds ${TURNS} questions. Start a new chat to keep going.</span><button type="button" class="btn btn-sm btn-primary" data-ai="new">${icon('plus')}Start a new chat</button></div>`;
    if (!note) return '';
    return `<div class="ai-note ${note.kind}" role="alert">${note.kind === 'daily' ? '<b>Daily limit reached.</b>' : ''}<span>${esc(note.text)}</span></div>`;
  }
  const clipQ = (s, n) => s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + ' …' : s;
  function historyView() {
    const top = `<div class="ai-hhead"><button type="button" class="ai-hback" data-ai="back">${icon('left')}Back to chat</button>${hist && hist.chats && hist.chats.length
      ? `<button type="button" class="ai-hclear${delArm === '*' ? ' armed' : ''}" data-ai="delall">${delArm === '*' ? 'Delete all?' : 'Delete all'}</button>` : ''}</div>`;
    if (!hist || hist.loading) return top + '<p class="ai-hmsg">Loading your chats…</p>';
    if (hist.err) return top + `<p class="ai-hmsg warn">${esc(hist.err)}</p>`;
    if (!hist.chats.length) return top + `<div class="ai-hmsg"><b>No saved chats yet.</b><span>Every chat with an answer is saved here, so you can come back to it later.</span></div>`;
    return top + `<div class="ai-hist">${hist.chats.map(c => `<div class="ai-hrow${c.id === chatId ? ' on' : ''}">
      <button type="button" class="ai-hopen" data-ai="load" data-id="${esc(c.id)}"><b>${esc(c.title)}</b><small>${c.n}/${TURNS} questions · ${esc(UI.fmtWhen(c.at))}${c.id === chatId ? ' · open now' : ''}</small></button>
      <button type="button" class="ai-hdel${delArm === c.id ? ' armed' : ''}" data-ai="del" data-id="${esc(c.id)}" aria-label="${delArm === c.id ? 'Press again to delete this chat' : 'Delete this chat'}" title="${delArm === c.id ? 'Press again to delete' : 'Delete'}">${delArm === c.id ? 'Delete?' : icon('trash')}</button>
    </div>`).join('')}</div><p class="ai-hnote">Chats are kept for 90 days. Each holds up to ${TURNS} questions.</p>`;
  }
  async function openHistory() {
    if (busy) return;
    view = 'history'; delArm = null; hist = { loading: true };
    render();
    try {
      const r = await fetch(window.API_BASE + '/api/assistant/chats', { headers: cfg.headers() });
      const d = await r.json().catch(() => ({}));
      if (view !== 'history') return;
      hist = r.ok ? { chats: d.chats || [] } : { err: d.error || "Couldn't load your chats. Try again." };
    } catch (e) { if (view === 'history') hist = { err: "Couldn't load your chats. Check your connection and try again." }; }
    render();
  }
  async function loadChat(id) {
    hist = { ...hist, loading: true }; render();
    try {
      const r = await fetch(window.API_BASE + '/api/assistant/chats/' + encodeURIComponent(id), { headers: cfg.headers() });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { hist = { ...hist, loading: false, err: d.error || "Couldn't open that chat." }; render(); return; }
      if (ctrl) ctrl.abort();
      msgs = d.msgs.map(m => m.role === 'user' ? { role: 'user', ...unwire(m.text) } : { role: 'model', text: m.text });
      chatId = d.id; note = null; limitHit = false; quote = ''; view = 'chat'; hist = null;
      render();
      if (!ta.disabled) ta.focus();
    } catch (e) { hist = { ...hist, loading: false, err: "Couldn't open that chat. Check your connection and try again." }; render(); }
  }
  async function deleteChat(id) {
    const all = id === '*';
    try {
      const r = await fetch(window.API_BASE + '/api/assistant/chats' + (all ? '' : '/' + encodeURIComponent(id)), { method: 'DELETE', headers: cfg.headers() });
      if (!r.ok) throw new Error();
      if (all || id === chatId) chatId = null;      // the open chat stays on screen; asking again saves it as a new chat
      hist = { chats: all ? [] : hist.chats.filter(c => c.id !== id) };
    } catch (e) { hist = { ...hist, err: "Couldn't delete. Try again." }; }
    delArm = null; render();
  }
  const canSend = () => !!(ta.value.trim() || quote);
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  function render() {
    if (!mounted) return;
    panel.classList.toggle('ai-histmode', view === 'history');
    histBtn.classList.toggle('on', view === 'history');
    histBtn.disabled = busy;
    if (view === 'history') { log.innerHTML = historyView(); return; }
    const stick = nearBottom();
    log.innerHTML = (msgs.length ? msgs.map((m, i) => msgView(m, i === msgs.length - 1)).join('') : emptyView()) + noteView();
    const n = used();
    countEl.textContent = `${n}/${TURNS} in chat`;
    countEl.title = `${n} of ${TURNS} questions used in this chat. Start a new chat for ${TURNS} more.`;
    // Credits: questions left today out of the daily allowance (students only; admins have no limit).
    credEl.hidden = !left;
    if (left) {
      const per = limits ? limits.day : Math.max(left.day, 1), f = Math.max(0, Math.min(1, left.day / per));
      credEl.className = 'ai-cred' + (left.day <= 0 ? ' out' : left.day <= 3 ? ' low' : '');
      credEl.innerHTML = `<span class="ai-cred-bar"><i style="width:${f * 100}%"></i></span><span><b>${left.day}</b>${limits ? '/' + limits.day : ''} left today</span>`;
      credEl.title = `${left.day} of ${limits ? limits.day : '?'} questions left today` + (limits ? `, ${left.month} of ${limits.month} this month` : '') + '. Greetings don\'t count, and a question that gets no answer is given back.';
    }
    const locked = (full() || outOf()) && !busy;
    ta.disabled = locked;
    ta.placeholder = outOf() ? 'No questions left' : locked ? 'Start a new chat to ask more' : 'Ask about this page or DSA';
    sendBtn.innerHTML = busy ? STOP : icon('up');
    sendBtn.setAttribute('aria-label', busy ? 'Stop the answer' : 'Send');
    sendBtn.title = busy ? 'Stop' : 'Send (Enter)';
    sendBtn.disabled = !busy && (locked || !canSend());
    qbox.hidden = !quote;
    if (quote) qbox.querySelector('span').textContent = '“' + clipQ(quote, 160) + '”';
    if (stick || busy) log.scrollTop = log.scrollHeight;
  }
  // While an answer streams in, only the last message is redrawn, at most once a frame.
  function paintLast() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const el = log.querySelector('.ai-msg.bot:last-of-type .ai-md'), m = msgs[msgs.length - 1];
      if (!el || !m || m.role !== 'model') return render();
      const stick = nearBottom();
      el.innerHTML = md(m.text);
      if (stick) log.scrollTop = log.scrollHeight;
    });
  }

  /* ---------- Asking ---------- */
  const GREETING = /^(hi+|hey+|hello+|helo|hola|namaste|namaskar|yo|hii+ there|hi there|hey there|hello there|good (morning|afternoon|evening))[\s!.,]*(bigo|assistant|bot)?[\s!.,]*$/i;
  async function ask(text) {
    text = String(text || '').trim() || (quote ? 'Explain this in simple words.' : '');
    if (!text || busy || full() || outOf()) return;
    if (text.length > Q_MAX) { note = { kind: 'err', text: `Keep your question under ${Q_MAX} characters.` }; render(); return; }
    note = null;
    // A plain greeting is answered here, by name, without asking the AI: instant, private, and it uses no questions.
    if (!quote && GREETING.test(text)) {
      const name = firstName();
      msgs.push({ role: 'user', text, local: true }, { role: 'model', local: true,
        text: `Hi${name ? ' ' + name : ''}! What would you like to work on today? I can explain this page, give you another example, or help you think through a DSA problem.` });
      ta.value = ''; fit(); render();
      return;
    }
    // Earlier questions that got no answer, and local greetings, are left out, so the chat sent is always question, answer, ...
    const q = { role: 'user', text, quote }, bot = { role: 'model', text: '' };
    const hist = msgs.filter(m => !m.failed && !m.local && (m.role === 'user' || m.text)).map(m => ({ role: m.role, text: wire(m) }));
    hist.push({ role: 'user', text: wire(q) });
    quote = '';
    msgs.push(q, bot);
    busy = true; ctrl = new AbortController();
    ta.value = ''; fit(); render();
    const fail = (msg, kind = 'err') => { q.failed = true; msgs.splice(msgs.indexOf(bot), 1); note = { kind, text: msg }; };
    try {
      const r = await fetch(window.API_BASE + '/api/assistant', {
        method: 'POST', signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', ...cfg.headers() },
        body: JSON.stringify({ messages: hist, page: pageInfo(), ...(chatId ? { chatId } : {}) }),
      });
      if (!/ndjson/.test(r.headers.get('content-type') || '')) {
        const d = await r.json().catch(() => ({}));
        if (d.left) left = d.left;
        if (r.ok && d.t) bot.text = d.t;
        else {
          if (d.limit) limitHit = true;
          fail(d.error || `Something went wrong (${r.status}). Try again.`, d.daily || d.quota ? 'daily' : 'err');
          if (d.quota) note = null;      // the "no questions left" box says it
        }
      } else {
        const reader = r.body.getReader(), dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          for (let i; (i = buf.indexOf('\n')) >= 0;) {
            const line = buf.slice(0, i); buf = buf.slice(i + 1);
            if (!line.trim()) continue;
            let o; try { o = JSON.parse(line); } catch (e) { continue; }
            if (o.t) { bot.text += o.t; paintLast(); }
            if (o.e) bot.err = o.e;
            if (o.cut) bot.cut = true;
            if (o.left) left = o.left;
            if (o.id) chatId = o.id;
          }
        }
        if (!bot.text) fail(bot.err || 'No answer came back. Try again.');
      }
    } catch (e) {
      if (e.name === 'AbortError') { if (bot.text) bot.stopped = true; else fail('Stopped before the answer started.'); }
      else fail("Couldn't reach BigO Assistant. Check your connection and try again.");
    } finally {
      busy = false; ctrl = null;
      render();
      if (isOpen && !ta.disabled) ta.focus();
    }
  }

  /* ---------- Open, close, new chat ---------- */
  function open() {
    if (!enabled || isOpen) return;
    isOpen = true;
    panel.hidden = false; fab.hidden = true;
    place(panel, 'panel');
    render();
    // What's left today (fresh every time it opens: the count resets at midnight).
    fetch(window.API_BASE + '/api/assistant', { headers: cfg.headers() })
      .then(r => r.ok ? r.json() : null).then(d => { if (d && d.left) { left = d.left; limits = { day: d.perDay, month: d.perMonth }; render(); } }).catch(() => {});
    requestAnimationFrame(() => { panel.classList.add('in'); log.scrollTop = log.scrollHeight; if (!ta.disabled) ta.focus(); });
  }
  function close() {
    if (!isOpen) return;
    isOpen = false;
    panel.classList.remove('in'); panel.hidden = true;
    fab.hidden = !enabled;
    if (!fab.hidden) place(fab, 'fab');
  }
  function newChat() {
    if (ctrl) ctrl.abort();
    msgs = []; note = null; limitHit = false; quote = ''; chatId = null; view = 'chat'; hist = null; delArm = null;
    render();
    if (isOpen) ta.focus();
  }
  /* ---------- Moving the button and the panel ----------
     Dragging the button or the panel's header moves it; a press that barely moves is still a click.
     On phones the panel is a bottom sheet and stays put; the button can still be moved. */
  const small = () => matchMedia('(max-width:860px)').matches;
  const savePos = () => { try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch (e) {} };
  function clampXY(el, x, y) {
    const r = el.getBoundingClientRect(), m = 8;
    // On phones, stay clear of the bottom navigation bar (with room to spare), wherever it was dragged.
    const bar = document.querySelector('.bnav'), bh = bar && getComputedStyle(bar).display !== 'none' ? bar.getBoundingClientRect().height + 24 : 0;
    return { x: Math.round(Math.min(Math.max(m, x), innerWidth - r.width - m)), y: Math.round(Math.min(Math.max(m, y), innerHeight - r.height - m - bh)) };
  }
  const MIN_W = 300, MIN_H = 360;
  function size() {
    const z = pos.size;
    if (!z || small()) { panel.style.width = panel.style.height = ''; return; }
    panel.style.width = Math.round(Math.min(Math.max(MIN_W, z.w), innerWidth - 16)) + 'px';
    panel.style.height = Math.round(Math.min(Math.max(MIN_H, z.h), innerHeight - 16)) + 'px';
  }
  function place(el, key) {
    if (key === 'panel') size();
    const p = key === 'panel' ? null : pos[key];
    if (!p || (key === 'panel' && small())) { el.style.left = el.style.top = el.style.right = el.style.bottom = ''; return; }
    el.style.right = el.style.bottom = 'auto';
    const c = clampXY(el, p.x, p.y);
    el.style.left = c.x + 'px'; el.style.top = c.y + 'px';
  }
  function draggable(el, handle, key) {
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0 || (key === 'panel' && (small() || e.target.closest('button')))) return;
      const r = el.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top, sx = e.clientX, sy = e.clientY;
      let moved = false;
      const move = ev => {
        if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
        if (!moved) { moved = true; el.classList.add('dragging'); el.style.right = el.style.bottom = 'auto'; }
        const c = clampXY(el, ev.clientX - dx, ev.clientY - dy);
        el.style.left = c.x + 'px'; el.style.top = c.y + 'px';
      };
      const end = () => {
        handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', end); handle.removeEventListener('pointercancel', end);
        el.classList.remove('dragging');
        if (moved) {
          const b = el.getBoundingClientRect();
          if (key !== 'panel') { pos[key] = { x: Math.round(b.left), y: Math.round(b.top) }; savePos(); }
          el.dataset.dragged = '1'; setTimeout(() => { delete el.dataset.dragged; }, 0);
        }
      };
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
      handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', end); handle.addEventListener('pointercancel', end);
    });
  }

  /** Back to the defaults: the panel's size and bottom-right corner, and the button's place. */
  function resetLayout() {
    delete pos.size; delete pos.fab; savePos();
    place(panel, 'panel'); place(fab, 'fab');
  }
  function resizable() {
    panel.querySelectorAll('[data-rs]').forEach(h => h.addEventListener('pointerdown', e => {
      if (e.button !== 0 || small()) return;
      e.preventDefault(); e.stopPropagation();
      const dir = h.dataset.rs, r = panel.getBoundingClientRect(), sx = e.clientX, sy = e.clientY;
      const right = r.right, bottom = r.bottom;
      panel.classList.add('dragging');
      const move = ev => {
        const w = dir.includes('w') ? Math.min(Math.max(MIN_W, r.width - (ev.clientX - sx)), right - 8) : r.width;
        const hh = dir.includes('n') ? Math.min(Math.max(MIN_H, r.height - (ev.clientY - sy)), bottom - 8) : r.height;
        Object.assign(panel.style, { width: w + 'px', height: hh + 'px', left: (right - w) + 'px', top: (bottom - hh) + 'px', right: 'auto', bottom: 'auto' });
      };
      const end = () => {
        h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', end); h.removeEventListener('pointercancel', end);
        panel.classList.remove('dragging');
        const b = panel.getBoundingClientRect();
        pos.size = { w: Math.round(b.width), h: Math.round(b.height) };
        savePos();
      };
      try { h.setPointerCapture(e.pointerId); } catch (err) {}
      h.addEventListener('pointermove', move); h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end);
    }));
  }

  // The box grows with the question up to 140px; only past that does it scroll.
  function fit() {
    ta.style.height = 'auto';
    const h = ta.scrollHeight;
    ta.style.height = Math.min(h, 140) + 'px';
    ta.style.overflowY = h > 140 ? 'auto' : 'hidden';
  }

  /* ---------- Ask about selected text ----------
     Selecting text in the page (not in menus, fields or the panel) shows two buttons by the selection. */
  const hideSel = () => { if (sel) sel.hidden = true; selText = ''; };
  function showSel() {
    if (!enabled || busy) return hideSel();
    const s = getSelection(), text = s && !s.isCollapsed ? s.toString().replace(/\s+\n/g, '\n').trim() : '';
    if (text.length < 2) return hideSel();
    const node = s.anchorNode, at = node && (node.nodeType === 1 ? node : node.parentElement);
    if (!at || panel.contains(at) || at.closest('input, textarea, [contenteditable], .side, .bnav, .amtop, .mtop') || !at.closest('.content, .amain')) return hideSel();
    const r = s.getRangeAt(0).getBoundingClientRect();
    if (!r.width && !r.height) return hideSel();
    selText = text.length > QUOTE_MAX ? text.slice(0, QUOTE_MAX) + ' …' : text;
    sel.hidden = false;
    const w = sel.offsetWidth, h = sel.offsetHeight, touch = matchMedia('(pointer: coarse)').matches;
    // Above the selection on a computer; below it on touch screens, where the phone's own menu sits above.
    let y = touch || r.top < h + 16 ? r.bottom + 10 : r.top - h - 8;
    y = Math.min(Math.max(8, y), innerHeight - h - 8);
    const x = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8);
    sel.style.left = Math.round(x) + 'px'; sel.style.top = Math.round(y) + 'px';
  }
  function useSel(explain) {
    if (!selText || full() || outOf()) { if (!isOpen) open(); return hideSel(); }
    quote = selText;
    hideSel();
    try { getSelection().removeAllRanges(); } catch (e) {}
    open(); render();
    if (explain) ask('');
    else ta.focus();
  }

  function mount() {
    if (mounted) return;
    mounted = true;
    fab = document.createElement('button');
    fab.type = 'button'; fab.className = 'ai-fab'; fab.hidden = true;
    fab.setAttribute('aria-label', 'Open BigO Assistant');
    fab.innerHTML = `${SPARK}<span>Ask AI</span>`;
    panel = document.createElement('section');
    panel.className = 'ai-panel'; panel.hidden = true;
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'BigO Assistant');
    panel.innerHTML = `<div class="ai-rs ai-rs-n" data-rs="n" aria-hidden="true"></div><div class="ai-rs ai-rs-w" data-rs="w" aria-hidden="true"></div>
      <div class="ai-rs ai-rs-nw" data-rs="nw" title="Drag to resize" aria-hidden="true"></div>
      <header class="ai-head">
        <div class="ai-title" title="Drag to move · drag the top-left corner to resize"><span class="ai-logo">${SPARK}</span><b>BigO Assistant</b></div>
        <button type="button" class="ai-hbtn ai-reset" data-ai="resetpos" aria-label="Reset size and position" title="Reset size and position">${icon('shrink')}</button>
        <button type="button" class="ai-hbtn ai-histbtn" data-ai="hist" aria-label="History: your saved chats" title="History: your saved chats">${icon('history')}</button>
        <button type="button" class="ai-hbtn" data-ai="new" aria-label="New chat" title="New chat (this one stays in History)">${icon('plus')}</button>
        <button type="button" class="ai-hbtn ai-x" data-ai="close" aria-label="Close" title="Close (Esc)">${icon('x')}</button>
      </header>
      <div class="ai-log" aria-live="polite"></div>
      <div class="ai-quote" hidden><span></span><button type="button" data-ai="unquote" aria-label="Remove the selected text" title="Remove">${icon('x')}</button></div>
      <form class="ai-form" novalidate>
        <textarea rows="1" maxlength="${Q_MAX}" aria-label="Your question" placeholder="Ask about this page or DSA"></textarea>
        <button type="submit" class="ai-send" aria-label="Send">${icon('up')}</button>
      </form>
      <div class="ai-foot"><span class="ai-cred" hidden></span><span class="ai-count"></span><span class="ai-warn" title="AI can make mistakes. Check important answers and code.">AI can make mistakes</span></div>`;
    sel = document.createElement('div');
    sel.className = 'ai-sel'; sel.hidden = true;
    sel.innerHTML = `<button type="button" data-sel="explain">${SPARK}Explain</button><button type="button" data-sel="ask">Ask AI</button>`;
    document.body.append(fab, panel, sel);
    log = panel.querySelector('.ai-log'); ta = panel.querySelector('textarea'); qbox = panel.querySelector('.ai-quote');
    sendBtn = panel.querySelector('.ai-send'); countEl = panel.querySelector('.ai-count'); credEl = panel.querySelector('.ai-cred'); histBtn = panel.querySelector('.ai-histbtn');

    fab.addEventListener('click', () => { if (!fab.dataset.dragged) open(); });
    draggable(fab, fab, 'fab');
    const headEl = panel.querySelector('.ai-head');
    draggable(panel, headEl, 'panel');
    headEl.addEventListener('dblclick', e => { if (e.target.closest('button')) return; resetLayout(); });
    resizable();
    addEventListener('resize', () => { if (!fab.hidden) place(fab, 'fab'); if (isOpen) place(panel, 'panel'); });
    panel.querySelector('.ai-form').addEventListener('submit', e => {
      e.preventDefault();
      if (busy) { if (ctrl) ctrl.abort(); return; }
      ask(ta.value);
    });
    ta.addEventListener('input', () => { fit(); sendBtn.disabled = !busy && (full() || outOf() || !canSend()); });
    ta.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!busy) ask(ta.value); }
    });
    panel.addEventListener('click', e => {
      const b = e.target.closest('[data-ai]');
      if (!b) return;
      const a = b.dataset.ai;
      if (a === 'close') close();
      else if (a === 'new') newChat();
      else if (a === 'hist') { if (view === 'history') { view = 'chat'; hist = null; render(); } else openHistory(); }
      else if (a === 'back') { view = 'chat'; hist = null; delArm = null; render(); }
      else if (a === 'load') loadChat(b.dataset.id);
      else if (a === 'del') { if (delArm === b.dataset.id) deleteChat(b.dataset.id); else { delArm = b.dataset.id; render(); } }
      else if (a === 'delall') { if (delArm === '*') deleteChat('*'); else { delArm = '*'; render(); } }
      else if (a === 'resetpos') resetLayout();
      else if (a === 'sug') ask(b.textContent);
      else if (a === 'unquote') { quote = ''; render(); ta.focus(); }
    });
    // Keep the page selection while pressing the buttons, then use it.
    sel.addEventListener('pointerdown', e => e.preventDefault());
    sel.addEventListener('click', e => { const b = e.target.closest('[data-sel]'); if (b) useSel(b.dataset.sel === 'explain'); });
    let selT = 0;
    document.addEventListener('selectionchange', () => { clearTimeout(selT); selT = setTimeout(showSel, 200); });
    addEventListener('scroll', () => { if (!sel.hidden) showSel(); }, { passive: true, capture: true });
    // A press anywhere outside the panel closes it (checked on press, before any re-render moves things).
    document.addEventListener('pointerdown', e => {
      if (isOpen && !panel.contains(e.target) && !fab.contains(e.target) && !sel.contains(e.target)) close();
    }, true);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && isOpen) { close(); fab.focus(); }
    });
  }

  return {
    init(o) { cfg = { ...cfg, ...o }; mount(); },
    /** Shown only when someone is signed in and no test is running. */
    setEnabled(on) {
      enabled = !!on;
      if (!mounted) return;
      if (!enabled) { close(); hideSel(); if (ctrl) ctrl.abort(); }
      fab.hidden = !enabled || isOpen;
      if (!fab.hidden) place(fab, 'fab');
    },
    /** Log out: forget the chat completely. */
    reset() { newChat(); close(); left = null; limits = null; },
  };
})();
