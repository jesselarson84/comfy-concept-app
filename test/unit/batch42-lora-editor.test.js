// Batch 42: LoRA Build tab fixes, video editor client fixes, SaveSVGNode, packaging of the 3D / LTX presets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LoraBuilder } from '../../app/js/ui/lora-builder.js';
import { keptSet, trainSet, planVariations, planMore, TRAIN_MAX } from '../../app/js/lib/lora-build.js';
import { editLength } from '../../app/js/ui/editor/edits-view.js';
import { OUTPUT_NODES } from '../../app/js/lib/workflow-detect.js';

const ROOT = new URL('../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const readJson = (p) => JSON.parse(read(p));
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** A LoraBuilder with fake collaborators (no DOM: the builder only paints when its tab is open). */
function make({ req, generate, jobs = [] } = {}) {
  const calls = [], toasts = [];
  const m = { tab: 'library', root: { hidden: true }, body: {}, paint() {}, toast: (t) => toasts.push(t), queue: { jobs }, confirmReplaceDraft: async () => true };
  const b = new LoraBuilder({ m, req: async (method, url, body) => { calls.push([method, url, body]); return req ? req(method, url, body) : {}; }, generate, queue: { items: [], addEventListener() {} }, comfy: {} });
  return { b, calls, toasts, m };
}
const proj = (o = {}) => ({ id: 'b1', name: 'Pimbo', type: 'character', kind: 'character', step: 'making', round: 1, starts: [{ filename: 's.png' }], baseSkipped: true, vars: [], ...o });
const v = (o) => ({ id: 'v' + Math.random(), cat: 'angles', label: 'x', preset: 'ai:wf-camera-angles', prompt: '', settings: {}, from: 0, status: 'waiting', pick: null, round: 1, ...o });

test('lora build: training() picks the newest job of the slug, a live one before a finished one', () => {
  const jobs = [{ slug: 'pimbo', state: 'done' }, { slug: 'other', state: 'done' }, { slug: 'pimbo', state: 'running', running: true, value: 3, max: 9 }];
  const { b } = make({ jobs });
  b.p = proj({ trainedSlug: 'pimbo' });
  assert.equal(b.training().state, 'running');
  jobs.length = 0; jobs.push({ slug: 'pimbo', state: 'done' }, { slug: 'pimbo', state: 'error' });
  assert.equal(b.training().state, 'error', 'no live job: the last (newest) one');
});

test('lora build: deleting the open build leaves it (private leave() clears timers, layer and the build)', () => {
  const src = read('app/js/ui/lora-builder.js');
  const rm = /async remove\(id, name\) \{[\s\S]*?\n  \}/.exec(src)[0];
  assert.match(rm, /if \(this\.p\?\.id === id\) this\.#leave\(\)/);
  const lv = /#leave\(\) \{[\s\S]*?\n  \}/.exec(src)[0];
  for (const re of [/clearTimeout\(this\.saveTimer\)/, /this\.stop\(\)/, /l\.release\(\)/, /this\.p = null/, /this\.view = 'list'/]) assert.match(lv, re);
});

test('lora build: a save that answers 404 stops autosave, returns to the list and says so', async () => {
  const err = Object.assign(new Error('Not found'), { status: 404 });
  const { b, calls, toasts } = make({ req: (method) => { if (method === 'PUT') throw err; return { builds: [] }; } });
  b.p = proj(); b.view = 'project';
  let released = 0; b.layer = { release: () => released++ };
  b.saveSoon();
  await b.save();
  await tick();
  assert.equal(b.p, null); assert.equal(b.view, 'list'); assert.equal(released, 1);
  assert.ok(toasts.includes('This build was deleted'));
  assert.equal(calls.filter((c) => c[0] === 'PUT').length, 1, 'the pending autosave timer was cleared');
  await tick(700);
  assert.equal(calls.filter((c) => c[0] === 'PUT').length, 1);
});

test('lora build: leaving mid-loop saves the build that was being sent, with the promptId stored', async () => {
  const saved = [];
  const { b } = make({
    req: (method, url, body) => { if (method === 'GET' && url === '/api/train/status') return { running: false }; if (method === 'PUT') saved.push(JSON.parse(JSON.stringify(body.project))); return { updatedAt: 1 }; },
    generate: async () => { b.p = null; return { key: 'k', promptId: 'pid1' }; }, // the user leaves while ComfyUI is queueing
  });
  const p = proj({ vars: [v({ id: 'a' }), v({ id: 'c' })] });
  b.p = p;
  await b.submitWaiting();
  const last = saved[saved.length - 1];
  assert.ok(last, 'saved after the user left');
  assert.equal(last.vars[0].status, 'making'); assert.equal(last.vars[0].promptId, 'pid1');
  assert.equal(last.vars[1].status, 'waiting', 'the next one was not sent after leaving');
});

test('lora build: pictures wait while training, say so, poll every ~10 s and go on when it ends', async () => {
  let running = true, gens = 0;
  const { b, toasts } = make({
    req: (method, url) => { if (url === '/api/train/status') return { running, name: 'Pimbo' }; return { updatedAt: 1 }; },
    generate: async () => { gens++; return { key: 'k' + gens, promptId: 'p' + gens }; },
  });
  b.p = proj({ vars: [v({ id: 'a' })] });
  const realSet = globalThis.setInterval; let tickFn = null, ms = 0;
  globalThis.setInterval = (fn, t) => { tickFn = fn; ms = t; return 1; };
  const realClear = globalThis.clearInterval; globalThis.clearInterval = () => {};
  try {
    globalThis.document = { hidden: false };
    await b.submitWaiting();
    assert.equal(gens, 0); assert.ok(toasts.length); assert.equal(ms, 10000); assert.equal(b.blocked, 'Pimbo');
    assert.match(read('app/js/ui/lora-builder.js'), /Waiting for training to finish/);
    running = false;
    await tickFn(); await tick();
    assert.equal(gens, 1); assert.equal(b.blocked, ''); assert.equal(b.p.vars[0].status, 'making');
  } finally { globalThis.setInterval = realSet; globalThis.clearInterval = realClear; }
});

test('lora build: picturesNext drops each file once uploaded, so a retry does not upload it twice', async () => {
  const uploads = [];
  const { b } = make({ req: () => ({ updatedAt: 1 }) });
  b.shrink = async (f) => f; b.upload = async (blob, name) => { uploads.push(name); if (uploads.length === 2) throw new Error('network'); return { name, subfolder: 'concept-build/b1' }; };
  b.p = proj({ step: 'pictures', name: 'Pimbo', starts: [] });
  b.files = [{ name: 'a.png' }, { name: 'b.png' }, { name: 'c.png' }];
  await b.picturesNext();
  assert.equal(b.p.starts.length, 1); assert.deepEqual(b.files.map((f) => f.name), ['b.png', 'c.png']);
  await b.picturesNext();
  assert.equal(uploads.length, 4, 'a.png was not uploaded again');
  assert.equal(b.p.starts.length, 3);
});

test('lora build: a variation "making" without a promptId is queued again after a reload', async () => {
  const { b } = make({ req: (method, url) => (method === 'GET' && url === '/api/lora-builds/b1' ? proj({ step: 'pick', vars: [v({ id: 'a', status: 'making' }), v({ id: 'c', status: 'making', promptId: 'p9' })] }) : { updatedAt: 1, running: true, name: 'x' }) });
  b.syncHistory = async () => {}; b.submitWaiting = async () => {};
  await b.openProject('b1');
  assert.equal(b.p.vars[0].status, 'waiting'); assert.equal(b.p.vars[1].status, 'making');
  b.stop();
});

test('lora build: round-2 extras are made as round 2', () => {
  const add = planVariations('character', { angles: 2 }, { starts: 1, have: [], round: 2 });
  assert.ok(add.length && add.every((x) => x.round === 2));
  const more = planMore({ type: 'character', starts: [{}], vars: [] }, [{ id: 'angles', missing: 2 }, { id: 'poses', missing: 2 }], { changes: ['pose'], round: 2 });
  assert.ok(more.length && more.every((x) => x.round === 2));
  assert.match(read('app/js/ui/lora-builder.js'), /planMore\(p, missing, \{[^}]*round: p\.round \|\| 1/);
});

test('lora build: over the training limit the starting pictures and round-2 keeps stay, round-1 keeps are cut', () => {
  const kept = (n, round) => Array.from({ length: n }, (_, i) => v({ cat: 'poses', id: `r${round}-${i}`, label: `R${round} ${i}`, pick: 'keep', image: { filename: `r${round}-${i}.png` }, round }));
  const p = proj({ starts: [{ filename: 's1.png' }, { filename: 's2.png' }], vars: [...kept(28, 1), ...kept(6, 2)] });
  assert.equal(keptSet(p).length, 36);
  const { use, dropped } = trainSet(p);
  assert.equal(use.length, TRAIN_MAX); assert.equal(dropped.length, 6);
  assert.equal(use.filter((x) => x.round === 2).length, 6, 'all round-2 keeps are in');
  assert.equal(use.filter((x) => x.start).length, 2);
  assert.ok(dropped.every((x) => x.round === 1 && !x.start));
  const small = trainSet(proj({ vars: kept(3, 1) }));
  assert.equal(small.dropped.length, 0); assert.equal(small.use.length, 4);
});

test('lora manager: starting a build replaces the Train draft only after asking when it has work in it', () => {
  const src = read('app/js/ui/lora-manager.js'), b = read('app/js/ui/lora-builder.js');
  assert.match(src, /draftInUse\(\)/); assert.match(src, /async confirmReplaceDraft\(\)/);
  assert.match(b, /await this\.m\.confirmReplaceDraft\(\)/);
  assert.ok(b.indexOf('confirmReplaceDraft') < b.indexOf("p.step = 'training'"), 'asked before the build is marked as training');
});

test('video editor: 4xx other than 403/409 stop the autosave retry loop and show the server message', () => {
  const src = read('app/js/ui/editor/editor.js');
  assert.match(src, /e\.status >= 400 && e\.status < 500/);
  assert.match(src, /Not saved: \$\{/);
  const at = src.indexOf('e.status >= 400 && e.status < 500'), retry = src.indexOf("this.saveTimer = setTimeout(() => this.#save(), 5000)");
  assert.ok(at > 0 && at < retry, 'the permanent-error exit comes before the 5 s retry');
});

test('video editor timeline: a second finger commits a trim in progress; a tap shows the real frame', () => {
  const src = read('app/js/ui/editor/timeline.js');
  assert.match(src, /was\?\.mode === 'trim' && was\.changed\) this\.hooks\.onChange\('trim'\)/); // batch 43: was = this.drag
  assert.match(src, /this\.hooks\.onSelect\(d\.id\);\s*this\.hooks\.onStop\(this\.hooks\.time\(\)\)/);
});

test('video editor: lengths never read 0:60 (rounded before the minutes are split)', () => {
  assert.equal(editLength(59.6), '1:00'); assert.equal(editLength(59.4), '0:59'); assert.equal(editLength(125), '2:05'); assert.equal(editLength(0), '0:00');
  // editor.js fmt is private: evaluate the same one-liner from the source
  const line = /const fmt = (\(s\) => \{.*\});/.exec(read('app/js/ui/editor/editor.js'));
  assert.ok(line, 'fmt found');
  const fmt = new Function(`return ${line[1]}`)();
  assert.equal(fmt(59.96), '1:00.0'); assert.equal(fmt(59.94), '0:59.9'); assert.equal(fmt(0), '0:00.0'); assert.equal(fmt(61.25), '1:01.3'); assert.equal(fmt(600), '10:00.0');
});

test('Image to SVG: SaveSVGNode counts as a save node', () => {
  assert.ok(OUTPUT_NODES.has('SaveSVGNode'));
  const w = readJson('workflows/ai/unlimited-svg.json');
  assert.ok(Object.values(w).some((n) => n?.class_type === 'SaveSVGNode') || JSON.stringify(w).includes('SaveSVGNode'));
});

test('packaging: hunyuan3d-refine lists its checkpoint and BiRefNet; models.json names the preset', () => {
  const man = readJson('workflows/ai/hunyuan3d-refine.json').preset;
  const have = new Set(man.files.map((f) => `${f.folder}/${f.file}`));
  assert.ok(have.has('checkpoints/hunyuan_3d_v2.1.safetensors')); assert.ok(have.has('background_removal/birefnet_v2_dis5k_bf16.safetensors'));
  const models = readJson('config/models.json').models;
  assert.ok(models.find((m) => m.file === 'hunyuan_3d_v2.1.safetensors').presets.includes('hunyuan3d-refine'));
  assert.ok(models.find((m) => m.file === 'birefnet_v2_dis5k_bf16.safetensors').presets.includes('hunyuan3d-refine'));
});

test('menu order: the 3D presets have their own order; LTX control says its helpers download themselves', () => {
  const o = (n) => readJson(`workflows/ai/${n}.json`).preset.menuOrder;
  assert.deepEqual([o('hunyuan3d-21'), o('hunyuan3d-refine'), o('pixal3d-trellis2')], [1, 2, 3]);
  assert.match(readJson('workflows/ai/ltx25-control.json').preset.info.video, /download their own/);
});
