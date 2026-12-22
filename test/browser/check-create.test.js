// The Create form's full check in the browser: Reuse from Files, mask / corners / files that travel with a
// result, Turntable in the batch, sizes on the form = sizes in the graph, reloads, uploads, plain messages.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from '../unit/helpers.js';
import { launch, menuAct, pickAspect, toggleFiles } from './launch.js';
import { encodePng } from '../../scripts/png.js';

let s, browser, ctx, page;
const errors = [], sent = []; // sent: the graphs POSTed to ComfyUI
const app = (fn, a) => page.evaluate(fn, a);
const png = (c, n = 64) => encodePng(n, n, () => c);
const toastText = (re) => page.waitForFunction((r) => new RegExp(r, 'i').test(document.getElementById('toast')?.textContent || ''), re.source ?? re);
const ready = () => page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
/** A preset by id (made available: the mock has no custom nodes or big models). */
const use = async (id) => { await app((x) => { const a = window.conceptApp; for (const w of a.workflows) if (w.id === x) w.availability = { status: 'ok' }; a.selectPreset(x); }, id); };
const upload = (node, name, c) => app(async ([n, f, b]) => window.conceptApp.refs.upload(n, new File([new Uint8Array(b)], f, { type: 'image/png' })), [node, name, [...png(c)]]);
const uploadFile = (name, kind) => app(async ([f, k]) => { const x = window.conceptApp.fileInputs; await x.upload(x.slots.find((q) => q.kind === k), new File(['data ' + f], f)); }, [name, kind]);
const idle = () => page.waitForFunction(() => !window.conceptApp.lock.locked() && !window.conceptApp.queue.active.length, null, { timeout: 20000 });
/** Run and wait; -> the graphs it queued. */
async function run() { const n = sent.length; await app(() => document.getElementById('toast')?.classList.remove('show')); await page.click('#btn-generate'); await page.waitForFunction(() => window.conceptApp.lock.locked() || document.querySelector('#toast.show')); await idle(); return sent.slice(n); }
const state = () => app(() => { const a = window.conceptApp; return { refs: { ...a.refs.values }, inputs: { ...a.fileInputs.values }, mask: a.maskSlot.value, corners: a.cornerSlot.value, v: a.panel.values() }; });
const schedule = async () => (await (await fetch(s.base + '/api/schedule')).json()).jobs;
const clearBatch = async () => { for (const j of await schedule()) await fetch(`${s.base}/api/schedule/jobs/${j.id}`, { method: 'DELETE' }); };
const lastDone = () => app(() => window.conceptApp.queue.items.filter((i) => i.status === 'done').at(-1).key);
const reuse = (key, opts) => app(async ([k, o]) => window.conceptApp.viewer.hooks.onReuse(window.conceptApp.queue.items.find((i) => i.key === k), o), [key, opts]);
async function saveBatch() { const n = (await schedule()).length; await page.click('#btn-batch-add'); for (let i = 0; i < 100 && (await schedule()).length === n; i++) await page.waitForTimeout(50); return (await schedule()).slice(n); }
async function open(c) {
  const p = await c.newPage();
  p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await p.route('**/comfy/prompt', (r) => { sent.push(JSON.parse(r.request().postData()).prompt); r.continue(); });
  return p;
}
before(async () => {
  s = await startStack({ stepMs: 5, folderWorkflows: false, retired: false });
  browser = await launch();
  ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  page = await open(ctx);
  await page.goto(s.base + '/');
  await ready();
});
after(async () => { await browser?.close(); await s?.close(); });

