'use strict';
/* ===== helpers ===== */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = s => { if (!isFinite(s)) return '0:00'; s = Math.max(0, Math.floor(s)); const h = Math.floor(s/3600), m = Math.floor(s%3600/60), x = s%60; return (h ? h+':'+String(m).padStart(2,'0') : m)+':'+String(x).padStart(2,'0'); };
const fmtLen = s => { if (!s) return ''; const h = Math.floor(s/3600), m = Math.round(s%3600/60); return h ? `${h} שע׳ ${m} דק׳` : `${m} דק׳`; };
const ls = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
const I = { play:'<svg class="f" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>', pause:'<svg class="f" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>', down:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v10m-4-3.5 4 4 4-4M5 19h14"/></svg>', dlok:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v9m-4-3.5 4 4 4-4M5 17v2.5h14V17"/></svg>', played:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>', check:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>', playedc:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.3 2.4 2.4 4.6-4.6"/></svg>', unplayed:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/></svg>', chev:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>', back:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>', prev:'<svg class="f" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/></svg>', next:'<svg class="f" viewBox="0 0 24 24" aria-hidden="true"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg>', rew:'<svg class="f" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5V1L7 6l5 5V7a6 6 0 11-6 6H4a8 8 0 108-8z"/></svg>', fwd:'<svg class="f" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5V1l5 5-5 5V7a6 6 0 106 6h2a8 8 0 11-8-8z"/></svg>', tr:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4zM8 9h8M8 12.5h5"/></svg>', trash:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7"/></svg>', list:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h11M4 12h11M4 17h6M18 14v6m-3-3h6"/></svg>', up:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>', dn:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>', x:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>' };

/* ===== state ===== */
let catalog = null, byId = new Map(), showOf = new Map(), seriesOf = new Map();
let pos = ls.get('pos', {});            // id -> {t, d, u, done}
let queue = [], qi = -1, cur = null;    // queue of episode ids
let settings = Object.assign({ rate: 1, back: 15, fwd: 30, autoplay: true }, ls.get('settings', {}));
const audio = $('#audio');
const savePos = () => ls.set('pos', pos);
const saveSet = () => ls.set('settings', settings);

/* ===== IndexedDB: downloads ===== */
const DB = { db: null,
  open() { return this.db ||= new Promise((res, rej) => { const r = indexedDB.open('podcasts', 1); r.onupgradeneeded = () => { r.result.createObjectStore('meta', { keyPath: 'id' }); r.result.createObjectStore('blobs'); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  async tx(store, mode, fn) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction(store, mode); const out = fn(t); t.oncomplete = () => res(out && 'result' in out ? out.result : out); t.onerror = () => rej(t.error); }); },
  getMeta(id) { return this.tx('meta', 'readonly', t => t.objectStore('meta').get(id)); },
  allMeta() { return this.tx('meta', 'readonly', t => t.objectStore('meta').getAll()); },
  putMeta(m) { return this.tx('meta', 'readwrite', t => t.objectStore('meta').put(m)); },
  getBlob(id) { return this.tx('blobs', 'readonly', t => t.objectStore('blobs').get(id)); },
  putBlob(id, b) { return this.tx('blobs', 'readwrite', t => t.objectStore('blobs').put(b, id)); },
  async del(id) { await this.tx('meta', 'readwrite', t => t.objectStore('meta').delete(id)); await this.tx('blobs', 'readwrite', t => t.objectStore('blobs').delete(id)); }
};
let dlMeta = new Map(), dlActive = new Map(); // id -> meta ; id -> {pct, ctrl}
async function loadDl() { try { dlMeta = new Map((await DB.allMeta()).map(m => [m.id, m])); } catch { dlMeta = new Map(); } }

const DAY = 864e5;
async function cleanupDownloads() { // delete downloads one day after the user finished listening
  const now = Date.now(); let n = 0;
  for (const m of [...dlMeta.values()]) if (m.finishedAt && now - m.finishedAt >= DAY && cur?.id !== m.id) { await DB.del(m.id); dlMeta.delete(m.id); n++; }
  if (n) { toast(`נמחקו ${n} פרקים שהסתיימו לפני יותר מיממה`); route(); }
}
async function download(id) {
  const e = byId.get(id); if (!e || dlMeta.has(id) || dlActive.has(id)) return;
  const ctrl = new AbortController(); dlActive.set(id, { pct: 0, ctrl }); refreshRows();
  try {
    const r = await fetch(audioUrl(e), { signal: ctrl.signal }); if (!r.ok) throw new Error(r.status);
    const total = +r.headers.get('content-length') || 0, parts = []; let got = 0;
    const rd = r.body.getReader();
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; dlActive.get(id).pct = total ? got / total : 0; if (Math.random() < .1) refreshRows(); }
    const blob = new Blob(parts, { type: r.headers.get('content-type') || 'audio/mpeg' });
    await DB.putBlob(id, blob);
    const m = { id, at: Date.now(), size: blob.size, finishedAt: pos[id]?.done ? Date.now() : null };
    await DB.putMeta(m); dlMeta.set(id, m); toast('ההורדה הסתיימה: ' + e.title);
  } catch (err) { if (err.name !== 'AbortError') toast('ההורדה נכשלה'); }
  dlActive.delete(id); refreshRows();
  try { navigator.storage?.persist?.(); } catch {}
}
async function removeDownload(id) { dlActive.get(id)?.ctrl.abort(); await DB.del(id); dlMeta.delete(id); refreshRows(); if (location.hash === '#/downloads') route(); }
const audioUrl = e => e.audio || `audio/${encodeURIComponent(e.id)}`;   // direct link to the publisher's mp3 (no server needed)

