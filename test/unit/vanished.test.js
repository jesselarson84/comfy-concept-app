// A result whose file left ComfyUI's output folder outside the app: its Drive copy
// is served instead; with no copy anywhere the entry leaves History.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { pngBytes } from './helpers.js';
import { HistoryStore } from '../../server/history.js';
import { ProjectStore } from '../../server/projects.js';
import { createFiler } from '../../server/filer.js';
import { localPath, driveCopyOf, vanishedEntries, serveCopy } from '../../server/vanished.js';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const vid = (f) => ({ filename: f, subfolder: 'concept-app', type: 'output', kind: 'video' });
const OLD = Date.now() - 3600000;

async function rig() {
  const dataDir = tmp('cc-v-'), root = path.join(tmp('cc-active-'), 'ACTIVE'), outputDir = tmp('cc-out-');
  fs.mkdirSync(path.join(root, 'Apps/Cache'), { recursive: true });
  fs.mkdirSync(path.join(outputDir, 'concept-app'));
  const history = new HistoryStore(dataDir);
  const projects = new ProjectStore(dataDir, { projectsDir: root });
  const fetchImpl = async (url) => {
    const name = new URL(url).searchParams.get('filename');
    const p = path.join(outputDir, 'concept-app', name);
    return fs.existsSync(p) ? new Response(fs.readFileSync(p)) : new Response('nope', { status: 404 });
  };
  const filer = createFiler({ history, projects, getComfyUrl: () => 'http://comfy', fetchImpl });
  const put = (name, bytes = pngBytes()) => fs.writeFileSync(path.join(outputDir, 'concept-app', name), bytes);
  return { history, projects, filer, outputDir, put };
}

test('vanished: Drive copy is found when ComfyUI lost the file; entries with no copy anywhere are listed, others kept', async () => {
  const r = await rig();
  const cache = await r.projects.mark('Apps/Cache');
  for (const n of ['a.mp4', 'b.mp4', 'c.mp4', 'd.mp4']) r.put(n);
  const a = await r.history.add({ prompt: 'a', images: [], files: [vid('a.mp4')], project: cache.id, createdAt: OLD });
  const b = await r.history.add({ prompt: 'b', images: [], files: [vid('b.mp4')], project: cache.id, createdAt: OLD });
  const c = await r.history.add({ prompt: 'c', images: [], files: [vid('c.mp4')], project: cache.id, createdAt: OLD });
  const d = await r.history.add({ prompt: 'd', images: [], files: [vid('d.mp4')], project: cache.id }); // brand new
  const t = await r.history.add({ prompt: 't', images: [{ filename: 'p.png', subfolder: '', type: 'temp' }], createdAt: OLD });
  await r.filer.tick();
  assert.equal(r.history.get(a.id).filed['concept-app/a.mp4'].s, 'ok');

  // a: gone from ComfyUI, Drive copy left. b: gone from both. c: still in ComfyUI. d: too new.
  for (const n of ['a.mp4', 'b.mp4', 'd.mp4']) fs.unlinkSync(path.join(r.outputDir, 'concept-app', n));
  fs.unlinkSync(r.filer.pathOf(r.history.get(b.id).filed['concept-app/b.mp4']));
  fs.unlinkSync(r.filer.pathOf(r.history.get(d.id).filed['concept-app/d.mp4']));

  const copy = driveCopyOf(r.history, r.filer, vid('a.mp4'));
  assert.ok(copy && fs.existsSync(copy) && copy.includes('Cache'), 'the Drive copy of a');
  assert.equal(driveCopyOf(r.history, r.filer, vid('b.mp4')), null);
  assert.equal(localPath(r.outputDir, { filename: '../x.mp4', subfolder: '' }), null, 'no path tricks');
  assert.equal(localPath(r.outputDir, { filename: 'x.mp4', subfolder: '../up' }), null);

  const ids = vanishedEntries({ history: r.history, filer: r.filer, projects: r.projects, outputDir: r.outputDir });
  assert.deepEqual(ids, [b.id], 'only b: a has a Drive copy, c is still in ComfyUI, d is new, t is a preview');
  assert.ok(t && c);
  assert.deepEqual(vanishedEntries({ history: r.history, filer: r.filer, projects: { available: () => false }, outputDir: r.outputDir }), [], 'Drive offline: nothing decided');
  assert.deepEqual(vanishedEntries({ history: r.history, filer: r.filer, projects: r.projects, outputDir: path.join(r.outputDir, 'nope') }), [], 'output folder missing: nothing decided');
  assert.deepEqual(vanishedEntries({ history: r.history, filer: r.filer, projects: r.projects, outputDir: r.outputDir, holds: () => true }), [], 'kid-held entries wait');
});

