'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'version.js', 'manifest.json'];

/* ---------- storage ---------- */
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open('odie', 2);
  r.onupgradeneeded = () => { const d = r.result; for (const n of ['songs', 'sets']) if (!d.objectStoreNames.contains(n)) d.createObjectStore(n, { keyPath: 'id' }); };
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
const tx = async (mode, f, st = 'songs') => {
  const db = await dbp;
  return new Promise((res, rej) => {
    const t = db.transaction(st, mode), r = f(t.objectStore(st));
    t.oncomplete = () => res(r.result); t.onerror = () => rej(t.error);
  });
};
const dbAll = () => tx('readonly', s => s.getAll());
const dbGet = id => tx('readonly', s => s.get(id));
const dbPut = o => tx('readwrite', s => s.put(o));
const dbDel = id => tx('readwrite', s => s.delete(id));
const setAll = () => tx('readonly', s => s.getAll(), 'sets');
const setGet = id => tx('readonly', s => s.get(id), 'sets');
const setPut = o => tx('readwrite', s => s.put(o), 'sets');
const setDel = id => tx('readwrite', s => s.delete(id), 'sets');
const cfg = () => JSON.parse(localStorage.getItem('odie.cfg') || '{}');
const ready = () => { const c = cfg(); return c.owner && c.repo && c.token; };