/* ===== catalog ===== */
async function loadCatalog() {
  try { const r = await fetch('data/catalog.json'); catalog = await r.json(); ls.set('cat', 0); }
  catch { catalog = { shows: [] }; }
  const d = catalog.shows.find(s => s.id === 'dalyot');
  if (d) {
    try { const r = await fetch('data/dalyot-clips.json'); if (r.ok) d.clips = await r.json(); }
    catch { /* full programs still available */ }
  }
  for (const s of catalog.shows) {
    const add = (e, ser) => { byId.set(e.id, e); showOf.set(e.id, s); if (ser && (!seriesOf.has(e.id) || seriesOf.get(e.id).id === '_new')) seriesOf.set(e.id, ser); e.cover ??= (s.kind === 'series' && e.yt) ? `https://i.ytimg.com/vi/${e.yt}/mqdefault.jpg` : s.cover; };
    if (s.kind === 'series') s.series.forEach(se => se.episodes.forEach(e => add(e, se))); else s.episodes.forEach(e => add(e));
    s.clips?.forEach(e => add(e));
  }
}
const epsOf = s => s.kind === 'series' ? s.series.flatMap(x => x.episodes) : s.episodes;

/* ===== router / views ===== */
const view = $('#view');
const parts = () => location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
async function route() {
  const [p, a, b] = parts(); const t = p || 'home';
  exitSel(); selPl = null; closeAdd();
  document.querySelectorAll('#nav a').forEach(x => x.classList.toggle('on', x.dataset.t === (t === 'show' || t === 'series' ? 'library' : t === 'playlist' ? 'playlists' : t)));
  ({ home, search, library, playlists, playlist, downloads, show, series }[t] || home)(a, b);
  view.scrollTop = 0;
}
addEventListener('hashchange', route);

/* ===== selection, played state, playlists ===== */
let pls = ls.get('playlists', []);
const savePls = () => ls.set('playlists', pls);
const plById = id => pls.find(p => p.id === id);
const newId = () => 'pl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
let sel = { on: false, ids: new Set(), scope: [] }, selPl = null, pageList = [];
function enterSel(id) { sel.on = true; if (id) sel.ids.add(id); refreshRows(); renderSel(); }
function exitSel() { if (!sel.on) return; sel.on = false; sel.ids = new Set(); renderSel(); refreshRows(); }
function toggleSel(id) { sel.ids.has(id) ? sel.ids.delete(id) : sel.ids.add(id); refreshRows(); renderSel(); }
function renderSel() {
  const bar = $('#selbar'); document.body.classList.toggle('selecting', sel.on);
  if (!sel.on) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
  const n = sel.ids.size, d = n ? '' : 'disabled', all = n && n === sel.scope.length;
  bar.classList.remove('hidden');
  bar.innerHTML = `<div class="selhead"><button class="ib" data-sx aria-label="ביטול בחירה">${I.x}</button><b>${n ? `נבחרו ${n}` : 'בחרו פרקים'}</b><button class="tx" data-sall>${all ? 'נקה בחירה' : 'בחר הכול'}</button></div>
  <div class="selacts">
    <button data-sa="played" ${d}>${I.playedc}<span>סמן כהושמע</span></button>
    <button data-sa="unplayed" ${d}>${I.unplayed}<span>סמן כלא הושמע</span></button>
    <button data-sa="addpl" ${d}>${I.list}<span>הוסף לפלייליסט</span></button>
    <button data-sa="dl" ${d}>${I.down}<span>הורד</span></button>
    ${selPl ? `<button data-sa="up" ${d}>${I.up}<span>הזז למעלה</span></button><button data-sa="dn" ${d}>${I.dn}<span>הזז למטה</span></button><button data-sa="rm" ${d}>${I.trash}<span>הסר מהפלייליסט</span></button>` : ''}
  </div>`;
}
$('#selbar').addEventListener('click', ev => {
  if (ev.target.closest('[data-sx]')) return exitSel();
  if (ev.target.closest('[data-sall]')) { sel.ids = (sel.ids.size === sel.scope.length) ? new Set() : new Set(sel.scope); refreshRows(); return renderSel(); }
  const a = ev.target.closest('[data-sa]')?.dataset.sa; if (!a || !sel.ids.size) return;
  const ids = [...sel.ids];
  if (a === 'played' || a === 'unplayed') { exitSel(); setPlayed(ids, a === 'played'); }
  else if (a === 'addpl') openAdd(ids);
  else if (a === 'dl') { exitSel(); (async () => { for (const id of ids) await download(id); })(); toast(`מוריד ${ids.length} פרקים`); }
  else if (a === 'up' || a === 'dn') plMove(a === 'up' ? -1 : 1);
  else if (a === 'rm') plRemove(ids);
});
document.addEventListener('click', ev => { if (ev.target.closest('[data-selmode]')) { sel.scope = pageList.map(e => e.id); enterSel(); } });

function setPlayed(ids, played) {
  const prev = ids.map(id => [id, pos[id] ? { ...pos[id] } : null]);
  for (const id of ids) {
    if (played) { const p = pos[id] ||= {}; p.d = p.d || byId.get(id)?.duration || 0; p.t = p.d; p.done = true; p.u = Date.now(); }
    else delete pos[id];
  }
  savePos(); refreshRows();
  toast(played ? `${ids.length} פרקים סומנו כהושמעו` : `${ids.length} פרקים סומנו כלא הושמעו`, () => { prev.forEach(([id, v]) => v ? pos[id] = v : delete pos[id]); savePos(); refreshRows(); });
}

