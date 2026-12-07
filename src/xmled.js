/* XEd: small, layout-keeping edits to XML text (set an attribute, set a value, remove or add an element), built on Specs.scan. */
'use strict';
const XEd = (() => {
const esc = v => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unesc = v => String(v).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** A document: parse once, queue edits, then text() applies them (from the end, so positions stay right). */
function doc(text) {
  const els = Specs.scan(text), edits = [];
  const root = els.find(e => !e.parent);
  const api = {
    text: () => { let t = text; for (const e of edits.slice().sort((a, b) => b.at - a.at || b.end - a.end)) t = t.slice(0, e.at) + e.s + t.slice(e.end); return t; },
    changed: () => edits.length > 0,
    els, root,
    all: (pathRe) => els.filter(e => (typeof pathRe === 'string' ? e.path === pathRe || e.path.endsWith('/' + pathRe) : pathRe.test(e.path))),
    first: p => api.all(p)[0] || null,
    kids: (el, name) => el ? el.kids.filter(k => !name || k.name === name) : [],
    attr: (el, n) => el && el.attrs.has(n) ? unesc(el.attrs.get(n).value) : null,
    inner: el => el && !el.self && el.closeStart != null ? text.slice(el.end, el.closeStart) : '',
    value: el => api.inner(el).replace(/^\s*(<!\[CDATA\[)?/, '').replace(/(\]\]>)?\s*$/, '').trim(),
    setAttr(el, n, v) {
      const a = el.attrs.get(n), s = esc(v);
      if (a) { if (a.value !== s) edits.push({ at: a.start, end: a.end, s }); return; }
      let at = el.end - (el.self ? 2 : 1); while (/\s/.test(text[at - 1])) at--;
      edits.push({ at, end: at, s: ` ${n}="${s}"` });
    },
    setValue(el, v) { // leaf element text
      const s = esc(v);
      if (el.self) { edits.push({ at: el.start, end: el.end, s: `<${el.name}${text.slice(el.start + 1 + el.name.length, el.end - 2).replace(/\s+$/, '')}>${s}</${el.name}>` }); return; }
      const inner = api.inner(el), lead = inner.match(/^\s*/)[0].length, trail = inner.match(/\s*$/)[0].length;
      edits.push({ at: el.end + lead, end: el.closeStart - trail, s });
    },
    remove(el) {
      let at = el.start, end = el.self ? el.end : el.closeEnd;
      const ls = text.lastIndexOf('\n', at - 1) + 1; if (/^[ \t]*$/.test(text.slice(ls, at))) at = ls;
      const nl = text.slice(end).match(/^[ \t]*\r?\n/); if (nl && at === ls) end += nl[0].length;
      edits.push({ at, end, s: '' });
    },
    replaceEl(el, s) { edits.push({ at: el.start, end: el.self ? el.end : el.closeEnd, s }); },
    indentOf(el) { const ls = text.lastIndexOf('\n', el.start - 1) + 1; return text.slice(ls, el.start).match(/^[ \t]*/)[0]; },
    /** Adds xml as the last child of parent, indented like its children. */
    append(parent, xml) {
      const nl = text.includes('\r\n') ? '\r\n' : '\n', k = parent.kids[parent.kids.length - 1], ind = k ? api.indentOf(k) : api.indentOf(parent) + '    ';
      if (parent.self) { edits.push({ at: parent.start, end: parent.end, s: text.slice(parent.start, parent.end - 2).replace(/\s+$/, '') + '>' + nl + ind + xml + nl + api.indentOf(parent) + `</${parent.name}>` }); return; }
      let at = parent.closeStart; while (at > parent.end && /\s/.test(text[at - 1])) at--;
      edits.push({ at, end: at, s: nl + ind + xml });
    },
  };
  return api;
}
return { doc, esc, unesc };
})();
if (typeof module !== 'undefined') module.exports = XEd;
