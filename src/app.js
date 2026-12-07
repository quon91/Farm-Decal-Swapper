/* Farm Decal Swapper — app logic. Runs in the desktop app (window.fds bridge) or in a plain browser. */
(() => {
'use strict';
const $ = id => document.getElementById(id);
const APP = window.fds || null;               // desktop bridge (Electron preload) when present
let Active = null, Saves = null, Maps = null, Library = null, Hub = null; // Active mods, Savegames, Maps, Mod library (their own files)
const S = {
  lib: [], view: 'mods', tab: 'logos', mods: [], modsDir: '',
  mod: null,       // { zip, name, path, kind, prefix, files, entries, analysis, title, edits, groups, textEdits, thumbs }
  current: null, edView: 'after',
};

/* ================= small helpers ================= */
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
};
const tick = () => new Promise(r => setTimeout(r, 16));
const fmtSize = b => b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
const human = s => { s = String(s || '').replace(/^\$l10n_/, '').replace(/^configuration_/, ''); s = s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(); };
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const baseName = p => p.split(/[\\/]/).pop();
const cleanErr = e => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
function status(msg, kind) { const el = $('status'); if (!msg) { el.hidden = true; return; } el.hidden = false; el.className = 'status' + (kind === 'err' ? ' err' : ''); el.innerHTML = (kind === 'busy' ? '<span class="spin"></span>' : '') + '<span></span>'; el.lastChild.textContent = msg; }
let toastT = null;
function toast(msg, ms = 3800) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms); }
function dataBlob(u) { const [h, b] = u.split(','), bin = atob(b), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type: h.slice(5).split(';')[0] }); }
const LIB = { selecting: false, sel: new Set(), dupes: new Set(), folder: '' }; // folder: '' all, '\u0000' no folder
const folderOf = l => (l.folder || '').trim();
const libShown = l => { const q = ($('libSearch').value || '').trim().toLowerCase(); return (!q || q.split(/\s+/).every(w => (l.name + ' ' + folderOf(l)).toLowerCase().includes(w))) && (!LIB.folder || (LIB.folder === '\u0000' ? !folderOf(l) : folderOf(l) === LIB.folder)); };
function libFolders() { const m = new Map(); for (const l of S.lib) { const f = folderOf(l); if (f) m.set(f, (m.get(f) || 0) + 1); } return [...m].sort((a, b) => a[0].localeCompare(b[0])); }
function drawFolderChips() {
  const box = $('libFolders'), fs = libFolders(); box.innerHTML = ''; $('folderNames').innerHTML = fs.map(([f]) => `<option value="${f.replace(/"/g, '&quot;')}">`).join('');
  if (!fs.length) { LIB.folder = ''; return; }
  if (LIB.folder && LIB.folder !== '\u0000' && !fs.some(([f]) => f === LIB.folder)) LIB.folder = '';
  const none = S.lib.filter(l => !folderOf(l)).length;
  for (const [k, label, n] of [['', 'All', S.lib.length], ...fs.map(([f, c]) => [f, f, c]), ...(none ? [['\u0000', 'No folder', none]] : [])]) {
    const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-pressed', LIB.folder === k); b.textContent = label; const sp = document.createElement('span'); sp.textContent = n; b.appendChild(sp);
    b.onclick = () => { LIB.folder = k; renderLib(); }; box.appendChild(b); }
}
const canvasBlob = c => new Promise(r => c.toBlob(r, 'image/png'));
function loadImg(src) { return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; }); }
async function blobToCanvas(blob) { const url = URL.createObjectURL(blob); try { return toCanvas(await loadImg(url)); } finally { URL.revokeObjectURL(url); } }
function toCanvas(img) { const c = document.createElement('canvas'); c.width = img.naturalWidth || img.width; c.height = img.naturalHeight || img.height; c.getContext('2d').drawImage(img, 0, 0); return c; }
function rgbaToCanvas(rgba, W, H, max) {
  const c = document.createElement('canvas'); c.width = W; c.height = H; c.getContext('2d').putImageData(new ImageData(rgba, W, H), 0, 0);
  if (!max || (W <= max && H <= max)) return c;
  const s = Math.min(max / W, max / H), t = document.createElement('canvas'); t.width = Math.max(1, Math.round(W * s)); t.height = Math.max(1, Math.round(H * s));
  const g = t.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, t.width, t.height); return t;
}

/* ---- saving a file to the user's computer ---- */
async function offerFile(name, data, kind) {
  if (APP) { const r = await APP.saveFile({ name, data: data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data, kind }); return r ? 'saved' : 'canceled'; }
  const blob = data instanceof Blob ? data : new Blob([data]);
  if (window.claude && window.claude.use) {
    const dl = await window.claude.use('downloads');
    if (!dl) throw new Error('This view can’t save files.');
    try { await dl.save({ filename: name, data: blob }); return 'saved'; } catch (e) { if (e && e.code === 'declined') return 'canceled'; throw e; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000); return 'saved';
}

/* ================= settings ================= */
const quality = () => ($('qSmall').checked ? 'dxt5' : 'lossless');
const hdOn = () => $('hd').checked;
const hdFactor = (w, h) => { if (!hdOn()) return 1; let f = 1; while (Math.max(w, h) * f * 2 <= 2048) f *= 2; return f; };
function initSettings() {
  (store.get('quality') === 'dxt5' ? $('qSmall') : $('qBest')).checked = true;
  $('hd').checked = store.get('hd') !== '0';
  $('backup').checked = store.get('backup') !== '0';
  document.querySelectorAll('input[name=q]').forEach(i => i.addEventListener('change', () => { store.set('quality', quality()); if (S.current) syncEditor(); }));
  $('hd').addEventListener('change', () => { store.set('hd', hdOn() ? '1' : '0'); if (S.current) syncEditor(); });
  $('backup').addEventListener('change', () => store.set('backup', $('backup').checked ? '1' : '0'));
  const DEF = window.FDS_DEFAULTS || {}, pref = (k, d) => { const v = store.get(k); return v == null ? d : v; };
  if (!store.get('brandReset1')) { try { localStorage.removeItem('brandOn'); } catch (e) {} store.set('brandReset1', '1'); } // brand-everything is now off unless you turn it on
  $('copyTag').value = pref('copyTag', DEF.copyTag || 'MY');
  $('saveCopyDefault').checked = pref('saveCopy', DEF.saveCopy ? '1' : '0') === '1'; $('saveCopy').checked = $('saveCopyDefault').checked;
  $('replaceOrig').checked = pref('replaceOrig', DEF.replaceOrig ? '1' : '0') === '1';
  $('saveCopyDefault').addEventListener('change', () => { store.set('saveCopy', $('saveCopyDefault').checked ? '1' : '0'); $('saveCopy').checked = $('saveCopyDefault').checked; showCopyName(); });
  $('saveCopy').addEventListener('change', showCopyName); // just for this save
  $('replaceOrig').addEventListener('change', () => store.set('replaceOrig', $('replaceOrig').checked ? '1' : '0'));
  $('copyTag').addEventListener('input', () => { store.set('copyTag', $('copyTag').value); showCopyName(); brandUI(); clearTimeout(S.tagTimer); S.tagTimer = setTimeout(() => scanEdited(), 700); });
  $('brandOn').checked = pref('brandOn', DEF.brandOn ? '1' : '0') === '1'; $('brandTitle').value = pref('brandTitle', DEF.brandTitle || '');
  $('brandOn').addEventListener('change', () => { store.set('brandOn', $('brandOn').checked ? '1' : '0'); brandUI(); });
  $('brandTitle').addEventListener('input', () => { store.set('brandTitle', $('brandTitle').value); brandUI(); });
  $('brandLogo').addEventListener('change', () => store.set('brandLogo', $('brandLogo').value));
  showCopyName();
  if (APP) {
    $('setBackup').hidden = false; $('setFolder').hidden = false; $('btnFolder').hidden = false; $('setGame').hidden = !APP.gameDataDir; setTimeout(() => findGameData(false), 0);
    APP.backupDir().then(p => $('backupPath').textContent = p);
    $('btnOpenBackups').onclick = () => APP.openPath('backups');
    $('replaceSet').hidden = false; $('brandSet').hidden = false; $('btnOpenOriginals').onclick = () => APP.openPath('originals');
    APP.originalsDir().then(p => $('origPath').textContent = p);
    APP.version().then(v => $('appVer').textContent = 'v' + v);
    $('sideFoot').textContent = 'Everything runs on your computer. Only the Get mods page goes online.';
  }
}

/* ================= navigation ================= */
function setView(v) {
  if (v === 'mod' && !S.mod) v = 'mods';
  S.view = v;
  for (const id of ['mods', 'mod', 'hub', 'active', 'library2', 'maps', 'saves', 'library', 'maker', 'settings']) $('view-' + id).hidden = id !== v;
  if (v === 'hub' && Hub) Hub.show();
  if (v === 'maker') initMaker(); if (v === 'active' && Active) Active.show(); if (v === 'saves' && Saves) Saves.show(); if (v === 'maps' && Maps) Maps.show(); if (v === 'library2' && Library) Library.show();
  document.querySelectorAll('.nav').forEach(b => { if (b.dataset.view === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  window.scrollTo(0, 0);
  if (v === 'mods' && S.mods && S.mods.length) renderModGrid(); // badges follow the open mod and settings
}
document.querySelectorAll('.nav').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));
function setTab(t) {
  S.tab = t;
  document.querySelectorAll('.tab').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === t));
  for (const id of ['logos', 'place', 'options', 'specs', 'textures', 'files']) $('tab-' + id).hidden = id !== t;
  if (t === 'textures') renderAll(); if (t === 'logos') renderLikely(); if (t === 'files') renderFiles(); if (t === 'place') initPlace(); if (t === 'options') renderOpts(); if (t === 'specs') renderSpecs();
}
document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));

/* ================= mods folder (desktop app) ================= */
async function loadModsFolder() {
  if (!APP) return;
  S.modsDir = store.get('modsDir') || await APP.defaultModsDir();
  $('modsFolderBlock').hidden = false; $('modsPath').textContent = S.modsDir; $('setModsPath').textContent = S.modsDir;
  $('modsSub').textContent = 'Pick a mod from your FS25 mods folder, or drop any mod zip here.';
  $('modGrid').innerHTML = '<div class="status"><span class="spin"></span><span>Reading your mods folder…</span></div>';
  let list = [];
  try { list = await APP.listMods(S.modsDir); } catch (e) {
    $('modGrid').innerHTML = ''; const d = document.createElement('div'); d.className = 'empty';
    d.textContent = /ENOENT/.test(e.message) ? 'There’s no mods folder at this location yet. Use Change folder to point at the folder where FS25 keeps your mods, or open a mod zip directly.' : 'This folder couldn’t be read (' + cleanErr(e) + '). Use Change folder to pick another one.';
    $('modGrid').appendChild(d); return; }
  S.mods = list; try { S.originals = await APP.listOriginals(); } catch (e) { S.originals = []; } renderModGrid(); scanEdited();
  $('btnCheckMods').hidden = !APP.modCheckData || !S.mods.length; loadRevertInfo();
  if (store.get('myBrands') == null) readBrandMod(true).catch(() => {}); // first time: bring in the brands your brand mod already has
}
/* ---- mod check: problems the game trips over, from the mods themselves and from the game's log; fixes only when you tick them ---- */
const CHECK = { results: [], dupes: [], log: null, running: false };
function xmlProblem(text) { // what the game's XML reader would complain about, or null
  const d = new DOMParser().parseFromString(text, 'application/xml'), e = d.getElementsByTagName('parsererror')[0];
  return e ? (e.textContent || 'XML error').replace(/\s+/g, ' ').replace(/^.*?error[^:]*:\s*/i, '').trim() : null;
}
const wellFormedXml = t => /^\s*(<\?xml[^>]*>\s*)?<i3D\b/.test(t) ? null : xmlProblem(t); // the exporter writes i3d files; only hand-edited XML goes wrong
async function checkOne(m, installed) {
  const data = await APP.modCheckData(m.path); if (!data || data.error) return { mod: m, error: data ? data.error : 'unreadable', problems: [] };
  const heads = {}; for (const [k, b64] of Object.entries(data.heads || {})) { try { const bin = atob(b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); heads[k] = Core.ddsHead(u8); } catch (e) {} }
  const r = ModCheck.analyze({ name: m.name, names: data.names, texts: data.texts, sizes: data.sizes, heads }, { wellFormed: wellFormedXml, installed, oldCatMod: `FS25_${copyTag()}_Categories`, brandMod: brandModName(), ownBrands: CHECK.own, gameBrands: CHECK.game, brandModBrands: CHECK.brandModBrands });
  const mdName = data.names.find(n => /(^|\/)moddesc\.xml$/i.test(n));
  return { mod: m, prefix: r.prefix, problems: r.problems, names: data.names.length, modDesc: mdName ? data.texts[mdName] || '' : '' };
}
async function checkBrandInfo() { // your brands, the game's brands, and what your brand mod has: so a mod that needs the brand mod is told why
  try { await gameBrands(); } catch (e) {}
  CHECK.game = gameBrandKeys(); CHECK.own = new Set([brandKey(), ...myBrandKeys()]); CHECK.brandModBrands = null;
  const bm = (S.mods || []).find(x => x.kind === 'zip' && x.name.toLowerCase() === (brandModName() + '.zip').toLowerCase());
  if (bm) try { const z = await JSZip.loadAsync(await APP.readFile(bm.path)), f = Object.keys(z.files).find(k => /(^|\/)moddesc\.xml$/i.test(k));
    if (f) CHECK.brandModBrands = new Set(Core.modBrands(await z.file(f).async('string')).map(b => String(b.name).toUpperCase())); } catch (e) {}
  for (const b of CHECK.brandModBrands || []) CHECK.own.add(b);
}
/** The original of one of your copies (Original mods, else the oldest untouched backup), opened: { zip, prefix } or null. */
async function originalZip(path) {
  const rv = REVERT.list.find(x => x.path === path), src = rv && rv.source ? rv.source.path : rv && rv.originalInMods ? path.replace(/[^\\/]+$/, rv.original) : null;
  if (!src) return null; const z = await JSZip.loadAsync(await APP.readFile(src)), md = Object.keys(z.files).find(k => /(^|\/)moddesc\.xml$/i.test(k));
  return { zip: z, prefix: md ? md.slice(0, md.length - 'modDesc.xml'.length) : '' };
}
/** When the original is gone: the game's own shop category / build-menu place nearest to one of the old tiles or tabs. */
async function gameCategoryGuess(oldName) {
  const w = oldName.toLowerCase().replace(/^[a-z0-9]+_/, ''), map = { trucks: 'trucks', tractors: 'tractorsM', trailers: 'trailers', tools: 'misc', equipment: 'misc', misc: 'misc' };
  let guess = map[w] || 'misc';
  for (const f of ['shared/storeCategories.xml', 'store/storeCategories.xml']) { const u8 = await gameFile(f); if (!u8) continue;
    const names = [...new TextDecoder().decode(u8).matchAll(/<category\b[^>]*\bname="([^"]+)"/g)].map(m => m[1]);
    if (names.length && !names.some(n => n.toLowerCase() === guess.toLowerCase())) guess = names.find(n => n.toLowerCase().startsWith(w.slice(0, 5))) || names.find(n => /^misc/i.test(n)) || guess; break; }
  return guess;
}
async function gameBrushGuess(tab) {
  const w = String(tab || '').toLowerCase(); let out = { category: 'buildings', tab: 'sheds' };
  for (const f of ['shared/constructionCategories.xml', 'store/constructionCategories.xml', 'shared/construction/constructionCategories.xml']) { const u8 = await gameFile(f); if (!u8) continue;
    const cats = [...new TextDecoder().decode(u8).matchAll(/<category\b[^>]*\bname="([^"]+)"[^>]*>([\s\S]*?)<\/category>/g)].map(m => ({ name: m[1], tabs: [...m[2].matchAll(/<tab\b[^>]*\bname="([^"]+)"/g)].map(t => t[1]) }));
    const all = cats.flatMap(c => c.tabs.map(t => ({ category: c.name, tab: t }))); if (!all.length) break;
    out = all.find(x => x.tab.toLowerCase() === w) || all.find(x => x.tab.toLowerCase().startsWith(w.slice(0, 4))) || all.find(x => x.tab.toLowerCase() === 'sheds') || all[0]; break; }
  return out;
}
async function runCheck(only) {
  if (CHECK.running) return; CHECK.running = true; $('checkDlg').hidden = false; $('checkFix').disabled = true; $('checkBody').innerHTML = '';
  const zips = S.mods.filter(m => m.kind === 'zip' && (!only || only.includes(m.path)));
  const installed = new Set(S.mods.map(m => m.name.replace(/\.zip$/i, '').toLowerCase()));
  const out = only ? CHECK.results.filter(r => !only.includes(r.mod.path)) : [];
  await checkBrandInfo();
  for (let i = 0; i < zips.length; i++) {
    $('checkWhat').textContent = `Checking ${i + 1} of ${zips.length}: ${zips[i].title || zips[i].name}…`; await tick();
    try { out.push(await checkOne(zips[i], installed)); } catch (e) { out.push({ mod: zips[i], error: cleanErr(e), problems: [] }); }
  }
  CHECK.results = out.sort((a, b) => (a.mod.title || a.mod.name).localeCompare(b.mod.title || b.mod.name));
  CHECK.dupes = ModCheck.duplicates(out.filter(r => !r.error).map(r => Object.assign({}, r.mod, { names: { length: r.names }, modDesc: r.modDesc })), copyTag());
  try { const lg = await APP.readGameLog(); CHECK.log = lg && !lg.error ? { mtime: lg.mtime, byMod: ModCheck.parseLog(lg.text, installed) } : null; } catch (e) { CHECK.log = null; }
  CHECK.running = false; drawCheck();
}
function drawCheck() {
  const body = $('checkBody'); body.innerHTML = '';
  const item = (cls, ico, html, box) => { const d = document.createElement('div'); d.className = 'checkitem ' + cls; d.innerHTML = `<span class="ico">${ico}</span><div></div>`; if (box) d.querySelector('.ico').replaceWith(box); d.querySelector('div').append(...html); return d; };
  const txt = s => document.createTextNode(s);
  let nProb = 0, nFix = 0, nLog = 0;
  // the same mod twice
  for (const g of CHECK.dupes) {
    const card = document.createElement('div'); card.className = 'checkmod'; const h = document.createElement('h3'); h.textContent = g.keep.title || g.keep.name; card.appendChild(h);
    card.appendChild(item('warn', '!', [txt(g.msg + ' Keep '), Object.assign(document.createElement('b'), { textContent: g.keep.name }), txt(' and move ' + g.drop.map(d => d.name).join(', ') + ' to Original mods? Savegames that used ' + (g.drop.length === 1 ? 'it' : 'them') + ' are switched to the one you keep.')]));
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn small'; b.textContent = 'Keep ' + g.keep.name.replace(/\.zip$/i, '') + ', move the other' + (g.drop.length === 1 ? '' : 's');
    b.onclick = async () => { b.disabled = true; const msgs = [];
      for (const d of g.drop) { try { const r = await APP.replaceOriginal({ oldPath: d.path, oldName: d.name.replace(/\.zip$/i, ''), newName: g.keep.name.replace(/\.zip$/i, '') });
        msgs.push(r.error === 'game-running' ? 'Close the game first.' : r.error ? d.name + ': ' + r.error : r.movedTo ? `${d.name} moved${r.savegames.length ? ', ' + r.savegames.length + ' savegame' + (r.savegames.length === 1 ? '' : 's') + ' switched' : ''}.` : `${d.name} stays: ${(r.dependents || []).join(', ')} need${(r.dependents || []).length === 1 ? 's' : ''} it.`); } catch (e) { msgs.push(d.name + ': ' + cleanErr(e)); } }
      toast(msgs.join(' ')); await loadModsFolder(); CHECK.dupes = CHECK.dupes.filter(x => x !== g); drawCheck(); };
    card.appendChild(b); body.appendChild(card); nProb++;
  }
  for (const r of CHECK.results) {
    const logs = CHECK.log ? CHECK.log.byMod.get(r.mod.name.replace(/\.zip$/i, '').toLowerCase()) || [] : [];
    if (!r.problems.length && !r.error && !logs.length) continue;
    const card = document.createElement('div'); card.className = 'checkmod'; const h = document.createElement('h3'); h.textContent = r.mod.title || r.mod.name; const sm = document.createElement('small'); sm.textContent = r.mod.name; h.appendChild(sm); card.appendChild(h);
    if (r.error) card.appendChild(item('err', '×', [txt('This zip couldn’t be read: ' + r.error + '. It may be damaged: download it again.')]));
    for (const p of r.problems) {
      nProb++; let box = null;
      if (p.fix) { nFix++; box = document.createElement('input'); box.type = 'checkbox'; box.checked = !!p.ticked; box.setAttribute('aria-label', 'Fix this'); box.onchange = () => { p.ticked = box.checked; $('checkFix').disabled = !CHECK.results.some(x => x.problems.some(q => q.ticked)); }; }
      card.appendChild(item(p.kind === 'dependency' || p.kind === 'missing' || p.kind === 'nomoddesc' || (p.kind === 'ownbrand' && /isn’t in your mods folder|doesn’t have/.test(p.msg)) ? 'err' : 'warn', p.fix ? '' : '!', [txt(p.msg + (p.fix ? (p.kind === 'png' || p.kind === 'bigtex' ? ' Tick to convert.' : ' Tick to fix.') : ''))], box));
    }
    if (logs.length) { nLog += logs.length; const kinds = [...new Set(logs.map(l => l.kind))], lg = document.createElement('div'); lg.className = 'checklog';
      lg.appendChild(txt(`From the game’s log (${logs.length} message${logs.length === 1 ? '' : 's'}). ` + kinds.map(k => ModCheck.LOG_HELP[k]).filter(Boolean).join(' ')));
      for (const l of logs.slice(0, 4)) { const c = document.createElement('code'); c.textContent = l.msg.slice(0, 300); lg.appendChild(c); }
      if (logs.length > 4) lg.appendChild(txt(`…and ${logs.length - 4} more.`)); card.appendChild(lg); }
    body.appendChild(card);
  }
  const n = CHECK.results.length;
  $('checkWhat').textContent = (nProb || nLog ? `Checked ${n} mod${n === 1 ? '' : 's'}: ${nProb} problem${nProb === 1 ? '' : 's'}${nFix ? `, ${nFix} the app can fix` : ''}${nLog ? `, and ${nLog} message${nLog === 1 ? '' : 's'} in the game’s log` : ''}.` : `Checked ${n} mod${n === 1 ? '' : 's'}: no problems found.`) +
    (CHECK.log ? ` The log is from ${new Date(CHECK.log.mtime).toLocaleString()} (the last time you played).` : ' No game log found yet: play once, then check again to include it.');
  if (!body.children.length) body.innerHTML = '<div class="empty">Everything looks fine.</div>';
  $('checkFix').disabled = !CHECK.results.some(x => x.problems.some(q => q.ticked));
}
$('btnCheckMods').onclick = () => runCheck();
$('checkAgain').onclick = () => runCheck();
$('checkClose').onclick = () => { $('checkDlg').hidden = true; };
$('checkFix').onclick = async () => {
  if (APP.gameRunning && await APP.gameRunning()) { toast('Close the game first: it keeps mods open while it runs.'); return; }
  const todo = CHECK.results.filter(r => r.problems.some(p => p.ticked)).sort((a, b) => (a.problems.some(p => p.kind === 'retire') ? 1 : 0) - (b.problems.some(p => p.kind === 'retire') ? 1 : 0)); // the old section mod goes last
  $('checkFix').disabled = true; const done = [], failed = [];
  if (todo.some(r => r.problems.some(p => p.ticked && (p.kind === 'owncats' || p.kind === 'ownbrand')))) await loadRevertInfo(); // where each mod's original is
  const guessed = [];
  for (const r of todo) {
    try {
      if (r.problems.some(p => p.ticked && p.kind === 'retire')) { const res = await APP.moveToBackups(r.mod.path); if (res.error) throw new Error(res.error === 'game-running' ? 'close the game first' : res.error); done.push(r.mod.path); continue; }
      $('checkWhat').textContent = `Fixing ${r.mod.title || r.mod.name}…`; await tick();
      const z = await JSZip.loadAsync(await APP.readFile(r.mod.path)), texts = {};
      for (const n of Object.keys(z.files)) if (/\.(xml|i3d)$/i.test(n) && !z.files[n].dir) texts[n] = await z.file(n).async('string');
      const { write, move, textures, uncat, unbrand } = ModCheck.applyFixes({ texts }, r.prefix, r.problems.filter(p => p.ticked));
      for (const [k, v] of write) z.file(k, v);
      const orig = uncat || unbrand ? await originalZip(r.mod.path).catch(() => null) : null, origText = async n => { if (!orig) return null; const f = orig.zip.file(orig.prefix + n.slice(r.prefix.length)); return f ? f.async('string') : null; };
      const cur = n => write.has(n) ? write.get(n) : texts[n]; let guessedHere = false;
      if (uncat) { // shop tile and build-menu place back to what the original mod has (or the nearest game one when the original is gone)
        const key = copyTag().toUpperCase().replace(/[^A-Z0-9]/g, '');
        for (const n of Object.keys(texts).filter(n => /\.xml$/i.test(n) && !/moddesc\.xml$/i.test(n))) {
          let t = cur(n); const cat = Core.storeCategoryOf(t), b = Core.brushOf(t), mine = cat.toUpperCase().startsWith(key + '_'), myBrush = b && b.category.toLowerCase() === key.toLowerCase() + '_farms';
          if (!mine && !myBrush) continue; const o = await origText(n);
          if (o) { const oc = Core.storeCategoryOf(o); if (mine && oc) t = Core.setStoreCategory(t, oc);
            const ob = (o.match(/<storeData>[\s\S]*?<\/storeData>/) || [''])[0].match(/<brush>[\s\S]*?<\/brush>/);
            if (myBrush) t = t.replace(/(<storeData>[\s\S]*?)(\s*<brush>[\s\S]*?<\/brush>)([\s\S]*?<\/storeData>)/, (m, a, br, c) => a + (ob ? br.replace(/<brush>[\s\S]*?<\/brush>/, ob[0]) : '') + c); }
          else { guessedHere = true;
            if (mine) t = Core.setStoreCategory(t, await gameCategoryGuess(cat));
            if (myBrush) { const g = await gameBrushGuess(b.tab); t = Core.setBrush(t, g.category, g.tab); } }
          write.set(n, t); z.file(n, t);
        }
      }
      if (unbrand) { // items listed under your own brands get the brand the original mod had (LIZARD, the game's own, when the original is gone)
        const own = CHECK.own || new Set(), game = CHECK.game || new Set();
        for (const n of Object.keys(texts).filter(n => /\.xml$/i.test(n) && !/moddesc\.xml$/i.test(n))) {
          let t = cur(n); const b = Core.storeBrandOf(t).toUpperCase(); if (!b || !(own.has(b) || (game.size && !game.has(b)))) continue;
          const o = await origText(n), ob = o ? Core.storeBrandOf(o) : null;
          if (o && !ob) t = t.replace(/(<storeData>[\s\S]*?)\s*<brand>[\s\S]*?<\/brand>/, '$1'); // the original had none
          else { if (!o) guessedHere = true; t = Core.setStoreBrand(t, ob || 'LIZARD'); }
          write.set(n, t); z.file(n, t);
        }
      }
      if (guessedHere) guessed.push(r.mod.title || r.mod.name);
      // textures: PNG/JPG pictures become compressed DDS (with smaller versions for distance); uncompressed DDS get compressed
      let ti = 0;
      for (const t of textures) {
        const name = r.prefix + t.path, f = z.file(name); if (!f) continue;
        $('checkWhat').textContent = `${r.mod.title || r.mod.name}: texture ${++ti} of ${textures.length} (${baseName(t.path)})…`; await tick();
        let rgba, W, H;
        if (t.op === 'png2dds') { const bmp = await createImageBitmap(new Blob([await f.async('uint8array')])); W = Math.ceil(bmp.width / 4) * 4; H = Math.ceil(bmp.height / 4) * 4; // block sizes need multiples of 4
          const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, W, H); rgba = g.getImageData(0, 0, W, H).data; }
        else { const d = Core.decodeDDS(await f.async('uint8array')); if (d.error) continue; rgba = d.rgba; W = d.width; H = d.height; if (W % 4 || H % 4) continue; }
        const normal = /(_|\b)(normal|nrm|nm|n)\.(dds|png|jpe?g)$/i.test(t.path); // normal maps keep DXT5's better quality
        z.file(r.prefix + Core.toDDS(t.path.replace(/\.jpe?g$/i, '.dds')), Core.encodeDDS(rgba, W, H, normal ? 'dxt5' : 'auto'));
        if (t.op === 'png2dds' && !t.keep) z.remove(name);
      }
      let out = z;
      if (move) { out = new JSZip(); for (const n of Object.keys(z.files)) { const f = z.files[n]; if (f.dir) continue; out.file(n.startsWith(move) ? n.slice(move.length) : n, await f.async('uint8array')); } }
      const data = new Uint8Array(await (await out.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } })).arrayBuffer());
      const dir = r.mod.path.replace(/[\\/][^\\/]+$/, ''), w = await APP.writeNewZip({ dir, name: r.mod.path.slice(dir.length + 1), data, overwrite: true, backup: true });
      if (!w || !w.saved) throw new Error('not saved'); done.push(r.mod.path);
    } catch (e) { failed.push((r.mod.title || r.mod.name) + ' (' + cleanErr(e) + ')'); }
  }
  toast(`Fixed ${done.length} mod${done.length === 1 ? '' : 's'}.` + (guessed.length ? ` No original found for ${guessed.join(', ')}, so the game’s nearest category (or LIZARD for a brand) was used: check ${guessed.length === 1 ? 'it' : 'them'} in the shop.` : '') + (failed.length ? ' Not fixed: ' + failed.join(', ') : ''));
  if (todo.some(r => r.problems.some(p => p.ticked && p.kind === 'retire'))) { await loadModsFolder(); CHECK.results = CHECK.results.filter(r => S.mods.some(m => m.path === r.mod.path)); }
  await runCheck(done.filter(p => S.mods.some(m => m.path === p))); // look at the fixed ones again
};
/* ---- revert: back to exactly the original (file name and contents), from Original mods or the oldest untouched backup ---- */
const REVERT = { list: [], armed: 0 };
async function loadRevertInfo() {
  if (!APP || !APP.revertInfo || !S.modsDir) return [];
  try { REVERT.list = await APP.revertInfo({ dir: S.modsDir, tag: copyTag() }); } catch (e) { REVERT.list = []; }
  $('btnRevertMods').hidden = !REVERT.list.length; showRevertButton(); return REVERT.list;
}
function showRevertButton() { $('btnRevertMod').hidden = !(S.mod && S.mod.path && REVERT.list.some(r => r.path === S.mod.path)); }
function openRevert(only) {
  const box = $('revertList'), list = REVERT.list.filter(r => !only || r.path === only); box.innerHTML = '';
  $('revertWhat').textContent = list.length ? `${list.length} mod${list.length === 1 ? '' : 's'} can go back to the original.` : 'No edited mods to revert.';
  for (const r of list) {
    const row = document.createElement('label'), cb = document.createElement('input'); row.className = 'fixrow'; cb.type = 'checkbox'; cb.checked = !!only; cb.dataset.path = r.path;
    const info = document.createElement('div'), t = document.createElement('b'), m = document.createElement('span'); m.className = 'muted';
    t.textContent = r.isCopy ? `${r.name}  →  ${r.original}` : r.name;
    const when = r.source && r.source.kind === 'backup' && r.source.stamp ? r.source.stamp.slice(0, 10) : '';
    m.textContent = (r.isCopy ? 'Your copy goes back to the original mod, and your savegames switch back to it. ' : 'Edited in place: ') +
      (!r.source ? 'The original is still in your mods folder; your copy is taken out.' : r.source.kind === 'originals' ? 'The original comes back from Original mods' + (r.source.pristine ? ' (untouched).' : ' (it was edited before it was moved there; earlier backups aren’t there).')
        : `Restored from the backup of ${when}` + (r.source.pristine ? ' (untouched).' : ' (the oldest backup there is, but it already had some changes).'));
    info.append(t, m); row.append(cb, info); box.appendChild(row); cb.onchange = () => { $('revertGo').disabled = !box.querySelector('input:checked'); };
  }
  $('revertGo').disabled = !box.querySelector('input:checked'); REVERT.armed = 0; $('revertGo').textContent = 'Revert the ticked mods'; $('revertDlg').hidden = false;
}
$('btnRevertMods').onclick = async () => { await loadRevertInfo(); openRevert(null); };
$('btnRevertMod').onclick = async () => { if (unsaved() && !confirmDiscard()) return; await loadRevertInfo(); openRevert(S.mod.path); };
$('revertClose').onclick = () => { $('revertDlg').hidden = true; };
$('revertGo').onclick = async () => {
  if (Date.now() - REVERT.armed > 6000) { REVERT.armed = Date.now(); $('revertGo').textContent = 'Click again to revert'; return; } // a second click, so it can't happen by accident
  const paths = [...$('revertList').querySelectorAll('input:checked')].map(c => c.dataset.path), done = [], failed = [];
  $('revertGo').disabled = true;
  for (const p of paths) {
    const r = REVERT.list.find(x => x.path === p); if (!r) continue;
    $('revertWhat').textContent = `Reverting ${r.name}…`; await tick();
    try {
      const res = await APP.revertMod({ path: r.path, isCopy: r.isCopy, original: r.original, sourcePath: r.source ? r.source.path : null, sourceKind: r.source ? r.source.kind : null });
      if (res.error === 'game-running') { failed.push('close the game first'); break; } if (res.error) throw new Error(res.error);
      done.push(r.isCopy ? `${r.name} → ${r.original}` + (res.savegames.length ? ` (${res.savegames.length} savegame${res.savegames.length === 1 ? '' : 's'} switched back)` : '') : r.name);
      const all = logoUses(); delete all[r.path]; store.set('logoUses', JSON.stringify(all)); // its logos are gone with it
      if (S.mod && S.mod.path === r.path) { if (S.viewer) { S.viewer.dispose(); S.viewer = null; } S.mod = null; $('navMod').hidden = true; setView('mods'); }
    } catch (e) { failed.push(r.name + ' (' + cleanErr(e) + ')'); }
  }
  $('revertDlg').hidden = true; await loadModsFolder();
  toast((done.length ? `Reverted: ${done.join(', ')}. What was there is kept in Backups.` : '') + (failed.length ? ` Not reverted: ${failed.join(', ')}.` : ''), 9000);
};
/* ---- edited mods still using their ModHub name (the game asks to "update" them) ---- */
async function scanEdited() {
  if (!APP || !APP.scanEdited || !S.modsDir) return;
  try { S.flagged = await APP.scanEdited({ dir: S.modsDir, tag: copyTag() }); } catch (e) { S.flagged = []; }
  $('btnFixMods').hidden = !S.flagged.length;
  const n = S.flagged.filter(f => f.edited).length; $('flagBar').hidden = !n; if (!n) return;
  $('flagTitle').textContent = `${n} edited mod${n === 1 ? '' : 's'} still use${n === 1 ? 's' : ''} the ModHub file name. `;
  $('flagText').textContent = 'The game will keep saying ' + (n === 1 ? 'it needs' : 'they need') + ' updating, and updating would wipe your logos.';
}
$('btnFixMods').onclick = () => $('flagFix').click();
$('flagFix').onclick = () => {
  const box = $('fixList'); box.innerHTML = '';
  const list = S.flagged.slice().sort((a, b) => (b.edited - a.edited) || a.title.localeCompare(b.title));
  list.forEach((f, i) => {
    if (i === 0 && f.edited) box.insertAdjacentHTML('beforeend', '<div class="fixhead">Edited with this app</div>');
    if (!f.edited && (i === 0 || list[i - 1].edited)) box.insertAdjacentHTML('beforeend', '<div class="fixhead">Other mods: tick any the game says need updating</div>');
    const row = document.createElement('label'); row.className = 'fixrow';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = f.edited && !f.scriptsUseName; cb.dataset.path = f.path;
    const t = document.createElement('div');
    t.innerHTML = '<b></b><span class="mono muted"></span><span class="muted"></span>';
    t.children[0].textContent = f.title; t.children[1].textContent = `${f.name} → ${copyName(f.name, f.oldCopy)}`;
    t.children[2].textContent = (f.reasons.length ? f.reasons.join('; ') + '.' : 'No sign of edits from this app, but a mod edited elsewhere (or patched earlier) can still be flagged.') + (f.scriptsUseName ? ' Its scripts mention its own file name, so renaming it could break it.' : '');
    row.append(cb, t); box.appendChild(row);
  });
  $('fixWhat').textContent = `For each ticked mod: it gets the new name and “(${copyTag()})” on its title, your savegames are switched to it (old savegame files are backed up first), and the old file goes to Documents\\Farm Decal Swapper\\Original mods. Close the game first.`;
  $('fixMsg').hidden = true; $('fixGo').disabled = false; $('fixDlg').hidden = false;
};
$('fixClose').onclick = () => { $('fixDlg').hidden = true; };
$('fixDlg').addEventListener('click', e => { if (e.target === $('fixDlg')) $('fixClose').click(); });
$('fixGo').onclick = async () => {
  const msg = $('fixMsg'), say = (t, err) => { msg.hidden = false; msg.className = 'savemsg' + (err ? ' err' : ''); msg.textContent = t; };
  const picks = [...$('fixList').querySelectorAll('input:checked')].map(cb => S.flagged.find(f => f.path === cb.dataset.path));
  if (!picks.length) { say('Tick at least one mod.', true); return; }
  if (await APP.gameRunning()) { say('Farming Simulator 25 is running. Close it, then try again.', true); return; }
  $('fixGo').disabled = true; const done = [], failed = [];
  for (const f of picks) {
    try {
      say(`Making ${f.name} your copy…`); await tick();
      const newName = copyName(f.name, f.oldCopy), z = await JSZip.loadAsync(await APP.readFile(f.path));
      const mdKey = Object.keys(z.files).filter(k => /(^|\/)moddesc\.xml$/i.test(k)).sort((a, b) => a.length - b.length)[0];
      if (mdKey) { const raw = await z.file(mdKey).async('uint8array'), bom = raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF;
        z.file(mdKey, new TextEncoder().encode((bom ? '\uFEFF' : '') + Core.tagModTitle(new TextDecoder().decode(raw).replace(/^\uFEFF/, ''), copyTag()))); }
      if (brandActive()) { const r = await brandZip(z); if (r.n) S.fixBrand = Math.max(S.fixBrand || 0, r.descVersion); }
      const data = new Uint8Array(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } }));
      const w = await APP.writeNewZip({ dir: S.modsDir, name: newName, data });
      if (w.error === 'exists') { failed.push(`${f.name}: ${newName} already exists. Delete or rename one of them first.`); continue; }
      // an older copy: savegames switch to the new name and the old file goes to Backups; a ModHub-named mod: the original goes to Original mods
      const r = await APP.replaceOriginal({ oldPath: f.oldCopy ? null : f.path, oldName: f.name.replace(/\.zip$/i, ''), newName: newName.replace(/\.zip$/i, '') });
      if (!r.error && f.oldCopy) await APP.moveToBackups(f.path);
      if (r.error) { failed.push(`${f.name}: ${r.error === 'game-running' ? 'the game started while fixing' : r.error}`); continue; }
      done.push(`${newName}${r.savegames.length ? ` (switched ${r.savegames.map(s => s.savegame).join(', ')})` : ''}${r.dependents && r.dependents.length ? `; the old file stays because ${r.dependents.join(', ')} needs it` : ''}`);
    } catch (e) { failed.push(`${f.name}: ${cleanErr(e)}`); }
  }
  if (S.fixBrand) { try { await writeBrandMod(S.fixBrand); } catch (e) {} S.fixBrand = 0; }
  say((done.length ? `Done: ${done.join(' · ')}. ` : '') + (failed.length ? `Not changed: ${failed.join(' · ')}` : 'Start the game; these won’t ask to update any more.'), failed.length && !done.length);
  $('fixGo').disabled = false; loadModsFolder();
};
/* badges on mod cards */
function modBadges(m) {
  const out = [], base = m.name.replace(/\.zip$/i, ''), mine = isCopyName(base);
  if (mine) out.push(['mine', 'Your copy']);
  else if (m.edited) out.push(['edited', 'Has your logos']);
  if (mine) { const ob = originalOf(base).toLowerCase(); if ((S.originals || []).some(o => { const n = o.toLowerCase().replace(/\.zip$/, ''); return n === ob || n.startsWith(ob + '_20'); })) out.push(['orig', 'Original saved']); }
  if (!mine && S.mods.some(o => o !== m && o.name.toLowerCase() === copyName(m.name).toLowerCase())) out.push(['hascopy', 'Copy exists']);
  if (S.mod && S.mod.path && S.mod.path === m.path) { const n = unsaved() ? changeCount() : 0; out.push(n ? ['open', `Open · ${n} unsaved`] : ['open', 'Open']); }
  if (!mine && !m.edited && m.kind !== 'folder') out.push(['plain', 'Not edited']);
  return out;
}
function renderModGrid() {
  const q = ($('modSearch').value || '').toLowerCase(), grid = $('modGrid'); grid.innerHTML = '';
  const flt = S.modFilter || 'all', keep = m => { const b = modBadges(m).map(x => x[0]); return flt === 'all' || (flt === 'mine' ? b.includes('mine') : flt === 'plain' ? b.includes('plain') : b.includes('edited') || b.includes('mine')); };
  const list = S.mods.filter(m => (!q || (m.title + ' ' + m.name).toLowerCase().includes(q)) && keep(m));
  document.querySelectorAll('#modFilter button').forEach(b => { const k = b.dataset.f, n = k === 'all' ? S.mods.length : S.mods.filter(m => { const x = modBadges(m).map(y => y[0]); return k === 'mine' ? x.includes('mine') : k === 'plain' ? x.includes('plain') : x.includes('edited') || x.includes('mine'); }).length;
    b.setAttribute('aria-pressed', k === flt); b.querySelector('span').textContent = n; });
  if (!S.mods.length) { grid.innerHTML = '<div class="empty">No mods found in this folder. FS25 keeps them in Documents\\My Games\\FarmingSimulator2025\\mods. Use Change folder if yours is somewhere else.</div>'; return; }
  if (!list.length) { grid.innerHTML = '<div class="empty">No mods match.</div>'; return; }
  let recent = []; try { recent = JSON.parse(store.get('recentMods') || '[]'); } catch (e) {}
  const recentMods = q || flt !== 'all' ? [] : recent.map(r => S.mods.find(m => m.path === r.path)).filter(Boolean).slice(0, 6);
  const head = t => { const h = document.createElement('h3'); h.className = 'gridhead'; h.textContent = t; grid.appendChild(h); };
  if (recentMods.length) head('Recently opened');
  for (const m of recentMods.concat(recentMods.length ? [null] : [], list)) {
    if (m === null) { head('All mods'); continue; }
    const b = document.createElement('button'); b.type = 'button'; b.className = 'modcard';
    b.innerHTML = '<canvas width="64" height="64" class="checker"></canvas><div style="min-width:0"><div class="t"></div><div class="f"></div><div class="m"></div><div class="badges"></div></div>';
    for (const [k, t] of modBadges(m)) { const s = document.createElement('span'); s.className = 'mb b-' + k; s.textContent = t; b.querySelector('.badges').appendChild(s); }
    b.querySelector('.t').textContent = m.title || m.name; b.querySelector('.f').textContent = m.name;
    b.querySelector('.m').textContent = [m.kind === 'folder' ? 'Unzipped folder' : fmtSize(m.size), m.version ? 'v' + m.version : ''].filter(Boolean).join(' · ');
    if (m.icon) drawIcon(b.querySelector('canvas'), m.icon);
    b.onclick = () => openModFromPath(m);
    grid.appendChild(b);
  }
}
function drawIcon(cv, bytes) {
  try { const r = Core.decodeDDS(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)); if (r.error) return; const c = rgbaToCanvas(r.rgba, r.width, r.height, 128), g = cv.getContext('2d'); g.imageSmoothingQuality = 'high'; g.clearRect(0, 0, cv.width, cv.height); g.drawImage(c, 0, 0, cv.width, cv.height); } catch (e) {}
}
$('modSearch').addEventListener('input', renderModGrid);
document.querySelectorAll('#modFilter button').forEach(b => b.onclick = () => { S.modFilter = b.dataset.f; renderModGrid(); });
async function changeFolder() { const p = await APP.pickFolder(S.modsDir); if (p) { store.set('modsDir', p); loadModsFolder(); } }
$('btnFolder').onclick = changeFolder; $('btnFolder2').onclick = changeFolder;
$('btnFolderReset').onclick = () => { try { localStorage.removeItem('modsDir'); } catch (e) {} loadModsFolder(); };

