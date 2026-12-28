// mock-notion.js - a fake Notion API (version 2026-12-01) for tests and mockups: the real one is never called.
//   users/me, search, data_sources/<id> (GET, PATCH, query), databases/<id>, pages/<id> (GET, PATCH, markdown), blocks/<id>/children
// It holds one made-up workspace: page "Night Harbor" with an "Asset list" (a clean list with a Style: line),
// and page "Assets and Status" with two tables made by hand (a Notes column, no Style line, a child page "Art style").
// Helpers for tests: m.requests, m.fail = (method, path) => status, m.cell(name, column), m.db.
import http from 'node:http';
import { readBody } from '../server/multipart.js';
import { encodePng } from '../scripts/png.js';

export const NOTION_TEST_KEY = 'ntn_test_key_made_up_for_tests_0001';
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const IDS = { home: uid(1), harbor: uid(2), assets: uid(3), art: uid(4), dbA: uid(11), dbB: uid(12), dbC: uid(13), listA: uid(21), listB: uid(22), listC: uid(23), toggle: uid(31) };
const rich = (s) => (s ? [{ type: 'text', plain_text: s, text: { content: s } }] : []);

export function createMockNotion() {
  const requests = [];
  const m = { requests, fail: null, base: '' };
  const pages = {
    [IDS.home]: { title: 'Projects', parent: { type: 'workspace', workspace: true }, md: '' },
    [IDS.harbor]: { title: 'Night Harbor', parent: { type: 'page_id', page_id: IDS.home }, md: 'The list for the harbor level.\n\n**Style:** weathered cargo port at night, sodium light, realistic game art\n\n<database url="https://app.notion.com/p/x">Asset list</database>' },
    [IDS.assets]: { title: 'Assets and Status', parent: { type: 'page_id', page_id: IDS.home }, md: `Everything we track.\n<page url="https://app.notion.com/p/${IDS.art.replace(/-/g, '')}">Art style</page>` },
    [IDS.art]: { title: 'Art style', parent: { type: 'page_id', page_id: IDS.assets }, md: '# Palette\nMuted teal and rust.\n# Rendering\nRealistic, worn.' },
  };
  const opt = (...names) => ({ options: names.map((name) => ({ name, color: 'gray' })) });
  const lists = {
    [IDS.listA]: { title: 'Asset list', db: IDS.dbA, props: { Name: { type: 'title', title: {} }, Description: { type: 'rich_text', rich_text: {} }, Type: { type: 'select', select: opt('Prop', 'Concept', 'Texture', 'Sound', 'Music') }, 'How many': { type: 'number', number: {} }, Size: { type: 'rich_text', rich_text: {} }, Reference: { type: 'files', files: {} }, Status: { type: 'status', status: opt('Idea', 'Ready', 'Cut') }, Owner: { type: 'people', people: {} } },
      rows: [
        ['Cargo crane', 'Tall yellow harbor crane, chipped paint, rusty joints', 'Prop', 2, '', '', 'Ready'],
        ['Harbor at night', 'Wide view over a cargo port at night, wet concrete, sodium lamps', 'Concept', null, '16:9', '', 'Ready'],
        ['Wet concrete', 'Dark wet concrete with oil stains', 'Texture', null, '', '', 'Ready'],
        ['Ship horn', 'Deep ship horn, long, far away over water', 'Sound', null, '0:10', '', 'Ready'],
        ['Harbor theme', 'Slow dark synth, low drums, no vocals', 'Music', null, '1:30', '', 'Idea'],
        ['Old lantern', '', 'Prop', null, '', 'lantern.png', 'Idea'],
        ['Forklift', 'Small orange forklift', 'Prop', null, '', '', 'Cut'],
      ] },
    [IDS.listB]: { title: '', db: IDS.dbB, props: { Asset: { type: 'title', title: {} }, 'Asset ID': { type: 'rich_text', rich_text: {} }, Status: { type: 'select', select: opt('Idea', 'Building', 'Cut') }, Notes: { type: 'rich_text', rich_text: {} }, Updated: { type: 'last_edited_time', last_edited_time: {} } },
      rows: [['Guard booth', 'prop_booth_01', 'Idea', 'Small steel booth with one window. The guard sleeps here in act 2. Flagged for the owner: which side is the door?'], ['Buoy', 'prop_buoy_02', 'Idea', 'Red channel buoy with a bell.'], ['Old pier', 'prop_pier_03', 'Cut', 'CUT, the pier is not in the level any more.']] },
    [IDS.listC]: { title: 'Sounds', db: IDS.dbC, props: { Sound: { type: 'title', title: {} }, Notes: { type: 'rich_text', rich_text: {} } }, rows: [['Gulls', 'Gulls far away.']] },
  };
  const parents = { [IDS.dbA]: { type: 'page_id', page_id: IDS.harbor }, [IDS.dbB]: { type: 'page_id', page_id: IDS.assets }, [IDS.dbC]: { type: 'block_id', block_id: IDS.toggle } };
  const blocks = { [IDS.toggle]: { type: 'page_id', page_id: IDS.assets } };
  const cell = (type, v) => {
    if (type === 'title' || type === 'rich_text') return { type, [type]: rich(v || '') };
    if (type === 'number') return { type, number: v ?? null };
    if (type === 'select' || type === 'status') return { type, [type]: v ? { name: v } : null };
    if (type === 'files') return { type, files: v ? [{ name: v, type: 'file', file: { url: `${m.base}/files/${v}?sig=1`, expiry_time: '2030-01-01T00:00:00Z' } }] : [] };
    return { type, [type]: type === 'people' ? [] : null };
  };
  const rows = []; let n = 100;
  for (const [id, l] of Object.entries(lists)) {
    const cols = Object.keys(l.props);
    for (const r of l.rows) { const pid = uid(++n); rows.push({ object: 'page', id: pid, list: id, url: `https://app.notion.com/p/${pid.replace(/-/g, '')}`, properties: Object.fromEntries(cols.map((c, i) => [c, cell(l.props[c].type, l === lists[IDS.listA] && i === 7 ? null : r[i])])) }); }
  }
  const source = (id) => { const l = lists[id]; return { object: 'data_source', id, title: rich(l.title), url: `https://app.notion.com/p/${l.db.replace(/-/g, '')}`, parent: { type: 'database_id', database_id: l.db }, database_parent: parents[l.db], properties: Object.fromEntries(Object.entries(l.props).map(([k, p]) => [k, { id: k.toLowerCase().slice(0, 4), name: k, ...p }])), last_edited_time: '2026-12-01T00:00:00Z' }; };
  // only the title, unless filter_properties asks for more (as the real one)
  const page = (r, q) => { const want = q.getAll('filter_properties'); return { ...r, list: undefined, properties: Object.fromEntries(Object.entries(r.properties).filter(([k, p]) => p.type === 'title' || want.includes(k))) }; };

  m.server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), p = url.pathname, q = url.searchParams;
    const send = (status, b, head = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...head }); res.end(JSON.stringify(b)); };
    const no = (status, code, message = code) => send(status, { object: 'error', status, code, message }, status === 429 ? { 'Retry-After': '0' } : {});
    if (p.startsWith('/files/')) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(encodePng(8, 8, () => [200, 150, 60])); }
    const raw = (await readBody(req, 1e7)).toString('utf8'), body = raw ? JSON.parse(raw) : {};
    requests.push({ method: req.method, path: p, body });
    if (req.headers.authorization !== `Bearer ${NOTION_TEST_KEY}`) return no(401, 'unauthorized', 'API token is invalid.');
    if (req.headers['notion-version'] !== '2026-12-01') return no(400, 'missing_version');
    const f = m.fail?.(req.method, p); if (f) return no(f, `status_${f}`);
    const list = (results) => { const at = Number(body.start_cursor || q.get('start_cursor') || 0), size = Math.min(m.pageSize || 100, Number(body.page_size || q.get('page_size') || 100)); send(200, { object: 'list', results: results.slice(at, at + size), has_more: at + size < results.length, next_cursor: at + size < results.length ? String(at + size) : null }); };
    const k = /^\/v1\/(\w+)(?:\/([\w-]+))?(?:\/(\w+))?$/.exec(p) || [], [, kind, id, more] = k;
    if (kind === 'users') return send(200, { object: 'user', id: uid(9), type: 'person' });
    if (kind === 'search') return list(Object.keys(lists).map(source).filter((d) => !body.query || (d.title[0]?.plain_text || '').toLowerCase().includes(body.query.toLowerCase())));
    if (kind === 'data_sources' && lists[id]) {
      if (more === 'query') return list(rows.filter((r) => r.list === id).map((r) => page(r, q)));
      if (req.method === 'PATCH') for (const [name, v] of Object.entries(body.properties)) { const type = Object.keys(v)[0]; lists[id].props[name] = { type, [type]: v[type] }; for (const r of rows) if (r.list === id) r.properties[name] ||= cell(type, null); }
      return send(200, source(id));
    }
    if (kind === 'databases' && parents[id]) return send(200, { object: 'database', id, parent: parents[id], data_sources: Object.entries(lists).filter(([, l]) => l.db === id).map(([i, l]) => ({ id: i, name: l.title })) });
    if (kind === 'blocks' && more === 'children') return list(id === IDS.harbor ? [{ id: IDS.dbA, type: 'child_database' }] : id === IDS.assets ? [{ id: IDS.dbB, type: 'child_database' }, { id: IDS.toggle, type: 'toggle', has_children: true }, { id: IDS.art, type: 'child_page', has_children: true }] : id === IDS.toggle ? [{ id: IDS.dbC, type: 'child_database' }] : []);
    if (kind === 'blocks' && blocks[id]) return send(200, { object: 'block', id, type: 'toggle', parent: blocks[id] });
    if (kind === 'pages') {
      const r = rows.find((x) => x.id === id);
      if (r && req.method === 'PATCH') {
        for (const [name, v] of Object.entries(body.properties)) { if (!r.properties[name]) return no(400, 'validation_error', `${name} is not a property that exists.`); const t = Object.keys(v)[0]; r.properties[name] = { type: t, [t]: Array.isArray(v[t]) ? v[t].map((x) => ({ ...x, plain_text: x.text.content })) : v[t] }; }
        return send(200, page(r, q));
      }
      if (r) return send(200, page(r, q));
      if (pages[id]) return more === 'markdown' ? send(200, { object: 'page_markdown', id, markdown: pages[id].md }) : send(200, { object: 'page', id, parent: pages[id].parent, properties: { title: { type: 'title', title: rich(pages[id].title) } } });
    }
    return no(404, 'object_not_found', 'Could not find object');
  });
  /** The text in one cell now, by the row's name. */
  m.cell = (name, column) => { const r = rows.find((x) => Object.values(x.properties).some((c) => c.type === 'title' && c.title[0]?.plain_text === name)); const c = r?.properties[column]; return c ? (c.select || c.status)?.name ?? c.rich_text?.map((t) => t.plain_text).join('') ?? c.number ?? null : undefined; };
  m.rowId = (name) => rows.find((x) => Object.values(x.properties).some((c) => c.type === 'title' && c.title[0]?.plain_text === name))?.id;
  m.start = () => new Promise((ok) => m.server.listen(0, '127.0.0.1', () => { m.base = `http://127.0.0.1:${m.server.address().port}`; for (const r of rows) for (const c of Object.values(r.properties)) for (const f of c.files || []) f.file.url = f.file.url.replace(/^(http:\/\/[^/]*)?/, m.base); ok(m.base); }));
  m.close = () => { m.server.closeAllConnections?.(); return new Promise((ok) => m.server.close(ok)); };
  return m;
}
