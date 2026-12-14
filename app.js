'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'version.js', 'manifest.json'];

/* ---------- storage ---------- */
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open('odie', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('songs', { keyPath: 'id' });
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
const tx = async (mode, f) => {
  const db = await dbp;
  return new Promise((res, rej) => {
    const t = db.transaction('songs', mode), r = f(t.objectStore('songs'));
    t.oncomplete = () => res(r.result); t.onerror = () => rej(t.error);
  });
};
const dbAll = () => tx('readonly', s => s.getAll());
const dbGet = id => tx('readonly', s => s.get(id));
const dbPut = o => tx('readwrite', s => s.put(o));
const dbDel = id => tx('readwrite', s => s.delete(id));
const cfg = () => JSON.parse(localStorage.getItem('odie.cfg') || '{}');
const ready = () => { const c = cfg(); return c.owner && c.repo && c.token; };

/* ---------- OpenSong XML ---------- */
function parseSong(xml) {
  const d = new DOMParser().parseFromString(xml, 'text/xml');
  const root = d.documentElement;
  if (d.querySelector('parsererror') || root.nodeName !== 'song') throw new Error('Not an OpenSong file');
  const o = { title: '', author: '', key: '', lyrics: '', extra: {} };
  for (const c of root.children) {
    if (c.nodeName in o && c.nodeName !== 'extra') o[c.nodeName] = c.textContent;
    else o.extra[c.nodeName] = new XMLSerializer().serializeToString(c);
  }
  return o;
}
const toXml = s => `<?xml version="1.0" encoding="UTF-8"?>
<song>
  <title>${esc(s.title)}</title>
  <author>${esc(s.author)}</author>
  <key>${esc(s.key)}</key>
${Object.values(s.extra || {}).map(v => '  ' + v + '\n').join('')}  <lyrics>${esc(s.lyrics)}</lyrics>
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
function renderSong(s, n) {
  const { flat } = tKey(s.key, n);
  const secName = t => { const m = t.match(/^([VCBPT])(\d*)$/i); return m ? `${SEC[m[1].toUpperCase()]} ${m[2]}`.trim() : t; };
  return (s.lyrics || '').split('\n').map(raw => {
    const l = raw.replace(/\r$/, '');
    if (/^\[.*\]/.test(l)) return `<div class="sec">${esc(secName(l.replace(/[\[\]]/g, '')))}</div>`;
    if (l[0] === '.') return `<div class="ch">${esc(n ? tLine(l.slice(1), n, flat) : l.slice(1))}</div>`;
    if (l[0] === ';') return `<div class="cm">${esc(l.slice(1))}</div>`;
    if (l[0] === ' ') return `<div class="ly">${esc(l.slice(1).replace(/_/g, ' '))}</div>`;
    return `<div class="ly">${esc(l)}</div>`;
  }).join('');
}

/* ---------- GitHub ---------- */
const b64 = s => btoa(unescape(encodeURIComponent(s)));
function gh(method, path, body, raw) {
  const c = cfg(), branch = c.branch || 'main';
  const url = `https://api.github.com/repos/${c.owner}/${c.repo}/contents/${path}` + (method === 'GET' ? `?ref=${encodeURIComponent(branch)}` : '');
  return fetch(url, {
    method,
    headers: { Authorization: 'Bearer ' + c.token, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' },
    body: body && JSON.stringify({ ...body, branch })
  });
}
const spath = id => `${cfg().path || 'songs'}/${encodeURIComponent(id)}`;
async function remoteSha(id) {
  const r = await gh('GET', spath(id));
  return r.ok ? (await r.json()).sha : undefined;
}
async function pushSong(s) {
  const send = sha => gh('PUT', spath(s.id), { message: 'Update ' + s.title, content: b64(toXml(s)), sha });
  let r = await send(s.sha);
  if (r.status === 409 || r.status === 422) r = await send(await remoteSha(s.id));
  if (!r.ok) throw new Error('GitHub ' + r.status);
  s.sha = (await r.json()).content.sha; s.dirty = false;
  await dbPut(s);
}
async function dropRemote(s) {
  if (!ready() || !s.sha) return;
  const r = await gh('DELETE', spath(s.id), { message: 'Delete ' + s.title, sha: s.sha });
  if (!r.ok && r.status !== 404) throw new Error('GitHub ' + r.status);
}
async function sync() {
  if (!ready()) { toast('Add your GitHub details in Settings first'); location.hash = '#/settings'; return; }
  try {
    const dirty = (await dbAll()).filter(s => s.dirty);
    for (let i = 0; i < dirty.length; i++) { toast(`Uploading ${i + 1} of ${dirty.length}…`, 60000); await pushSong(dirty[i]); }
    const r = await gh('GET', cfg().path || 'songs');
    if (r.status === 404) { toast('Synced (no songs on GitHub yet)'); return route(); }
    if (!r.ok) throw new Error('GitHub ' + r.status);
    const files = (await r.json()).filter(f => f.type === 'file');
    let got = 0;
    for (let i = 0; i < files.length; i++) {
      const f = files[i], local = await dbGet(f.name);
      if (local && (local.dirty || local.sha === f.sha)) continue;
      toast(`Downloading ${i + 1} of ${files.length}…`, 60000);
      try {
        const o = parseSong(await (await gh('GET', spath(f.name), null, true)).text());
        await dbPut({ ...o, id: f.name, sha: f.sha, dirty: false, updated: Date.now() }); got++;
      } catch (e) { /* skip non-song files */ }
    }
    toast(`Synced: ${dirty.length} uploaded, ${got} downloaded`);
  } catch (e) { toast('Sync failed: ' + e.message + '. Check Settings and your connection.', 5000); }
  route();
}

/* ---------- UI helpers ---------- */
let tt;
function toast(msg, ms = 2500) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), ms); }
function head(title, { back = false, acts = '' } = {}) {
  $('#ttl').textContent = title; $('#back').hidden = !back; $('#acts').innerHTML = acts; document.title = title + ' · Odie';
}
let wake;
async function keepAwake(on) {
  try { if (on) wake = await navigator.wakeLock?.request('screen'); else { await wake?.release(); wake = null; } } catch (e) { }
}
const mono = document.createElement('canvas').getContext('2d');
function fitSize(lines, width) {
  mono.font = '100px ' + getComputedStyle(document.documentElement).getPropertyValue('--mono');
  const cw = mono.measureText('0').width / 100, longest = Math.max(10, ...lines.map(l => l.length));
  return Math.max(10, Math.min(40, Math.floor(width / (longest * cw))));
}