/* ---- the game's own files ($data/...), read only: base game wheels, hubs and textures ---- */
const GAME = { dir: null, cache: new Map() };
async function findGameData(force) {
  if (!APP || !APP.gameDataDir) return null;
  const saved = store.get('gameData');
  GAME.dir = (!force && saved && await APP.gameDataDir(saved)) || await APP.gameDataDir(null);
  if (GAME.dir) store.set('gameData', GAME.dir);
  $('gamePath').textContent = GAME.dir ? GAME.dir : 'Not found. Click Choose game folder and pick the folder Farming Simulator 25 is installed in.';
  return GAME.dir;
}
async function gameFile(rel) { // rel: the part after $data/
  if (!GAME.dir || !APP.readGameFile) return null; const k = rel.toLowerCase();
  if (!GAME.cache.has(k)) { if (GAME.cache.size > 300) GAME.cache.clear(); GAME.cache.set(k, APP.readGameFile(GAME.dir, rel).catch(() => null)); }
  return GAME.cache.get(k);
}
$('btnGameDir').onclick = async () => { const p = await APP.pickFolder(GAME.dir || '', 'Choose the folder Farming Simulator 25 is installed in'); if (!p) return;
  const d = await APP.gameDataDir(p); if (!d) { toast('That folder doesn’t look like the game folder (no data\\shared inside).'); return; } GAME.dir = d; store.set('gameData', d); $('gamePath').textContent = d; toast('Game folder set.'); };
$('btnGameFind').onclick = async () => { const d = await findGameData(true); toast(d ? 'Found the game folder.' : 'Couldn’t find it. Use Choose game folder.'); };

/* ================= opening a mod ================= */
const drop = $('drop');
['dragenter', 'dragover'].forEach(t => document.addEventListener(t, e => { e.preventDefault(); if (S.view === 'mods') drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(t => document.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('over'); }));
document.addEventListener('drop', e => {
  const f = e.dataTransfer && e.dataTransfer.files[0]; if (!f) return;
  if (/\.zip$/i.test(f.name)) { const p = APP && APP.pathForFile ? APP.pathForFile(f) : null; openZipFile(f, p); }
  else if (/\.(png|jpe?g|webp|svg)$/i.test(f.name) && S.view === 'library') addLogoFiles([...e.dataTransfer.files]);
});
$('btnOpenZip').onclick = async () => {
  if (APP) { const r = await APP.pickZip(S.modsDir); if (r) openZipBytes(r.data, r.name, r.path); }
  else $('zipIn').click();
};
$('zipIn').addEventListener('change', e => { const f = e.target.files[0]; if (f) openZipFile(f, null); e.target.value = ''; });
function noteRecent(m) { // the mods screen lists these first
  let r = []; try { r = JSON.parse(store.get('recentMods') || '[]'); } catch (e) {}
  r = [{ path: m.path, name: m.name, t: Date.now() }].concat(r.filter(x => x.path !== m.path)).slice(0, 8); store.set('recentMods', JSON.stringify(r));
}
async function openModFromPath(m) {
  if (unsaved() && !confirmDiscard()) return;
  noteRecent(m);
  setView('mods'); status('Opening ' + m.name + '…', 'busy'); await tick();
  try {
    if (m.kind === 'folder') { const files = await APP.readFolder(m.path); const zip = new JSZip(); for (const f of files) zip.file(f.rel, f.data); await loadMod(zip, m.name, m.path, 'folder'); }
    else { const data = await APP.readFile(m.path); await openZipBytes(data, m.name, m.path); }
  } catch (e) { status('Couldn’t open ' + m.name + ': ' + cleanErr(e), 'err'); }
}
async function openZipFile(file, path) {
  if (!/\.zip$/i.test(file.name)) { status('That isn’t a .zip file. FS25 mods are zip archives.', 'err'); return; }
  if (unsaved() && !confirmDiscard()) return;
  setView('mods'); status('Opening ' + file.name + '…', 'busy'); await tick();
  let zip; try { zip = await JSZip.loadAsync(file); } catch (e) { status('The zip couldn’t be opened: ' + e.message, 'err'); return; }
  await loadMod(zip, file.name, path, 'zip');
}
async function openZipBytes(data, name, path) {
  let zip; try { zip = await JSZip.loadAsync(data); } catch (e) { status('The zip couldn’t be opened: ' + e.message, 'err'); return; }
  await loadMod(zip, name, path, 'zip');
}
let discardArmed = 0;
function confirmDiscard() { // no confirm() dialogs: second click within 6 s continues
  if (Date.now() - discardArmed < 6000) return true;
  discardArmed = Date.now(); toast('You have unsaved changes in the open mod. Click again to discard them, or save first.', 6000); return false;
}
async function loadMod(zip, name, path, kind) {
  const names = Object.keys(zip.files).filter(n => !zip.files[n].dir);
  const md = names.filter(n => /(^|\/)moddesc\.xml$/i.test(n)).sort((a, b) => a.length - b.length)[0];
  if (!md) { status('No modDesc.xml found, so this isn’t an FS25 mod. If it’s a pack of several zips, unzip it first.', 'err'); return; }
  const prefix = md.slice(0, md.length - 'modDesc.xml'.length);
  const files = new Map(); let n = 0;
  const want = names.filter(p => p.startsWith(prefix) && /\.(xml|i3d|shapes|dds)$/i.test(p));
  for (const p of want) { files.set(p.slice(prefix.length), await zip.files[p].async('uint8array')); if (++n % 25 === 0) { status(`Reading files ${n}/${want.length}…`, 'busy'); await tick(); } }
  status('Reading the 3D models…', 'busy'); await tick();
  let analysis; const logs = [];
  try { analysis = Core.analyzeMod(files, m => logs.push(m)); } catch (e) { status('Couldn’t read this mod: ' + e.message, 'err'); return; }
  let title = name.replace(/\.zip$/i, ''), icon = null;
  try {
    const t = new TextDecoder().decode(files.get('modDesc.xml'));
    const m = t.match(/<title>[\s\S]*?<en>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/en>/i); if (m) title = m[1].trim();
    const ic = t.match(/<iconFilename>\s*([^<]+?)\s*<\/iconFilename>/i); if (ic) icon = files.get(Core.normPath(ic[1].replace(/\.(png|tga)$/i, '.dds'))) || null;
  } catch (e) {}
  const entries = names.filter(p => p.startsWith(prefix)).map(p => ({ rel: p.slice(prefix.length), size: zip.files[p]._data && zip.files[p]._data.uncompressedSize || 0 }));
  if (S.viewer) { S.viewer.dispose(); S.viewer = null; } loadedModel = null; weldCache = new Map(); partCache = new Map();
  S.mod = { zip, name, path, kind, prefix, files, entries, analysis, title, icon, logs, edits: new Map(), groups: new Map(), textEdits: new Map(), thumbs: new Map(), fileSel: null, stickers: [], plates: [], models: listModels(files), place: null, renames: new Map(), storeNames: new Map(), storeBrands: new Map(), storeYears: new Map(), shopLogos: new Map(), specs: new Map() }; try { showRevertButton(); } catch (e) {}
  status(null);
  $('modTitle').textContent = title; $('modFile').textContent = (path || name) + (logs.length ? ' · some models couldn’t be read' : '');
  const ic = $('modIcon'); ic.getContext('2d').clearRect(0, 0, 64, 64); if (icon) drawIcon(ic, icon);
  $('navMod').hidden = false; $('navModName').textContent = title; $('saveMsg').hidden = true;
  $('cntOptions').textContent = analysis.groups.length || ''; $('cntTex').textContent = analysis.textures.length; $('cntFiles').textContent = entries.length;
  renderOpts(); $('saveCopy').checked = $('saveCopyDefault').checked; showCopyName(); setView('mod'); setTab(analysis.textures.some(isLikely) || !analysis.groups.length ? 'logos' : 'options'); updateChanges();
}
$('btnCloseMod').onclick = () => { if (unsaved() && !confirmDiscard()) return; if (S.viewer) { S.viewer.dispose(); S.viewer = null; } S.mod = null; $('navMod').hidden = true; setView('mods'); };
window.addEventListener('beforeunload', e => { if (unsaved() && !APP) { e.preventDefault(); e.returnValue = ''; } });

/* ================= logo library ================= */
function idb() { return new Promise((res) => { try { const r = indexedDB.open('farm-decal-swapper', 2); // v2 adds "pictures"; existing logos are kept
  r.onupgradeneeded = () => { const db = r.result; if (!db.objectStoreNames.contains('library')) db.createObjectStore('library', { keyPath: 'id' }); if (!db.objectStoreNames.contains('pictures')) db.createObjectStore('pictures', { keyPath: 'id' }); };
  r.onsuccess = () => res(r.result); r.onerror = () => res(null); } catch (e) { res(null); } }); }
async function picAll() { const db = await idb(); if (!db) return []; return new Promise(res => { try { const q = db.transaction('pictures').objectStore('pictures').getAll(); q.onsuccess = () => res(q.result || []); q.onerror = () => res([]); } catch (e) { res([]); } }); }
async function picPut(rec) { const db = await idb(); if (!db) return; try { db.transaction('pictures', 'readwrite').objectStore('pictures').put(rec); } catch (e) {} }
async function picDel(id) { const db = await idb(); if (!db) return; try { db.transaction('pictures', 'readwrite').objectStore('pictures').delete(id); } catch (e) {} }
async function dbAll() { const db = await idb(); if (!db) return null; return new Promise(res => { try { const q = db.transaction('library').objectStore('library').getAll(); q.onsuccess = () => res(q.result || []); q.onerror = () => res(null); } catch (e) { res(null); } }); }
async function dbPut(rec) { const db = await idb(); if (!db) return; try { db.transaction('library', 'readwrite').objectStore('library').put(rec); } catch (e) {} }
async function dbDel(id) { const db = await idb(); if (!db) return; try { db.transaction('library', 'readwrite').objectStore('library').delete(id); } catch (e) {} }
function trimCanvas(c) {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (d[(y * c.width + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0 || (x0 === 0 && y0 === 0 && x1 === c.width - 1 && y1 === c.height - 1)) return c;
  const o = document.createElement('canvas'); o.width = x1 - x0 + 1; o.height = y1 - y0 + 1; o.getContext('2d').drawImage(c, -x0, -y0); return o;
}
function edgeIsClear(c) {
  const W = c.width, H = c.height, d = c.getContext('2d').getImageData(0, 0, W, H).data; let n = 0, t = 0;
  const chk = (x, y) => { n++; if (d[(y * W + x) * 4 + 3] < 24) t++; };
  for (let x = 0; x < W; x += Math.max(1, W >> 7)) { chk(x, 0); chk(x, H - 1); }
  for (let y = 0; y < H; y += Math.max(1, H >> 7)) { chk(0, y); chk(W - 1, y); }
  return t / n > .6;
}
const logoById = id => S.lib.find(l => l.id === id) || S.lib[0] || null;
const newId = () => 'logo-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
async function addLogo(blob, name, opts = {}) {
  const raw = await blobToCanvas(blob);
  const rec = { id: opts.id || newId(), name: name || 'Logo', canvas: opts.canvas || trimCanvas(raw), original: blob, order: S.lib.length, cleaned: !!opts.cleaned, needsBg: !edgeIsClear(raw) && !opts.cleaned };
  S.lib.push(rec); return rec;
}
async function saveRec(rec) { const image = await canvasBlob(rec.canvas); await dbPut({ id: rec.id, name: rec.name, order: rec.order, image, original: rec.original, cleaned: rec.cleaned, recipe: rec.recipe || null, folder: rec.folder || '' }); }
async function addLogoFiles(files) {
  let last = null;
  for (const f of files) {
    try { last = await addLogo(f, f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim()); await saveRec(last); }
    catch (err) { toast(`“${f.name}” couldn’t be read. Use a PNG, WebP, JPG or SVG.`); }
  }
  renderLib(); refreshLogos();
  if (last && files.length === 1 && last.needsBg) openBg(last);
  else if (files.length) toast(`${files.length} logo${files.length === 1 ? '' : 's'} added.`);
}
$('upLogo').addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; addLogoFiles(f); });
const thumbCache = new WeakMap();
function thumbURL(c, w = 480, h = 240) { let u = thumbCache.get(c); if (u) return u; const t = document.createElement('canvas'), s = Math.min(1, w / c.width, h / c.height); t.width = Math.max(1, Math.round(c.width * s)); t.height = Math.max(1, Math.round(c.height * s)); const g = t.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, t.width, t.height); u = t.toDataURL(); thumbCache.set(c, u); return u; }
function renderLib() {
  const box = $('lib'); box.innerHTML = '';
  $('navLibCount').textContent = S.lib.length || '';
  if (!S.lib.length) { box.innerHTML = '<div class="empty" style="grid-column:1/-1">Your library is empty. Use <b>Add logos</b> to bring in your farm logo and any brands you want, or drop image files here.</div>'; return; }
  const sel = LIB.sel;
  for (const id of [...sel]) if (!S.lib.some(l => l.id === id)) sel.delete(id);
  libSelUI(); drawFolderChips();
  // with folders and nothing picked, show each folder under its own heading
  const grouped = !LIB.folder && libFolders().length && !($('libSearch').value || '').trim();
  const order = grouped ? [...libFolders().map(([f]) => f), ''].flatMap(f => S.lib.filter(l => folderOf(l) === f).map(l => [l, f])) : S.lib.map(l => [l, null]);
  let lastF;
  order.forEach(([l, gf]) => {
    const i = S.lib.indexOf(l);
    if (!libShown(l)) return;
    if (grouped && gf !== lastF) { lastF = gf; const h = document.createElement('h3'); h.className = 'libhead'; h.textContent = gf || 'No folder'; box.appendChild(h); }
    const el = document.createElement('div'); el.className = 'libcard' + (sel.has(l.id) ? ' sel' : '') + (LIB.dupes.has(l.id) ? ' dupe' : '');
    el.innerHTML = `<div class="pv checker"><img alt=""></div><div class="body"><input type="text" aria-label="Logo name"><span class="dim"></span>
      <div class="acts"><button type="button" class="btn small" data-a="edit" hidden>Edit in Logo maker</button><button type="button" class="btn small" data-a="bg">Remove background</button><button type="button" class="btn small" data-a="up" aria-label="Move earlier">←</button><button type="button" class="btn small" data-a="down" aria-label="Move later">→</button><button type="button" class="btn small danger" data-a="del">Delete</button></div></div>`;
    el.querySelector('img').src = thumbURL(l.canvas);
    if (LIB.selecting) { const cb = document.createElement('input'); cb.type = 'checkbox'; cb.className = 'selbox'; cb.checked = sel.has(l.id); cb.setAttribute('aria-label', 'Select ' + l.name);
      cb.onchange = () => { if (cb.checked) sel.add(l.id); else sel.delete(l.id); el.classList.toggle('sel', cb.checked); libSelUI(); }; el.prepend(cb);
      el.querySelector('.pv').onclick = () => { cb.checked = !cb.checked; cb.onchange(); }; }
    const png = document.createElement('button'); png.type = 'button'; png.className = 'btn small'; png.dataset.a = 'png'; png.textContent = 'Save PNG';
    png.onclick = async () => { try { const r = await offerFile(Core.slug(l.name) + '.png', await canvasBlob(l.canvas), 'png'); if (r === 'saved') toast('Saved ' + l.name + '.png'); } catch (e) { toast('Couldn’t save: ' + e.message); } };
    el.querySelector('.acts').prepend(png);
    const nm = el.querySelector('input[type=text]'); nm.value = l.name;
    const fo = document.createElement('input'); fo.type = 'text'; fo.className = 'folder'; fo.placeholder = 'Folder'; fo.setAttribute('list', 'folderNames'); fo.setAttribute('aria-label', 'Folder'); fo.value = folderOf(l);
    fo.addEventListener('change', () => { l.folder = fo.value.trim(); saveRec(l); renderLib(); refreshLogos(); }); nm.after(fo);
    nm.addEventListener('change', () => { l.name = nm.value.trim() || 'Logo'; nm.value = l.name; saveRec(l); refreshLogos();
      if (APP && usesOf(l).some(u => (u.logos[l.id].xmls || []).length && u.logos[l.id].name !== l.name)) openUses(l); }); // offer to rename it in the shops of mods that have it
    const nUse = usesOf(l).length;
    if (nUse) { const ub = document.createElement('button'); ub.type = 'button'; ub.className = 'linkish'; ub.textContent = `Used in ${nUse} mod${nUse === 1 ? '' : 's'}`; ub.onclick = () => openUses(l); el.querySelector('.dim').after(ub); }
    else if (APP) { const ub = document.createElement('button'); ub.type = 'button'; ub.className = 'linkish'; ub.textContent = 'Which mods use it?'; ub.onclick = () => openUses(l); el.querySelector('.dim').after(ub); }
    el.querySelector('.dim').textContent = `${l.canvas.width} × ${l.canvas.height} px` + (l.needsBg && !l.cleaned ? ' · has a solid background' : '') + (l.cleaned ? ' · background removed' : '');
    el.querySelector('[data-a=bg]').onclick = () => openBg(l);
    if (l.recipe) { const eb = el.querySelector('[data-a=edit]'); eb.hidden = false; eb.onclick = () => lmEdit(l); el.querySelector('[data-a=bg]').hidden = true; }
    const move = d => { const j = i + d; if (j < 0 || j >= S.lib.length) return; S.lib.splice(i, 1); S.lib.splice(j, 0, l); S.lib.forEach((x, k) => { x.order = k; saveRec(x); }); renderLib(); refreshLogos(); };
    el.querySelector('[data-a=up]').onclick = () => move(-1); el.querySelector('[data-a=up]').disabled = i === 0;
    el.querySelector('[data-a=down]').onclick = () => move(1); el.querySelector('[data-a=down]').disabled = i === S.lib.length - 1;
    el.querySelector('[data-a=del]').onclick = () => {
      S.lib.splice(i, 1); dbDel(l.id); S.lib.forEach((x, k) => x.order = k);
      if (S.mod) { for (const ed of S.mod.edits.values()) if (ed.logo === l.id) ed.logo = S.lib[0] ? S.lib[0].id : null; for (const g of S.mod.groups.values()) g.logos = g.logos.filter(x => x !== l.id); }
      renderLib(); refreshLogos(); toast(`Deleted “${l.name}”.`);
    };
    box.appendChild(el);
  });
}
/* ---- My pictures: photos, screenshots and 3D views for the Logo maker ---- */
S.pics = [];
function plainEdgeShare(c) { // how much of the border is one colour (a plain backdrop)
  const W = c.width, H = c.height, d = c.getContext('2d').getImageData(0, 0, W, H).data, bg = edgeColor(c); let n = 0, k = 0;
  const at = (x, y) => { const i = (y * W + x) * 4; if (d[i + 3] < 128) { k++; n++; return; } n++; if (Math.hypot(d[i] - bg[0], d[i + 1] - bg[1], d[i + 2] - bg[2]) < 40) k++; };
  for (let x = 0; x < W; x += 2) { at(x, 0); at(x, H - 1); } for (let y = 0; y < H; y += 2) { at(0, y); at(W - 1, y); } return k / n;
}
function fitPic(c, max = 1600) { const k = Math.min(1, max / Math.max(c.width, c.height)); if (k === 1) return c; const o = document.createElement('canvas'); o.width = Math.round(c.width * k); o.height = Math.round(c.height * k); const g = o.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, o.width, o.height); return o; }
async function addPicture(canvas, name, opts = {}) {
  let c = fitPic(canvas), cut = edgeIsClear(c);
  if (!cut && opts.autoCut !== false && plainEdgeShare(c) > 0.7) { c = trimCanvas(removeBackground(c, edgeColor(c), 40, 14, false)); cut = true; } // plain backdrop: cut it out
  const rec = { id: 'pic' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: name || 'Picture', canvas: c, cut, order: S.pics.length };
  S.pics.push(rec); await picPut({ id: rec.id, name: rec.name, image: await canvasBlob(c), cut, order: rec.order }); return rec;
}
async function loadPictures() { for (const r of (await picAll()).sort((a, b) => a.order - b.order)) { try { const c = await blobToCanvas(r.image); S.pics.push({ id: r.id, name: r.name, canvas: c, cut: r.cut, order: r.order }); } catch (e) {} } }
function renderPics() {
  const box = $('picGrid'); if (!box) return; box.innerHTML = '';
  if (!S.pics.length) box.innerHTML = '<div class="empty" style="grid-column:1/-1">No pictures yet. Add photos of your own equipment, animals or buildings, or in-game screenshots. You can also save the 3D view of any mod from the Logo maker.</div>';
  S.pics.forEach((p, i) => {
    const el = document.createElement('div'); el.className = 'libcard';
    el.innerHTML = `<div class="pv checker"><img alt=""></div><div class="body"><input type="text" aria-label="Picture name"><span class="dim"></span><div class="acts"><button type="button" class="btn small" data-a="use">Use in Logo maker</button><button type="button" class="btn small danger" data-a="del">Delete</button></div></div>`;
    el.querySelector('img').src = thumbURL(p.canvas); const nm = el.querySelector('input'); nm.value = p.name;
    nm.addEventListener('change', async () => { p.name = nm.value.trim() || 'Picture'; nm.value = p.name; await picPut({ id: p.id, name: p.name, image: await canvasBlob(p.canvas), cut: p.cut, order: p.order }); renderMakerPics(); });
    el.querySelector('.dim').textContent = `${p.canvas.width} × ${p.canvas.height} px · ${p.cut ? 'background cut out' : 'with background'}`;
    el.querySelector('[data-a=use]').onclick = () => { setView('maker'); lmUsePicture(p); };
    el.querySelector('[data-a=del]').onclick = () => { S.pics.splice(i, 1); picDel(p.id); renderPics(); renderMakerPics(); toast(`Deleted “${p.name}”.`); };
    box.appendChild(el);
  });
  $('picCount').textContent = S.pics.length ? `(${S.pics.length})` : '';
}
$('upPic').addEventListener('change', async e => { const files = [...e.target.files]; e.target.value = ''; let n = 0;
  for (const f of files) { try { await addPicture(await blobToCanvas(f), f.name.replace(/\.[^.]+$/, '')); n++; } catch (err) { toast(`“${f.name}” couldn’t be opened.`); } }
  renderPics(); renderMakerPics(); if (n) toast(`${n} picture${n === 1 ? '' : 's'} added.`); });
