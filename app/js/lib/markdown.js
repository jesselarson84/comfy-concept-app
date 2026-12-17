// markdown.js - batch 40: a small, safe markdown for Claude's replies.
// parseMarkdown(text) -> blocks; the caller builds DOM nodes from them (never innerHTML), so
// nothing in a reply can inject HTML. Supported: **bold**, *italic*, `code`, ``` fenced code ```,
// - / * bullets, 1. numbered lists, [text](https://...) and bare http(s) links.
// Block: { t:'p', c:[inline] } | { t:'code', text } | { t:'ul'|'ol', items:[[inline]] }
// Inline: { t:'text', s } | { t:'b'|'i', c:[inline] } | { t:'code', s } | { t:'a', href, s }

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+?\*\*)|(\*[^*\s][^*\n]*?\*)|(\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

/** Only http(s) links are ever made. */
export const safeHref = (u) => (/^https?:\/\/[^\s"'<>]+$/i.test(String(u || '')) ? String(u) : null);

export function parseInline(src, depth = 0) {
  const out = [];
  const s = String(src ?? '');
  let last = 0;
  const re = new RegExp(INLINE.source, 'g'); // own lastIndex: the bold branch recurses
  for (let m; (m = re.exec(s));) {
    if (m.index > last) out.push({ t: 'text', s: s.slice(last, m.index) });
    if (m[1]) out.push({ t: 'code', s: m[1].slice(1, -1) });
    else if (m[2]) out.push({ t: 'b', c: depth ? [{ t: 'text', s: m[2].slice(2, -2) }] : parseInline(m[2].slice(2, -2), 1) });
    else if (m[3]) out.push({ t: 'i', c: [{ t: 'text', s: m[3].slice(1, -1) }] });
    else if (m[4]) { const href = safeHref(m[6]); out.push(href ? { t: 'a', href, s: m[5] } : { t: 'text', s: m[0] }); }
    else if (m[7]) { const href = safeHref(m[7]); out.push(href ? { t: 'a', href, s: m[7] } : { t: 'text', s: m[0] }); }
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ t: 'text', s: s.slice(last) });
  return out;
}

export function parseMarkdown(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let para = [];
  let list = null;
  const flushPara = () => { if (para.length) { blocks.push({ t: 'p', c: parseInline(para.join('\n')) }); para = []; } };
  const flushList = () => { if (list) { blocks.push(list); list = null; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flushPara(); flushList();
      const body = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) body.push(lines[i]);
      blocks.push({ t: 'code', text: body.join('\n') });
      continue;
    }
    const ul = /^\s*[-*•]\s+(.*)$/.exec(line), ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      flushPara();
      const t = ul ? 'ul' : 'ol';
      if (!list || list.t !== t) { flushList(); list = { t, items: [] }; }
      list.items.push(parseInline((ul || ol)[1]));
      continue;
    }
    if (!line.trim()) { flushPara(); flushList(); continue; }
    flushList();
    para.push(line);
  }
  flushPara(); flushList();
  return blocks;
}
