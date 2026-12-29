// Batch 42 (form / run agent): the stale form state, dice, scroll, presets keeping the batch, 'vary per picture',
// LoRA restore, strength slider, a job that finishes before its POST reply, seed-less presets, small items.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.js';

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const readJson = (p) => JSON.parse(read(p));

// ---- a very small fake DOM, enough to construct the PromptPanel ----------------------------------------------
class El {
  constructor(tag = 'div') {
    this.tag = tag; this.children = []; this.style = {}; this.dataset = {}; this.attrs = {}; this.handlers = {};
    this.hidden = false; this.value = ''; this.checked = false; this.disabled = false; this.textContent = ''; this.open = false;
    this.isConnected = true; this.offsetParent = {}; this.scrollHeight = 40; this.scrollTop = 0; this.className = '';
    const set = new Set();
    this.classList = { add: (c) => set.add(c), remove: (c) => set.delete(c), toggle: (c, on) => { (on ?? !set.has(c)) ? set.add(c) : set.delete(c); }, contains: (c) => set.has(c) };
  }
  addEventListener(t, f) { (this.handlers[t] ||= []).push(f); }
  fire(t, ev = {}) { for (const f of this.handlers[t] || []) f({ target: this, ...ev }); }
  append(...c) { this.children.push(...c); } after() {} before() {} remove() {} replaceChildren(...c) { this.children = c; }
  setAttribute(k, v) { this.attrs[k] = v; } getAttribute(k) { return this.attrs[k]; } removeAttribute(k) { delete this.attrs[k]; }
  querySelector() { return new El(); } querySelectorAll() { return []; } closest() { return new El(); }
  focus() {} getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  get firstElementChild() { return null; } get parentElement() { return null; } get nodeType() { return 1; }
}
const nodes = new Map();
globalThis.document = {
  createElement: (t) => new El(t), querySelector: (s) => { if (!nodes.has(s)) nodes.set(s, new El()); return nodes.get(s); }, querySelectorAll: () => [],
  addEventListener() {}, body: new El('body'), scrollingElement: null,
};
globalThis.window = globalThis; globalThis.addEventListener = () => {}; globalThis.removeEventListener = () => {}; globalThis.innerWidth = 800; globalThis.innerHeight = 600;
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.matchMedia = () => ({ matches: true });
globalThis.getComputedStyle = () => ({ lineHeight: '20px', paddingTop: '0', paddingBottom: '0', borderTopWidth: '0', borderBottomWidth: '0', overflowY: 'visible' });
globalThis.history = { state: null, pushState() {}, replaceState() {}, go() {} };
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true });

const { PromptPanel, scroller } = await import('../../app/js/ui/prompt-panel.js');
const mk = () => { nodes.clear(); store.clear(); return new PromptPanel(); };
const wfOf = (maxBatch = 4) => ({ id: 'p', ok: true, controls: { prompt: [1], negative: [1], strength: [], seed: [1], steps: [], width: [], height: [], images: [], expose: [], defaults: {} }, ai: { maxBatch, params: {} } });

// ---- 1: stale form --------------------------------------------------------------------------------------
test('1: after restore() the handlers write the same state object that values() reads', () => {
  const p = mk(); p.setWorkflow(wfOf(4));
  const first = p.state;
  p.restore({ ...p.snapshot(), batch: 2, seed: 0, seedMode: 'random' });
  assert.equal(p.state, first, 'restore copies INTO the one state object');
  p.el.batchPlus.fire('click'); p.el.batchPlus.fire('click');
  assert.equal(p.values().batch, 4, 'batch + after restore reaches Run');
  p.el.batchMinus.fire('click');
  assert.equal(p.values().batch, 3);
  p.el.batch.value = '4'; p.el.batch.fire('change');
  assert.equal(p.values().batch, 4);
  p.el.seed.value = '777'; p.el.seed.fire('input');
  assert.equal(p.values().seed, 777);
  p.el.seedLock.checked = true; p.el.seedLock.fire('change');
  assert.equal(p.values().seedMode, 'locked');
  p.el.prompt.value = 'a fox'; p.el.prompt.fire('input');
  assert.equal(p.values().prompt, 'a fox');
});