function refreshLogos() { if (LM.ready) fillLogoPic(); brandUI(); if (S.mod) { renderOpts(); repaintCards(); updateChanges(); if (S.mod.place) { fillPlaceLogos(); drawStickers(); } } if (S.current) { refreshEditorLogos(); drawEditor(); } }

/* ---- which mods use each logo, and updating them after the logo changes ---- */
function logoUses() { try { return JSON.parse(store.get('logoUses') || '{}'); } catch (e) { return {}; } }
function noteLogoUses(path, name, prefix, changed) {
  const M = S.mod, logos = {};
  const add = (id, k, v) => { const l = logoById(id); if (!l) return; const e = logos[id] || (logos[id] = { stickers: [], other: 0, aspect: +(l.canvas.width / l.canvas.height).toFixed(4) }); if (k === 'sticker') { if (!e.stickers.includes(v)) e.stickers.push(v); } else e.other++; };
  for (const c of changed) if (c.logo) add(c.logo, 'sticker', prefix + c.rel);
  for (const [, ed] of M.edits) if (ed.mode === 'logo' && ed.logo && ed.regions.some(r => r.on)) add(ed.logo, 'other');
  for (const [k, g] of M.groups) if (g.on) for (const id of g.logos) add(id, 'other');
  for (const [, st] of M.shopLogos || []) if (st.on) for (const id of st.logos) add(id, 'other');
  // where the shop shows each logo's name (choices named after it), so a renamed logo can rename them too
  const xmls = changed.filter(c => /\.xml$/i.test(c.rel) && !/moddesc\.xml$/i.test(c.rel)).map(c => [prefix + c.rel, new TextDecoder().decode(c.data)]);
  for (const [id, e] of Object.entries(logos)) { const l = logoById(id), q = 'name="' + l.name.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;') + '"';
    e.name = l.name; e.xmls = xmls.filter(([, t]) => t.includes(q)).map(([k]) => k); }
  const all = logoUses(); for (const k of Object.keys(all)) if (all[k].path === M.path && k !== path) delete all[k]; // the original moved away: its uses moved to the copy
  if (Object.keys(logos).length) all[path] = { path, name, t: Date.now(), logos: Object.assign((all[path] || {}).logos || {}, logos) }; else delete all[path];
  store.set('logoUses', JSON.stringify(all)); renderLib();
}
function usesOf(l) { return Object.values(logoUses()).filter(u => u.logos && u.logos[l.id]); }
const USES = { logo: null };
function openUses(l) {
  USES.logo = l; const list = usesOf(l), box = $('usesList'); box.innerHTML = '';
  $('usesHead').textContent = `Mods with “${l.name}”`;
  $('usesWhat').textContent = list.length ? `Saved with this logo in ${list.length} mod${list.length === 1 ? '' : 's'}.` : 'No saved mods with this logo yet. Click Look in my mods folder to find ones saved before the app kept track.';
  for (const u of list) { const e = u.logos[l.id], row = document.createElement('div'); row.className = 'fixrow';
    const parts = []; if (e.stickers.length) parts.push(`${e.stickers.length} placed-logo picture${e.stickers.length === 1 ? '' : 's'}`); if (e.other) parts.push(`${e.other} texture or shop choice${e.other === 1 ? '' : 's'}`);
    row.innerHTML = '<div style="min-width:0"><div class="t"></div><div class="m muted"></div></div>'; row.querySelector('.t').textContent = u.name; row.querySelector('.m').textContent = parts.join(' · ') + (u.t ? ' · saved ' + new Date(u.t).toLocaleDateString() : ''); box.appendChild(row); }
  const renamed = u => { const e = u.logos[l.id]; return e.name && e.name !== l.name && e.xmls && e.xmls.length; };
  const can = list.some(u => u.logos[l.id].stickers.length || renamed(u)), other = list.some(u => u.logos[l.id].other);
  if (list.some(renamed)) $('usesWhat').textContent += ` The shop still calls it “${list.find(renamed).logos[l.id].name}” there: updating renames those shop choices to “${l.name}”.`;
  $('usesUpdate').hidden = !can || !APP; $('usesScan').hidden = !APP;
  $('usesNote').textContent = (can ? 'Update these mods puts the current version of the logo in place of the old one in their placed logos (each mod is backed up first). ' : '') +
    (other ? 'Logos painted into a mod’s own textures or decal shop choices can’t be swapped from here (their shop names can): open that mod and apply the logo again for the new picture.' : '');
  $('usesDlg').hidden = false;
}
$('usesClose').onclick = () => { $('usesDlg').hidden = true; };
$('usesScan').onclick = async () => { // mods saved before the app kept track: their placed-logo picture is named after the logo
  const l = USES.logo; if (!l) return; const want = `custom_decals/${Core.slug(l.name).toLowerCase()}_sticker.dds`, all = logoUses(); let found = 0;
  $('usesScan').disabled = true; $('usesWhat').textContent = 'Looking through your mods…';
  for (const m of S.mods.filter(m => m.kind === 'zip')) { const names = await APP.zipNames(m.path); if (!names) continue;
    const hits = names.filter(n => n.toLowerCase().endsWith(want)); if (!hits.length) continue; found++;
    const u = all[m.path] || (all[m.path] = { path: m.path, name: m.name, t: m.mtime || 0, logos: {} }); const e = u.logos[l.id] || (u.logos[l.id] = { stickers: [], other: 0, aspect: +(l.canvas.width / l.canvas.height).toFixed(4) });
    for (const h of hits) if (!e.stickers.includes(h)) e.stickers.push(h); }
  store.set('logoUses', JSON.stringify(all)); $('usesScan').disabled = false; openUses(l); renderLib();
  toast(found ? `Found it in ${found} mod${found === 1 ? '' : 's'}.` : 'No other mods in your mods folder have this logo as a placed logo.');
};
function ddsSize(u8) { const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); return u8.length > 20 && v.getUint32(0, true) === 0x20534444 ? { h: v.getUint32(12, true), w: v.getUint32(16, true) } : null; }
$('usesUpdate').onclick = async () => {
  const l = USES.logo; if (!l) return; const list = usesOf(l).filter(u => u.logos[l.id].stickers.length || (u.logos[l.id].name && u.logos[l.id].name !== l.name && (u.logos[l.id].xmls || []).length));
  if (APP.gameRunning && await APP.gameRunning()) { toast('Close the game first: it keeps mods open while it runs.'); return; }
  $('usesUpdate').disabled = true; let done = 0, stretched = 0; const failed = [];
  for (const u of list) {
    try {
      $('usesWhat').textContent = `Updating ${u.name}…`; await tick();
      const z = await JSZip.loadAsync(await APP.readFile(u.path)), e = u.logos[l.id]; let n = 0;
      if (e.name && e.name !== l.name) for (const x of e.xmls || []) { const f = z.file(x); if (!f) continue; // shop choices named after the logo get its new name
        const ea = v => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'), raw = await f.async('uint8array'), bom = raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF;
        const t = new TextDecoder().decode(raw).replace(/^\uFEFF/, ''), t2 = t.split('name="' + ea(e.name) + '"').join('name="' + ea(l.name) + '"');
        if (t2 !== t) { z.file(x, new TextEncoder().encode((bom ? '\uFEFF' : '') + t2)); n++; } }
      if (e.name !== l.name) e.name = l.name;
      for (const rel of e.stickers) { const f = z.file(rel); if (!f) continue; const sz = ddsSize(await f.async('uint8array')); if (!sz) continue;
        const c = document.createElement('canvas'); c.width = sz.w; c.height = sz.h; const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(l.canvas, 0, 0, sz.w, sz.h);
        z.file(rel, Core.encodeDDS(g.getImageData(0, 0, sz.w, sz.h).data, sz.w, sz.h, quality())); n++; }
      if (!n) { failed.push(u.name + ' (nothing of this logo found in it)'); continue; }
      if (e.aspect && Math.abs(l.canvas.width / l.canvas.height - e.aspect) / e.aspect > 0.05) stretched++;
      const data = new Uint8Array(await (await z.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } })).arrayBuffer());
      const dir = u.path.replace(/[\\/][^\\/]+$/, ''), name = u.path.slice(dir.length + 1);
      const w = await APP.writeNewZip({ dir, name, data, overwrite: true, backup: true }); if (!w || !w.saved) throw new Error('not saved');
      e.aspect = +(l.canvas.width / l.canvas.height).toFixed(4); u.t = Date.now(); done++;
    } catch (err) { failed.push(u.name + ' (' + cleanErr(err) + ')'); }
  }
  const all = logoUses(); for (const u of list) if (all[u.path]) all[u.path] = Object.assign(all[u.path], { t: u.t, logos: Object.assign(all[u.path].logos, { [l.id]: u.logos[l.id] }) }); store.set('logoUses', JSON.stringify(all));
  $('usesUpdate').disabled = false; openUses(l);
  toast(`Updated ${done} mod${done === 1 ? '' : 's'}.` + (stretched ? ` The logo’s shape changed, so it may look stretched in ${stretched}: place it again there if it does.` : '') + (failed.length ? ` Not updated: ${failed.join(', ')}.` : ''));
};
/* ---- library tools: search, select several, find duplicates ---- */
function libSelUI() {
  const n = LIB.sel.size; $('libSelect').setAttribute('aria-pressed', LIB.selecting); $('libSelect').textContent = LIB.selecting ? 'Done' : 'Select';
  $('libSelInfo').hidden = !LIB.selecting; $('libSelInfo').textContent = `${n} selected`; $('libSelAll').hidden = !LIB.selecting; $('libDelSel').hidden = !LIB.selecting; $('libDelSel').disabled = !n;
}
$('libSearch').addEventListener('input', () => renderLib());
$('libSelect').onclick = () => { LIB.selecting = !LIB.selecting; if (!LIB.selecting) { LIB.sel.clear(); LIB.dupes.clear(); } renderLib(); };
$('libSelAll').onclick = () => { for (const l of S.lib) if (libShown(l)) LIB.sel.add(l.id); renderLib(); };
$('libAutoFolders').onclick = async () => { // "Cypress Bend Trucking - Crest" goes in "Cypress Bend Trucking"; "CAT (black)" in "CAT"
  let n = 0; const auto = new Set();
  for (const l of S.lib) { if (folderOf(l)) continue; let f = l.name.split(' - ')[0].replace(/\s*\([^)]*\)\s*$/, '').replace(/[_]+/g, ' ').trim(); if (!f || f === l.name.trim() && !/\(/.test(l.name)) { /* a single name: still a folder of its own name */ }
    if (f) { l.folder = f; auto.add(l); n++; } }
  // a folder with just one logo isn't much use: join it to a folder its name starts with, if there is one
  const fs = libFolders();
  for (const l of auto) { const f = folderOf(l); if (fs.find(([x]) => x === f)[1] > 1) { await saveRec(l); continue; } const host = fs.filter(([x, c]) => c > 1 && x !== f && f.toLowerCase().startsWith(x.toLowerCase())).sort((a, b) => b[0].length - a[0].length)[0];
    l.folder = host ? host[0] : ''; await saveRec(l); }
  renderLib(); refreshLogos(); n = [...auto].filter(l => folderOf(l)).length; toast(n ? `Sorted ${n} logo${n === 1 ? '' : 's'} into folders by name. Change any folder on the logo itself.` : 'Every logo already has a folder.');
};
$('libDelSel').onclick = async () => {
  const gone = S.lib.filter(l => LIB.sel.has(l.id)); if (!gone.length) return;
  for (const l of gone) await dbDel(l.id);
  S.lib = S.lib.filter(l => !LIB.sel.has(l.id)); S.lib.forEach((x, k) => { x.order = k; });
  if (S.mod) { const keep = new Set(S.lib.map(l => l.id)); for (const ed of S.mod.edits.values()) if (ed.logo && !keep.has(ed.logo)) ed.logo = S.lib[0] ? S.lib[0].id : null; for (const g of S.mod.groups.values()) g.logos = g.logos.filter(x => keep.has(x)); }
  LIB.sel.clear(); LIB.dupes.clear(); renderLib(); refreshLogos(); toast(`Deleted ${gone.length} logo${gone.length === 1 ? '' : 's'}.`);
};
function logoPrint(l) { // a tiny greyscale copy for spotting the same picture at different sizes
  if (l._print && l._print.c === l.canvas) return l._print.v;
  const m = document.createElement('canvas'); m.width = m.height = 96; const mg = m.getContext('2d'); mg.imageSmoothingQuality = 'high'; mg.drawImage(l.canvas, 0, 0, 96, 96); // two steps, so big and small copies shrink alike
  const c = document.createElement('canvas'); c.width = c.height = 24; const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(m, 0, 0, 24, 24);
  const d = g.getImageData(0, 0, 24, 24).data, v = new Float32Array(576 * 7); // colour and how colourful it is: a grey or white version is not a duplicate
  for (let i = 0; i < 576; i++) { const a = d[i * 4 + 3] / 255, r = d[i * 4] * a, gg = d[i * 4 + 1] * a, b = d[i * 4 + 2] * a, mean = (r + gg + b) / 3;
    v.set([r, gg, b, (r - mean) * 3, (gg - mean) * 3, (b - mean) * 3, a * 255], i * 7); }
  l._print = { c: l.canvas, v }; return v;
}
$('libDupes').onclick = () => {
  // logos that show the same picture (any size): keep the biggest of each set, select the others
  const groups = [], used = new Set();
  for (const a of S.lib) { if (used.has(a.id)) continue; const pa = logoPrint(a), ra = a.canvas.width / a.canvas.height, g = [a];
    for (const b of S.lib) { if (b === a || used.has(b.id)) continue; if (Math.abs(b.canvas.width / b.canvas.height - ra) > ra * 0.04) continue;
      const pb = logoPrint(b); let diff = 0, n = 0; // average difference over the pixels either logo covers
      for (let i = 0; i < pa.length; i += 7) { if (pa[i + 6] < 8 && pb[i + 6] < 8) continue; n++; let dc = 0, dk = 0;
        for (const k of [0, 1, 2, 6]) dc += Math.abs(pa[i + k] - pb[i + k]); for (const k of [3, 4, 5]) dk += Math.abs(pa[i + k] - pb[i + k]); diff += dc / 4 + dk / 3; }
      if (n && diff / n < 15) { g.push(b); used.add(b.id); } }
    if (g.length > 1) { used.add(a.id); groups.push(g); } }
  LIB.sel.clear(); LIB.dupes.clear();
  for (const g of groups) { g.sort((x, y) => (y.recipe ? 1 : 0) - (x.recipe ? 1 : 0) || y.canvas.width * y.canvas.height - x.canvas.width * x.canvas.height); g.slice(1).forEach(l => { LIB.sel.add(l.id); LIB.dupes.add(l.id); }); }
  LIB.selecting = true; $('libSearch').value = ''; renderLib();
  toast(groups.length ? `Found ${LIB.sel.size} duplicate${LIB.sel.size === 1 ? '' : 's'}. The biggest (or editable) copy of each is kept; check the ticked ones, then Delete selected.` : 'No duplicates found.');
};
/* ---- library packs (zip of PNGs + names) ---- */
async function libraryPack() {
  const z = new JSZip(), meta = [];
  for (const l of S.lib) { const f = `logos/${Core.slug(l.name)}_${l.id.slice(-4)}.png`; z.file(f, await canvasBlob(l.canvas)); meta.push({ name: l.name, file: f, order: l.order, recipe: l.recipe || undefined, folder: l.folder || undefined }); }
  const pics = []; for (const p of S.pics) { const f = `pictures/${Core.slug(p.name)}_${p.id.slice(-4)}.png`; z.file(f, await canvasBlob(p.canvas)); pics.push({ name: p.name, file: f, cut: p.cut }); }
  z.file('library.json', JSON.stringify({ app: 'Farm Decal Swapper', version: 1, logos: meta, pictures: pics }, null, 2));
  return z.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}
$('btnExportPack').onclick = async () => {
  if (!S.lib.length) { toast('Your library is empty.'); return; }
  const blob = await libraryPack();
  try { const r = await offerFile('logo-library.zip', blob, 'zip'); if (r === 'saved') toast('Library exported.'); } catch (e) { toast('Couldn’t save: ' + e.message); }
};
$('btnImportPack').onclick = () => $('packIn').click();
$('packIn').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const z = await JSZip.loadAsync(f), metaF = z.file('library.json'); let list, picList = [];
    if (metaF) { const meta = JSON.parse(await metaF.async('string')); list = meta.logos || []; picList = meta.pictures || []; }
    else list = Object.keys(z.files).filter(n => /\.(png|webp|jpe?g)$/i.test(n)).map(n => ({ name: baseName(n).replace(/\.[^.]+$/, ''), file: n }));
    // add to the library, or swap the whole library for the pack (after keeping a copy of it)
    let mode = 'add';
    if (S.lib.length) {
      $('importWhat').textContent = `This pack has ${list.length} logo${list.length === 1 ? '' : 's'}${picList.length ? ` and ${picList.length} picture${picList.length === 1 ? '' : 's'}` : ''}. Your library has ${S.lib.length}.`;
      $('importDlg').hidden = false;
      mode = await new Promise(r => { $('importAdd').onclick = () => r('add'); $('importReplace').onclick = () => r('replace'); $('importCancel').onclick = () => r(null); });
      $('importDlg').hidden = true; if (!mode) return;
    }
    if (mode === 'replace') {
      const backup = await libraryPack(), name = `Logo library before import ${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.zip`;
      let kept = null;
      try { if (APP && APP.writeNewZip) { const dir = await APP.backupDir(), w = await APP.writeNewZip({ dir, name, data: new Uint8Array(await backup.arrayBuffer()) }); if (w && w.saved) kept = w.path; }
        else if (await offerFile(name, backup, 'zip') === 'saved') kept = name; } catch (err) { console.warn(err); }
      if (!kept) { toast('Couldn’t keep a copy of your library, so nothing was replaced.'); return; }
      for (const l of S.lib) await dbDel(l.id); S.lib = [];
      toast('Your old library is kept in ' + kept);
    }
    let n = 0, skipped = 0;
    for (const it of list) { const zf = z.file(it.file); if (!zf) continue; const blob = new Blob([await zf.async('uint8array')], { type: 'image/png' }); const rec = await addLogo(blob, it.name, { cleaned: true });
      if (S.lib.some(l => l !== rec && l.name.toLowerCase() === rec.name.toLowerCase() && l.canvas.width === rec.canvas.width && l.canvas.height === rec.canvas.height)) { S.lib.pop(); skipped++; continue; } // already have it
      rec.needsBg = false; rec.recipe = it.recipe || null; rec.folder = it.folder || ''; await saveRec(rec); n++; }
    let np = 0; for (const it of picList) { const zf = z.file(it.file); if (!zf) continue; const c = await blobToCanvas(new Blob([await zf.async('uint8array')], { type: 'image/png' }));
      if (S.pics.some(p => p.name.toLowerCase() === String(it.name).toLowerCase() && p.canvas.width === c.width && p.canvas.height === c.height)) { skipped++; continue; } const rec = await addPicture(c, it.name, { autoCut: false }); rec.cut = !!it.cut; await picPut({ id: rec.id, name: rec.name, image: await canvasBlob(rec.canvas), cut: rec.cut, order: rec.order }); np++; }
    renderLib(); renderPics(); renderMakerPics(); refreshLogos(); toast(`${n} logo${n === 1 ? '' : 's'}${np ? ` and ${np} picture${np === 1 ? '' : 's'}` : ''} imported.${skipped ? ` ${skipped} you already had were skipped.` : ''}`);
  } catch (err) { toast('That file isn’t a logo pack: ' + err.message); }
});

/* ---- background remover ---- */
const BG = { rec: null, src: null, color: [255, 255, 255], view: 'after', result: null };
async function openBg(rec) {
  BG.rec = rec; BG.src = await blobToCanvas(rec.original); BG.view = 'after'; BG.color = edgeColor(BG.src);
  $('bgTitle').textContent = rec.name; $('bgRestore').hidden = !rec.cleaned; $('bgHoles').checked = false;
  $('bgInfo').textContent = `${BG.src.width} × ${BG.src.height} px · processed at full resolution`;
  if (edgeIsClear(BG.src)) $('bgInfo').textContent += ' · this image already has a see-through background';
  $('bgDlg').hidden = false; runBg();
}
function edgeColor(c) {
  const W = c.width, H = c.height, d = c.getContext('2d').getImageData(0, 0, W, H).data, bins = new Map();
  const add = (x, y) => { const i = (y * W + x) * 4; if (d[i + 3] < 128) return; const k = (d[i] >> 3) << 10 | (d[i + 1] >> 3) << 5 | (d[i + 2] >> 3); const b = bins.get(k) || [0, 0, 0, 0]; b[0]++; b[1] += d[i]; b[2] += d[i + 1]; b[3] += d[i + 2]; bins.set(k, b); };
  for (let x = 0; x < W; x++) { add(x, 0); add(x, H - 1); } for (let y = 0; y < H; y++) { add(0, y); add(W - 1, y); }
  let best = null; for (const b of bins.values()) if (!best || b[0] > best[0]) best = b;
  return best ? [best[1] / best[0], best[2] / best[0], best[3] / best[0]] : [255, 255, 255];
}
function removeBackground(src, bg, tol, soft, holes) {
  const W = src.width, H = src.height, ctx = src.getContext('2d'), im = ctx.getImageData(0, 0, W, H), d = im.data, N = W * H;
  const dist = new Float32Array(N);
  for (let p = 0, i = 0; p < N; p++, i += 4) { const dr = d[i] - bg[0], dg = d[i + 1] - bg[1], db = d[i + 2] - bg[2]; dist[p] = d[i + 3] < 8 ? 0 : Math.sqrt(dr * dr + dg * dg + db * db); }
  const lim = tol + soft, mask = new Uint8Array(N);
  if (holes) { for (let p = 0; p < N; p++) if (dist[p] <= lim) mask[p] = 1; }
  else {
    const q = new Int32Array(N); let h = 0, t = 0;
    const push = p => { if (!mask[p] && dist[p] <= lim) { mask[p] = 1; q[t++] = p; } };
    for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); } for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
    while (h < t) { const p = q[h++], x = p % W; if (x > 0) push(p - 1); if (x < W - 1) push(p + 1); if (p >= W) push(p - W); if (p < N - W) push(p + W); }
  }
  const out = ctx.createImageData(W, H), o = out.data;
  for (let p = 0, i = 0; p < N; p++, i += 4) {
    const a0 = d[i + 3] / 255; let a = a0;
    if (mask[p]) a = a0 * (soft > 0 ? Math.min(1, Math.max(0, (dist[p] - tol) / soft)) : 0);
    o[i + 3] = Math.round(a * 255);
    if (mask[p] && a > 0 && a < a0) { const k = a / a0; for (let c = 0; c < 3; c++) o[i + c] = Math.max(0, Math.min(255, bg[c] + (d[i + c] - bg[c]) / k)); }
    else { o[i] = d[i]; o[i + 1] = d[i + 1]; o[i + 2] = d[i + 2]; }
  }
  const c = document.createElement('canvas'); c.width = W; c.height = H; c.getContext('2d').putImageData(out, 0, 0); return c;
}
let bgTimer = null;
function runBg() {
  const tol = +$('bgTol').value, soft = +$('bgSoft').value; $('bgTolV').textContent = tol; $('bgSoftV').textContent = soft;
  const hx = '#' + BG.color.map(v => Math.round(v).toString(16).padStart(2, '0')).join(''); $('bgSwatch').style.background = hx; $('bgHex').textContent = hx;
  $('bgBefore').setAttribute('aria-pressed', BG.view === 'before'); $('bgAfter').setAttribute('aria-pressed', BG.view === 'after');
  clearTimeout(bgTimer); bgTimer = setTimeout(() => {
    BG.result = removeBackground(BG.src, BG.color, tol, soft, $('bgHoles').checked);
    const show = BG.view === 'after' ? BG.result : BG.src, cv = $('bgCanvas'), s = Math.min(1, 1400 / show.width, 1400 / show.height);
    cv.width = Math.round(show.width * s); cv.height = Math.round(show.height * s); const g = cv.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(show, 0, 0, cv.width, cv.height);
  }, 60);
}
['bgTol', 'bgSoft', 'bgHoles'].forEach(id => $(id).addEventListener('input', runBg));
$('bgBefore').onclick = () => { BG.view = 'before'; runBg(); };
$('bgAfter').onclick = () => { BG.view = 'after'; runBg(); };
$('bgCanvas').addEventListener('click', e => {
  const cv = $('bgCanvas'), b = cv.getBoundingClientRect(), x = Math.floor((e.clientX - b.left) / b.width * BG.src.width), y = Math.floor((e.clientY - b.top) / b.height * BG.src.height);
  const d = BG.src.getContext('2d').getImageData(Math.max(0, x - 1), Math.max(0, y - 1), 3, 3).data; let r = 0, g = 0, bb = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; bb += d[i + 2]; n++; } BG.color = [r / n, g / n, bb / n]; runBg();
});
$('bgCancel').onclick = () => { $('bgDlg').hidden = true; };
$('bgApply').onclick = async () => { clearTimeout(bgTimer); const rec = BG.rec; if (!BG.result) BG.result = removeBackground(BG.src, BG.color, +$('bgTol').value, +$('bgSoft').value, $('bgHoles').checked); rec.canvas = trimCanvas(BG.result); rec.cleaned = true; rec.needsBg = false; await saveRec(rec); $('bgDlg').hidden = true; renderLib(); refreshLogos(); toast(`Background removed from “${rec.name}”.`); };
$('bgRestore').onclick = async () => { const rec = BG.rec; rec.canvas = trimCanvas(await blobToCanvas(rec.original)); rec.cleaned = false; rec.needsBg = !edgeIsClear(rec.canvas); await saveRec(rec); $('bgDlg').hidden = true; renderLib(); refreshLogos(); };
$('bgDlg').addEventListener('click', e => { if (e.target === $('bgDlg')) $('bgCancel').click(); });

/* ================= drawing logos & pictures ================= */
// Draw a logo into a w×h box so it looks right when that box is shown at `aspect` (metres wide / tall) on the model.
function logoInto(w, h, aspect, id, margin) {
  const rec = logoById(id), L = rec && rec.canvas, c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  if (!L) return c;
  const xs = aspect ? (w / h) / aspect : 1, lw = L.width * xs, lh = L.height, m = margin / 100;
  const s = Math.min(c.width * (1 - 2 * m) / lw, c.height * (1 - 2 * m) / lh);
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
  g.drawImage(L, (c.width - lw * s) / 2, (c.height - lh * s) / 2, lw * s, lh * s); return c;
}
function pictureInto(w, h, aspect, img, fit) {
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  if (!img) return c; const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
  if (fit === 'stretch') { g.drawImage(img, 0, 0, c.width, c.height); return c; }
  const xs = aspect ? (w / h) / aspect : 1, iw = img.width * xs, ih = img.height;
  const s = fit === 'cover' ? Math.max(c.width / iw, c.height / ih) : Math.min(c.width / iw, c.height / ih);
  g.drawImage(img, (c.width - iw * s) / 2, (c.height - ih * s) / 2, iw * s, ih * s); return c;
}
function composite(base, W, H, ed) {
  const out = new Uint8ClampedArray(base);
  for (const r of ed.regions) {
    if (!r.on) continue;
    const x0 = Math.round(r.u0 * W), x1 = Math.round(r.u1 * W), y0 = Math.round((1 - r.v1) * H), y1 = Math.round((1 - r.v0) * H), w = x1 - x0, h = y1 - y0;
    if (w < 2 || h < 2) continue;
    if (ed.mode === 'hide' || ed.mode === 'paint') {
      const f = ed.mode === 'paint' ? hex(ed.paint) : [0, 0, 0], a = ed.mode === 'paint' ? 255 : 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * W + x) * 4; out[i] = f[0]; out[i + 1] = f[1]; out[i + 2] = f[2]; out[i + 3] = a; }
      continue;
    }
    if (ed.mode === 'image' && !ed.image) continue;
    if (ed.bg !== 'keep' || ed.mode === 'image' && ed.fit !== 'fit') {
      const f = ed.bg === 'fill' ? hex(ed.fill) : null;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * W + x) * 4; if (f) { out[i] = f[0]; out[i + 1] = f[1]; out[i + 2] = f[2]; out[i + 3] = 255; } else out[i + 3] = 0; }
    }
    const lc = ed.mode === 'image' ? pictureInto(w, h, r.aspect, ed.image, ed.fit) : logoInto(w, h, r.aspect, ed.logo, ed.margin);
    const d = lc.getContext('2d').getImageData(0, 0, w, h).data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4, a = d[s + 3] / 255; if (!a) continue;
      const i = ((y0 + y) * W + x0 + x) * 4, ba = out[i + 3] / 255, oa = a + ba * (1 - a);
      for (let c = 0; c < 3; c++) out[i + c] = (d[s + c] * a + out[i + c] * ba * (1 - a)) / oa;
      out[i + 3] = oa * 255;
    }
  }
  return out;
}
function upscale(rgba, W, H, f) {
  if (f === 1) return rgba;
  const src = document.createElement('canvas'); src.width = W; src.height = H; src.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), W, H), 0, 0);
  const c = document.createElement('canvas'); c.width = W * f; c.height = H * f; const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, c.width, c.height);
  return g.getImageData(0, 0, c.width, c.height).data;
}