/* ---------- OpenSong XML ---------- */
const clampCols = v => Math.min(3, Math.max(1, parseInt(v, 10) || 1));
function parseSong(xml) {
  const d = new DOMParser().parseFromString(xml.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, ''), 'text/xml');
  const root = d.documentElement;
  const pe = d.querySelector('parsererror');
  if (pe) throw new Error('XML error: ' + pe.textContent.replace(/\s+/g, ' ').trim().slice(0, 100));
  if (root.nodeName !== 'song') throw new Error('root element is <' + root.nodeName + '>, expected <song>');
  const o = { title: '', author: '', key: '', columns: 1, lyrics: '', extra: {} };
  for (const c of root.children) {
    if (c.nodeName in o && c.nodeName !== 'extra') o[c.nodeName] = c.textContent;
    else o.extra[c.nodeName] = new XMLSerializer().serializeToString(c);
  }
  o.columns = clampCols(o.columns);
  return o;
}
const toXml = s => `<?xml version="1.0" encoding="UTF-8"?>
<song>
  <title>${esc(s.title)}</title>
  <author>${esc(s.author)}</author>
  <key>${esc(s.key)}</key>
${clampCols(s.columns) > 1 ? `  <columns>${clampCols(s.columns)}</columns>\n` : ''}${Object.values(s.extra || {}).map(v => '  ' + v + '\n').join('')}  <lyrics>${esc(s.lyrics)}</lyrics>
</song>
`;
const fileId = t => t.replace(/[\\\/:*?"<>|]/g, '').trim();

/* ---------- chords ---------- */
const SH = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FL = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const FLATKEYS = new Set(['F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Dm', 'Gm', 'Cm', 'Fm', 'Bbm', 'Ebm']);
const idx = n => { const i = SH.indexOf(n); return i < 0 ? FL.indexOf(n) : i; };
function tChord(c, n, flat) {
  const m = c.match(/^([A-G][#b]?)([^\/]*)(?:\/([A-G][#b]?))?$/);
  if (!m) return c;
  const t = r => { const i = idx(r); return i < 0 ? r : (flat ? FL : SH)[(i + n + 120) % 12]; };
  return t(m[1]) + m[2] + (m[3] ? '/' + t(m[3]) : '');
}
function tLine(line, n, flat) {
  let out = '';
  for (const m of line.matchAll(/\S+/g)) {
    const col = Math.max(m.index, out.length ? out.length + 1 : 0);
    out = out.padEnd(col) + tChord(m[0], n, flat);
  }
  return out;
}
function tKey(key, n) {
  const m = (key || '').trim().match(/^([A-G][#b]?)(.*)$/);
  if (!m || idx(m[1]) < 0) return { key, flat: n < 0 };
  const i = (idx(m[1]) + n + 120) % 12, flat = FLATKEYS.has(FL[i] + m[2]);
  return { key: (flat ? FL : SH)[i] + m[2], flat };
}
const SEC = { V: 'Verse', C: 'Chorus', B: 'Bridge', P: 'Pre-chorus', T: 'Tag' };
const DEF_COLORS = { V: '#5aa9e6', C: '#e6a23c', B: '#9b7fe0', P: '#4fbf9f', T: '#e06c9f' };
const colors = () => { try { return JSON.parse(localStorage.getItem('odie.colors')) || DEF_COLORS; } catch (e) { return DEF_COLORS; } };
const COLBRK = /^;\s*col\s*$/i;
/* One "unit" per lyric-file line: { t: sec|ch|ly|cm|brk, html, w (relative height), len (chars), b (block no.), c (block color) } */
function songUnits(s, n) {
  const { flat } = tKey(s.key, n), cm = colors();
  const secName = t => { const m = t.match(/^([VCBPT])(\d*)$/i); return m ? `${SEC[m[1].toUpperCase()]} ${m[2]}`.trim() : t; };
  const units = []; let blk = -1, color = '';
  for (const raw of (s.lyrics || '').split('\n')) {
    const l = raw.replace(/\r$/, '');
    if (COLBRK.test(l)) { units.push({ t: 'brk' }); continue; }
    if (/^\[.*\]/.test(l)) {
      const tag = l.replace(/[\[\]]/g, '').trim(), k = tag.toUpperCase();
      blk++; color = cm[k] || cm[k.replace(/\d+$/, '')] || '';
      units.push({ t: 'sec', html: `<div class="sec">${esc(secName(tag))}</div>`, w: 1.7, len: 0, b: blk, c: color });
      continue;
    }
    let t = 'ly', txt;
    if (l[0] === '.') { t = 'ch'; txt = n ? tLine(l.slice(1), n, flat) : l.slice(1); }
    else if (l[0] === ';') { t = 'cm'; txt = l.slice(1); }
    else if (l[0] === ' ') txt = l.slice(1).replace(/_/g, ' ');
    else txt = l;
    units.push({ t, html: `<div class="${t}">${esc(txt)}</div>`, w: 1, len: txt.length, b: blk, c: color });
  }
  return units;
}

/* Split weights w into at most k runs, cutting only at indices in `allowed`; minimise the tallest run, then the lopsidedness. */
function partition(w, allowed, k) {
  const n = w.length, P = [0]; for (const x of w) P.push(P[P.length - 1] + x);
  const pos = [0, ...[...allowed].filter(i => i > 0 && i < n).sort((a, b) => a - b), n];
  const lt = (a, b) => !b || a.m < b.m - 1e-9 || (Math.abs(a.m - b.m) < 1e-9 && a.q < b.q);
  const dp = [null, new Map()];
  for (const p of pos.slice(1)) dp[1].set(p, { m: P[p], q: P[p] ** 2, r: 0 });
  for (let j = 2; j <= k; j++) {
    dp[j] = new Map();
    for (const p of pos.slice(1)) for (const r of pos) {
      if (r >= p) break;
      const prev = dp[j - 1].get(r); if (!prev) continue;
      const len = P[p] - P[r], c = { m: Math.max(prev.m, len), q: prev.q + len * len, r };
      if (lt(c, dp[j].get(p))) dp[j].set(p, c);
    }
  }
  let bj = 1, best;
  for (let j = 1; j <= k; j++) { const c = dp[j].get(n); if (c && lt(c, best)) { best = c; bj = j; } }
  const cuts = []; let p = n;
  for (let j = bj; j >= 1; j--) { const c = dp[j].get(p); if (j > 1) cuts.unshift(c.r); p = c.r; }
  return { cuts, m: best.m };
}

/* No manual breaks: flow into k columns. Prefers cutting before a section header, never strands a chord line or a header. */
function autoSplit(units, k) {
  const atoms = []; let hdr = [];
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.t === 'sec') { hdr.push(u); continue; }
    const a = { us: [...hdr, u], sec: hdr.length > 0 }; hdr = [];
    if (u.t === 'ch' && units[i + 1]?.t === 'ly') a.us.push(units[++i]);
    atoms.push(a);
  }
  if (hdr.length) atoms.push({ us: hdr, sec: true });
  if (atoms.length < 2) return [units];
  const w = atoms.map(a => a.us.reduce((t, u) => t + u.w, 0));
  const free = partition(w, atoms.map((_, i) => i), k);
  const bySec = partition(w, atoms.flatMap((a, i) => a.sec ? [i] : []), k);
  const use = bySec.m <= free.m * 1.25 ? bySec : free;
  const out = []; let from = 0;
  for (const c of [...use.cuts, atoms.length]) { out.push(atoms.slice(from, c).flatMap(a => a.us)); from = c; }
  return out;
}

/* Returns an array of columns, each an array of units. */
function layoutCols(units, cols) {
  if (cols < 2) return [units.filter(u => u.t !== 'brk')];
  let groups;
  if (units.some(u => u.t === 'brk')) {
    groups = [[]];
    for (const u of units) { if (u.t !== 'brk') groups[groups.length - 1].push(u); else if (groups.length < cols) groups.push([]); }
  } else groups = autoSplit(units, cols);
  const blank = u => u.t === 'ly' && !u.len;
  return groups.map(g => { let a = 0, z = g.length; while (a < z && blank(g[a])) a++; while (z > a && blank(g[z - 1])) z--; return g.slice(a, z); });
}

function renderCols(groups) {
  return groups.map(g => {
    let h = '', cur = null;
    for (const u of g) {
      if (u.b !== cur) { if (cur !== null && cur >= 0) h += '</div>'; if (u.b >= 0) h += `<div class="blk"${u.c ? ` style="--sc:${esc(u.c)}"` : ''}>`; cur = u.b; }
      h += u.html;
    }
    return `<div class="col">${h}${cur !== null && cur >= 0 ? '</div>' : ''}</div>`;
  }).join('');
}

/* ---------- sets (OpenSong set XML) ---------- */
const setXml = s => `<?xml version="1.0" encoding="UTF-8"?>
<set name="${esc(s.name)}">
  <slide_groups>
${s.items.map(i => `    <slide_group name="${esc(i.song)}" type="song" presentation="" path="" transpose="${i.t || 0}"/>`).join('\n')}
  </slide_groups>
</set>
`;
function setParse(xml) {
  const d = new DOMParser().parseFromString(xml, 'text/xml'), root = d.documentElement;
  const pe = d.querySelector('parsererror');
  if (pe) throw new Error('XML error: ' + pe.textContent.replace(/\s+/g, ' ').trim().slice(0, 100));
  if (root.nodeName !== 'set') throw new Error('root element is <' + root.nodeName + '>, expected <set>');
  const items = [...d.querySelectorAll('slide_group')].filter(g => g.getAttribute('type') === 'song')
    .map(g => ({ song: g.getAttribute('name'), t: +g.getAttribute('transpose') || 0 }));
  return { name: root.getAttribute('name') || '', items };
}

/* ---------- GitHub ---------- */
const b64 = s => btoa(unescape(encodeURIComponent(s)));
function gh(method, path, body, raw) {
  const c = cfg(), branch = c.branch || 'main';
  const url = `https://api.github.com/repos/${c.owner}/${c.repo}/contents/${path}` + (method === 'GET' ? `?ref=${encodeURIComponent(branch)}` : '');
  return fetch(url, {
    method, cache: 'no-store',
    headers: { Authorization: 'Bearer ' + c.token, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' },
    body: body && JSON.stringify({ ...body, branch })
  });
}
const KIND = {
  songs: { dir: () => (cfg().base || 'odie') + '/songs', all: dbAll, get: dbGet, put: dbPut, del: dbDel, xml: toXml, parse: parseSong, label: o => o.title },
  sets: { dir: () => (cfg().base || 'odie') + '/sets', all: setAll, get: setGet, put: setPut, del: setDel, xml: setXml, parse: setParse, label: o => o.name }
};
const spath = (id, K) => `${K.dir()}/${encodeURIComponent(id)}`;
async function remoteSha(id, K) {
  const r = await gh('GET', spath(id, K));
  return r.ok ? (await r.json()).sha : undefined;
}
async function push(o, K) {
  const send = sha => gh('PUT', spath(o.id, K), { message: 'Update ' + K.label(o), content: b64(K.xml(o)), sha });
  let r = await send(o.sha);
  if (r.status === 409 || r.status === 422) r = await send(await remoteSha(o.id, K));
  if (!r.ok) throw new Error('GitHub ' + r.status);
  o.sha = (await r.json()).content.sha; o.dirty = false;
  await K.put(o);
}
const pushSong = o => push(o, KIND.songs);
async function dropRemote(o, K = KIND.songs) {
  if (!ready() || !o.sha) return;
  const r = await gh('DELETE', spath(o.id, K), { message: 'Delete ' + K.label(o), sha: o.sha });
  if (!r.ok && r.status !== 404) throw new Error('GitHub ' + r.status);
}
let pq = Promise.resolve(), pt;
const queuePush = id => {
  if (!ready()) return;
  clearTimeout(pt);
  pt = setTimeout(() => { pq = pq.then(async () => { const o = await setGet(id); if (o?.dirty) await push(o, KIND.sets); }).catch(() => { }); }, 1500);
};
const ours = f => f.type === 'file' && !f.name.startsWith('.');
async function syncKind(K, st) {
  const dirty = (await K.all()).filter(o => o.dirty);
  for (let i = 0; i < dirty.length; i++) { toast(`Uploading ${i + 1} of ${dirty.length}…`, 60000); await push(dirty[i], K); }
  st.up += dirty.length;
  const r = await gh('GET', K.dir());
  if (r.status === 404) return;
  if (!r.ok) throw new Error('GitHub ' + r.status);
  const listing = await r.json(), files = listing.filter(ours);
  // Remove local copies of files that were deleted or renamed on GitHub (never touches unsynced items)
  if (listing.length < 1000) {
    const names = new Set(files.map(f => f.name));
    for (const o of await K.all()) if (o.sha && !o.dirty && !names.has(o.id)) { await K.del(o.id); st.removed++; }
  }
  for (let i = 0; i < files.length; i++) {
    const f = files[i], local = await K.get(f.name);
    if (local && (local.dirty || local.sha === f.sha)) continue;
    toast(`Downloading ${i + 1} of ${files.length}…`, 60000);
    try {
      const rr = await gh('GET', spath(f.name, K), null, true);
      if (!rr.ok) throw new Error('GitHub ' + rr.status);
      const o = K.parse(await rr.text());
      await K.put({ ...o, id: f.name, sha: f.sha, dirty: false, updated: Date.now() }); st.down++;
    } catch (e) { st.skipped.push(`${f.name}: ${e.message}`); }
  }
}
async function sync() {
  if (!ready()) { toast('Add your GitHub details in Settings first'); location.hash = '#/settings'; return; }
  try {
    const st = { up: 0, down: 0, removed: 0, skipped: [] };
    await syncKind(KIND.songs, st); await syncKind(KIND.sets, st);
    toast(`Synced: ${st.up} uploaded, ${st.down} downloaded` + (st.removed ? `, ${st.removed} removed` : '') + (st.skipped.length ? `, ${st.skipped.length} skipped` : ''), st.skipped.length ? 6000 : 2500);
    if (st.skipped.length) alert('These files on GitHub could not be loaded:\n\n' + st.skipped.join('\n'));
  } catch (e) { toast('Sync failed: ' + e.message + '. Check Settings and your connection.', 5000); }
  route();
}
async function resetFromGitHub() {
  if (!ready()) { toast('Add your GitHub details in Settings first'); return; }
  const unsynced = (await dbAll()).filter(o => o.dirty).length + (await setAll()).filter(o => o.dirty).length;
  if (!confirm('Delete all songs and sets on this device and re-download them from GitHub?' +
    (unsynced ? `\n\n${unsynced} item${unsynced === 1 ? ' has' : 's have'} changes that were never uploaded and will be LOST. Cancel and run Sync first to keep them.` : '') +
    '\n\nNothing is deleted unless the download completes.')) return;
  try {
    const got = {}, skipped = [];
    for (const [n, K] of Object.entries(KIND)) {
      got[n] = [];
      toast(`Reading ${n} from GitHub…`, 60000);
      const r = await gh('GET', K.dir());
      if (r.status === 404 && n === 'sets') continue;
      if (r.status === 404) throw new Error('songs folder not found. Check Settings');
      if (!r.ok) throw new Error('GitHub ' + r.status);
      const files = (await r.json()).filter(ours);
      for (let i = 0; i < files.length; i++) {
        toast(`Downloading ${n} ${i + 1} of ${files.length}…`, 60000);
        const rr = await gh('GET', spath(files[i].name, K), null, true);
        if (!rr.ok) throw new Error(`${files[i].name}: GitHub ${rr.status}`);
        try { got[n].push({ ...K.parse(await rr.text()), id: files[i].name, sha: files[i].sha, dirty: false, updated: Date.now() }); }
        catch (e) { skipped.push(`${files[i].name}: ${e.message}`); }
      }
    }
    // Everything downloaded: write it, then drop whatever else is on the device
    for (const [n, K] of Object.entries(KIND)) {
      for (const o of got[n]) await K.put(o);
      const keep = new Set(got[n].map(o => o.id));
      for (const o of await K.all()) if (!keep.has(o.id)) await K.del(o.id);
    }
    toast(`Reset done: ${got.songs.length} songs, ${got.sets.length} sets`, 4000);
    if (skipped.length) alert('These files on GitHub could not be loaded:\n\n' + skipped.join('\n'));
    location.hash = '#/';
  } catch (e) { toast('Reset cancelled, nothing changed: ' + e.message, 6000); }
  route();
}

/* ---------- UI helpers ---------- */
let tt;
function toast(msg, ms = 2500) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), ms); }
function head(title, { back = false, acts = '', bar = '' } = {}) {
  $('#ttl').textContent = title; $('#back').hidden = !back; $('#acts').innerHTML = acts;
  const tb = $('#tbar'); tb.innerHTML = bar; tb.hidden = !bar;
  document.title = title + ' · Odie';
}
let wake;
async function keepAwake(on) {
  try { if (on) wake = await navigator.wakeLock?.request('screen'); else { await wake?.release(); wake = null; } } catch (e) { }
}
/* Measure the real rendered width instead of predicting it. The old canvas estimate ignored the letter-spacing
   and measured the fallback font before Ubuntu Mono had loaded, so it over-estimated line width and left dead space on the right. */
const MAXFS = 72;
function widthFit(el, lo, hi) {
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; el.style.fontSize = mid + 'px'; if (el.scrollWidth <= el.clientWidth + 1) lo = mid; else hi = mid - 1; }
  el.style.fontSize = lo + 'px'; return lo;
}
let redraw = null, rt;
window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => redraw?.(), 150); });
document.fonts?.addEventListener('loadingdone', () => redraw?.());