test('02/03 Reuse from Files brings back settings, shape, resolution and LoRAs; an older entry keeps the LoRA picks', async () => {
  const lora = [{ file: 'zimage/keeper.safetensors', strength: 0.7 }];
  await page.route('**/comfy/models/loras', (r) => r.fulfill({ json: [lora[0].file, 'zimage/other.safetensors'] }));
  await use('ai:z-image-turbo');
  await page.fill('#prompt', 'a red fox');
  await app((l) => { const p = window.conceptApp.panel; p.setParam('steps', 12); p.setParam('sampler', 'euler'); localStorage.setItem('loraPicks.v1', JSON.stringify({ zimage: l })); p.state.res = '2k'; }, lora);
  await pickAspect(page, '16:9-portrait');
  const [g] = await run();
  assert.equal(Object.values(g).filter((n) => n.class_type === 'LoraLoaderModelOnly' || /lora/i.test(n.class_type)).length > 0, true, 'the LoRA is in the graph');
  const made = await state();
  // another look entirely
  await app(() => { const p = window.conceptApp.panel; p.applyChanges({ prompt: 'x', aspect: '1:1', res: '1k', seed: 'random' }, { steps: 5, sampler: 'res_multistep' }); localStorage.setItem('loraPicks.v1', '{}'); });
  await toggleFiles(page);
  await page.waitForSelector('.history .thumb[data-id]');
  await page.click('.history .thumb[data-id]');
  await menuAct(page, '.viewer', 'reuse');
  await toastText(/loaded/);
  await app(() => window.conceptApp.historyView.on && window.conceptApp.historyView.close());
  const now = await state();
  assert.deepEqual([now.v.prompt, now.v.aspect, now.v.res, now.v.params.steps, now.v.params.sampler], ['a red fox', '16:9-portrait', '2k', 12, 'euler']);
  assert.equal(made.v.params.steps, 12);
  assert.deepEqual(JSON.parse(await app(() => localStorage.getItem('loraPicks.v1'))).zimage, lora);
  // an entry from before: no loras, no aspect -> picks stay, the shape comes from its size
  await app(async () => { await window.conceptApp.viewer.hooks.onReuse({ meta: { workflow: 'ai:z-image-turbo', prompt: 'old', seed: 1, width: 1024, height: 688 } }); });
  assert.deepEqual(JSON.parse(await app(() => localStorage.getItem('loraPicks.v1'))).zimage, lora);
  const old = await state();
  assert.deepEqual([old.v.aspect, old.v.res], ['3:2-landscape', '1k']);
  // made without LoRAs (recorded) -> none
  await app(async () => { await window.conceptApp.viewer.hooks.onReuse({ meta: { workflow: 'ai:z-image-turbo', prompt: 'none', seed: 1, loras: [] } }); });
  assert.deepEqual(JSON.parse(await app(() => localStorage.getItem('loraPicks.v1'))).zimage, []);
  await page.unroute('**/comfy/models/loras');
});

