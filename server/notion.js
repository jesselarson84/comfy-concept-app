// notion.js - COMFY-631: the person's own Notion, read and written by the PC (no SDK, plain fetch).
// -----------------------------------------------------------------------------
// The key is a personal access token the person makes in Notion and pastes into Settings. It is kept in
// data/notion-key.json on this PC, sent only to Notion, and never shown again (pages hear "saved" or not).
//   lists(q)          every table the key can see, with the pages it sits in
//   find(link)        the table(s) behind a pasted link (a table, or a page with tables on it)
//   table(id)         one table: its name, columns and the page it is on
//   rows(id)          every row, as plain text per column
//   style(table)      the "Style:" line of its page, else the text of an "Art style" page
//   mark(...)         writes the Comfy column (added when missing); nothing else of a row is touched
//   write(...)        writes cells the person changed in the app, only when they asked for that
// Limits: Notion allows 180 requests a minute: at most 3 run at once, and a "wait" answer is waited out.
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { RESULT_COLUMN, idFromLink, dashed, styleLine, stylePage } from '../app/js/lib/notion-rows.js';

const VERSION = '2026-12-01';
const err = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const MAX_ROWS = 500;
export const RESULT_OPTIONS = [{ name: 'Queued', color: 'blue' }, { name: 'Done', color: 'green' }, { name: 'Failed', color: 'red' }];

export class NotionKey {
  constructor(dataDir) { this.file = path.join(dataDir, 'notion-key.json'); }
  get() { try { const k = JSON.parse(fs.readFileSync(this.file, 'utf8')).key; return typeof k === 'string' && k ? k : null; } catch { return null; } }
  set(key) {
    const tmp = this.file + '.tmp';
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ key, savedAt: new Date().toISOString() }), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
  remove() { try { fs.unlinkSync(this.file); } catch {} }
}