test('1: restore() drops keys the snapshot did not have, and setBatch(n) is the class method (clamps, paints, saves)', () => {
  const p = mk(); p.setWorkflow(wfOf(4));
  p.state.extra = 1;
  p.restore({ prompt: 'x', negative: '', negOn: false, batch: 3, aspect: '1:1', res: '1k', seedMode: 'random', seed: 0, strength: null, steps: {}, expose: {}, params: {} });
  assert.ok(!('extra' in p.state));
  p.setBatch(99);
  assert.equal(p.state.batch, 4); assert.equal(p.el.batch.value, 4);
  assert.equal(JSON.parse(localStorage.getItem('conceptPanel.v1')).batch, 4);
  assert.equal(Object.hasOwn(p, 'setBatch'), false, 'no instance property shadows the method');
});

// ---- 2: dice -------------------------------------------------------------------------------------------
test('2: the dice only sets the seed and locks; no full repaint of the boxes', () => {
  const p = mk(); p.setWorkflow(wfOf());
  let fits = 0; const fit = p.fit.bind(p); p.fit = (ta) => { fits++; return fit(ta); };
  p.state.seedMode = 'random';
  p.el.seedDice.fire('click');
  assert.equal(fits, 0);
  assert.equal(p.state.seedMode, 'locked'); assert.equal(p.el.seed.value, p.state.seed); assert.equal(p.el.seed.disabled, false);
  assert.match(read('app/js/ui/prompt-panel.js'), /seedDice\.addEventListener\('click', \(\) => \{[^}]*#paintSeed\(\)/);
});

// ---- 3: scroll -----------------------------------------------------------------------------------------
test('3: fit() puts the scroll position back and the resize handler needs a width change', () => {
  const p = mk(); p.setWorkflow(wfOf());
  const sc = new El(); sc.scrollTop = 300;
  const ta = p.el.prompt; ta.style = {};
  Object.defineProperty(ta, 'parentElement', { value: sc, configurable: true });
  Object.defineProperty(sc, 'scrollHeight', { value: 2000 }); sc.clientHeight = 500;
  globalThis.getComputedStyle = (n) => ({ lineHeight: '20px', paddingTop: '0', paddingBottom: '0', borderTopWidth: '0', borderBottomWidth: '0', overflowY: n === sc ? 'auto' : 'visible' });
  Object.defineProperty(ta, 'scrollHeight', { get() { sc.scrollTop = 0; return 100; }, configurable: true }); // 'auto' made the page shrink and clamp
  p.fit(ta);
  assert.equal(sc.scrollTop, 300, 'scroll restored');
  assert.equal(ta.style.height, '100px');
  assert.equal(scroller(ta), sc);
  assert.match(read('app/js/ui/prompt-panel.js'), /innerWidth !== lastW/);
});

// ---- 4: switching presets keeps the saved batch ------------------------------------------------------
test('4: a preset with a lower max shows less but does not lower the saved batch', () => {
  const p = mk(); p.setWorkflow(wfOf(8)); p.setBatch(6);
  p.setWorkflow(wfOf(1));
  assert.equal(p.state.batch, 6, 'saved state untouched');
  assert.equal(p.values().batch, 1, 'what is sent is clamped');
  assert.equal(p.el.batch.value, 1);
  p.setWorkflow(wfOf(8));
  assert.equal(p.el.batch.value, 6); assert.equal(p.values().batch, 6);
});

// ---- 6: reuse -----------------------------------------------------------------------------------------
test('6: reuse() clears the negative when the picture had none; a re-roll keeps random mode', () => {
  const p = mk(); p.setWorkflow(wfOf());
  p.state.negative = 'ugly'; p.state.negOn = true; p.state.seedMode = 'random';
  p.reuse({ prompt: 'hi', seed: 5 }, { keepRandom: true });
  assert.equal(p.state.negative, ''); assert.equal(p.state.negOn, false);
  assert.equal(p.state.seedMode, 'random'); assert.equal(p.state.prompt, 'hi');
  p.reuse({ prompt: 'hi', seed: 5, negative: 'blur' });
  assert.equal(p.state.negOn, true); assert.equal(p.state.negative, 'blur');
  assert.equal(p.state.seedMode, 'locked'); assert.equal(p.state.seed, 5);
});

// ---- 5: seeds ------------------------------------------------------------------------------------------
import { batchSeeds } from '../../app/js/lib/seed.js';
test('5: batchSeeds keeps 20 for the Batch box and lets variants ask for more', () => {
  assert.equal(batchSeeds(48, 'random').length, 20);
  assert.equal(batchSeeds(48, 'random', 0, 200).length, 48);
  assert.deepEqual(batchSeeds(30, 'locked', 10, 200).slice(-1), [39]);
  assert.match(read('app/js/main.js'), /batchSeeds\(batch, v\.seedMode, v\.seed, prompts\?\.length \? prompts\.length : 20\)/); // Batch 43: as many as the variants ask for
});

// ---- 7: strength ---------------------------------------------------------------------------------------
import { detectControls } from '../../app/js/lib/workflow-detect.js';
import { injectParams } from '../../app/js/lib/workflow-inject.js';
import { applyPresetParams } from '../../app/js/lib/presets.js';
const AI = fs.readdirSync(path.join(ROOT, 'workflows/ai')).filter((f) => f.endsWith('.json'));

test('7: the Strength slider writes only the main sampler; flux1-fill-outpaint keeps its 0.8 refine pass', () => {
  const d = readJson('workflows/ai/flux1-fill-outpaint.json'), c = detectControls(d.workflow);
  assert.deepEqual(c.strength.map((t) => t.node), ['20', '35']);
  const out = injectParams(d.workflow, c, { strength: 0.5 });
  assert.equal(out['20'].inputs.denoise, 0.5); assert.equal(out['35'].inputs.denoise, 0.8);
});

test('7: a node the author tagged #strength is still written', () => {
  const wf = { 1: { class_type: 'KSampler', inputs: { denoise: 1, seed: 1 }, _meta: { title: 'a #strength' } }, 2: { class_type: 'KSampler', inputs: { denoise: 1 }, _meta: { title: 'b #strength' } } };
  const c = { prompt: [], negative: [], seed: [], steps: [], width: [], height: [], batch: [], images: [], expose: [], strength: [{ node: '1', input: 'denoise' }, { node: '2', input: 'denoise' }] };
  const out = injectParams(wf, c, { strength: 0.3 });
  assert.equal(out['1'].inputs.denoise, 0.3); assert.equal(out['2'].inputs.denoise, 0.3);
});

test('7: presets whose manifest params set a denoise node: unchanged at the default slider; the param-owned node always follows its param', () => {
  for (const f of ['hunyuan3d-refine.json', 'wf-photo-to-3d.json', 'pixal3d-trellis2.json']) {
    const d = readJson(`workflows/ai/${f}`), c = detectControls(d.workflow);
    const params = Object.fromEntries(Object.entries(d.preset.params).map(([k, p]) => [k, p.default]));
    const owned = Object.values(d.preset.params).filter((p) => p.input === 'denoise').map((p) => p.node);
    assert.ok(owned.length, f);
    for (const s of [undefined, 1, 0.7]) {
      const v = { strength: s, seed: 1 };
      const newer = applyPresetParams(d.preset, injectParams(d.workflow, c, v), params);
      // the old behaviour: the slider value into EVERY denoise target, then the params
      const all = injectParams(d.workflow, { ...c, strength: [] }, v);
      if (s !== undefined) for (const t of c.strength) all[t.node].inputs[t.input] = s;
      const older = applyPresetParams(d.preset, all, params);
      for (const n of owned) assert.equal(newer[n]?.inputs.denoise, older[n]?.inputs.denoise, `${f} ${n} strength ${s}`);
      if (s === undefined || s === 1) assert.deepEqual(newer, older, `${f} at the default slider`);
      else for (const t of c.strength.slice(1)) if (!owned.includes(t.node)) assert.equal(newer[t.node].inputs.denoise, d.workflow[t.node].inputs.denoise, 'other samplers keep their own value');
    }
  }
});

// ---- 9: seed-less presets ------------------------------------------------------------------------------
test('9: every preset without a seed control has maxBatch 1', () => {
  const bad = [];
  for (const f of AI) { const d = readJson(`workflows/ai/${f}`); if (!detectControls(d.workflow).seed.length && (d.preset.maxBatch ?? 20) > 1) bad.push(f); }
  assert.deepEqual(bad, []);
  for (const f of ['upscale-4x-model', 'wf-depth-normal', 'wf-pbr-tatami', 'wf-pbr-maps']) assert.equal(readJson(`workflows/ai/${f}.json`).preset.maxBatch, 1);
  assert.match(read('app/js/main.js'), /if \(!c\.seed\.length && !prompts\?\.length\) batch = 1;/);
});

// ---- 8: job-queue ---------------------------------------------------------------------------------------
import { JobQueue } from '../../app/js/job-queue.js';
class FakeComfy extends EventTarget {
  constructor() { super(); this.hist = {}; this.running = new Set(); this.interrupted = []; this.deleted = []; this.n = 0; }
  async queuePrompt() { const id = `p${++this.n}`; if (this.finishDuringPost) this.hist[id] = { status: { completed: true }, outputs: { 9: { images: [{ filename: 'a.png', subfolder: '', type: 'output' }] } } }; return { prompt_id: id }; }
  async history(id) { return this.hist[id]; }
  async queueState() { return new Set(this.running); }
  async deleteQueued(ids) { this.deleted.push(...ids); }
  async interrupt(id) { this.interrupted.push(id); }
}
test('8: a job that finished before its POST reply came back is finished from /history', async () => {
  const comfy = new FakeComfy(); comfy.finishDuringPost = true;
  const q = new JobQueue(comfy);
  await q.submit([{ workflow: {}, meta: {} }]);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(q.items[0].status, 'done'); assert.ok(q.items[0].image);
  assert.equal(q.active.length, 0);
});
test('8: Cancel interrupts a job of ours that is still in the queue state afterwards', async () => {
  const comfy = new FakeComfy();
  const q = new JobQueue(comfy);
  await q.submit([{ workflow: {}, meta: {} }, { workflow: {}, meta: {} }]);
  comfy.running.add('p2'); // started between our read and the delete
  await q.cancelAll();
  assert.ok(comfy.interrupted.includes('p2'));
  assert.ok(!comfy.interrupted.includes('p1'));
  assert.deepEqual(q.items.map((i) => i.status), ['cancelled', 'cancelled']);
});
test('8: the periodic resync runs while any job is active, not only restored ones', () => {
  assert.match(read('app/js/main.js'), /queue\.active\.length\) queue\.resync\(\)/);
});

// ---- 10/11: small items -----------------------------------------------------------------------------
test('10: batch-sheet header collapses whitespace (/\\s+/)', () => {
  const src = read('app/js/ui/batch-sheet.js');
  assert.ok(src.includes("replace(/\\s+/g, ' ').slice(0, 60)"));
  assert.ok(!src.includes("replace(/s+/g"));
});
test('10: a From-PC preset survives a list refresh; generate / saveToBatch toast build errors', () => {
  const src = read('app/js/main.js');
  assert.ok(src.includes('workflows.filter((w) => w.claude || w.pc)'));
  assert.match(src, /catch \(e\) \{ console\.error\(e\); return toast\(`Could not build the run/);
  assert.match(src, /toast\(`Could not save to the batch/);
});
test('10: paste only acts when the Create screen is in front', async () => {
  const { createIsFront } = await import('../../app/js/ui/reference.js');
  const doc = (els) => ({ querySelectorAll: () => els });
  assert.equal(createIsFront(doc([])), true);
  assert.equal(createIsFront(doc([{ hidden: false, getClientRects: () => [1] }])), false);
  assert.equal(createIsFront(doc([{ hidden: true, getClientRects: () => [1] }, { hidden: false, getClientRects: () => [] }])), true);
  assert.match(read('app/js/ui/reference.js'), /!createIsFront\(\)\) return/);
});
test('10: mask / corner editors set source only after the picture loaded; mask Clear forgets the strokes', () => {
  const m = read('app/js/ui/mask-editor.js'), c = read('app/js/ui/corner-editor.js');
  assert.ok(m.indexOf("this.source = sourceRef;") > m.indexOf('this.img.src = inputViewUrl(sourceRef)'));
  assert.ok(c.indexOf("this.source = sourceRef;") > c.indexOf('this.img.src = inputViewUrl(sourceRef)'));
  assert.match(m, /this\.editor\?\.forget\(\)/); assert.match(m, /this\.source !== sourceRef \|\| this\.cleared/);
});
test('6/10: Edit remembers the LoRA picks, builder / variations put slots back, LoRA restore: [] clears, not recorded keeps', () => {
  const src = read('app/js/main.js');
  assert.match(src, /loras: loraRow\.family \? \[\.\.\.loraRow\.picks\] : null/);
  assert.match(src, /loraRow\.picks = e\.prev\.loras/);
  // a run without LoRAs records [], so Reuse can tell "none used" (clears the picks) from an older result that never recorded them
  assert.match(src, /loras: ai\?\.lora \? loraRow\.picks : undefined/);
  assert.ok(src.includes('if (Array.isArray(it.meta?.loras)) loraRow.restore'));
  assert.ok(src.includes('loraRow.restore(meta.loras || [])'), 'batch Edit');
  assert.equal((src.match(/^\s+restoreSlots\(keep\);/gm) || []).length, 2);
  assert.match(src, /onReuse\(it, \{ keepRandom: true \}\)/);
});
test('11: browse() skips deleted entries', () => {
  assert.match(read('app/js/main.js'), /const next = \(d\) =>/);
});