/* ---------- views ---------- */
const tabs = on => `<nav class="tabs"><a href="#/" class="${on === 'songs' ? 'on' : ''}">ᾠδαῖς</a><a href="#/sets" class="${on === 'sets' ? 'on' : ''}">συλλογή</a></nav>`;
async function viewList() {
  keepAwake(false); head('ᾠδή');
  const songs = (await dbAll()).sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
  $('#main').innerHTML = `<div class="wrap">${tabs('songs')}<input id="q" type="search" placeholder="Search ${songs.length} songs" autocomplete="off"><div id="list"></div>
    <p class="verse">...addressing one another in psalms and hymns and spiritual songs,<br>singing and making melody to the Lord with your heart...<br>Ephesians 5:19 ESV</p></div>
    <a class="btn pri fab" href="#/new" aria-label="New song">+</a>`;
  const draw = () => {
    const q = $('#q').value.toLowerCase().trim();
    const hits = songs.filter(s => !q || (s.title + ' ' + s.author).toLowerCase().includes(q));
    $('#list').innerHTML = hits.map(s => `<a class="li" href="#/song/${encodeURIComponent(s.id)}">
      <span class="t"><b>${esc(s.title)}</b><small>${esc(s.author)}</small></span>
      ${s.dirty ? '<span class="dot" title="Not yet uploaded"></span>' : ''}<span class="k">${esc(s.key)}</span></a>`).join('')
      || `<p class="empty">${songs.length ? 'No songs match.' : 'No songs yet. Use the menu to import OpenSong files, or tap + to write one.'}</p>`;
  };
  $('#q').oninput = draw; draw();
}