const text = (rich) => (Array.isArray(rich) ? rich.map((t) => t.plain_text ?? t.text?.content ?? '').join('') : '');
/** A cell as plain text (files, people and relations are not text). */
export function cellText(p) {
  const v = p?.[p?.type];
  switch (p?.type) {
    case 'title': case 'rich_text': return text(v);
    case 'number': return v == null ? '' : String(v);
    case 'select': case 'status': return v?.name || '';
    case 'multi_select': return (v || []).map((x) => x.name).join(', ');
    case 'url': case 'email': case 'phone_number': return v || '';
    case 'checkbox': return v ? 'Yes' : '';
    case 'unique_id': return v?.number == null ? '' : `${v.prefix ? `${v.prefix}-` : ''}${v.number}`;
    case 'formula': return v?.type === 'string' ? v.string || '' : v?.type === 'number' && v.number != null ? String(v.number) : '';
    default: return '';
  }
}
const isPic = (name) => /\.(png|jpe?g|webp)$/i.test(String(name).split('?')[0]);
/** The pictures of a files or link cell: [{ name, url }]. */
export function cellFiles(p) {
  const list = p?.type === 'url' ? [{ name: String(p.url || '').split('?')[0].split('/').pop(), url: p.url }] : p?.type === 'files' ? (p.files || []).map((f) => ({ name: f.name, url: f.file?.url || f.external?.url })) : [];
  return list.filter((f) => /^https?:\/\//.test(f.url || '') && (isPic(f.name) || isPic(f.url))).map((f) => ({ name: f.name || 'picture', url: f.url }));
}
/** Text for one cell in the shape Notion wants for its column, or null when it cannot hold it. */
export function cellValue(type, v) {
  const s = String(v ?? '');
  const rich = () => (s ? s.match(/[\s\S]{1,1900}/g).map((content) => ({ type: 'text', text: { content } })) : []);
  if (type === 'rich_text' || type === 'title') return { [type]: rich() };
  if (type === 'number') { const n = Number(s); return s === '' ? { number: null } : Number.isFinite(n) ? { number: n } : null; }
  if (type === 'select') return { select: s ? { name: s.replace(/,/g, ' ').slice(0, 100) } : null };
  return null;
}

export function createNotion({ dataDir, baseURL = 'https://api.notion.com', fetchImpl = fetch, log = () => {}, now = Date.now, sleep = wait, timeoutMs = 30000 }) {
  const keys = new NotionKey(dataDir);
  let running = 0; const line = [];
  const slot = async () => { if (running >= 3) await new Promise((r) => line.push(r)); running++; };
  const free = () => { running--; line.shift()?.(); };

  /** One request. again: may be sent twice without harm (reads, and writes that set a value). */
  async function call(method, route, { body, query, key = keys.get(), again = true } = {}) {
    if (!key) throw err(409, 'Notion is not connected yet. Add your Notion key in Settings.', { code: 'no-key' });
    const q = new URLSearchParams(); for (const [k, v] of Object.entries(query || {})) for (const x of [v].flat()) q.append(k, x);
    const url = `${baseURL}/v1/${route}${q.size ? `?${q}` : ''}`;
    await slot();
    try {
      for (let i = 0; ; i++) {
        let r;
        try {
          r = await fetchImpl(url, { method, headers: { Authorization: `Bearer ${key}`, 'Notion-Version': VERSION, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
        } catch (e) {
          if (again && i < 2) { await sleep(500 * (i + 1)); continue; }
          throw err(503, 'Notion could not be reached. Check the PC\'s internet connection.', { code: 'away' });
        }
        const d = await r.json().catch(() => ({}));
        if (r.ok) return d;
        if ((r.status === 429 || r.status === 529) && i < 4) { await sleep(Math.min(30, Number(r.headers.get('retry-after')) || 1 + i) * 1000); continue; }
        if (again && [500, 502, 503, 504].includes(r.status) && i < 2) { await sleep(700 * (i + 1)); continue; }
        if (r.status === 401) throw err(401, 'Notion did not accept the key. It may have expired: make a new one and add it in Settings.', { code: 'bad-key' });
        if (r.status === 403) throw err(403, 'The Notion key is not allowed to do that. Make one with the Notion API capability.', { code: 'not-allowed' });
        if (r.status === 404) throw err(404, 'Notion does not show that page to this key.', { code: 'not-found' });
        if (r.status === 429 || r.status === 529) throw err(429, 'Notion asks to wait a moment. Try again in a minute.', { code: 'busy' });
        log(`notion: ${method} ${route.split('/')[0]} answered ${r.status} ${d.code || ''}`); // never the key, never a cell
        throw err(r.status >= 500 ? 502 : 400, `Notion: ${String(d.message || `answered ${r.status}`).slice(0, 200)}`);
      }
    } finally { free(); }
  }
  async function all(method, route, { body = {}, query, max = 1000 } = {}) {
    const out = []; let cursor;
    do {
      const page = { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) };
      const d = await call(method, route, method === 'GET' ? { query: { ...query, ...page } } : { query, body: { ...body, ...page } });
      out.push(...(d.results || []));
      cursor = d.has_more ? d.next_cursor : null;
    } while (cursor && out.length < max);
    return { results: out.slice(0, max), more: !!cursor || out.length > max };
  }

  async function connect(raw) {
    const key = String(raw || '').trim();
    if (key.length < 20 || key.length > 400 || /\s/.test(key)) throw err(400, 'That does not look like a Notion key');
    await call('GET', 'users/me', { key }); // 401 says it is wrong before it is kept
    keys.set(key); places.clear(); tables.clear();
  }

  // ---- where a table sits ------------------------------------------------------------
  const places = new Map(); // page / database / block id -> { at, title, parent }
  const tables = new Map(); // data source id -> { at, d }
  const FRESH = 5 * 60000;
  const parentOf = (p) => (!p ? null : p.type === 'workspace' || p.workspace ? null : { type: p.type.replace(/_id$/, ''), id: p[p.type] });
  async function place({ type, id }) {
    const hit = places.get(id);
    if (hit && now() - hit.at < FRESH) return hit.v;
    const v = (async () => {
      const route = { page: 'pages', database: 'databases', block: 'blocks', data_source: 'data_sources' }[type];
      if (!route) return { title: '', parent: null };
      const d = await call('GET', `${route}/${id}`);
      const title = type === 'page' ? text(Object.values(d.properties || {}).find((x) => x.type === 'title')?.title) : ''; // blocks and tables in between are not named
      return { title, parent: parentOf(type === 'data_source' ? d.database_parent || d.parent : d.parent), id, type };
    })().catch(() => ({ title: '', parent: null, id, type }));
    places.set(id, { at: now(), v });
    return v;
  }
  /** The pages above a table, outermost first: [{ id, title }]. */
  async function pathOf(parent) {
    const out = [];
    for (let p = parent, i = 0; p && i < 12; i++) { const x = await place(p); if (x.type === 'page' && x.title) out.unshift({ id: x.id, title: x.title }); p = x.parent; }
    return out;
  }
  async function listOf(d) {
    const up = await pathOf(parentOf(d.database_parent || d.parent));
    return { id: d.id, title: text(d.title) || text(d.name) || up.at(-1)?.title || 'Untitled list', path: up.map((x) => x.title), page: up.at(-1)?.id || null, url: d.url || null, edited: d.last_edited_time || null };
  }

  async function lists(query = '') {
    const { results } = await all('POST', 'search', { body: { ...(query ? { query: String(query).slice(0, 100) } : {}), filter: { property: 'object', value: 'data_source' }, sort: { timestamp: 'last_edited_time', direction: 'descending' } }, max: 100 });
    return Promise.all(results.filter((d) => !d.in_trash).map(listOf));
  }
  async function source(id, { fresh = false } = {}) {
    const hit = tables.get(id);
    if (hit && !fresh && now() - hit.at < 60000) return hit.d;
    const d = await call('GET', `data_sources/${id}`);
    tables.set(id, { at: now(), d });
    return d;
  }
  /** -> { id, title, path, page, url, columns: [{ name, type, options }] } */
  async function table(id, o) {
    const d = await source(id, o);
    return { ...await listOf(d), columns: Object.entries(d.properties || {}).map(([name, p]) => ({ name, type: p.type, options: (p[p.type]?.options || []).map((x) => x.name) })) };
  }
  async function find(link) {
    const id = idFromLink(link);
    if (!id) throw err(400, 'That is not a Notion link');
    const gone = (e) => { if (e.status === 404 || e.status === 400) return null; throw e; };
    const ds = await call('GET', `data_sources/${id}`).catch(gone);
    if (ds) return [await listOf(ds)];
    const db = await call('GET', `databases/${id}`).catch(gone);
    const from = async (d) => Promise.all((d.data_sources || []).map(async (x) => listOf(await source(x.id))));
    if (db) return from(db);
    if (!await call('GET', `pages/${id}`).catch(gone)) throw err(404, 'Notion does not show that page to this key.');
    // a page: the tables on it, also inside toggles and columns
    const out = [];
    const look = async (block, deep) => {
      const { results } = await all('GET', `blocks/${block}/children`, { max: 500 });
      for (const b of results) {
        if (b.type === 'child_database') { const d = await call('GET', `databases/${b.id}`).catch(gone); if (d) out.push(...await from(d)); } else if (b.has_children && deep < 3 && b.type !== 'child_page') await look(b.id, deep + 1);
      }
    };
    await look(id, 0);
    if (!out.length) throw err(404, 'There is no list on that page');
    return out;
  }

  const counts = new Map();
  /** How many rows a list has: { rows, more }. */
  async function count(id) {
    const hit = counts.get(id);
    if (hit && now() - hit.at < FRESH) return hit.v;
    const { results, more } = await all('POST', `data_sources/${id}/query`, { query: { filter_properties: 'title' }, body: { result_type: 'page' }, max: MAX_ROWS });
    const v = { rows: results.length, more };
    counts.set(id, { at: now(), v });
    return v;
  }
  /** -> { rows: [{ id, url, values, refs }], more } in the order they were made. columns: the ones to read. */
  async function rows(id, columns) {
    const { results, more } = await all('POST', `data_sources/${id}/query`, { query: { filter_properties: columns.length ? columns : 'title' }, body: { result_type: 'page', sorts: [{ timestamp: 'created_time', direction: 'ascending' }] }, max: MAX_ROWS });
    const list = results.filter((p) => p.object === 'page' && !p.in_trash).map((p) => {
      const cells = Object.entries(p.properties || {});
      return { id: p.id, url: p.url, values: Object.fromEntries(cells.map(([k, v]) => [k, cellText(v)])), refs: Object.fromEntries(cells.map(([k, v]) => [k, cellFiles(v)]).filter(([, f]) => f.length)) };
    });
    counts.set(id, { at: now(), v: { rows: list.length, more } });
    return { rows: list, more };
  }
  /** -> { line } ready to use, or { text } of an art style page (to be boiled down), or {}. */
  async function style(page) {
    if (!page) return {};
    const md = async (id) => String((await call('GET', `pages/${id}/markdown`)).markdown || '');
    const own = await md(page), line_ = styleLine(own);
    if (line_) return { line: line_ };
    const sub = stylePage(own);
    if (!sub) return {};
    const art = await md(sub);
    return styleLine(art) ? { line: styleLine(art) } : { text: art.slice(0, 20000) };
  }

  /** The Comfy column, added when the table has none. -> its type */
  async function resultColumn(id) {
    let d = await source(id, { fresh: true });
    if (!d.properties?.[RESULT_COLUMN]) { d = await call('PATCH', `data_sources/${id}`, { body: { properties: { [RESULT_COLUMN]: { select: { options: RESULT_OPTIONS } } } } }); tables.set(id, { at: now(), d }); }
    return d.properties?.[RESULT_COLUMN]?.type || 'select';
  }
  /** Writes the result of one row: 'Queued' | 'Done' | 'Failed' | '' (blank again). */
  async function mark(page, value, type = 'select') {
    const v = cellValue(type, value);
    if (!v) throw err(400, `The ${RESULT_COLUMN} column of that list is a "${type}" column. Rename it, and the app adds its own.`);
    await call('PATCH', `pages/${page}`, { body: { properties: { [RESULT_COLUMN]: v }, notifications: { mode: 'silent' } } });
  }
  /** cells: { column: text }. Columns that cannot hold text are left alone. -> the columns written */
  async function write(id, page, cells) {
    const d = await source(id), props = {};
    for (const [k, v] of Object.entries(cells)) { const x = k !== RESULT_COLUMN && d.properties?.[k] && cellValue(d.properties[k].type, v); if (x) props[k] = x; }
    if (Object.keys(props).length) await call('PATCH', `pages/${page}`, { body: { properties: props } });
    return Object.keys(props);
  }
  /** One row's reference picture, read again (Notion's file links last an hour). -> { buf, type } */
  async function picture(page, column) {
    const p = await call('GET', `pages/${page}`, { query: { filter_properties: column } });
    const f = cellFiles(p.properties?.[column])[0];
    if (!f) throw err(404, 'That row has no reference picture any more');
    if (!f.url.startsWith('https://') && !f.url.startsWith(baseURL)) throw err(400, 'The reference picture is not on a safe (https) address');
    const r = await fetchImpl(f.url, { signal: AbortSignal.timeout(60000) }).catch(() => null);
    const type = String(r?.headers.get('content-type') || '').split(';')[0];
    if (!r?.ok || !/^image\/(png|jpeg|webp)$/.test(type)) throw err(502, 'The reference picture could not be loaded from Notion');
    if (Number(r.headers.get('content-length')) > 40e6) throw err(413, 'The reference picture is too large');
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 40e6) throw err(413, 'The reference picture is too large');
    return { buf, type };
  }

  return { hasKey: () => !!keys.get(), connect, disconnect: () => { keys.remove(); places.clear(); tables.clear(); counts.clear(); }, lists, find, table, count, rows, style, resultColumn, mark, write, picture, dashed };
}