test('04/19 the painted mask survives Reuse, batch Edit and Cancel edit; Paint opens with it', async () => {
  await use('ai:flux1-fill-inpaint');
  await page.fill('#prompt', 'a window');
  await upload('1', 'house.png', [10, 20, 30]);
  // paint a real mask, one dab in the middle
  await page.click('#mask-slot [data-act="paint"]');
  await page.waitForFunction(() => document.querySelector('.me-paint')?.width === 64 && !!window.conceptApp.maskSlot.editor.ctx);
  const box = await page.locator('.me-stage').boundingBox();
  const dab = async (dx) => { await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + dx + 4, box.y + box.height / 2); await page.mouse.up(); };
  const painted = () => app(() => { const e = window.conceptApp.maskSlot.editor, d = e.ctx.getImageData(0, 0, e.w, e.h).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 127) n++; return n; });
  await dab(-60);
  await page.click('.mask-editor [data-act="done"]');
  await page.waitForFunction(() => window.conceptApp.maskSlot.value);
  const a = await state(), n1 = await painted();
  await run();
  const key = await lastDone();
  await clearBatch();
  const jobs = await saveBatch();
  assert.equal(jobs[0].meta.mask, a.mask);
  // another picture is loaded: the mask is gone, then Reuse brings back both
  await upload('1', 'other.png', [200, 20, 30]);
  assert.equal((await state()).mask, null);
  await reuse(key);
  assert.deepEqual([(await state()).refs, (await state()).mask], [a.refs, a.mask]);
  // from another preset too
  await use('ai:z-image-turbo');
  await reuse(key);
  assert.deepEqual([(await state()).refs, (await state()).mask], [a.refs, a.mask]);
  // Paint starts from the mask that came back, in an editor that never painted it
  await app(() => { const m = window.conceptApp.maskSlot; m.editor.ov.root.remove(); m.editor = null; });
  await page.click('#mask-slot [data-act="paint"]');
  await page.waitForFunction(() => window.conceptApp.maskSlot.editor?.mask);
  assert.ok(Math.abs((await painted()) - n1) <= n1 * 0.15, `the old mask is there (${await painted()} of ${n1})`);
  // strokes thrown away with X are gone when Paint opens again
  await dab(60);
  await page.click('.mask-editor [data-act="close"]');
  await page.locator('button:visible', { hasText: /^Discard$/ }).click();
  await page.waitForFunction(() => !window.conceptApp.maskSlot.editor.ov.isOpen);
  await page.click('#mask-slot [data-act="paint"]');
  await page.waitForFunction(() => window.conceptApp.maskSlot.editor.mask && !window.conceptApp.maskSlot.editor.cleared);
  assert.ok(Math.abs((await painted()) - n1) <= n1 * 0.15, 'discarded');
  await dab(60);
  assert.ok((await painted()) > n1 * 1.4, 'both areas');
  await page.click('.mask-editor [data-act="done"]');
  await page.waitForFunction((m) => window.conceptApp.maskSlot.value !== m, a.mask);
  // batch Edit shows the job's mask, Cancel edit puts back the form's own picture and mask
  const mine = await state();
  await page.click('#btn-batch');
  await editRow();
  assert.equal((await state()).mask, a.mask);
  await page.click('#btn-edit-cancel');
  assert.deepEqual([(await state()).refs, (await state()).mask], [mine.refs, mine.mask]);
  await clearBatch();
});

test('04 marked corners come back on Reuse', async () => {
  await use('ai:wf-photo-texture');
  const node = await app(() => window.conceptApp.refs.slots[0].node);
  await upload(node, 'wall.png', [90, 90, 90]);
  const c = '0.1000,0.1000;0.9000,0.1000;0.9000,0.9000;0.1000,0.9000';
  await app((v) => window.conceptApp.cornerSlot.restore(v), c);
  await run();
  const key = await lastDone();
  await upload(node, 'wall2.png', [10, 90, 90]);
  assert.equal((await state()).corners, null);
  await reuse(key);
  assert.equal((await state()).corners, c);
});

/** Edit on the only row of the open batch sheet. */
async function editRow() {
  await page.waitForSelector('.batch-sheet, .bs-sheet, [data-act="edit"]');
  if (!(await page.locator('[data-act="edit"]:visible').count())) await page.locator('.bs-row [data-act="more"], .bs-more').first().click();
  await page.locator('[data-act="edit"]:visible').first().click();
  await page.waitForFunction(() => !document.querySelector('#edit-bar').hidden);
}

test('05 a result made from a clip remembers the clip (Re-roll, batch Edit, Cancel edit)', async () => {
  await use('ai:seedvr2-7b-video');
  await uploadFile('v.mp4', 'video');
  const a = (await state()).inputs;
  await run();
  const key = await lastDone();
  await clearBatch(); await saveBatch();
  await uploadFile('v2.mp4', 'video');
  const b = (await state()).inputs;
  assert.notDeepEqual(a, b);
  await page.click('#btn-batch');
  await editRow();
  assert.deepEqual((await state()).inputs, a);
  await page.click('#btn-edit-cancel');
  assert.deepEqual((await state()).inputs, b);
  const n = sent.length;
  await app(async (k) => window.conceptApp.qwen.reroll(window.conceptApp.queue.items.find((i) => i.key === k)), key);
  await idle();
  assert.ok(JSON.stringify(sent[n]).includes('"v.mp4"') && !JSON.stringify(sent[n]).includes('v2.mp4'));
  const e = (await (await fetch(s.base + '/api/history')).json()).sessions[0].entries[0];
  assert.deepEqual(e.inputs, a, 'kept in Files too');
  await clearBatch();
});