/* ================= texture cards ================= */
const isLikely = t => !t.skip && t.score > 0;
const decodeCache = new Map();
function decodeTex(path) {
  if (decodeCache.has(path)) return decodeCache.get(path);
  const r = Core.decodeDDS(S.mod.files.get(path)); if (decodeCache.size > 6) decodeCache.delete(decodeCache.keys().next().value);
  decodeCache.set(path, r); return r;
}
let thumbQueue = [], thumbBusy = false;
const io = 'IntersectionObserver' in window ? new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { io.unobserve(e.target); thumbQueue.push(e.target); pump(); } }, { rootMargin: '300px' }) : null;
async function pump() {
  if (thumbBusy) return; thumbBusy = true;
  while (thumbQueue.length) {
    const el = thumbQueue.shift(); if (!S.mod) break; const p = el.dataset.path; await tick();
    let c = S.mod.thumbs.get(p);
    if (!c) {
      const data = S.mod.files.get(p); if (!data) continue;
      const r = data.length > 48e6 ? { error: 'too large to preview' } : Core.decodeDDS(data);
      if (r.error) { c = { error: r.error, w: r.width, h: r.height, format: r.format }; S.mod.thumbs.set(p, c); paintCard(el); continue; }
      c = { canvas: rgbaToCanvas(r.rgba, r.width, r.height, 360), w: r.width, h: r.height, format: r.format }; S.mod.thumbs.set(p, c);
    }
    paintCard(el);
  }
  thumbBusy = false;
}
const flagText = ed => ({ hide: 'Hidden', paint: 'Painted', image: 'New picture' })[ed.mode] || 'Logo';
function paintCard(el) {
  const p = el.dataset.path, th = S.mod && S.mod.thumbs.get(p); if (!th) return;
  const box = el.querySelector('.thumb'), ed = S.mod.edits.get(p);
  if (th.error) { box.innerHTML = '<span class="muted" style="font-size:.75rem;padding:10px;text-align:center"></span>'; box.firstChild.textContent = 'No preview: ' + th.error; }
  else {
    let cv = box.querySelector('canvas'); if (!cv) { cv = document.createElement('canvas'); box.prepend(cv); }
    cv.width = th.canvas.width; cv.height = th.canvas.height; const g = cv.getContext('2d'); g.clearRect(0, 0, cv.width, cv.height);
    if (ed) { const r = decodeTex(p); g.drawImage(rgbaToCanvas(composite(r.rgba, r.width, r.height, ed), r.width, r.height, 360), 0, 0, cv.width, cv.height); }
    else g.drawImage(th.canvas, 0, 0);
  }
  let fl = box.querySelector('.flag');
  if (ed && !fl) { fl = document.createElement('span'); fl.className = 'chip hot flag'; box.appendChild(fl); }
  if (!ed && fl) fl.remove(); if (ed) fl.textContent = flagText(ed);
  el.classList.toggle('on', !!ed);
  el.querySelector('.meta').textContent = `${th.w || '?'}×${th.h || '?'} · ${th.format || ''} · ${fmtSize(S.mod.files.get(p).length)}`;
}
function makeCard(t) {
  const el = document.createElement('button'); el.type = 'button'; el.className = 'tex'; el.dataset.path = t.path;
  el.innerHTML = '<div class="thumb checker"></div><div class="body"><span class="name"></span><span class="meta">…</span><span class="chips"></span></div>';
  el.querySelector('.name').textContent = t.path;
  const spots = goodSpots(t), chips = el.querySelector('.chips');
  const add = (txt, cls) => { const c = document.createElement('span'); c.className = 'chip' + (cls ? ' ' + cls : ''); c.textContent = txt; chips.appendChild(c); };
  if (t.reasons.includes('name')) add('Logo-like name');
  if (t.reasons.includes('material')) add('Decal material');
  if (t.reasons.includes('option')) add('Shop option');
  if (spots.length) add(spots.length === 1 ? `On model ${spots[0].wM.toFixed(2)}×${spots[0].hM.toFixed(2)} m` : `${spots.length} spots on model`, 'ok');
  el.addEventListener('click', () => openEditor(t));
  if (S.mod.thumbs.has(t.path)) paintCard(el); else if (io) io.observe(el); else { thumbQueue.push(el); pump(); }
  return el;
}
const goodSpots = t => t.spots.filter(s => (s.u1 - s.u0) * (s.v1 - s.v0) > .004);
function renderLikely() {
  const grid = $('gridLikely'); grid.innerHTML = ''; if (!S.mod) return;
  const list = S.mod.analysis.textures.filter(isLikely);
  if (!list.length) { grid.innerHTML = '<div class="empty" style="grid-column:1/-1">No logo-like textures found automatically. Check <b>All textures</b> to pick one yourself.</div>'; return; }
  for (const t of list) grid.appendChild(makeCard(t));
}
function renderAll() {
  const grid = $('gridAll'); grid.innerHTML = ''; if (!S.mod) return;
  const q = ($('texSearch').value || '').toLowerCase(), maps = $('texMaps').checked;
  const list = S.mod.analysis.textures.filter(t => (maps || !t.skip) && (!q || t.path.toLowerCase().includes(q)));
  if (!list.length) { grid.innerHTML = '<div class="empty" style="grid-column:1/-1">No textures match.</div>'; return; }
  for (const t of list) grid.appendChild(makeCard(t));
}
$('texSearch').addEventListener('input', renderAll); $('texMaps').addEventListener('change', renderAll);
function repaintCards() { document.querySelectorAll('.tex[data-path]').forEach(paintCard); }

/* ================= shop options ================= */
const groupKey = g => g.xml + '|' + g.tag + '|' + g.slot;
/* ---- names shown in the shop ---- */
const xmlText = rel => S.mod.textEdits.get(rel) || new TextDecoder().decode(S.mod.files.get(rel)).replace(/^\uFEFF/, '');
function modDescPath() { return [...S.mod.files.keys()].find(k => /^moddesc\.xml$/i.test(k)); }
function texts() { const M = S.mod; if (!M._texts) { const p = modDescPath(); M._texts = Core.modTexts(p ? xmlText(p) : ''); } return M._texts; }
function storeItems() { // every shop item in the mod with its current shop name
  const M = S.mod; if (M._stores) return M._stores;
  M._stores = [...M.files.keys()].filter(k => /\.xml$/i.test(k) && !/moddesc\.xml$/i.test(k)).map(xml => { let n = null; try { const t = xmlText(xml); if (t.includes('<storeData>')) n = Core.storeName(t, texts()); } catch (e) {} return n && { xml, name: n }; }).filter(Boolean);
  return M._stores;
}
const shownName = raw => raw.startsWith('$l10n_') ? (texts().get(raw.slice(6)) || human(raw)) : raw.replace(/_/g, ' ');
/** Choices whose picture you replaced with a logo are named after that logo unless you typed a name. */
function autoName(it) {
  for (const d of it.diffuse) { if (d.startsWith('$')) continue; const key = Core.normPath(d).toLowerCase();
    for (const [path, ed] of S.mod.edits) if (path.toLowerCase() === key && ed.mode === 'logo' && ed.regions.some(r => r.on) && logoById(ed.logo)) return logoById(ed.logo).name; }
  return null;
}
function choiceNames(g) { // [{ it, key, original, auto, value }]
  let items = []; try { items = Core.configItems(xmlText(g.xml), g.tag); } catch (e) {}
  return items.map(it => { const key = g.xml + '|' + g.tag + '|' + it.index, original = shownName(it.name), auto = autoName(it), set = S.mod.renames.get(key);
    return { it, key, original, auto, value: set != null ? set : (auto || original) }; });
}
function renamePlan() { // what will change: Map(xml -> { sets: Map(tag -> Map(index -> name)), store: name|null })
  const out = new Map(), M = S.mod, at = xml => { if (!out.has(xml)) out.set(xml, { sets: new Map(), store: null }); return out.get(xml); };
  const seen = new Set();
  for (const g of M.analysis.groups) { if (seen.has(g.xml + '|' + g.tag)) continue; seen.add(g.xml + '|' + g.tag);
    for (const c of choiceNames(g)) { const v = (c.value || '').trim(); if (v && v !== c.original) { const e = at(g.xml); if (!e.sets.has(g.tag)) e.sets.set(g.tag, new Map()); e.sets.get(g.tag).set(c.it.index, v); } } }
  for (const [xml, name] of M.storeNames) { const cur = (storeItems().find(s => s.xml === xml) || {}).name; if (name.trim() && cur && name.trim() !== cur.text) at(xml).store = name.trim(); }
  // a brand or year only for items that have none
  for (const [xml, b] of M.storeBrands || []) { const v = b.trim().toUpperCase(); if (v && v !== Core.storeBrandOf(xmlText(xml)).toUpperCase()) at(xml).brand = v; }
  for (const [xml, y] of M.storeYears || []) { const v = String(y).trim(); if (/^\d{4}$/.test(v) && v !== Core.storeYearOf(xmlText(xml))) at(xml).year = v; }
  return out;
}
/* brands to offer: the game's own (with the game folder), the ones this mod uses, the generic one, and yours */
const BRANDS = { game: null, dir: undefined };
async function gameBrands() {
  if (BRANDS.dir === GAME.dir) return BRANDS.game || []; BRANDS.dir = GAME.dir; const out = new Map();
  for (const f of ['shared/brands.xml', 'store/brands.xml', 'shared/storeBrands.xml']) { const u8 = await gameFile(f); if (!u8) continue;
    for (const m of new TextDecoder().decode(u8).matchAll(/<brand\b[^>]*\bname="([^"]+)"[^>]*>/g)) out.set(m[1].toUpperCase(), (m[0].match(/\btitle="([^"]+)"/) || [])[1] || m[1]); }
  return (BRANDS.game = [...out]);
}
/** The Brand choice for one shop item: shows what it has, and lets you change it to any brand you have. */
function brandField(meta, xml, cur) {
  const w = document.createElement('label'); w.className = 'metafield'; w.append(document.createTextNode('Brand '));
  const sel = document.createElement('select'); sel.setAttribute('aria-label', 'Brand'); const titleOf = new Map((BRANDS.game || []).map(([k, t]) => [k, t]));
  for (const b of Core.modBrands(modDescPath() ? xmlText(modDescPath()) : '')) titleOf.set(b.name.toUpperCase(), b.title);
  for (const b of allBrands()) titleOf.set(b.key, b.title);
  sel.add(new Option(cur ? `${titleOf.get(cur.toUpperCase()) || cur} (keep)` : 'None (keep)', ''));
  const grp = (label, items) => { if (!items.length) return; const g = document.createElement('optgroup'); g.label = label; for (const [k, t] of items) if (k.toUpperCase() !== (cur || '').toUpperCase()) g.appendChild(new Option(t === k ? k : `${t} (${k})`, k)); if (g.children.length) sel.appendChild(g); };
  grp('My brands', allBrands().map(b => [b.key, b.title]));
  grp('In this mod', Core.modBrands(modDescPath() ? xmlText(modDescPath()) : '').map(b => [b.name.toUpperCase(), b.title]));
  grp('The game’s brands', (BRANDS.game || []).slice().sort((a, b) => a[1].localeCompare(b[1])));
  if (!BRANDS.game || !BRANDS.game.length) grp('The game’s brands', [['LIZARD', 'Lizard']]);
  sel.value = S.mod.storeBrands.get(xml) || '';
  sel.onchange = () => { if (sel.value) S.mod.storeBrands.set(xml, sel.value); else S.mod.storeBrands.delete(xml); updateChanges(); };
  const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'linkish'; edit.textContent = 'Add or edit my brands'; edit.onclick = e => { e.preventDefault(); setView('settings'); setTimeout(() => $('myBrands').scrollIntoView({ block: 'center' }), 50); };
  w.append(sel, edit); meta.appendChild(w);
}
async function fillBrandNames(dl) {
  const list = new Map([['LIZARD', 'Lizard (the game’s own no-name brand)']]);
  for (const s of storeItems()) { try { const b = Core.storeBrandOf(xmlText(s.xml)); if (b) list.set(b.toUpperCase(), b); } catch (e) {} }
  list.set(brandKey(), brandTitle() + ' (your brand)');
  try { for (const [k, t] of await gameBrands()) if (!list.has(k)) list.set(k, t); } catch (e) {}
  dl.innerHTML = ''; for (const [k, t] of list) { const o = document.createElement('option'); o.value = k; o.label = t; dl.appendChild(o); }
}
/* ---- specs: working speed, capacity, engine, unload speed, weight, price ---- */
const specLinkOn = () => store.get('specLink') !== '0';
function specPlan() { // [[xml, { count, auto }]] for the shop items with a real change
  const out = []; if (!S.mod || !S.mod.specs) return out;
  for (const [xml, m] of S.mod.specs) { if (!m.size) continue; try { const r = Specs.apply(xmlText(xml), m, { link: specLinkOn() }); if (r.count) out.push([xml, r]); } catch (e) {} }
  return out;
}
const specCount = spc => (spc || []).reduce((a, [, r]) => a + r.count, 0);
function renderSpecs() {
  const box = $('specList'); box.innerHTML = ''; if (!S.mod) return;
  $('specLink').checked = specLinkOn();
  const items = storeItems(); let any = false;
  for (const s of items) {
    let t; try { t = xmlText(s.xml); } catch (e) { continue; }
    const fs = Specs.fields(t); if (!fs.length) continue; any = true;
    const m = S.mod.specs.get(s.xml) || new Map(), res = Specs.apply(t, m, { link: specLinkOn() }), now = new Map(Specs.fields(res.text).map(f => [f.id, f.value]));
    const sec = document.createElement('div'); sec.className = 'opts names';
    const head = document.createElement('div'); head.className = 'opthead'; head.innerHTML = '<div class="row-between"><h3></h3><button type="button" class="btn small">Put back</button></div><span class="mono muted"></span>';
    head.querySelector('h3').textContent = (s.name && s.name.text) || baseName(s.xml); head.querySelector('.mono').textContent = s.xml;
    const back = head.querySelector('button'); back.hidden = !m.size; back.onclick = () => { S.mod.specs.delete(s.xml); updateChanges(); renderSpecs(); };
    sec.appendChild(head);
    if (S.mod.textEdits.has(s.xml)) { const n = document.createElement('p'); n.className = 'muted hint'; n.style.padding = '0 16px 12px'; n.textContent = 'You edited this file by hand in Files, so these can’t be changed here until you revert it there.'; sec.appendChild(n); box.appendChild(sec); continue; }
    let group = '';
    for (const f of fs) {
      if (f.group !== group) { group = f.group; const g = document.createElement('div'); g.className = 'specgroup'; g.textContent = group; sec.appendChild(g); }
      const row = document.createElement('label'); row.className = 'specrow';
      row.innerHTML = '<span class="what"><span></span><small></small></span><input type="text" inputmode="decimal" autocomplete="off"><span class="unit"></span><span class="was"></span>';
      row.querySelector('.what span').textContent = f.label; row.querySelector('small').textContent = f.hint; row.querySelector('.unit').textContent = f.unit;
      const inp = row.querySelector('input'), typed = m.get(f.id), shown = typed != null ? typed : f.add ? (now.get('speed:vehicle/base/speedLimit#0') || '') : (now.get(f.id) || f.value);
      inp.value = shown; inp.placeholder = f.add ? 'none' : f.value; inp.setAttribute('aria-label', f.label);
      const was = row.querySelector('.was'), changed = f.add ? !!String(shown).trim() : String(shown).trim() !== '' && +shown !== +f.value;
      row.classList.toggle('changed', changed); was.textContent = changed ? (f.add ? 'added' : `was ${f.value}`) + (typed == null ? ' · matched' : '') : '';
      inp.onchange = () => {
        const v = inp.value.trim().replace(',', '.'), ok = v === '' || /^-?\d+(\.\d+)?$/.test(v) && +v >= 0; inp.classList.toggle('bad', !ok); if (!ok) { toast('Type a number, like 40 or 2.5.'); return; }
        const mm = S.mod.specs.get(s.xml) || new Map();
        if (v === '' || (!f.add && +v === +f.value)) mm.delete(f.id); else mm.set(f.id, v);
        if (mm.size) S.mod.specs.set(s.xml, mm); else S.mod.specs.delete(s.xml);
        updateChanges(); renderSpecs();
      };
      sec.appendChild(row);
    }
    box.appendChild(sec);
  }
  if (!any) box.innerHTML = '<div class="empty">This mod has no working speed, capacity, engine or price values to change.</div>';
}
$('specLink').onchange = e => { store.set('specLink', e.target.checked ? '1' : '0'); updateChanges(); renderSpecs(); };
function renderOpts() {
  const box = $('optList'); box.innerHTML = ''; if (!S.mod) return;
  if (BRANDS.dir !== GAME.dir) gameBrands().then(() => { if (S.mod && !$('tab-options').hidden) renderOpts(); }).catch(() => {}); // the game's brand list, once
  const gs = S.mod.analysis.groups;
  // shop names
  const stores = storeItems();
  if (stores.length) {
    const sec = document.createElement('div'); sec.className = 'opts names';
    sec.innerHTML = '<div class="opthead"><h3>Name in the shop</h3><span class="muted">What the shop calls each vehicle in this mod, and its brand: each keeps the brand it has until you pick another (yours, one from your brand list, or the game’s). Type a year to add one or change it.</span></div><datalist id="brandNames"></datalist>';
    fillBrandNames(sec.querySelector('#brandNames'));
    for (const s of stores) {
      const row = document.createElement('label'), inp = document.createElement('input'); row.className = 'namerow';
      row.innerHTML = '<span class="mono muted"></span>'; row.firstChild.textContent = s.xml;
      inp.type = 'text'; inp.value = S.mod.storeNames.get(s.xml) ?? s.name.text; inp.setAttribute('aria-label', 'Shop name for ' + s.xml);
      inp.oninput = () => { if (inp.value.trim() && inp.value.trim() !== s.name.text) S.mod.storeNames.set(s.xml, inp.value); else S.mod.storeNames.delete(s.xml); updateChanges(); };
      row.appendChild(inp); sec.appendChild(row);
      // brand and year: shown when the item has them, editable only when it doesn't
      let t = ''; try { t = xmlText(s.xml); } catch (e) {}
      const meta = document.createElement('div'), curB = Core.storeBrandOf(t), curY = Core.storeYearOf(t); meta.className = 'metarow';
      const field = (label, cur, map, opts) => { const w = document.createElement('label'); w.className = 'metafield'; w.append(document.createTextNode(label + ' '));
        if (cur) { const b = document.createElement('b'); b.textContent = cur; w.appendChild(b); }
        else { const i = document.createElement('input'); i.type = 'text'; const { list, ...rest } = opts; Object.assign(i, rest); if (list) i.setAttribute('list', list); i.value = map.get(s.xml) || ''; i.oninput = () => { const v = i.value.trim(); if (v) map.set(s.xml, v); else map.delete(s.xml); updateChanges(); }; w.appendChild(i); }
        meta.appendChild(w); };
      brandField(meta, s.xml, curB);
      { // the year: shows what it has, type a new one to change it (or add one); clear the box to keep it
        const w = document.createElement('label'); w.className = 'metafield'; w.append(document.createTextNode('Year '));
        const i = document.createElement('input'); i.type = 'text'; i.inputMode = 'numeric'; i.maxLength = 4; i.size = 6; i.placeholder = curY || 'none yet'; i.value = S.mod.storeYears.get(s.xml) || '';
        i.setAttribute('aria-label', 'Year' + (curY ? ` (now ${curY})` : ''));
        i.oninput = () => { i.value = i.value.replace(/\D/g, ''); const v = i.value; if (v) S.mod.storeYears.set(s.xml, v); else S.mod.storeYears.delete(s.xml); i.classList.toggle('bad', !!v && v.length !== 4); updateChanges(); };
        w.appendChild(i); if (curY) { const k = document.createElement('span'); k.className = 'muted'; k.textContent = 'now ' + curY; w.appendChild(k); } meta.appendChild(w);
      }
      sec.appendChild(meta);
    }
    box.appendChild(sec);
  }
  if (!gs.length) { box.insertAdjacentHTML('beforeend', '<div class="empty">This mod has no shop choices that swap a decal. Use <b>Logos &amp; decals</b>, <b>Place logos</b> or <b>All textures</b> to change it directly.</div>'); return; }
  const wrap = document.createElement('div'); wrap.className = 'opts';
  gs.forEach((g, i) => {
    const k = groupKey(g); if (!S.mod.groups.has(k)) S.mod.groups.set(k, { on: false, makeDefault: true, logos: [] });
    const st = S.mod.groups.get(k); st.logos = st.logos.filter(id => S.lib.some(l => l.id === id));
    const asp = g.aspect || 2, row = document.createElement('div'); row.className = 'opt';
    row.innerHTML = `<input type="checkbox" class="switch" aria-label="Add choices to this set">
      <div class="what"><h3></h3><span class="mono muted"></span>
        <div class="ctl"><span class="muted">Add as choices:</span><span class="logoPick"></span></div>
        <div class="ctl"><label><input type="checkbox" class="def"> Pre-select the first one in the shop</label></div></div>
      <canvas class="checker" width="320" height="${Math.round(320 / asp)}"></canvas>`;
    row.querySelector('h3').textContent = `${g.vehicle ? g.vehicle + ' · ' : ''}${human(g.title)}`;
    row.querySelector('.mono').textContent = `${g.xml} · ${g.options} existing choices · ${g.aspect ? 'decal is ' + g.aspect.toFixed(2) + ' : 1 on the model' : 'decal size unknown, assuming 2 : 1'}`;
    const sw = row.querySelector('.switch'), d = row.querySelector('.def'), pick = row.querySelector('.logoPick'), cv = row.querySelector('canvas');
    sw.checked = st.on; d.checked = st.makeDefault;
    const draw = () => { const g2 = cv.getContext('2d'); g2.clearRect(0, 0, cv.width, cv.height); if (st.logos[0]) g2.drawImage(logoInto(cv.width, cv.height, cv.width / cv.height, st.logos[0], 4), 0, 0); cv.style.opacity = st.on && st.logos.length ? 1 : .35; };
    if (!S.lib.length) pick.innerHTML = '<span class="muted">Add logos to your Logo library first.</span>';
    // rename the choices that are already there
    const names = choiceNames(g), det = document.createElement('details'); det.className = 'renames';
    const changedN = () => names.filter(c => (c.value || '').trim() && c.value.trim() !== c.original).length;
    const sum = document.createElement('summary'), fillSum = () => { const n = changedN(); sum.textContent = `Rename the ${names.length} existing choice${names.length === 1 ? '' : 's'}` + (n ? ` · ${n} renamed` : ''); };
    det.appendChild(sum); fillSum();
    for (const c of names) {
      const r = document.createElement('div'); r.className = 'namerow';
      const was = document.createElement('span'); was.className = 'muted'; was.textContent = c.original;
      const inp = document.createElement('input'); inp.type = 'text'; inp.value = c.value; inp.setAttribute('aria-label', 'New name for ' + c.original);
      inp.oninput = () => { c.value = inp.value; S.mod.renames.set(c.key, inp.value); fillSum(); updateChanges(); };
      r.append(was, inp);
      if (c.auto && c.value === c.auto) { const t = document.createElement('span'); t.className = 'tag'; t.textContent = 'named after your logo'; r.appendChild(t); }
      det.appendChild(r);
    }
    if (names.some(c => c.auto) && names.some(c => c.value !== c.original)) det.open = true;
    row.querySelector('.what').appendChild(det);
    for (const l of S.lib) {
      const lab = document.createElement('label'), cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = st.logos.includes(l.id);
      cb.onchange = () => { st.logos = S.lib.filter(x => x === l ? cb.checked : st.logos.includes(x.id)).map(x => x.id); if (st.logos.length) st.on = true; sw.checked = st.on; draw(); updateChanges(); };
      lab.append(cb, document.createTextNode(l.name)); pick.appendChild(lab);
    }
    sw.onchange = () => { st.on = sw.checked; if (st.on && !st.logos.length && S.lib[0]) { st.logos = [S.lib[0].id]; pick.querySelector('input').checked = true; } draw(); updateChanges(); };
    d.onchange = () => { st.makeDefault = d.checked; };
    draw(); wrap.appendChild(row);
  });
  box.appendChild(wrap);
}

/* ================= texture editor ================= */
function defaultEdit(t, r) {
  const spots = goodSpots(t).slice(0, 16), snap = (v, e) => Math.abs(v - e) < .02 ? e : v;
  let big = 0; spots.forEach((s, i) => { if ((s.u1 - s.u0) * (s.v1 - s.v0) * s.wM * s.hM > (spots[big].u1 - spots[big].u0) * (spots[big].v1 - spots[big].v0) * spots[big].wM * spots[big].hM) big = i; });
  const regions = spots.length ? spots.map((s, i) => ({ u0: snap(s.u0, 0), v0: snap(s.v0, 0), u1: snap(s.u1, 1), v1: snap(s.v1, 1), aspect: +s.aspect.toFixed(2), on: i === big, label: `${s.wM.toFixed(2)} × ${s.hM.toFixed(2)} m · ${s.nodes.slice(0, 3).join(', ')}${s.count > 1 ? ' · ×' + s.count : ''}` }))
    : [{ u0: 0, v0: 0, u1: 1, v1: 1, aspect: +(r.width / r.height).toFixed(2), on: true, label: 'Whole texture (size on the model unknown)' }];
  let clear = 0; for (let i = 3; i < r.rgba.length; i += 28) if (r.rgba[i] < 16) clear++;
  const transparent = clear / (r.rgba.length / 28) > .08;
  return { mode: 'logo', paint: '#000000', regions, logo: S.lib[0] ? S.lib[0].id : null, margin: 4, bg: transparent ? 'clear' : 'fill', fill: avgColor(r), fit: 'stretch', image: null, imageName: '', _alpha: transparent || !!t.alphaMat, _new: true };
}
function avgColor(r) { let R = 0, G = 0, B = 0, n = 0; const W = r.width, H = r.height; for (let x = 0; x < W; x += 8) for (const y of [0, H - 1]) { const i = (y * W + x) * 4; R += r.rgba[i]; G += r.rgba[i + 1]; B += r.rgba[i + 2]; n++; } const h = v => Math.round(v / n).toString(16).padStart(2, '0'); return '#' + h(R) + h(G) + h(B); }
let drag = null;
function openEditor(t) {
  const r = decodeTex(t.path); if (r.error) { toast(t.path + ': ' + r.error); return; }
  const prev = S.mod.edits.get(t.path);
  const ed = prev ? { ...prev, regions: prev.regions.map(x => ({ ...x })) } : defaultEdit(t, r);
  S.current = { t, ed, r, existing: !!prev }; S.edView = 'after';
  if (!S.lib.length && ed.mode === 'logo') ed.mode = 'hide';
  $('edTitle').textContent = t.path; $('editor').hidden = false;
  syncEditor(); $('edClose').focus();
}
function commitEdit() {} // edits apply when the user clicks Apply
function refreshEditorLogos() {
  const sel = $('edLogo'); sel.innerHTML = '';
  if (!S.lib.length) { const o = document.createElement('option'); o.textContent = 'Library is empty'; sel.appendChild(o); sel.disabled = true; return; }
  sel.disabled = false; for (const l of S.lib) { const o = document.createElement('option'); o.value = l.id; o.textContent = l.name; sel.appendChild(o); }
  if (S.current) sel.value = (logoById(S.current.ed.logo) || {}).id;
}
function syncEditor() {
  const { ed, r } = S.current, f = ed.mode === 'hide' || ed.mode === 'paint' ? 1 : hdFactor(r.width, r.height);
  $('edInfo').textContent = `${r.width}×${r.height} ${r.format} → saved as ${r.width * f}×${r.height * f} ${quality() === 'dxt5' ? 'DXT5' : 'lossless'}`;
  document.querySelectorAll('#edMode button').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === ed.mode));
  $('fLogo').hidden = ed.mode !== 'logo'; $('fMargin').hidden = ed.mode !== 'logo'; $('fBg').hidden = ed.mode !== 'logo' && !(ed.mode === 'image' && ed.fit === 'fit');
  $('fImage').hidden = ed.mode !== 'image'; $('fPaint').hidden = ed.mode !== 'paint';
  $('edPaint').value = ed.paint; $('edImgName').textContent = ed.imageName || 'No picture chosen';
  document.querySelectorAll('#edFit input').forEach(i => i.checked = i.value === ed.fit);
  $('edModeHint').textContent = ({
    logo: S.lib.length ? 'Puts a logo from your library on the marked areas, sized for how they appear on the model.' : 'Your logo library is empty. Add logos under Logo library first.',
    image: 'Replaces the marked areas with any picture, for example a new paint pattern or a full retexture.',
    hide: ed._alpha ? 'Makes the marked areas see-through, so whatever was printed there disappears.' : 'This texture has no see-through parts, so its material may not support them. If the spot shows black in game, use Colour and match the paint.',
    paint: 'Paints the marked areas one flat colour, for example the vehicle’s paint colour.',
  })[ed.mode];
  refreshEditorLogos(); $('edMargin').value = ed.margin; $('edMarginV').textContent = ed.margin + '%'; $('edFill').value = ed.fill;
  document.querySelectorAll('#edBg input[name=bg]').forEach(i => i.checked = i.value === ed.bg);
  $('vBefore').setAttribute('aria-pressed', S.edView === 'before'); $('vAfter').setAttribute('aria-pressed', S.edView === 'after');
  $('edRemove').hidden = !S.current.existing;
  $('edApply').disabled = (ed.mode === 'image' && !ed.image) || (ed.mode === 'logo' && !S.lib.length) || !ed.regions.some(x => x.on);
  const box = $('edSpots'); box.innerHTML = '';
  ed.regions.forEach((rg, i) => {
    const row = document.createElement('label'); row.className = 'spot';
    row.innerHTML = '<input type="checkbox"><span></span><span class="sub">Shown at <input type="number" step="0.05" min="0.1" max="20"> : 1</span>';
    row.children[1].textContent = (rg.custom ? 'Your area · ' : `Spot ${i + 1} · `) + rg.label;
    const cb = row.children[0], num = row.querySelector('input[type=number]'); cb.checked = rg.on; num.value = rg.aspect;
    cb.onchange = () => { rg.on = cb.checked; syncEditor(); };
    num.onchange = () => { const v = parseFloat(num.value); if (v > 0) { rg.aspect = v; syncEditor(); } };
    box.appendChild(row);
  });
  drawEditor();
}
function drawEditor() {
  const { r, ed } = S.current, cv = $('edCanvas');
  const base = S.edView === 'after' ? composite(r.rgba, r.width, r.height, ed) : r.rgba;
  const src = rgbaToCanvas(base, r.width, r.height, 1400);
  cv.width = src.width; cv.height = src.height; const g = cv.getContext('2d'); g.drawImage(src, 0, 0);
  const sx = cv.width / r.width, sy = cv.height / r.height, acc = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#B86E0E';
  g.lineWidth = Math.max(1.5, cv.width / 500);
  ed.regions.forEach(rg => {
    const x = rg.u0 * r.width * sx, y = (1 - rg.v1) * r.height * sy, w = (rg.u1 - rg.u0) * r.width * sx, h = (rg.v1 - rg.v0) * r.height * sy;
    g.setLineDash(rg.on ? [] : [6, 5]); g.strokeStyle = rg.on ? acc : 'rgba(128,128,128,.9)'; g.strokeRect(x, y, w, h);
  });
  if (drag && drag.w) { g.setLineDash([4, 4]); g.strokeStyle = '#888'; g.strokeRect(drag.x, drag.y, drag.w, drag.h); }
  g.setLineDash([]);
}
function refreshCardFor(p) { document.querySelectorAll('.tex[data-path]').forEach(el => { if (el.dataset.path === p) paintCard(el); }); }
function closeEditor() { const c = S.current; $('editor').hidden = true; S.current = null; if (c) refreshCardFor(c.t.path); updateChanges(); }
$('edClose').onclick = closeEditor;
$('edApply').onclick = () => { const c = S.current; S.mod.edits.set(c.t.path, c.ed); closeEditor(); renderFiles(); toast(`${flagText(c.ed)} applied to ${baseName(c.t.path)}. Save the mod when you’re done.`); };
$('editor').addEventListener('click', e => { if (e.target === $('editor')) closeEditor(); });
document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; if (!$('fixDlg').hidden) $('fixClose').click(); else if (!$('snapDlg').hidden) $('snapClose').click(); else if (!$('bgDlg').hidden) $('bgCancel').click(); else if (!$('editor').hidden) closeEditor(); });
$('edRemove').onclick = () => { const p = S.current.t.path; S.mod.edits.delete(p); $('editor').hidden = true; S.current = null; refreshCardFor(p); updateChanges(); toast('Changes to this texture undone.'); };
document.querySelectorAll('#edMode button').forEach(b => b.onclick = () => { S.current.ed.mode = b.dataset.mode; if (b.dataset.mode !== 'image' || S.current.ed.image) commitEdit(); syncEditor(); });
$('edPaint').oninput = e => { S.current.ed.paint = e.target.value; syncEditor(); };
$('edLogo').onchange = e => { S.current.ed.logo = e.target.value; syncEditor(); };
$('edMargin').oninput = e => { S.current.ed.margin = +e.target.value; $('edMarginV').textContent = e.target.value + '%'; syncEditor(); };
$('edFill').oninput = e => { S.current.ed.fill = e.target.value; S.current.ed.bg = 'fill'; commitEdit(); syncEditor(); };
document.querySelectorAll('#edBg input[name=bg]').forEach(i => i.onchange = () => { S.current.ed.bg = i.value; syncEditor(); });
document.querySelectorAll('#edFit input').forEach(i => i.onchange = () => { S.current.ed.fit = i.value; commitEdit(); syncEditor(); });
$('edImgIn').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { S.current.ed.image = await blobToCanvas(f); S.current.ed.imageName = f.name; S.current.ed.mode = 'image'; commitEdit(); syncEditor(); } catch (err) { toast('That picture couldn’t be read.'); }
});
$('vBefore').onclick = () => { S.edView = 'before'; syncEditor(); };
$('vAfter').onclick = () => { S.edView = 'after'; syncEditor(); };
const cvEl = $('edCanvas');
const pt = e => { const b = cvEl.getBoundingClientRect(); return [(e.clientX - b.left) * cvEl.width / b.width, (e.clientY - b.top) * cvEl.height / b.height]; };
cvEl.addEventListener('pointerdown', e => { if (!S.current) return; const [x, y] = pt(e); drag = { x0: x, y0: y, x, y, w: 0, h: 0 }; cvEl.setPointerCapture(e.pointerId); });
cvEl.addEventListener('pointermove', e => { if (!drag) return; const [x, y] = pt(e); drag.x = Math.min(x, drag.x0); drag.y = Math.min(y, drag.y0); drag.w = Math.abs(x - drag.x0); drag.h = Math.abs(y - drag.y0); drawEditor(); });
cvEl.addEventListener('pointerup', () => {
  if (!drag) return; const d = drag; drag = null;
  if (d.w > 8 && d.h > 8) {
    const W = cvEl.width, H = cvEl.height, rg = { u0: d.x / W, u1: (d.x + d.w) / W, v1: 1 - d.y / H, v0: 1 - (d.y + d.h) / H, on: true, custom: true, label: 'drawn by you' };
    rg.aspect = +(d.w / d.h * (S.current.r.width / S.current.r.height) / (W / H)).toFixed(2);
    S.current.ed.regions.forEach(x => x.on = false); S.current.ed.regions.push(rg); commitEdit(); syncEditor();
  } else drawEditor();
});
$('edToLib').onclick = async () => {
  const { r, ed, t } = S.current, rg = ed.regions.filter(x => x.on).pop() || ed.regions[0];
  const x0 = Math.round(rg.u0 * r.width), x1 = Math.round(rg.u1 * r.width), y0 = Math.round((1 - rg.v1) * r.height), y1 = Math.round((1 - rg.v0) * r.height);
  const crop = document.createElement('canvas'); crop.width = x1 - x0; crop.height = y1 - y0;
  crop.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.rgba), r.width, r.height), -x0, -y0);
  // undo the model's stretch so the logo has its real proportions
  const outW = Math.max(1, Math.round(crop.height * (rg.aspect || crop.width / crop.height))), fix = document.createElement('canvas'); fix.width = outW; fix.height = crop.height;
  const g = fix.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(crop, 0, 0, outW, crop.height);
  const rec = await addLogo(await canvasBlob(fix), baseName(t.path).replace(/\.dds$/i, '').replace(/[_-]+/g, ' '));
  await saveRec(rec); renderLib(); refreshLogos();
  toast(`Added “${rec.name}” to your logo library${rec.needsBg ? '. It has a solid background; remove it from the Logo library.' : '.'}`, 5000);
};
$('edExport').onclick = async () => {
  const { r, ed, t } = S.current, rgba = composite(r.rgba, r.width, r.height, ed);
  const blob = await canvasBlob(rgbaToCanvas(rgba, r.width, r.height));
  try { const res = await offerFile(baseName(t.path).replace(/\.dds$/i, '.png'), blob, 'png'); if (res === 'saved') toast('PNG saved.'); } catch (e) { toast('Couldn’t save: ' + e.message); }
};

