/* ModHub: new and updated FS25 mods from the official ModHub (farming-simulator.com), read only when this page is open
   and you're online. Shows which ones you already have, and downloads and installs one with a click. */
'use strict';
const HubParse = (() => {
const idOf = href => ((href || '').match(/[?&]mod_id=(\d+)/) || [])[1] || null;
/** Every bit of visible text in an element, in order, one entry per leaf. */
function lines(root) {
  const out = []; const walk = n => { for (const c of n.childNodes) { if (c.nodeType === 3) { const t = c.textContent.replace(/\s+/g, ' ').trim(); if (t) out.push(t); } else if (c.nodeType === 1 && !/^(script|style|noscript)$/i.test(c.tagName)) walk(c); } };
  walk(root); return out;
}
const JUNK = /^(free|new!?|update!?|more info|farming simulator \d+|by:?|download|kostenlos|gratuit)$/i;
const BANNER = /^(featured mod|user favou?rite|recommendation|mod recommand[ée]|empfohlener mod|beliebtester mod)$/i;
/** A list page: one card per mod. */
function list(html) {
  const d = new DOMParser().parseFromString(html, 'text/html'), out = [], seen = new Set();
  for (const a of d.querySelectorAll('a[href*="mod_id="]')) {
    const id = idOf(a.getAttribute('href')); if (!id || seen.has(id)) continue;
    let box = a; // the card: the biggest block around this link that holds no other mod
    while (box.parentElement && box.parentElement !== d.body && [...box.parentElement.querySelectorAll('a[href*="mod_id="]')].every(x => idOf(x.getAttribute('href')) === id)) box = box.parentElement;
    const ls = lines(box), text = ls.join(' ');
    if (/farming simulator 22\b/i.test(text)) continue;
    const head = [...box.querySelectorAll('h1,h2,h3,h4,h5,h6')].find(h => !BANNER.test(h.textContent.trim())), byI = ls.findIndex(l => /^by:?/i.test(l));
    let title = head ? head.textContent.replace(/\s+/g, ' ').trim() : '';
    if (!title) title = ls.find(l => !JUNK.test(l) && !BANNER.test(l) && !/^by:/i.test(l) && !/^\d(\.\d)?( \(\d+\))?$/.test(l) && !/^\(\d+\)$/.test(l)) || '';
    let author = byI >= 0 ? ls[byI].replace(/^by:?\s*/i, '') || ls[byI + 1] || '' : '';
    const rm = text.match(/(?:^|\s)([0-5](?:\.\d)?)\s*\((\d[\d,.]*)\)/), img = [...box.querySelectorAll('img')].map(i => i.getAttribute('src') || i.getAttribute('data-src') || '').find(s => /\.(jpe?g|png|webp)/i.test(s));
    seen.add(id);
    out.push({ id, title, author: author.trim(), rating: rm ? +rm[1] : null, votes: rm ? rm[2] : '', label: /\bupdate!/i.test(text) ? 'update' : /\bnew!/i.test(text) ? 'new' : '', img: img ? new URL(img, 'https://www.farming-simulator.com/').href : '', free: /\bfree\b/i.test(text) });
  }
  const pages = [...d.querySelectorAll('a[href*="page="]')].map(a => +((a.getAttribute('href').match(/[?&]page=(\d+)/) || [])[1] || 0));
  const filters = [...d.querySelectorAll('a[href*="filter="]')].map(a => ({ filter: (a.getAttribute('href').match(/[?&]filter=([\w]+)/) || [])[1], name: a.textContent.replace(/\s+/g, ' ').trim() })).filter(f => f.filter && f.name);
  return { mods: out, lastPage: pages.length ? Math.max(...pages) : 0, filters };
}
/** A mod's own page: its facts, description, pictures and the download. */
function mod(html) {
  const d = new DOMParser().parseFromString(html, 'text/html'), ls = lines(d.body), facts = {};
  for (const label of ['Game', 'Manufacturer', 'Category', 'Author', 'Size', 'Version', 'Released', 'Platform']) {
    const re = new RegExp('^' + label + ':?\\s*(.*)$', 'i'); const i = ls.findIndex(l => re.test(l));
    if (i >= 0) { const v = ls[i].match(re)[1].trim() || ls[i + 1] || ''; facts[label.toLowerCase()] = v; }
  }
  const links = [...d.querySelectorAll('a[href]')].map(a => ({ href: new URL(a.getAttribute('href'), 'https://www.farming-simulator.com/').href, text: a.textContent.replace(/\s+/g, ' ').trim() }));
  const dl = links.find(l => /\.zip(\?|$)/i.test(l.href)) || links.find(l => /download/i.test(l.text) && /giants-software\.com/i.test(l.href));
  const pics = [...new Set([...d.querySelectorAll('img')].map(i => i.getAttribute('src') || i.getAttribute('data-src') || '').filter(s => /modHub\/storage/i.test(s) && !/iconBig/i.test(s)).map(s => new URL(s, 'https://www.farming-simulator.com/').href))].slice(0, 8);
  const icon = [...d.querySelectorAll('img')].map(i => i.getAttribute('src') || '').find(s => /iconBig/i.test(s));
  // the description: the biggest block of plain writing on the page
  let best = ''; for (const e of d.querySelectorAll('div,p,section,article')) { if (e.querySelector('div,section,article,table,form') && e.tagName !== 'P') continue; const t = lines(e).join('\n'); if (t.length > best.length && t.length < 12000 && !/cookie/i.test(t.slice(0, 200))) best = t; }
  const title = (d.querySelector('h1,h2') || {}).textContent || '';
  return { title: title.replace(/\s+/g, ' ').trim(), facts, download: dl ? dl.href : null, file: dl ? decodeURIComponent(dl.href.split('?')[0].split('/').pop()) : null, pics, icon: icon ? new URL(icon, 'https://www.farming-simulator.com/').href : null, description: best };
}
return { list, mod };
})();
if (typeof module !== 'undefined') module.exports = HubParse;