test('06/07 + image-04 Turntable: empty prompt runs; a batch row survives Edit and Update; its views share a seed group', async () => {
  await use('ai:wf-camera-angles');
  await upload(await app(() => window.conceptApp.refs.slots[0].node), 'car.png', [1, 2, 3]);
  await page.fill('#prompt', '');
  assert.equal(await page.getAttribute('#prompt', 'placeholder'), 'Optional: what must stay the same');
  const one = await run();
  assert.equal(one.length, 1); assert.equal(one[0]['48'].inputs[Object.keys(one[0]['48'].inputs).find((k) => one[0]['48'].inputs[k] === '')], '');
  await app(() => { const p = window.conceptApp.panel; p.setParam('azimuth', 'turntable'); p.setBatch(2); });
  assert.equal((await run()).length, 14);
  await clearBatch();
  const jobs = await saveBatch();
  const views = (l) => l.map((j) => j.meta.params.azimuth).sort();
  assert.equal(new Set(views(jobs)).size, 7); assert.equal(jobs.length, 14);
  assert.equal(new Set(jobs.map((j) => j.seedGroup)).size, 2);
  await page.click('#btn-batch');
  await editRow();
  const v = (await state()).v;
  assert.deepEqual([v.params.azimuth, v.batch], ['turntable', 2]);
  await page.click('#btn-edit-update');
  await page.waitForFunction(() => document.querySelector('#edit-bar').hidden);
  const after_ = await schedule();
  assert.deepEqual(views(after_), views(jobs)); assert.notEqual(after_[0].id, jobs[0].id);
  await app(() => window.conceptApp.panel.setParam('azimuth', window.conceptApp.current.ai.params.azimuth.default));
  await page.keyboard.press('Escape');
  await clearBatch();
  await page.reload(); await ready();
});

test('08 a result whose preset is gone: Re-roll queues nothing, Reuse loads only prompt and seed; both say why', async () => {
  await use('ai:z-image-turbo');
  const it = { meta: { workflow: 'graph:deleted', prompt: 'lost', seed: 7, aspect: '21:9-landscape' } };
  const n = sent.length, before_ = (await state()).v;
  await app(async (x) => window.conceptApp.qwen.reroll(x), it);
  await toastText(/preset that made this is gone$/);
  assert.equal(sent.length, n); assert.equal((await state()).v.prompt, before_.prompt);
  assert.equal(await app(async (x) => window.conceptApp.viewer.hooks.onReuse(x), it), false);
  await toastText(/only its prompt and seed were loaded/);
  const v = (await state()).v;
  assert.deepEqual([v.prompt, v.seed, v.aspect], ['lost', 7, before_.aspect]);
});

test('09/16 ComfyUI away and out of memory: the message fits', async () => {
  await use('ai:z-image-turbo');
  await page.fill('#prompt', 'x');
  await page.route('**/comfy/prompt', (r) => r.fulfill({ status: 502, json: { error: 'ComfyUI unreachable', detail: 'x' } }));
  await page.click('#btn-generate');
  await toastText(/not running or not reachable/);
  await page.unroute('**/comfy/prompt');
  await page.route('**/comfy/prompt', (r) => { sent.push(JSON.parse(r.request().postData()).prompt); r.continue(); });
  const oom = (workflow, tiledVae) => app(([w, t]) => { const q = window.conceptApp.queue; q.dispatchEvent(new CustomEvent('change', { detail: { status: 'error', error: 'KSampler: out of memory', meta: { workflow: w, tiledVae: t } } })); }, [workflow, tiledVae]);
  await oom('ai:upscale-4x-model'); await toastText(/smaller size or a shorter/);
  assert.equal(await app(() => (localStorage.getItem('conceptOom.v1') || '').includes('upscale-4x')), false);
  await oom('ai:z-image-turbo'); await toastText(/decodes in tiles/);
  await oom('ai:z-image-turbo', 'x'); await toastText(/smaller size or a shorter/);
  await app(() => localStorage.removeItem('conceptOom.v1'));
});

