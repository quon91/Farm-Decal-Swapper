/* Mod library: every mod (on and off) by the game's shop category, what's inside each one, installing new mods
   from Downloads or any folder, and copying mods or a set to another PC or a USB drive. */
'use strict';
window.LibraryInit = ({ $, S, APP, store, toast, tick, cleanErr, gameFile, drawIcon, loadModsFolder, openMod, Active }) => {
const L = { mods: [], det: {}, cat: 'all', q: '', sel: null, saves: [], loaded: false };
const CATS = { tractorss: 'Small tractors', tractorsm: 'Medium tractors', tractorsl: 'Large tractors', trucks: 'Trucks', cars: 'Cars', miscvehicles: 'Other vehicles', trailers: 'Trailers', tippers: 'Tippers',
  lowloaders: 'Low loaders', cartrailers: 'Car trailers', augerwagons: 'Auger wagons', forklifts: 'Forklifts', teleloaders: 'Telehandlers', wheelloaders: 'Wheel loaders', skidsteers: 'Skid steers', frontloaders: 'Front loaders',
  harvesters: 'Combines', cutters: 'Headers', forageharvesters: 'Forage harvesters', plows: 'Plows', cultivators: 'Cultivators', discharrows: 'Disc harrows', seeders: 'Seeders', planters: 'Planters', sprayers: 'Sprayers',
  fertilizerspreaders: 'Spreaders', mowers: 'Mowers', balers: 'Balers', baleloaders: 'Bale loaders', placeablemisc: 'Placeables: other', sheds: 'Sheds', silos: 'Silos', animalpens: 'Animal pens', productionpoints: 'Production points',
  sellingpoints: 'Sell points', decoration: 'Decoration', farmhouses: 'Farmhouses', misc: 'Misc', weights: 'Weights', pallets: 'Pallets', tools: 'Tools', wood: 'Forestry', forestry: 'Forestry', winches: 'Winches' };
const catName = c => CATS[String(c).toLowerCase()] || String(c).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, x => x.toUpperCase());
const keyOf = m => String(m.name).replace(/\.zip$/i, '').toLowerCase();
function groupOf(m) {
  const d = L.det[m.path]; if (!d) return 'Reading…'; if (d.isMap) return 'Maps'; if (!d.items.length) return d.scripts ? 'Scripts and gameplay' : 'Other';
  const c = {}; for (const it of d.items) if (it.category) c[it.category] = (c[it.category] || 0) + 1;
  const top = Object.entries(c).sort((a, b) => b[1] - a[1])[0]; return top ? catName(top[0]) : 'Other';
}