window.ModHubInit = ({ $, S, APP, store, toast, tick, cleanErr, loadModsFolder }) => {
const H = { filter: 'latest', page: 0, mods: [], lastPage: 0, filters: null, off: [], busy: false, open: null };
const have = () => S.mods.map(m => ({ ...m, isOn: true })).concat(H.off.map(m => ({ ...m, isOn: false })));
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const findMine = (title, file) => have().find(m => (file && m.name.toLowerCase() === file.toLowerCase()) || (title && norm(m.title) === norm(title)));
const newer = (a, b) => { const x = String(a || '').split('.').map(Number), y = String(b || '').split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
async function picture(img, url) { if (!url) return; const b = await APP.hubImage(url); if (b) { const u = URL.createObjectURL(new Blob([b])); img.onload = () => URL.revokeObjectURL(u); img.src = u; } }

async function load(more) {
  if (H.busy) return; H.busy = true; $('hubStatus').hidden = false; $('hubStatus').innerHTML = '<span class="spin"></span><span>Reading ModHub…</span>';
  if (!more) { H.page = 0; H.mods = []; $('hubGrid').innerHTML = ''; }
  try {
    const r = await APP.hubList({ filter: H.filter, page: H.page });
    if (r.error) throw new Error(r.error);
    const p = HubParse.list(r.html); H.lastPage = p.lastPage;
    if (!H.filters && p.filters.length) { H.filters = p.filters; fillFilters(); }
    const fresh = p.mods.filter(m => !H.mods.some(x => x.id === m.id)); H.mods.push(...fresh); draw(fresh);
    $('hubStatus').hidden = true; $('hubMore').hidden = H.page >= H.lastPage;
    if (!H.mods.length) { $('hubStatus').hidden = false; $('hubStatus').textContent = 'ModHub sent a page with no mods on it. Its site may have changed: use Open ModHub in your browser for now.'; }
  } catch (e) { $('hubStatus').hidden = false; $('hubStatus').textContent = /fetch|network|ENOTFOUND|ERR_/i.test(e.message) ? 'Couldn’t reach ModHub. Check your internet connection and try again.' : 'Couldn’t read ModHub: ' + cleanErr(e); }
  finally { H.busy = false; }
}
function fillFilters() {
  const sel = $('hubFilter'), keep = H.filter; sel.innerHTML = '';
  const seen = new Set(); for (const f of [{ filter: 'latest', name: 'Latest' }, ...H.filters]) { if (seen.has(f.filter)) continue; seen.add(f.filter); const o = document.createElement('option'); o.value = f.filter; o.textContent = f.name; sel.appendChild(o); }
  sel.value = keep;
}
function draw(list) {
  const grid = $('hubGrid');
  for (const m of list) {
    const c = document.createElement('button'); c.type = 'button'; c.className = 'hubcard';
    c.innerHTML = '<img alt=""><div class="hubtext"><b></b><span class="muted"></span><div class="badges"></div></div>';
    c.querySelector('b').textContent = m.title || 'Mod ' + m.id; c.querySelector('.muted').textContent = m.author ? 'By ' + m.author : '';
    const b = c.querySelector('.badges'), add = (t, cls) => { const s = document.createElement('span'); s.className = 'mb ' + (cls || ''); s.textContent = t; b.appendChild(s); };
    if (m.label) add(m.label === 'new' ? 'new' : 'updated', 'b-edited');
    if (m.rating != null) add(`★ ${m.rating}${m.votes ? ` (${m.votes})` : ''}`);
    const mine = findMine(m.title); if (mine) add(mine.isOn ? 'you have it' : 'you have it (off)', 'b-mine');
    picture(c.querySelector('img'), m.img); c.onclick = () => details(m); grid.appendChild(c);
  }
}
async function details(m) {
  H.open = m; const p = $('hubDetail'); p.hidden = false; p.innerHTML = '<div class="status"><span class="spin"></span><span>Opening…</span></div>';
  const r = await APP.hubMod(m.id); if (H.open !== m) return;
  const url = `https://www.farming-simulator.com/mod.php?mod_id=${m.id}&title=fs2025`;
  p.innerHTML = '';
  const head = document.createElement('div'); head.className = 'row-between'; head.innerHTML = '<h2></h2><button type="button" class="btn small">Close</button>';
  head.querySelector('button').onclick = () => { p.hidden = true; H.open = null; }; p.appendChild(head);
  if (r.error) { head.querySelector('h2').textContent = m.title; const e = document.createElement('p'); e.textContent = 'Couldn’t open its ModHub page: ' + r.error; p.appendChild(e); }
  const d = r.error ? { facts: {}, pics: [] } : HubParse.mod(r.html);
  head.querySelector('h2').textContent = d.title || m.title;
  const facts = document.createElement('div'); facts.className = 'badges';
  for (const [k, v] of Object.entries(d.facts)) if (v && k !== 'game') { const s = document.createElement('span'); s.className = 'mb'; s.textContent = `${k[0].toUpperCase() + k.slice(1)}: ${v}`; facts.appendChild(s); }
  p.appendChild(facts);
  const mine = findMine(d.title || m.title, d.file), acts = document.createElement('div'); acts.className = 'row-wrap';
  const st = document.createElement('p'); st.className = 'muted hint';
  if (mine) st.textContent = `You have it: ${mine.name}${mine.version ? ', version ' + mine.version : ''}${mine.isOn ? '' : ' (turned off)'}.` + (d.facts.version && mine.version ? (newer(d.facts.version, mine.version) ? ` ModHub has ${d.facts.version}.` : ' That’s the newest.') : '');
  if (d.download) {
    const go = document.createElement('button'); go.type = 'button'; go.className = 'btn primary';
    go.textContent = mine ? (d.facts.version && mine.version && newer(d.facts.version, mine.version) ? `Update to ${d.facts.version}` : 'Download again') : 'Download & install';
    go.onclick = () => download(d, m, go); acts.appendChild(go);
  } else if (!r.error) { const n = document.createElement('span'); n.className = 'muted hint'; n.textContent = 'No direct download on this page (it may be a paid DLC or the in-game ModHub only).'; acts.appendChild(n); }
  const web = document.createElement('button'); web.type = 'button'; web.className = 'btn'; web.textContent = 'Open on ModHub'; web.onclick = () => APP.hubOpen(url); acts.appendChild(web);
  p.append(st, acts);
  const prog = document.createElement('p'); prog.className = 'muted'; prog.id = 'hubProg'; p.appendChild(prog);
  if (d.pics.length || d.icon || m.img) { const g = document.createElement('div'); g.className = 'hubpics'; for (const u of (d.pics.length ? d.pics : [d.icon || m.img])) { const i = document.createElement('img'); i.alt = ''; g.appendChild(i); picture(i, u); } p.appendChild(g); }
  if (d.description) { const t = document.createElement('div'); t.className = 'hubdesc'; t.textContent = d.description; p.appendChild(t); }
}
async function download(d, m, btn) {
  btn.disabled = true; const stop = APP.onProgress(x => { if (x.what === 'download') $('hubProg').textContent = `Downloading ${x.name}… ${(x.done / 1e6).toFixed(1)}${x.total ? ' of ' + (x.total / 1e6).toFixed(1) : ''} MB`; });
  try {
    const r = await APP.hubDownload({ url: d.download, modsDir: S.modsDir, title: d.title || m.title });
    if (r.error === 'game-running') { toast('Close Farming Simulator 25 first.'); return; }
    if (r.error) throw new Error(r.error);
    $('hubProg').textContent = r.done.length ? `Installed ${r.done.join(', ')}.` : 'Nothing installed: ' + r.skipped.map(s => `${s.name} (${s.why})`).join(', ');
    toast(r.done.length ? `Installed ${r.done.join(', ')} in your mods folder.` : 'Nothing installed.'); await loadModsFolder(); H.off = await APP.listModsOff().catch(() => []);
  } catch (e) { $('hubProg').textContent = 'Couldn’t download it: ' + cleanErr(e); }
  finally { stop(); btn.disabled = false; }
}
$('hubFilter').onchange = () => { H.filter = $('hubFilter').value; load(); };
$('hubMore').onclick = () => { H.page++; load(true); };
$('hubReload').onclick = () => load();
$('hubWeb').onclick = () => APP.hubOpen(`https://www.farming-simulator.com/mods.php?title=fs2025&filter=${H.filter}&page=0`);
async function show() { H.off = await APP.listModsOff().catch(() => []); if (!H.mods.length) load(); }
return { show };
};
