/* Active mods: turn mods off (moved to Documents\Farm Decal Swapper\Mods turned off, where the game doesn't look) and back on,
   pick just what one savegame uses, and keep named sets of mods. Nothing moves until you click Apply. */
'use strict';
window.ActiveInit = ({ $, S, APP, store, toast, tick, cleanErr, loadModsFolder }) => {
const A = { on: [], off: [], saves: [], want: new Map(), why: new Map(), filter: 'all', q: '', armed: 0, loaded: false };
const key = m => String(m.name || m).replace(/\.zip$/i, '').toLowerCase();
const id = m => (m.isOn ? 'on:' : 'off:') + m.name;
const all = () => A.on.concat(A.off);
const wants = m => A.want.has(id(m)) ? A.want.get(id(m)) : m.isOn;
const saveLabel = s => `Savegame ${s.n}` + (s.name ? ` · ${s.name}` : '') + (s.map ? ` · ${s.map}` : '');
const sets = () => { try { return JSON.parse(store.get('modSets') || '{}') || {}; } catch (e) { return {}; } };
const findKey = k => all().filter(m => key(m) === k);
const usesOf = s => s.uses || s.mods.filter(m => m.required); // the map, and mods whose vehicles or buildings are in the save
function usedBy() { const u = new Map(); for (const s of A.saves) for (const m of usesOf(s)) { const k = m.name.toLowerCase(); if (!u.has(k)) u.set(k, []); u.get(k).push(s); } return u; }

async function load() {
  if (!APP || !APP.listModsOff) return;
  const [off, saves] = await Promise.all([APP.listModsOff().catch(() => []), APP.savegames(S.modsDir).catch(() => [])]);
  A.on = (S.mods || []).map(m => ({ ...m, isOn: true })); A.off = off.map(m => ({ ...m, isOn: false })); A.saves = saves; A.loaded = true;
  for (const k of [...A.want.keys()]) if (!all().some(m => id(m) === k)) A.want.delete(k);
  $('navOffCount').textContent = A.off.length ? `${A.off.length} off` : '';
}
/** Tick a mod on, and the mods it needs with it. */
function turnOn(m, because) {
  if (!wants(m)) { set(m, true); if (because) A.why.set(id(m), `needed by ${because}`); }
  for (const d of m.deps || []) { const found = findKey(d.toLowerCase()); if (found.length && !found.some(wants)) turnOn(found.find(x => x.isOn) || found[0], m.title || key(m)); }
}
function set(m, v) { if (v === m.isOn) { A.want.delete(id(m)); A.why.delete(id(m)); } else A.want.set(id(m), v); A.armed = 0; }
function pick(keys, label) { // exactly these on (plus what they need), the rest off
  const want = new Set(keys.map(k => k.toLowerCase())); A.want.clear(); A.why.clear(); A.armed = 0;
  for (const m of all()) set(m, want.has(key(m)) && (m.isOn || !A.on.some(o => key(o) === key(m))));
  for (const m of all()) if (wants(m)) turnOn(m);
  const missing = [...new Set(keys)].filter(k => !findKey(k.toLowerCase()).length);
  toast(`Ticked ${all().filter(wants).length} mods for ${label}. Nothing moves until you click Apply.` + (missing.length ? ` Not in your mods folder or Mods turned off: ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ` and ${missing.length - 8} more` : ''}.` : ''), 9000);
  render();
}
function changes() { const off = A.on.filter(m => !wants(m)), on = A.off.filter(wants); return { off, on }; }
function warnings() {
  const { off } = changes(), u = usedBy(), per = new Map(), w = [];
  for (const m of off) for (const s of u.get(key(m)) || []) per.set(s, (per.get(s) || 0) + 1);
  if (per.size) w.push(`${[...per].map(([s, n]) => `${saveLabel(s)} uses ${n} of them`).join('; ')}. Don’t load ${per.size === 1 ? 'that save' : 'those saves'} until they’re back on: when the game saves without a mod, what came from it is gone from the save.`);
  const need = [];
  for (const m of all().filter(wants)) for (const d of m.deps || []) { const f = findKey(d.toLowerCase()); if (f.length && !f.some(wants)) need.push(`${m.title || m.name} needs ${d}`); }
  if (need.length) w.push(need.slice(0, 4).join('; ') + (need.length > 4 ? ` and ${need.length - 4} more` : '') + ', which you’re turning off.');
  return w;
}
function render() {
  if (!A.loaded) return; const box = $('actList'), q = A.q.toLowerCase(), u = usedBy();
  const list = all().filter(m => (A.filter === 'all' || (A.filter === 'on' ? wants(m) : A.filter === 'off' ? !wants(m) : wants(m) !== m.isOn))
    && (!q || ((m.title || '') + ' ' + m.name).toLowerCase().includes(q))).sort((a, b) => (a.title || a.name).localeCompare(b.title || b.name));
  const cnt = { all: all().length, on: all().filter(wants).length, off: all().filter(m => !wants(m)).length, chg: all().filter(m => wants(m) !== m.isOn).length };
  $('actFilter').querySelectorAll('button').forEach(b => { b.setAttribute('aria-pressed', b.dataset.f === A.filter); b.querySelector('span').textContent = cnt[b.dataset.f]; });
  const frag = document.createDocumentFragment();
  for (const m of list) {
    const row = document.createElement('label'), cb = document.createElement('input'), w = wants(m), ch = w !== m.isOn;
    row.className = 'actrow' + (ch ? ' changed' : '') + (w ? '' : ' isoff'); cb.type = 'checkbox'; cb.checked = w;
    const t = document.createElement('div'); t.className = 'what';
    const h = document.createElement('b'); h.textContent = m.title || m.name;
    const f = document.createElement('span'); f.className = 'mono muted'; f.textContent = m.name + (m.kind === 'folder' ? ' (folder)' : '');
    t.append(h, f);
    const b = document.createElement('div'); b.className = 'badges';
    const add = (txt, cls) => { const s = document.createElement('span'); s.className = 'mb ' + (cls || ''); s.textContent = txt; b.appendChild(s); };
    if (ch) add(w ? 'turns on' : 'turns off', 'b-edited');
    if (A.why.has(id(m)) && ch) add(A.why.get(id(m)));
    const us = u.get(key(m)); if (us) add(us.length > 2 ? `${us.length} savegames` : us.map(s => 'Savegame ' + s.n).join(', '), 'b-orig');
    if (!m.isOn && A.on.some(o => key(o) === key(m))) add('also in your mods folder');
    t.appendChild(b); row.append(cb, t); frag.appendChild(row);
    cb.onchange = () => { if (cb.checked) turnOn(m); else set(m, false); render(); };
  }
  box.innerHTML = ''; box.appendChild(frag);
  if (!list.length) box.innerHTML = `<div class="empty">${all().length ? 'No mods match.' : 'No mods found in your mods folder.'}</div>`;
  const { off, on } = changes(); $('actBar').hidden = !off.length && !on.length;
  $('actSum').textContent = [on.length ? `${on.length} to turn on` : '', off.length ? `${off.length} to turn off` : ''].filter(Boolean).join(' · ');
  const w = warnings(); $('actWarn').textContent = w.join(' '); $('actApply').textContent = A.armed ? 'Click again to apply' : 'Apply';
}
function fillPresets() {
  const sv = $('actSave'); sv.innerHTML = '';
  if (!A.saves.length) { sv.innerHTML = '<option value="">No savegames found</option>'; $('actSaveGo').disabled = true; }
  else { for (const s of A.saves) { const o = document.createElement('option'); o.value = s.id; o.textContent = `${saveLabel(s)} · uses ${usesOf(s).length} mod${usesOf(s).length === 1 ? '' : 's'}`; sv.appendChild(o); } $('actSaveGo').disabled = false; }
  saveInfo();
  const st = $('actSet'), names = Object.keys(sets()).sort((a, b) => a.localeCompare(b)); st.innerHTML = '';
  if (!names.length) st.innerHTML = '<option value="">No sets yet</option>';
  for (const n of names) { const o = document.createElement('option'); o.value = n; o.textContent = `${n} · ${sets()[n].length} mods`; st.appendChild(o); }
  $('actSetGo').disabled = $('actSetDel').disabled = !names.length;
}
function saveInfo() {
  const s = A.saves.find(x => x.id === $('actSave').value); if (!s) { $('actSaveInfo').textContent = ''; return; }
  const u = usesOf(s), miss = u.filter(m => !findKey(m.name.toLowerCase()).length);
  $('actSaveInfo').textContent = `Ticks the map and the ${u.length - 1 > 0 ? u.length - 1 : 0} mods whose vehicles or buildings are in this save (and what they need), and unticks the rest.` + (miss.length ? ` ${miss.length} of them you don’t have: ${miss.slice(0, 6).map(m => m.name).join(', ')}${miss.length > 6 ? '…' : ''}.` : '');
}
async function apply() {
  const { off, on } = changes(); if (!off.length && !on.length) return;
  if (warnings().length && Date.now() - A.armed > 8000) { A.armed = Date.now(); render(); return; } // read the warning, then click again
  A.armed = 0; $('actApply').disabled = true; $('actApply').textContent = 'Moving…'; await tick();
  try {
    const r = await APP.setModsActive({ dir: S.modsDir, off: off.map(m => m.name), on: on.map(m => m.name) });
    if (r.error === 'game-running') { toast('Close Farming Simulator 25 first: the game has your mods open.'); return; }
    if (r.error) throw new Error(r.error);
    A.want.clear(); A.why.clear();
    toast([r.moved.on.length ? `Turned on ${r.moved.on.length}` : '', r.moved.off.length ? `Turned off ${r.moved.off.length}` : ''].filter(Boolean).join(', ') + ' mod' + (r.moved.on.length + r.moved.off.length === 1 ? '' : 's') + '.'
      + (r.skipped.length ? ` Not moved: ${r.skipped.map(s => `${s.name} (${s.why})`).join(', ')}.` : ''), 9000);
    await loadModsFolder(); await load(); fillPresets(); render();
  } catch (e) { toast('Couldn’t move the mods: ' + cleanErr(e)); }
  finally { $('actApply').disabled = false; render(); }
}
async function show() { if (!APP || !APP.listModsOff) return; if (!S.mods) await loadModsFolder(); await load(); fillPresets(); render(); }

if (window.fds && window.fds.listModsOff) {
  $('navActive').hidden = false;
  window.fds.listModsOff().then(l => { $('navOffCount').textContent = l.length ? `${l.length} off` : ''; }).catch(() => {});
}
$('actSearch').addEventListener('input', e => { A.q = e.target.value; render(); });
$('actFilter').querySelectorAll('button').forEach(b => b.onclick = () => { A.filter = b.dataset.f; render(); });
const shown = () => [...$('actList').querySelectorAll('.actrow')].length ? all().filter(m => { const q = A.q.toLowerCase(); return (A.filter === 'all' || (A.filter === 'on' ? wants(m) : A.filter === 'off' ? !wants(m) : wants(m) !== m.isOn)) && (!q || ((m.title || '') + ' ' + m.name).toLowerCase().includes(q)); }) : [];
$('actAllOn').onclick = () => { for (const m of shown()) turnOn(m); render(); };
$('actAllOff').onclick = () => { for (const m of shown()) set(m, false); render(); };
$('actSave').onchange = saveInfo;
$('actSaveGo').onclick = async () => {
  const s = A.saves.find(x => x.id === $('actSave').value); if (!s) return; const keys = usesOf(s).map(m => m.name);
  if ($('actKeepScripts').checked && APP.modDetailsMany) { // script mods it had on (Courseplay, AutoDrive…) don't show up in the save's vehicles, so keep those too
    const listed = new Set(s.mods.map(m => m.name.toLowerCase())), cands = all().filter(m => listed.has(key(m)));
    $('actSaveGo').disabled = true; $('actSaveGo').textContent = 'Checking…';
    try { const det = await APP.modDetailsMany(cands.map(m => m.path)); for (const m of cands) { const d = det[m.path]; if (d && d.scripts && !d.items.length && !d.isMap) keys.push(m.name.replace(/\.zip$/i, '')); } }
    finally { $('actSaveGo').disabled = false; $('actSaveGo').textContent = 'Pick these'; }
  }
  pick(keys, saveLabel(s));
};
$('actSetGo').onclick = () => { const n = $('actSet').value, l = sets()[n]; if (l) pick(l, `the set “${n}”`); };
$('actSetSave').onclick = () => { $('actSetNameRow').hidden = false; $('actSetName').value = ''; $('actSetName').focus(); };
$('actSetNameCancel').onclick = () => { $('actSetNameRow').hidden = true; };
$('actSetNameOk').onclick = () => {
  const n = $('actSetName').value.trim(); if (!n) { $('actSetName').focus(); return; }
  const all2 = sets(), had = n in all2; all2[n] = [...new Set(all().filter(wants).map(key))]; store.set('modSets', JSON.stringify(all2));
  $('actSetNameRow').hidden = true; fillPresets(); $('actSet').value = n; toast(`${had ? 'Updated' : 'Saved'} the set “${n}” with ${all2[n].length} mods.`);
};
$('actSetName').addEventListener('keydown', e => { if (e.key === 'Enter') $('actSetNameOk').click(); });
$('actSetDel').onclick = () => { const n = $('actSet').value, s = sets(); if (!(n in s)) return; if (!confirm(`Delete the set “${n}”? Your mods stay as they are.`)) return; delete s[n]; store.set('modSets', JSON.stringify(s)); fillPresets(); };
$('actUndo').onclick = () => { A.want.clear(); A.why.clear(); A.armed = 0; render(); };
$('actApply').onclick = apply;
$('actOpenOff').onclick = () => APP && APP.openPath('off');
return { show, load, render };
};
