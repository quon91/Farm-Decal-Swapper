/* ModHub: new and updated FS25 mods from the official ModHub (farming-simulator.com), read only when this page is open
   and you're online. Shows which ones you already have, and downloads and installs one with a click. */
'use strict';
/** Writing with its line breaks kept (paragraphs, <br>, list items). */
function prose(e) {
  if (!e) return ''; const c = e.cloneNode(true), tw = c.ownerDocument.createTreeWalker(c, 4); // the page's own line breaks are just spaces
  for (let t = tw.nextNode(); t; t = tw.nextNode()) t.data = t.data.replace(/\s+/g, ' ');
  c.querySelectorAll('br').forEach(b => b.replaceWith('\n')); c.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,tr').forEach(b => b.append('\n'));
  c.querySelectorAll('li').forEach(b => b.prepend('• '));
  return c.textContent.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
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
    const rm = text.match(/(?:^|\s)([0-5](?:\.\d)?)\s*\((\d[\d,.]*)\)/), img = [...box.querySelectorAll('img')].map(i => i.getAttribute('src') || i.getAttribute('data-src') || '').find(s => /\.(jpe?g|png|webp)/i.test(s))
      || [box, ...box.querySelectorAll('[style*="url("]')].map(e => ((e.getAttribute('style') || '').match(/url\(\s*['"]?([^'")]+)/) || [])[1]).find(Boolean); // featured mods: a background picture
    seen.add(id);
    out.push({ id, title, author: author.trim(), rating: rm ? +rm[1] : null, votes: rm ? rm[2] : '', label: /\bupdate!/i.test(text) ? 'update' : /\bnew!/i.test(text) ? 'new' : '', img: img ? new URL(img, 'https://www.farming-simulator.com/').href : '', free: /\bfree\b/i.test(text) });
  }
  const pages = [...d.querySelectorAll('a[href*="page="]')].map(a => +((a.getAttribute('href').match(/[?&]page=(\d+)/) || [])[1] || 0));
  const filters = [...d.querySelectorAll('a[href*="filter="]')].map(a => ({ filter: (a.getAttribute('href').match(/[?&]filter=([\w]+)/) || [])[1], name: a.textContent.replace(/\s+/g, ' ').trim() })).filter(f => f.filter && f.name);
  return { mods: out, lastPage: pages.length ? Math.max(...pages) : 0, filters };
}
/** A mod's own page: its facts, description, pictures and the download. */
function mod(html, id) {
  const d = new DOMParser().parseFromString(html, 'text/html'), ls = lines(d.body), facts = {};
  const LABELS = ['Game', 'Manufacturer', 'Category', 'Author', 'Filename', 'Size', 'Version', 'Released', 'Platform'];
  for (const row of d.querySelectorAll('.table-game-info .table-row, .table-row')) { // the facts table: label cell, value cell
    const c = row.querySelectorAll('.table-cell'); if (c.length < 2) continue; const k = c[0].textContent.replace(/[\s:]+/g, ' ').trim();
    if (LABELS.some(l => l.toLowerCase() === k.toLowerCase()) && !facts[k.toLowerCase()]) facts[k.toLowerCase()] = c[1].textContent.replace(/\s+/g, ' ').trim(); }
  if (!Object.keys(facts).length) for (const label of LABELS) { // older layout: "Label: value" or the label then the value
    const re = new RegExp('^' + label + '(?:\\s*:\\s*(.*))?$', 'i'); const i = ls.findIndex(l => re.test(l));
    if (i >= 0) { const v = (ls[i].match(re)[1] || '').trim() || ls[i + 1] || ''; facts[label.toLowerCase()] = v; }
  }
  const links = [...d.querySelectorAll('a[href]')].map(a => ({ href: new URL(a.getAttribute('href'), 'https://www.farming-simulator.com/').href, text: a.textContent.replace(/\s+/g, ' ').trim() }));
  const own = id ? new RegExp('/storage/0*' + id + '/', 'i') : null, zips = links.filter(l => /\.zip(\?|$)/i.test(l.href));
  const dl = (own && zips.find(l => own.test(l.href))) || zips.find(l => /^download$/i.test(l.text)) || zips[0] || links.find(l => /download/i.test(l.text) && /giants-software\.com/i.test(l.href));
  const pics = [...new Set([...d.querySelectorAll('img')].map(i => i.getAttribute('src') || i.getAttribute('data-src') || '').filter(s => /modHub\/storage/i.test(s) && !/iconBig/i.test(s) && (!own || own.test(s))).map(s => new URL(s, 'https://www.farming-simulator.com/').href))].slice(0, 8);
  const icon = [...d.querySelectorAll('img')].map(i => i.getAttribute('src') || '').find(s => /iconBig/i.test(s));
  // the description: ModHub's text block next to the facts; failing that, the biggest block of plain writing outside the menus
  const own2 = [...d.querySelectorAll('.box-mods-item-info .top-line')].find(e => !e.querySelector('.table, .table-row'));
  let best = own2 ? prose(own2) : '';
  if (!best) for (const e of d.querySelectorAll('div,p,section,article')) { if ((e.querySelector('div,section,article,table,form') && e.tagName !== 'P') || e.closest('nav,header,footer,.nav,.menu-dropdown')) continue; const t = prose(e); if (t.length > best.length && t.length < 12000 && !/cookie/i.test(t.slice(0, 200))) best = t; }
  const title = (d.querySelector('h1,h2') || {}).textContent || '';
  return { title: title.replace(/\s+/g, ' ').trim(), facts, download: dl ? dl.href : null, file: facts.filename || (dl ? decodeURIComponent(dl.href.split('?')[0].split('/').pop()) : null), pics, icon: icon ? new URL(icon, 'https://www.farming-simulator.com/').href : null, description: best };
}
return { list, mod };
})();
/* itch.io: FS25 mods tagged "Farming Simulator 25". Authors host the files themselves (or link elsewhere). */
const ItchParse = (() => {
const txt = e => e ? e.textContent.replace(/\s+/g, ' ').trim() : '';
const abs = (u, base) => { try { return new URL(u, base || 'https://itch.io/').href; } catch (e) { return ''; } };
function list(html) {
  const d = new DOMParser().parseFromString(html, 'text/html'), out = [];
  for (const c of d.querySelectorAll('.game_cell')) {
    const a = c.querySelector('.game_title a') || c.querySelector('a.title') || c.querySelector('a.game_link'); if (!a) continue;
    const url = abs(a.getAttribute('href')), im = c.querySelector('.game_thumb img'), img = im ? im.getAttribute('data-lazy_src') || im.getAttribute('src') || im.getAttribute('data-src') || '' : '';
    if (!url || out.some(m => m.url === url)) continue;
    out.push({ id: url, url, title: txt(a), author: txt(c.querySelector('.game_author')), blurb: txt(c.querySelector('.game_text')), img: img ? abs(img) : '', price: txt(c.querySelector('.price_value')) || '' });
  }
  return { mods: out, hasNext: !!d.querySelector('link[rel=next], a.next_page') };
}
function uploads(d) {
  return [...d.querySelectorAll('.upload')].map(u => { const b = u.querySelector('[data-upload_id]'), n = u.querySelector('.upload_name .name, .name');
    return { id: b ? b.getAttribute('data-upload_id') : null, name: n ? (n.getAttribute('title') || txt(n)) : '', size: txt(u.querySelector('.file_size')), external: !!u.querySelector('.external_label') }; }).filter(u => u.id || u.name);
}
function game(html, url) {
  const d = new DOMParser().parseFromString(html, 'text/html'), info = {};
  for (const tr of d.querySelectorAll('.game_info_panel_widget tr')) { const td = tr.querySelectorAll('td'); if (td.length >= 2) { const k = txt(td[0]).toLowerCase(), v = td[1].querySelector('abbr[title]') ? td[1].querySelector('abbr[title]').getAttribute('title').split('@')[0].trim() : txt(td[1]); if (k) info[k] = v; } }
  const buy = d.querySelector('.buy_row, .button_message'), price = txt(buy && buy.querySelector('.price_value')), nyop = /name your own price/i.test(txt(buy));
  const pics = [...new Set([...d.querySelectorAll('.screenshot_list img')].map(i => abs(i.getAttribute('src') || i.getAttribute('data-src') || '', url)).filter(Boolean))].slice(0, 8);
  const og = d.querySelector('meta[property="og:image"]'), title = txt(d.querySelector('h1.game_title, .game_title')) || (d.querySelector('meta[property="og:title"]') || {}).content || '';
  return { title, info, author: info.author || '', price, paid: !!price && !/^\D*0+([.,]0+)?(\D|$)/.test(price), nameYourPrice: nyop, hasBuy: !!(buy && buy.querySelector('.buy_btn')),
    uploads: uploads(d), pics, cover: og ? og.content : '', description: prose(d.querySelector('.formatted_description')) };
}
function downloads(html) { return uploads(new DOMParser().parseFromString(html, 'text/html')); }
return { list, game, downloads };
})();
if (typeof module !== 'undefined') module.exports = { ...HubParse, HubParse, ItchParse };

window.ModHubInit = ({ $, S, APP, store, toast, tick, cleanErr, loadModsFolder }) => {
const SOURCES = {
  hub: { name: 'ModHub', intro: 'New and updated FS25 mods from the official ModHub. This page goes online only while it’s open; the rest of the app stays offline.',
    filters: [{ filter: 'latest', name: 'Latest' }], web: f => `https://www.farming-simulator.com/mods.php?title=fs2025&filter=${f}&page=0` },
  itch: { name: 'itch.io', intro: 'FS25 mods their authors post on itch.io (tagged Farming Simulator 25). GIANTS doesn’t check these like ModHub mods, so install only from authors you trust. This page goes online only while it’s open.',
    filters: [{ filter: 'newest', name: 'Newest' }, { filter: 'popular', name: 'Popular' }, { filter: 'top-rated', name: 'Top rated' }, { filter: 'newest-free', name: 'Newest free' }, { filter: 'free', name: 'Popular free' }],
    web: f => `https://itch.io/game-mods/${{ popular: '', newest: 'newest/', 'top-rated': 'top-rated/', free: 'free/', 'newest-free': 'newest/free/' }[f] ?? 'newest/'}tag-farming-simulator-25` },
};
const H = { src: SOURCES[store.get('onlineSrc')] ? store.get('onlineSrc') : 'hub', filter: null, page: 0, mods: [], more: false, filters: null, off: [], busy: false, open: null, gen: 0 };
H.filter = store.get('onlineFilter-' + H.src) || SOURCES[H.src].filters[0].filter;
const have = () => S.mods.map(m => ({ ...m, isOn: true })).concat(H.off.map(m => ({ ...m, isOn: false })));
const norm = s => String(s || '').toLowerCase().replace(/\.zip$/, '').replace(/^fs\s*25[\s_-]*/, '').replace(/[^a-z0-9]+/g, '');
const findMine = (title, files) => { const fs = [].concat(files || []).filter(Boolean).map(f => f.toLowerCase());
  return have().find(m => fs.includes(m.name.toLowerCase())) || (title && norm(title).length > 3 ? have().find(m => norm(m.title) === norm(title) || norm(m.name) === norm(title)) : null); };
const newer = (a, b) => { const x = String(a || '').split('.').map(Number), y = String(b || '').split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
async function picture(img, url) { if (!url) return; const b = await APP.hubImage(url); if (b) { const u = URL.createObjectURL(new Blob([b])); img.onload = () => URL.revokeObjectURL(u); img.src = u; } else img.classList.add('nopic'); }
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const button = (text, cls, fn) => { const b = el('button', 'btn' + (cls ? ' ' + cls : ''), text); b.type = 'button'; b.onclick = fn; return b; };

function heading() {
  const src = SOURCES[H.src]; $('hubIntro').textContent = src.intro; $('hubWeb').textContent = `Open ${src.name} in your browser`; $('hubSource').value = H.src;
  const sel = $('hubFilter'), seen = new Set(); sel.innerHTML = '';
  for (const f of [...src.filters, ...(H.src === 'hub' ? H.filters || [] : [])]) { if (seen.has(f.filter)) continue; seen.add(f.filter); const o = el('option', '', f.name); o.value = f.filter; sel.appendChild(o); }
  sel.value = H.filter; if (sel.value !== H.filter) { H.filter = src.filters[0].filter; sel.value = H.filter; }
}
async function load(more) {
  if (H.busy && more) return; const gen = ++H.gen; H.busy = true; const name = SOURCES[H.src].name;
  $('hubStatus').hidden = false; $('hubStatus').innerHTML = `<span class="spin"></span><span>Reading ${name}…</span>`;
  if (!more) { H.page = H.src === 'itch' ? 1 : 0; H.mods = []; $('hubGrid').innerHTML = ''; $('hubMore').hidden = true; }
  try {
    let p;
    if (H.src === 'hub') { const r = await APP.hubList({ filter: H.filter, page: H.page }); if (r.error) throw new Error(r.error); p = HubParse.list(r.html); p.more = H.page < p.lastPage;
      if (!H.filters && p.filters.length) { H.filters = p.filters; if (gen === H.gen) heading(); } }
    else { const r = await APP.itchList({ sort: H.filter, page: H.page }); if (r.error) throw new Error(r.error); p = ItchParse.list(r.html); p.more = p.hasNext; }
    if (gen !== H.gen) return;
    const fresh = p.mods.filter(m => !H.mods.some(x => x.id === m.id)); H.mods.push(...fresh); draw(fresh);
    H.more = p.more; $('hubStatus').hidden = true; $('hubMore').hidden = !H.more;
    if (!H.mods.length) { $('hubStatus').hidden = false; $('hubStatus').textContent = `${name} sent a page with no mods on it. Its site may have changed: use Open ${name} in your browser for now.`; }
  } catch (e) { if (gen !== H.gen) return; $('hubStatus').hidden = false; $('hubStatus').textContent = /fetch|network|ENOTFOUND|ERR_/i.test(e.message) ? `Couldn’t reach ${name}. Check your internet connection and try again.` : `Couldn’t read ${name}: ` + cleanErr(e); }
  finally { if (gen === H.gen) H.busy = false; }
}
function draw(list) {
  const grid = $('hubGrid');
  for (const m of list) {
    const c = el('button', 'hubcard'); c.type = 'button';
    c.innerHTML = '<img alt=""><div class="hubtext"><b></b><span class="muted"></span><div class="badges"></div></div>';
    c.querySelector('b').textContent = m.title || 'Mod ' + m.id; c.querySelector('.muted').textContent = m.author ? 'By ' + m.author : ''; if (m.blurb) c.title = m.blurb;
    const b = c.querySelector('.badges'), add = (t, cls) => b.appendChild(el('span', 'mb ' + (cls || ''), t));
    if (m.label) add(m.label === 'new' ? 'new' : 'updated', 'b-edited');
    if (m.rating != null) add(`★ ${m.rating}${m.votes ? ` (${m.votes})` : ''}`);
    if (m.price) add(m.price, 'b-paid');
    c._mod = m; badgeMine(c);
    picture(c.querySelector('img'), m.img); c.onclick = () => (H.src === 'itch' ? itchDetails(m) : details(m)); grid.appendChild(c);
  }
}
function badgeMine(c, file) {
  const old = c.querySelector('.b-mine'), mine = findMine(c._mod.title, file); if (old) old.remove();
  if (mine) c.querySelector('.badges').appendChild(el('span', 'mb b-mine', mine.isOn ? 'you have it' : 'you have it (off)'));
}
function panel(m, title) {
  H.open = m; const p = $('hubDetail'); p.hidden = false; p.innerHTML = '';
  const head = el('div', 'row-between'), h = el('h2', '', title || m.title); head.append(h, button('Close', 'small', () => { p.hidden = true; H.open = null; })); p.appendChild(head);
  const busy = el('div', 'status'); busy.innerHTML = '<span class="spin"></span><span>Opening…</span>'; p.appendChild(busy);
  return { p, h, done: () => busy.remove() };
}
function factsRow(p, facts) { const f = el('div', 'badges'); for (const [k, v] of facts) if (v) f.appendChild(el('span', 'mb', `${k}: ${v}`)); p.appendChild(f); }
function picsAndText(p, pics, text) {
  if (pics.length) { const g = el('div', 'hubpics'); for (const u of pics) { const i = el('img'); i.alt = ''; g.appendChild(i); picture(i, u); } p.appendChild(g); }
  if (text) p.appendChild(el('div', 'hubdesc', text));
}
async function details(m) {
  const { p, h, done } = panel(m), r = await APP.hubMod(m.id); if (H.open !== m) return; done();
  const url = `https://www.farming-simulator.com/mod.php?mod_id=${m.id}&title=fs2025`;
  if (r.error) p.appendChild(el('p', '', 'Couldn’t open its ModHub page: ' + r.error));
  const d = r.error ? { facts: {}, pics: [] } : HubParse.mod(r.html, m.id);
  h.textContent = d.title || m.title;
  factsRow(p, Object.entries(d.facts).filter(([k]) => k !== 'game').map(([k, v]) => [k[0].toUpperCase() + k.slice(1), v]));
  const mine = findMine(d.title || m.title, d.file), acts = el('div', 'row-wrap'), st = el('p', 'muted hint');
  if (mine) st.textContent = `You have it: ${mine.name}${mine.version ? ', version ' + mine.version : ''}${mine.isOn ? '' : ' (turned off)'}.` + (d.facts.version && mine.version ? (newer(d.facts.version, mine.version) ? ` ModHub has ${d.facts.version}.` : ' That’s the newest.') : '');
  if (d.download) { const go = button(mine ? (d.facts.version && mine.version && newer(d.facts.version, mine.version) ? `Update to ${d.facts.version}` : 'Download again') : 'Download & install', 'primary', () => run(go, () => APP.hubDownload({ url: d.download, modsDir: S.modsDir, title: d.title || m.title }))); acts.appendChild(go); }
  else if (!r.error) acts.appendChild(el('span', 'muted hint', 'No direct download on this page (it may be a paid DLC or the in-game ModHub only).'));
  acts.appendChild(button('Open on ModHub', '', () => APP.hubOpen(url)));
  p.append(st, acts, progLine());
  picsAndText(p, d.pics.length ? d.pics : [d.icon || m.img].filter(Boolean), d.description);
}
async function itchDetails(m) {
  const { p, h, done } = panel(m), r = await APP.itchGame(m.url); if (H.open !== m) return;
  if (r.error) { done(); p.append(el('p', '', 'Couldn’t open its itch.io page: ' + r.error), button('Open on itch.io', '', () => APP.hubOpen(m.url))); return; }
  const g = ItchParse.game(r.html, m.url); let ups = g.uploads, key = '';
  if (!g.paid && g.hasBuy && !ups.some(u => u.id)) { // "Name your own price": take the free way to the files, as "No thanks, just take me to the downloads" does
    const d = await APP.itchDownloadPage(m.url); if (H.open !== m) return;
    if (!d.error) { ups = ItchParse.downloads(d.html); key = d.key; } }
  done(); h.textContent = g.title || m.title;
  factsRow(p, [['By', g.author || m.author], ['Published', g.info.published], ['Updated', g.info.updated], ['Status', g.info.status], ['Price', g.paid ? g.price : g.nameYourPrice ? 'free (name your own price)' : 'free']]);
  const st = el('p', 'muted hint'), mine = findMine(g.title || m.title, ups.map(u => u.name));
  if (mine) st.textContent = `You have it: ${mine.name}${mine.version ? ', version ' + mine.version : ''}${mine.isOn ? '' : ' (turned off)'}.`;
  p.appendChild(st);
  const list = el('div', 'itchfiles');
  if (g.paid) list.appendChild(el('p', 'muted hint', `A paid mod (${g.price}). Buy it on itch.io, then use Mod library → Install from Downloads to put it in your mods folder.`));
  else if (!ups.length) list.appendChild(el('p', 'muted hint', 'No files on this page. The author may link the download in the description, or it may need an itch.io account: open it in your browser.'));
  else for (const u of ups) {
    const row = el('div', 'itchfile'), info = el('div', 'grow'); info.append(el('b', '', u.external ? 'Link to another site' : u.name), el('span', 'muted', u.external ? u.name : u.size || ''));
    row.appendChild(info);
    if (u.external) row.appendChild(button('Open link', '', () => { APP.hubOpen(/^https?:\/\//i.test(u.name) ? u.name : m.url); toast('That file is on another site, so it opens in your browser. Then use Mod library → Install from Downloads.'); }));
    else if (!u.id) row.appendChild(button('Open on itch.io', '', () => APP.hubOpen(m.url)));
    else if (!/\.zip$/i.test(u.name)) { info.appendChild(el('span', 'muted', /\.(rar|7z)$/i.test(u.name) ? 'Not a zip: download it in your browser and unpack it' : 'Not a mod zip')); row.appendChild(button('Open on itch.io', '', () => APP.hubOpen(m.url))); }
    else { const has = findMine(null, u.name) || (ups.filter(x => /\.zip$/i.test(x.name)).length === 1 && mine); const go = button(has ? 'Download again' : 'Download & install', 'primary', () => run(go, async () => { const x = await APP.itchDownload({ url: m.url, uploadId: u.id, key, name: u.name, modsDir: S.modsDir, title: g.title || m.title }); if (x.external) { APP.hubOpen(x.external); return { error: 'That file is kept on another site, so it opened in your browser. Then use Mod library → Install from Downloads.' }; } return x; })); row.appendChild(go); }
    list.appendChild(row);
  }
  const acts = el('div', 'row-wrap'); acts.appendChild(button('Open on itch.io', '', () => APP.hubOpen(m.url)));
  p.append(list, acts, progLine());
  picsAndText(p, g.pics.length ? g.pics : [g.cover || m.img].filter(Boolean), g.description);
}
const progLine = () => { const x = el('p', 'muted'); x.id = 'hubProg'; return x; };
async function run(btn, fn) {
  btn.disabled = true; const stop = APP.onProgress(x => { if (x.what === 'download' && $('hubProg')) $('hubProg').textContent = `Downloading ${x.name}… ${(x.done / 1e6).toFixed(1)}${x.total ? ' of ' + (x.total / 1e6).toFixed(1) : ''} MB`; });
  try {
    $('hubProg').textContent = 'Starting the download…';
    const r = await fn();
    if (r.error === 'game-running') { $('hubProg').textContent = ''; toast('Close Farming Simulator 25 first.'); return; }
    if (r.error) throw new Error(r.error);
    $('hubProg').textContent = r.done.length ? `Installed ${r.done.join(', ')}.` : 'Nothing installed: ' + r.skipped.map(s => `${s.name} (${s.why})`).join(', ');
    toast(r.done.length ? `Installed ${r.done.join(', ')} in your mods folder.` : 'Nothing installed.'); await loadModsFolder(); H.off = await APP.listModsOff().catch(() => []);
    for (const c of $('hubGrid').children) if (c._mod) badgeMine(c, c._mod === H.open ? r.done.map(n => n + '.zip') : null);
  } catch (e) { if ($('hubProg')) $('hubProg').textContent = 'Couldn’t download it: ' + cleanErr(e); }
  finally { stop(); btn.disabled = false; }
}
$('hubSource').onchange = () => { H.src = $('hubSource').value; store.set('onlineSrc', H.src); H.filter = store.get('onlineFilter-' + H.src) || SOURCES[H.src].filters[0].filter; $('hubDetail').hidden = true; H.open = null; heading(); load(); };
$('hubFilter').onchange = () => { H.filter = $('hubFilter').value; store.set('onlineFilter-' + H.src, H.filter); load(); };
$('hubMore').onclick = () => { H.page++; load(true); };
$('hubReload').onclick = () => load();
$('hubWeb').onclick = () => APP.hubOpen(SOURCES[H.src].web(H.filter));
heading();
async function show() { H.off = await APP.listModsOff().catch(() => []); if (!H.mods.length) load(); }
return { show };
};