async function viewSong(id, q = new URLSearchParams()) {
  const s = await dbGet(id);
  if (!s) { location.replace('#/'); return; }
  const set = q.get('set') ? await setGet(q.get('set')) : null, i = +q.get('i');
  const inSet = !!set && set.items[i]?.song === id;
  let n = inSet ? set.items[i].t || 0 : 0, size = +localStorage.getItem('odie.fs') || 18, fit = localStorage.getItem('odie.fit') === '1';
  const cols = clampCols(s.columns);
  const go = k => location.replace(`#/song/${encodeURIComponent(set.items[k].song)}?set=${encodeURIComponent(set.id)}&i=${k}`);
  const nav = inSet ? `<button id="pv" aria-label="Previous song" ${i ? '' : 'disabled'}>‹</button><span>${i + 1}/${set.items.length}</span><button id="nx" aria-label="Next song" ${i < set.items.length - 1 ? '' : 'disabled'}>›</button>` : '';
  const bar = `<button id="dn" aria-label="Transpose down">♭</button><span class="key" id="key"></span><button id="up" aria-label="Transpose up">♯</button><i></i>`
    + `<button id="sm" aria-label="Smaller text">A−</button><button id="ft">Fit</button><button id="lg" aria-label="Larger text">A+</button>`;
  head(s.title + (s.author ? ' – ' + s.author : ''), { back: true, acts: nav + `<a class="btn" href="#/edit/${encodeURIComponent(id)}">Edit</a>`, bar });
  $('#main').innerHTML = `<div id="song"></div>${inSet && i ? '<button class="zone zl" id="zp" aria-label="Previous song"></button>' : ''}${inSet && i < set.items.length - 1 ? '<button class="zone zr" id="zn" aria-label="Next song"></button>' : ''}`;
  const draw = () => {
    $('#key').textContent = (tKey(s.key, n).key || (n ? (n > 0 ? '+' : '') + n : '–'));
    const el = $('#song'), groups = layoutCols(songUnits(s, n), cols);
    el.classList.toggle('multi', cols > 1);
    el.innerHTML = renderCols(groups);
    const cs = getComputedStyle(el);
    if (cols < 2) { if (fit) size = widthFit(el, 10, MAXFS); else el.style.fontSize = size + 'px'; }
    else if (!fit) { el.style.fontSize = size + 'px'; if (el.scrollWidth > el.clientWidth + 1) size = widthFit(el, 10, size); } /* never wider than the screen; A+/A− act on what you see */
    else {
      /* biggest size where the columns also fit the screen height: no scrolling */
      const avail = $('#main').clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - 2;
      const tall = () => Math.max(...[...el.children].map(c => c.offsetHeight));
      let lo = 10, hi = widthFit(el, 10, MAXFS);
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; el.style.fontSize = mid + 'px'; if (tall() <= avail) lo = mid; else hi = mid - 1; }
      size = lo; el.style.fontSize = lo + 'px';
    }
    $('#ft').style.background = fit ? 'var(--accent)' : ''; $('#ft').style.color = fit ? '#fff' : '';
  };
  const tr = d => { n = (n + d + 12) % 12; if (inSet) { set.items[i].t = n; set.dirty = true; setPut(set); queuePush(set.id); } draw(); };
  const setSize = d => { fit = false; size = Math.max(10, Math.min(MAXFS, size + d)); localStorage.setItem('odie.fs', size); localStorage.setItem('odie.fit', '0'); draw(); };
  $('#dn').onclick = () => tr(-1); $('#up').onclick = () => tr(1);
  $('#sm').onclick = () => setSize(-2); $('#lg').onclick = () => setSize(2);
  $('#ft').onclick = () => { fit = !fit; localStorage.setItem('odie.fit', fit ? '1' : '0'); if (!fit) size = +localStorage.getItem('odie.fs') || 18; draw(); };
  if (inSet) { $('#pv').onclick = () => go(i - 1); $('#nx').onclick = () => go(i + 1); }
  const flash = (e, k) => { e.currentTarget.classList.add('hit'); setTimeout(() => go(k), 130); };
  if ($('#zp')) $('#zp').onclick = e => flash(e, i - 1);
  if ($('#zn')) $('#zn').onclick = e => flash(e, i + 1);
  draw(); redraw = draw; keepAwake(true);
}