async function load(force) {
  const off = await APP.listModsOff().catch(() => []);
  L.mods = (S.mods || []).map(m => ({ ...m, isOn: true })).concat(off.map(m => ({ ...m, isOn: false })));
  L.saves = await APP.savegames(S.modsDir).catch(() => []);
  const need = L.mods.filter(m => force || !L.det[m.path]).map(m => m.path);
  if (need.length) {
    $('lbProgress').hidden = false; $('lbProgress').textContent = `Reading what’s inside ${need.length} mods… (only the first time; it’s remembered after)`;
    const stop = APP.onProgress(p => { if (p.what === 'details') $('lbProgress').textContent = `Reading what’s inside your mods… ${p.done} of ${p.total}`; });
    try { Object.assign(L.det, await APP.modDetailsMany(need)); } finally { stop(); $('lbProgress').hidden = true; }
  }
  L.loaded = true;
}
function usedBy(m) { const k = keyOf(m); return L.saves.filter(s => s.uses.some(u => u.name.toLowerCase() === k)); }
function render() {
  if (!L.loaded) return;
  const q = L.q.toLowerCase(), groups = new Map();
  for (const m of L.mods) { const g = groupOf(m); groups.set(g, (groups.get(g) || 0) + 1); }
  const chips = $('lbCats'); chips.innerHTML = '';
  const chip = (k, label, n) => { const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-pressed', L.cat === k); b.innerHTML = '<span></span> <span></span>'; b.firstChild.textContent = label; b.lastChild.textContent = n; b.onclick = () => { L.cat = k; render(); }; chips.appendChild(b); };
  chip('all', 'All', L.mods.length); for (const [g, n] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) chip(g, g, n);
  const list = L.mods.filter(m => (L.cat === 'all' || groupOf(m) === L.cat) && (!q || ((m.title || '') + ' ' + m.name + ' ' + (L.det[m.path] ? L.det[m.path].items.map(i => i.name + ' ' + i.brand).join(' ') : '')).toLowerCase().includes(q)))
    .sort((a, b) => (a.title || a.name).localeCompare(b.title || b.name));
  const grid = $('lbGrid'); grid.innerHTML = '';
  for (const m of list) {
    const d = L.det[m.path], b = document.createElement('button'); b.type = 'button'; b.className = 'modcard' + (L.sel === m.path ? ' on' : '') + (m.isOn ? '' : ' offcard');
    b.innerHTML = '<canvas width="64" height="64" class="checker"></canvas><div style="min-width:0"><div class="t"></div><div class="f"></div><div class="m"></div></div>';
    b.querySelector('.t').textContent = m.title || m.name; b.querySelector('.f').textContent = m.name;
    b.querySelector('.m').textContent = [m.isOn ? '' : 'off', d && d.items.length ? `${d.items.length} item${d.items.length === 1 ? '' : 's'}` : '', m.size ? (m.size / 1e6).toFixed(m.size > 1e7 ? 0 : 1) + ' MB' : ''].filter(Boolean).join(' · ');
    if (m.icon) drawIcon(b.querySelector('canvas'), m.icon);
    b.onclick = () => { L.sel = m.path; render(); details(m); }; grid.appendChild(b);
  }
  if (!list.length) grid.innerHTML = '<div class="empty">No mods match.</div>';
  $('lbCount').textContent = `${list.length} of ${L.mods.length} mods`;
}
async function details(m) {
  const p = $('lbDetail'), d = L.det[m.path] || { items: [] }; p.hidden = false; p.innerHTML = '';
  const h = document.createElement('div'); h.className = 'row-between';
  h.innerHTML = '<div><h2></h2><p class="mono muted"></p></div><button type="button" class="btn small">Close</button>';
  h.querySelector('h2').textContent = m.title || m.name; h.querySelector('p').textContent = m.path; h.querySelector('button').onclick = () => { p.hidden = true; L.sel = null; render(); };
  p.appendChild(h);
  const facts = document.createElement('div'); facts.className = 'badges';
  const add = (t, c) => { const s = document.createElement('span'); s.className = 'mb ' + (c || ''); s.textContent = t; facts.appendChild(s); };
  add(m.isOn ? 'on' : 'turned off', m.isOn ? 'b-mine' : ''); if (m.version) add('version ' + m.version); if (m.size) add((m.size / 1e6).toFixed(1) + ' MB'); if (d.files) add(d.files + ' files'); if (d.isMap) add('map', 'b-orig'); if (d.scripts) add('has scripts');
  for (const s of usedBy(m)) add(`Savegame ${s.n}` + (s.name ? ' · ' + s.name : ''), 'b-orig');
  if (m.deps && m.deps.length) add('needs ' + m.deps.join(', '));
  p.appendChild(facts);
  const acts = document.createElement('div'); acts.className = 'row-wrap';
  if (m.isOn && openMod) { const o = document.createElement('button'); o.type = 'button'; o.className = 'btn small primary'; o.textContent = 'Open to edit'; o.onclick = () => openMod(m); acts.appendChild(o); }
  const t = document.createElement('button'); t.type = 'button'; t.className = 'btn small'; t.textContent = m.isOn ? 'Turn off…' : 'Turn on…'; t.onclick = () => { document.querySelector('.nav[data-view="active"]').click(); const s = $('actSearch'); if (s) { s.value = m.name.replace(/\.zip$/i, ''); s.dispatchEvent(new Event('input')); } }; acts.appendChild(t);
  p.appendChild(acts);
  if (!d.items.length) { const e = document.createElement('p'); e.className = 'muted'; e.textContent = d.isMap ? 'A map. Open it on the Maps page to change it.' : d.scripts ? 'No shop items: it changes how the game plays (a script mod).' : 'No shop items found in it.'; p.appendChild(e); return; }
  const g = document.createElement('div'); g.className = 'lbitems'; p.appendChild(g);
  for (const it of d.items) {
    const c = document.createElement('div'); c.className = 'lbitem'; c.innerHTML = '<canvas width="128" height="128" class="checker"></canvas><b></b><span class="muted"></span>';
    c.querySelector('b').textContent = it.missing ? it.xml + ' (missing!)' : (it.brand && it.brand !== 'NONE' ? it.brand.replace(/_/g, ' ') + ' ' : '') + (it.name && !it.name.startsWith('$') ? it.name : it.xml.split('/').pop().replace(/\.xml$/i, ''));
    c.querySelector('.muted').textContent = [it.category ? catName(it.category) : '', it.price ? '$' + it.price.toLocaleString('en-US') : ''].filter(Boolean).join(' · ');
    g.appendChild(c);
    if (it.image) shopImage(m, it.image).then(b => { if (b) drawIcon(c.querySelector('canvas'), b); });
  }
}
async function shopImage(m, ref) {
  const r = ref.replace(/\.png$/i, '.dds');
  if (/^\$data\//i.test(r)) return gameFile(r.slice(6));
  const got = await APP.modFiles({ path: m.path, rels: [r] }).catch(() => null); return got && Object.values(got)[0];
}

/* ---------- install ---------- */
const I = { list: [] };
async function installScan(opts) {
  $('insDlg').hidden = false; $('insList').innerHTML = '<div class="status"><span class="spin"></span><span>Looking at the zips…</span></div>'; $('insGo').disabled = true;
  const r = await APP.installScan({ ...opts, modsDir: S.modsDir }).catch(e => ({ error: cleanErr(e) }));
  if (r.error) { $('insList').textContent = r.error; return; }
  I.list = r.list.filter(x => x.kind !== 'not-a-mod' || opts.files); const box = $('insList'); box.innerHTML = '';
  $('insWhat').textContent = I.list.length ? `${I.list.length} zip${I.list.length === 1 ? '' : 's'} found in ${opts.dir || 'the files you picked'}.` : `No mod zips in ${opts.dir}.`;
  for (const x of I.list) {
    const row = document.createElement('label'), cb = document.createElement('input'); row.className = 'fixrow'; cb.type = 'checkbox';
    const ok = ['mod', 'pack', 'folder'].includes(x.kind), newer = x.installed && x.version && x.installedVersion && x.version !== x.installedVersion;
    cb.checked = ok && (!x.installed || newer) && !x.same; cb.disabled = !ok; x.cb = cb;
    const w = document.createElement('div'), t = document.createElement('b'), m = document.createElement('span'); m.className = 'muted';
    t.textContent = (x.title || x.name) + (x.modName && x.kind === 'mod' ? `  →  ${x.modName}.zip` : '');
    m.textContent = x.kind === 'broken' ? 'Can’t be read: the download may be broken. ' + (x.error || '') : x.kind === 'not-a-mod' ? 'Not an FS25 mod.'
      : x.kind === 'pack' ? `A zip of ${x.inner.length} mod zips: each is installed on its own.` : x.kind === 'folder' ? `The mod is inside a folder in this zip; it’s repacked so the game can read it, as ${x.modName}.zip.`
      : x.installed ? (x.same ? 'Already installed (same file).' : newer ? `Update: you have ${x.installedVersion}, this is ${x.version}. The old one goes to Backups.` : `Already installed (version ${x.installedVersion || '?'}${x.off ? ', turned off' : ''}). Tick to replace it; the old one goes to Backups.`)
      : (x.renamed ? `Renamed so the game accepts it (no spaces or brackets). ` : '') + (x.isMap ? 'A map. ' : '') + (x.version ? 'Version ' + x.version + '.' : '');
    w.append(t, m); row.append(cb, w); box.appendChild(row); cb.onchange = () => { $('insGo').disabled = !I.list.some(y => y.cb.checked); };
  }
  $('insGo').disabled = !I.list.some(y => y.cb && y.cb.checked);
}
$('insGo').onclick = async () => {
  const items = I.list.filter(x => x.cb && x.cb.checked).map(x => ({ file: x.file, name: x.name, kind: x.kind, modName: x.modName, folder: x.folder, inner: x.inner, replace: !!x.installed }));
  $('insGo').disabled = true; $('insGo').textContent = 'Installing…'; await tick();
  try {
    const r = await APP.installMods({ items, modsDir: S.modsDir });
    if (r.error === 'game-running') { toast('Close Farming Simulator 25 first.'); return; }
    toast(`Installed ${r.done.length} mod${r.done.length === 1 ? '' : 's'}${r.done.length ? ': ' + r.done.slice(0, 6).join(', ') + (r.done.length > 6 ? '…' : '') : ''}.` + (r.skipped.length ? ` Skipped: ${r.skipped.map(s => `${s.name} (${s.why})`).join(', ')}.` : ''), 9000);
    $('insDlg').hidden = true; await loadModsFolder(); await load(); render();
  } catch (e) { toast('Couldn’t install: ' + cleanErr(e)); }
  finally { $('insGo').textContent = 'Install the ticked mods'; }
};
$('insClose').onclick = () => { $('insDlg').hidden = true; };
$('lbInstall').onclick = async () => installScan({ dir: await APP.downloadsDir() });
$('lbInstallPick').onclick = async () => { const files = await APP.pickFiles({ title: 'Pick mod zips to install', filters: [{ name: 'Mod zips', extensions: ['zip'] }] }); if (files.length) installScan({ files }); };
$('lbInstallFolder').onclick = async () => { const d = await APP.pickFolder('', 'Pick a folder with mod zips (a USB drive, another download folder…)'); if (d) installScan({ dir: d }); };

/* ---------- copy to another PC ---------- */
function sets() { try { return JSON.parse(store.get('modSets') || '{}') || {}; } catch (e) { return {}; } }
$('lbCopy').onclick = () => {
  const sel = $('cpWhat'); sel.innerHTML = '';
  const opt = (v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); };
  opt('on', `The mods that are on now (${(S.mods || []).length})`); for (const n of Object.keys(sets())) opt('set:' + n, `The set “${n}” (${sets()[n].length})`);
  if (L.sel) { const m = L.mods.find(x => x.path === L.sel); if (m) opt('one', 'Only ' + (m.title || m.name)); }
  opt('all', `Every mod, on and off (${L.mods.length})`);
  $('cpTo').textContent = store.get('copyTo') || 'No folder picked yet'; $('cpGo').disabled = !store.get('copyTo'); $('cpProg').textContent = ''; $('cpDlg').hidden = false;
};
$('cpPick').onclick = async () => { const d = await APP.pickFolder(store.get('copyTo') || '', 'Pick where to copy the mods (a USB drive, or the other PC’s mods folder on your network)'); if (d) { store.set('copyTo', d); $('cpTo').textContent = d; $('cpGo').disabled = false; } };
$('cpClose').onclick = () => { $('cpDlg').hidden = true; };
$('cpGo').onclick = async () => {
  const v = $('cpWhat').value, to = store.get('copyTo'); let names, setName = null, set = null;
  if (v === 'on') names = (S.mods || []).map(m => m.name);
  else if (v === 'all') names = L.mods.map(m => m.name);
  else if (v === 'one') names = [L.mods.find(x => x.path === L.sel).name];
  else { setName = v.slice(4); set = sets()[setName]; names = L.mods.filter(m => set.includes(keyOf(m))).map(m => m.name); }
  if (!setName && v !== 'one') { setName = v === 'on' ? 'Copied ' + new Date().toISOString().slice(0, 10) : null; set = names.map(n => n.replace(/\.zip$/i, '')); }
  $('cpGo').disabled = true; const stop = APP.onProgress(p => { if (p.what === 'copy') $('cpProg').textContent = `Copying ${p.done} of ${p.total}: ${p.name}`; });
  try {
    const r = await APP.copyMods({ names, modsDir: S.modsDir, to, setName, set });
    if (r.error) { toast(r.error); return; }
    $('cpProg').textContent = `Done: ${r.done.length} copied, ${r.same.length} were already there` + (r.missing.length ? `, ${r.missing.length} not found` : '') + '.';
    toast(`Copied ${r.done.length} mod${r.done.length === 1 ? '' : 's'} to ${to}. On the other PC, use Install → From a folder and pick that folder.`, 9000);
  } catch (e) { toast('Couldn’t copy: ' + cleanErr(e)); }
  finally { stop(); $('cpGo').disabled = false; }
};

$('lbSearch').addEventListener('input', e => { L.q = e.target.value; render(); });
$('lbRefresh').onclick = async () => { await load(true); render(); };
async function show() { if (!APP || !APP.modDetailsMany) return; if (!S.mods) await loadModsFolder(); await load(); render(); }
return { show };
};