function openAdd(ids) {
  const sh = $('#addsheet'); sh.classList.remove('hidden');
  sh.innerHTML = `<h3>הוספה לפלייליסט</h3>${pls.map(p => `<button class="opt" data-pl="${p.id}"><span>${esc(p.name)}</span><span class="mu sm">${p.items.length} פרקים</span></button>`).join('')}
    <form class="inline" id="addnew" style="margin-top:16px"><input id="addname" placeholder="שם לפלייליסט חדש" aria-label="שם לפלייליסט חדש" maxlength="60" enterkeyhint="done"><button class="btn primary" type="submit">צור והוסף</button></form>
    <button class="btn" data-addx>סגור</button>`;
  sh.onclick = ev => { if (ev.target.closest('[data-addx]')) return closeAdd(); const o = ev.target.closest('[data-pl]'); if (o) addTo(o.dataset.pl, ids); };
  $('#addnew').onsubmit = ev => { ev.preventDefault(); const n = $('#addname').value.trim(); if (!n) return $('#addname').focus(); const p = { id: newId(), name: n, items: [], created: Date.now() }; pls.unshift(p); savePls(); addTo(p.id, ids); };
}
function closeAdd() { const sh = $('#addsheet'); sh.classList.add('hidden'); sh.innerHTML = ''; }
function addTo(plid, ids) {
  const p = plById(plid), added = ids.filter(id => !p.items.includes(id));
  p.items.push(...added); savePls(); closeAdd(); exitSel();
  toast(added.length ? `נוספו ${added.length} פרקים אל "${p.name}"` : `הפרקים כבר ב"${p.name}"`, added.length ? () => { p.items = p.items.filter(x => !added.includes(x)); savePls(); if (selPl) playlist(selPl); } : null);
}
function plMove(dir) {
  const p = plById(selPl), S = sel.ids, a = p.items;
  if (dir < 0) { for (let i = 1; i < a.length; i++) if (S.has(a[i]) && !S.has(a[i - 1])) [a[i - 1], a[i]] = [a[i], a[i - 1]]; }
  else { for (let i = a.length - 2; i >= 0; i--) if (S.has(a[i]) && !S.has(a[i + 1])) [a[i + 1], a[i]] = [a[i], a[i + 1]]; }
  savePls(); const keep = new Set(S); playlist(selPl); sel.ids = keep; enterSel();
}
function plRemove(ids) {
  const p = plById(selPl), before = [...p.items]; p.items = p.items.filter(x => !ids.includes(x)); savePls(); exitSel(); playlist(selPl);
  toast(`${ids.length} פרקים הוסרו מהפלייליסט`, () => { p.items = before; savePls(); playlist(selPl); });
}

/* ===== rows ===== */
function rowHtml(e, o = {}) {
  const ps = pos[e.id], dm = dlMeta.get(e.id), da = dlActive.get(e.id);
  const pct = ps?.d ? Math.min(1, ps.t / ps.d) : 0, part = !ps?.done && pct > .02, picked = sel.ids.has(e.id);
  const meta = [o.showName && showOf.get(e.id)?.title, e.date, fmtLen(e.duration || ps?.d), part ? `נשארו ${fmtLen(ps.d - ps.t)}` : ''].filter(Boolean).map(x => `<span>${esc(x)}</span>`).join('');
  const states = (ps?.done ? `<span role="img" aria-label="הושמע" title="הושמע">${I.played}</span>` : '') + (dm ? `<span class="dlok" role="img" aria-label="הורד למכשיר" title="הורד למכשיר">${I.dlok}</span>` : '') + (da ? `<span class="pct">${Math.round(da.pct * 100)}%</span>` : '');
  return `<div class="row ${ps?.done ? 'played' : ''} ${cur?.id === e.id ? 'cur' : ''} ${picked ? 'picked' : ''}" data-e="${esc(e.id)}" data-o="${o.thumb ? 't' : ''}${o.showName ? 's' : ''}">
    ${sel.on ? `<span class="chk ${picked ? 'on' : ''}" aria-hidden="true">${I.check}</span>` : ''}
    ${o.thumb ? `<img class="thumb" loading="lazy" src="${esc(e.cover)}" alt="" width="56" height="56">` : ''}
    <button class="meta" data-play="${esc(e.id)}" ${sel.on ? `role="checkbox" aria-checked="${picked}"` : ''}><b>${esc(e.title)}</b><span class="sub">${meta}</span>${part ? `<div class="prog"><i style="width:${pct * 100}%"></i></div>` : ''}</button>
    <span class="states">${states}</span>
    ${sel.on ? '' : `<span class="acts"><button class="ib" data-tr="${esc(e.id)}" aria-label="תמלול">${I.tr}</button><button class="ib dl ${dm ? 'done' : ''}" data-dl="${esc(e.id)}" aria-label="${dm ? 'הסר הורדה' : da ? 'בטל הורדה' : 'הורד'}">${dm ? I.trash : da ? I.x : I.down}</button></span>`}
  </div>`;
}
function bindRows(root, list) {
  const scope = list.map(e => e.id); let timer = null, long = false;
  root.addEventListener('pointerdown', ev => { const m = ev.target.closest('.meta[data-play]'); if (!m || sel.on) return; long = false; timer = setTimeout(() => { long = true; sel.scope = scope; enterSel(m.dataset.play); try { navigator.vibrate?.(15); } catch {} }, 500); });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) root.addEventListener(t, () => clearTimeout(timer));
  root.addEventListener('contextmenu', ev => { if (ev.target.closest('.row')) ev.preventDefault(); });
  root.addEventListener('click', ev => {
    if (long) { long = false; ev.preventDefault(); return; }
    const row = ev.target.closest('[data-e]');
    if (sel.on) { if (row) { sel.scope = scope; toggleSel(row.dataset.e); } return; }
    const p = ev.target.closest('[data-play]'), d = ev.target.closest('[data-dl]'), tr = ev.target.closest('[data-tr]');
    if (tr) { playList(list, tr.dataset.tr); wantTr = true; openPlayer(); }
    else if (p) playList(list, p.dataset.play);
    else if (d) { const id = d.dataset.dl; if (dlMeta.has(id)) { if (confirm('להסיר את ההורדה מהמכשיר?')) removeDownload(id); } else if (dlActive.has(id)) removeDownload(id); else download(id); }
  });
}
function refreshRows() { document.querySelectorAll('[data-e]').forEach(r => { const e = byId.get(r.dataset.e); if (!e) return; const o = r.dataset.o || ''; r.outerHTML = rowHtml(e, { thumb: o.includes('t'), showName: o.includes('s') }); }); }