test('12 + image-10 the size on the form is the size that is made; Flipbook has no 2K; Refine is not upscaled twice', async () => {
  const shown = () => page.textContent('#aspect-size');
  const latent = (g) => { const n = Object.values(g).find((x) => /^Empty.*Latent/.test(x.class_type) && x.inputs.width); return [n.inputs.width, n.inputs.height]; };
  const options = async () => { await page.click('#aspect-res .dd-btn'); const o = await page.$$eval('.dd-pop .dd-opt', (b) => b.map((x) => x.dataset.value)); await page.keyboard.press('Escape'); return o; };
  await use('ai:z-image-turbo');
  await page.fill('#prompt', 'x');
  await app(() => window.conceptApp.panel.applyChanges({ res: '1k', aspect: '21:9-portrait' }));
  assert.equal(await shown(), '512 × 1024');
  assert.deepEqual(latent((await run())[0]), [512, 1024]);
  await app(() => window.conceptApp.panel.applyChanges({ res: '4k', aspect: '1:1' }));
  assert.equal(await shown(), '4096 × 4096');
  const ups = (g) => Object.values(g).filter((n) => n.class_type === 'UpscaleModelLoader').length;
  const plain = (await run())[0];
  assert.deepEqual([latent(plain), ups(plain)], [[2048, 2048], 1]);
  await app(() => window.conceptApp.panel.setParam('refine', true));
  assert.equal(await shown(), '6144 × 6144');
  const refined = (await run())[0];
  assert.deepEqual([latent(refined), ups(refined)], [[2048, 2048], 1], 'Refine\'s own upscale only');
  assert.equal(await app(() => window.conceptApp.queue.items.at(-1).meta.width), 6144);
  await app(() => window.conceptApp.panel.applyChanges({ res: '1k' }));
  assert.equal(await shown(), '3072 × 3072');
  await app(() => window.conceptApp.panel.setParam('refine', false));
  assert.equal(await shown(), '1024 × 1024');
  assert.deepEqual(await options(), ['1k', '2k', '4k']);
  await app(() => window.conceptApp.panel.applyChanges({ res: '2k' }));
  await use('ai:wf-flipbook');
  if (await page.isVisible('#aspect-res')) {
    assert.deepEqual(await options(), ['1k', '4k']);
    assert.equal(await shown(), '1024 × 1024');
    assert.equal((await state()).v.res, '1k');
  }
  await use('ai:z-image-turbo');
  assert.equal((await state()).v.res, '2k', 'the pick is kept');
  await app(() => window.conceptApp.panel.applyChanges({ res: '1k' }));
});

test('image-14 Batch and Seed do nothing without a seed that matters: dimmed, one job', async () => {
  await use('ai:wf-make-seamless');
  await upload(await app(() => window.conceptApp.refs.slots[0].node), 'tile.png', [9, 9, 9]);
  await app(() => { window.conceptApp.panel.setParam('method', 'redraw'); window.conceptApp.panel.setBatch(3); });
  assert.equal(await page.inputValue('#batch'), '3');
  await app(() => window.conceptApp.panel.setParam('method', 'auto'));
  assert.equal(await page.inputValue('#batch'), '1'); assert.equal(await page.isDisabled('#batch-plus'), true);
  assert.equal(await page.$eval('#seed-field', (e) => e.classList.contains('is-off')), true);
  let light = null;
  page.on('request', (r) => { if (r.url().endsWith('/before-queue')) light = JSON.parse(r.postData()); });
  assert.equal((await run()).length, 1);
  assert.equal(light.light, true);
  await app(() => window.conceptApp.panel.setParam('method', 'redraw'));
  assert.equal(await page.inputValue('#batch'), '3'); assert.equal(await page.isDisabled('#batch-plus'), false);
  assert.equal((await run()).length, 3);
  assert.equal(light.light, undefined);
  await app(() => { window.conceptApp.panel.setParam('method', 'auto'); window.conceptApp.panel.setBatch(1); });
});