/* ---------- views ---------- */
async function viewList() {
  keepAwake(false); head('Odie');
  const songs = (await dbAll()).sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
  $('#main').innerHTML = `<div class="wrap"><input id="q" type="search" placeholder="Search ${songs.length} songs" autocomplete="off"><div id="list"></div>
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

async function viewSong(id) {
  const s = await dbGet(id);
  if (!s) { location.hash = '#/'; return; }
  let n = 0, size = +localStorage.getItem('odie.fs') || 18, fit = localStorage.getItem('odie.fit') === '1';
  head(s.title + (s.author ? ' – ' + s.author : ''), { back: true, acts: `<a class="btn" href="#/edit/${encodeURIComponent(id)}">Edit</a>` });
  $('#main').innerHTML = `<div class="bar">
      <button id="dn" aria-label="Transpose down">♭</button><span class="key" id="key"></span><button id="up" aria-label="Transpose up">♯</button>
      <span class="sp"></span>
      <button id="sm" aria-label="Smaller text">A−</button><button id="lg" aria-label="Larger text">A+</button><button id="ft">Fit</button></div>
    <div id="song"></div>`;
  const draw = () => {
    $('#key').textContent = (tKey(s.key, n).key || (n ? (n > 0 ? '+' : '') + n : '–'));
    $('#song').innerHTML = renderSong(s, n);
    if (fit) size = fitSize((s.lyrics || '').split('\n').map(l => l.slice(1)), $('#song').clientWidth - 32);
    $('#song').style.fontSize = size + 'px';
    $('#ft').style.background = fit ? 'var(--accent)' : ''; $('#ft').style.color = fit ? '#fff' : '';
  };
  const setSize = d => { fit = false; size = Math.max(10, Math.min(48, size + d)); localStorage.setItem('odie.fs', size); localStorage.setItem('odie.fit', '0'); draw(); };
  $('#dn').onclick = () => { n = (n + 11) % 12; draw(); };
  $('#up').onclick = () => { n = (n + 1) % 12; draw(); };
  $('#sm').onclick = () => setSize(-2); $('#lg').onclick = () => setSize(2);
  $('#ft').onclick = () => { fit = !fit; localStorage.setItem('odie.fit', fit ? '1' : '0'); if (!fit) size = +localStorage.getItem('odie.fs') || 18; draw(); };
  draw(); keepAwake(true);
}

async function viewEdit(id) {
  keepAwake(false);
  const s = id ? await dbGet(id) : { title: '', author: '', key: '', lyrics: '[V1]\n.C       G\n Type lyrics here\n', extra: {} };
  if (!s) { location.hash = '#/'; return; }
  head(id ? 'Edit song' : 'New song', { back: true });
  $('#main').innerHTML = `<div class="wrap">
    <label class="f" for="t">Title</label><input id="t" value="${esc(s.title)}">
    <label class="f" for="a">Artist / composer</label><input id="a" value="${esc(s.author)}">
    <label class="f" for="k">Key</label><input id="k" value="${esc(s.key)}" style="max-width:8em">
    <label class="f" for="l">Lyrics. Chord lines start with a period, lyric lines with a space, sections like [V1] or [C].</label>
    <textarea id="l" spellcheck="false" autocapitalize="off" wrap="off">${esc(s.lyrics)}</textarea>
    <div class="row"><button class="pri grow" id="save">Save</button>${id ? '<button class="danger" id="del">Delete</button>' : ''}</div></div>`;
  $('#save').onclick = async () => {
    const title = $('#t').value.trim();
    if (!fileId(title)) { toast('Give the song a title'); return; }
    const o = { ...s, title, author: $('#a').value.trim(), key: $('#k').value.trim(), lyrics: $('#l').value, dirty: true, updated: Date.now() };
    const renamed = id && fileId(s.title) !== fileId(title);
    if (!id || renamed) {
      o.id = fileId(title); o.sha = undefined;
      if (await dbGet(o.id) && o.id !== id) { toast('A song with that title already exists'); return; }
    }
    await dbPut(o);
    if (renamed) { await dbDel(id); try { await dropRemote(s); } catch (e) { } }
    if (ready()) { try { await pushSong(o); toast('Saved and uploaded'); } catch (e) { toast('Saved here. Upload failed, so use Sync later.', 4000); } }
    else toast('Saved on this device');
    location.hash = '#/song/' + encodeURIComponent(o.id);
  };
  if (id) $('#del').onclick = async () => {
    if (!confirm(`Delete "${s.title}"${ready() && s.sha ? ' here and on GitHub' : ''}?`)) return;
    try { await dropRemote(s); } catch (e) { toast('Could not delete on GitHub: ' + e.message, 4000); return; }
    await dbDel(id); location.hash = '#/';
  };
}

function viewSettings() {
  keepAwake(false); head('Settings', { back: true });
  const c = cfg();
  $('#main').innerHTML = `<div class="wrap">
    <p class="empty" style="text-align:left;padding:0 0 8px">Songs are stored as OpenSong files in a folder of your repository. The token needs read and write access to <b>Contents</b> for that repository only. It stays on this device.</p>
    <label class="f" for="o">Repository owner</label><input id="o" value="${esc(c.owner)}" autocapitalize="off">
    <label class="f" for="r">Repository name</label><input id="r" value="${esc(c.repo)}" autocapitalize="off">
    <label class="f" for="b">Branch</label><input id="b" value="${esc(c.branch || 'main')}" autocapitalize="off">
    <label class="f" for="p">Songs folder</label><input id="p" value="${esc(c.path || 'songs')}" autocapitalize="off">
    <label class="f" for="x">Fine-grained token</label><input id="x" type="password" value="${esc(c.token)}" autocomplete="off">
    <div class="row"><button class="pri grow" id="ok">Save settings</button></div></div>`;
  $('#ok').onclick = () => {
    localStorage.setItem('odie.cfg', JSON.stringify({
      owner: $('#o').value.trim(), repo: $('#r').value.trim(), branch: $('#b').value.trim() || 'main',
      path: $('#p').value.trim().replace(/^\/+|\/+$/g, '') || 'songs', token: $('#x').value.trim()
    }));
    toast('Settings saved'); location.hash = '#/';
  };
}

/* ---------- router, menu, import ---------- */
function route() {
  const [, v, id] = location.hash.split('/'), d = id && decodeURIComponent(id);
  if (v === 'song') viewSong(d); else if (v === 'edit') viewEdit(d); else if (v === 'new') viewEdit();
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