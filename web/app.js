'use strict';
/* ===== helpers ===== */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = s => { if (!isFinite(s)) return '0:00'; s = Math.max(0, Math.floor(s)); const h = Math.floor(s/3600), m = Math.floor(s%3600/60), x = s%60; return (h ? h+':'+String(m).padStart(2,'0') : m)+':'+String(x).padStart(2,'0'); };
const fmtLen = s => { if (!s) return ''; const h = Math.floor(s/3600), m = Math.round(s%3600/60); return h ? `${h} שע׳ ${m} דק׳` : `${m} דק׳`; };
const ls = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
const I = { play:'<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>', pause:'<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>', down:'<svg viewBox="0 0 24 24"><path d="M12 4v10.2l3.6-3.6 1.4 1.4-6 6-6-6 1.4-1.4 3.6 3.6V4zM5 19h14v2H5z"/></svg>', ok:'<svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 100 20 10 10 0 000-20zm-1.2 14.6-4.3-4.3 1.4-1.4 2.9 2.9 5.9-5.9 1.4 1.4z"/></svg>', chev:'<svg viewBox="0 0 24 24"><path d="m7.4 8.6 4.6 4.6 4.6-4.6L18 10l-6 6-6-6z"/></svg>', back:'<svg viewBox="0 0 24 24"><path d="m15 5-1.4 1.4 4.6 4.6H4v2h14.2l-4.6 4.6L15 19l7-7z" transform="matrix(-1 0 0 1 24 0)"/></svg>', prev:'<svg viewBox="0 0 24 24"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/></svg>', next:'<svg viewBox="0 0 24 24"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg>', rew:'<svg viewBox="0 0 24 24"><path d="M12 5V1L7 6l5 5V7a6 6 0 11-6 6H4a8 8 0 108-8z"/></svg>', fwd:'<svg viewBox="0 0 24 24"><path d="M12 5V1l5 5-5 5V7a6 6 0 106 6h2a8 8 0 11-8-8z"/></svg>', tr:'<svg viewBox="0 0 24 24"><path d="M4 4h16a1 1 0 011 1v11a1 1 0 01-1 1H8l-4 4V5a1 1 0 011-1zm3 4v2h10V8zm0 4v2h7v-2z"/></svg>', trash:'<svg viewBox="0 0 24 24"><path d="M6 19a2 2 0 002 2h8a2 2 0 002-2V7H6zM19 4h-3.5l-1-1h-5l-1 1H5v2h14z"/></svg>' };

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
  document.querySelectorAll('#nav a').forEach(x => x.classList.toggle('on', x.dataset.t === (t === 'show' || t === 'series' ? 'library' : t)));
  const st = view.scrollTop;
  ({ home, search, library, downloads, show, series }[t] || home)(a, b);
  if (history.state?.keep) view.scrollTop = st; else view.scrollTop = 0;
}
addEventListener('hashchange', route);

