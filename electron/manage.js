// Managing mods, maps and savegames: the file side. Registered from main.js with its helpers.
'use strict';
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const zlib = require('zlib');
const yauzl = require('yauzl');

/* ---------- zip writing: copy every entry as it is (still compressed) and swap only the changed ones ---------- */
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function dosTime(d = new Date()) { return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() }; }
function localHeader(nameBuf, e) {
  const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(e.method, 8);
  h.writeUInt16LE(e.time, 10); h.writeUInt16LE(e.date, 12); h.writeUInt32LE(e.crc, 14); h.writeUInt32LE(e.csize, 18); h.writeUInt32LE(e.usize, 22);
  h.writeUInt16LE(nameBuf.length, 26); h.writeUInt16LE(0, 28); return Buffer.concat([h, nameBuf]);
}
function centralHeader(nameBuf, e) {
  const h = Buffer.alloc(46); h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(20, 6); h.writeUInt16LE(0x0800, 8); h.writeUInt16LE(e.method, 10);
  h.writeUInt16LE(e.time, 12); h.writeUInt16LE(e.date, 14); h.writeUInt32LE(e.crc, 16); h.writeUInt32LE(e.csize, 20); h.writeUInt32LE(e.usize, 24);
  h.writeUInt16LE(nameBuf.length, 28); h.writeUInt32LE(e.dir ? 0x10 : 0, 38); h.writeUInt32LE(e.offset, 42); return Buffer.concat([h, nameBuf]);
}
/** Writes dest = src with the named entries replaced (Buffer), removed (null) or added. Big entries are never decompressed. */
function rewriteZip(src, dest, replace) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(dest), central = [], done = new Set(); let offset = 0, failed = false;
    const fail = e => { if (failed) return; failed = true; out.destroy(); fsp.unlink(dest).catch(() => {}); reject(e); };
    const write = buf => new Promise(res => { offset += buf.length; if (offset > 0xFFFFFFF0) return fail(new Error('This mod is over 4 GB, too big to edit in place')); out.write(buf) ? res() : out.once('drain', res); });
    const addNew = async (name, data) => {
      const nameBuf = Buffer.from(name, 'utf8'), t = dosTime(), comp = zlib.deflateRawSync(data, { level: 6 }), stored = comp.length >= data.length;
      const e = { method: stored ? 0 : 8, time: t.time, date: t.date, crc: crc32(data), csize: stored ? data.length : comp.length, usize: data.length, offset, dir: false };
      await write(localHeader(nameBuf, e)); await write(stored ? data : comp); central.push([nameBuf, e]);
    };
    yauzl.open(src, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err) return fail(err);
      zip.readEntry();
      zip.on('entry', async entry => {
        try {
          const name = entry.fileName;
          if (replace.has(name)) { done.add(name); const b = replace.get(name); if (b) await addNew(name, Buffer.from(b)); return zip.readEntry(); }
          const nameBuf = Buffer.from(name, 'utf8'), e = { method: entry.compressionMethod, time: entry.lastModFileTime, date: entry.lastModFileDate, crc: entry.crc32, csize: entry.compressedSize, usize: entry.uncompressedSize, offset, dir: /\/$/.test(name) };
          await write(localHeader(nameBuf, e));
          if (e.csize) await new Promise((res, rej) => zip.openReadStream(entry, entry.compressionMethod === 0 ? {} : { decompress: false }, (e2, rs) => {
            if (e2) return rej(e2);
            rs.on('data', c => { offset += c.length; if (!out.write(c)) { rs.pause(); out.once('drain', () => rs.resume()); } });
            rs.on('end', res); rs.on('error', rej);
          }));
          if (offset > 0xFFFFFFF0) throw new Error('This mod is over 4 GB, too big to edit in place');
          central.push([nameBuf, e]); zip.readEntry();
        } catch (e) { fail(e); }
      });
      zip.on('error', fail);
      zip.on('end', async () => {
        try {
          for (const [name, b] of replace) if (!done.has(name) && b) await addNew(name, Buffer.from(b));
          if (central.length > 65535) throw new Error('This mod has too many files to edit in place');
          const cdStart = offset; for (const [n, e] of central) await write(centralHeader(n, e));
          const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10);
          end.writeUInt32LE(offset - cdStart, 12); end.writeUInt32LE(cdStart, 16); await write(end);
          out.end(() => failed ? null : resolve());
        } catch (e) { fail(e); }
      });
    });
  });
}
function zipNames(file) {
  return new Promise((resolve, reject) => yauzl.open(file, { lazyEntries: true, autoClose: true }, (err, zip) => {
    if (err) return reject(err); const out = []; zip.readEntry();
    zip.on('entry', e => { out.push({ name: e.fileName, size: e.uncompressedSize }); zip.readEntry(); }); zip.on('end', () => resolve(out)); zip.on('error', reject);
  }));
}

