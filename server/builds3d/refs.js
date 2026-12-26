// refs.js - finds real pictures of the kind of item a 3D build is about (COMFY-617), to fill in its hidden parts.
// -----------------------------------------------------------------------------
// Asks two open picture libraries, Openverse and Wikimedia Commons (no key needed). Only the plain kind of object that
// the local AI named goes out ("wooden armchair back view"): never the person's picture, or what they typed.
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';

const UA = { 'User-Agent': 'reference-picture-search/1.0' };
const clean = (s, n) => String(s ?? '').replace(/^File:/, '').replace(/\.\w{3,4}$/, '').replace(/[_\s]+/g, ' ').trim().slice(0, n);

/** The searches for one kind of object. */
export function searchesFor(type, hidden = []) {
  const t = clean(type, 60).toLowerCase(), first = hidden.map((h) => clean(h?.part ?? h, 40).toLowerCase()).find(Boolean);
  return [`${t} side view`, `${t} back view`, `${t} underside`, ...(first ? [`${t} ${first}`] : []), `${t} drawing`, t].slice(0, 6);
}

// A library that is busy says so instead of answering: that is not "nothing found". Openverse then closes for hours, so it is left alone.
let openverseBack = 0;
const pause = (ms, signal) => new Promise((ok, no) => { const t = setTimeout(ok, ms); signal?.addEventListener('abort', () => { clearTimeout(t); no(signal.reason); }, { once: true }); });

async function openverse(q, fetchImpl, signal) {
  if (Date.now() < openverseBack) return [];
  const r = await fetchImpl(`https://api.openverse.org/v1/images/?${new URLSearchParams({ q, page_size: '12' })}`, { headers: UA, signal });
  if (r.status === 429) openverseBack = Date.now() + 3600e3;
  if (!r.ok) return [];
  return ((await r.json()).results || []).map((x) => ({ url: x.thumbnail || x.url, caption: clean(x.title, 80) }));
}
async function commons(q, fetchImpl, signal, wait = 1500) {
  let j = null;
  for (let n = 0; n < 4 && !j; n++) {
    await pause(n ? wait * n : wait / 5, signal);
    const r = await fetchImpl(`https://commons.wikimedia.org/w/api.php?${new URLSearchParams({ action: 'query', format: 'json', generator: 'search', gsrsearch: `filetype:bitmap|drawing ${q}`, gsrnamespace: '6', gsrlimit: '10', prop: 'imageinfo', iiprop: 'url|mime', iiurlwidth: '640' })}`, { headers: UA, signal });
    if (r.status !== 429 && !r.ok) return [];
    const got = r.status === 429 ? null : await r.json();
    if (got && !got.error) j = got;
  }
  return Object.values(j?.query?.pages || {}).sort((a, b) => (a.index || 0) - (b.index || 0))
    .map((p) => ({ url: p.imageinfo?.[0]?.thumburl, caption: clean(p.title, 80) }));
}

/** Both libraries; a phrase that finds little is asked again without its first describing word. */
async function search(q, fetchImpl, signal, seen, wait) {
  const out = [], named = {}; // one series of photos must not fill the whole search: two of a title at most
  for (let words = q.split(' '), tries = 0; tries < 3 && words.length && out.length < 8; words = words.slice(1), tries++) {
    const got = await Promise.all([openverse, commons].map((f) => f(words.join(' '), fetchImpl, signal, wait).catch(() => [])));
    for (let i = 0; i < 12; i++) for (const list of got) { const x = list[i]; if (x?.url && /^https:\/\//.test(x.url) && !seen.has(x.url) && (!x.caption || (named[x.caption] = (named[x.caption] || 0) + 1) <= 2)) { seen.add(x.url); out.push(x); } }
    if (words.length <= 2) break;
  }
  return out.slice(0, 16);
}

/** Saves what is found as <dir>/<search>/<n>.jpg + captions.json. -> how many pictures. Nothing found is no error. */
export async function findRefs({ type, hidden, dir, signal, fetchImpl = fetch, onSearch = () => {}, wait }) {
  const seen = new Set(); let total = 0;
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [i, q] of searchesFor(type, hidden).entries()) {
    if (signal?.aborted) throw new Error('stopped');
    onSearch(i);
    const limit = () => AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]);
    const found = await search(q, fetchImpl, limit(), seen, wait), to = path.join(dir, String(i)), captions = {};
    fs.mkdirSync(to, { recursive: true });
    await Promise.all(found.map(async (x, n) => {
      try {
        const r = await fetchImpl(x.url, { headers: UA, signal: limit() });
        if (!r.ok || !/^image\/(jpeg|png|webp)/.test(r.headers.get('content-type') || '')) return;
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length < 2000 || buf.length > 12e6) return;
        fs.writeFileSync(path.join(to, `${n}.jpg`), buf); // Pillow looks at the content, not the name
        captions[`${n}.jpg`] = x.caption; total++;
      } catch { /* one picture less */ }
    }));
    fs.writeFileSync(path.join(to, 'captions.json'), JSON.stringify(captions));
  }
  return total;
}
