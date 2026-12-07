/* Savegame editor: money and loan, land, time and weather, and vehicles (repair, clean, refuel, move, delete).
   Changes stay in memory until Save; the files are backed up first and the game must be closed. */
'use strict';
window.SavegameInit = ({ $, S, APP, store, toast, tick, cleanErr, gameFile, drawIcon }) => {
const G = { list: [], id: null, files: null, orig: null, sel: new Set(), names: new Map(), caps: new Map(), loading: false };
const FUELS = /^(DIESEL|DEF|ELECTRICCHARGE|METHANE|AIR)$/i;
const fmtMoney = n => (Math.round(+n) || 0).toLocaleString('en-US');
const doc = f => XEd.doc(G.files[f] || '');
const put = (f, d) => { if (d.changed()) G.files[f] = d.text(); };
const dirty = () => G.files && Object.keys(G.files).some(f => G.files[f] !== G.orig[f]);
const prettyFile = f => { const p = f.replace(/\\/g, '/').replace(/^\$moddir\$[^/]+\//, '').split('/'), b = p.pop().replace(/\.xml$/i, ''), dir = p.slice(-2); return (dir[0] && dir[0] !== b && !/^data$/i.test(dir[0]) ? dir[0] + ' ' : '') + b.replace(/([a-z])([A-Z])/g, '$1 $2'); };

async function vehicleXml(filename) { // the vehicle's own XML, from the game or from its mod
  const f = filename.replace(/\\/g, '/');
  try {
    if (/^\$?data\//i.test(f)) { const u8 = await gameFile(f.replace(/^\$?data\//i, '')); return u8 ? new TextDecoder().decode(u8) : null; }
    const m = f.match(/^\$moddir\$([^/]+)\/(.+)$/) || f.match(/[\\/]mods[\\/]([^/\\]+)[\\/](.+)$/i);
    if (m && APP.modFiles) { const r = await APP.modFiles({ modsDir: S.modsDir, mod: m[1], rels: [m[2]] }); const b = r && Object.values(r)[0]; return b ? new TextDecoder().decode(b) : null; }
  } catch (e) {}
  return null;
}
async function nameOf(filename) {
  if (G.names.has(filename)) return G.names.get(filename);
  const p = (async () => {
    const t = await vehicleXml(filename); let name = '', brand = '';
    if (t) { const sd = (t.match(/<storeData>[\s\S]*?<\/storeData>/) || [''])[0]; name = ((sd.match(/<name>\s*(?:<!\[CDATA\[)?([^<\]]*)/) || [])[1] || '').trim(); brand = ((sd.match(/<brand>\s*([^<]*)/) || [])[1] || '').trim();
      if (!name) name = ((sd.match(/<name>\s*<en>\s*([^<]+)/) || [])[1] || '').trim(); }
    if (!name || name.startsWith('$')) name = prettyFile(filename);
    return { name: (brand && !name.toUpperCase().startsWith(brand.toUpperCase()) ? brand.replace(/_/g, ' ') + ' ' : '') + name, text: t };
  })();
  G.names.set(filename, p); return p;
}
/** How much each fill unit holds, from the vehicle's XML and the fill unit setup it was bought with. */
async function capacities(veh) {
  const fn = veh.filename; const v = await nameOf(fn); if (!v.text) return null;
  const d = XEd.doc(v.text), cfgId = +(veh.config.fillUnit || 1);
  const cfgs = d.all(/fillUnitConfigurations\/fillUnitConfiguration$/);
  const holder = cfgs.length ? cfgs[Math.min(cfgId, cfgs.length) - 1] : d.first(/(^|\/)fillUnit\/fillUnits$/) ? d.first(/(^|\/)fillUnit\/fillUnits$/).parent : null;
  if (!holder) return null;
  const units = d.all(/fillUnits\/fillUnit$/).filter(u => { for (let p = u.parent; p; p = p.parent) if (p === holder) return true; return false; });
  return units.map(u => +d.attr(u, 'capacity') || 0);
}
function vehicles() {
  const d = doc('vehicles.xml'); if (!d.root) return [];
  return d.kids(d.root, 'vehicle').map((el, i) => {
    const conf = {}; for (const c of d.kids(el, 'configuration')) if (d.attr(c, 'isActive') !== 'false') conf[d.attr(c, 'name')] = d.attr(c, 'id');
    const wear = d.kids(el, 'wearable')[0], wash = d.kids(el, 'washable')[0], fu = d.kids(el, 'fillUnit')[0];
    const dirt = wash ? d.kids(wash, 'dirtNode').map(n => +d.attr(n, 'amount') || 0) : [];
    const comp = d.kids(el, 'component')[0], pos = comp ? (d.attr(comp, 'position') || '').split(/\s+/).map(Number) : null;
    const units = fu ? d.kids(fu, 'unit').map(u => ({ index: +d.attr(u, 'index'), type: d.attr(u, 'fillType'), level: +d.attr(u, 'fillLevel') || 0 })) : [];
    const att = d.kids(d.kids(el, 'attacherJoints')[0], 'attachedImplement').map(a => d.attr(a, 'attachedVehicleUniqueId'));
    return { i, uid: d.attr(el, 'uniqueId') || 'v' + i, filename: d.attr(el, 'filename') || '', farmId: d.attr(el, 'farmId') || '0', state: d.attr(el, 'propertyState') || '', damage: wear ? +d.attr(wear, 'damage') || 0 : null,
      paint: wear && d.kids(wear, 'wearNode')[0] ? +d.attr(d.kids(wear, 'wearNode')[0], 'amount') || 0 : null, dirt: dirt.length ? Math.max(...dirt) : null, units, pos, attached: att, config: conf };
  });
}
const farms = () => { const d = doc('farms.xml'); return d.root ? d.kids(d.root, 'farm').map(f => ({ id: d.attr(f, 'farmId'), name: d.attr(f, 'name') || 'Farm ' + d.attr(f, 'farmId'), money: +d.attr(f, 'money') || 0, loan: +d.attr(f, 'loan') || 0 })) : []; };

/* ---------- edits (in memory) ---------- */
function editVehicles(uids, fn) { const d = doc('vehicles.xml'); for (const el of d.kids(d.root, 'vehicle')) if (uids.has(d.attr(el, 'uniqueId') || '')) fn(d, el); put('vehicles.xml', d); }
const act = {
  repair(uids) { editVehicles(uids, (d, el) => { const w = d.kids(el, 'wearable')[0]; if (!w) return; d.setAttr(w, 'damage', '0.000000'); for (const n of d.kids(w, 'wearNode')) d.setAttr(n, 'amount', '0.000000'); }); },
  clean(uids) { editVehicles(uids, (d, el) => { const w = d.kids(el, 'washable')[0]; if (!w) return; for (const n of d.kids(w, 'dirtNode')) { d.setAttr(n, 'amount', '0.000000'); if (n.attrs.has('wetness')) d.setAttr(n, 'wetness', '0.000000'); } }); },
  async refuel(uids) {
    const list = vehicles().filter(v => uids.has(v.uid)), caps = new Map(), miss = [];
    for (const v of list) { const c = await capacities(v).catch(() => null); if (c) caps.set(v.uid, c); else if (v.units.some(u => FUELS.test(u.type))) miss.push((await nameOf(v.filename)).name); }
    editVehicles(uids, (d, el) => { const c = caps.get(d.attr(el, 'uniqueId')); if (!c) return; const fu = d.kids(el, 'fillUnit')[0];
      for (const u of d.kids(fu, 'unit')) { const i = +d.attr(u, 'index'), cap = c[i - 1]; if (FUELS.test(d.attr(u, 'fillType') || '') && cap > 0) d.setAttr(u, 'fillLevel', cap.toFixed(6)); } });
    if (miss.length) toast(`Couldn’t find the tank size for ${miss.join(', ')}, so ${miss.length === 1 ? 'it was' : 'they were'} left as ${miss.length === 1 ? 'it is' : 'they are'}.`, 7000);
  },
  remove(uids) {
    const d = doc('vehicles.xml');
    for (const el of d.kids(d.root, 'vehicle')) {
      if (uids.has(d.attr(el, 'uniqueId') || '')) { d.remove(el); continue; }
      for (const a of d.kids(d.kids(el, 'attacherJoints')[0], 'attachedImplement')) if (uids.has(d.attr(a, 'attachedVehicleUniqueId'))) d.remove(a);
    }
    put('vehicles.xml', d);
    if (G.files['players.xml']) { const p = doc('players.xml'); for (const s of p.all(/player\/spawn$/)) if (uids.has(p.attr(s, 'vehicleUniqueId'))) p.remove(s); put('players.xml', p); }
  },
  moveNextTo(uids, target) {
    const all = vehicles(), t = all.find(v => v.uid === target); if (!t || !t.pos) return;
    const group = new Set(uids); let grew = true; // what's hitched to them comes along
    while (grew) { grew = false; for (const v of all) if (group.has(v.uid)) for (const a of v.attached) if (a && !group.has(a)) { group.add(a); grew = true; } }
    let k = 0; const roots = all.filter(v => uids.has(v.uid) && v.pos), delta = new Map();
    for (const r of roots) { k++; const dx = t.pos[0] + 7 * k - r.pos[0], dy = t.pos[1] + 0.3 - r.pos[1], dz = t.pos[2] - r.pos[2]; delta.set(r.uid, [dx, dy, dz]);
      const stack = [...r.attached]; while (stack.length) { const a = stack.pop(); if (!a || delta.has(a)) continue; delta.set(a, [dx, dy, dz]); const av = all.find(v => v.uid === a); if (av) stack.push(...av.attached); } }
    editVehicles(new Set(delta.keys()), (d, el) => { const dd = delta.get(d.attr(el, 'uniqueId'));
      for (const c of d.kids(el, 'component')) { const p = (d.attr(c, 'position') || '').split(/\s+/).map(Number); if (p.length === 3) d.setAttr(c, 'position', p.map((x, j) => (x + dd[j]).toFixed(3)).join(' ')); } });
  },
};
function setMoney(farmId, money, loan) {
  const d = doc('farms.xml'); for (const f of d.kids(d.root, 'farm')) if (d.attr(f, 'farmId') === farmId) { if (money != null) d.setAttr(f, 'money', (+money).toFixed(6)); if (loan != null) d.setAttr(f, 'loan', (+loan).toFixed(6)); } put('farms.xml', d);
  if (farmId === '1' && money != null) { const c = doc('careerSavegame.xml'), m = c.first('careerSavegame/statistics/money'); if (m) { c.setValue(m, String(Math.round(+money))); put('careerSavegame.xml', c); } }
}
function setLand(ids, farmId) { const d = doc('farmland.xml'); for (const f of d.kids(d.root, 'farmland')) if (ids.has(d.attr(f, 'id'))) d.setAttr(f, 'farmId', farmId); put('farmland.xml', d); }
function setTime(day, minutes) {
  const d = doc('environment.xml'); const dt = d.first('environment/dayTime'), cd = d.first('environment/currentDay'), md = d.first('environment/currentMonotonicDay');
  if (minutes != null && dt) d.setValue(dt, (+minutes).toFixed(6));
  if (day != null && cd) { const was = +d.value(cd); d.setValue(cd, String(day)); if (md) d.setValue(md, String(Math.max(+day, +d.value(md) - was + +day))); }
  put('environment.xml', d);
}
function clearWeather() {
  const d = doc('environment.xml');
  for (const w of d.all(/weather\/forecast\/instance$/)) { if (d.attr(w, 'typeName') === 'SUN') continue; if (w.self) { d.setAttr(w, 'typeName', 'SUN'); d.setAttr(w, 'variationIndex', '1'); } else d.replaceEl(w, `<instance typeName="SUN" season="${d.attr(w, 'season')}" variationIndex="1" startDay="${d.attr(w, 'startDay')}" startDayTime="${d.attr(w, 'startDayTime')}" duration="${d.attr(w, 'duration')}"/>`); }
  const snow = d.first('weather/snow'); if (snow) d.setAttr(snow, 'height', '0.000000');
  put('environment.xml', d);
}

/* ---------- screen ---------- */
async function showList() {
  G.list = await APP.savegames(S.modsDir).catch(() => []);
  const box = $('sgList'); box.innerHTML = '';
  if (!G.list.length) { box.innerHTML = '<div class="empty">No savegames found next to your mods folder.</div>'; return; }
  for (const s of G.list) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'sgcard' + (s.id === G.id ? ' on' : '');
    b.innerHTML = '<b></b><span class="muted"></span><span class="mono"></span>';
    b.querySelector('b').textContent = `Savegame ${s.n}` + (s.name ? ` · ${s.name}` : '');
    b.querySelector('.muted').textContent = [s.map, s.saved ? 'saved ' + s.saved : ''].filter(Boolean).join(' · ');
    b.querySelector('.mono').textContent = '$' + fmtMoney(s.money);
    b.onclick = () => open(s.id); box.appendChild(b);
  }
}
async function open(id) {
  if (dirty() && !confirm('You have changes to this savegame that aren’t saved. Drop them?')) return;
  G.id = id; G.sel.clear(); $('sgEdit').hidden = false; $('sgBody').innerHTML = '<div class="status"><span class="spin"></span><span>Reading the savegame…</span></div>';
  try { const r = await APP.saveRead({ modsDir: S.modsDir, id }); G.files = { ...r.files }; G.orig = { ...r.files }; G.dir = r.dir; } catch (e) { $('sgBody').textContent = 'Couldn’t read it: ' + cleanErr(e); return; }
  showList(); render();
}
function section(title, sub) { const s = document.createElement('section'); s.className = 'sgsec'; s.innerHTML = '<h2></h2><p class="muted hint"></p>'; s.querySelector('h2').textContent = title; s.querySelector('p').textContent = sub || ''; return s; }
function num(label, value, on, opts = {}) {
  const l = document.createElement('label'); l.className = 'sgfield'; l.innerHTML = '<span></span><input type="text" inputmode="decimal" autocomplete="off">';
  l.querySelector('span').textContent = label; const i = l.querySelector('input'); i.value = value; if (opts.width) i.style.width = opts.width;
  i.onchange = () => { const v = i.value.replace(/[,$\s]/g, ''); if (opts.time ? !/^\d{1,2}:\d{2}$/.test(i.value.trim()) : !/^-?\d+(\.\d+)?$/.test(v)) { i.classList.add('bad'); toast(opts.time ? 'Type a time like 06:30.' : 'Type a number.'); return; } i.classList.remove('bad'); on(opts.time ? i.value.trim() : v); render(); };
  return l;
}
function render() {
  const body = $('sgBody'); body.innerHTML = ''; if (!G.files) return;
  const s = G.list.find(x => x.id === G.id) || { n: '?' };
  $('sgTitle').textContent = `Savegame ${s.n}` + (s.name ? ` · ${s.name}` : ''); $('sgSub').textContent = [s.map, G.dir].filter(Boolean).join(' · ');
  $('sgSave').disabled = !dirty(); $('sgDiscard').disabled = !dirty();
  $('sgChanged').textContent = dirty() ? 'Changed: ' + Object.keys(G.files).filter(f => G.files[f] !== G.orig[f]).join(', ') : 'No changes yet';

  // money
  const m = section('Money', 'Each farm’s bank balance and loan.'), row = document.createElement('div'); row.className = 'sgrow';
  for (const f of farms()) { const g = document.createElement('div'); g.className = 'sgfarm'; const h = document.createElement('b'); h.textContent = f.name; g.append(h, num('Money', fmtMoney(f.money), v => setMoney(f.id, v, null)), num('Loan', fmtMoney(f.loan), v => setMoney(f.id, null, v))); row.appendChild(g); }
  m.appendChild(row); body.appendChild(m);

  // time and weather
  const env = doc('environment.xml'); if (env.root) {
    const t = section('Time and weather', 'Day number and time of day. Clearing the weather turns every rain, snow and hail coming up into sunshine.'), r = document.createElement('div'); r.className = 'sgrow';
    const mins = +env.value(env.first('environment/dayTime')) || 0, hh = String(Math.floor(mins / 60) % 24).padStart(2, '0'), mm = String(Math.floor(mins % 60)).padStart(2, '0');
    r.append(num('Day', env.value(env.first('environment/currentDay')), v => setTime(Math.max(1, Math.round(+v)), null), { width: '5em' }),
      num('Time', `${hh}:${mm}`, v => { const [h, mi] = v.split(':').map(Number); setTime(null, (h % 24) * 60 + Math.min(59, mi)); }, { time: true, width: '5em' }));
    const bad = env.all(/weather\/forecast\/instance$/).filter(w => env.attr(w, 'typeName') !== 'SUN').length;
    const cw = document.createElement('button'); cw.type = 'button'; cw.className = 'btn small'; cw.textContent = bad ? `Clear the weather ahead (${bad} rain/snow/cloud spells)` : 'The weather ahead is all sunshine'; cw.disabled = !bad; cw.onclick = () => { clearWeather(); render(); };
    r.appendChild(cw); t.appendChild(r); body.appendChild(t);
  }

  // land
  const fl = doc('farmland.xml'); if (fl.root) {
    const lands = fl.kids(fl.root, 'farmland').map(f => ({ id: fl.attr(f, 'id'), farmId: fl.attr(f, 'farmId') || '0' })), fs = farms(), own = lands.filter(l => l.farmId !== '0').length;
    const t = section('Land', `${own} of ${lands.length} farmlands are owned. Changing an owner here is free: no money changes hands.`);
    const tools = document.createElement('div'); tools.className = 'row-wrap';
    const b1 = document.createElement('button'), b2 = document.createElement('button'); b1.type = b2.type = 'button'; b1.className = b2.className = 'btn small';
    b1.textContent = `Give all land to ${fs[0] ? fs[0].name : 'farm 1'}`; b2.textContent = 'Sell all land back (nobody owns it)';
    b1.onclick = () => { setLand(new Set(lands.map(l => l.id)), fs[0] ? fs[0].id : '1'); render(); }; b2.onclick = () => { setLand(new Set(lands.map(l => l.id)), '0'); render(); };
    tools.append(b1, b2); t.appendChild(tools);
    const grid = document.createElement('div'); grid.className = 'sgland';
    for (const l of lands) { const c = document.createElement('label'); c.className = 'sgland1' + (l.farmId !== '0' ? ' own' : ''); c.innerHTML = '<span></span><select></select>';
      c.querySelector('span').textContent = '#' + l.id; const sel = c.querySelector('select');
      for (const o of [{ id: '0', name: 'Nobody' }, ...fs]) { const op = document.createElement('option'); op.value = o.id; op.textContent = o.name; sel.appendChild(op); }
      sel.value = l.farmId; sel.onchange = () => { setLand(new Set([l.id]), sel.value); render(); }; grid.appendChild(c); }
    t.appendChild(grid); body.appendChild(t);
  }

  // vehicles
  const vs = vehicles(), t = section('Vehicles', `${vs.length} vehicles and tools. Tick some, then pick what to do with them.`);
  const bar = document.createElement('div'); bar.className = 'row-wrap sgvbar';
  const mk = (txt, fn, cls) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn small ' + (cls || ''); b.textContent = txt; b.disabled = !G.sel.size; b.onclick = async () => { b.disabled = true; await fn(new Set(G.sel)); render(); }; return b; };
  const moveSel = document.createElement('select'); moveSel.innerHTML = '<option value="">Move next to…</option>'; moveSel.disabled = !G.sel.size;
  bar.append(mk('Repair', u => act.repair(u)), mk('Clean', u => act.clean(u)), mk('Refuel', u => act.refuel(u)), moveSel, mk('Delete', u => { if (confirm(`Delete ${u.size} vehicle${u.size === 1 ? '' : 's'} from this savegame? You get no money back.`)) { act.remove(u); G.sel.clear(); } }, 'danger'));
  const all = document.createElement('label'); all.className = 'check'; all.innerHTML = '<input type="checkbox"> <span>Tick all</span>'; const ab = all.querySelector('input'); ab.checked = vs.length && G.sel.size === vs.length;
  ab.onchange = () => { G.sel = ab.checked ? new Set(vs.map(v => v.uid)) : new Set(); render(); }; bar.prepend(all);
  moveSel.onchange = () => { if (!moveSel.value) return; act.moveNextTo(new Set(G.sel), moveSel.value); toast('Moved. They’re parked in a row beside it, with anything hitched to them.'); render(); };
  t.appendChild(bar);
  const list = document.createElement('div'); list.className = 'sgveh';
  for (const v of vs) {
    const r = document.createElement('label'); r.className = 'sgv' + (G.sel.has(v.uid) ? ' on' : ''); r.innerHTML = '<input type="checkbox"><div class="what"><b></b><span class="mono muted"></span><div class="badges"></div></div>';
    const cb = r.querySelector('input'); cb.checked = G.sel.has(v.uid); cb.onchange = () => { if (cb.checked) G.sel.add(v.uid); else G.sel.delete(v.uid); render(); };
    const h = r.querySelector('b'); h.textContent = prettyFile(v.filename); nameOf(v.filename).then(n => { h.textContent = n.name; const o = moveSel.querySelector(`option[value="${CSS.escape(v.uid)}"]`); if (o) o.textContent = 'Move next to ' + n.name; });
    r.querySelector('.mono').textContent = v.filename;
    const b = r.querySelector('.badges'), add = (txt, cls) => { const s2 = document.createElement('span'); s2.className = 'mb ' + (cls || ''); s2.textContent = txt; b.appendChild(s2); };
    if (v.state && v.state !== 'OWNED') add(v.state.toLowerCase().replace(/_/g, ' '));
    if (v.damage != null) add(`damage ${Math.round(v.damage * 100)}%`, v.damage > 0.2 ? 'b-edited' : '');
    if (v.paint != null && v.paint > 0.05) add(`paint wear ${Math.round(v.paint * 100)}%`);
    if (v.dirt != null) add(`dirt ${Math.round(v.dirt * 100)}%`, v.dirt > 0.3 ? 'b-edited' : '');
    for (const u of v.units.filter(u => FUELS.test(u.type || ''))) add(`${u.type.toLowerCase()} ${Math.round(u.level)} l`);
    if (v.attached.length) add(`${v.attached.length} hitched`);
    list.appendChild(r);
    const o = document.createElement('option'); o.value = v.uid; o.textContent = 'Move next to ' + prettyFile(v.filename); if (!G.sel.has(v.uid)) moveSel.appendChild(o);
  }
  t.appendChild(list); body.appendChild(t);
}
async function save() {
  const files = {}; for (const f of Object.keys(G.files)) if (G.files[f] !== G.orig[f]) files[f] = G.files[f]; if (!Object.keys(files).length) return;
  $('sgSave').disabled = true; $('sgSave').textContent = 'Saving…'; await tick();
  try {
    const r = await APP.saveWrite({ modsDir: S.modsDir, id: G.id, files });
    if (r.error === 'game-running') { toast('Close Farming Simulator 25 first: it rewrites the savegame when it saves.'); return; }
    G.orig = { ...G.files }; toast(`Saved ${r.written.join(', ')}. The old files are in Backups\\Savegames.`, 7000); showList();
  } catch (e) { toast('Couldn’t save: ' + cleanErr(e)); }
  finally { $('sgSave').textContent = 'Save savegame'; render(); }
}
$('sgSave').onclick = save;
$('sgDiscard').onclick = () => { if (confirm('Drop your changes to this savegame?')) { G.files = { ...G.orig }; render(); } };
async function show() { if (!G.names.size) G.names.clear(); await showList(); if (G.id && G.files) render(); }
return { show, dirty };
};