module.exports = function register(ctx) {
  const { shell } = require('electron');
  const { ipcMain, app, dialog, readZipEntries, gameRunning, BACKUPS, MODS_OFF, GAME_DIR, stamp, moveAny, listModsIn, win } = ctx;
  const text = b => b ? b.toString('utf8').replace(/^﻿/, '') : null;
  const atomicWrite = async (p, data) => { const tmp = p + '.fds'; await fsp.writeFile(tmp, data); await fsp.rename(tmp, p); };

  /* ----- savegames ----- */
  const saveRoots = modsDir => [...new Set([modsDir ? path.dirname(modsDir) : null, GAME_DIR()].filter(Boolean))];
  async function saveDir(modsDir, id) {
    if (!/^savegame\d+$/i.test(id)) throw new Error('Not a savegame');
    for (const r of saveRoots(modsDir)) { const d = path.join(r, id); if (fs.existsSync(path.join(d, 'careerSavegame.xml'))) return d; }
    throw new Error('That savegame isn’t there any more');
  }
  /** Mods a savegame really needs: the map (required) and every mod whose vehicles, buildings or items are in it. */
  async function usedMods(dir, listed) {
    const used = new Map(); for (const m of listed) if (m.required) used.set(m.name.toLowerCase(), 'map');
    for (const [f, why] of [['vehicles.xml', 'vehicles'], ['placeables.xml', 'buildings'], ['items.xml', 'items']]) {
      let t; try { t = await fsp.readFile(path.join(dir, f), 'utf8'); } catch (e) { continue; }
      for (const m of t.matchAll(/\$moddir\$([^/\\"]+)/g)) { const k = m[1].toLowerCase(); if (!used.has(k)) used.set(k, why); }
      for (const m of t.matchAll(/[\\/]mods[\\/]([^/\\"]+)[\\/]/gi)) { const k = m[1].toLowerCase(); if (!used.has(k)) used.set(k, why); }
    }
    return [...used].map(([k, why]) => ({ name: (listed.find(m => m.name.toLowerCase() === k) || { name: k }).name, why }));
  }
  ipcMain.handle('savegames', async (_e, modsDir) => {
    const out = [];
    for (const root of saveRoots(modsDir)) {
      let dirs = []; try { dirs = (await fsp.readdir(root, { withFileTypes: true })).filter(d => d.isDirectory() && /^savegame\d+$/i.test(d.name)); } catch (e) { continue; }
      for (const d of dirs) {
        const dir = path.join(root, d.name); let xml; try { xml = (await fsp.readFile(path.join(dir, 'careerSavegame.xml'), 'utf8')).replace(/^﻿/, ''); } catch (e) { continue; }
        const tag = t => ((xml.match(new RegExp('<' + t + '>\\s*([^<]*?)\\s*</' + t + '>')) || [])[1] || '').trim();
        const mods = [...xml.matchAll(/<mod\b[^>]*>/g)].map(m => ({ name: (m[0].match(/\bmodName="([^"]+)"/) || [])[1], title: (m[0].match(/\btitle="([^"]*)"/) || [])[1] || '', required: /\brequired="true"/.test(m[0]) })).filter(m => m.name);
        out.push({ id: d.name, n: +d.name.replace(/\D/g, ''), name: tag('savegameName'), map: tag('mapTitle'), mapId: tag('mapId'), saved: tag('saveDateFormatted') || tag('saveDate'), money: +tag('money') || 0, mods, uses: await usedMods(dir, mods) });
      }
      if (out.length) break;
    }
    return out.sort((a, b) => a.n - b.n);
  });
  const SAVE_FILES = ['careerSavegame.xml', 'farms.xml', 'farmland.xml', 'vehicles.xml', 'environment.xml', 'players.xml', 'items.xml'];
  ipcMain.handle('saveRead', async (_e, { modsDir, id }) => {
    const dir = await saveDir(modsDir, id), files = {};
    for (const f of SAVE_FILES) { try { files[f] = (await fsp.readFile(path.join(dir, f), 'utf8')).replace(/^﻿/, ''); } catch (e) {} }
    return { dir, files };
  });
  ipcMain.handle('saveWrite', async (_e, { modsDir, id, files }) => {
    if (await gameRunning()) return { error: 'game-running' };
    const dir = await saveDir(modsDir, id), back = path.join(BACKUPS(), 'Savegames', `${id} before editing ${stamp()}`); await fsp.mkdir(back, { recursive: true });
    const written = [];
    for (const [f, t] of Object.entries(files || {})) {
      if (!SAVE_FILES.includes(f)) continue; const p = path.join(dir, f);
      if (fs.existsSync(p)) await fsp.copyFile(p, path.join(back, f));
      await atomicWrite(p, '﻿' + t); written.push(f);
    }
    return { written, backupDir: back };
  });

  /* ----- reading any mod's files (on or off), by mod name ----- */
  function modPath(modsDir, name) {
    for (const d of [modsDir, MODS_OFF()]) { if (!d) continue; const z = path.join(d, name + '.zip'); if (fs.existsSync(z)) return z; const f = path.join(d, name); if (fs.existsSync(path.join(f, 'modDesc.xml'))) return f; }
    return null;
  }
  async function readFrom(p, rels, big) { // { rel: Buffer } from a zip or a folder; rels compared case-insensitively
    const want = new Map(rels.map(r => [r.replace(/\\/g, '/').toLowerCase(), r])), out = {};
    if (fs.statSync(p).isDirectory()) { for (const r of rels) { try { out[r] = await fsp.readFile(path.join(p, r)); } catch (e) {} } return out; }
    if (big) { for (const [n, b] of await readZipEntriesBig(p, n => want.has(n.toLowerCase()))) out[want.get(n.toLowerCase())] = b; return out; }
    const got = await readZipEntries(p, n => want.has(n.toLowerCase()));
    for (const [n, b] of Object.entries(got)) out[want.get(n.toLowerCase())] = b;
    return out;
  }
  ipcMain.handle('modFiles', async (_e, { modsDir, mod, path: p, rels, big }) => {
    const src = p || modPath(modsDir, mod); if (!src) return null;
    const got = await readFrom(src, rels, big), out = {};
    for (const [k, b] of Object.entries(got)) out[k] = new Uint8Array(b);
    return out;
  });

  /* ----- what's in a mod: its shop items (cached by file and date) ----- */
  const cacheFile = () => path.join(app.getPath('userData'), 'mod-details.json');
  let cache = null; const loadCache = () => { if (cache) return cache; try { cache = JSON.parse(fs.readFileSync(cacheFile(), 'utf8')); } catch (e) { cache = {}; } return cache; };
  let saveT = null; const saveCache = () => { clearTimeout(saveT); saveT = setTimeout(() => fsp.writeFile(cacheFile(), JSON.stringify(cache)).catch(() => {}), 800); };
  async function details(p) {
    const st = fs.statSync(p), k = p.toLowerCase(), c = loadCache()[k];
    if (c && c.mtime === st.mtimeMs && c.size === st.size && c.v === 3) return c.d;
    const isDir = st.isDirectory();
    let names = []; if (isDir) { const walk = async (d, b = '') => { for (const e of await fsp.readdir(d, { withFileTypes: true })) { const r = b + e.name; if (e.isDirectory()) await walk(path.join(d, e.name), r + '/'); else names.push(r); } }; await walk(p); }
    else names = (await zipNames(p)).map(n => n.name);
    const md = names.filter(n => /(^|\/)moddesc\.xml$/i.test(n)).sort((a, b) => a.length - b.length)[0];
    const prefix = md ? md.slice(0, md.length - 'modDesc.xml'.length) : '';
    const mdText = md ? text((await readFrom(p, [md]))[md]) || '' : '';
    const items = [...mdText.matchAll(/<storeItem\b[^>]*xmlFilename="([^"]+)"/g)].map(m => m[1].replace(/\\/g, '/'));
    const d = { isMap: /<maps>\s*<map\b/.test(mdText), scripts: /<extraSourceFiles>/.test(mdText) || /<specializations>/.test(mdText), items: [], files: names.length };
    const got = items.length ? await readFrom(p, items.map(i => prefix + i)) : {};
    for (const i of items) {
      const t = text(got[prefix + i]); if (!t) { d.items.push({ xml: i, missing: true }); continue; }
      const sd = (t.match(/<storeData>[\s\S]*?<\/storeData>/) || [''])[0], tag = n => ((sd.match(new RegExp('<' + n + '>\\s*(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?\\s*</' + n + '>')) || [])[1] || '').trim();
      const name = tag('name') || ((sd.match(/<name>\s*<en>\s*([^<]+)/) || [])[1] || '').trim();
      const root = (t.match(/<(vehicle|placeable)\b/) || [])[1] || 'other', img = tag('image');
      d.items.push({ xml: i, kind: root, name, brand: tag('brand'), category: tag('category'), price: +tag('price') || 0, image: img ? (img.startsWith('$') ? img : path.posix.normalize(path.posix.join(path.posix.dirname(i), img))) : '' });
    }
    loadCache()[k] = { mtime: st.mtimeMs, size: st.size, v: 3, d }; saveCache();
    return d;
  }
  ipcMain.handle('modDetails', async (_e, p) => { try { return await details(p); } catch (e) { return { error: e.message, items: [] }; } });
  ipcMain.handle('modDetailsMany', async (e, paths) => { // the whole library: progress goes to the page as it reads
    const out = {}; let i = 0;
    for (const p of paths) { try { out[p] = await details(p); } catch (er) { out[p] = { error: er.message, items: [] }; } if (++i % 10 === 0) e.sender.send('fds-progress', { what: 'details', done: i, total: paths.length }); }
    return out;
  });

  /* ----- maps: read the XML of a map mod, write changed files back (only the changed entries; the rest is copied as it is) ----- */
  ipcMain.handle('mapRead', async (_e, p) => {
    const isDir = fs.statSync(p).isDirectory(), files = {}; let names = [];
    if (isDir) { const walk = async (d, b = '') => { for (const e of await fsp.readdir(d, { withFileTypes: true })) { const r = b + e.name; if (e.isDirectory()) await walk(path.join(d, e.name), r + '/'); else names.push({ name: r, size: (await fsp.stat(path.join(d, e.name))).size }); } }; await walk(p); }
    else names = await zipNames(p);
    const xmls = names.filter(n => /\.xml$/i.test(n.name) && n.size < 8e6).map(n => n.name);
    const got = await readFrom(p, xmls); for (const [k, b] of Object.entries(got)) files[k] = text(b);
    return { names: names.map(n => n.name), files, isDir };
  });
  const EDITS = () => path.join(BACKUPS(), 'Map edits');
  ipcMain.handle('mapWrite', async (_e, { path: p, texts = {}, binaries = {}, remove = [], label = '' }) => {
    if (await gameRunning()) return { error: 'game-running' };
    const isDir = fs.statSync(p).isDirectory(), base = path.basename(p).replace(/\.zip$/i, '');
    const changed = [...Object.keys(texts), ...Object.keys(binaries), ...remove];
    // keep the files as they were (and which ones are new), so this edit can be undone
    const back = path.join(EDITS(), `${base} ${stamp()}`); await fsp.mkdir(back, { recursive: true });
    const before = await readFrom(p, changed, true), added = [];
    for (const r of changed) { if (before[r]) { const t = path.join(back, 'files', r); await fsp.mkdir(path.dirname(t), { recursive: true }); await fsp.writeFile(t, before[r]); } else added.push(r); }
    await fsp.writeFile(path.join(back, 'edit.json'), JSON.stringify({ map: p, label, when: new Date().toISOString(), changed: changed.filter(r => before[r]), added }, null, 1));
    const data = new Map();
    for (const [r, t] of Object.entries(texts)) data.set(r, Buffer.from(t, 'utf8'));
    for (const [r, b] of Object.entries(binaries)) data.set(r, Buffer.from(b));
    for (const r of remove) data.set(r, null);
    if (isDir) {
      for (const [r, b] of data) { const t = path.resolve(p, r); if (!t.startsWith(path.resolve(p) + path.sep)) continue; if (b) { await fsp.mkdir(path.dirname(t), { recursive: true }); await atomicWrite(t, b); } else await fsp.unlink(t).catch(() => {}); }
    } else { const tmp = p + '.saving'; await rewriteZip(p, tmp, data); await fsp.rename(tmp, p); }
    return { ok: true, backupDir: back };
  });
  ipcMain.handle('mapEdits', async (_e, p) => {
    let dirs = []; try { dirs = await fsp.readdir(EDITS()); } catch (e) { return []; }
    const out = [];
    for (const d of dirs) { try { const j = JSON.parse(await fsp.readFile(path.join(EDITS(), d, 'edit.json'), 'utf8')); if (path.resolve(j.map) === path.resolve(p) && !j.undone) out.push({ id: d, ...j }); } catch (e) {} }
    return out.sort((a, b) => b.when.localeCompare(a.when));
  });
  ipcMain.handle('mapUndo', async (_e, id) => { // puts back one edit (the newest first)
    if (await gameRunning()) return { error: 'game-running' };
    const dir = path.join(EDITS(), path.basename(id)), j = JSON.parse(await fsp.readFile(path.join(dir, 'edit.json'), 'utf8')), data = new Map();
    for (const r of j.changed) data.set(r, await fsp.readFile(path.join(dir, 'files', r)));
    for (const r of j.added) data.set(r, null);
    if (fs.statSync(j.map).isDirectory()) { for (const [r, b] of data) { const t = path.join(j.map, r); if (b) await atomicWrite(t, b); else await fsp.unlink(t).catch(() => {}); } }
    else { const tmp = j.map + '.saving'; await rewriteZip(j.map, tmp, data); await fsp.rename(tmp, j.map); }
    j.undone = new Date().toISOString(); await fsp.writeFile(path.join(dir, 'edit.json'), JSON.stringify(j, null, 1));
    return { ok: true };
  });

  /* ----- installing mods: from Downloads or any folder ----- */
  const validName = n => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n);
  const cleanName = n => { let s = n.replace(/\.zip$/i, '').replace(/\s*\(\d+\)$/, '').replace(/[^A-Za-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, ''); if (/^\d/.test(s)) s = 'FS25_' + s; return s || 'FS25_Mod'; };
  async function inspectZip(file) { // what a downloaded zip is: a mod, a zip of mod zips, or a mod inside a folder
    const names = await zipNames(file), r = { file, name: path.basename(file), size: fs.statSync(file).size };
    if (names.some(n => n.name.toLowerCase() === 'moddesc.xml')) {
      const md = text(Object.values(await readZipEntries(file, n => n.toLowerCase() === 'moddesc.xml'))[0]);
      Object.assign(r, { kind: 'mod', title: ((md || '').match(/<title>[\s\S]*?<en>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/en>/) || [])[1] || '', version: ((md || '').match(/<version>\s*([^<]+?)\s*</) || [])[1] || '', isMap: /<maps>\s*<map\b/.test(md || '') });
    } else if (names.some(n => /\.zip$/i.test(n.name))) r.kind = 'pack', r.inner = names.filter(n => /\.zip$/i.test(n.name)).map(n => n.name);
    else { const md = names.find(n => /^[^/]+\/moddesc\.xml$/i.test(n.name)); if (md) { r.kind = 'folder', r.folder = md.name.split('/')[0]; } else r.kind = 'not-a-mod'; }
    r.modName = cleanName(r.kind === 'folder' ? r.folder : r.name); r.renamed = r.modName + '.zip' !== r.name;
    return r;
  }
  ipcMain.handle('downloadsDir', () => app.getPath('downloads'));
  ipcMain.handle('installScan', async (_e, { dir, files, modsDir }) => {
    let list = files || []; if (!files) { try { list = (await fsp.readdir(dir)).filter(n => /\.zip$/i.test(n)).map(n => path.join(dir, n)); } catch (e) { return { error: e.message }; } }
    const out = [];
    for (const f of list) {
      try {
        const r = await inspectZip(f);
        const have = [modsDir, MODS_OFF()].map(d => d && path.join(d, r.modName + '.zip')).find(x => x && fs.existsSync(x));
        if (have) { r.installed = have; r.off = !have.startsWith(modsDir); try { const md = text(Object.values(await readZipEntries(have, n => n.toLowerCase() === 'moddesc.xml'))[0]); r.installedVersion = ((md || '').match(/<version>\s*([^<]+?)\s*</) || [])[1] || ''; } catch (e) {}
          const st = fs.statSync(have); r.same = st.size === r.size; }
        out.push(r);
      } catch (e) { out.push({ file: f, name: path.basename(f), kind: 'broken', error: e.message }); }
    }
    return { list: out };
  });
  ipcMain.handle('installMods', async (_e, { items, modsDir }) => { // items: [{ file, modName, kind, folder, inner, replace }]
    if (await gameRunning()) return { error: 'game-running' };
    return installItems(items, modsDir);
  });
  async function installItems(items, modsDir) {
    const done = [], skipped = [], tmpDir = path.join(app.getPath('temp'), 'fds-install'); await fsp.mkdir(tmpDir, { recursive: true });
    const put = async (srcFile, modName, replace) => {
      const dest = path.join(modsDir, modName + '.zip');
      if (fs.existsSync(dest)) { if (!replace) { skipped.push({ name: modName, why: 'already installed' }); return; } await fsp.mkdir(BACKUPS(), { recursive: true }); await moveAny(dest, path.join(BACKUPS(), `${modName} replaced ${stamp()}.zip`)); }
      const off = path.join(MODS_OFF(), modName + '.zip'); if (fs.existsSync(off) && replace) { await fsp.mkdir(BACKUPS(), { recursive: true }); await moveAny(off, path.join(BACKUPS(), `${modName} replaced ${stamp()}.zip`)); }
      await fsp.copyFile(srcFile, dest + '.saving'); await fsp.rename(dest + '.saving', dest); done.push(modName);
    };
    for (const it of items) {
      try {
        if (it.kind === 'mod') await put(it.file, it.modName, it.replace);
        else if (it.kind === 'pack') { // a zip of mod zips: each inner zip on its own
          const inner = await readZipEntriesBig(it.file, n => /\.zip$/i.test(n));
          for (const [n, b] of inner) { const t = path.join(tmpDir, path.basename(n)); await fsp.writeFile(t, b); const r = await inspectZip(t); if (r.kind === 'mod') await put(t, r.modName, it.replace); else skipped.push({ name: path.basename(n), why: 'not an FS25 mod' }); await fsp.unlink(t).catch(() => {}); }
        } else if (it.kind === 'folder') { // the mod sits one folder down: make a zip with the mod at its top
          const t = path.join(tmpDir, it.modName + '.zip'), data = new Map();
          for (const [n, b] of await readZipEntriesBig(it.file, n => n.startsWith(it.folder + '/'))) data.set(n.slice(it.folder.length + 1), b);
          await writeNewZip(t, data); await put(t, it.modName, it.replace); await fsp.unlink(t).catch(() => {});
        } else skipped.push({ name: it.name || path.basename(it.file), why: 'not an FS25 mod' });
      } catch (e) { skipped.push({ name: path.basename(it.file), why: e.message }); }
    }
    return { done, skipped };
  }

  /* ----- Online mods (only while the Get mods page is open): the official ModHub and itch.io, in their own session ----- */
  const host = u => { try { const x = new URL(u); return x.protocol === 'https:' ? x.hostname.toLowerCase() : ''; } catch (e) { return ''; } };
  const IS_HUB = u => /^(www\.)?farming-simulator\.com$|\.giants-software\.com$/.test(host(u));
  const IS_ITCH = u => /^(.+\.)?itch\.io$|\.itch\.zone$/.test(host(u));
  const IS_ITCH_FILE = u => IS_ITCH(u) || /\.r2\.cloudflarestorage\.com$|\.amazonaws\.com$/.test(host(u)); // where itch.io keeps the files themselves
  const ONLINE_OK = u => IS_HUB(u) || IS_ITCH(u);
  let ses = null;
  const onlineSession = () => ses || (ses = require('electron').session.fromPartition('persist:fds-online'));
  const FAKE = process.env.FDS_HUB_FAKE; // tests only: answers from files in that folder
  const fakeFile = (u, method) => { const U = new URL(u), p = U.pathname, slug = p.split('/').filter(Boolean)[0] || '', sort = (p.match(/^\/game-mods\/([\w-]+)\/tag-/) || [])[1] || 'popular';
    if (p.endsWith('mods.php')) return `list-${U.searchParams.get('filter')}-${U.searchParams.get('page')}.html`;
    if (p.endsWith('mod.php')) return `mod-${U.searchParams.get('mod_id')}.html`;
    if (/^\/game-mods\//.test(p)) return `itch-list-${sort}-${U.searchParams.get('page') || 1}.html`;
    if (/\/download_url$/.test(p)) return `itch-dlurl-${slug}.json`;
    if (/\/download\//.test(p)) return `itch-download-${slug}.html`;
    if (/\/file\/\d+$/.test(p)) return `itch-file-${p.split('/').pop()}.json`;
    if (IS_ITCH(u) && U.hostname.split('.').length === 3 && /\.itch\.io$/.test(U.hostname) && p.split('/').filter(Boolean).length === 1 && method !== 'POST') return `itch-game-${slug}.html`;
    return path.basename(p); };
  const onlineFetch = async (u, opts = {}, ok = ONLINE_OK) => {
    if (!ok(u)) throw new Error('Not an address this page goes to');
    if (FAKE) { const p = path.join(FAKE, fakeFile(u, opts.method)); if (!fs.existsSync(p)) throw new Error('answered 404 (' + path.basename(p) + ')'); return new Response(fs.readFileSync(p), { headers: { 'content-length': String(fs.statSync(p).size) } }); }
    // ModHub's picture and file servers answer only requests that come "from" ModHub, like a browser's do
    const ref = IS_HUB(u) ? { Referer: 'https://www.farming-simulator.com/' } : {};
    const r = await onlineSession().fetch(u, { ...opts, referrerPolicy: 'unsafe-url', headers: { 'Accept-Language': 'en', ...ref, ...(opts.headers || {}) } });
    if (!r.ok) throw new Error((IS_HUB(u) ? 'ModHub' : 'itch.io') + ' answered ' + r.status); return r;
  };
  const page = async u => ({ html: await (await onlineFetch(u)).text() });
  const wrap = f => async (...a) => { try { return await f(...a); } catch (e) { return { error: e.message }; } };
  ipcMain.handle('hubList', wrap((_e, { filter = 'latest', page: n = 0 }) => page(`https://www.farming-simulator.com/mods.php?title=fs2025&filter=${encodeURIComponent(filter)}&page=${+n || 0}&lang=en`)));
  ipcMain.handle('hubMod', wrap((_e, id) => page(`https://www.farming-simulator.com/mod.php?mod_id=${+id}&title=fs2025&lang=en`)));
  const ITCH_SORTS = { popular: '', newest: 'newest/', 'top-rated': 'top-rated/', free: 'free/', 'newest-free': 'newest/free/' };
  ipcMain.handle('itchList', wrap((_e, { sort = 'newest', page: n = 1 }) => page(`https://itch.io/game-mods/${ITCH_SORTS[sort] ?? 'newest/'}tag-farming-simulator-25${+n > 1 ? '?page=' + (+n) : ''}`)));
  const itchGame = u => { if (!/\.itch\.io$/.test(host(u))) throw new Error('Not an itch.io page'); const x = new URL(u); return `https://${x.hostname}/${x.pathname.split('/').filter(Boolean)[0]}`; };
  ipcMain.handle('itchGame', wrap((_e, u) => page(itchGame(u))));
  // "Name your own price" pages: the same "No thanks, just take me to the downloads" a browser gets
  ipcMain.handle('itchDownloadPage', wrap(async (_e, u) => {
    const g = itchGame(u), r = await (await onlineFetch(g + '/download_url', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' }, body: '' })).json();
    if (!r.url || host(r.url) !== host(g)) throw new Error(r.errors ? [].concat(r.errors).join(' ') : 'itch.io didn’t offer a free download');
    return { html: (await page(r.url)).html, key: (r.url.match(/\/download\/([^/?#]+)/) || [])[1] || '' };
  }));
  const imgCache = new Map();
  ipcMain.handle('hubImage', async (_e, u) => {
    if (imgCache.has(u)) return imgCache.get(u);
    try { const b = new Uint8Array(await (await onlineFetch(u)).arrayBuffer()); if (imgCache.size > 400) imgCache.delete(imgCache.keys().next().value); imgCache.set(u, b); return b; } catch (e) { return null; }
  });
  ipcMain.handle('hubOpen', (_e, u) => { if (/^https:\/\//i.test(u || '')) shell.openExternal(u); });
  async function fetchAndInstall(e, r, nameHint, modsDir, title) {
    const dir = path.join(app.getPath('temp'), 'fds-online'); await fsp.mkdir(dir, { recursive: true });
    const name = (nameHint || 'mod.zip').replace(/[^\w.()\- ]+/g, '_'), file = path.join(dir, /\.zip$/i.test(name) ? name : name + '.zip');
    try {
      const total = +r.headers.get('content-length') || 0, out = fs.createWriteStream(file), reader = r.body.getReader(); let got = 0, last = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break; got += value.length; if (!out.write(Buffer.from(value))) await new Promise(res => out.once('drain', res));
        if (Date.now() - last > 200) { last = Date.now(); e.sender.send('fds-progress', { what: 'download', done: got, total, name: title || name }); } }
      await new Promise(res => out.end(res));
      const info = await inspectZip(file).catch(() => ({ kind: 'bad' }));
      if (!['mod', 'pack', 'folder'].includes(info.kind)) return { error: /\.(rar|7z)$/i.test(nameHint || '') ? 'It’s a ' + nameHint.split('.').pop().toUpperCase() + ' file, not a zip: open it in your browser and unpack it yourself' : 'The download isn’t an FS25 mod zip' };
      const res = await installItems([{ file, name: info.name, kind: info.kind, modName: info.modName, folder: info.folder, inner: info.inner, replace: true }], modsDir);
      return { ...res, modName: info.modName, version: info.version };
    } finally { fsp.unlink(file).catch(() => {}); }
  }
  ipcMain.handle('hubDownload', wrap(async (e, { url, modsDir, title }) => {
    if (!IS_HUB(url)) return { error: 'Not a ModHub download' };
    if (await gameRunning()) return { error: 'game-running' };
    return fetchAndInstall(e, await onlineFetch(url), decodeURIComponent(new URL(url).pathname.split('/').pop() || 'mod.zip'), modsDir, title);
  }));
  ipcMain.handle('itchDownload', wrap(async (e, { url, uploadId, key, name, modsDir, title }) => {
    const g = itchGame(url); if (!/^\d+$/.test(String(uploadId))) return { error: 'No such file' };
    if (await gameRunning()) return { error: 'game-running' };
    const q = key ? `?source=game_download&key=${encodeURIComponent(key)}` : '?source=view_game&as_props=1&after_download_lightbox=true';
    const r = await (await onlineFetch(`${g}/file/${uploadId}${q}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' }, body: '' })).json();
    if (!r.url) return { error: r.errors ? [].concat(r.errors).join(' ') : 'itch.io didn’t hand over the file' };
    if (r.external || !IS_ITCH_FILE(r.url)) return { external: r.url };
    return fetchAndInstall(e, await onlineFetch(r.url, {}, IS_ITCH_FILE), name, modsDir, title);
  }));
  function readZipEntriesBig(file, want = () => true) { // entries of any size (re-packing a wrapped mod)
    return new Promise((resolve, reject) => yauzl.open(file, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err) return reject(err); const out = new Map(); zip.readEntry();
      zip.on('entry', e => { if (/\/$/.test(e.fileName) || !want(e.fileName)) return zip.readEntry(); zip.openReadStream(e, (e2, rs) => { if (e2) return reject(e2); const ch = []; rs.on('data', c => ch.push(c)); rs.on('end', () => { out.set(e.fileName, Buffer.concat(ch)); zip.readEntry(); }); }); });
      zip.on('end', () => resolve(out)); zip.on('error', reject);
    }));
  }
  async function writeNewZip(dest, data) { // a fresh zip from { name: Buffer }
    const empty = dest + '.empty.zip', eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); await fsp.writeFile(empty, eocd);
    await rewriteZip(empty, dest, data); await fsp.unlink(empty).catch(() => {});
  }

  /* ----- copying mods to another PC / a USB drive ----- */
  ipcMain.handle('copyMods', async (e, { names, modsDir, to, setName, set }) => {
    if (!to || !fs.existsSync(to)) return { error: 'That folder isn’t there' };
    const done = [], same = [], missing = []; let i = 0;
    for (const n of names) {
      const src = modPath(modsDir, n.replace(/\.zip$/i, '')); if (!src) { missing.push(n); continue; }
      const dest = path.join(to, path.basename(src));
      try {
        const a = fs.statSync(src); if (fs.existsSync(dest) && !a.isDirectory() && fs.statSync(dest).size === a.size) same.push(n);
        else { if (a.isDirectory()) await fsp.cp(src, dest, { recursive: true }); else { await fsp.copyFile(src, dest + '.copying'); await fsp.rename(dest + '.copying', dest); } done.push(n); }
      } catch (er) { missing.push(n + ' (' + er.message + ')'); }
      e.sender.send('fds-progress', { what: 'copy', done: ++i, total: names.length, name: n });
    }
    if (setName) await fsp.writeFile(path.join(to, 'Farm Decal Swapper mod set.json'), JSON.stringify({ name: setName, mods: set || names.map(n => n.replace(/\.zip$/i, '')) }, null, 1));
    return { done, same, missing };
  });
  ipcMain.handle('readSetFile', async (_e, dir) => { try { return JSON.parse(await fsp.readFile(path.join(dir, 'Farm Decal Swapper mod set.json'), 'utf8')); } catch (e) { return null; } });
  ipcMain.handle('pickFiles', async (_e, { title, filters }) => { const r = await dialog.showOpenDialog(win(), { title, filters, properties: ['openFile', 'multiSelections'] }); return r.canceled ? [] : r.filePaths; });

  return { rewriteZip, crc32 };
};
module.exports.rewriteZip = rewriteZip;
module.exports.crc32 = crc32;