async function viewSets() {
  keepAwake(false); head('ᾠδή');
  const sets = (await setAll()).sort((a, b) => b.name.localeCompare(a.name));
  $('#main').innerHTML = `<div class="wrap">${tabs('sets')}<div id="list">${sets.map(s => `<a class="li" href="#/set/${encodeURIComponent(s.id)}"><span class="t"><b>${esc(s.name)}</b><small>${s.items.length} song${s.items.length === 1 ? '' : 's'}</small></span>${s.dirty ? '<span class="dot" title="Not yet uploaded"></span>' : ''}</a>`).join('') || '<p class="empty">No sets yet. Tap + to make one.</p>'}</div></div>
    <button class="btn pri fab" id="newset" aria-label="New set">+</button>`;
  $('#newset').onclick = async () => {
    const id = fileId((prompt('Name for the new set (starting with the date keeps them in order), e.g. 2026-12-21 Sunday') || '').trim());
    if (!id) return;
    if (await setGet(id)) { toast('A set with that name already exists'); return; }
    await setPut({ id, name: id, items: [], dirty: true }); queuePush(id);
    location.hash = '#/set/' + encodeURIComponent(id);
  };
}

async function viewSet(id) {
  keepAwake(false);
  const s = await setGet(id);
  if (!s) { location.replace('#/sets'); return; }
  const songs = Object.fromEntries((await dbAll()).map(x => [x.id, x]));
  head(s.name, { back: true });
  const btns = k => `<button data-a="up" data-k="${k}" aria-label="Move up">↑</button><button data-a="dn" data-k="${k}" aria-label="Move down">↓</button><button class="danger" data-a="rm" data-k="${k}" aria-label="Remove">✕</button>`;
  $('#main').innerHTML = `<div class="wrap">${s.items.map((it, k) => { const g = songs[it.song]; return '<div class="li">' + (g
    ? `<a class="t" href="#/song/${encodeURIComponent(it.song)}?set=${encodeURIComponent(id)}&i=${k}"><b>${k + 1}. ${esc(g.title)}</b><small>${esc(g.author)}</small></a><span class="k">${esc(tKey(g.key, it.t || 0).key)}</span>`
    : `<span class="t"><b>${k + 1}. ${esc(it.song)}</b><small>Not in library</small></span>`) + btns(k) + '</div>'; }).join('') || '<p class="empty">Empty set. Add some songs.</p>'}
    <div class="row"><a class="btn pri grow" href="#/set/${encodeURIComponent(id)}/add">Add songs</a><button class="danger" id="del">Delete set</button></div></div>`;
  $('#main').onclick = async e => {
    const b = e.target.closest('button[data-a]'); if (!b) return;
    const k = +b.dataset.k, it = s.items;
    if (b.dataset.a === 'rm') it.splice(k, 1);
    else { const j = b.dataset.a === 'up' ? k - 1 : k + 1; if (j < 0 || j >= it.length) return; [it[k], it[j]] = [it[j], it[k]]; }
    s.dirty = true; await setPut(s); queuePush(id); viewSet(id);
  };
  $('#del').onclick = async () => {
    if (!confirm(`Delete set "${s.name}"${ready() && s.sha ? ' here and on GitHub' : ''}? The songs stay.`)) return;
    try { await dropRemote(s, KIND.sets); } catch (e) { toast('Could not delete on GitHub: ' + e.message, 4000); return; }
    await setDel(id); location.replace('#/sets');
  };
}