/* ===== home, library, playlists ===== */
const offlineBanner = () => navigator.onLine ? '' : '<div class="banner">אין חיבור לאינטרנט. אפשר להאזין לפרקים שהורדו, בלשונית הורדות.</div>';
const showCard = s => `<a class="card" href="#/show/${encodeURIComponent(s.id)}"><img loading="lazy" src="${esc(s.cover)}" alt="" width="148" height="148"><b>${esc(s.title)}</b><span class="mu sm">${esc(s.subtitle || '')}</span></a>`;
const latestList = () => catalog.shows.filter(s => s.kind === 'flat').flatMap(s => s.episodes.slice(0, 5));
function home() {
  const recent = Object.entries(pos).filter(([id, p]) => byId.has(id) && !p.done && p.t > 5).sort((a, b) => b[1].u - a[1].u).slice(0, 8).map(x => byId.get(x[0]));
  const first = recent[0], rest = recent.slice(1), lat = latestList(); pageList = [...recent, ...lat];
  const ps = first && pos[first.id];
  view.innerHTML = `${offlineBanner()}<h1>בית</h1>
    ${first ? `<h2 style="margin-top:0">המשך האזנה</h2><div class="resume"><img src="${esc(first.cover)}" alt="" width="88" height="88"><div class="t"><b>${esc(first.title)}</b><div class="mu sm" style="margin-top:4px">נשארו ${fmtLen(ps.d - ps.t)}</div><div class="prog"><i style="width:${Math.min(100, ps.t / ps.d * 100)}%"></i></div></div><button class="playbtn" id="resume" aria-label="המשך האזנה: ${esc(first.title)}">${I.play}</button></div>` : ''}
    ${rest.length ? `<div class="list" id="rec">${rest.map(e => rowHtml(e, { thumb: 1, showName: 1 })).join('')}</div>` : ''}
    ${lat.length ? `<h2>חדש</h2><div class="list" id="lat">${lat.map(e => rowHtml(e, { thumb: 1, showName: 1 })).join('')}</div>` : ''}
    <h2>ההסכתים</h2><div class="grid">${catalog.shows.map(showCard).join('')}</div>`;
  $('#resume')?.addEventListener('click', () => playList(recent, first.id));
  rest.length && bindRows($('#rec'), recent); lat.length && bindRows($('#lat'), lat);
}
function library() { view.innerHTML = `<h1>הספרייה</h1><div class="grid">${catalog.shows.map(showCard).join('')}</div>`; }
const plLen = p => fmtLen(p.items.reduce((a, id) => a + (byId.get(id)?.duration || pos[id]?.d || 0), 0));
function playlists() {
  view.innerHTML = `<h1>פלייליסטים</h1>
    <form class="inline" id="newpl"><input id="plname" placeholder="שם פלייליסט חדש" aria-label="שם פלייליסט חדש" maxlength="60" enterkeyhint="done"><button class="btn primary" type="submit">צור פלייליסט</button></form>
    ${pls.length ? `<div class="list">${pls.map(p => `<a class="row" href="#/playlist/${p.id}"><div class="meta"><b>${esc(p.name)}</b><span class="sub"><span>${p.items.length} פרקים</span>${plLen(p) ? `<span>${plLen(p)}</span>` : ''}</span></div></a>`).join('')}</div>` : '<div class="empty">אין פלייליסטים עדיין. לחיצה ארוכה על פרק בכל רשימה מתחילה בחירה, ומשם אפשר להוסיף את הפרקים לפלייליסט.</div>'}`;
  $('#newpl').onsubmit = ev => { ev.preventDefault(); const n = $('#plname').value.trim(); if (!n) return $('#plname').focus(); const p = { id: newId(), name: n, items: [], created: Date.now() }; pls.unshift(p); savePls(); location.hash = '#/playlist/' + p.id; };
}
function playlist(id) {
  const p = plById(id); if (!p) { location.hash = '#/playlists'; return; }
  selPl = id; const list = p.items.map(i => byId.get(i)).filter(Boolean); pageList = list; sel.scope = list.map(e => e.id);
  view.innerHTML = `<a class="back" href="#/playlists" aria-label="חזרה לפלייליסטים">${I.back}</a>
    <h1 style="margin-bottom:4px">${esc(p.name)}</h1><div class="mu">${list.length} פרקים${plLen(p) ? `, ${plLen(p)}` : ''}</div>
    <div class="toolbar">${list.length ? `<button class="playbtn" id="pl" aria-label="נגן את הפלייליסט">${I.play}</button>` : ''}${list.length ? '<button class="btn" data-selmode>בחירה</button>' : ''}<button class="btn" id="plren">שנה שם</button><button class="btn danger" id="pldel">מחק</button></div>
    <form class="inline hidden" id="renf"><input id="rennm" value="${esc(p.name)}" aria-label="שם הפלייליסט" maxlength="60"><button class="btn primary" type="submit">שמור שם</button></form>
    ${list.length ? `<div class="list" id="list">${list.map(e => rowHtml(e, { thumb: 1, showName: 1 })).join('')}</div>` : '<div class="empty">הפלייליסט ריק. בחרו פרקים ברשימות והוסיפו אותם לכאן.</div>'}`;
  list.length && bindRows($('#list'), list);
  $('#pl')?.addEventListener('click', () => playList(list, (list.find(e => !pos[e.id]?.done) || list[0]).id));
  $('#plren').onclick = () => { $('#renf').classList.toggle('hidden'); $('#rennm').focus(); };
  $('#renf').onsubmit = ev => { ev.preventDefault(); const n = $('#rennm').value.trim(); if (n) { p.name = n; savePls(); playlist(id); } };
  $('#pldel').onclick = () => { const i = pls.indexOf(p); pls.splice(i, 1); savePls(); location.hash = '#/playlists'; toast(`הפלייליסט "${p.name}" נמחק`, () => { pls.splice(i, 0, p); savePls(); route(); }); };
}