/* ================= files tab ================= */
const TEXT_EXT = /\.(xml|i3d|lua|txt|cfg|json|xsd|md|gls)$/i;
function renderFiles() {
  const list = $('fileList'); list.innerHTML = ''; if (!S.mod) return;
  const byDir = new Map();
  for (const e of S.mod.entries.slice().sort((a, b) => a.rel.localeCompare(b.rel))) { const d = e.rel.includes('/') ? e.rel.slice(0, e.rel.lastIndexOf('/')) : ''; if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push(e); }
  for (const [d, items] of byDir) {
    const h = document.createElement('div'); h.className = 'fdir'; h.textContent = d ? d + '/' : 'Mod folder'; list.appendChild(h);
    for (const e of items) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'fitem'; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', S.mod.fileSel === e.rel);
      b.innerHTML = '<span class="nm"></span><span class="sz"></span>'; b.querySelector('.nm').textContent = baseName(e.rel); b.querySelector('.sz').textContent = e.size ? fmtSize(e.size) : '';
      if (S.mod.textEdits.has(e.rel) || S.mod.edits.has(e.rel)) { const dot = document.createElement('span'); dot.className = 'dot'; dot.title = 'Changed'; b.prepend(dot); }
      b.onclick = () => openFile(e.rel); list.appendChild(b);
    }
  }
}
async function openFile(rel) {
  S.mod.fileSel = rel; renderFiles(); const view = $('fileView'); view.innerHTML = '';
  const head = document.createElement('div'); head.className = 'fhead'; head.innerHTML = '<span class="mono"></span><span class="acts" style="display:flex;gap:8px;flex-wrap:wrap"></span>'; head.firstChild.textContent = rel; view.appendChild(head);
  const acts = head.lastChild;
  if (/\.dds$/i.test(rel)) {
    const t = S.mod.analysis.textures.find(x => x.path === rel);
    const p = document.createElement('p'); p.className = 'muted'; p.textContent = 'This is a texture.'; view.appendChild(p);
    const b = document.createElement('button'); b.className = 'btn primary small'; b.textContent = 'Open in texture editor'; b.onclick = () => t && openEditor(t); acts.appendChild(b);
    return;
  }
  if (!TEXT_EXT.test(rel)) { const p = document.createElement('p'); p.className = 'muted'; p.textContent = 'This file type can’t be edited here. It stays exactly as it is when you save.'; view.appendChild(p); return; }
  const zf = S.mod.zip.file(S.mod.prefix + rel); let text = S.mod.textEdits.get(rel);
  if (text === undefined) { const raw = await zf.async('uint8array'); if (raw.length > 4e6) { const p = document.createElement('p'); p.className = 'muted'; p.textContent = 'This file is too large to edit here.'; view.appendChild(p); return; } text = new TextDecoder().decode(raw).replace(/^﻿/, ''); }
  const ta = document.createElement('textarea'); ta.spellcheck = false; ta.value = text; ta.setAttribute('aria-label', rel);
  const err = document.createElement('p'); err.className = 'err'; err.hidden = true;
  const apply = document.createElement('button'); apply.className = 'btn primary small'; apply.textContent = 'Keep these edits';
  const revert = document.createElement('button'); revert.className = 'btn small'; revert.textContent = 'Revert to original'; revert.disabled = !S.mod.textEdits.has(rel);
  apply.onclick = () => {
    if (/\.(xml|i3d|xsd)$/i.test(rel)) { const doc = new DOMParser().parseFromString(ta.value, 'application/xml'), pe = doc.querySelector('parsererror'); if (pe) { err.hidden = false; err.textContent = 'This XML has an error, so the game would fail to load it: ' + pe.textContent.split('\n').slice(0, 2).join(' '); return; } }
    err.hidden = true; S.mod.textEdits.set(rel, ta.value); revert.disabled = false; updateChanges(); renderFiles(); toast('Edits kept. Save the mod to write them.');
  };
  revert.onclick = () => { S.mod.textEdits.delete(rel); updateChanges(); openFile(rel); };
  acts.append(revert, apply); view.append(ta, err);
}