async function viewSetAdd(id) {
  keepAwake(false);
  const s = await setGet(id);
  if (!s) { location.replace('#/sets'); return; }
  const songs = (await dbAll()).sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
  head('Add to ' + s.name, { back: true });
  $('#main').innerHTML = '<div class="wrap"><input id="q" type="search" placeholder="Search songs" autocomplete="off"><div id="list"></div></div>';
  const draw = () => {
    const q = $('#q').value.toLowerCase().trim();
    $('#list').innerHTML = songs.filter(g => !q || (g.title + ' ' + g.author).toLowerCase().includes(q))
      .map(g => `<button class="li" data-id="${esc(g.id)}"><span class="t"><b>${esc(g.title)}</b><small>${esc(g.author)}</small></span><span class="k">${esc(g.key)}</span></button>`).join('')
      || '<p class="empty">No songs match.</p>';
  };
  $('#q').oninput = draw; draw();
  $('#list').onclick = async e => {
    const b = e.target.closest('[data-id]'); if (!b) return;
    const cur = await setGet(id); cur.items.push({ song: b.dataset.id, t: 0 }); cur.dirty = true;
    await setPut(cur); queuePush(id); toast(`Added. ${cur.items.length} in set`, 1200);
  };
}

async function viewEdit(id) {
  keepAwake(false);
  const s = id ? await dbGet(id) : { title: '', author: '', key: '', columns: 1, lyrics: '[V1]\n.C       G\n Type lyrics here\n', extra: {} };
  if (!s) { location.replace('#/'); return; }
  head(id ? 'Edit song' : 'New song', { back: true });
  let cols = clampCols(s.columns);
  $('#main').innerHTML = `<div class="wrap">
    <div class="pair"><div style="flex:3"><label class="f" for="t">Title</label><input id="t" value="${esc(s.title)}"></div>
      <div style="flex:2"><label class="f" for="a">Artist</label><input id="a" value="${esc(s.author)}"></div></div>
    <div class="pair"><div style="flex:1"><label class="f" for="k">Key</label><input id="k" value="${esc(s.key)}" style="max-width:8em"></div>
      <div><label class="f" for="cval">Columns</label><div class="step"><button type="button" id="cinc" aria-label="More columns">+</button><output id="cval"></output><button type="button" id="cdec" aria-label="Fewer columns">−</button></div></div></div>
    <label class="f" for="l">Lyrics. Chord lines start with a period, lyric lines with a space, sections like [V1] or [C].</label>
    <textarea id="l" spellcheck="false" autocapitalize="off" wrap="off">${esc(s.lyrics)}</textarea>
    <div class="row"><button type="button" id="brk">Insert column break</button></div>
    <div class="row"><button class="pri grow" id="save">Save</button>${id ? '<button class="danger" id="del">Delete</button>' : ''}</div></div>`;
  const showCols = () => { $('#cval').textContent = cols; $('#cinc').disabled = cols >= 3; $('#cdec').disabled = cols <= 1; };
  $('#cinc').onclick = () => { cols = clampCols(cols + 1); showCols(); };
  $('#cdec').onclick = () => { cols = clampCols(cols - 1); showCols(); };
  showCols();
  $('#brk').onclick = () => {
    const ta = $('#l'), p = ta.selectionStart, at = p ? ta.value.lastIndexOf('\n', p - 1) + 1 : 0;
    ta.focus(); ta.setSelectionRange(at, at);
    if (!document.execCommand('insertText', false, ';col\n')) ta.setRangeText(';col\n', at, at, 'end');
    if (cols < 2) toast('Break added. It takes effect once Columns is 2 or more', 3500);
  };
  $('#save').onclick = async () => {
    const title = $('#t').value.trim();
    if (!fileId(title)) { toast('Give the song a title'); return; }
    const o = { ...s, title, author: $('#a').value.trim(), key: $('#k').value.trim(), columns: cols, lyrics: $('#l').value, dirty: true, updated: Date.now() };
    const renamed = id && fileId(s.title) !== fileId(title);
    if (!id || renamed) {
      o.id = fileId(title); o.sha = undefined;
      if (await dbGet(o.id) && o.id !== id) { toast('A song with that title already exists'); return; }
    }
    await dbPut(o);
    if (renamed) { await dbDel(id); try { await dropRemote(s); } catch (e) { } }
    if (ready()) { try { await pushSong(o); toast('Saved and uploaded'); } catch (e) { toast('Saved here. Upload failed, so use Sync later.', 4000); } }
    else toast('Saved on this device');
    if (id && o.id === id && history.length > 1) history.back(); else location.replace('#/song/' + encodeURIComponent(o.id));
  };
  if (id) $('#del').onclick = async () => {
    if (!confirm(`Delete "${s.title}"${ready() && s.sha ? ' here and on GitHub' : ''}?`)) return;
    try { await dropRemote(s); } catch (e) { toast('Could not delete on GitHub: ' + e.message, 4000); return; }
    await dbDel(id); location.replace('#/');
  };
}