test('vanished: serveCopy answers byte ranges (iPhone Safari video)', async () => {
  const dir = tmp('cc-sc-'), file = path.join(dir, 'v.mp4');
  fs.writeFileSync(file, Buffer.from('0123456789'));
  const srv = http.createServer((req, res) => serveCopy(req, res, file));
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${srv.address().port}/`;
  try {
    let r = await fetch(url);
    assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'video/mp4'); assert.equal(r.headers.get('accept-ranges'), 'bytes'); assert.equal(await r.text(), '0123456789');
    r = await fetch(url, { headers: { Range: 'bytes=0-1' } });
    assert.equal(r.status, 206); assert.equal(r.headers.get('content-range'), 'bytes 0-1/10'); assert.equal(await r.text(), '01');
    r = await fetch(url, { headers: { Range: 'bytes=7-' } });
    assert.equal(await r.text(), '789');
    r = await fetch(url, { headers: { Range: 'bytes=-2' } });
    assert.equal(await r.text(), '89');
    r = await fetch(url, { headers: { Range: 'bytes=20-' } });
    assert.equal(r.status, 416); await r.arrayBuffer();
  } finally { srv.close(); }
});

test('vanished: /comfy/view plays the Drive copy when ComfyUI lost the file; pruneVanished drops entries gone everywhere', async () => {
  const { startStack } = await import('./helpers.js');
  const outputDir = tmp('cc-out-');
  fs.mkdirSync(path.join(outputDir, 'concept-app'));
  const s = await startStack({ projects: true, outputDir });
  try {
    const { history, filer, projects } = s.app;
    fs.mkdirSync(path.join(s.projectsDir, 'Film'), { recursive: true });
    const p = await projects.mark('Film');
    const kept = await history.add({ prompt: 'k', images: [], files: [vid('k.mp4')], project: p.id, createdAt: OLD });
    const lost = await history.add({ prompt: 'l', images: [], files: [vid('l.mp4')], project: p.id, createdAt: OLD });
    const dir = path.join(s.projectsDir, 'Film', '__comfy outputs', 'Video');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'k.mp4'), Buffer.from('drive-copy'));
    await history.setFiled(kept.id, 'concept-app/k.mp4', { p: p.id, f: 'Video/k.mp4', s: 'ok' });
    await history.setFiled(lost.id, 'concept-app/l.mp4', { p: p.id, f: 'Video/l.mp4', s: 'missing' });
    assert.ok(filer.pathOf(history.get(kept.id).filed['concept-app/k.mp4']));

    let r = await fetch(`${s.base}/comfy/view?filename=k.mp4&subfolder=concept-app&type=output`, { headers: { Range: 'bytes=0-4' } });
    assert.equal(r.status, 206); assert.equal(r.headers.get('x-served-from'), 'drive'); assert.equal(await r.text(), 'drive');
    // Back in ComfyUI's folder: ComfyUI serves it again (the mock), not the Drive copy.
    fs.writeFileSync(path.join(outputDir, 'concept-app', 'k.mp4'), Buffer.from('local'));
    r = await fetch(`${s.base}/comfy/view?filename=k.mp4&subfolder=concept-app&type=output`);
    assert.equal(r.headers.get('x-served-from'), null); await r.arrayBuffer();
    fs.unlinkSync(path.join(outputDir, 'concept-app', 'k.mp4'));

    const ids = await s.app.pruneVanished();
    assert.deepEqual(ids, [lost.id]);
    assert.equal(history.get(lost.id), null, 'gone everywhere: out of History');
    assert.ok(history.get(kept.id), 'Drive copy left: kept');
  } finally { await s.close(); }
});