/* ================= place logos (3D) ================= */
function listModels(files) { // i3d files with the store name that uses them
  const out = [], names = new Map();
  for (const [p, u8] of files) if (/\.xml$/i.test(p)) {
    let t; try { t = new TextDecoder().decode(u8); } catch (e) { continue; }
    const fn = t.match(/<filename>\s*([^<]+?\.i3d)\s*<\/filename>/i), nm = t.match(/<storeData>[\s\S]*?<name>\s*(?:<en>)?\s*([^<$][^<]*?)\s*</);
    if (fn) { const rel = Core.normPath(fn[1]); if (files.has(rel) && !names.has(rel)) names.set(rel, nm ? nm[1] : null); }
  }
  for (const p of files.keys()) if (/\.i3d$/i.test(p) && files.has(p + '.shapes')) out.push({ path: p, name: names.get(p) || null, main: names.has(p) });
  return out.sort((a, b) => (b.main - a.main) || (files.get(b.path + '.shapes').length - files.get(a.path + '.shapes').length));
}
function initPlace() {
  const M = S.mod; if (!M) return;
  if (!M.models.length) { $('viewStatus').hidden = false; $('viewStatus').textContent = 'This mod has no 3D models the app can read.'; return; }
  if (!S.viewer) {
    if (!window.THREE || !window.FDSViewer) { $('viewStatus').hidden = false; $('viewStatus').textContent = 'The 3D view couldn’t start (3D library missing).'; return; }
    try { S.viewer = FDSViewer($('view3d')); } catch (e) { $('viewStatus').hidden = false; $('viewStatus').textContent = 'The 3D view couldn’t start on this computer: ' + e.message; return; }
    S.viewer.onPick = placeAt; S.viewer.onSelect = id => selectSticker(id); S.viewer.onDrag = dragSticker; S.viewer.onDragEnd = dragEnd;
    S.viewer.setBackground(getComputedStyle(document.documentElement).getPropertyValue('--check-a').trim() || '#d9ded3');
  }
  const sel = $('placeModel'); sel.innerHTML = '';
  for (const m of M.models) { const o = document.createElement('option'); o.value = m.path; o.textContent = (m.name ? m.name + ' · ' : '') + baseName(m.path); sel.appendChild(o); }
  $('fPlaceModel').hidden = M.models.length < 2;
  if (!M.place) M.place = { i3d: M.models[0].path, sel: null }; sel.value = M.place.i3d;
  fillPlaceLogos(); loadModel(M.place.i3d);
}
$('placeModel').addEventListener('change', e => { S.mod.place.i3d = e.target.value; S.mod.place.sel = null; loadModel(e.target.value); });
/* ---- the vehicle as the shop shows it: the parts its default choices show, and its wheels (from the mod or the game's files) ---- */
const vec3 = (s, d) => s ? s.trim().split(/\s+/).map(Number) : d;
async function anyFile(p) { // "wheels/x.i3d" from the mod, or "$data/..." from the game
  if (!p) return null; if (/^\$data\//i.test(p)) return gameFile(p.slice(6));
  const M = S.mod, hit = M.files.get(p) || M.files.get([...M.files.keys()].find(k => k.toLowerCase() === p.toLowerCase())); return hit || null;
}
function modRef(ref) { // a path as written in a mod XML: mod-relative, $moddir$..., or $data/...
  if (!ref) return null; ref = ref.trim().replace(/\\/g, '/');
  if (/^\$data\//i.test(ref)) return '$data/' + Core.normPath(ref.slice(6));
  if (/^\$moddir\$/i.test(ref)) ref = ref.replace(/^\$moddir\$[^/]*\/?/i, '');
  return ref.startsWith('$') ? null : Core.normPath(ref);
}
const lookCache = new Map();
/* the game's named paints (material templates such as JOHNDEERE_GREEN1), read from the game folder when there is one */
const TEMPLATES = { map: null, dir: undefined };
async function loadTemplates() {
  if (TEMPLATES.dir === GAME.dir) return TEMPLATES.map; TEMPLATES.dir = GAME.dir; const map = new Map();
  for (const f of ['shared/materialTemplates.xml', 'shared/brandMaterialTemplates.xml', 'shared/materialTemplates/materialTemplates.xml']) {
    const u8 = await gameFile(f); if (!u8) continue;
    for (const m of new TextDecoder().decode(u8).matchAll(/<[A-Za-z]+\b[^>]*\bname="([^"]+)"[^>]*>/g)) {
      const c = (m[0].match(/\b(?:colorScale|color|baseColor|diffuseColor)="([\d.\s-]+)"/) || [])[1]; if (c) map.set(m[1].toLowerCase(), vec3(c).slice(0, 3));
    }
  }
  return (TEMPLATES.map = map);
}
async function partFile(p) { // an i3d with its shapes, read once
  const k = (S.mod.name + '|' + p).toLowerCase(); if (lookCache.has(k)) return lookCache.get(k);
  const job = (async () => { const t = await anyFile(p), sh = await anyFile(p + '.shapes'); if (!t || !sh) return null;
    return { i3dPath: p, text: new TextDecoder().decode(t).replace(/^﻿/, ''), shapes: Core.readAllShapes(sh) }; })().catch(() => null);
  lookCache.set(k, job); return job;
}
function defaultLook(i3d) {
  const out = { vis: null, extras: Promise.resolve([]), wheels: 0 }, vs = vehiclesUsing(i3d); if (!vs.length) return out;
  const P = partsOf(i3d), paths = Core.nodePaths(P.doc), byPath = new Map([...paths].map(([id, p]) => [p, id]));
  const doc = Core.parseXML(xmlText(vs[0].xml)), veh = Core.find(doc, 'vehicle') || doc;
  const maps = new Map(); for (const m of Core.findAll(veh, e => e.tag === 'i3dMapping')) maps.set(m.attrs.id, m.attrs.node);
  const nodeOf = ref => { if (!ref) return null; const p = /^\d+>/.test(ref) ? ref : maps.get(ref); return p ? byPath.get(p) || null : null; };
  // every choice in the shop starts on its default: its parts shown, the others' hidden
  const vis = new Map(), slots = new Map(); // slots: material name -> { diffuse, color } the default choices give it
  const apply = (oc, on) => { const id = nodeOf(oc.attrs.node); if (!id) return; const k = on ? 'Active' : 'Inactive', o = vis.get(id) || {};
    if (oc.attrs['visibility' + k] != null) o.visibility = oc.attrs['visibility' + k] === 'true';
    for (const t of ['translation', 'rotation', 'scale']) if (oc.attrs[t + k] != null) o[t] = vec3(oc.attrs[t + k]); vis.set(id, o); };
  for (const set of Core.findAll(veh, e => /Configurations$/.test(e.tag))) {
    const one = set.tag.replace(/s$/, ''), items = set.children.filter(c => c.tag === one); if (!items.length) continue;
    const def = items.find(c => c.attrs.isDefault === 'true') || items[0], ocs = it => Core.findAll(it, e => e.tag === 'objectChange');
    for (const it of items) if (it !== def) ocs(it).forEach(oc => apply(oc, false));
    ocs(def).forEach(oc => apply(oc, true));
    for (const m of Core.kids(def, 'material')) { const name = m.attrs.materialSlotName || m.attrs.slotName; if (!name) continue; const o = slots.get(name) || {};
      const t = Core.kids(m, 'textures')[0], d = t && modRef(t.attrs.diffuse); if (d) o.diffuse = d; if (m.attrs.color && /^[\d.\s]+$/.test(m.attrs.color)) o.color = vec3(m.attrs.color).slice(0, 3); slots.set(name, o); }
    const pc = def.attrs.color && /^[\d.\s]+$/.test(def.attrs.color) ? vec3(def.attrs.color).slice(0, 3) : def.attrs.materialTemplateName ? (TEMPLATES.map || new Map()).get(def.attrs.materialTemplateName.toLowerCase()) : null;
    if (pc) for (const m of Core.kids(set, 'material')) { const name = m.attrs.materialSlotName; if (name) slots.set(name, Object.assign(slots.get(name) || {}, { color: pc })); } // a colour choice paints the set's slots
  }
  out.vis = vis; out.slots = slots;
  const elOf = id => Core.findAll(P.doc, e => e.attrs && e.attrs.nodeId === id)[0];
  const localOf = id => { const o = vis.get(id), el = elOf(id); if (!o || !el || !(o.translation || o.rotation || o.scale)) return null;
    return Core.mat(o.translation || vec3(el.attrs.translation, [0, 0, 0]), o.rotation || vec3(el.attrs.rotation, [0, 0, 0]), o.scale || vec3(el.attrs.scale, [1, 1, 1])); };
  // wheels of the default wheel choice
  const wcs = Core.find(veh, 'wheelConfigurations'), items = wcs ? wcs.children.filter(c => c.tag === 'wheelConfiguration') : [];
  const wc = items.find(c => c.attrs.isDefault === 'true') || items[0], wheelsEl = wc ? Core.find(wc, 'wheels') : Core.find(veh, 'wheels');
  const wheels = wheelsEl ? wheelsEl.children.filter(c => c.tag === 'wheel') : []; out.wheels = wheels.length;
  out.extras = (async () => {
    const list = [], xmlCache = new Map();
    const wheelXml = async ref => { const p = modRef(ref); if (!p) return null; if (!xmlCache.has(p)) xmlCache.set(p, anyFile(p).then(u8 => u8 ? Core.parseXML(new TextDecoder().decode(u8).replace(/^﻿/, '')) : null).catch(() => null)); return xmlCache.get(p); };
    const PARTS = ['tire', 'outerRim', 'innerRim', 'additional'];
    async function addWheel(file, configId, isLeft, own, anchorId, anchorLocal, inwardBase) {
      const wx = await wheelXml(file), root = wx && (Core.find(wx, 'wheel') || wx); if (!root) return 0;
      const def = Core.find(root, 'default'), conf = configId ? Core.findAll(root, e => e.tag === 'configuration' && e.attrs.id === configId)[0] : null;
      const pick = (el, tag) => el ? Core.kids(el, tag)[0] : null, attrs = tag => Object.assign({}, (pick(def, tag) || {}).attrs, (pick(conf, tag) || {}).attrs, (own && pick(own, tag) || {}).attrs);
      const width = +(attrs('physics').width || 0.4);
      for (const tag of PARTS) {
        const a = attrs(tag); if (!Object.keys(a).length) continue;
        const nodeStr = (isLeft ? (a.nodeLeft || a.node) : (a.nodeRight || a.node)) || (tag.endsWith('Rim') ? '0|0' : null);
        if (!a.filename || a.filename === '-' || !nodeStr || nodeStr === '-') continue;
        const p = modRef(a.filename), f = p && await partFile(p); if (!f) continue;
        const wd = a.widthAndDiam ? vec3(a.widthAndDiam) : null;
        list.push({ i3dPath: f.i3dPath, text: f.text, shapes: f.shapes, nodePath: nodeStr, anchorId, anchorLocal, flip: !isLeft && !a.nodeRight, // a part made for the left is turned round for the right
          scale: wd ? [wd[0] * 0.0254, wd[1] * 0.0254, wd[1] * 0.0254] : a.scale ? vec3(a.scale) : null, inward: inwardBase + (+a.offset || 0) });
      }
      return width;
    }
    for (const w of wheels) {
      try {
        const ph = Core.kids(w, 'physics')[0] || w, anchorId = nodeOf(ph.attrs.driveNode) || nodeOf(ph.attrs.repr); if (!anchorId) continue;
        const left = w.attrs.isLeft === 'true', anchorLocal = localOf(anchorId);
        const width = await addWheel(w.attrs.filename, w.attrs.configId, left, w, anchorId, anchorLocal, 0);
        for (const aw of Core.kids(w, 'additionalWheel')) { // twin wheels: next to the main one, towards the middle
          const aLeft = aw.attrs.isLeft != null ? aw.attrs.isLeft === 'true' : left, wx = await wheelXml(aw.attrs.filename || w.attrs.filename);
          const r2 = wx && (Core.find(wx, 'wheel') || wx), d2 = r2 && Core.find(r2, 'default'), ph2 = d2 && Core.kids(d2, 'physics')[0], w2 = +((ph2 && ph2.attrs.width) || width || 0.4);
          await addWheel(aw.attrs.filename || w.attrs.filename, aw.attrs.configId, aLeft, aw, anchorId, anchorLocal, (width || 0.4) / 2 + w2 / 2 + (+aw.attrs.offset || 0));
        }
      } catch (e) { console.warn('wheel', e); }
    }
    return list;
  })();
  return out;
}
let loadedModel = null, weldCache = new Map(), partCache = new Map();
async function loadModel(i3d) {
  const M = S.mod; if (loadedModel === M.name + '|' + i3d && S.viewer) { drawStickers(); return; }
  const st = $('viewStatus'); st.hidden = false; st.textContent = 'Reading the 3D model…'; await tick(); await tick();
  try {
    const text = new TextDecoder().decode(M.files.get(i3d)).replace(/^﻿/, '');
    const shapes = partsOf(i3d).shapes;
    try { await loadTemplates(); } catch (e) {}
    let look = { vis: null, extras: null, slots: null }; try { look = defaultLook(i3d); } catch (e) { console.warn(e); }
    await S.viewer.load({ i3dPath: i3d, text, shapes, files: M.files, getFile: anyFile, vis: look.vis, extras: look.extras, slots: look.slots });
    loadedModel = M.name + '|' + i3d; st.hidden = true; drawStickers();
  } catch (e) { st.textContent = 'This model couldn’t be shown: ' + e.message; }
}
/* ---- logo picker: pictures, folders and search instead of a long list ---- */
const PICK = { folder: '', onPick: null, cur: '' };
function openLogoPicker(cur, onPick) {
  if (!S.lib.length) { toast('Add logos in the Logo library first.'); return; }
  PICK.cur = cur; PICK.onPick = onPick; $('pickSearch').value = ''; $('pickDlg').hidden = false; drawPicker(); setTimeout(() => $('pickSearch').focus(), 30);
}
function drawPicker() {
  const q = ($('pickSearch').value || '').trim().toLowerCase(), fs = libFolders(), box = $('pickFolders'), grid = $('pickGrid'); box.innerHTML = ''; grid.innerHTML = '';
  if (PICK.folder && PICK.folder !== '\u0000' && !fs.some(([f]) => f === PICK.folder)) PICK.folder = '';
  if (fs.length) for (const [k, label] of [['', 'All'], ...fs.map(([f]) => [f, f]), ...(S.lib.some(l => !folderOf(l)) ? [['\u0000', 'No folder']] : [])]) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.setAttribute('aria-pressed', PICK.folder === k); b.onclick = () => { PICK.folder = k; drawPicker(); }; box.appendChild(b); }
  const ok = l => (!q || q.split(/\s+/).every(w => (l.name + ' ' + folderOf(l)).toLowerCase().includes(w))) && (!PICK.folder || (PICK.folder === '\u0000' ? !folderOf(l) : folderOf(l) === PICK.folder));
  const grouped = !PICK.folder && fs.length && !q, list = grouped ? [...fs.map(([f]) => f), ''].flatMap(f => S.lib.filter(l => folderOf(l) === f)) : S.lib.filter(ok);
  let last; let n = 0;
  for (const l of list) {
    if (grouped && folderOf(l) !== last) { last = folderOf(l); const h = document.createElement('h3'); h.className = 'libhead'; h.textContent = last || 'No folder'; grid.appendChild(h); }
    const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-pressed', l.id === PICK.cur);
    b.innerHTML = '<div class="pv checker"><img alt=""></div><span></span>'; b.querySelector('img').src = thumbURL(l.canvas); b.querySelector('span').textContent = l.name;
    b.onclick = () => { $('pickDlg').hidden = true; PICK.onPick && PICK.onPick(l.id); }; grid.appendChild(b); n++;
  }
  if (!n) grid.innerHTML = '<div class="empty" style="grid-column:1/-1">No logos match.</div>';
}
$('pickSearch').addEventListener('input', drawPicker);
$('pickClose').onclick = () => { $('pickDlg').hidden = true; };
$('pickDlg').addEventListener('click', e => { if (e.target === $('pickDlg')) $('pickDlg').hidden = true; });
$('pickSearch').addEventListener('keydown', e => { if (e.key === 'Escape') $('pickDlg').hidden = true; if (e.key === 'Enter') { const b = $('pickGrid').querySelector('button'); if (b) b.click(); } });
function showPlaceLogo() { const l = logoById($('placeLogo').value), b = $('placeLogoBtn'); b.disabled = !l; b.querySelector('img').src = l ? thumbURL(l.canvas) : ''; b.querySelector('img').hidden = !l; b.querySelector('span').textContent = l ? l.name : 'Add logos in the Logo library first'; }
$('placeLogoBtn').onclick = () => openLogoPicker($('placeLogo').value, id => { $('placeLogo').value = id; $('placeLogo').dispatchEvent(new Event('change')); showPlaceLogo(); });
function fillPlaceLogos() {
  const sel = $('placeLogo'), cur = sel.value; sel.innerHTML = '';
  if (!S.lib.length) { const o = document.createElement('option'); o.textContent = 'Add logos in the Logo library first'; sel.appendChild(o); sel.disabled = true; showPlaceLogo(); return; }
  sel.disabled = false; for (const l of S.lib) { const o = document.createElement('option'); o.value = l.id; o.textContent = l.name; sel.appendChild(o); }
  const st = selected(); sel.value = st ? st.logo : (S.lib.some(l => l.id === cur) ? cur : S.lib[0].id);
  showPlaceLogo();
}
const selected = () => S.mod && S.mod.place && S.mod.stickers.find(x => x.id === S.mod.place.sel) || null;
$('placeLogo').addEventListener('change', e => { const st = selected(); if (st) { st.logo = e.target.value; drawStickers(); updateChanges(); } });
const V = { sub: (a, b) => a.map((v, i) => v - b[i]), add: (a, b) => a.map((v, i) => v + b[i]), mul: (a, k) => a.map(v => v * k), dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], norm: a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); } };
function frameOf(normal, rotDeg) { // right/up directions on the surface; text reads normally from outside
  const n = V.norm(normal), ref = Math.abs(n[1]) > 0.92 ? [0, 0, 1] : [0, 1, 0];
  let r = V.norm(V.cross(ref, n)), u = V.cross(n, r);
  const a = rotDeg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return { n, r: V.add(V.mul(r, c), V.mul(u, s)), u: V.sub(V.mul(u, c), V.mul(r, s)) };
}
function cornersOf(p, rotDeg, width, aspect, normal) {
  const f = frameOf(normal, rotDeg), h = width / aspect, c = V.add(p, V.mul(f.n, 0.004)), hw = V.mul(f.r, width / 2), hh = V.mul(f.u, h / 2);
  return [V.sub(V.sub(c, hw), hh), V.sub(V.add(c, hw), hh), V.add(V.add(c, hw), hh), V.add(V.sub(c, hw), hh)];
}
/** The sticker's shape on the part: wrapped onto the surface when the part's mesh is known, else a flat card. */
/** Every part of a model with its world matrix, read from the mod files (same maths as the 3D view). */
function partsOf(i3d) {
  const M = S.mod, key = M.name + '|' + i3d; if (partCache.has(key)) return partCache.get(key);
  const text = new TextDecoder().decode(M.files.get(i3d)).replace(/^\uFEFF/, ''), doc = Core.parseXML(text), root = Core.find(doc, 'i3D') || doc;
  const shapes = Core.readAllShapes(M.files.get(i3d + '.shapes')), nodes = new Map(), world = new Map(), vec = (v, d) => v ? v.trim().split(/\s+/).map(Number) : d;
  (function walk(el, W) { for (const c of el.children) { if (!['Shape', 'TransformGroup', 'Light', 'Camera', 'Dynamic', 'AudioSource'].includes(c.tag)) continue;
    const a = c.attrs, Wc = Core.mmul(W, Core.mat(vec(a.translation, [0, 0, 0]), vec(a.rotation, [0, 0, 0]), vec(a.scale, [1, 1, 1])));
    if (a.nodeId) world.set(a.nodeId, { W: Wc, name: a.name || '', tag: c.tag });
    if (c.tag === 'Shape' && a.shapeId && a.nodeId) nodes.set(a.nodeId, { W: Wc, shapeId: +a.shapeId }); walk(c, Wc); } })(Core.find(root, 'Scene') || root, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const r = { shapes, nodes, world, doc }; partCache.set(key, r); return r;
}
function welded(i3d, nodeId) {
  const key = S.mod.name + '|' + i3d + '|' + nodeId; if (weldCache.has(key)) return weldCache.get(key);
  let m = null;
  try {
    const P = partsOf(i3d), n = P.nodes.get(nodeId), g = n && P.shapes.get(n.shapeId);
    if (g) { const W = n.W, pos = new Float32Array(g.pos.length);
      for (let i = 0; i < g.pos.length; i += 3) { const x = g.pos[i], y = g.pos[i + 1], z = g.pos[i + 2];
        pos[i] = W[0] * x + W[4] * y + W[8] * z + W[12]; pos[i + 1] = W[1] * x + W[5] * y + W[9] * z + W[13]; pos[i + 2] = W[2] * x + W[6] * y + W[10] * z + W[14]; }
      m = Core.weldMesh(pos, g.tris); }
  } catch (e) { console.warn(e); }
  weldCache.set(key, m); return m;
}
const geomCache = new Map();
function stickerGeom(i3d, point, normal, rot, width, aspect, nodeId, face, wrap = true) { // cached, so only a sticker that moved is wrapped again
  const key = [S.mod.name, i3d, nodeId, face, rot, width, aspect, wrap, ...point, ...normal].join('|');
  if (geomCache.has(key)) return geomCache.get(key);
  if (geomCache.size > 400) geomCache.clear();
  const g = stickerGeomNow(i3d, point, normal, rot, width, aspect, nodeId, face, wrap); g.key = key; geomCache.set(key, g); return g;
}
function stickerGeomNow(i3d, point, normal, rot, width, aspect, nodeId, face, wrap) {
  const m = welded(i3d, nodeId), f = frameOf(normal, rot);
  if (m) { try { const g = Core.wrapDecal(m, { point, n: f.n, r: f.r, u: f.u, w: width, h: width / aspect, face: face == null ? -1 : face, maxBendCos: wrap ? -0.2 : 0.77 }); if (g) return { mesh: g }; } catch (e) { console.warn(e); } }
  return { corners: cornersOf(point, rot, width, aspect, normal) };
}
function logoAspect(id) { const l = logoById(id); return l ? l.canvas.width / l.canvas.height : 2; }
function updateTwin(st) {
  st.twin = null; if (!st.mirror || !S.viewer) return;
  if (Math.abs(st.point[0]) < 0.05) { st.twinNote = 'This sticker is on the centre line, so there’s no other side.'; return; }
  const p = [-st.point[0], st.point[1], st.point[2]], n = [-st.normal[0], st.normal[1], st.normal[2]];
  const hit = S.viewer.castAt(V.add(p, V.mul(n, 0.25)), V.mul(n, -1), 0.6);
  if (!hit) { st.twinNote = 'No matching surface found on the other side.'; return; }
  st.twin = { point: hit.point, normal: n, nodeId: hit.nodeId, name: hit.name, face: hit.face, parentM: S.viewer.worldMatrixOf(hit.nodeId) }; st.twinNote = '';
}
function defaultWidth() { // about a fourteenth of the model's size: ~0.6 m on a truck, bigger on a shed
  const s = S.viewer && S.viewer.modelSize || 7; return Math.round(Math.min(3, Math.max(0.3, s / 14)) * 20) / 20;
}
function moveTo(st, hit) { Object.assign(st, { point: hit.point, normal: hit.normal, nodeId: hit.nodeId, name: hit.name, face: hit.face, parentM: S.viewer.worldMatrixOf(hit.nodeId) }); }
let dragTimer = 0;
function dragSticker(id, hit) {
  const pl = S.mod.plates.find(x => x.id === id); if (pl) { const first = S.mod.place.sel !== id; S.mod.place.sel = id; if (!pl.mount) moveTo(pl, hit); drawStickers(!first); return; } // plates on the game's spots stay put
  const st = S.mod.stickers.find(x => x.id === id); if (!st) return;
  const first = S.mod.place.sel !== id; if (first) S.mod.place.sel = id;
  moveTo(st, hit); drawStickers(!first); // while dragging, only the 3D view is redrawn
  clearTimeout(dragTimer); dragTimer = setTimeout(() => { updateTwin(st); drawStickers(); }, 250); // the far-side copy follows once the drag settles
}
function dragEnd(id) { clearTimeout(dragTimer); const st = S.mod.stickers.find(x => x.id === id); if (st) updateTwin(st); drawStickers(); }
/* ---- licence plates: the game's plate on a new mount, or your own plate (your design and letters, part of the model) ---- */
const PLATE_SIZE = { SQUARISH: [0.305, 0.152], ELONGATED: [0.52, 0.11] };
let placeMode = 'logo', plateStyle = store.get('plateStyle') === 'game' ? 'game' : 'mine';
function showPlaceMode() {
  document.querySelectorAll('#placeMode button').forEach(x => x.setAttribute('aria-pressed', x.dataset.m === placeMode));
  $('fPlaceLogo').hidden = placeMode !== 'logo'; $('plateBox').hidden = placeMode !== 'plate';
  if (placeMode === 'plate') drawPlateBox();
}
document.querySelectorAll('#placeMode button').forEach(b => b.onclick = () => { placeMode = b.dataset.m; showPlaceMode(); });
document.querySelectorAll('#plStyle button').forEach(b => b.onclick = () => { plateStyle = b.dataset.s; store.set('plateStyle', plateStyle); drawPlateBox(); });
const plateCanvases = {};
function plateCanvas(type) { // what the 3D view shows where the game's plate will go
  if (plateCanvases[type]) return plateCanvases[type];
  const [w, h] = PLATE_SIZE[type], c = document.createElement('canvas'); c.width = 512; c.height = Math.round(512 * h / w); const g = c.getContext('2d'), r = 26;
  g.fillStyle = '#f4f6f8'; g.strokeStyle = '#1d2b3a'; g.lineWidth = 12; g.beginPath(); g.roundRect(6, 6, c.width - 12, c.height - 12, r); g.fill(); g.stroke();
  g.fillStyle = '#1d2b3a'; g.font = `700 ${Math.round(c.height * 0.48)}px "Public Sans", sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('GAME PLATE', c.width / 2, c.height * 0.55);
  return (plateCanvases[type] = c);
}
/* your own plate: one text and design per model, drawn with the Logo maker's licence plate layout */
const plateInitials = () => copyTag().toUpperCase().slice(0, 4);
const plateNumberText = n => `${plateInitials()} ${String(n).padStart(3, '0')}`;
function nextPlateText() { // the next free number, counting plates you already gave numbers in this mod
  let n = Math.max(1, +(store.get('plateNext') || 1));
  const used = new Set([...(S.mod && S.mod.myPlates ? S.mod.myPlates.values() : [])].map(x => x.text));
  while (used.has(plateNumberText(n))) n++; return plateNumberText(n);
}
function myPlateState(i3d) {
  const M = S.mod; if (!M.myPlates) M.myPlates = new Map();
  if (!M.myPlates.has(i3d)) M.myPlates.set(i3d, { text: nextPlateText(), design: store.get('plateDesign') || '', gameOff: true });
  const ps = M.myPlates.get(i3d); if (ps.design && !logoById(ps.design)) ps.design = ''; return ps;
}
const isPlateDesign = l => l && l.recipe && /^plate/.test(l.recipe.template || '');
function plateRecipe(ps, type) {
  const l = ps.design && logoById(ps.design), est = (window.FDS_DEFAULTS || {}).est || '';
  const r = isPlateDesign(l) ? Object.assign({}, l.recipe) : Object.assign({}, LM_PRESETS.plate, { l2: farmName(), l3: est });
  delete r.plate; delete r.photoName; r.l1 = ps.text || ' '; r.template = type === 'ELONGATED' ? 'plateWide' : 'plate'; return r;
}
const plateArt = new Map();
function plateArtFor(ps, type) { // a promise of the plate picture, rendered once per text/design/shape
  const r = plateRecipe(ps, type), key = JSON.stringify(r);
  if (!plateArt.has(key)) { const e = { canvas: null }; e.p = svgCanvas(Object.assign({ fonts: window.LM_FONTS }, r), 1).then(c => (e.canvas = c)); e.p.catch(err => console.warn(err)); plateArt.set(key, e); }
  return plateArt.get(key);
}
function plateArtNow(i3d, type) { // the picture if it's ready; otherwise starts it and redraws when done
  const e = plateArtFor(myPlateState(i3d), type); if (e.canvas) return e.canvas;
  e.p.then(() => { drawStickers(); drawPlateBox(); }, () => {}); return null;
}
/** The game plate spots on the vehicles that use this model, with where they are. */
const spotCache = new Map();
function gamePlateSpots(i3d) {
  const key = S.mod.name + '|' + i3d; if (!spotCache.has(key)) spotCache.set(key, readPlateSpots(i3d)); return spotCache.get(key);
}
function readPlateSpots(i3d) {
  const P = partsOf(i3d), paths = Core.nodePaths(P.doc), byPath = new Map([...paths].map(([id, p]) => [p, id])), out = [], seen = new Set();
  for (const v of vehiclesUsing(i3d)) for (const sp of Core.licensePlateSpots(xmlText(v.xml))) {
    const nodeId = sp.path && byPath.get(sp.path), w = nodeId && P.world.get(nodeId); if (!w || seen.has(nodeId)) continue; seen.add(nodeId);
    out.push({ nodeId, W: w.W, name: w.name, position: sp.position, type: PLATE_SIZE[sp.type] ? sp.type : 'SQUARISH' });
  }
  return out;
}
function drawPlateBox() {
  const M = S.mod; if (!M || !M.place || $('plateBox').hidden) return; const i3d = M.place.i3d, mine = plateStyle === 'mine';
  document.querySelectorAll('#plStyle button').forEach(x => x.setAttribute('aria-pressed', x.dataset.s === plateStyle));
  $('myPlateBox').hidden = !mine;
  $('plateHint').textContent = mine ? 'Click the vehicle where your plate should go. It becomes part of the model, with your letters and design, the same on every copy you buy.'
    : 'Click the back (or front) of the vehicle where the plate should go. The game draws its own plate there (the style comes from the map), and you type its text when you buy or configure the vehicle.';
  if (!mine) return;
  const ps = myPlateState(i3d);
  if (document.activeElement !== $('plText')) $('plText').value = ps.text;
  const d = $('plDesign'); d.innerHTML = ''; d.add(new Option('Standard (your farm colours)', ''));
  for (const l of S.lib.filter(isPlateDesign)) d.add(new Option(l.name, l.id)); d.value = ps.design;
  const c = plateArtNow(i3d, 'SQUARISH'); if (c) $('plPreview').src = thumbURL(c);
  const spots = vehiclesUsing(i3d).length ? gamePlateSpots(i3d) : [], done = spots.filter(sp => M.plates.some(p => p.i3d === i3d && p.mount && p.mount.nodeId === sp.nodeId));
  $('plSpots').hidden = !spots.length;
  $('plSpotsInfo').textContent = !spots.length ? '' : done.length === spots.length ? `Your plate is on all ${spots.length} of this vehicle’s plate spot${spots.length === 1 ? '' : 's'}.`
    : `This vehicle has ${spots.length} game plate spot${spots.length === 1 ? '' : 's'} (${[...new Set(spots.map(s => s.position === 'FRONT' ? 'front' : 'back'))].join(' and ')}).`;
  $('plUseSpots').hidden = done.length === spots.length;
  const anyGame = spots.length > 0; $('plGameOffRow').hidden = !anyGame; $('plGameOff').checked = ps.gameOff;
}
$('plText').addEventListener('input', e => { const ps = myPlateState(S.mod.place.i3d); ps.text = e.target.value.toUpperCase().replace(/[^A-Z0-9 .\-·&]/g, '').slice(0, 10); if (e.target.value !== ps.text) e.target.value = ps.text;
  clearTimeout(plateArt.timer); plateArt.timer = setTimeout(() => { drawStickers(); drawPlateBox(); }, 250); });
$('plDesign').addEventListener('change', e => { myPlateState(S.mod.place.i3d).design = e.target.value; store.set('plateDesign', e.target.value); drawStickers(); drawPlateBox(); });
$('plGameOff').addEventListener('change', e => { myPlateState(S.mod.place.i3d).gameOff = e.target.checked; updateChanges(); });
$('plUseSpots').onclick = () => {
  const M = S.mod, i3d = M.place.i3d; let n = 0;
  for (const sp of gamePlateSpots(i3d)) { if (M.plates.some(p => p.i3d === i3d && p.mount && p.mount.nodeId === sp.nodeId)) continue;
    M.plates.push({ id: 'pl' + Date.now().toString(36) + (n++), kind: 'plate', style: 'mine', i3d, mount: sp, name: sp.name, pos: sp.position, type: sp.type, rot: 0 }); }
  myPlateState(i3d).gameOff = true; drawStickers(); drawPlateBox(); updateChanges();
  toast(n ? `Your plate is on ${n} plate spot${n === 1 ? '' : 's'}. The game’s own plates come off this vehicle.` : 'Your plate is already on every plate spot.');
};
const selectedPlate = () => S.mod && S.mod.place && S.mod.plates.find(x => x.id === S.mod.place.sel) || null;
function placePlate(hit) {
  const M = S.mod, n = hit.normal, pos = Math.abs(n[2]) > 0.5 ? (n[2] > 0 ? 'FRONT' : 'BACK') : (hit.point[2] > (S.viewer.modelCenter || [0, 0, 0])[2] ? 'FRONT' : 'BACK'); // facing first, else which half of the vehicle (vehicles face +Z)
  const pl = { id: 'pl' + Date.now().toString(36), kind: 'plate', style: plateStyle, i3d: M.place.i3d, point: hit.point, normal: n, nodeId: hit.nodeId, name: hit.name, face: hit.face, parentM: S.viewer.worldMatrixOf(hit.nodeId), rot: 0, pos, type: 'SQUARISH' };
  if (pl.style === 'mine') myPlateState(pl.i3d);
  M.plates.push(pl); M.place.sel = pl.id; drawStickers(); drawPlateBox(); updateChanges();
  toast(pl.style === 'mine' ? `Your plate “${myPlateState(pl.i3d).text}” is on “${hit.name || 'part'}”. Drag it to move it.` : `Game plate mount added on “${hit.name || 'part'}” (${pos === 'FRONT' ? 'front' : 'back'}). Drag it to move it.`);
}
$('plDelete').onclick = () => { const M = S.mod, p = selectedPlate(); if (!p) return; M.plates = M.plates.filter(x => x !== p); M.place.sel = null; drawStickers(); drawPlateBox(); updateChanges(); };
$('plPos').addEventListener('change', e => { const p = selectedPlate(); if (p) { p.pos = e.target.value; drawStickers(); } });
$('plType').addEventListener('change', e => { const p = selectedPlate(); if (p) { p.type = e.target.value; drawStickers(); } });
$('plRot').addEventListener('input', e => { const p = selectedPlate(); if (p) { p.rot = +e.target.value; drawStickers(); } });
function plateWorld(p) { // world matrix of the plate mount: +Z out of the surface, +Y up
  if (p.mount) return new THREE.Matrix4().fromArray(p.mount.W);
  const f = frameOf(p.normal, p.rot), m = new THREE.Matrix4().makeBasis(new THREE.Vector3(...f.r), new THREE.Vector3(...f.u), new THREE.Vector3(...f.n));
  m.setPosition(new THREE.Vector3(...V.add(p.point, V.mul(f.n, 0.003)))); return m;
}
/** Your plate's four corners in the mount's own space (real size, 3 mm in front of the mount), and in the world. */
function plateQuad(p) {
  const [w, h] = PLATE_SIZE[p.type], Wm = plateWorld(p), sc = new THREE.Vector3(); Wm.decompose(new THREE.Vector3(), new THREE.Quaternion(), sc);
  const local = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([x, y]) => [x / sc.x, y / sc.y, 0.003 / sc.z]);
  return { local, world: local.map(v => new THREE.Vector3(...v).applyMatrix4(Wm).toArray()) };
}
const platePoint = p => p.point || new THREE.Vector3().setFromMatrixPosition(plateWorld(p)).toArray();
function placeAt(hit) {
  if (placeMode === 'plate') return placePlate(hit);
  if (!S.lib.length) { toast('Add a logo to your Logo library first.'); return; }
  const M = S.mod, logo = $('placeLogo').value;
  const st = { id: 'st' + Date.now().toString(36), i3d: M.place.i3d, logo, point: hit.point, normal: hit.normal, nodeId: hit.nodeId, name: hit.name, face: hit.face, parentM: S.viewer.worldMatrixOf(hit.nodeId), width: defaultWidth(), rot: 0, mirror: false, twin: null, twinNote: '' };
  M.stickers.push(st); M.place.sel = st.id; drawStickers(); updateChanges();
  toast(`Sticker placed on “${hit.name || 'part'}”. Drag it to move it, or adjust it on the right.`);
}
/* ---- shop choice for placed logos (vehicles: a free designN configuration switches sticker copies on and off) ---- */
const vehCache = new Map();
function vehiclesUsing(i3d) { // cached: reading every XML in a big pack on each redraw made dragging slow
  const M = S.mod, sig = M.name + '|' + i3d + '|' + [...M.textEdits].map(([k, v]) => k + ':' + v.length).join(',') + '|' + (M.storeNames ? M.storeNames.size : 0);
  if (vehCache.has(sig)) return vehCache.get(sig).map(v => Object.assign({}, v));
  if (vehCache.size > 200) vehCache.clear();
  const out = readVehiclesUsing(i3d); vehCache.set(sig, out); return out.map(v => Object.assign({}, v));
}
function readVehiclesUsing(i3d) {
  const out = [];
  for (const k of S.mod.files.keys()) { if (!/\.xml$/i.test(k) || /moddesc\.xml$/i.test(k)) continue; let t; try { t = xmlText(k); } catch (e) { continue; }
    const v = Core.vehicleI3d(t); if (v && v.toLowerCase() === i3d.toLowerCase()) out.push({ xml: k, slot: Core.freeDesignSlot(t), name: (Core.storeName(t, texts()) || {}).text || baseName(k) }); }
  return out;
}
function shopLogoState(i3d) {
  const M = S.mod; if (!M.shopLogos.has(i3d)) M.shopLogos.set(i3d, { on: false, title: 'Farm logo', logos: [], none: true, def: '' });
  return M.shopLogos.get(i3d);
}
function drawShopLogo() {
  const M = S.mod; if (!M || !M.place) return; const i3d = M.place.i3d, st = shopLogoState(i3d), vs = vehiclesUsing(i3d), ok = vs.filter(v => v.slot);
  const here = M.stickers.filter(x => x.i3d === i3d);
  $('slOn').disabled = !ok.length || !S.lib.length; $('slOn').checked = st.on && ok.length > 0; $('slBody').hidden = !$('slOn').checked;
  $('slInfo').textContent = !vs.length ? 'Buildings and other items without a shop configure screen always show their logos.'
    : !ok.length ? 'This vehicle already uses all 8 design choices the game allows, so a logo choice can’t be added.'
    : !st.on ? `Adds a choice to the configure screen of ${ok.map(v => v.name).join(', ')}, so you pick the logo (or none) when you buy it.`
    : `Every logo you placed on this model shows the one picked in the shop.${here.length ? '' : ' Place at least one logo first.'}${vs.length > ok.length ? ' Skipped: ' + vs.filter(v => !v.slot).map(v => v.name).join(', ') + ' (no free design choice).' : ''}`;
  if (!$('slOn').checked) return;
  $('slTitle').value = st.title;
  const pick = $('slLogos'); pick.innerHTML = '';
  st.logos = st.logos.filter(id => S.lib.some(l => l.id === id));
  if (!st.logos.length) st.logos = [...new Set(here.map(x => x.logo))].filter(id => S.lib.some(l => l.id === id)).concat(S.lib.length ? [] : []);
  if (!st.logos.length && S.lib[0]) st.logos = [S.lib[0].id];
  for (const l of S.lib) { const lab = document.createElement('label'), cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = st.logos.includes(l.id);
    cb.onchange = () => { st.logos = S.lib.filter(x => x === l ? cb.checked : st.logos.includes(x.id)).map(x => x.id); drawShopLogo(); updateChanges(); };
    lab.append(cb, document.createTextNode(l.name)); pick.appendChild(lab); }
  $('slNone').checked = st.none;
  const d = $('slDef'); d.innerHTML = ''; if (st.none) d.add(new Option('No logo', 'none'));
  for (const id of st.logos) d.add(new Option(logoById(id).name, id));
  if (![...d.options].some(o => o.value === st.def)) st.def = st.logos[0] || 'none'; d.value = st.def;
}
$('slOn').addEventListener('change', e => { shopLogoState(S.mod.place.i3d).on = e.target.checked; drawShopLogo(); updateChanges(); });
$('slTitle').addEventListener('input', e => { shopLogoState(S.mod.place.i3d).title = e.target.value; });
$('slNone').addEventListener('change', e => { shopLogoState(S.mod.place.i3d).none = e.target.checked; drawShopLogo(); });
$('slDef').addEventListener('change', e => { shopLogoState(S.mod.place.i3d).def = e.target.value; });
function selectSticker(id) { S.mod.place.sel = id; drawStickers(); }
const canvasNo = new WeakMap(); let canvasN = 0;
const canvasKey = c => { if (!canvasNo.has(c)) canvasNo.set(c, ++canvasN); return canvasNo.get(c); };
function drawStickers(quick) { // quick: only the 3D view (used while dragging)
  const M = S.mod; if (!M || !M.place || !S.viewer) return;
  const here = M.stickers.filter(st => st.i3d === M.place.i3d), list = [];
  const item = (id, g, logo, selected) => ({ id, ...g, logo, selected, key: g.key ? `${id}|${g.key}|${canvasKey(logo)}|${selected ? 1 : 0}` : null });
  for (const st of here) {
    const l = logoById(st.logo); if (!l) continue; const asp = logoAspect(st.logo), sel = st.id === M.place.sel;
    list.push(item(st.id, stickerGeom(st.i3d, st.point, st.normal, st.rot, st.width, asp, st.nodeId, st.face, st.wrap !== false), l.canvas, sel));
    if (st.twin) list.push(item(st.id, stickerGeom(st.i3d, st.twin.point, st.twin.normal, -st.rot, st.width, asp, st.twin.nodeId, st.twin.face, st.wrap !== false), l.canvas, sel));
  }
  const plateLook = p => (p.style === 'mine' && plateArtNow(p.i3d, p.type)) || plateCanvas(p.type);
  for (const p of M.plates.filter(x => x.i3d === M.place.i3d)) { const corners = plateQuad(p).world; list.push(item(p.id, { corners, key: corners.flat().join(',') }, plateLook(p), p.id === M.place.sel)); }
  S.viewer.setStickers(list);
  if (quick) return;
  const pl = selectedPlate(); $('plateEdit').hidden = !pl;
  if (pl) { const mine = pl.style === 'mine'; $('plPos').value = pl.pos; $('plType').value = pl.type; $('plRot').value = pl.rot; $('plRotV').textContent = pl.rot + '°';
    $('plTitle').textContent = mine ? 'Your plate' : 'Game licence plate'; $('fPlPos').hidden = mine; $('fPlRot').hidden = !!pl.mount;
    const vs = vehiclesUsing(pl.i3d);
    $('plInfo').textContent = mine ? (pl.mount ? `On the game’s ${pl.pos === 'FRONT' ? 'front' : 'back'} plate spot “${pl.name || 'plate'}”. ` : `On “${pl.name || 'part'}”. `) + `Shows “${myPlateState(pl.i3d).text}”. Change the text or design above.`
      : `On “${pl.name || 'part'}”. ` + (vs.length ? `Added to ${vs.map(v => v.name).join(', ')}. Type the plate text in the shop.` : 'This model isn’t a vehicle, so the game won’t show a plate here.'); }
  // side panel
  const st = selected(), ed = $('stickerEdit'); ed.hidden = !st;
  if (st) {
    $('stWidth').value = st.width; $('stWidthV').textContent = st.width.toFixed(2) + ' m'; $('stRot').value = st.rot; $('stRotV').textContent = st.rot + '°';
    $('stMirror').checked = st.mirror; $('stWrap').checked = st.wrap !== false; $('placeLogo').value = st.logo; showPlaceLogo();
    $('stInfo').textContent = `On “${st.name || 'part'}”` + (st.twin ? ` and “${st.twin.name || 'part'}”` : '') + (st.twinNote ? '. ' + st.twinNote : '.');
  }
  drawShopLogo(); drawPlateBox();
  const box = $('stickerList'); box.innerHTML = '';
  for (const p of M.plates.filter(x => x.i3d === M.place.i3d)) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'stick'; b.setAttribute('aria-pressed', p.id === M.place.sel);
    b.innerHTML = '<img alt=""><div style="min-width:0"><div class="t"></div><div class="m"></div></div>'; b.querySelector('img').src = thumbURL(plateLook(p));
    b.querySelector('.t').textContent = p.style === 'mine' ? `Your plate “${myPlateState(p.i3d).text}”` : 'Game licence plate';
    b.querySelector('.m').textContent = `${p.pos === 'FRONT' ? 'Front' : 'Back'} · ${p.type === 'ELONGATED' ? 'wide' : 'square'} · ${p.mount ? 'on the game’s plate spot' : 'on ' + (p.name || 'part')}`;
    b.onclick = () => { M.place.sel = p.id; drawStickers(); S.viewer.focus(platePoint(p)); }; box.appendChild(b);
  }
  if (!here.length && !M.plates.some(x => x.i3d === M.place.i3d)) { box.innerHTML = '<div class="empty">No stickers yet. Pick a logo above, then click the model where it should go.</div>'; return; }
  for (const x of here) {
    const l = logoById(x.logo), b = document.createElement('button'); b.type = 'button'; b.className = 'stick'; b.setAttribute('aria-pressed', x.id === M.place.sel);
    b.innerHTML = '<img alt=""><div style="min-width:0"><div class="t"></div><div class="m"></div></div>';
    if (l) b.querySelector('img').src = thumbURL(l.canvas); b.querySelector('.t').textContent = l ? l.name : 'Missing logo';
    b.querySelector('.m').textContent = `${x.width.toFixed(2)} m on ${x.name || 'part'}${x.twin ? ' · both sides' : ''}`;
    b.onclick = () => { selectSticker(x.id); S.viewer.focus(x.point); };
    box.appendChild(b);
  }
}
$('stWidth').addEventListener('input', e => { const st = selected(); if (!st) return; st.width = +e.target.value; drawStickers(); });
$('stRot').addEventListener('input', e => { const st = selected(); if (!st) return; st.rot = +e.target.value; drawStickers(); });
$('stWrap').addEventListener('change', e => { const st = selected(); if (!st) return; st.wrap = e.target.checked; drawStickers(); });
$('stMirror').addEventListener('change', e => { const st = selected(); if (!st) return; st.mirror = e.target.checked; updateTwin(st); drawStickers(); updateChanges(); });
$('stDelete').onclick = () => { const M = S.mod, st = selected(); if (!st) return; M.stickers = M.stickers.filter(x => x !== st); M.place.sel = null; drawStickers(); updateChanges(); };
document.querySelectorAll('.nudge [data-n]').forEach(b => b.onclick = () => {
  const st = selected(); if (!st) return; const [dx, dy] = b.dataset.n.split(',').map(Number), step = +$('stStep').value, f = frameOf(st.normal, st.rot);
  const p = V.add(st.point, V.add(V.mul(f.r, dx * step), V.mul(f.u, dy * step)));
  const hit = S.viewer.castAt(V.add(p, V.mul(f.n, 0.2)), V.mul(f.n, -1), 0.4); // stay on the surface
  if (hit) { moveTo(st, hit); } else { st.point = p; st.face = -1; }
  updateTwin(st); drawStickers();
});
/* ---- snapshot: the 3D view as a picture with your logo on it ---- */
const SNAP = { shot: null, x: 0.97, y: 0.95, ax: 1, ay: 1, drag: null };
function snapBg(g, w, h, kind) {
  if (kind === 'clear') return;
  if (kind === 'sunset') { const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, '#d9531a'); gr.addColorStop(0.55, '#f39a2b'); gr.addColorStop(1, '#fdd77a'); g.fillStyle = gr; }
  else if (kind === 'field') { const gr = g.createRadialGradient(w / 2, h * 0.4, 0, w / 2, h * 0.4, Math.max(w, h) * 0.75); gr.addColorStop(0, '#2f6a2c'); gr.addColorStop(1, '#0f2c12'); g.fillStyle = gr; }
  else if (kind === 'dark') { const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, '#2a2f2b'); gr.addColorStop(1, '#101311'); g.fillStyle = gr; }
  else { const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, '#f4f6f1'); gr.addColorStop(1, '#cfd6c8'); g.fillStyle = gr; }
  g.fillRect(0, 0, w, h);
}
function snapLogoRect(w, h) {
  const l = logoById($('snapLogo').value); if (!l || $('snapLogo').value === '') return null;
  const lw = w * (+$('snapScale').value / 100), lh = lw * l.canvas.height / l.canvas.width, m = Math.round(Math.min(w, h) * 0.03);
  const x = Math.max(m, Math.min(w - lw - m, SNAP.x * w - SNAP.ax * lw)), y = Math.max(m, Math.min(h - lh - m, SNAP.y * h - SNAP.ay * lh));
  return { l, x, y, w: lw, h: lh };
}
function snapCompose(full) {
  const [w, h] = $('snapSize').value.split('x').map(Number), c = full ? document.createElement('canvas') : $('snapCanvas');
  c.width = w; c.height = h; const g = c.getContext('2d');
  snapBg(g, w, h, $('snapBg').value);
  if (SNAP.shot) g.drawImage(SNAP.shot, 0, 0, w, h);
  const r = snapLogoRect(w, h);
  if (r) { g.save(); g.globalAlpha = +$('snapAlpha').value / 100; if ($('snapShadow').checked) { g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = Math.round(w / 120); g.shadowOffsetY = Math.round(w / 400); }
    g.imageSmoothingQuality = 'high'; g.drawImage(r.l.canvas, r.x, r.y, r.w, r.h); g.restore(); }
  $('snapScaleV').textContent = $('snapScale').value + '%'; $('snapAlphaV').textContent = $('snapAlpha').value + '%';
  return c;
}
function snapRender() { // re-render the model at the chosen size, without the orange selection outline
  if (!S.viewer) return; const [w, h] = $('snapSize').value.split('x').map(Number), sel = S.mod.place && S.mod.place.sel;
  if (sel) { S.mod.place.sel = null; drawStickers(); }
  SNAP.shot = S.viewer.snapshotAt(w, h, { fit: $('snapFit').checked });
  if (sel) { S.mod.place.sel = sel; drawStickers(); }
  snapCompose(false);
}
$('btnSnap').onclick = () => {
  const sel = $('snapLogo'), cur = sel.value || store.get('snapLogo'); sel.innerHTML = '<option value="">No logo</option>';
  for (const l of S.lib) { const o = document.createElement('option'); o.value = l.id; o.textContent = l.name; sel.appendChild(o); }
  sel.value = S.lib.some(l => l.id === cur) ? cur : (S.lib[0] ? S.lib[0].id : '');
  for (const k of ['snapSize', 'snapBg', 'snapScale', 'snapAlpha']) { const v = store.get(k); if (v) $(k).value = v; }
  $('snapFit').checked = store.get('snapFit') === '1' || $('snapSize').value === '512x512';
  const items = S.mod && S.mod.place ? storeItemsUsing(S.mod.place.i3d) : []; $('snapShop').hidden = !items.length;
  $('snapShop').title = items.length ? 'Replaces the picture the shop shows for ' + items.map(i => i.name).join(', ') : '';
  $('snapDlg').hidden = false; snapRender();
};
for (const k of ['snapSize', 'snapBg']) $(k).addEventListener('change', () => { store.set(k, $(k).value);
  if (k === 'snapSize' && $(k).value === '512x512') { $('snapBg').value = 'clear'; $('snapFit').checked = true; } // shop pictures: see-through, vehicle filling the frame
  snapRender(); });
$('snapFit').addEventListener('change', () => { store.set('snapFit', $('snapFit').checked ? '1' : '0'); snapRender(); });
/* ---- shop picture: the snapshot becomes the store image of every shop item that uses this model ---- */
function storeItemsUsing(i3d) {
  const out = [];
  for (const k of S.mod.files.keys()) { if (!/\.xml$/i.test(k) || /moddesc\.xml$/i.test(k)) continue; let t; try { t = xmlText(k); } catch (e) { continue; }
    const f = (t.match(/<base>[\s\S]*?<filename>\s*([^<]+?)\s*<\/filename>/) || [])[1], img = (t.match(/<storeData>[\s\S]*?<image>\s*([^<]+?)\s*<\/image>/) || [])[1];
    if (f && img && modRef(f) && modRef(f).toLowerCase() === i3d.toLowerCase()) out.push({ xml: k, image: img, name: (Core.storeName(t, texts()) || {}).text || baseName(k) }); }
  return out;
}
function squareCanvas(src, n) { const c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d'), k = Math.min(n / src.width, n / src.height); g.imageSmoothingQuality = 'high'; g.drawImage(src, (n - src.width * k) / 2, (n - src.height * k) / 2, src.width * k, src.height * k); return c; }
$('snapShop').onclick = () => {
  const M = S.mod, items = storeItemsUsing(M.place.i3d); if (!items.length) return;
  const pic = squareCanvas(snapCompose(true), 512); if (!M.shopPics) M.shopPics = new Map();
  for (const it of items) M.shopPics.set(it.xml, pic);
  updateChanges(); toast(`Shop picture set for ${items.map(i => i.name).join(', ')}. Save the mod to keep it.`);
};
for (const k of ['snapLogo', 'snapScale', 'snapAlpha', 'snapShadow']) $(k).addEventListener('input', () => { if (k !== 'snapShadow') store.set(k, $(k).value); snapCompose(false); });
document.querySelectorAll('#snapPos button').forEach(b => b.onclick = () => { const p = b.dataset.p; SNAP.ax = p[1] === 'l' ? 0 : p[1] === 'r' ? 1 : 0.5; SNAP.ay = p[0] === 't' ? 0 : 1; SNAP.x = SNAP.ax === 0 ? 0.03 : SNAP.ax === 1 ? 0.97 : 0.5; SNAP.y = SNAP.ay === 0 ? 0.05 : 0.95; snapCompose(false); });
(() => { const cv = $('snapCanvas'), pt = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * cv.width, (e.clientY - r.top) / r.height * cv.height]; };
  cv.addEventListener('pointerdown', e => { const r = snapLogoRect(cv.width, cv.height); if (!r) return; const [x, y] = pt(e); if (x < r.x || x > r.x + r.w || y < r.y || y > r.y + r.h) return; SNAP.drag = { dx: x - r.x, dy: y - r.y }; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', e => { const r = snapLogoRect(cv.width, cv.height), [x, y] = pt(e);
    if (!SNAP.drag) { cv.style.cursor = r && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h ? 'grab' : 'default'; return; }
    SNAP.ax = 0; SNAP.ay = 0; SNAP.x = (x - SNAP.drag.dx) / cv.width; SNAP.y = (y - SNAP.drag.dy) / cv.height; cv.style.cursor = 'grabbing'; snapCompose(false); });
  cv.addEventListener('pointerup', () => { SNAP.drag = null; });
})();
$('snapClose').onclick = () => { $('snapDlg').hidden = true; };
$('snapDlg').addEventListener('click', e => { if (e.target === $('snapDlg')) $('snapClose').click(); });
$('snapSave').onclick = async () => {
  const c = snapCompose(true), blob = await new Promise(r => c.toBlob(r, 'image/png'));
  const name = `${Core.slug((S.mod && (S.mod.title || S.mod.name.replace(/\.zip$/i, ''))) || 'snapshot')}_${$('snapSize').value}.png`;
  try { const r = await offerFile(name, blob, 'png'); if (r === 'saved') toast('Picture saved.'); } catch (e) { toast('Couldn’t save: ' + e.message); }
};

/** Write stickers into one model: new shapes, a material + texture per logo, and Shape nodes under the parts they sit on. */
async function buildStickers(i3d, list) {
  const M = S.mod, shapesPath = i3d + '.shapes', files = [];
  let text = M.textEdits.get(i3d) || new TextDecoder().decode(M.files.get(i3d)).replace(/^﻿/, '');
  const doc = Core.parseXML(text), root = Core.find(doc, 'i3D') || doc;
  const all = Core.findAll(root, () => true), nl = text.includes('\r\n') ? '\r\n' : '\n';
  let maxFile = 0, maxMat = 0, maxNode = 0;
  for (const e of all) { if (e.tag === 'File') maxFile = Math.max(maxFile, +e.attrs.fileId || 0); if (e.tag === 'Material') maxMat = Math.max(maxMat, +e.attrs.materialId || 0); if (e.attrs.nodeId) maxNode = Math.max(maxNode, +e.attrs.nodeId || 0); }
  const filesEl = Core.find(root, 'Files'), matsEl = Core.find(root, 'Materials');
  if (!filesEl || filesEl.closeStart == null || !matsEl || matsEl.closeStart == null) throw new Error(baseName(i3d) + ' has no Files or Materials section');
  const lineStart = at => text.lastIndexOf('\n', at - 1) + 1, indentAt = at => text.slice(lineStart(at), at).match(/^[ \t]*/)[0];
  const ops = [];
  // one texture + material per logo
  const matFor = new Map();
  const shopSt = S.mod.shopLogos.get(i3d), shop = shopSt && shopSt.on && shopSt.logos.length && vehiclesUsing(i3d).some(v => v.slot) ? shopSt : null;
  const logoSet = shop ? [...new Set(shop.logos)] : [...new Set(list.map(st => st.logo))];
  const plates = S.mod.plates.filter(p => p.i3d === i3d && p.style !== 'mine' && vehiclesUsing(i3d).length), mine = S.mod.plates.filter(p => p.i3d === i3d && p.style === 'mine');
  const paths = shop || plates.length ? Core.nodePaths(doc) : null, byLogo = new Map(), added = new Map(), plateOut = [];
  const nextPath = nodeId => { // index path of the next child appended under this part
    const parent = Core.findAll(root, e => (e.tag === 'Shape' || e.tag === 'TransformGroup') && e.attrs.nodeId === nodeId)[0], n = added.get(nodeId) || 0; added.set(nodeId, n + 1);
    if (!paths) return null; const pp = paths.get(nodeId), i = Core.sceneChildCount(parent) + n; return pp.endsWith('>') ? pp + i : pp + '|' + i; };
  for (const id of logoSet) {
    const l = logoById(id), W = hdOn() ? 2048 : 1024; let H = 1; while (H * 2 <= W / (l.canvas.width / l.canvas.height) * 1.4) H *= 2; H = Math.max(64, H);
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(l.canvas, 0, 0, W, H); // the sticker's shape restores the proportions
    const tex = `custom_decals/${Core.slug(l.name).toLowerCase()}_sticker.dds`;
    files.push({ rel: tex, data: Core.encodeDDS(g.getImageData(0, 0, W, H).data, W, H, quality()), logo: id });
    const fid = ++maxFile, mid = ++maxMat; matFor.set(id, mid);
    const fi = indentAt(filesEl.closeStart) + '  ', mi = indentAt(matsEl.closeStart) + '  ';
    ops.push({ at: lineStart(filesEl.closeStart), del: 0, text: `${fi}<File fileId="${fid}" filename="${Core.relPath(i3d, tex)}"/>${nl}` });
    ops.push({ at: lineStart(matsEl.closeStart), del: 0, text: `${mi}<Material name="fds_${Core.slug(l.name).toLowerCase()}" materialId="${mid}" alphaBlending="true">${nl}${mi}  <Texture fileId="${fid}"/>${nl}${mi}</Material>${nl}` });
  }
  // your own plates: one picture per plate shape
  const plateMat = new Map();
  for (const type of new Set(mine.map(p => p.type))) {
    const ps = myPlateState(i3d), art = await plateArtFor(ps, type).p, W = hdOn() ? 2048 : 1024, H = type === 'ELONGATED' ? W / 4 : W / 2;
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(art, 0, 0, W, H);
    const tex = `custom_decals/plate_${Core.slug(ps.text).toLowerCase() || 'blank'}_${type === 'ELONGATED' ? 'wide' : 'square'}.dds`;
    files.push({ rel: tex, data: Core.encodeDDS(g.getImageData(0, 0, W, H).data, W, H, quality()) });
    const fid = ++maxFile, mid = ++maxMat; plateMat.set(type, mid);
    const fi = indentAt(filesEl.closeStart) + '  ', mi = indentAt(matsEl.closeStart) + '  ';
    ops.push({ at: lineStart(filesEl.closeStart), del: 0, text: `${fi}<File fileId="${fid}" filename="${Core.relPath(i3d, tex)}"/>${nl}` });
    ops.push({ at: lineStart(matsEl.closeStart), del: 0, text: `${mi}<Material name="fds_plate_${type === 'ELONGATED' ? 'wide' : 'square'}" materialId="${mid}" alphaBlending="true">${nl}${mi}  <Texture fileId="${fid}"/>${nl}${mi}</Material>${nl}` });
  }
  // geometry
  let sid = Math.max(Core.maxShapeId(M.files.get(shapesPath)), ...Core.findAll(root, e => e.tag === 'Shape').map(e => +e.attrs.shapeId || 0));
  const entities = [], children = new Map(); let k = 0;
  const addOne = (st, point, normal, rot, nodeId, parentM, face, logo = st.logo, visible = true) => {
    const inv = new THREE.Matrix4().fromArray(parentM).invert(), nm = new THREE.Matrix3().getNormalMatrix(inv);
    const g = stickerGeom(i3d, point, normal, rot, st.width, logoAspect(logo), nodeId, face, st.wrap !== false);
    const geo = g.mesh ? { verts: g.mesh.verts, tris: g.mesh.tris, uvs: g.mesh.uvs, normals: g.mesh.normals } : { verts: g.corners, tris: [0, 1, 2, 0, 2, 3], uvs: [[0, 0], [1, 0], [1, 1], [0, 1]], normals: null };
    const verts = geo.verts.map(c => new THREE.Vector3(...c).applyMatrix4(inv).toArray());
    const normals = geo.normals && geo.normals.map(n => new THREE.Vector3(...n).applyMatrix3(nm).normalize().toArray());
    const id = ++sid, name = `fds_sticker_${++k}`;
    entities.push(version => Core.buildShapeEntity({ name, shapeId: id, verts, tris: geo.tris, uvs: geo.uvs, normals, version }));
    if (!children.has(nodeId)) children.set(nodeId, []);
    children.get(nodeId).push(`<Shape name="${name}" shapeId="${id}"${visible ? '' : ' visibility="false"'} castsShadows="false" receiveShadows="true" decalLayer="1" clipDistance="150" nodeId="${++maxNode}" materialIds="${matFor.get(logo)}"/>`);
    const path = nextPath(nodeId);
    if (shop) { if (!byLogo.has(logo)) byLogo.set(logo, []); byLogo.get(logo).push({ id: name, path }); }
  };
  const one = (st, logo, vis) => { addOne(st, st.point, st.normal, st.rot, st.nodeId, st.parentM, st.face, logo, vis); if (st.twin) addOne(st, st.twin.point, st.twin.normal, -st.rot, st.twin.nodeId, st.twin.parentM, st.twin.face, logo, vis); };
  for (const st of list) { if (shop) for (const L of logoSet) one(st, L, shop.def === L); else one(st, st.logo, true); }
  let pk = 0, mk = 0;
  for (const p of mine) { // a flat plate: on the game's plate spot (in its own space), or on the part you clicked
    const q = plateQuad(p), parent = p.mount ? p.mount.nodeId : p.nodeId, inv = p.mount ? null : new THREE.Matrix4().fromArray(p.parentM).invert();
    const verts = p.mount ? q.local : q.world.map(c => new THREE.Vector3(...c).applyMatrix4(inv).toArray());
    const id = ++sid, name = `fds_myplate_${++mk}`;
    entities.push(version => Core.buildShapeEntity({ name, shapeId: id, verts, tris: [0, 1, 2, 0, 2, 3], uvs: [[0, 0], [1, 0], [1, 1], [0, 1]], normals: null, version }));
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(`<Shape name="${name}" shapeId="${id}" castsShadows="false" receiveShadows="true" decalLayer="1" clipDistance="150" nodeId="${++maxNode}" materialIds="${plateMat.get(p.type)}"/>`);
    nextPath(parent); // keeps the index paths of anything else added under this part right
  }
  for (const p of plates) { // an empty mount under the clicked part, in that part's own space
    const local = new THREE.Matrix4().fromArray(p.parentM).invert().multiply(plateWorld(p)), tr = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    local.decompose(tr, q, sc); const R = new THREE.Matrix4().makeRotationFromQuaternion(q).toArray(), e = Core.matToEuler(R), n6 = v => +v.toFixed(6);
    // if the part is scaled, the mount gets the opposite scale so the plate keeps its real size
    const sAttr = [sc.x, sc.y, sc.z].some(v => Math.abs(v - 1) > 1e-4) ? ` scale="${n6(sc.x)} ${n6(sc.y)} ${n6(sc.z)}"` : '';
    const name = `fds_plate_${++pk}`;
    if (!children.has(p.nodeId)) children.set(p.nodeId, []);
    children.get(p.nodeId).push(`<TransformGroup name="${name}" translation="${n6(tr.x)} ${n6(tr.y)} ${n6(tr.z)}" rotation="${n6(e[0])} ${n6(e[1])} ${n6(e[2])}"${sAttr} nodeId="${++maxNode}"/>`);
    plateOut.push({ id: name, path: nextPath(p.nodeId), position: p.pos, type: p.type });
  }
  for (const [nodeId, kidsXml] of children) {
    const el = Core.findAll(root, e => (e.tag === 'Shape' || e.tag === 'TransformGroup') && e.attrs.nodeId === nodeId)[0]; if (!el) throw new Error('part ' + nodeId + ' not found');
    const ind = indentAt(el.start);
    if (el.closeStart != null) ops.push({ at: lineStart(el.closeStart), del: 0, text: kidsXml.map(x => ind + '  ' + x + nl).join('') });
    else { const slash = text.lastIndexOf('/>', el.end); ops.push({ at: slash, del: 2, text: '>' + nl + kidsXml.map(x => ind + '  ' + x + nl).join('') + ind + '</' + el.tag + '>' }); }
  }
  for (const op of ops.sort((a, b) => b.at - a.at)) text = text.slice(0, op.at) + op.text + text.slice(op.at + op.del);
  if (entities.length) files.push({ rel: shapesPath, data: Core.appendShapeEntities(M.files.get(shapesPath), entities) });
  return { files, i3dText: text, shop: shop ? { st: shop, byLogo } : null, plates: plateOut, myPlates: mine.length };
}

/* ================= changes + saving ================= */
function plan() {
  if (!S.mod) return { tex: [], grp: [], txt: [], stk: [] };
  const tex = [...S.mod.edits.entries()].filter(([, e]) => e.regions.some(r => r.on) && (e.mode !== 'image' || e.image) && (e.mode !== 'logo' || S.lib.length));
  const grp = S.mod.analysis.groups.filter(g => { const st = S.mod.groups.get(groupKey(g)); return st && st.on && st.logos.length; });
  const txt = [...S.mod.textEdits.entries()];
  const stk = S.mod.stickers.filter(st => logoById(st.logo));
  const ren = renamePlan(), pla = S.mod.plates.filter(p => p.style === 'mine' || vehiclesUsing(p.i3d).length);
  const pic = S.mod.shopPics ? [...S.mod.shopPics.keys()] : [];
  const spc = specPlan();
  return { tex, grp, txt, stk, ren, pla, pic, spc };
}
function nameCount(ren) { let n = 0; for (const e of ren.values()) { n += (e.store ? 1 : 0) + (e.brand ? 1 : 0) + (e.year ? 1 : 0) + (e.tile ? 1 : 0) + (e.tab ? 1 : 0); for (const m of e.sets.values()) n += m.size; } return n; }
/** A fingerprint of everything you changed, so a mod you just saved doesn't count as unsaved. */
function changeSig() {
  const M = S.mod; if (!M) return '';
  try { return JSON.stringify({ e: [...M.edits].map(([k, e]) => [k, e.mode, e.logo, e.color, e.regions.map(r => r.on)]), s: M.stickers.map(x => [x.id, x.logo, x.point, x.width, x.rot, x.mirror, x.wrap]),
    p: M.plates.map(x => [x.id, x.point, x.style, x.pos, x.type, x.rot]), g: [...M.groups].map(([k, g]) => [k, g.on, g.logos, g.makeDefault]), t: [...M.textEdits].map(([k, v]) => [k, v.length]),
    m: [M.storeNames, M.storeBrands, M.storeYears, M.renames, M.shopPics || new Map(), M.myPlates || new Map()].map(x => [...x.keys(), ...[...x.values()].map(v => typeof v === 'object' ? JSON.stringify(v && v.text !== undefined ? [v.text, v.design, v.gameOff] : v && v.width ? 'pic' : v) : v)]),
    sl: [...M.shopLogos].map(([k, v]) => [k, v.on, v.logos, v.def, v.none, v.title]), sp: [...(M.specs || new Map())].map(([k, m]) => [k, ...m]), spl: specLinkOn() }); } catch (e) { return String(Math.random()); }
}
const unsaved = () => !!(S.mod && changeCount() && changeSig() !== S.mod.savedSig);
function changeCount() { const p = plan(); return p.tex.length + p.grp.length + p.txt.length + p.stk.length + nameCount(p.ren) + p.pla.length + (p.pic || []).length + specCount(p.spc); }
function updateChanges() {
  if (!S.mod) return; const p = plan(), nOpt = p.grp.reduce((a, g) => a + S.mod.groups.get(groupKey(g)).logos.length, 0), nNames = nameCount(p.ren); const nSpec = specCount(p.spc); let n = p.tex.length + nOpt + p.txt.length + p.stk.length + nNames + p.pla.length + p.pic.length + nSpec;
  $('cntSpecs').textContent = nSpec || '';
  const nSt = p.stk.reduce((a, st) => a + 1 + (st.twin ? 1 : 0), 0);
  $('cntStickers').textContent = nSt || '';
  const parts = []; if (nSt) parts.push(`<b>${nSt}</b> sticker${nSt === 1 ? '' : 's'}`); if (p.tex.length) parts.push(`<b>${p.tex.length}</b> texture${p.tex.length === 1 ? '' : 's'}`); if (nOpt) parts.push(`<b>${nOpt}</b> shop choice${nOpt === 1 ? '' : 's'}`); if (p.txt.length) parts.push(`<b>${p.txt.length}</b> file edit${p.txt.length === 1 ? '' : 's'}`); if (nNames) parts.push(`<b>${nNames}</b> shop setting${nNames === 1 ? '' : 's'}`); if (p.pla.length) parts.push(`<b>${p.pla.length}</b> plate${p.pla.length === 1 ? '' : 's'}`); if (p.pic.length) parts.push(`<b>${p.pic.length}</b> shop picture${p.pic.length === 1 ? '' : 's'}`);
  if (nSpec) parts.push(`<b>${nSpec}</b> spec${nSpec === 1 ? '' : 's'}`);
  $('changeSum').innerHTML = n ? parts.join(' · ') : 'No changes yet';
  $('btnSave').disabled = !n; $('navChanges').hidden = !n; $('navChanges').textContent = n;
}
/* ---- your brands: the main one (Settings) plus any others, each with a logo; all in one brand mod ---- */
const brandKeyOf = t => String(t).toUpperCase().replace(/&/g, 'AND').replace(/[^A-Z0-9]+/g, '');
function extraBrands() { try { return JSON.parse(store.get('myBrands') || '[]'); } catch (e) { return []; } }
const saveBrands = list => store.set('myBrands', JSON.stringify(list));
function allBrands() { // [{ key, title, logo, main }]
  const main = { key: brandKey(), title: brandTitle(), logo: $('brandLogo').value || store.get('brandLogo') || ((window.FDS_DEFAULTS || {}).brandLogo || ''), main: true };
  const seen = new Set([main.key]), out = [main];
  for (const b of extraBrands()) { const key = b.key || brandKeyOf(b.title); if (!b.title || !key || seen.has(key)) continue; seen.add(key); out.push({ key, title: b.title, logo: b.logo || '' }); }
  return out;
}
const gameBrandKeys = () => new Set((BRANDS.game || []).map(([k]) => k));
const myBrandKeys = () => new Set(allBrands().filter(b => !gameBrandKeys().has(b.key)).map(b => b.key)); // brands the brand mod has to create
function brandPicture(l, W = 512, H = 256) { const c = document.createElement('canvas'); c.width = W; c.height = H; if (l) c.getContext('2d').drawImage(fitInto(l.canvas, W, H, 0.04), 0, 0); return c; }
function myBrandsUI() {
  const box = $('myBrands'); if (!box) return; box.innerHTML = ''; const list = extraBrands(), game = gameBrandKeys();
  list.forEach((b, i) => {
    const row = document.createElement('div'), cv = document.createElement('canvas'), inp = document.createElement('input'), sel = document.createElement('select'), del = document.createElement('button');
    row.className = 'catrow'; cv.className = 'wide checker'; cv.width = 160; cv.height = 80; inp.value = b.title; inp.placeholder = 'Brand name, e.g. Peterbilt'; inp.setAttribute('aria-label', 'Brand name');
    sel.setAttribute('aria-label', 'Brand logo'); sel.add(new Option('Pick its logo…', '')); for (const l of S.lib) sel.add(new Option(l.name, l.id)); sel.value = S.lib.some(l => l.id === b.logo) ? b.logo : '';
    del.type = 'button'; del.className = 'btn small'; del.textContent = 'Remove';
    const note = document.createElement('span'); note.className = 'note';
    const draw = () => { const g = cv.getContext('2d'); g.clearRect(0, 0, 160, 80); const l = logoById(sel.value); if (l) g.drawImage(brandPicture(l, 160, 80), 0, 0);
      const k = brandKeyOf(inp.value); note.textContent = !k ? '' : game.has(k) ? `The game already has ${k}: items get the game’s brand and its own logo.` : `Shop key ${k}.` + (l ? '' : ' Pick a logo for it.'); };
    inp.oninput = () => { list[i].title = inp.value; list[i].key = brandKeyOf(inp.value); saveBrands(list); draw(); };
    sel.onchange = () => { list[i].logo = sel.value; saveBrands(list); draw(); };
    del.onclick = () => { list.splice(i, 1); saveBrands(list); myBrandsUI(); };
    row.append(cv, inp, sel, del, note); box.appendChild(row); draw();
  });
  if (!list.length) box.innerHTML = '<div class="muted hint">None yet. Add one for each brand you want in the shop.</div>';
}
$('brandAdd').onclick = () => { const list = extraBrands(); list.push({ title: '', logo: '' }); saveBrands(list); myBrandsUI(); const ins = $('myBrands').querySelectorAll('input'); if (ins.length) ins[ins.length - 1].focus(); };
/** Read the brand mod you already have (names and logos) back into the app, so nothing is lost. */
async function readBrandMod(quiet) {
  const m = (S.mods || []).find(x => x.name.toLowerCase() === (brandModName() + '.zip').toLowerCase()); if (!m || !APP) { if (!quiet) toast(`There’s no ${brandModName()}.zip in your mods folder yet.`); return 0; }
  const z = await JSZip.loadAsync(await APP.readFile(m.path)), mdF = Object.keys(z.files).find(k => /(^|\/)moddesc\.xml$/i.test(k)); if (!mdF) return 0;
  const brands = Core.modBrands(await z.file(mdF).async('string')), list = extraBrands(); let n = 0;
  for (const b of brands) {
    let logo = '';
    const f = b.image && z.file(Object.keys(z.files).find(k => k.toLowerCase() === Core.toDDS(b.image).toLowerCase()) || '');
    if (f) { const name = `${b.title} (brand logo)`; let l = S.lib.find(x => x.name === name);
      if (!l) { try { const r = Core.decodeDDS(await f.async('uint8array')); if (!r.error) { const c = trimCanvas(rgbaToCanvas(r.rgba, r.width, r.height)), blob = await canvasBlob(c); l = await addLogo(blob, name, { cleaned: true }); l.needsBg = false; l.folder = 'Brands'; await saveRec(l); } } catch (e) {} }
      if (l) logo = l.id; }
    if (b.name === brandKey()) { if (logo && !logoById($('brandLogo').value)) { brandUI(); $('brandLogo').value = logo; store.set('brandLogo', logo); } continue; }
    const have = list.find(x => (x.key || brandKeyOf(x.title)) === b.name);
    if (have) { if (!have.logo && logo) have.logo = logo; } else { list.push({ title: b.title, key: b.name, logo }); n++; }
  }
  saveBrands(list); renderLib(); refreshLogos(); brandUI(); if (!quiet) toast(n ? `Read ${n} brand${n === 1 ? '' : 's'} from ${m.name}.` : `Your brands already match ${m.name}.`); return n;
}
$('brandRead').onclick = () => readBrandMod(false).catch(e => toast('Couldn’t read it: ' + cleanErr(e)));
$('brandWrite').onclick = async () => { try { await gameBrands(); const w = await writeBrandMod(96); toast(w && w.saved ? `Updated ${brandModName()}.zip with ${myBrandKeys().size} brand${myBrandKeys().size === 1 ? '' : 's'}.` : 'Couldn’t write it.'); } catch (e) { toast('Couldn’t write it: ' + cleanErr(e)); } };
/* ---- your own brand in the shop (vehicles in your copies are listed under it) ---- */
const brandTitle = () => ($('brandTitle').value || '').trim() || (farmName().replace(/\w\S*/g, w => w[0] + w.slice(1).toLowerCase()) + ' Farms');
const brandKey = () => (copyTag() + 'FARMS').toUpperCase().replace(/[^A-Z0-9]/g, '');
const brandModName = () => `FS25_${copyTag()}_Brand`;
const brandActive = () => !!(APP && $('brandOn').checked);
function brandUI() {
  try { myBrandsUI(); } catch (e) { console.warn(e); }
  const sel = $('brandLogo'), cur = sel.value || store.get('brandLogo') || ((window.FDS_DEFAULTS || {}).brandLogo || ''); sel.length = 0;
  for (const l of S.lib) sel.add(new Option(l.name, l.id)); if (S.lib.some(l => l.id === cur)) sel.value = cur;
  $('brandInfo').textContent = `In the shop, open Brands and choose “${brandTitle()}”. The app adds a small mod, ${brandModName()}.zip, to your mods folder that creates the brand; keep it installed. Buildings aren’t listed by brand in the game, so they stay where they are.`;
}
function fitInto(src, W, H, pad) { const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'), k = Math.min(W * (1 - pad * 2) / src.width, H * (1 - pad * 2) / src.height);
  g.imageSmoothingQuality = 'high'; g.drawImage(src, (W - src.width * k) / 2, (H - src.height * k) / 2, src.width * k, src.height * k); return c; }
async function writeBrandMod(descVersion) { // the small mod that creates the brand; rewritten each time so logo and name stay current
  const l = logoById($('brandLogo').value) || S.lib[0]; if (!l) throw new Error('add a logo to your library first');
  const z = new JSZip(), img = (lg, W, H) => { const c = fitInto(lg.canvas, W, H, 0.04); return Core.encodeDDS(c.getContext('2d').getImageData(0, 0, W, H).data, W, H, 'lossless'); };
  const game = gameBrandKeys(), brands = [], skipped = [];
  for (const b of allBrands()) { if (game.has(b.key) && !b.main) continue; const lg = logoById(b.logo) || (b.main ? l : null); if (!lg) { skipped.push(b.title); continue; } // a brand needs a picture
    const image = b.main ? 'brand.dds' : `brands/${b.key.toLowerCase()}.dds`; z.file(image, img(lg, 512, 256)); brands.push({ name: b.key, title: b.title, image }); }
  z.file('modDesc.xml', Core.brandModDesc({ descVersion, title: brandTitle(), brands })); z.file('icon.dds', img(l, 256, 256));
  const data = new Uint8Array(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
  const w = await APP.writeNewZip({ dir: S.modsDir, name: brandModName() + '.zip', data, overwrite: true });
  if (w && w.saved && skipped.length) toast(`${skipped.join(', ')} ${skipped.length === 1 ? 'has' : 'have'} no logo yet, so ${skipped.length === 1 ? 'it isn’t' : 'they aren’t'} in ${brandModName()}.zip: items listed under ${skipped.length === 1 ? 'it' : 'them'} won’t load. Pick a logo in Settings → My brands.`);
  return w;
}
/** Brand every vehicle in a mod's XML texts and make its modDesc depend on the brand mod. texts: Map(rel -> text); returns how many vehicles. */
function brandTexts(get, set, rels, mdRel) {
  let n = 0;
  for (const rel of rels) { if (!/\.xml$/i.test(rel) || /moddesc\.xml$/i.test(rel)) continue; const t = get(rel); if (!t || !Core.vehicleI3d(t) || !t.includes('<storeData>')) continue; set(rel, Core.setStoreBrand(t, brandKey())); n++; }
  if (n && mdRel) set(mdRel, Core.addDependency(get(mdRel), brandModName()));
  return n;
}
async function brandZip(z) { // same, on a mod zip opened with JSZip
  const keys = Object.keys(z.files).filter(k => !z.files[k].dir), md = keys.filter(k => /(^|\/)moddesc\.xml$/i.test(k)).sort((a, b) => a.length - b.length)[0];
  const cache = new Map(), boms = new Map();
  for (const k of keys.filter(k => /\.xml$/i.test(k))) { const raw = await z.file(k).async('uint8array'); boms.set(k, raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF); cache.set(k, new TextDecoder().decode(raw).replace(/^\uFEFF/, '')); }
  const changed = new Set(), n = brandTexts(k => cache.get(k), (k, v) => { cache.set(k, v); changed.add(k); }, [...cache.keys()], md);
  for (const k of changed) z.file(k, new TextEncoder().encode((boms.get(k) ? '\uFEFF' : '') + cache.get(k)));
  const dv = md ? +((cache.get(md).match(/descVersion="(\d+)"/) || [])[1] || 96) : 96;
  return { n, descVersion: dv };
}
$('btnBrandApply').onclick = async () => {
  if (!APP || !S.modsDir) return; if (await APP.gameRunning()) { toast('Close Farming Simulator 25 first.'); return; }
  const mine = (S.mods || []).filter(m => m.kind !== 'folder' && isCopyName(m.name.replace(/\.zip$/i, '')) && m.name.toLowerCase() !== (brandModName() + '.zip').toLowerCase());
  if (!mine.length) { toast('No copies of yours in the mods folder yet.'); return; }
  let total = 0, mods = 0, dv = 96;
  for (const m of mine) {
    try { const z = await JSZip.loadAsync(await APP.readFile(m.path)), r = await brandZip(z); dv = Math.max(dv, r.descVersion); if (!r.n) continue;
      await APP.writeNewZip({ dir: S.modsDir, name: m.name, data: new Uint8Array(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } })), overwrite: true, backup: true });
      total += r.n; mods++; } catch (e) { toast(`${m.name}: ${cleanErr(e)}`); }
  }
  try { await writeBrandMod(dv); } catch (e) { toast('Couldn’t write the brand mod: ' + cleanErr(e)); return; }
  toast(`${total} vehicle${total === 1 ? '' : 's'} in ${mods} cop${mods === 1 ? 'y' : 'ies'} now listed under “${brandTitle()}”. Backups are in the Backups folder.`); loadModsFolder();
};

/* ---- saving as a separate copy (ModHub mods: the game wants to "update" an edited original) ---- */
const copyTag = () => ($('copyTag').value || '').replace(/[^A-Za-z0-9]+/g, '') || 'MY';
/** FS25_Workstar_Pack -> FS25_DBF_Workstar_Pack. A name that already carries the tag is kept, so editing your copy saves over it. */
function originalOf(base) { const t = copyTag(), m = base.match(new RegExp('^(FS\\d\\d)_' + t + '_(.+)$', 'i')); if (m) return m[1] + '_' + m[2];
  if (base.toLowerCase().startsWith(t.toLowerCase() + '_')) return base.slice(t.length + 1); if (base.toLowerCase().endsWith('_' + t.toLowerCase())) return base.slice(0, -t.length - 1); return base; }
function isCopyName(base) { const t = copyTag().toLowerCase(), b = base.toLowerCase(); return b.startsWith(`fs25_${t}_`) || b.startsWith(`${t}_`) || b.endsWith(`_${t}`); }
function copyName(name, upgrade) { // upgrade: also give an older copy name (DBF_X, X_DBF) today's form
  const base = name.replace(/\.zip$/i, ''), t = copyTag(), lb = base.toLowerCase(), lt = t.toLowerCase();
  if (upgrade && !lb.startsWith(`fs25_${lt}_`)) { if (lb.startsWith(lt + '_')) return copyName(base.slice(t.length + 1)); if (lb.endsWith('_' + lt)) return copyName(base.slice(0, -t.length - 1)); }
  if (isCopyName(base)) return base + '.zip';
  const m = base.match(/^(FS\d\d)_(.+)$/i); return (m ? `${m[1]}_${t}_${m[2]}` : `FS25_${t}_${base}`) + '.zip'; // always FS25_TAG_…, so your copies sit together
}
const savingCopy = () => !!(S.mod && S.mod.kind !== 'folder' && $('saveCopy').checked);
function showCopyName() {
  $('copyEx').textContent = 'FS25_Workstar_Pack → ' + copyName('FS25_Workstar_Pack.zip').replace(/\.zip$/, '');
  const M = S.mod, on = M && M.kind !== 'folder'; $('copyOpt').hidden = !on; if (!on) return;
  $('btnSave').textContent = $('saveCopy').checked ? 'Save my copy' : 'Save mod';
  $('copyOpt').title = $('saveCopy').checked ? `Saves as ${copyName(M.name)} next to the original, so the game treats it as a separate mod and never replaces it with a ModHub update.` : 'Save as a separate mod with its own name, so the game won’t offer to replace it with a ModHub update.';
}
$('btnSave').onclick = saveMod;
async function saveMod() {
  const btn = $('btnSave'), msg = $('saveMsg'); btn.disabled = true; msg.hidden = false; msg.className = 'savemsg';
  const say = t => { msg.textContent = t; };
  const M = S.mod, z = M.zip, P = M.prefix, changed = [];
  try {
    const { tex, grp, txt, ren } = plan(); let i = 0;
    for (const [path, ed] of tex) {
      say(`Painting ${baseName(path)} (${++i}/${tex.length})…`); await tick();
      const r = Core.decodeDDS(M.files.get(path)), f = ed.mode === 'hide' || ed.mode === 'paint' ? 1 : hdFactor(r.width, r.height), W = r.width * f, H = r.height * f;
      changed.push({ rel: path, data: Core.encodeDDS(composite(upscale(r.rgba, r.width, r.height, f), W, H, ed), W, H, quality()) });
    }
    const textOut = new Map(txt); let wantBrandMod = false;
    const byXml = new Map(); for (const g of grp) { if (!byXml.has(g.xml)) byXml.set(g.xml, []); byXml.get(g.xml).push(g); }
    for (const xml of ren.keys()) if (!byXml.has(xml)) byXml.set(xml, []);
    for (const [xml] of plan().spc) if (!byXml.has(xml)) byXml.set(xml, []);
    for (const [xml, gs] of byXml) {
      if (textOut.has(xml)) { say(`Skipped shop choices and names in ${xml}: you edited that file by hand. Revert it in Files to change them here.`); await new Promise(r => setTimeout(r, 1500)); continue; }
      const raw = M.files.get(xml); let src = new TextDecoder().decode(raw).replace(/^﻿/, '');
      gs.sort((a, b) => b.closeIdx - a.closeIdx);
      for (const g of gs) {
        const st = M.groups.get(groupKey(g)), asp = g.aspect || 2, ids = st.logos.slice();
        for (let k = 0; k < ids.length; k++) { // each choice goes in just before the closing tag, so this keeps library order
          const rec = logoById(ids[k]); say(`Adding ${rec.name} to ${human(g.title)}…`); await tick();
          const W = hdOn() ? 2048 : 1024, H = W / 2, rgba = logoInto(W, H, asp, rec.id, 4).getContext('2d').getImageData(0, 0, W, H).data;
          const texPath = `custom_decals/${Core.slug(rec.name).toLowerCase()}_${g.slot}_${baseName(xml).replace(/\.xml$/i, '')}.dds`;
          changed.push({ rel: texPath, data: Core.encodeDDS(rgba, W, H, quality()) });
          src = Core.addConfigOption(src, g, rec.name, texPath, st.makeDefault && k === 0);
        }
      }
      // renames last: new choices go at the end of a set, so the existing choices keep their positions
      const rn = ren.get(xml);
      if (rn) { for (const [tag, m] of rn.sets) src = Core.renameConfigItems(src, tag, m); if (rn.store) src = Core.setStoreName(src, rn.store);
        if (rn.brand) { src = Core.setStoreBrand(src, rn.brand); if (myBrandKeys().has(rn.brand)) wantBrandMod = true; } if (rn.year) src = Core.setStoreYear(src, rn.year); }
      if (M.specs.has(xml)) src = Specs.apply(src, M.specs.get(xml), { link: specLinkOn() }).text; // specs last: new shop choices are found by position in the original file
      textOut.set(xml, src);
    }
    // stickers: new geometry + material + texture per model file
    const byI3d = new Map(); for (const st of plan().stk) { if (!byI3d.has(st.i3d)) byI3d.set(st.i3d, []); byI3d.get(st.i3d).push(st); }
    for (const p of plan().pla) if (!byI3d.has(p.i3d)) byI3d.set(p.i3d, []);
    for (const [i3d, list] of byI3d) {
      if (textOut.has(i3d)) { say(`Skipped stickers on ${i3d}: you edited that file by hand. Revert it in Files to add stickers.`); await new Promise(r => setTimeout(r, 1500)); continue; }
      say(`Adding ${list.length ? list.length + ' sticker' + (list.length === 1 ? '' : 's') : 'licence plates'} to ${baseName(i3d)}…`); await tick();
      const res = await buildStickers(i3d, list);
      changed.push(...res.files); textOut.set(i3d, res.i3dText);
      if (res.myPlates) { const ps = myPlateState(i3d), num = +(ps.text.match(/(\d+)\s*$/) || [])[1];
        if (num) store.set('plateNext', String(Math.max(+(store.get('plateNext') || 1), num + 1))); // the next vehicle gets the next number
        if (ps.gameOff) for (const v of vehiclesUsing(i3d)) { const src = textOut.get(v.xml) || xmlText(v.xml), out = Core.removeLicensePlates(src); if (out !== src) { textOut.set(v.xml, out); say(`Took the game’s plates off ${v.name}…`); await tick(); } } }
      if (res.plates.length) for (const v of vehiclesUsing(i3d)) {
        const tag = Core.slug(baseName(v.xml).replace(/\.xml$/i, '')).toLowerCase();
        textOut.set(v.xml, Core.addLicensePlates(textOut.get(v.xml) || xmlText(v.xml), res.plates.map(p => ({ id: `${p.id}_${tag}`, path: p.path, position: p.position, type: p.type }))));
      }
      if (res.shop) for (const v of vehiclesUsing(i3d)) {
        if (!v.slot) continue; const sh = res.shop.st, tag = Core.slug(baseName(v.xml).replace(/\.xml$/i, '')).toLowerCase();
        const maps = [], options = [];
        if (sh.none) options.push({ name: 'No logo', mappings: [], isDefault: sh.def === 'none' });
        for (const L of sh.logos) { const ids = (res.shop.byLogo.get(L) || []).map(m => { const mid = `${m.id}_${tag}`; maps.push({ id: mid, path: m.path }); return mid; }); options.push({ name: logoById(L).name, mappings: ids, isDefault: sh.def === L }); }
        const src = textOut.get(v.xml) || xmlText(v.xml);
        textOut.set(v.xml, Core.addSwitchConfig(src, v.slot, sh.title || 'Farm logo', options, maps));
        say(`Added the “${sh.title || 'Farm logo'}” choice to ${v.name}…`); await tick();
      }
    }
    // shop pictures: written over the store image the item already uses (or a new one if that is one of the game's)
    for (const [xml, pic] of (M.shopPics || new Map())) {
      const src = textOut.get(xml) || xmlText(xml), img = (src.match(/<storeData>[\s\S]*?<image>\s*([^<]+?)\s*<\/image>/) || [])[1]; if (!img) continue;
      let rel = modRef(img); const own = rel && !rel.startsWith('$data/');
      if (!own) { rel = `store_${Core.slug(baseName(xml).replace(/\.xml$/i, '')).toLowerCase()}.dds`; textOut.set(xml, src.replace(/(<storeData>[\s\S]*?<image>)\s*[^<]+?\s*(<\/image>)/, `$1${rel}$2`)); }
      const g = pic.getContext('2d');
      changed.push({ rel: Core.toDDS(rel), data: Core.encodeDDS(g.getImageData(0, 0, pic.width, pic.height).data, pic.width, pic.height, quality()) });
      say(`Shop picture for ${baseName(xml)}…`); await tick();
    }
    const asCopy = savingCopy(), saveName = asCopy ? copyName(M.name) : M.name;
    if (M.kind !== 'folder') changed.push({ rel: 'farm_decal_swapper.txt', data: new TextEncoder().encode(`Edited with Farm Decal Swapper on ${new Date().toISOString().slice(0, 10)}.\r\nThis is not the original ModHub file. To get the original back, download it again from ModHub.\r\n`) });
    if (asCopy) { const md = modDescPath(); if (md && !textOut.has(md)) textOut.set(md, Core.tagModTitle(xmlText(md), copyTag())); else if (md) textOut.set(md, Core.tagModTitle(textOut.get(md), copyTag())); }
    let branded = 0;
    if (asCopy && brandActive()) branded = brandTexts(k => textOut.get(k) || xmlText(k), (k, v) => textOut.set(k, v), [...M.files.keys()], modDescPath());
    if (wantBrandMod) { const md = modDescPath(); if (md) textOut.set(md, Core.addDependency(textOut.get(md) || xmlText(md), brandModName())); branded = branded || 1; } // your brand on an item that had none: it needs the brand mod
    for (const [rel, s] of textOut) { const raw = M.files.get(rel) || await z.file(P + rel).async('uint8array'); const bom = raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF; changed.push({ rel, data: new TextEncoder().encode((bom ? '﻿' : '') + s) }); }

    let result;
    if (M.kind === 'folder' && APP) {
      say('Writing files…'); await tick();
      result = await APP.writeFolder({ dir: M.path, files: changed, backup: $('backup').checked });
    } else {
      const originals = new Map();
      for (const c of changed) { const f = z.file(P + c.rel); originals.set(c.rel, f ? await f.async('uint8array') : null); z.file(P + c.rel, c.data); }
      say('Packing the zip…'); await tick();
      let blob;
      try { blob = await z.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } }, m => say(`Packing the zip… ${Math.round(m.percent)}%`)); }
      finally { for (const [rel, orig] of originals) { if (orig) z.file(P + rel, orig); else z.remove(P + rel); } } // keep the open mod pristine for the next save
      const savePath = asCopy && M.path ? M.path.replace(/[^\\/]+$/, saveName) : M.path;
      if (APP) result = await APP.saveZip({ path: savePath, name: saveName, data: new Uint8Array(await blob.arrayBuffer()), backup: $('backup').checked });
      else { const r = await offerFile(saveName, blob, 'zip'); result = r === 'saved' ? { saved: true, name: saveName, size: blob.size } : { canceled: true }; }
    }
    if (result && result.canceled) { msg.hidden = true; return; }
    try { if (APP && result && result.path && M.kind !== 'folder') noteLogoUses(result.path, saveName, P, changed); } catch (e) { console.warn(e); }
    M.savedSig = changeSig(); // saved: leaving this mod now doesn't ask
    if (branded) { try { const md = modDescPath(); await writeBrandMod(md ? +((xmlText(md).match(/descVersion="(\d+)"/) || [])[1] || 96) : 96); } catch (e) { branded = 0; toast('Couldn’t write the brand mod: ' + cleanErr(e)); } }
    let swap = null;
    if (asCopy && APP && $('replaceOrig').checked && saveName !== M.name && M.path && result.path) {
      say('Moving the original out of the mods folder and switching your savegames to your copy…'); await tick();
      try { swap = await APP.replaceOriginal({ oldPath: M.path, oldName: M.name.replace(/\.zip$/i, ''), newName: saveName.replace(/\.zip$/i, '') }); } catch (e) { swap = { error: cleanErr(e) }; }
      if (swap && !swap.error && swap.movedTo) { M.path = result.path; M.name = saveName; $('modFile').textContent = result.path; } // the open mod is now your copy
    }
    msg.textContent = swap && !swap.error
      ? `Saved your copy as ${saveName}. ` + (swap.movedTo ? `The original moved to ${swap.movedTo}. ` : swap.dependents && swap.dependents.length ? `The original stays in your mods folder because ${swap.dependents.join(', ')} need${swap.dependents.length === 1 ? 's' : ''} it. ` : '') +
        (swap.savegames.length ? `Switched ${swap.savegames.map(s => s.savegame).join(', ')} to your copy, so what you own keeps working (old savegame files are in ${swap.backupDir}). ` : 'No savegame used this mod yet. ') + (branded ? `Its vehicles are listed under “${brandTitle()}” in the shop. ` : '') + 'Start the game to see it.'
      : swap && swap.error
      ? `Saved your copy as ${saveName}, but the original wasn’t moved: ` + (swap.error === 'game-running' ? 'the game is running. Close it, then save again to finish.' : swap.error)
      : asCopy && saveName !== M.name && !(swap && swap.movedTo)
      ? (APP ? `Saved your own copy to ${result.path}.` : `Saved your own copy as ${saveName}. Put it in your mods folder next to the original.`) +
        ` The game treats it as a separate mod, so a ModHub update won’t replace it. Vehicles you already own came from the original, so keep the original installed if you want to keep them` + (APP ? ', or turn on “move the original and switch my savegames” in Settings.' : '.')
      : APP
      ? `Saved to ${result.path}${result.backupPath ? '. The original is backed up in ' + result.backupPath : ''}. Start the game to see it.`
      : `Saved ${M.name}. Put it in your mods folder under the same name, replacing the old one.`;
    if (swap && swap.error) msg.className = 'savemsg err';
    if (swap && !swap.error && typeof loadModsFolder === 'function') loadModsFolder().catch(() => {});
  } catch (e) { msg.className = 'savemsg err'; msg.textContent = 'Saving failed: ' + cleanErr(e) + (/EBUSY|EPERM|EACCES/.test(String(e && e.message)) ? '. If the game is running, close it and try again.' : ''); }
  finally { updateChanges(); }
}

/* ================= logo maker ================= */
const LM = { ready: false, mono: '', timer: 0, custom: null, picX: 0, picY: 0, picScale: 1 };
const farmName = () => ((window.FDS_DEFAULTS || {}).farmName || 'MY FARM');
const LM_PRESETS = {
  farm: { template: 'seal', pic: 'cottonField', l2: 'FARMS', l3: '', palette: 'delta', font: 'western' },
  construction: { template: 'seal', pic: 'excavator', l2: 'CONSTRUCTION', l3: '', palette: 'construction', font: 'slab' },
  landscaping: { template: 'seal', pic: 'oak', l2: 'LANDSCAPING', l3: '', palette: 'landscaping', font: 'slab' },
  livestock: { template: 'shield', pic: 'bull', l2: 'LIVESTOCK', l3: 'CATTLE CO.', palette: 'livestock', font: 'western' },
  hauling: { template: 'horizontal', pic: 'semi', l2: 'HAULING', l3: 'LOCAL & LONG HAUL', palette: 'hauling', font: 'bold' },
  timber: { template: 'seal', pic: 'pine', l2: 'TIMBER', l3: '', palette: 'timber', font: 'western' },
  grain: { template: 'shield', pic: 'binsScene', l2: 'GRAIN', l3: '', palette: 'grain', font: 'western' },
  plate: { template: 'plate', pic: 'none', l1: 'FARM 01', l2: '', l3: '', palette: 'delta', font: 'bold', plate: true },
  words: { template: 'words', pic: 'none', l2: 'FARMS', l3: '', palette: 'delta', font: 'heavy', font2: 'condensed', style: 'line' },
};
function initMaker() {
  if (LM.ready) { lmDraw(); return; } LM.ready = true;
  const L = window.LogoMaker, add = (sel, k, label) => sel.add(new Option(label, k));
  for (const [k, t] of Object.entries(L.TEMPLATES)) add($('lmTemplate'), k, t.label);
  const groups = {}; for (const [k, p] of Object.entries(L.PICS)) (groups[p.group] = groups[p.group] || []).push([k, p]);
  for (const [g, list] of Object.entries(groups)) { const og = document.createElement('optgroup'); og.label = g; for (const [k, p] of list) og.appendChild(new Option(p.label + (p.kind === 'scene' ? ' (scene)' : ''), k)); $('lmPic').appendChild(og); }
  for (const [k, ft] of Object.entries(L.FONTS)) { add($('lmFont'), k, ft.label); add($('lmFont2'), k, ft.label); }
  $('lmFont2').addEventListener('change', lmChanged);
  document.querySelectorAll('#lmStyle button').forEach(b => b.onclick = () => { LM.style = b.dataset.s; document.querySelectorAll('#lmStyle button').forEach(x => x.setAttribute('aria-pressed', x === b)); lmChanged(); });
  for (const [k, p] of Object.entries(L.PALETTES)) add($('lmPal'), k, p.label); add($('lmPal'), 'custom', 'Your own colours');
  let saved = null; try { saved = JSON.parse(store.get('lmState') || 'null'); } catch (e) {}
  lmApply(saved || Object.assign({}, LM_PRESETS.farm, { l1: farmName(), l3: (window.FDS_DEFAULTS || {}).est || '' }));
  for (const id of ['lmTemplate', 'lmPic', 'lmFont']) $(id).addEventListener('change', lmChanged);
  for (const id of ['lmL1', 'lmL2', 'lmL3']) $(id).addEventListener('input', lmChanged);
  $('lmPal').addEventListener('change', () => { if ($('lmPal').value !== 'custom') lmSwatches(L.PALETTES[$('lmPal').value]); lmChanged(); });
  for (const id of ['lmBg', 'lmMetal', 'lmInk', 'lmText']) $(id).addEventListener('input', () => { $('lmPal').value = 'custom'; lmChanged(); });
  document.querySelectorAll('#lmMono button').forEach(b => b.onclick = () => { LM.mono = b.dataset.m; document.querySelectorAll('#lmMono button').forEach(x => x.setAttribute('aria-pressed', x === b)); lmChanged(); });
  document.querySelectorAll('#lmPresets button').forEach(b => b.onclick = () => {
    const p = LM_PRESETS[b.dataset.p], fn = farmName(), initials = (store.get('copyTag') || (window.FDS_DEFAULTS || {}).copyTag || fn.split(/\s+/).filter(Boolean).map(w => w[0]).join('')).slice(0, 4).toUpperCase();
    const est = (window.FDS_DEFAULTS || {}).est || '';
    lmApply(Object.assign({ mono: '' }, p, p.plate ? { l1: initials + ' 01', l2: fn, l3: est } : { l1: fn }, b.dataset.p === 'farm' ? { l3: est } : {})); });
  $('lmAdd').onclick = lmAdd; $('lmPng').onclick = lmPng; $('lmSave').onclick = lmSave;
  $('lmEditStop').onclick = () => { LM.editing = null; LM.nameEdited = false; lmEditUI(); lmChanged(); };
  // real pictures: a photo or screenshot, or a render of the open mod's model
  $('lmPhotoBtn').onclick = () => $('lmPhotoIn').click();
  $('lmPhotoIn').addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try { const c = await blobToCanvas(f); lmSetPhoto(c, f.name, !edgeIsClear(c)); } catch (err) { toast('That picture couldn’t be opened.'); } });
  $('lmShot').onclick = () => {
    if (!S.viewer || !S.mod || !loadedModel) { toast('Open a mod and its Place logos tab first, turn the model to the angle you want, then come back here.'); return; }
    const sel = S.mod.place && S.mod.place.sel; if (sel) { S.mod.place.sel = null; drawStickers(); }
    const shot = S.viewer.snapshotAt(2048, 1536); if (sel) { S.mod.place.sel = sel; drawStickers(); }
    lmSetPhoto(trimCanvas(shot), (S.mod.title || S.mod.name) + ' (3D view)', false);
  };
  $('lmPhotoClear').onclick = () => { LM.photo = null; LM.photoSrc = null; LM.picId = null; lmPhotoUI(); renderMakerPics(); lmChanged(); };
  $('lmPicSave').onclick = lmSavePicture; renderMakerPics();
  // move and size the picture
  $('lmPicScale').addEventListener('input', e => { LM.picScale = +e.target.value / 100; lmChanged(); });
  $('lmPicReset').onclick = () => { LM.picX = 0; LM.picY = 0; LM.picScale = 1; $('lmPicScale').value = 100; lmChanged(); };
  (() => { const cv = $('lmCanvas'); let d = null;
    cv.addEventListener('pointerdown', e => { d = { x: e.clientX, y: e.clientY, px: LM.picX, py: LM.picY }; cv.setPointerCapture(e.pointerId); cv.style.cursor = 'grabbing'; });
    cv.addEventListener('pointermove', e => { if (!d) return; const r = cv.getBoundingClientRect(); LM.picX = d.px + (e.clientX - d.x) / r.width; LM.picY = d.py + (e.clientY - d.y) / r.height; lmChanged(); });
    const end = () => { d = null; cv.style.cursor = 'grab'; }; cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end); cv.style.cursor = 'grab'; })();
  // a logo from the library as the picture
  $('lmLogoPic').addEventListener('change', e => { const l = S.lib.find(x => x.id === e.target.value); e.target.value = ''; if (!l) return; lmSetPhoto(l.canvas, l.name, false); $('lmPhotoMode').value = 'cutout'; lmChanged(); });
  fillLogoPic();
  $('lmPhotoMode').addEventListener('change', lmChanged);
  $('lmPhotoBg').addEventListener('change', lmPhotoProcess); $('lmPhotoTol').addEventListener('input', () => { clearTimeout(LM.ptimer); LM.ptimer = setTimeout(lmPhotoProcess, 120); });
  lmPhotoUI();
}
function lmSetPhoto(canvas, name, plainBg) {
  const k = Math.min(1, 1600 / Math.max(canvas.width, canvas.height)), c = document.createElement('canvas'); // keep it a sensible size
  c.width = Math.round(canvas.width * k); c.height = Math.round(canvas.height * k); const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(canvas, 0, 0, c.width, c.height);
  LM.photoSrc = c; LM.photoName = name; LM.picId = null; $('lmPhotoBg').checked = plainBg; $('lmPhotoMode').value = plainBg || edgeIsClear(c) ? 'cutout' : 'fill';
  lmPhotoProcess();
}
function lmPhotoProcess() {
  if (!LM.photoSrc) return; let c = LM.photoSrc;
  if ($('lmPhotoBg').checked) { const src = document.createElement('canvas'); src.width = c.width; src.height = c.height; src.getContext('2d').drawImage(c, 0, 0); c = trimCanvas(removeBackground(src, edgeColor(src), +$('lmPhotoTol').value, 14, false)); }
  LM.photo = c; LM.photoUrl = c.toDataURL('image/png'); lmPhotoUI(); LM.nameEdited = false; lmChanged();
}
function fillLogoPic() { const sel = $('lmLogoPic'); if (!sel) return; sel.length = 1; for (const l of S.lib) sel.add(new Option(l.name, l.id)); }
function renderMakerPics() {
  const box = $('lmPics'); if (!box) return; box.innerHTML = '';
  $('lmPicsWrap').hidden = !S.pics.length;
  for (const p of S.pics) { const b = document.createElement('button'); b.type = 'button'; b.className = 'picthumb checker'; b.title = p.name; b.setAttribute('aria-label', 'Use ' + p.name); b.setAttribute('aria-pressed', LM.picId === p.id);
    const im = document.createElement('img'); im.alt = ''; im.src = thumbURL(p.canvas); b.appendChild(im); b.onclick = () => lmUsePicture(p); box.appendChild(b); }
}
function lmUsePicture(p) {
  initMaker(); LM.photoSrc = p.canvas; LM.photoName = p.name; LM.picId = p.id; $('lmPhotoBg').checked = false; $('lmPhotoMode').value = p.cut ? 'cutout' : 'fill';
  lmPhotoProcess(); renderMakerPics();
}
async function lmSavePicture() {
  if (!LM.photo) return; const rec = await addPicture(LM.photo, LM.photoName || 'Picture', { autoCut: false }); rec.cut = $('lmPhotoMode').value === 'cutout';
  await picPut({ id: rec.id, name: rec.name, image: await canvasBlob(rec.canvas), cut: rec.cut, order: rec.order });
  LM.picId = rec.id; renderPics(); renderMakerPics(); lmPhotoUI(); toast(`“${rec.name}” saved to My pictures.`);
}
function lmPhotoUI() {
  const on = !!LM.photo; $('lmPhotoOpts').hidden = !on; $('lmPhotoClear').hidden = !on; $('lmPic').disabled = on;
  $('lmPicSave').hidden = !on || (LM.picId && !$('lmPhotoBg').checked);
  $('fPhotoTol').hidden = !$('lmPhotoBg').checked; $('lmPhotoTolV').textContent = $('lmPhotoTol').value;
  $('lmPhotoInfo').textContent = on ? `Using “${LM.photoName}”. Only use pictures you own or have permission to use.` : 'Use your own photos or in-game screenshots for real equipment, animals and buildings.';
}
function lmSwatches(p) { $('lmBg').value = p.bg; $('lmMetal').value = p.metal; $('lmInk').value = p.ink; $('lmText').value = p.text; }
function lmApply(st) {
  const L = window.LogoMaker;
  $('lmTemplate').value = st.template || 'seal'; $('lmPic').value = st.pic || 'none'; $('lmFont').value = st.font || 'western'; $('lmFont2').value = st.font2 || 'condensed';
  LM.style = st.style || 'solid'; document.querySelectorAll('#lmStyle button').forEach(x => x.setAttribute('aria-pressed', x.dataset.s === LM.style));
  $('lmL1').value = st.l1 || ''; $('lmL2').value = st.l2 || ''; $('lmL3').value = st.l3 || '';
  $('lmPal').value = st.palette || 'delta'; lmSwatches(st.colors || L.PALETTES[st.palette] || L.PALETTES.delta);
  LM.mono = st.mono || ''; document.querySelectorAll('#lmMono button').forEach(x => x.setAttribute('aria-pressed', x.dataset.m === LM.mono));
  LM.picX = +st.picX || 0; LM.picY = +st.picY || 0; LM.picScale = +st.picScale || 1; $('lmPicScale').value = Math.round(LM.picScale * 100);
  lmChanged();
}
function lmOpts(withFonts) {
  const L = window.LogoMaker, pal = $('lmPal').value, base = L.PALETTES[pal] || L.PALETTES.delta;
  const o = { template: $('lmTemplate').value, pic: $('lmPic').value, l1: $('lmL1').value.trim(), l2: $('lmL2').value.trim(), l3: $('lmL3').value.trim(), font: $('lmFont').value,
    palette: pal === 'custom' ? 'delta' : pal, colors: pal === 'custom' ? { bg: $('lmBg').value, metal: $('lmMetal').value, ink: $('lmInk').value, text: $('lmText').value, soft: '#f4f1e8', accent: $('lmMetal').value } : null, mono: LM.mono || null };
  if (L.WORDS && L.WORDS.includes(o.template)) { o.font2 = $('lmFont2').value; o.style = LM.style || 'solid'; }
  if (withFonts) o.fonts = window.LM_FONTS;
  if (LM.photo) { o.photo = LM.photoUrl; o.photoMode = $('lmPhotoMode').value; }
  o.picX = LM.picX; o.picY = LM.picY; o.picScale = LM.picScale;
  return o;
}
function lmDefaultName() { const o = lmOpts(); return [o.l1, o.l2].filter(Boolean).join(' ') + ' - ' + window.LogoMaker.TEMPLATES[o.template].label.replace(/ \(.*\)/, '') + (o.mono ? (o.mono === '#ffffff' ? ' (white)' : ' (black)') : ''); }
function lmRecipe() { // everything needed to open this logo in the maker again
  const o = lmOpts(); delete o.fonts; o.palette = $('lmPal').value;
  if ($('lmPal').value !== 'custom') delete o.colors;
  if (LM.photo) { o.photo = LM.photoUrl; o.photoMode = $('lmPhotoMode').value; o.photoName = LM.photoName; }
  return o;
}
function lmChanged() {
  const isWords = window.LogoMaker && (window.LogoMaker.WORDS || []).includes($('lmTemplate').value); $('fLmFont2').hidden = !isWords; $('fLmStyle').hidden = !isWords;
  // word logos use two colours (the name and the second line), and no small line
  $('lmBg').parentElement.hidden = isWords; $('lmInk').parentElement.hidden = isWords; $('lmL3').closest('.field').hidden = isWords;
  $('lmMetal').parentElement.firstChild.nodeValue = isWords ? 'Second line ' : 'Trim '; $('lmText').parentElement.firstChild.nodeValue = isWords ? 'Main name ' : 'Text ';
  $('lmPicScaleV').textContent = Math.round(LM.picScale * 100) + '%';
  const o = lmOpts(); try { const st = Object.assign({}, o, { palette: $('lmPal').value }); delete st.photo; store.set('lmState', JSON.stringify(st)); } catch (e) {}
  if (!LM.nameEdited) $('lmName').value = lmDefaultName();
  clearTimeout(LM.timer); LM.timer = setTimeout(lmDraw, 60);
}
$('lmName').addEventListener('input', () => { LM.nameEdited = !!$('lmName').value.trim(); });
async function lmRender(scale) { return svgCanvas(lmOpts(true), scale); }
async function svgCanvas(o, scale) {
  const L = window.LogoMaker, [w, h] = L.size(o.template), svg = L.svg(o);
  const img = new Image(), url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try { img.src = url; await img.decode(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  const c = document.createElement('canvas'); c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height); return c;
}
async function lmDraw() {
  if (!window.LogoMaker) return; const c = await lmRender(0.5), v = $('lmCanvas');
  v.width = c.width; v.height = c.height; v.getContext('2d').drawImage(c, 0, 0);
}
async function lmEdit(l) { // open a logo's settings in the maker
  setView('maker'); const r = l.recipe;
  if (r.photo) { const img = new Image(); img.src = r.photo; await img.decode(); const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; c.getContext('2d').drawImage(img, 0, 0);
    LM.photoSrc = c; LM.photo = c; LM.photoUrl = r.photo; LM.photoName = r.photoName || 'your picture'; $('lmPhotoBg').checked = false; $('lmPhotoMode').value = r.photoMode || 'cutout'; }
  else { LM.photo = null; LM.photoSrc = null; }
  lmPhotoUI(); lmApply(r); LM.editing = l.id; $('lmName').value = l.name; LM.nameEdited = true; lmEditUI();
  window.scrollTo(0, 0); toast(`Editing “${l.name}”. Change anything, then Save changes, or Add as new to keep both.`);
}
function lmEditUI() {
  const l = LM.editing && S.lib.find(x => x.id === LM.editing); if (!l) LM.editing = null;
  $('lmEditBar').hidden = !l; $('lmSave').hidden = !l; $('lmAdd').textContent = l ? 'Add as new' : 'Add to library'; if (l) $('lmEditName').textContent = l.name;
}
async function lmSave() {
  const l = S.lib.find(x => x.id === LM.editing); if (!l) return;
  const c = await lmRender(1), blob = await canvasBlob(c);
  l.canvas = trimCanvas(c); l.original = blob; l.recipe = lmRecipe(); l.name = $('lmName').value.trim() || l.name; l.cleaned = true; l.needsBg = false;
  await saveRec(l); renderLib(); refreshLogos(); lmEditUI();
  if (APP && usesOf(l).some(u => u.logos[l.id].stickers.length || ((u.logos[l.id].xmls || []).length && u.logos[l.id].name !== l.name))) openUses(l); // offer to update the mods that already have it
  else toast(`“${l.name}” updated. Mods use the new version the next time you save them.`);
}
async function lmAdd() {
  const c = await lmRender(1), blob = await canvasBlob(c), name = $('lmName').value.trim() || lmDefaultName();
  const rec = await addLogo(blob, name, { cleaned: true }); rec.needsBg = false; rec.recipe = lmRecipe(); await saveRec(rec);
  renderLib(); refreshLogos(); LM.nameEdited = false; lmChanged(); toast(`“${name}” added to your library.`);
}
async function lmPng() {
  const c = await lmRender(1), blob = await canvasBlob(c), name = Core.slug($('lmName').value.trim() || lmDefaultName()) + '.png';
  try { const r = await offerFile(name, blob, 'png'); if (r === 'saved') toast('Logo saved.'); } catch (e) { toast('Couldn’t save: ' + e.message); }
}

/* ================= boot ================= */
(async () => {
  initSettings();
  const saved = await dbAll();
  if (saved && saved.length) {
    saved.sort((a, b) => a.order - b.order);
    for (const r of saved) { try { const rec = await addLogo(r.image, r.name, { id: r.id, cleaned: r.cleaned }); rec.original = r.original || r.image; rec.order = r.order; rec.recipe = r.recipe || null; rec.folder = r.folder || ''; if (r.cleaned) rec.needsBg = false; } catch (e) {} }
  }
  // logos an update withdrew (replaced designs): remove them once
  if (window.FDS_SEED_REMOVE && window.FDS_SEED_REMOVE.length) {
    let gone = []; try { gone = JSON.parse(store.get('seedRemoved') || '[]'); } catch (e) {}
    for (const id of window.FDS_SEED_REMOVE) { if (gone.includes(id)) continue; const i = S.lib.findIndex(l => l.id === id); if (i >= 0) { S.lib.splice(i, 1); await dbDel(id); } gone.push(id); }
    store.set('seedRemoved', JSON.stringify(gone));
  }
  // preloaded logos: add any this copy hasn't added before (an update can bring new ones; deleted ones stay deleted)
  if (window.FDS_SEED && window.FDS_SEED.length) {
    let done = []; try { done = JSON.parse(store.get('seededIds') || '[]'); } catch (e) {}
    if (!done.length && store.get('seeded')) done = ['seed-0', 'seed-1']; // first builds preloaded two logos
    const have = new Set(S.lib.map(l => l.id));
    for (const d of window.FDS_SEED) {
      const mine = S.lib.find(l => l.id === d.id);
      if (mine && d.recipe && !mine.recipe) { mine.recipe = d.recipe; await saveRec(mine); }
      if (done.includes(d.id) || have.has(d.id)) continue;
      try { const rec = await addLogo(dataBlob(d.src), d.name, { id: d.id }); rec.needsBg = false; rec.order = S.lib.length; rec.recipe = d.recipe || null; rec.folder = d.folder || ''; await saveRec(rec); } catch (e) {}
      done.push(d.id);
    }
    store.set('seededIds', JSON.stringify(done)); store.set('seeded', '1');
  }
  await loadPictures(); renderPics();
  Active = window.ActiveInit ? window.ActiveInit({ $, S, APP, store, toast, tick, cleanErr, loadModsFolder }) : null;
  if (APP && APP.saveRead) { const ctx = { $, S, APP, store, toast, tick, cleanErr, gameFile: async rel => { if (!GAME.dir) await findGameData(); return gameFile(rel); }, drawIcon, loadModsFolder, openMod: m => { setView('mods'); openModFromPath(m); }, Active };
    Saves = window.SavegameInit(ctx); Maps = window.MapEditInit(ctx); Library = window.LibraryInit(ctx); for (const id of ['navSaves', 'navMaps', 'navLib2']) $(id).hidden = false;
    if (APP.hubList) { Hub = window.ModHubInit(ctx); $('navHub').hidden = false; } }
  renderLib(); brandUI(); setView('mods'); loadModsFolder();
})();
})();