const colorRow = (k, v) => `<div class="crow"><input class="ck" value="${esc(k)}" maxlength="6" autocapitalize="characters" aria-label="Section marker"><input class="cc" type="color" value="${esc(v)}" aria-label="Color"><button data-rm aria-label="Remove">✕</button></div>`;
function viewSettings() {
  keepAwake(false); head('Settings', { back: true });
  const c = cfg();
  $('#main').innerHTML = `<div class="wrap"><details class="gh" id="cl"><summary>Section colors</summary>
    <p class="empty" style="text-align:left;padding:0 0 8px">Match a section by its marker, like <b>V</b> for [V1] and [V2], or <b>C2</b> to color just [C2]. An exact match wins over the letter. These are saved on this device only.</p>
    <div id="crows">${Object.entries(colors()).map(([k, v]) => colorRow(k, v)).join('')}</div>
    <div class="row"><button id="cadd">Add</button><button id="crst">Reset to defaults</button></div></details>
    <details class="gh" ${ready() ? '' : 'open'}><summary>GitHub sync</summary>
    <p class="empty" style="text-align:left;padding:0 0 8px">Songs are stored as OpenSong files in a folder of your repository. The token needs read and write access to <b>Contents</b> for that repository only. It stays on this device.</p>
    <label class="f" for="o">Repository owner</label><input id="o" value="${esc(c.owner)}" autocapitalize="off">
    <label class="f" for="r">Repository name</label><input id="r" value="${esc(c.repo)}" autocapitalize="off">
    <label class="f" for="b">Branch</label><input id="b" value="${esc(c.branch || 'main')}" autocapitalize="off">
    <label class="f" for="p">Base folder (holds songs/ and sets/)</label><input id="p" value="${esc(c.base || 'odie')}" autocapitalize="off">
    <label class="f" for="x">Fine-grained token</label><input id="x" type="password" value="${esc(c.token)}" autocomplete="off">
    <div class="row"><button class="pri grow" id="ok">Save settings</button></div></details>
    <details class="gh"><summary>Repair</summary>
    <p class="empty" style="text-align:left;padding:0 0 8px">Deletes every song and set on this device and downloads a fresh copy from GitHub. Changes that were never uploaded are lost. Settings and colors are kept.</p>
    <div class="row"><button class="danger grow" id="nuke">Reset from GitHub</button></div></details></div>`;
  const saveColors = () => {
    const o = {};
    document.querySelectorAll('.crow').forEach(r => { const k = r.querySelector('.ck').value.trim().toUpperCase(); if (k) o[k] = r.querySelector('.cc').value; });
    localStorage.setItem('odie.colors', JSON.stringify(o));
  };
  $('#cl').addEventListener('input', saveColors);
  $('#cl').addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) { b.closest('.crow').remove(); saveColors(); } });
  $('#cadd').onclick = () => { $('#crows').insertAdjacentHTML('beforeend', colorRow('', '#888888')); $('#crows').lastElementChild.querySelector('.ck').focus(); };
  $('#crst').onclick = () => { localStorage.removeItem('odie.colors'); $('#crows').innerHTML = Object.entries(DEF_COLORS).map(([k, v]) => colorRow(k, v)).join(''); };
  $('#nuke').onclick = resetFromGitHub;
  $('#ok').onclick = () => {
    localStorage.setItem('odie.cfg', JSON.stringify({
      owner: $('#o').value.trim(), repo: $('#r').value.trim(), branch: $('#b').value.trim() || 'main',
      base: $('#p').value.trim().replace(/^\/+|\/+$/g, '') || 'odie', token: $('#x').value.trim()
    }));
    toast('Settings saved'); location.hash = '#/';
  };
}