function show(id) {
  const s = catalog.shows.find(x => x.id === id); if (!s) return home();
  const all = epsOf(s); pageList = all;
  const head = `<a class="ib back" href="#/library" aria-label="חזרה">${I.back}</a><div class="hero"><img src="${esc(s.cover)}" alt=""><div><h1>${esc(s.title)}</h1><div class="mu">${esc(s.subtitle || '')}<br>${all.length} פרקים</div></div></div>`;
  if (s.kind === 'series') {
    view.innerHTML = head + `<h2>סדרות</h2>` + s.series.map(se => `<a class="row" href="#/series/${encodeURIComponent(s.id)}/${encodeURIComponent(se.id)}"><img class="thumb" loading="lazy" src="${esc(se.episodes[0].cover)}" alt=""><div class="meta"><b>${esc(se.title)}</b><span class="sub"><span>${se.episodes.length} שיעורים</span></span></div></a>`).join('');
  } else {
    view.innerHTML = head + `<div class="toolbar"><button class="playbtn" id="pl" aria-label="נגן">${I.play}</button><button class="btn" id="ord">חדשים קודם</button><button class="btn" data-selmode>בחירה</button></div><div id="list"></div>`;
    let asc = false, shown = 60; const draw = () => { const l = asc ? [...all].reverse() : all; $('#list').innerHTML = l.slice(0, shown).map(e => rowHtml(e, { thumb: 0 })).join('') + (l.length > shown ? '<button class="btn" id="more" style="margin:16px auto;display:flex">הצג עוד</button>' : ''); $('#more')?.addEventListener('click', () => { shown += 100; draw(); }); };
    draw(); bindRows($('#list'), all);
    $('#ord').onclick = ev => { asc = !asc; ev.target.textContent = asc ? 'ישנים קודם' : 'חדשים קודם'; draw(); };
    $('#pl').onclick = () => { const un = all.find(e => !pos[e.id]?.done) || all[0]; playList(all, un.id); };
  }
}
function series(sid, pid) {
  const s = catalog.shows.find(x => x.id === sid), se = s?.series.find(x => x.id === pid); if (!se) return home();
  pageList = se.episodes;
  view.innerHTML = `<a class="ib back" href="#/show/${encodeURIComponent(sid)}" aria-label="חזרה">${I.back}</a><div class="hero"><img src="${esc(se.episodes[0].cover)}" alt=""><div><h1>${esc(se.title)}</h1><div class="mu">${esc(s.title)}<br>${se.episodes.length} שיעורים</div></div></div>
    <div class="toolbar"><button class="playbtn" id="pl" aria-label="נגן">${I.play}</button><button class="btn" id="dlall">הורדת הכל</button><button class="btn" data-selmode>בחירה</button></div><div id="list">${se.episodes.map(e => rowHtml(e)).join('')}</div>`;
  bindRows($('#list'), se.episodes);
  $('#pl').onclick = () => { const un = se.episodes.find(e => !pos[e.id]?.done) || se.episodes[0]; playList(se.episodes, un.id); };
  $('#dlall').onclick = async () => { if (!confirm(`להוריד ${se.episodes.length} שיעורים? זה עשוי לתפוס הרבה מקום.`)) return; for (const e of se.episodes) await download(e.id); };
}
async function downloads() {
  await loadDl(); const ids = [...dlMeta.keys(), ...dlActive.keys()].filter(i => byId.has(i));
  const list = ids.map(i => byId.get(i)); pageList = list; const size = [...dlMeta.values()].reduce((a, m) => a + m.size, 0);
  view.innerHTML = `<h1>הורדות</h1>${offlineBanner()}<div class="mu sm" style="margin-bottom:8px">פרק שהורד נמחק אוטומטית יום אחרי שסיימת להאזין לו. ${list.length ? `סה״כ ${(size/1048576).toFixed(0)} MB.` : ''}</div>${list.length ? '<div class="toolbar"><button class="btn" data-selmode>בחירה</button></div>' : ''}
   ${list.length ? `<div id="list">${list.map(e => rowHtml(e, { thumb: 1, showName: 1 })).join('')}</div>` : '<div class="empty">אין פרקים שהורדו.<br>לחצו על סמל ההורדה ליד פרק כדי להאזין בלי אינטרנט.</div>'}`;
  list.length && bindRows($('#list'), list);
}