function rowHtml(e, o = {}) {
  const ps = pos[e.id], dm = dlMeta.get(e.id), da = dlActive.get(e.id);
  const pct = ps?.d ? Math.min(1, ps.t / ps.d) : 0;
  const sub = [o.showName && showOf.get(e.id)?.title, e.date, fmtLen(e.duration || ps?.d), (!ps?.done && pct > .02) ? `נשארו ${fmtLen(ps.d - ps.t)}` : ''].filter(Boolean).join(' · ');
  const badges = (ps?.done ? `<span class="bdg ok">${I.ok}הושמע</span>` : pct > .02 ? '<span class="bdg half">בהאזנה</span>' : '') + (dm ? `<span class="bdg dl">${I.ok}הורד</span>` : da ? `<span class="bdg dl">מוריד ${Math.round(da.pct * 100)}%</span>` : '');
  return `<div class="row ${ps?.done ? 'played' : ''} ${cur?.id === e.id ? 'cur' : ''}" data-e="${esc(e.id)}">
    ${o.thumb ? `<img class="thumb" loading="lazy" src="${esc(e.cover)}" alt="">` : ''}
    <button class="meta" style="text-align:start;flex:1;min-width:0" data-play="${esc(e.id)}"><b>${esc(e.title)}</b><span class="muted small">${esc(sub)}</span>${badges ? `<span class="badges">${badges}</span>` : ''}${pct > .02 && !ps.done ? `<div class="prog"><i style="width:${pct*100}%"></i></div>` : ''}</button>
    <button class="ib" data-tr="${esc(e.id)}" aria-label="תמלול">${I.tr}</button>
    <button class="ib dl ${dm ? 'done' : ''}" data-dl="${esc(e.id)}" aria-label="${dm ? 'הוסר מההורדות' : 'הורדה'}">${dm ? I.ok : da ? `<span class="pct">${Math.round(da.pct*100)}%</span>` : I.down}</button>
  </div>`;
}
function bindRows(root, list) {
  root.addEventListener('click', ev => {
    const p = ev.target.closest('[data-play]'), d = ev.target.closest('[data-dl]'), tr = ev.target.closest('[data-tr]');
    if (tr) { playList(list, tr.dataset.tr); wantTr = true; openPlayer(); }
    else if (p) playList(list, p.dataset.play);
    else if (d) { const id = d.dataset.dl; if (dlMeta.has(id) || dlActive.has(id)) { if (confirm('להסיר את ההורדה?')) removeDownload(id); } else download(id); }
  });
}
function refreshRows() { document.querySelectorAll('[data-e]').forEach(r => { const e = byId.get(r.dataset.e); if (e) r.outerHTML = rowHtml(e, { thumb: !!r.querySelector('.thumb'), showName: r.querySelector('.meta .small')?.textContent.includes(showOf.get(e.id)?.title) }); }); }

function home() {
  const recent = Object.entries(pos).filter(([id, p]) => byId.has(id) && !p.done && p.t > 5).sort((a, b) => b[1].u - a[1].u).slice(0, 10).map(x => byId.get(x[0]));
  const h = new Date().getHours(); const g = h < 5 ? 'לילה טוב' : h < 12 ? 'בוקר טוב' : h < 18 ? 'צהריים טובים' : 'ערב טוב';
  view.innerHTML = `<h1>${g}</h1>${offlineBanner()}
    <h2>ההסכתים שלי</h2><div class="grid">${catalog.shows.map(showCard).join('')}</div>
    ${recent.length ? `<h2>להמשיך להאזין</h2><div id="rec">${recent.map(e => rowHtml(e, { thumb: 1, showName: 1 })).join('')}</div>` : ''}
    ${latestHtml()}`;
  recent.length && bindRows($('#rec'), recent);
  const lat = $('#lat'); lat && bindRows(lat, latestList());
}
const latestList = () => catalog.shows.filter(s => s.kind === 'flat').flatMap(s => s.episodes.slice(0, 5));
function latestHtml() {
  const l = latestList(); if (!l.length) return '';
  return `<h2>חדש</h2><div id="lat">${l.map(e => rowHtml(e, { thumb: 1, showName: 1 })).join('')}</div>`;
}
const offlineBanner = () => navigator.onLine ? '' : '<div class="banner">אין חיבור לאינטרנט – אפשר להאזין לפרקים שהורדו (טאב "הורדות").</div>';
const showCard = s => `<a class="card" href="#/show/${encodeURIComponent(s.id)}"><img loading="lazy" src="${esc(s.cover)}" alt=""><b>${esc(s.title)}</b><span class="muted small">${esc(s.subtitle || '')}</span></a>`;

function library() { view.innerHTML = `<h1>הספרייה</h1><div class="grid">${catalog.shows.map(showCard).join('')}</div>`; }