/* ---------- router, menu, import ---------- */
function route() {
  const [p, qs] = location.hash.slice(2).split('?'), [v, id, sub] = p.split('/'), d = id && decodeURIComponent(id);
  $('#main').onclick = null; redraw = null;
  if (v === 'song') viewSong(d, new URLSearchParams(qs || ''));
  else if (v === 'edit') viewEdit(d); else if (v === 'new') viewEdit();
  else if (v === 'sets') viewSets(); else if (v === 'set') (sub === 'add' ? viewSetAdd(d) : viewSet(d));
  else if (v === 'settings') viewSettings(); else viewList();
  $('#main').scrollTop = 0;
}
window.addEventListener('hashchange', () => { $('#menu').close(); route(); });
$('#back').onclick = () => history.length > 1 ? history.back() : (location.hash = '#/');
$('#mbtn').onclick = () => $('#menu').showModal();
$('#menu').addEventListener('click', e => { if (e.target === $('#menu')) $('#menu').close(); });
$('#sync').onclick = () => { $('#menu').close(); sync(); };
$('#imp').onchange = async e => {
  $('#menu').close(); let ok = 0, bad = 0;
  for (const f of e.target.files) {
    try {
      const o = parseSong(await f.text());
      await dbPut({ ...o, id: f.name, dirty: true, updated: Date.now() }); ok++;
    } catch (err) { bad++; }
  }
  e.target.value = '';
  toast(`Imported ${ok} song${ok === 1 ? '' : 's'}` + (bad ? `, skipped ${bad} that weren’t OpenSong files` : '') + (ok && ready() ? '. Use Sync to upload.' : ''), 4500);
  route();
};
$('#stamp').textContent = 'Build ' + self.BUILD;
$('#stamp').onclick = async () => {
  $('#stamp').textContent = 'Reloading…';
  try {
    for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    for (const k of await caches.keys()) await caches.delete(k);
    await Promise.all(SHELL.map(u => fetch(u, { cache: 'reload' }).catch(() => { })));
  } finally { location.reload(); }
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
navigator.storage?.persist?.();
document.addEventListener('visibilitychange', () => { if (!document.hidden && location.hash.startsWith('#/song/')) keepAwake(true); });
route();