/* ===== search ===== */
const PUBLISHED_TRANSCRIPTS = { ab_aa2e0132ad3d: 'https://mikyab.net/שיעורים/תמלולי-שיעורים/ענייני-שליחות/שיעור-6-הרב-מיכאל-אברהם-youtube/' };
const idx = {}; // showId -> loaded index
async function loadIndex(sid) {
  if (idx[sid] !== undefined) return idx[sid];
  try { const r = await fetch(`data/index/${sid}.json`); idx[sid] = r.ok ? await r.json() : null; } catch { idx[sid] = null; }
  return idx[sid];
}
const PRE = /^(ו|ה|ב|ל|כ|מ|ש|וה|וב|ול|מה|שה|כש|לכש)(?=.{3,})/;
const norm = s => s.toLowerCase().replace(/[֑-ׇ]/g, '').replace(/["'׳״]/g, '').replace(/[ךםןףץ]/g, c => ({ך:'כ',ם:'מ',ן:'נ',ף:'פ',ץ:'צ'}[c]));
const toks = s => norm(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const stem = w => w.replace(PRE, '');
function search() {
  view.innerHTML = `<div class="search"><input id="q" type="search" placeholder="חיפוש הסכתים, נושאים ודברים שנאמרו" autocomplete="off" enterkeyhint="search" value="${esc(sessionStorage.getItem('q') || '')}"></div><div id="res"></div>`;
  const q = $('#q'); let tm; q.oninput = () => { clearTimeout(tm); tm = setTimeout(() => run(q.value), 200); }; run(q.value); q.focus();
  $('#res').addEventListener('click', ev => { const h = ev.target.closest('[data-jump]'); if (h) { const [id, t] = h.dataset.jump.split('@'); playList([byId.get(id)], id, +t); } const tr = ev.target.closest('[data-tr]'); const p = ev.target.closest('[data-play]'); if (tr) { playList(searchList, tr.dataset.tr); wantTr = true; openPlayer(); } else if (p) playList(searchList, p.dataset.play); const d = ev.target.closest('[data-dl]'); if (d) download(d.dataset.dl); });
}
let searchList = [];
async function run(text) {
  sessionStorage.setItem('q', text); const res = $('#res'); const qs = toks(text); if (!qs.length) { res.innerHTML = '<div class="empty">מה תרצו לשמוע היום?<br><span class="sm">אפשר לחפש לפי שם פרק, סדרה, נושא או משפט שנאמר בהקלטה.</span></div>'; return; }
  const qstem = qs.map(stem);
  // titles / series
  const matchT = t => { const w = toks(t).map(stem); return qstem.every(q => w.some(x => x.startsWith(q) || x.includes(q))); };
  const eps = [...byId.values()].filter(e => e.summary === undefined && matchT([e.title, seriesOf.get(e.id)?.title, showOf.get(e.id)?.title, e.date].join(' '))).slice(0, 40);
  const clips = catalog.shows.flatMap(s => s.clips || []).filter(e => matchT([e.title, e.summary, e.date, showOf.get(e.id)?.title].join(' '))).slice(0, 30);
  searchList = [...eps, ...clips];
  let html = '';
  const sers = catalog.shows.filter(s => s.kind === 'series').flatMap(s => s.series.filter(se => matchT(se.title)).map(se => ({ s, se })));
  if (sers.length) html += `<h2>סדרות</h2>` + sers.slice(0, 8).map(({ s, se }) => `<a class="row" href="#/series/${encodeURIComponent(s.id)}/${encodeURIComponent(se.id)}"><img class="thumb" src="${esc(se.episodes[0].cover)}" alt=""><div class="meta"><b>${esc(se.title)}</b><span class="mu sm">${esc(s.title)}, ${se.episodes.length} שיעורים</span></div></a>`).join('');
  if (eps.length) html += `<h2>פרקים</h2>` + eps.map(e => rowHtml(e, { thumb: 1, showName: 1 })).join('');
  if (clips.length) html += '<h2>קטעים של מיכל דליות מ־103FM</h2><div class="mu sm">התאמה לכותרת או לתיאור של התחנה, לא לתמלול.</div>' + clips.map(e =>
    `<article style="margin-bottom:12px">${rowHtml(e, { showName: 1 })}<div class="small muted">${hl(e.summary, qs)}${e.link ? ` <a href="${esc(e.link)}" target="_blank" rel="noopener">באתר 103FM</a>` : ''}</div></article>`).join('');
  res.innerHTML = html;
  // transcript hits
  const hits = [];
  for (const s of catalog.shows) { const ix = await loadIndex(s.id); if (!ix) continue;
    for (const [ei, t, x, ...rest] of ix.segs) { const w = toks(x).map(stem); let sc = 0; for (const q of qstem) { if (w.some(y => y.startsWith(q))) sc++; else { sc = -1; break; } } if (sc > 0) hits.push({ e: byId.get(ix.eps[ei]), t, x }); if (hits.length > 400) break; } }
  if (!res.isConnected || $('#q')?.value !== text) return;
  const shown = hits.filter(h => h.e).slice(0, 60);
  if (shown.length) html += `<h2>נאמר בהקלטות</h2>` + shown.map(h => `<button class="hit" style="text-align:start;width:100%" data-jump="${esc(h.e.id)}@${h.t}"><div>${hl(h.x, qs)}</div><div class="small muted"><span class="ts">${fmt(h.t)}</span> ${esc(h.e.title)}${pos[h.e.id]?.done ? ' (הושמע)' : ''}</div></button>`).join('');
  else if (!Object.values(idx).some(Boolean)) html += `<div class="empty small">עדיין אין חיפוש בטקסט המלא של ההקלטות.</div>`;
  res.innerHTML = html || '<div class="empty">לא נמצאו תוצאות</div>';
}
const hl = (x, qs) => { let o = esc(x); const words = x.split(/(\s+)/); return words.map(w => qs.some(q => norm(w).replace(/[^\p{L}\p{N}]/gu, '').includes(q) || stem(norm(w)).startsWith(stem(q))) ? `<mark>${esc(w)}</mark>` : esc(w)).join(''); };

/* ===== player ===== */
function playList(list, id, at) { queue = list.map(e => e.id); qi = queue.indexOf(id); load(byId.get(id), at, true); }
let objUrl = null;
async function load(e, at, autoplay) {
  if (!e) return; if (cur && cur.id !== e.id) flush();
  cur = e; if (objUrl) { URL.revokeObjectURL(objUrl); objUrl = null; }
  let src; const m = dlMeta.get(e.id);
  if (m) { try { const b = await DB.getBlob(e.id); if (b) { objUrl = URL.createObjectURL(b); src = objUrl; } } catch {} }
  audio.src = src || audioUrl(e); audio.playbackRate = settings.rate; audio.preservesPitch = true;
  const start = at ?? ((pos[e.id] && !pos[e.id].done && pos[e.id].d - pos[e.id].t > 10) ? Math.max(0, pos[e.id].t - 3) : 0);
  if (pos[e.id]?.done && at == null) { pos[e.id].done = false; }
  if (m?.finishedAt) { m.finishedAt = null; DB.putMeta(m); }
  audio.onloadedmetadata = () => { if (start) audio.currentTime = start; };
  document.body.classList.add('has-mini'); renderMini(); setMeta(e); if (autoplay) audio.play().catch(() => {}); if (!$('#player').classList.contains('hidden')) renderPlayer(); refreshRows();
}
function flush() { if (!cur || !isFinite(audio.duration)) return; const p = pos[cur.id] ||= {}; p.t = audio.currentTime; p.d = audio.duration; p.u = Date.now(); savePos(); }
function setMeta(e) {
  if (!('mediaSession' in navigator)) return; const s = showOf.get(e.id);
  navigator.mediaSession.metadata = new MediaMetadata({ title: e.title, artist: s?.title || '', album: seriesOf.get(e.id)?.title || s?.subtitle || '', artwork: [{ src: new URL(e.cover, location.href).href }] });
}
function skip(d) { audio.currentTime = Math.min(Math.max(0, audio.currentTime + d), audio.duration || 1e9); updPos(); }
function step(d) { const n = qi + d; if (n >= 0 && n < queue.length) { qi = n; load(byId.get(queue[n]), undefined, true); } else if (d < 0) audio.currentTime = 0; }
function updPos() { if ('mediaSession' in navigator && isFinite(audio.duration) && audio.duration > 0) try { navigator.mediaSession.setPositionState({ duration: audio.duration, playbackRate: audio.playbackRate, position: Math.min(audio.currentTime, audio.duration) }); } catch {} }
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession, h = (a, f) => { try { ms.setActionHandler(a, f); } catch {} };
  h('play', () => audio.play()); h('pause', () => audio.pause());
  h('seekbackward', d => skip(-(d?.seekOffset || settings.back))); h('seekforward', d => skip(d?.seekOffset || settings.fwd));
  h('previoustrack', () => step(-1)); h('nexttrack', () => step(1));
  h('seekto', d => { audio.currentTime = d.seekTime; updPos(); }); h('stop', () => audio.pause());
}
let lastSave = 0;
audio.addEventListener('timeupdate', () => {
  syncTr();
  const now = Date.now(); if (now - lastSave > 4000) { lastSave = now; flush(); }
  const f = $('#seek'); if (f && !f._drag) { f.value = audio.currentTime; $('#tcur').textContent = fmt(audio.currentTime); $('#tleft').textContent = '-' + fmt(audio.duration - audio.currentTime); }
  const b = $('#mini .bar i'); if (b && audio.duration) b.style.width = audio.currentTime / audio.duration * 100 + '%';
});
audio.addEventListener('loadedmetadata', () => { updPos(); const f = $('#seek'); if (f) { f.max = audio.duration; } });
audio.addEventListener('play', () => { updPlayIcons(); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; });
audio.addEventListener('pause', () => { flush(); updPlayIcons(); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused'; });
audio.addEventListener('seeked', updPos); audio.addEventListener('ratechange', updPos);
audio.addEventListener('error', () => { if (cur) toast(navigator.onLine ? 'שגיאה בטעינת האודיו' : 'אין אינטרנט – הורידו את הפרק כדי להאזין בלי חיבור'); });
audio.addEventListener('ended', async () => {
  const p = pos[cur.id] ||= {}; p.done = true; p.t = audio.duration; p.d = audio.duration; p.u = Date.now(); savePos();
  const m = dlMeta.get(cur.id); if (m) { m.finishedAt = Date.now(); await DB.putMeta(m); } // starts the 24h deletion countdown
  if (settings.autoplay && qi < queue.length - 1) step(1); else { updPlayIcons(); refreshRows(); }
});
function updPlayIcons() { const pl = !audio.paused; document.querySelectorAll('[data-pp]').forEach(b => b.innerHTML = pl ? I.pause : I.play); }
function renderMini() {
  const m = $('#mini'); if (!cur) return m.classList.add('hidden'); m.classList.remove('hidden');
  m.innerHTML = `<img src="${esc(cur.cover)}" alt=""><div class="t"><b>${esc(cur.title)}</b><span>${esc(showOf.get(cur.id)?.title || '')}</span></div><button class="ib" data-pp aria-label="נגן/השהה">${audio.paused ? I.play : I.pause}</button><div class="bar"><i></i></div>`;
  m.onclick = ev => { if (ev.target.closest('[data-pp]')) { audio.paused ? audio.play() : audio.pause(); } else openPlayer(); };
}
function openPlayer() { $('#player').classList.remove('hidden'); renderPlayer(); history.pushState({ pl: 1 }, ''); }
function closePlayer() { $('#player').classList.add('hidden'); }
addEventListener('popstate', () => closePlayer());
function renderPlayer() {
  const e = cur, P = $('#player'), s = showOf.get(e.id), se = seriesOf.get(e.id);
  P.innerHTML = `<div class="top"><button class="ib" id="cl" aria-label="סגור">${I.chev}</button><div class="mu sm">${esc(se?.title || s?.title || '')}</div><button class="ib" id="more" aria-label="הגדרות קפיצה">${I.list.replace(/<path[^>]*>/,'<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>')}</button></div>
   <img class="art ${wantTr ? 'hidden' : ''}" src="${esc(e.cover)}" alt=""><div id="tpanel" class="tpanel ${wantTr ? '' : 'hidden'}"></div><h2>${esc(e.title)}</h2><div class="mu">${esc(s?.title || '')}</div>
   <input class="seek" id="seek" type="range" min="0" max="${audio.duration || 0}" step="1" value="${audio.currentTime}" aria-label="מיקום"><div class="times"><span id="tcur">${fmt(audio.currentTime)}</span><span id="tleft">-${fmt((audio.duration || 0) - audio.currentTime)}</span></div>
   <div class="ctrls"><button class="ib" id="pv" aria-label="הקודם">${I.prev}</button><button class="ib skip" id="rw" aria-label="אחורה">${I.rew}<b>${settings.back}</b></button><button class="ib big" data-pp id="pp" aria-label="נגן/השהה">${audio.paused ? I.play : I.pause}</button><button class="ib skip" id="fw" aria-label="קדימה">${I.fwd}<b>${settings.fwd}</b></button><button class="ib" id="nx" aria-label="הבא">${I.next}</button></div>
   <div class="tools"><button id="trb" class="${wantTr ? 'on' : ''}">תמלול</button><button id="pmark">${pos[e.id]?.done ? 'סמן כלא הושמע' : 'סמן כהושמע'}</button><button id="rate">${settings.rate}×</button><button id="sleep">טיימר שינה</button><button id="dlb" class="${dlMeta.has(e.id) ? 'on' : ''}">${dlMeta.has(e.id) ? 'הסר הורדה' : 'הורד'}</button></div>
   <div class="sheet" id="sheet"></div>`;
  const sk = $('#seek', P); sk.addEventListener('input', () => { sk._drag = true; $('#tcur').textContent = fmt(sk.value); $('#tleft').textContent = '-' + fmt(audio.duration - sk.value); });
  sk.addEventListener('change', () => { audio.currentTime = +sk.value; sk._drag = false; updPos(); });
  $('#cl', P).onclick = () => history.back(); $('#pv', P).onclick = () => step(-1); $('#nx', P).onclick = () => step(1);
  $('#rw', P).onclick = () => skip(-settings.back); $('#fw', P).onclick = () => skip(settings.fwd);
  $('#pp', P).onclick = () => audio.paused ? audio.play() : audio.pause();
  $('#rate', P).onclick = () => { const r = [0.8, 1, 1.2, 1.5, 1.8, 2, 2.5]; settings.rate = r[(r.indexOf(settings.rate) + 1) % r.length] || 1; audio.playbackRate = settings.rate; saveSet(); $('#rate').textContent = settings.rate + '×'; };
  $('#pmark', P).onclick = () => { const was = !!pos[e.id]?.done; setPlayed([e.id], !was); $('#pmark').textContent = was ? 'סמן כהושמע' : 'סמן כלא הושמע'; };
  $('#sleep', P).onclick = sleepMenu; $('#dlb', P).onclick = () => { dlMeta.has(e.id) ? confirm('להסיר את ההורדה?') && removeDownload(e.id) : download(e.id); };
  $('#more', P).onclick = () => { const b = +prompt('קפיצה אחורה (שניות)', settings.back), f = +prompt('קפיצה קדימה (שניות)', settings.fwd); if (b > 0) settings.back = b; if (f > 0) settings.fwd = f; saveSet(); renderPlayer(); };
  $('#trb', P).onclick = () => { wantTr = !wantTr; $('#trb').classList.toggle('on', wantTr); $('.art', P).classList.toggle('hidden', wantTr); $('#tpanel').classList.toggle('hidden', !wantTr); if (wantTr) drawTr(e); };
  if (wantTr) drawTr(e);
  sheet(e);
}
let wantTr = false, trSegs = [], trActive = -1, trFor = null;
async function drawTr(e) {
  const pn = $('#tpanel'); pn.innerHTML = '<div class="mu sm" style="padding:16px">טוען תמלול…</div>';
  const ix = await loadIndex(showOf.get(e.id).id); const i = ix ? ix.eps.indexOf(e.id) : -1;
  if (!pn.isConnected || cur?.id !== e.id) return;
  trSegs = i < 0 ? [] : ix.segs.filter(x => x[0] === i).map(x => [x[1], x[2]]).sort((a, b) => a[0] - b[0]); trFor = e.id; trActive = -1;
  pn.innerHTML = trSegs.length ? trSegs.map((x, k) => `<p data-ts="${x[0]}" data-k="${k}">${esc(x[1])}</p>`).join('') : PUBLISHED_TRANSCRIPTS[e.id]
    ? `<div class="mu" style="padding:16px"><a href="${esc(PUBLISHED_TRANSCRIPTS[e.id])}" target="_blank" rel="noopener">קריאת התמלול באתר הרב מיכאל אברהם</a><br><span class="sm">התמלול לא מסונכרן לנגן.</span></div>`
    : '<div class="mu" style="padding:16px">אין עדיין תמלול לפרק הזה.</div>';
  pn.onclick = ev => { const q = ev.target.closest('[data-ts]'); if (q) { audio.currentTime = +q.dataset.ts; audio.play(); } };
  syncTr(true);
}
function syncTr(force) {
  if (!wantTr || !trSegs.length || cur?.id !== trFor) return; const t = audio.currentTime; let lo = 0, hi = trSegs.length - 1, k = 0;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (trSegs[m][0] <= t) { k = m; lo = m + 1; } else hi = m - 1; }
  if (k === trActive && !force) return; const pn = $('#tpanel'); if (!pn) return;
  pn.querySelector('.on')?.classList.remove('on'); const el = pn.children[k]; if (!el) return; el.classList.add('on'); trActive = k;
  pn.scrollTo({ top: el.offsetTop - pn.clientHeight / 2 + el.clientHeight / 2, behavior: force ? 'auto' : 'smooth' });
}
async function sheet(e) { // chapters / topics from index
  const sh = $('#sheet'); const ix = await loadIndex(showOf.get(e.id).id); const i = ix && ix.eps.indexOf(e.id); const meta = ix?.meta?.[i];
  let h = ''; if (e.chapters?.length || meta?.chapters?.length) h += `<h2>פרקים בהקלטה</h2>` + (meta?.chapters || e.chapters).map(c => `<button class="chap" data-t="${c[0]}"><span class="ts">${fmt(c[0])}</span><span>${esc(c[1])}</span></button>`).join('');
  if (meta?.topics?.length) h += `<h2>נושאים</h2><div class="toolbar">${meta.topics.map(t => `<a class="btn" href="#/search" data-q="${esc(t)}">${esc(t)}</a>`).join('')}</div>`;
  sh.innerHTML = h; sh.onclick = ev => { const c = ev.target.closest('[data-t]'); if (c) audio.currentTime = +c.dataset.t; const q = ev.target.closest('[data-q]'); if (q) { sessionStorage.setItem('q', q.dataset.q); history.back(); setTimeout(() => location.hash = '#/search', 50); } };
}
let sleepT = null;
function sleepMenu() {
  const v = prompt('לכבות אחרי כמה דקות? (0 לביטול)', '30'); if (v == null) return; clearTimeout(sleepT); const m = +v;
  if (m > 0) { sleepT = setTimeout(() => audio.pause(), m * 60000); toast(`יכבה בעוד ${m} דקות`); } else toast('הטיימר בוטל');
}
function toast(t, undo) {
  const el = $('#toast'); el.innerHTML = `<span>${esc(t)}</span>${undo ? '<button data-undo>בטל</button>' : ''}`; el.classList.remove('hidden');
  el.querySelector('[data-undo]')?.addEventListener('click', () => { undo(); el.classList.add('hidden'); });
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.add('hidden'), undo ? 7000 : 3500);
}

/* ===== boot ===== */
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); else cleanupDownloads(); });
addEventListener('pagehide', flush);
addEventListener('online', () => route()); addEventListener('offline', () => route());
(async () => {
  await loadCatalog(); await loadDl(); await cleanupDownloads();
  setInterval(cleanupDownloads, 3600e3);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  route();
})();
