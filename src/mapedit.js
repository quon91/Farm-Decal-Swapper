/* Map editor: map mods' own XML. Name and picture, land prices and what you own at the start, start vehicles,
   the buildings the map places (remove, swap, bring in from another map, make a game one editable), crop prices,
   sell points and production chains. Only changed files are written back into the map zip; every save can be undone. */
'use strict';
window.MapEditInit = ({ $, S, APP, store, toast, tick, cleanErr, gameFile, drawIcon }) => {
const M = { maps: [], cur: null, files: null, orig: null, names: [], add: {}, tab: 'settings', resolved: new Map(), base: null };
const posix = { join: (...p) => p.join('/').replace(/\/+/g, '/').split('/').reduce((a, s) => (s === '..' ? a.pop() : s && s !== '.' && a.push(s), a), []).join('/'), dir: p => p.split('/').slice(0, -1).join('/') };
const lc = s => String(s || '').toLowerCase();
const hasFile = rel => M.names.some(n => lc(n) === lc(rel));
const realName = rel => M.names.find(n => lc(n) === lc(rel)) || rel;
const dirty = () => !!M.files && (Object.keys(M.files).some(f => M.files[f] !== M.orig[f]) || Object.keys(M.add).length > 0);
const doc = rel => XEd.doc(M.files[rel] || '');
const put = (rel, d) => { if (d.changed()) M.files[rel] = d.text(); };
const pretty = f => String(f).split('/').pop().replace(/\.xml$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');

/* ---------- where things are ---------- */
function info() {
  const mdRel = Object.keys(M.files).filter(n => /(^|\/)moddesc\.xml$/i.test(n)).sort((a, b) => a.length - b.length)[0];
  const prefix = mdRel ? mdRel.slice(0, -'modDesc.xml'.length) : '', md = XEd.doc(M.files[mdRel] || ''), mapEl = md.first('modDesc/maps/map');
  const rel = a => { const v = mapEl && md.attr(mapEl, a); return v && !/^\$data/i.test(v) ? realName(prefix + v.replace(/^\$mapdir\$\//, '')) : null; };
  const cfg = rel('configFilename'), map = cfg ? XEd.doc(M.files[cfg] || '') : null;
  const sub = tag => { const el = map && map.first('map/' + tag); const v = el && map.attr(el, 'filename'); return v && !/^\$data/i.test(v) ? realName(prefix + v.replace(/^\$mapdir\$\//, '')) : null; };
  return { mdRel, prefix, md, mapEl, cfg, map, vehicles: rel('defaultVehiclesXMLFilename'), placeables: rel('defaultPlaceablesXMLFilename'), farmlands: sub('farmlands'), storeItems: sub('storeItems'), fillTypes: sub('fillTypes'),
    vehiclesIsGame: mapEl && /^\$data/i.test(md.attr(mapEl, 'defaultVehiclesXMLFilename') || ''), placeablesIsGame: mapEl && /^\$data/i.test(md.attr(mapEl, 'defaultPlaceablesXMLFilename') || '') };
}
/** A filename from the map's XML: a file in this map ({ rel }), or a game file ({ game }). */
function resolve(ref, prefix) {
  const r = String(ref || '').replace(/\\/g, '/');
  if (/^\$mapdir\$\//i.test(r)) return { rel: realName(prefix + r.replace(/^\$mapdir\$\//i, '')) };
  if (/^\$?data\//i.test(r)) return { game: r.replace(/^\$?data\//i, '') };
  if (/^\$/.test(r)) return { other: r };
  return { rel: realName(prefix + r) };
}
async function textOf(ref, prefix) {
  const r = resolve(ref, prefix);
  if (r.rel) return M.files[r.rel] || null;
  if (r.game) { const u8 = await gameFile(r.game); return u8 ? new TextDecoder().decode(u8) : null; }
  return null;
}
async function nameOf(ref, prefix) {
  const k = lc(ref); if (M.resolved.has(k)) return M.resolved.get(k);
  const p = textOf(ref, prefix).then(t => { if (!t) return { name: pretty(ref), text: null };
    const sd = (t.match(/<storeData>[\s\S]*?<\/storeData>/) || [''])[0]; let n = ((sd.match(/<name>\s*(?:<!\[CDATA\[)?([^<\]]*)/) || [])[1] || '').trim() || ((sd.match(/<name>\s*<en>\s*([^<]+)/) || [])[1] || '').trim();
    const b = ((sd.match(/<brand>\s*([^<]*)/) || [])[1] || '').trim(); if (!n || n.startsWith('$')) n = pretty(ref);
    return { name: (b && b !== 'NONE' && !n.toUpperCase().startsWith(b.toUpperCase()) ? b.replace(/_/g, ' ') + ' ' : '') + n, text: t }; }).catch(() => ({ name: pretty(ref), text: null }));
  M.resolved.set(k, p); return p;
}

/* ---------- list of maps ---------- */
async function showList() {
  const off = APP.listModsOff ? await APP.listModsOff().catch(() => []) : [];
  M.maps = (S.mods || []).filter(m => m.isMap).map(m => ({ ...m, isOn: true })).concat(off.filter(m => m.isMap).map(m => ({ ...m, isOn: false })));
  const box = $('mpList'); box.innerHTML = '';
  if (!M.maps.length) { box.innerHTML = '<div class="empty">No map mods in your mods folder or Mods turned off.</div>'; return; }
  for (const m of M.maps) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'sgcard' + (M.cur && M.cur.path === m.path ? ' on' : '');
    b.innerHTML = '<canvas width="48" height="48" class="checker"></canvas><div><b></b><span class="muted"></span></div>';
    b.querySelector('b').textContent = m.title || m.name; b.querySelector('.muted').textContent = m.name + (m.isOn ? '' : ' · turned off') + (m.size ? ` · ${(m.size / 1e6).toFixed(0)} MB` : '');
    if (m.icon) drawIcon(b.querySelector('canvas'), m.icon);
    b.onclick = () => open(m); box.appendChild(b);
  }
}
async function open(m) {
  if (dirty() && !confirm('You have changes to this map that aren’t saved. Drop them?')) return;
  M.cur = m; M.files = null; M.add = {}; M.resolved.clear(); $('mpEdit').hidden = false; $('mpTitle').textContent = m.title || m.name; $('mpSub').textContent = m.path;
  $('mpBody').innerHTML = '<div class="status"><span class="spin"></span><span>Reading the map’s files…</span></div>'; showList();
  try { const r = await APP.mapRead(m.path); M.files = { ...r.files }; M.orig = { ...r.files }; M.names = r.names; } catch (e) { $('mpBody').textContent = 'Couldn’t read it: ' + cleanErr(e); return; }
  const i = info(); if (!i.cfg) { $('mpBody').innerHTML = '<div class="empty">This map keeps its setup in the game’s own files, so there’s nothing in it to change here.</div>'; return; }
  refreshUndo(); render();
}

/* ---------- tabs ---------- */
function render() {
  if (!M.files) return; const i = info();
  document.querySelectorAll('#mpTabs .tab').forEach(t => t.setAttribute('aria-selected', t.dataset.t === M.tab));
  const changed = Object.keys(M.files).filter(f => M.files[f] !== M.orig[f]).concat(Object.keys(M.add));
  $('mpSave').disabled = !dirty(); $('mpDiscard').disabled = !dirty();
  $('mpChanged').textContent = changed.length ? `${changed.length} file${changed.length === 1 ? '' : 's'} changed: ${changed.slice(0, 4).map(f => f.split('/').pop()).join(', ')}${changed.length > 4 ? '…' : ''}` : 'No changes yet';
  const body = $('mpBody'); body.innerHTML = '';
  ({ settings: tabSettings, land: tabLand, vehicles: tabVehicles, buildings: tabBuildings, prices: tabPrices, points: tabPoints })[M.tab](body, i);
}
const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
function field(label, value, on, hint) {
  const l = el('label', 'sgfield'); l.append(el('span', null, label)); const inp = document.createElement('input'); inp.type = 'text'; inp.value = value ?? ''; l.appendChild(inp);
  if (hint) l.appendChild(el('small', 'muted', hint));
  inp.onchange = () => { if (on(inp.value.trim()) === false) { inp.classList.add('bad'); return; } inp.classList.remove('bad'); render(); };
  return l;
}
const isNum = v => /^\d+(\.\d+)?$/.test(String(v).replace(/,/g, ''));

function tabSettings(body, i) {
  const s = el('section', 'sgsec'); s.append(el('h2', null, 'Name and picture'));
  const titleEl = i.md.first('modDesc/title/en'), mapTitle = i.mapEl && i.md.kids(i.mapEl, 'title')[0] && i.md.kids(i.md.kids(i.mapEl, 'title')[0], 'en')[0];
  s.append(field('Map name', i.md.value(mapTitle || titleEl), v => { if (!v) return false; const d = doc(i.mdRel); const a = d.first('modDesc/title/en'); if (a) d.setValue(a, v);
    const mp = d.first('modDesc/maps/map'); const t = mp && d.kids(mp, 'title')[0]; const e = t && d.kids(t, 'en')[0]; if (e) d.setValue(e, v); put(i.mdRel, d); }, 'Shown in the mods list and when you start a new game.'));
  const pic = el('div', 'row-wrap'), file = document.createElement('input'); file.type = 'file'; file.accept = 'image/png,image/jpeg,image/webp'; file.hidden = true;
  const btn = el('button', 'btn small', 'Change the map picture…'); btn.type = 'button'; btn.onclick = () => file.click();
  file.onchange = async () => { const f = file.files[0]; if (!f) return; try { await setPicture(i, f); toast('New picture ready. Save the map to keep it.'); render(); } catch (e) { toast('Couldn’t use that picture: ' + cleanErr(e)); } };
  pic.append(btn, file, el('span', 'muted hint', 'Used for the map in the mods list (256 px) and on the new game screen (512 px).')); s.append(pic);
  const v = i.md.first('modDesc/version'); s.append(field('Version', i.md.value(v), val => { if (!/^\d+(\.\d+){1,3}$/.test(val)) { toast('Use a version like 1.0.0.1.'); return false; } const d = doc(i.mdRel); d.setValue(d.first('modDesc/version'), val); put(i.mdRel, d); }, 'Raise it when you change the map, so multiplayer friends know theirs is out of date.'));
  body.append(s);
}
async function setPicture(i, file) {
  const img = await createImageBitmap(file), make = size => { const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d'); const sc = Math.max(size / img.width, size / img.height);
    g.drawImage(img, (size - img.width * sc) / 2, (size - img.height * sc) / 2, img.width * sc, img.height * sc); return Core.encodeDDS(new Uint8Array(g.getImageData(0, 0, size, size).data.buffer), size, size, 'dxt1'); };
  const icon = i.md.value(i.md.first('modDesc/iconFilename')), prev = i.mapEl && i.md.value(i.md.kids(i.mapEl, 'iconFilename')[0]);
  const target = (ref, fallback) => { const r = String(ref || fallback).replace(/\.(png|tga)$/i, '.dds'); return realName(i.prefix + r); };
  const d = doc(i.mdRel);
  if (icon != null) { const t = target(icon); M.add[t] = make(256); if (!/\.dds$/i.test(icon)) d.setValue(d.first('modDesc/iconFilename'), icon.replace(/\.(png|tga)$/i, '.dds')); }
  if (i.mapEl) { const ic = d.kids(d.first('modDesc/maps/map'), 'iconFilename')[0]; const t = target(prev, 'map_preview.dds'); M.add[t] = make(512); if (ic && prev && !/\.dds$/i.test(prev)) d.setValue(ic, prev.replace(/\.(png|tga)$/i, '.dds')); if (!ic) d.append(d.first('modDesc/maps/map'), `<iconFilename>${t.slice(i.prefix.length)}</iconFilename>`); }
  put(i.mdRel, d);
}

function tabLand(body, i) {
  const s = el('section', 'sgsec'); s.append(el('h2', null, 'Land'));
  if (!i.farmlands || !M.files[i.farmlands]) { s.append(el('p', 'muted', 'This map uses the game’s own farmland list, so its land can’t be changed here.')); body.append(s); return; }
  const d = doc(i.farmlands), root = d.first('farmlands'), lands = d.kids(root, 'farmland');
  s.append(el('p', 'muted hint', 'Price per hectare for all land, how much more or less each farmland costs, and which farmlands are yours when you start a new game (with “start with farm” on). Changes show in new games; a savegame you’ve already started keeps the land it has — use the Savegames page for that.'));
  s.append(field('Price per hectare', d.attr(root, 'pricePerHa') || '', v => { if (!isNum(v)) return false; const dd = doc(i.farmlands); dd.setAttr(dd.first('farmlands'), 'pricePerHa', String(Math.round(+v.replace(/,/g, '')))); put(i.farmlands, dd); }));
  const tools = el('div', 'row-wrap'), all = el('button', 'btn small', 'All prices ×'), x = document.createElement('input'); x.type = 'text'; x.value = '1'; x.style.width = '4em'; all.type = 'button';
  all.onclick = () => { if (!isNum(x.value)) return; const dd = doc(i.farmlands); for (const f of dd.kids(dd.first('farmlands'), 'farmland')) dd.setAttr(f, 'priceScale', String(+((+dd.attr(f, 'priceScale') || 1) * +x.value).toFixed(3))); put(i.farmlands, dd); render(); };
  tools.append(all, x, el('span', 'muted hint', 'multiplies every farmland’s price'));
  s.append(tools);
  const t = el('div', 'mptable'); t.append(el('div', 'mphead', 'Farmland'), el('div', 'mphead', 'Price ×'), el('div', 'mphead', 'Yours at start'), el('div', 'mphead', 'Owner name'));
  for (const f of lands) {
    const id = d.attr(f, 'id'); t.append(el('div', 'mono', '#' + id));
    const ps = document.createElement('input'); ps.type = 'text'; ps.value = d.attr(f, 'priceScale') || '1'; ps.className = 'num'; ps.onchange = () => { if (!isNum(ps.value)) { ps.classList.add('bad'); return; } const dd = doc(i.farmlands); const ff = dd.kids(dd.first('farmlands'), 'farmland').find(z => dd.attr(z, 'id') === id); dd.setAttr(ff, 'priceScale', ps.value); put(i.farmlands, dd); render(); };
    const own = document.createElement('input'); own.type = 'checkbox'; own.checked = d.attr(f, 'defaultFarmProperty') === 'true';
    own.onchange = () => { const dd = doc(i.farmlands); const ff = dd.kids(dd.first('farmlands'), 'farmland').find(z => dd.attr(z, 'id') === id); dd.setAttr(ff, 'defaultFarmProperty', own.checked ? 'true' : 'false'); put(i.farmlands, dd); render(); };
    t.append(ps, own, el('div', 'muted', d.attr(f, 'npcName') || ''));
  }
  s.append(t); body.append(s);
}

function tabVehicles(body, i) {
  const s = el('section', 'sgsec'); s.append(el('h2', null, 'Start vehicles'));
  if (!i.vehicles || !M.files[i.vehicles]) { s.append(el('p', 'muted', i.vehiclesIsGame ? 'This map uses the game’s own start vehicles, so they can’t be changed here.' : 'This map has no start vehicles.')); body.append(s); return; }
  s.append(el('p', 'muted hint', 'What a new game on this map starts with (when “start with farm” is on). Already-started savegames keep their vehicles: use the Savegames page for those.'));
  const d = doc(i.vehicles), vs = d.kids(d.root, 'vehicle'), list = el('div', 'sgveh');
  vs.forEach((v, k) => {
    const fn = d.attr(v, 'filename') || '', r = el('div', 'sgv'); const w = el('div', 'what'); const b = el('b', null, pretty(fn)); w.append(b, el('span', 'mono muted', fn));
    const bd = el('div', 'badges'); for (const [a, txt] of [['propertyState', ''], ['farmId', 'farm ']]) { const val = d.attr(v, a); if (val) bd.append(el('span', 'mb', txt + val.toLowerCase())); } w.append(bd);
    nameOf(fn, i.prefix).then(n => b.textContent = n.name);
    const del = el('button', 'btn small danger', 'Remove'); del.type = 'button'; del.onclick = () => { const dd = doc(i.vehicles); dd.remove(dd.kids(dd.root, 'vehicle')[k]); put(i.vehicles, dd); render(); };
    r.append(w, del); list.append(r);
  });
  if (!vs.length) list.append(el('div', 'empty', 'No start vehicles.'));
  s.append(list); body.append(s);
}

/* ---------- buildings ---------- */
function placeables(i) {
  const d = doc(i.placeables); return d.root ? d.kids(d.root, 'placeable').map((p, k) => ({ k, filename: d.attr(p, 'filename') || '', pos: d.attr(p, 'position') || '', rot: d.attr(p, 'rotation') || '' })) : [];
}
function tabBuildings(body, i) {
  const s = el('section', 'sgsec'); s.append(el('h2', null, 'Buildings the map places'));
  if (!i.placeables || !M.files[i.placeables]) { s.append(el('p', 'muted', i.placeablesIsGame ? 'This map uses the game’s own building list, so it can’t be changed here.' : 'This map places no buildings of its own.')); body.append(s); return; }
  s.append(el('p', 'muted hint', 'Sell points, production chains, sheds and other buildings a new game on this map starts with. Remove one, swap it for another building (it keeps the same spot), or bring one in from another map. A game building can be turned into an editable copy so its prices and production can be changed under Sell points & productions.'));
  const q = document.createElement('input'); q.type = 'search'; q.placeholder = 'Search buildings'; q.className = 'mpsearch'; q.value = M.q || ''; q.oninput = () => { M.q = q.value; draw(); }; s.append(q);
  const list = el('div', 'sgveh'); s.append(list); body.append(s);
  const draw = () => {
    list.innerHTML = ''; const ql = lc(M.q);
    for (const p of placeables(i)) {
      const r = el('div', 'sgv'), w = el('div', 'what'), b = el('b', null, pretty(p.filename)); w.append(b, el('span', 'mono muted', p.filename));
      const bd = el('div', 'badges'); const where = resolve(p.filename, i.prefix); bd.append(el('span', 'mb', where.game ? 'game building' : 'in this map')); if (p.pos) bd.append(el('span', 'mb', 'at ' + p.pos.split(/\s+/).map(n => Math.round(+n)).join(', ')));
      w.append(bd);
      nameOf(p.filename, i.prefix).then(n => { b.textContent = n.name; if (n.text && /<productionPoint>/.test(n.text)) bd.append(el('span', 'mb b-orig', 'production')); if (n.text && /<sellingStation\b/.test(n.text)) bd.append(el('span', 'mb b-orig', 'sell point')); if (ql && !lc(n.name + p.filename).includes(ql)) r.hidden = true; });
      if (ql && !lc(p.filename).includes(ql)) r.hidden = true;
      const acts = el('div', 'row-wrap');
      if (where.game) { const c = el('button', 'btn small', 'Make editable copy'); c.type = 'button'; c.onclick = () => makeCopy(i, p).then(render).catch(e => toast('Couldn’t copy it: ' + cleanErr(e))); acts.append(c); }
      const sw = el('button', 'btn small', 'Swap…'); sw.type = 'button'; sw.onclick = () => openSwap(i, p); acts.append(sw);
      const del = el('button', 'btn small danger', 'Remove'); del.type = 'button'; del.onclick = () => { const d = doc(i.placeables); d.remove(d.kids(d.root, 'placeable')[p.k]); put(i.placeables, d); render(); };
      acts.append(del); r.append(w, acts); list.append(r);
    }
  };
  draw();
}
/** Copy a game building's XML into the map, so the map can change its prices or production. Its model stays the game's. */
async function makeCopy(i, p) {
  const src = resolve(p.filename, i.prefix); if (!src.game) return; const u8 = await gameFile(src.game); if (!u8) throw new Error('the game file isn’t there (is the game folder set in Settings?)');
  let t = new TextDecoder().decode(u8); const dir = posix.dir('data/' + src.game);
  t = t.replace(/((?:filename|xmlFilename|file)="|<(?:filename|image|xmlFilename)>\s*)(?!\$)([^"<>\s]+\.(?:i3d|xml|dds|png|ogg|wav))/gi, (m, a, ref) => a + (/^data\//i.test(ref) ? '$' + ref : '$data/' + posix.join(dir.replace(/^data\//, ''), ref)));
  const name = src.game.split('/').pop().replace(/\.xml$/i, ''), rel = realName(`${i.prefix}map/fdsCopies/${name}.xml`);
  M.files[rel] = t; if (!M.orig[rel]) M.orig[rel] = ''; if (!M.names.includes(rel)) M.names.push(rel);
  const d = doc(i.placeables); for (const pl of d.kids(d.root, 'placeable')) if (lc(d.attr(pl, 'filename')) === lc(p.filename)) d.setAttr(pl, 'filename', '$mapdir$/' + rel.slice(i.prefix.length)); put(i.placeables, d);
  M.resolved.clear(); toast(`${pretty(name)} is now part of the map. Change its prices or production under Sell points & productions.`);
}
async function openSwap(i, p) {
  const dlg = $('mpSwapDlg'), list = $('mpSwapList'); $('mpSwapWhat').textContent = 'Swap ' + (await nameOf(p.filename, i.prefix)).name + ' for:'; dlg.hidden = false; list.innerHTML = '';
  const fill = async (srcMap) => {
    list.innerHTML = '<div class="status"><span class="spin"></span><span>Looking for buildings…</span></div>';
    let cands = [];
    if (!srcMap) { // buildings in this map: its own placeable XMLs and its shop list
      for (const n of Object.keys(M.files)) if (/\.xml$/i.test(n) && /<placeable\b[^>]*type=/.test(M.files[n] || '') && /<storeData>/.test(M.files[n])) cands.push({ ref: '$mapdir$/' + n.slice(i.prefix.length), local: true });
      const si = i.storeItems && M.files[i.storeItems] ? [...M.files[i.storeItems].matchAll(/xmlFilename="([^"]+)"/g)].map(m => m[1]) : [];
      for (const r of si) if (/^\$data/i.test(r)) cands.push({ ref: r.replace(/^\$data/i, 'data'), game: true });
    } else {
      const r = await APP.mapRead(srcMap.path); srcMap.files = r.files; srcMap.names = r.names;
      const mdRel = Object.keys(r.files).filter(n => /(^|\/)moddesc\.xml$/i.test(n)).sort((a, b) => a.length - b.length)[0], pre = mdRel ? mdRel.slice(0, -11) : '';
      for (const n of Object.keys(r.files)) if (/\.xml$/i.test(n) && /<placeable\b[^>]*type=/.test(r.files[n] || '') && /<storeData>/.test(r.files[n])) cands.push({ ref: n, from: srcMap, pre });
    }
    list.innerHTML = '';
    if (!cands.length) { list.append(el('div', 'empty', 'No buildings found there.')); return; }
    for (const c of cands) {
      const b = el('button', 'fixrow'); b.type = 'button'; const w = el('div'); const nm = el('b', null, pretty(c.ref)); w.append(nm, el('span', 'mono muted', c.ref)); b.append(w);
      if (c.from) { const t = c.from.files[c.ref]; const n = ((t.match(/<storeData>[\s\S]*?<name>\s*(?:<!\[CDATA\[)?([^<\]]*)/) || [])[1] || '').trim(); if (n && !n.startsWith('$')) nm.textContent = n; }
      else nameOf(c.ref, i.prefix).then(n => nm.textContent = n.name);
      b.onclick = async () => { dlg.hidden = true; try { await swapTo(i, p, c); render(); } catch (e) { toast('Couldn’t bring it in: ' + cleanErr(e)); } };
      list.append(b);
    }
  };
  const sel = $('mpSwapFrom'); sel.innerHTML = '<option value="">This map’s own buildings</option>';
  for (const m of M.maps) if (m.path !== M.cur.path) { const o = document.createElement('option'); o.value = m.path; o.textContent = 'From ' + (m.title || m.name); sel.appendChild(o); }
  sel.onchange = () => fill(sel.value ? M.maps.find(m => m.path === sel.value) : null); fill(null);
}
/** Swap a placed building's file. From another map, the building and every file it uses is copied in under map/imported/<that map>/. */
async function swapTo(i, p, c) {
  let ref = c.ref;
  if (c.from) {
    const srcName = c.from.name.replace(/\.zip$/i, ''), into = `map/imported/${srcName}/`, srcPre = c.pre, files = new Map(); // src rel -> needed
    const srcHas = rel => c.from.names.find(n => lc(n) === lc(rel));
    const want = new Set(), queue = [c.ref];
    const refsIn = (t, base, relTo) => { // filenames a file points at
      const out = [];
      for (const m of t.matchAll(/(?:="|>\s*)((?:\$mapdir\$\/)?[^"<>\s$][^"<>]*?\.(?:i3d|xml|dds|png|ogg|wav|grle|shapes))\s*(?="|<)/gi)) {
        let r = m[1].replace(/\\/g, '/'); if (/^\$mapdir\$\//i.test(r)) r = srcPre + r.slice(9); else r = posix.join(relTo === 'file' ? base : srcPre, r);
        out.push(r); if (/\.png$/i.test(r)) out.push(r.replace(/\.png$/i, '.dds'));
      }
      return out;
    };
    while (queue.length) { const r = queue.shift(), real = srcHas(r); if (!real || want.has(real)) continue; want.add(real);
      if (/\.i3d$/i.test(real)) { const sh = srcHas(real + '.shapes'); if (sh) want.add(sh); }
      if (/\.(xml)$/i.test(real) && c.from.files[real]) queue.push(...refsIn(c.from.files[real], posix.dir(real), 'mod'));
      if (/\.i3d$/i.test(real)) files.set(real, 'i3d'); }
    const i3ds = [...want].filter(n => /\.i3d$/i.test(n));
    if (i3ds.length) { const got = await APP.modFiles({ path: c.from.path, rels: i3ds, big: true });
      for (const [n, b] of Object.entries(got || {})) { const t = new TextDecoder().decode(b); for (const r of refsIn(t, posix.dir(n), 'file')) { const real = srcHas(r); if (real) want.add(real); } } }
    toast(`Copying ${want.size} files from ${c.from.title || srcName}…`); await tick();
    const bins = await APP.modFiles({ path: c.from.path, rels: [...want], big: true }) || {};
    for (const [n, b] of Object.entries(bins)) {
      const dest = i.prefix + into + n.slice(srcPre.length);
      if (/\.xml$/i.test(n)) { // its own file links point into the copy
        let t = new TextDecoder().decode(b).replace(/\$mapdir\$\//gi, '$mapdir$/' + into);
        t = t.replace(/((?:filename|xmlFilename|file)="|<(?:filename|image|xmlFilename)>\s*)(?!\$)([^"<>\s]+\.(?:i3d|xml|dds|png|ogg|wav|grle))/gi, (m, a, r) => a + into + r);
        M.files[dest] = t; if (M.orig[dest] == null) M.orig[dest] = ''; }
      else M.add[dest] = b;
      if (!M.names.includes(dest)) M.names.push(dest);
    }
    ref = '$mapdir$/' + into + c.ref.slice(srcPre.length);
  } else if (c.game) ref = c.ref; // data/...
  const d = doc(i.placeables); d.setAttr(d.kids(d.root, 'placeable')[p.k], 'filename', ref); put(i.placeables, d); M.resolved.clear();
  toast('Swapped. It sits where the old one was: check it lines up in the game.');
}

/* ---------- crop prices ---------- */
async function baseFillTypes() {
  if (M.base) return M.base; const u8 = await gameFile('maps/maps_fillTypes.xml'); if (!u8) return null;
  const t = new TextDecoder().decode(u8), d = XEd.doc(t), out = [];
  for (const f of d.all(/fillTypes\/fillType$/)) { if (d.attr(f, 'showOnPriceTable') !== 'true') continue; const e = d.kids(f, 'economy')[0]; if (!e) continue;
    out.push({ name: d.attr(f, 'name'), price: +d.attr(e, 'pricePerLiter') || 0, economy: t.slice(e.start, e.self ? e.end : e.closeEnd) }); }
  return (M.base = out);
}
async function tabPrices(body, i) {
  const s = el('section', 'sgsec'); s.append(el('h2', null, 'Crop and product prices'));
  s.append(el('p', 'muted hint', 'The price the game starts from for each fill type, per 1000 litres, before sell points and the time of year change it. Changes are kept in a small price file in the map, so they apply to every savegame on this map.'));
  body.append(s); const base = await baseFillTypes();
  if (!base) { s.append(el('p', 'muted', 'The game folder isn’t set, so the game’s prices can’t be read. Set it in Settings → Game folder.')); return; }
  const own = i.fillTypes && M.files[i.fillTypes] ? XEd.doc(M.files[i.fillTypes]) : null, ownPrice = new Map();
  if (own) for (const f of own.all(/fillTypes\/fillType$/)) { const e = own.kids(f, 'economy')[0]; if (e && own.attr(e, 'pricePerLiter') != null) ownPrice.set(lc(own.attr(f, 'name')), +own.attr(e, 'pricePerLiter')); }
  const q = document.createElement('input'); q.type = 'search'; q.placeholder = 'Search'; q.className = 'mpsearch'; s.append(q);
  const t = el('div', 'mptable mp3'); t.append(el('div', 'mphead', 'Fill type'), el('div', 'mphead', 'Game price'), el('div', 'mphead', 'This map (per 1000 l)'));
  const rows = [];
  for (const f of base) {
    const mine = ownPrice.get(lc(f.name)), a = el('div', null, pretty(f.name.toLowerCase())), b = el('div', 'muted', (f.price * 1000).toFixed(0));
    const inp = document.createElement('input'); inp.type = 'text'; inp.className = 'num'; inp.value = mine != null ? (mine * 1000).toFixed(0) : ''; inp.placeholder = (f.price * 1000).toFixed(0);
    if (mine != null && Math.abs(mine - f.price) > 1e-6) a.classList.add('chg');
    inp.onchange = () => { const v = inp.value.trim(); if (v && !isNum(v)) { inp.classList.add('bad'); return; } setPrice(i, f, v ? +v / 1000 : null); render(); };
    t.append(a, b, inp); rows.push([f.name, a, b, inp]);
  }
  q.oninput = () => { const v = lc(q.value); for (const [n, ...cells] of rows) for (const c of cells) c.hidden = v && !lc(n).includes(v); };
  s.append(t);
}
function setPrice(i, f, perLiter) {
  let rel = i.fillTypes;
  if (!rel || !M.files[rel]) { // the map gets its own small price file
    if (perLiter == null) return;
    rel = realName(posix.join(posix.dir(i.cfg), 'fdsPrices.xml')); M.files[rel] = '<?xml version="1.0" encoding="utf-8" standalone="no" ?>\n<map>\n    <fillTypes>\n    </fillTypes>\n</map>\n'; if (M.orig[rel] == null) M.orig[rel] = ''; if (!M.names.includes(rel)) M.names.push(rel);
    const md = doc(i.cfg); const root = md.first('map'); md.append(root, `<fillTypes filename="${rel.slice(i.prefix.length)}" />`); put(i.cfg, md);
  }
  const d = doc(rel), list = d.first(/(^|\/)fillTypes$/), ft = d.all(/fillTypes\/fillType$/).find(x => lc(d.attr(x, 'name')) === lc(f.name));
  if (ft) { const e = d.kids(ft, 'economy')[0];
    if (perLiter == null) { if (rel.endsWith('fdsPrices.xml')) d.remove(ft); else if (e) d.setAttr(e, 'pricePerLiter', String(f.price)); }
    else if (e) d.setAttr(e, 'pricePerLiter', String(+perLiter.toFixed(4))); else d.append(ft, f.economy.replace(/pricePerLiter="[^"]*"/, `pricePerLiter="${+perLiter.toFixed(4)}"`)); }
  else if (perLiter != null && list) d.append(list, `<fillType name="${f.name}">\n            ${f.economy.replace(/pricePerLiter="[^"]*"/, `pricePerLiter="${+perLiter.toFixed(4)}"`).replace(/\n\s*/g, '\n            ')}\n        </fillType>`);
  put(rel, d);
}

/* ---------- sell points and productions in the map ---------- */
function tabPoints(body, i) {
  const s = el('section', 'sgsec'); s.append(el('h2', null, 'Sell points and production chains'));
  s.append(el('p', 'muted hint', 'The map’s own sell points (price × for each fill type) and production chains (how fast they run, what they cost, what goes in and out). Game buildings show here once you make an editable copy of them under Buildings.'));
  let any = false;
  for (const n of Object.keys(M.files).sort()) {
    const t = M.files[n]; if (!/\.xml$/i.test(n) || !t || !/<(sellingStation|buyingStation|productionPoint)\b/.test(t) || !/<placeable\b/.test(t)) continue;
    const d = XEd.doc(t), box = el('div', 'opts names'), head = el('div', 'opthead'); head.append(el('h3', null, ((t.match(/<storeData>[\s\S]*?<name>\s*(?:<!\[CDATA\[)?([^<\]]*)/) || [])[1] || '').trim().replace(/^\$.*/, '') || pretty(n)), el('span', 'mono muted', n)); box.append(head);
    let fts = [];
    for (const [tag, label] of [['sellingStation', 'Sell prices (× the going price)'], ['buyingStation', 'Buy prices (× the going price)']]) {
      const ss = d.first(new RegExp('(^|/)' + tag + '$')), list = ss ? d.kids(ss, 'fillType').filter(f => f.attrs.has('name')) : []; fts = fts.concat(list); if (!list.length) continue;
      box.append(el('div', 'specgroup', label));
      for (const f of list) box.append(specRow(n, (d.attr(f, 'name') || '').toLowerCase(), d.attr(f, 'priceScale') || '1', '×', (dd, v) => { const ff = dd.kids(dd.first(new RegExp('(^|/)' + tag + '$')), 'fillType').find(z => dd.attr(z, 'name') === d.attr(f, 'name')); dd.setAttr(ff, 'priceScale', v); }));
    }
    for (const p of d.all(/productions\/production$/)) {
      const id = d.attr(p, 'id'); box.append(el('div', 'specgroup', 'Production: ' + (d.attr(p, 'params') || id || '').replace(/\$l10n_fillType_/g, '').replace(/\|/g, ' from ')));
      const find = dd => dd.all(/productions\/production$/).find(z => dd.attr(z, 'id') === id);
      for (const [a, label, unit] of [['cyclesPerHour', 'Runs per hour', ''], ['cyclesPerMonth', 'Runs per month', ''], ['costsPerActiveHour', 'Cost per running hour', ''], ['costsPerActiveMonth', 'Cost per running month', '']])
        if (p.attrs.has(a)) box.append(specRow(n, label, d.attr(p, a), unit, (dd, v) => dd.setAttr(find(dd), a, v)));
      for (const io of ['inputs', 'outputs']) for (const x of d.kids(d.kids(p, io)[0], io.slice(0, -1))) { const ft = d.attr(x, 'fillType'); box.append(specRow(n, `${io === 'inputs' ? 'Takes' : 'Makes'} ${lc(ft)}`, d.attr(x, 'amount'), 'l per run', (dd, v) => { const xx = dd.kids(dd.kids(find(dd), io)[0], io.slice(0, -1)).find(z => dd.attr(z, 'fillType') === ft); dd.setAttr(xx, 'amount', v); })); }
    }
    if (fts.length || d.all(/productions\/production$/).length) { any = true; s.append(box); }
  }
  if (!any) s.append(el('div', 'empty', 'This map has no sell points or production chains of its own. Make an editable copy of a game one under Buildings.'));
  body.append(s);
}
function specRow(file, label, value, unit, set) {
  const r = el('label', 'specrow'); const w = el('span', 'what'); w.append(el('span', null, label)); const inp = document.createElement('input'); inp.type = 'text'; inp.value = value;
  const o = XEd.doc(M.orig[file] || ''); void o;
  r.append(w, inp, el('span', 'unit', unit), el('span', 'was'));
  inp.onchange = () => { const v = inp.value.trim().replace(',', '.'); if (!isNum(v)) { inp.classList.add('bad'); return; } const d = doc(file); set(d, v); put(file, d); render(); };
  return r;
}

/* ---------- save / undo ---------- */
async function save() {
  const texts = {}; for (const f of Object.keys(M.files)) if (M.files[f] !== M.orig[f]) texts[f] = M.files[f];
  $('mpSave').disabled = true; $('mpSave').textContent = 'Saving…'; await tick();
  try {
    const r = await APP.mapWrite({ path: M.cur.path, texts, binaries: M.add, label: Object.keys(texts).concat(Object.keys(M.add)).map(f => f.split('/').pop()).slice(0, 6).join(', ') });
    if (r.error === 'game-running') { toast('Close Farming Simulator 25 first: the game has the map open.'); return; }
    M.orig = { ...M.files }; M.add = {}; toast('Map saved. Undo last save puts it back if anything looks wrong in the game.', 7000); refreshUndo();
  } catch (e) { toast('Couldn’t save the map: ' + cleanErr(e)); }
  finally { $('mpSave').textContent = 'Save map'; render(); }
}
async function refreshUndo() { const e = M.cur ? await APP.mapEdits(M.cur.path).catch(() => []) : []; M.edits = e; $('mpUndo').hidden = !e.length; $('mpUndo').textContent = e.length ? `Undo last save (${e[0].when.slice(0, 16).replace('T', ' ')})` : ''; }
$('mpSave').onclick = save;
$('mpDiscard').onclick = () => { if (!confirm('Drop your changes to this map?')) return; M.files = { ...M.orig }; for (const k of Object.keys(M.files)) if (M.orig[k] === '') { delete M.files[k]; delete M.orig[k]; } M.add = {}; M.resolved.clear(); render(); };
$('mpUndo').onclick = async () => { if (!M.edits || !M.edits.length || !confirm('Put the map back the way it was before your last save?')) return;
  const r = await APP.mapUndo(M.edits[0].id).catch(e => ({ error: cleanErr(e) })); if (r.error) { toast(r.error === 'game-running' ? 'Close Farming Simulator 25 first.' : 'Couldn’t undo: ' + r.error); return; }
  toast('Undone.'); const m = M.cur; M.cur = null; M.files = null; open(m); };
$('mpSwapClose').onclick = () => { $('mpSwapDlg').hidden = true; };
document.querySelectorAll('#mpTabs .tab').forEach(t => t.onclick = () => { M.tab = t.dataset.t; render(); });
async function show() { await showList(); if (M.files) render(); }
return { show, dirty };
};