function show(id) {
  const s = catalog.shows.find(x => x.id === id); if (!s) return home();
  const all = epsOf(s);
  const head = `<a class="ib back" href="#/library" aria-label="חזרה">${I.back}</a><div class="hero"><img src="${esc(s.cover)}" alt=""><div><h1>${esc(s.title)}</h1><div class="muted">${esc(s.subtitle || '')} · ${all.length} פרקים</div></div></div>`;
  if (s.kind === 'series') {
    view.innerHTML = head + `<h2>סדרות</h2>` + s.series.map(se => `<a class="row" href="#/series/${encodeURIComponent(s.id)}/${encodeURIComponent(se.id)}"><img class="thumb" loading="lazy" src="${esc(se.episodes[0].cover)}" alt=""><div class="meta"><b>${esc(se.title)}</b><span class="muted small">${se.episodes.length} שיעורים</span></div></a>`).join('');
  } else {
    view.innerHTML = head + `<div class="btnrow"><button class="play" id="pl" aria-label="נגן">${I.play}</button><button class="pill" id="ord">חדשים קודם</button></div><div id="list"></div>`;
    let asc = false, shown = 60; const draw = () => { const l = asc ? [...all].reverse() : all; $('#list').innerHTML = l.slice(0, shown).map(e => rowHtml(e, { thumb: 0 })).join('') + (l.length > shown ? '<button class="pill" id="more" style="margin:16px auto;display:block">הצג עוד</button>' : ''); $('#more')?.addEventListener('click', () => { shown += 100; draw(); }); };
    draw(); bindRows($('#list'), all);
    $('#ord').onclick = ev => { asc = !asc; ev.target.textContent = asc ? 'ישנים קודם' : 'חדשים קודם'; draw(); };
    $('#pl').onclick = () => { const un = all.find(e => !pos[e.id]?.done) || all[0]; playList(all, un.id); };
  }
}
function series(sid, pid) {
  const s = catalog.shows.find(x => x.id === sid), se = s?.series.find(x => x.id === pid); if (!se) return home();
  view.innerHTML = `<a class="ib back" href="#/show/${encodeURIComponent(sid)}" aria-label="חזרה">${I.back}</a><div class="hero"><img src="${esc(se.episodes[0].cover)}" alt=""><div><h1>${esc(se.title)}</h1><div class="muted">${esc(s.title)} · ${se.episodes.length} שיעורים</div></div></div>
    <div class="btnrow"><button class="play" id="pl" aria-label="נגן">${I.play}</button><button class="pill" id="dlall">הורדת הכל</button></div><div id="list">${se.episodes.map(e => rowHtml(e)).join('')}</div>`;
  bindRows($('#list'), se.episodes);
  $('#pl').onclick = () => { const un = se.episodes.find(e => !pos[e.id]?.done) || se.episodes[0]; playList(se.episodes, un.id); };
  $('#dlall').onclick = async () => { if (!confirm(`להוריד ${se.episodes.length} שיעורים? זה עשוי לתפוס הרבה מקום.`)) return; for (const e of se.episodes) await download(e.id); };
}
async function downloads() {
  await loadDl(); const ids = [...dlMeta.keys(), ...dlActive.keys()].filter(i => byId.has(i));
  const list = ids.map(i => byId.get(i)); const size = [...dlMeta.values()].reduce((a, m) => a + m.size, 0);
  view.innerHTML = `<h1>הורדות</h1>${offlineBanner()}<div class="muted small" style="margin-bottom:8px">פרק שהורד נמחק אוטומטית יום אחרי שסיימת להאזין לו. ${list.length ? `סה״כ ${(size/1048576).toFixed(0)} MB.` : ''}</div>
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
  sessionStorage.setItem('q', text); const res = $('#res'); const qs = toks(text); if (!qs.length) { res.innerHTML = '<div class="empty">מה תרצו לשמוע היום?<br><span class="small">אפשר לחפש לפי שם פרק, סדרה, נושא או משפט שנאמר בהקלטה.</span></div>'; return; }
  const qstem = qs.map(stem);
  // titles / series
  const matchT = t => { const w = toks(t).map(stem); return qstem.every(q => w.some(x => x.startsWith(q) || x.includes(q))); };
  const eps = [...byId.values()].filter(e => e.summary === undefined && matchT([e.title, seriesOf.get(e.id)?.title, showOf.get(e.id)?.title, e.date].join(' '))).slice(0, 40);
  const clips = catalog.shows.flatMap(s => s.clips || []).filter(e => matchT([e.title, e.summary, e.date, showOf.get(e.id)?.title].join(' '))).slice(0, 30);
  searchList = [...eps, ...clips];
  let html = '';
  const sers = catalog.shows.filter(s => s.kind === 'series').flatMap(s => s.series.filter(se => matchT(se.title)).map(se => ({ s, se })));
  if (sers.length) html += `<h2>סדרות</h2>` + sers.slice(0, 8).map(({ s, se }) => `<a class="row" href="#/series/${encodeURIComponent(s.id)}/${encodeURIComponent(se.id)}"><img class="thumb" src="${esc(se.episodes[0].cover)}" alt=""><div class="meta"><b>${esc(se.title)}</b><span class="muted small">${esc(s.title)} · ${se.episodes.length} שיעורים</span></div></a>`).join('');
  if (eps.length) html += `<h2>פרקים</h2>` + eps.map(e => rowHtml(e, { thumb: 1, showName: 1 })).join('');
  if (clips.length) html += '<h2>קטעים של מיכל דליות מ־103FM</h2><div class="muted small">התאמה לכותרת או לתיאור של התחנה, לא לתמלול.</div>' + clips.map(e =>
    `<article style="margin-bottom:12px">${rowHtml(e, { showName: 1 })}<div class="small muted">${hl(e.summary, qs)}${e.link ? ` · <a href="${esc(e.link)}" target="_blank" rel="noopener">באתר 103FM</a>` : ''}</div></article>`).join('');
  res.innerHTML = html;
  // transcript hits
  const hits = [];
  for (const s of catalog.shows) { const ix = await loadIndex(s.id); if (!ix) continue;
    for (const [ei, t, x, ...rest] of ix.segs) { const w = toks(x).map(stem); let sc = 0; for (const q of qstem) { if (w.some(y => y.startsWith(q))) sc++; else { sc = -1; break; } } if (sc > 0) hits.push({ e: byId.get(ix.eps[ei]), t, x }); if (hits.length > 400) break; } }
  if (!res.isConnected || $('#q')?.value !== text) return;
  const shown = hits.filter(h => h.e).slice(0, 60);
  if (shown.length) html += `<h2>נאמר בהקלטות</h2>` + shown.map(h => `<button class="hit" style="text-align:start;width:100%" data-jump="${esc(h.e.id)}@${h.t}"><div>${hl(h.x, qs)}</div><div class="small muted"><span class="ts">${fmt(h.t)}</span> · ${esc(h.e.title)}${pos[h.e.id]?.done ? ' · ✓ הושמע' : ''}</div></button>`).join('');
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
  P.innerHTML = `<div class="top"><button class="ib" id="cl" aria-label="סגור">${I.chev}</button><div class="muted small">${esc(se?.title || s?.title || '')}</div><button class="ib" id="more" aria-label="עוד">⋯</button></div>
   <img class="art ${wantTr ? 'hidden' : ''}" src="${esc(e.cover)}" alt=""><div id="tpanel" class="tpanel ${wantTr ? '' : 'hidden'}"></div><h2>${esc(e.title)}</h2><div class="muted">${esc(s?.title || '')}</div>
   <input class="seek" id="seek" type="range" min="0" max="${audio.duration || 0}" step="1" value="${audio.currentTime}" aria-label="מיקום"><div class="times"><span id="tcur">${fmt(audio.currentTime)}</span><span id="tleft">-${fmt((audio.duration || 0) - audio.currentTime)}</span></div>
   <div class="ctrls"><button class="ib" id="pv" aria-label="הקודם">${I.prev}</button><button class="ib skip" id="rw" aria-label="אחורה">${I.rew}<b>${settings.back}</b></button><button class="ib big" data-pp id="pp" aria-label="נגן/השהה">${audio.paused ? I.play : I.pause}</button><button class="ib skip" id="fw" aria-label="קדימה">${I.fwd}<b>${settings.fwd}</b></button><button class="ib" id="nx" aria-label="הבא">${I.next}</button></div>
   <div class="tools"><button id="trb" class="${wantTr ? 'on' : ''}">תמלול</button><button id="rate">${settings.rate}×</button><button id="sleep">טיימר שינה</button><button id="dlb" class="${dlMeta.has(e.id) ? 'on' : ''}">${dlMeta.has(e.id) ? 'הורד ✓' : 'הורדה'}</button></div>
   <div class="sheet" id="sheet"></div>`;
  const sk = $('#seek', P); sk.addEventListener('input', () => { sk._drag = true; $('#tcur').textContent = fmt(sk.value); $('#tleft').textContent = '-' + fmt(audio.duration - sk.value); });
  sk.addEventListener('change', () => { audio.currentTime = +sk.value; sk._drag = false; updPos(); });
  $('#cl', P).onclick = () => history.back(); $('#pv', P).onclick = () => step(-1); $('#nx', P).onclick = () => step(1);
  $('#rw', P).onclick = () => skip(-settings.back); $('#fw', P).onclick = () => skip(settings.fwd);
  $('#pp', P).onclick = () => audio.paused ? audio.play() : audio.pause();
  $('#rate', P).onclick = () => { const r = [0.8, 1, 1.2, 1.5, 1.8, 2, 2.5]; settings.rate = r[(r.indexOf(settings.rate) + 1) % r.length] || 1; audio.playbackRate = settings.rate; saveSet(); $('#rate').textContent = settings.rate + '×'; };
  $('#sleep', P).onclick = sleepMenu; $('#dlb', P).onclick = () => { dlMeta.has(e.id) ? confirm('להסיר את ההורדה?') && removeDownload(e.id) : download(e.id); };
  $('#more', P).onclick = () => { const b = +prompt('קפיצה אחורה (שניות)', settings.back), f = +prompt('קפיצה קדימה (שניות)', settings.fwd); if (b > 0) settings.back = b; if (f > 0) settings.fwd = f; saveSet(); renderPlayer(); };
  $('#trb', P).onclick = () => { wantTr = !wantTr; $('#trb').classList.toggle('on', wantTr); $('.art', P).classList.toggle('hidden', wantTr); $('#tpanel').classList.toggle('hidden', !wantTr); if (wantTr) drawTr(e); };
  if (wantTr) drawTr(e);
  sheet(e);
}
let wantTr = false, trSegs = [], trActive = -1, trFor = null;
async function drawTr(e) {
  const pn = $('#tpanel'); pn.innerHTML = '<div class="muted small" style="padding:16px">טוען תמלול…</div>';
  const ix = await loadIndex(showOf.get(e.id).id); const i = ix ? ix.eps.indexOf(e.id) : -1;
  if (!pn.isConnected || cur?.id !== e.id) return;
  trSegs = i < 0 ? [] : ix.segs.filter(x => x[0] === i).map(x => [x[1], x[2]]).sort((a, b) => a[0] - b[0]); trFor = e.id; trActive = -1;
  pn.innerHTML = trSegs.length ? trSegs.map((x, k) => `<p data-ts="${x[0]}" data-k="${k}">${esc(x[1])}</p>`).join('') : PUBLISHED_TRANSCRIPTS[e.id]
    ? `<div class="muted" style="padding:16px"><a href="${esc(PUBLISHED_TRANSCRIPTS[e.id])}" target="_blank" rel="noopener">קריאת התמלול באתר הרב מיכאל אברהם</a><br><span class="small">התמלול לא מסונכרן לנגן.</span></div>`
    : '<div class="muted" style="padding:16px">אין עדיין תמלול לפרק הזה.</div>';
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
  if (meta?.topics?.length) h += `<h2>נושאים</h2><div class="chips" style="flex-wrap:wrap">${meta.topics.map(t => `<a class="pill" href="#/search" data-q="${esc(t)}">${esc(t)}</a>`).join('')}</div>`;
  sh.innerHTML = h; sh.onclick = ev => { const c = ev.target.closest('[data-t]'); if (c) audio.currentTime = +c.dataset.t; const q = ev.target.closest('[data-q]'); if (q) { sessionStorage.setItem('q', q.dataset.q); history.back(); setTimeout(() => location.hash = '#/search', 50); } };
}
let sleepT = null;
function sleepMenu() {
  const v = prompt('לכבות אחרי כמה דקות? (0 לביטול)', '30'); if (v == null) return; clearTimeout(sleepT); const m = +v;
  if (m > 0) { sleepT = setTimeout(() => audio.pause(), m * 60000); toast(`יכבה בעוד ${m} דקות`); } else toast('הטיימר בוטל');
}
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.add('hidden'), 3000); }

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
