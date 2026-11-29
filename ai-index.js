/* BigO Assistant: a small search index over the site's own content, so each question carries only the parts of the
   page that matter instead of the whole page.
   - Built once at startup from public/notes: every notes / article fragment is split into its <h2> sections, and
     every practice or quiz file into one section per question.
   - For a question, sections are scored by the words they share with the question (rarer words count more,
     a match in a section's title counts double), and the best ones are sent, up to a character budget.
   - A small page is sent whole; a general question ("explain this page") gets a short overview of every section. */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const ENT = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
const plain = html => html
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/<(br|\/p|\/li|\/tr|\/h3|\/div|\/pre)\b[^>]*>/gi, '\n')
  .replace(/<\/t[dh]>/gi, ' | ')
  .replace(/<sup>/gi, '^')
  .replace(/<[^>]+>/g, '')
  .replace(/&(lt|gt|amp|quot|#39|nbsp);/g, m => ENT[m])
  .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();

const STOP = new Set(('a an and are as at be but by can do does for from how i if in into is it its me my of on or so than that the their them then there these this to was what when where which who why will with you your ' +
  'please explain tell give show want need about simple simply words example examples page part help understand mean means one').split(' '));
const stem = w => w.length > 4 && w.endsWith('es') ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w;
export const words = s => String(s).toLowerCase().split(/[^a-z0-9+#√]+/).filter(w => w && !STOP.has(w)).map(stem);

/** file key ("primes-sieve", "thinking-polya", "gcd-lcm-test") -> [{ title, text, toks }] */
export async function buildIndex(dir) {
  const index = new Map();
  for (const f of await readdir(dir)) {
    const key = f.replace(/\.(html|json)$/, '');
    if (key === f) continue;
    const raw = await readFile(path.join(dir, f), 'utf8');
    let secs = [];
    if (f.endsWith('.html')) {
      const parts = raw.replace(/<!--[\s\S]*?-->/g, '').split(/(?=<h2\b)/i);
      secs = parts.map(p => {
        const m = p.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i);
        return { title: m ? plain(m[1]) : 'Introduction', text: plain(m ? p.replace(m[0], '') : p) };
      }).filter(s => s.text);
    } else {
      let qs = [];
      try { qs = JSON.parse(raw).questions || []; } catch (e) { continue; }
      secs = qs.map((q, i) => ({
        title: `Question ${i + 1}`,
        text: [q.q, q.code ? 'Code:\n' + q.code : '', (q.o || []).map((o, j) => `${'ABCD'[j]}. ${o}`).join('\n'),
          q.o && q.o[q.a] !== undefined ? `Answer: ${'ABCD'[q.a]}. ${q.o[q.a]}` : '', q.e ? 'Why: ' + q.e : ''].filter(Boolean).join('\n'),
      }));
    }
    index.set(key, secs.map(s => ({ ...s, toks: words(s.title + ' ' + s.text), ttoks: new Set(words(s.title)) })));
  }
  return index;
}

/** Text the student sent (pages without an index entry, like a test review), split into paragraph chunks. */
export function chunkText(text, size = 900) {
  const out = [];
  let cur = '';
  for (const para of String(text).split(/\n{2,}|\n(?=Question \d)/)) {
    if (cur && cur.length + para.length > size) { out.push(cur); cur = ''; }
    cur += (cur ? '\n' : '') + para;
  }
  if (cur) out.push(cur);
  return out.map((t, i) => { const toks = words(t); return { title: '', text: t, toks, ttoks: new Set(), i }; });
}

/** The parts of a page worth sending for this question, within `budget` characters. */
export function pickContext(secs, query, budget = 4000) {
  if (!secs.length) return '';
  const fmt = s => (s.title ? `## ${s.title}\n` : '') + s.text;
  const whole = secs.map(fmt).join('\n\n');
  if (whole.length <= budget) return whole;                       // small page: send it all
  const outline = secs.some(s => s.title) ? 'Sections on this page: ' + secs.map(s => s.title).filter(Boolean).join('; ') + '\n\n' : '';
  const q = [...new Set(words(query))];
  const df = t => secs.reduce((n, s) => n + (s.toks.includes(t) ? 1 : 0), 0);
  const idf = Object.fromEntries(q.map(t => [t, Math.log(1 + secs.length / Math.max(1, df(t)))]));
  const scored = secs.map((s, i) => {
    let score = 0;
    for (const t of q) {
      const tf = s.toks.reduce((n, w) => n + (w === t ? 1 : 0), 0);
      if (tf) score += idf[t] * (1 + Math.log(tf));
      if (s.ttoks.has(t)) score += 2 * idf[t];
    }
    return { s, i, score };
  });
  // "question 3" / "Q3": that numbered section first, whatever else matches.
  const num = String(query).match(/\b(?:question|ques|qn|q)\s*#?\s*(\d{1,3})\b/i);
  if (num) {
    const re = new RegExp(`^(?:question\\s*${num[1]}|q${num[1]})\\b`, 'i');
    for (const x of scored) if (re.test(x.s.title)) x.score += 1000;
  }
  let room = budget - outline.length;
  const best = scored.filter(x => x.score > 0).sort((a, b) => b.score - a.score);
  if (num && best.length && best[0].score >= 1000) best.splice(3);   // the asked-for one plus the two closest matches
  if (!best.length) {
    // A general question: a short look at every section.
    const each = Math.max(160, Math.floor(room / secs.length) - 20);
    return outline + secs.map(s => fmt({ ...s, text: s.text.length > each ? s.text.slice(0, each).replace(/\s+\S*$/, '') + ' …' : s.text })).join('\n\n').slice(0, room);
  }
  const chosen = [];
  for (const x of best) {
    const t = fmt(x.s);
    if (t.length <= room) { chosen.push(x); room -= t.length + 2; }
    else if (!chosen.length) { chosen.push({ ...x, cut: room }); room = 0; }
    if (room < 200) break;
  }
  return outline + chosen.sort((a, b) => a.i - b.i).map(x => { const t = fmt(x.s); return x.cut ? t.slice(0, x.cut) + ' …' : t; }).join('\n\n');
}
