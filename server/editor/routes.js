// routes.js - /api/editor/* (the video editor):
//   GET/POST /edits, GET/PUT/DELETE /edits/:id      edit projects (store.js)
//   POST /media {items:[{h,name}]}                  preview copies: status, made if missing (media.js)
//   GET  /file/:key/:name                           one of those files, with byte ranges, kept by the device
//   GET/POST /export, POST /export/cancel           the finished video (export.js)
import { createEditStore } from './store.js';
import { createEditorMedia } from './media.js';
import { createExporter } from './export.js';
import { serveCopy } from '../vanished.js';
import { readBody, parseJsonBody } from '../multipart.js';

export function createEditor({ cfg, ffmpeg, history, filer, projects, outputDirOf, kidsafe, log }) {
  const store = createEditStore({ projects, dataDir: cfg.dataDir });
  const media = createEditorMedia({ dataDir: cfg.dataDir, ffmpeg, history, filer, outputDirOf, log });
  const exporter = createExporter({ dataDir: cfg.dataDir, ffmpeg, media, store, history, filer, projects, outputDirOf, outputSubfolder: cfg.outputSubfolder, log });

  const body = async (req, max = 4 * 1024 * 1024) => {
    const t = (await readBody(req, max)).toString('utf8');
    try { return t ? parseJsonBody(t) : {}; } catch (e) { throw e.status ? e : Object.assign(new Error('Bad JSON'), { status: 400 }); }
  };
  /** Kid mode: a source a kid device may not see is "missing" there; titles pass the word check. */
  const allowed = async (req, items) => {
    if (!req.kid) return items.map(() => true);
    return Promise.all(items.map(async (it) => {
      const s = await media.source(it);
      if (!s) return true;
      const q = new URLSearchParams({ filename: s.ref.filename, subfolder: s.ref.subfolder || '', type: 'output' });
      // Batch 43: sourceAllowed: a result ComfyUI no longer has (the copy would come from Drive) could not be checked: hidden.
      return (await kidsafe.sourceAllowed(q, req.deviceId)).ok;
    }));
  };
  const checkText = async (req, doc) => {
    if (!req.kid) return;
    const words = [doc?.name, ...(doc?.text || []).map((t) => t?.text)].filter(Boolean).join('\n');
    if (!words) return;
    const v = await kidsafe.checkGraph({ 1: { class_type: 'CLIPTextEncode', inputs: { text: words } } }, req.deviceId);
    if (!v.ok) throw Object.assign(new Error(v.message), { status: 403 });
  };

  /** -> true when the path was one of the editor's. */
  async function handle(req, res, url, json) {
    const p = url.pathname;
    if (!p.startsWith('/api/editor/')) return false;
    try {
      const fm = /^\/api\/editor\/file\/([a-z0-9-]+)\/([a-z.0-9]+)$/.exec(p);
      if (fm && (req.method === 'GET' || req.method === 'HEAD')) {
        const file = media.file(fm[1], fm[2]);
        if (!file) return json(res, 404, { error: 'Not found' }), true;
        // Batch 43: kid devices: the copy's result passes the picture check first (unknown result = not served), not kept.
        if (req.kid) {
          const ref = media.refOf(fm[1]);
          const q = ref && new URLSearchParams({ filename: ref.filename, subfolder: ref.subfolder || '', type: 'output' });
          if (!q || !(await kidsafe.sourceAllowed(q, req.deviceId)).ok) return json(res, 403, { error: 'Closed in Kid mode' }), true;
        }
        // the key holds the source's date, so a copy never changes
        const writeHead = res.writeHead.bind(res);
        res.writeHead = (status, head) => writeHead(status, { ...head, 'Cache-Control': req.kid ? 'no-store' : 'private, max-age=31536000, immutable' });
        serveCopy(req, res, file);
        return true;
      }
      const em = /^\/api\/editor\/edits(?:\/(e_[a-f0-9]+))?$/.exec(p);
      if (em) {
        const id = em[1];
        if (!id && req.method === 'GET') return json(res, 200, { edits: store.list(), available: store.available() }), true;
        if (!id && req.method === 'POST') { const b = await body(req); await checkText(req, b); return json(res, 201, await store.create(b)), true; }
        if (id && req.method === 'GET') return json(res, 200, store.get(id)), true;
        if (id && req.method === 'PUT') { const b = await body(req); await checkText(req, b.doc); return json(res, 200, await store.save(id, b.doc, b.rev)), true; }
        if (id && req.method === 'DELETE') { await store.remove(id); return json(res, 200, { ok: true }), true; }
      }
      if (p === '/api/editor/media' && req.method === 'POST') {
        const b = await body(req, 256 * 1024);
        const items = (Array.isArray(b.items) ? b.items : []).slice(0, 500).map((x) => ({ h: String(x?.h || ''), name: String(x?.name || '') }));
        const ok = await allowed(req, items);
        const out = await media.status(items.filter((_, i) => ok[i]), { retry: !!b.retry });
        let n = 0;
        return json(res, 200, { items: items.map((it, i) => (ok[i] ? out[n++] : { ...it, status: 'missing' })) }), true;
      }
      if (p === '/api/editor/export' && req.method === 'GET') return json(res, 200, exporter.status()), true;
      if (p === '/api/editor/export' && req.method === 'POST') {
        const b = await body(req, 60 * 1024 * 1024);
        await checkText(req, b.doc);
        const sources = [...(b.doc?.video || []), ...(b.doc?.music || [])].map((c) => c?.src || {});
        if ((await allowed(req, sources)).includes(false)) return json(res, 403, { error: 'Closed in Kid mode' }), true;
        return json(res, 202, exporter.start(b.doc, b.titles)), true;
      }
      if (p === '/api/editor/export/cancel' && req.method === 'POST') { exporter.cancel(); await exporter.idle(); return json(res, 200, exporter.status()), true; } // answered once ffmpeg has stopped: Export works again right away
      return json(res, 404, { error: 'Unknown API route' }), true;
    } catch (e) {
      if (!e.status || e.status >= 500) log(`editor ${req.method} ${p}:`, e.stack || e.message);
      json(res, e.status || 500, { error: e.message, ...(e.current ? { current: e.current } : {}) });
      return true;
    }
  }
  return { handle, store, media, exporter, stop: () => exporter.cancel() };
}