test('13 picture, mask and clip are back after a reload; a file that is gone leaves an empty slot', async () => {
  await use('ai:flux1-fill-inpaint');
  await upload('1', 'keep.png', [5, 6, 7]);
  await app(async (b) => { const r = await window.conceptApp.comfy.uploadImage(new File([new Uint8Array(b)], 'mask.png', { type: 'image/png' })); window.conceptApp.maskSlot.restore(r.ref); }, [...png([255, 255, 255])]);
  const was = await state();
  await page.reload(); await ready();
  assert.deepEqual([(await state()).refs, (await state()).mask], [was.refs, was.mask]);
  await page.waitForTimeout(300);
  assert.deepEqual([(await state()).refs, (await state()).mask], [was.refs, was.mask], 'still there after the check');
  await app(() => { const k = 'conceptSlots.v1', v = JSON.parse(localStorage.getItem(k)); v.refs['1'] = 'deleted.png'; localStorage.setItem(k, JSON.stringify(v)); });
  await page.reload(); await ready();
  await page.waitForFunction(() => !window.conceptApp.refs.values['1'] && !window.conceptApp.maskSlot.value);
  await use('ai:seedvr2-7b-video');
  await uploadFile('stay.mp4', 'video');
  const clip = (await state()).inputs;
  await page.reload(); await ready();
  assert.deepEqual((await state()).inputs, clip);
});

test('14/15/18 uploads: a preset switch meanwhile, no connection; missing files are named and flashed', async () => {
  await use('ai:qwen-edit-2511');
  const old = await app(() => window.conceptApp.refs.slots[0].node);
  await page.route('**/comfy/upload/image', async (r) => { await new Promise((x) => setTimeout(x, 400)); r.continue(); });
  const p = upload(old, 'late.png', [1, 1, 1]);
  await page.waitForTimeout(100);
  await use('ai:flux3-klein-edit');
  await p;
  const now = await app(() => window.conceptApp.refs.slots[0].node);
  assert.equal((await state()).refs[now], 'late.png');
  await page.unroute('**/comfy/upload/image');
  await page.route('**/comfy/upload/image', (r) => r.abort());
  await upload(now, 'no.png', [1, 1, 1]);
  await toastText(/Could not reach the PC, the file was not uploaded/);
  await page.unroute('**/comfy/upload/image');
  for (const [id, text] of [['ai:seedvr2-7b-video', 'Add a video first'], ['ai:wf-split-stems', 'Add a sound first'], ['ai:wf-texture-model', 'Add a 3D model first']]) {
    await use(id);
    await app(() => { const f = window.conceptApp.fileInputs; f.load({}); });
    await page.click('#btn-generate');
    await toastText(new RegExp(text));
    assert.equal(await page.locator('#file-inputs .slot-missing').count(), 1, id);
  }
});

test('docs-16/17 the picture box and the prompt say what they are for', async () => {
  const title = () => page.textContent('#refs .ref-title');
  await use('ai:wan22-14b-i2v'); assert.match(await title(), /^Start frame/);
  await use('ai:upscale-4x-model'); assert.match(await title(), /^Picture to upscale/);
  await app(() => { const r = window.conceptApp.refs; r.render([{ node: '9', input: 'image', title: 'Load Image' }]); });
  assert.match(await title(), /^Reference image/);
  await use('ai:tts-voxcpm2');
  assert.equal(await page.getAttribute('#prompt', 'placeholder'), 'Type the words to speak…');
  await page.click('#prompt-more'); await page.click('.amenu [data-act="expand"]');
  assert.equal(await page.getAttribute('.pe-text', 'placeholder'), 'Type the words to speak…');
  await app(() => window.conceptApp.promptEditor.close());
});

test('av-07 + Negative prompt starts from the preset\'s list and does not take it to another preset', async () => {
  const neg = () => app(() => window.conceptApp.panel.state.negative);
  await use('ai:wan22-14b-t2v');
  await app(() => { window.conceptApp.panel.setNegOn(false); window.conceptApp.panel.setNegative(''); });
  assert.equal((await state()).v.negative, '', 'closed: nothing is sent');
  await page.click('#neg-add');
  const list = await app(() => window.conceptApp.current.controls.defaults.negative);
  assert.ok(list.length > 20); assert.equal(await page.inputValue('#negative'), list); assert.equal(await neg(), list);
  await use('ai:wan22-14b-i2v'); assert.equal(await neg(), list, 'the same list: it stays');
  await use('ai:qwen-2512-t2i'); assert.equal(await neg(), '');
  await page.click('#neg-add'); await page.fill('#negative', 'my own');
  await use('ai:wan22-14b-t2v'); assert.equal(await neg(), 'my own');
  await app(() => { window.conceptApp.panel.setNegative(''); window.conceptApp.panel.setNegOn(false); });
});

test('20 a list left open while the presets refresh closes, so the next pick is the one shown', async () => {
  await use('ai:z-image-turbo');
  await app(() => { document.querySelector('#settings').open = true; });
  await page.click('.dd[data-param="sampler"] .dd-btn');
  await page.waitForSelector('.dd-pop');
  await app(() => window.conceptApp.loadWorkflows(window.conceptApp.current.id));
  assert.equal(await page.locator('.dd-pop').count(), 0);
  await page.click('.dd[data-param="sampler"] .dd-btn');
  await page.click('.dd-pop .dd-opt[data-value="euler"]');
  assert.equal(await page.textContent('.dd[data-param="sampler"] .dd-text'), 'euler');
  await page.keyboard.press('Escape');
});

test('11 opened offline: config, Kid mode, Claude and Qwen are asked again once the PC answers', async () => {
  const c2 = await browser.newContext({ viewport: { width: 412, height: 860 }, serviceWorkers: 'block' });
  const p2 = await open(c2);
  let off = true;
  await p2.route('**/api/**', (r) => (off ? r.abort() : r.continue()));
  await p2.goto(s.base + '/');
  await p2.waitForFunction(() => /not reachable/.test(document.getElementById('banner')?.textContent || ''));
  assert.equal(await p2.evaluate(() => document.body.classList.contains('kid-pending')), true);
  off = false;
  await p2.waitForFunction(() => window.conceptApp.current && !document.body.classList.contains('kid-pending') && window.conceptApp.claude.status && window.conceptApp.qwen.status, null, { timeout: 15000 });
  await c2.close();
});

test('17 "Reset to defaults when the app closes" also clears the LoRAs and the loaded files', async () => {
  const c2 = await browser.newContext({ viewport: { width: 412, height: 860 } });
  await c2.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('loraPicks.v1', '{"zimage":[{"file":"a","strength":1}]}'); localStorage.setItem('conceptSlots.v1', '{"preset":"ai:z-image-turbo","refs":{}}'); localStorage.setItem('conceptResetOnClose', '1'); } });
  const p2 = await open(c2);
  await p2.goto(s.base + '/');
  await p2.waitForFunction(() => window.conceptApp?.current);
  assert.equal(await p2.evaluate(() => localStorage.getItem('loraPicks.v1')), null);
  await c2.close();
});

test('no page errors', () => { assert.deepEqual(errors, []); });
