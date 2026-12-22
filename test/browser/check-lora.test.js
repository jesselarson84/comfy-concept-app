// The overnight check, LoRA area, in the real app against the mock ComfyUI (which lists its LoRAs with backslashes, like Windows).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack, ROOT } from '../unit/helpers.js';
import { launch } from './launch.js';

const models = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/models.json'), 'utf8'));
const LORAS = [...(models.loras || []), 'concept\\flux3\\pim.safetensors', 'zimage_flow_dpo_lighting.safetensors'];
const PHONE = { width: 412, height: 915 }, TABLET = { width: 1280, height: 800 };
const fake = { jobs: [] };
const trainer = {
  status: () => ({ available: true, state: 'idle', families: ['zimage', 'flux3', 'wan22'] }), view: () => ({ available: true, state: 'idle', jobs: fake.jobs, now: Date.now() }), start: async () => ({}), busySlugs: () => new Set(), available: () => true,
  add: async (b) => { const j = { ...b, id: `t${fake.jobs.length}`, createdAt: Date.now(), steps: b.settings.steps, state: 'waiting' }; fake.jobs.push(j); return j; },
};
const checks = { sent: [], badEyes: false, delay: 0 };
const errors = [];
let s, browser, page;
const app = (fn, arg) => page.evaluate(fn, arg);
const P = () => app(() => window.conceptApp.loraManager.builder.p);
const made = () => page.waitForFunction(() => { const b = window.conceptApp.loraManager.builder; return b.p && !b.checking.size && !b.setChecking && b.p.vars.length && b.p.vars.every((v) => v.status === 'done' || v.status === 'failed'); }, null, { timeout: 30000 });
/** The graphs ComfyUI got for the open build's pictures, in order. */
const prompts = () => app(async () => { const out = []; for (const v of window.conceptApp.loraManager.builder.p.vars) if (v.promptId) { const x = (await (await fetch(`/comfy/history/${v.promptId}`)).json())[v.promptId]; if (x) out.push(x.prompt[2]); } return out; });
/** A picture file per colour, drawn by the browser itself. */
async function files(hues) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-lora-b-'));
  const urls = await app((hs) => hs.map((x) => { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'); g.fillStyle = `hsl(${x},80%,50%)`; g.fillRect(0, 0, 64, 64); return c.toDataURL('image/png'); }), hues);
  return urls.map((u, i) => { const f = path.join(dir, `p${hues[i]}.png`); fs.writeFileSync(f, Buffer.from(u.split(',')[1], 'base64')); return f; });
}
async function pick(label, value) { await page.click(`.dd[data-label="${label}"] .dd-btn`); await page.click(`.dd-pop [data-value="${value}"]`); }
async function newBuild(type, name, hues = [10], classWord = '') {
  await app(async () => { const m = window.conceptApp.loraManager; await m.open({ tab: 'build' }); if (m.builder.view !== 'list') m.builder.closeProject(); });
  await page.click('[data-act="lb-new"]');
  if (type !== 'character') await pick('Kind of LoRA', type);
  await page.click('[data-act="lb-type-next"]'); await page.waitForSelector('[data-step="pictures"]');
  await addPics(hues);
  await page.fill('input[aria-label="Name"]', name);
  if (classWord) await page.fill('input[aria-label="Class word"]', classWord);
}
async function addPics(hues) {
  const n = (await P()).starts.length;
  await page.click('[data-act="lb-plus"]');
  await page.setInputFiles('.lb-plus input[data-src="files"]', await files(hues));
  await page.waitForFunction((k) => window.conceptApp.loraManager.builder.p.starts.length === k, n + hues.length);
}
const next = async () => { await page.waitForFunction(() => document.querySelector('[data-act="lb-pictures-next"]')?.disabled === false); await page.click('[data-act="lb-pictures-next"]'); };
async function useBase() { await page.waitForFunction(() => { const b = document.querySelector('[data-act="lb-base-use"]'); return b && !b.disabled; }, null, { timeout: 30000 }); await page.click('[data-act="lb-base-use"]'); await page.waitForSelector('[data-step="plan"]'); }
/** Change the open build from the test and draw it. */
const edit = (fn, arg) => app(([src, a]) => { const m = window.conceptApp.loraManager; new Function('p', 'b', 'a', src)(m.builder.p, m.builder, a); m.paint(); }, [`(${fn})(p, b, a)`, arg]);
async function reopen() {
  await page.waitForTimeout(900);
  await page.reload(); await page.waitForFunction(() => window.conceptApp?.current);
  await app(() => window.conceptApp.loraManager.open({ tab: 'build' }));
  await page.click('.lb-row [data-act="lb-open"]');
  await page.waitForFunction(() => window.conceptApp.loraManager.builder.p);
}
const confirmYes = async (text) => { const b = page.locator(`button:text-is("${text}")`).last(); await b.waitFor(); await b.click(); };

before(async () => {
  s = await startStack({ stepMs: 5, folderWorkflows: false, retired: false, comfyOptions: { models: { ...models, loras: LORAS } }, appOptions: { trainer } });
  browser = await launch();
  page = await (await browser.newContext({ viewport: PHONE, hasTouch: true })).newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/qwen/check', async (r) => {
    const b = r.request().postDataJSON(); checks.sent.push(b);
    if (b.what === 'who') return r.fulfill({ json: { who: 'grey hair' } });
    const bad = checks.badEyes; if (checks.delay) await new Promise((z) => setTimeout(z, checks.delay));
    return r.fulfill({ json: { eyes_ok: !bad, same_person: true, problem: '' } }).catch(() => {});
  });
  await page.goto(s.base + '/');
  await page.waitForFunction(() => window.conceptApp?.current);
});
after(async () => { await browser?.close(); await s?.close(); });

test('an environment build on the phone: the kind list is readable, no face check, light changes do not keep the colours, the kind is fixed once pictures exist', async () => {
  await app(() => window.conceptApp.loraManager.open({ tab: 'build' }));
  await page.click('[data-act="lb-new"]');
  await page.click('.dd[data-label="Kind of LoRA"] .dd-btn');
  const cut = await page.$$eval('.dd-pop .dd-opt', (o) => o.filter((x) => x.scrollWidth > x.clientWidth || x.scrollHeight > x.clientHeight + 1 || x.getBoundingClientRect().right > innerWidth).length);
  assert.equal(cut, 0, 'no option is cut off at 412 px');
  await page.keyboard.press('Escape'); await page.click('[data-act="lb-back"]');
  await newBuild('environment', 'Cave'); await next();
  await page.waitForSelector('[data-step="plan"]');
  await edit((p) => { p.counts = { views: 1, times: 1 }; });
  checks.sent = [];
  await page.click('[data-act="lb-make"]'); await made(); await page.waitForTimeout(500); await made();
  assert.equal(checks.sent.length, 0, 'a place has no face to check');
  const texts = (await prompts()).slice(-2).map((g) => JSON.stringify(g));
  assert.match(texts.find((t) => /high balcony/.test(t)), /Also keep: the colours/); assert.doesNotMatch(texts.find((t) => /at sunrise/.test(t)), /Also keep/);
  await app(() => window.conceptApp.loraManager.builder.goBack('plan')); await page.waitForSelector('[data-step="plan"]');
  assert.match(await page.textContent('[data-act="lb-make"]'), /^Make 2 more$/);
  await app(() => window.conceptApp.loraManager.builder.goBack('pictures')); await page.waitForSelector('[data-act="lb-kindfixed"]');
  assert.equal(await page.isDisabled('.dd[data-label="What kind of LoRA?"] .dd-btn'), true);
});

test('six starting pictures plan fewer new ones; numbers you set yourself stay', async () => {
  await newBuild('style', 'Ink', [0, 50, 100, 150, 200, 250]); await next();
  await page.waitForSelector('[data-step="plan"]');
  assert.equal((await P()).counts.subjects, 12);
  await page.click('[data-act="lb-more"]');
  await page.click('[data-act="lb-plan-back"]'); await page.waitForSelector('[data-step="pictures"]'); await next(); await page.waitForSelector('[data-step="plan"]');
  assert.equal((await P()).counts.subjects, 13);
});

test('a character build comes back as you left it, and the clean start is made again at most twice, also over a reload', async () => {
  checks.badEyes = true;
  await newBuild('character', 'Pim', [10], 'woman'); await next();
  await page.waitForFunction(() => window.conceptApp.loraManager.builder.p.vars.length === 3, null, { timeout: 30000 });
  await page.waitForFunction(() => window.conceptApp.loraManager.builder.p.vars.at(-1).checked, null, { timeout: 30000 });
  await reopen(); await page.waitForTimeout(1500);
  assert.equal((await P()).vars.length, 3, 'three clean starts, not five');
  checks.badEyes = false;
  await page.click('[data-act="lb-base-skip"]'); await page.waitForSelector('[data-step="plan"]');
  await page.fill('textarea[aria-label="Your ideas"]', 'a red scarf\nsnow'); await page.click('.lb-chip[data-change="pose"]'); await page.click('[data-act="lb-more"]');
  await reopen(); await page.waitForSelector('[data-step="plan"]');
  assert.equal(await page.inputValue('textarea[aria-label="Your ideas"]'), 'a red scarf\nsnow');
  assert.equal(await page.getAttribute('.lb-chip[data-change="pose"]', 'aria-pressed'), 'false'); assert.match(await page.textContent('.lb-total'), /^16 new/);
  await edit((p) => { p.total = 0; p.changes = ['place']; });
  await page.click('[data-act="lb-make"]'); await page.waitForSelector('[data-step="making"]');
  assert.equal((await P()).step, 'making', 'your original is still the start: not sent back to Clean start');
  await made();
});

test('a picture you kept stays kept when the late check does not like it', async () => {
  await newBuild('character', 'Kept'); await next(); await useBase();
  await edit((p) => { p.total = 2; p.changes = ['pose']; p.vars.push({ id: 'turn', cat: 'angles', label: 'Back view', status: 'done', pick: 'keep', checked: true, image: p.baseImg, round: 1, settings: {} }); });
  checks.badEyes = true; checks.delay = 1500;
  await page.click('[data-act="lb-make"]');
  await page.waitForFunction(() => window.conceptApp.loraManager.builder.p.vars.every((v) => v.status === 'done'), null, { timeout: 30000 });
  await page.click('[data-act="lb-to-pick"]');
  await page.click('[data-act="lb-keep"]'); await page.waitForTimeout(50); await page.click('[data-act="lb-keep"]');
  const n = (await P()).vars.length;
  await page.waitForFunction(() => window.conceptApp.loraManager.builder.p.vars.filter((v) => v.flag).length === 2, null, { timeout: 20000 });
  checks.badEyes = false; checks.delay = 0;
  const p = await P();
  assert.deepEqual(p.vars.filter((v) => v.flag).map((v) => [v.pick, v.flag]), [['keep', 'Eyes off'], ['keep', 'Eyes off']]); assert.equal(p.vars.length, n, 'nothing is made again behind your back');
  await page.waitForSelector('.lb-pgrid .lb-flag');
});

test('another starting picture gets its own clean start; another kind of LoRA drops the clean start', async () => {
  await newBuild('character', 'Swap'); await next(); await useBase();
  const old = (await P()).baseImg.filename;
  await app(() => window.conceptApp.loraManager.builder.goBack('pictures')); await page.waitForSelector('[data-step="pictures"]');
  await page.click('.lb-ptile .lt-x'); await addPics([200]); await next();
  await page.waitForSelector('[data-step="base"]'); await useBase();
  const p = await P();
  assert.notEqual(p.baseImg.filename, old); assert.equal(p.vars.find((v) => v.cat === 'base').src.filename, p.starts[0].filename);
  await app(() => window.conceptApp.loraManager.builder.goBack('pictures')); await page.waitForSelector('[data-step="pictures"]');
  await pick('What kind of LoRA?', 'style');
  assert.deepEqual(await app(() => { const b = window.conceptApp.loraManager.builder; return [b.p.kind, b.p.baseImg, b.p.vars.length, b.inputFor({ cat: 'subjects', from: 0 }).filename === b.p.starts[0].filename]; }), ['style', null, 0, true]);
});

test('round 2 sends the LoRA name exactly as ComfyUI lists it, can retry, and starting over keeps the round 1 picks', async () => {
  const ok = { filename: 'k.png', subfolder: '', type: 'output' };
  await edit((p, b, a) => { p.vars = [0, 1, 2].map((i) => ({ id: `k${i}`, cat: 'subjects', label: 'k', preset: 'ai:flux3-klein-edit', prompt: 'x', settings: {}, from: 0, status: 'done', image: a, pick: 'keep', round: 1, checked: true })); p.trainedSlug = 'pim'; p.step = 'round2'; b.r2n = 2; }, ok);
  await page.click('[data-act="lb-r2-make"]'); await made();
  assert.deepEqual((await P()).vars.filter((v) => v.round === 2).map((v) => v.status), ['done', 'done']);
  const names = Object.values((await prompts()).at(-1)).filter((n) => /Lora/.test(n.class_type)).map((n) => n.inputs.lora_name);
  assert.ok(names.includes('concept\\flux3\\pim.safetensors'), names.join());
  await edit((p) => { for (const v of p.vars) if (v.round === 2) { v.status = 'failed'; v.image = null; v.error = 'It was lost'; } });
  assert.match(await page.textContent('[data-step="round2"]'), /No picture could be made yet[^]*2 pictures could not be made: It was lost/);
  await page.click('[data-act="lb-retry"]'); await made();
  await page.click('[data-act="lb-r2-pick"]'); await page.click('[data-act="lb-keep"]'); await page.waitForTimeout(50);
  await page.click('[data-act="lb-over"]'); await confirmYes('Start over'); await page.waitForTimeout(300);
  assert.deepEqual((await P()).vars.map((v) => v.pick), ['keep', 'keep', 'keep', null, null]);
  // a rough LoRA that is gone is said, not sent
  await edit((p) => { p.trainedSlug = 'gone'; p.vars = p.vars.filter((v) => v.round === 1); p.step = 'round2'; });
  await page.click('[data-act="lb-r2-make"]'); await made();
  assert.match(await page.textContent('[data-step="round2"]'), /Your rough LoRA is not in ComfyUI/);
});

test('pictures wait for a run on the Create screen, and a second build is not forgotten while the first one sends', async () => {
  const r = await app(async () => {
    const b = window.conceptApp.loraManager.builder, real = b.generate, wait = (ms) => new Promise((z) => setTimeout(z, ms));
    const mk = (name, n) => fetch('/api/lora-builds', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: { type: 'style', name, step: 'making', starts: [{ filename: 'a.png', type: 'input' }], vars: Array.from({ length: n }, (_, i) => ({ id: `v${name}${i}`, cat: 'subjects', label: 'x', preset: 'ai:flux3-klein-edit', prompt: 'x', status: 'waiting', round: 1 })) } }) }).then((x) => x.json());
    const A = await mk('A', 2), C = await mk('C', 2), D = await mk('D', 2);
    let k = 0; b.generate = async () => { await wait(400); return { key: `t${k++}`, promptId: null }; };
    b.closeProject(); await b.openProject(A.id); await wait(100); b.closeProject(); await b.openProject(C.id); await wait(2500);
    const second = b.p.vars.map((v) => v.status);
    let going = true; b.generate = async () => { if (going) throw Object.assign(new Error('A run is going'), { code: 'busy' }); return { key: `t${k++}`, promptId: null }; };
    b.closeProject(); await b.openProject(D.id); await wait(500);
    const held = [b.p.vars.map((v) => v.status), document.querySelector('.lb-trainwait')?.textContent]; going = false; await wait(2600);
    const after = b.p.vars.map((v) => v.status); b.generate = real; b.closeProject();
    return { second, held, after };
  });
  assert.deepEqual(r.second, ['making', 'making']);
  assert.deepEqual(r.held[0], ['waiting', 'waiting']); assert.match(r.held[1], /Waiting for the run on the Create screen/); assert.deepEqual(r.after, ['making', 'making']);
  assert.match(fs.readFileSync(path.join(ROOT, 'app/js/main.js'), 'utf8'), /A run is going on the [^\n]*code: 'busy'/);
});

test('Train tab: steps and preview prompts follow the changes, an emptied style caption stays a style caption, a renamed LoRA stays linked to its build', async () => {
  await page.setViewportSize(TABLET);
  const fill = (from, n) => app(async ([a, k]) => { const m = window.conceptApp.loraManager; const fs2 = await Promise.all(Array.from({ length: k }, (_, i) => { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'); g.fillStyle = `hsl(${(a + i) * 12},80%,50%)`; g.fillRect(0, 0, 64, 64); return new Promise((r) => c.toBlob((b) => r(new File([b], `f${a + i}.png`, { type: 'image/png' })))); })); m.addFiles(fs2); }, [from, n]);
  const D = () => app(() => { const d = window.conceptApp.loraManager.draft; return { steps: d.settings?.steps, prompts: d.samplePrompts, res: d.settings?.resolution }; });
  const captions = async () => { await page.click('[data-act="lt-captions"]'); await page.waitForSelector('.lt-caps', { timeout: 30000 }); };
  await newBuild('style', 'Zed');
  const build = (await P()).id;
  await app(async (id) => { const m = window.conceptApp.loraManager, b = m.builder; Object.assign(b.p, { trainedSlug: 'zed', trainedFamily: 'flux3', step: 'training' }); await b.save(); m.toolkit = true; m.startTrainFrom({ files: [], name: 'Zed', trigger: 'zed8x', classWord: '', kind: 'style', family: 'flux3', buildId: id }); }, build);
  await fill(0, 15); await captions();
  assert.equal((await D()).steps, 1500); assert.match((await D()).prompts[0], /zed8x style/);
  await page.click('[data-act="lt-back"]'); await fill(15, 10); await page.fill('input[aria-label="Trigger word"]', 'newtok9x'); await page.fill('input[aria-label="Name"]', 'Zed two');
  await page.click('.lm-adv summary'); await pick('Resolution', '768'); await page.keyboard.press('Escape'); await captions();
  let d = await D(); assert.equal(d.steps, 2500); assert.equal(d.res, 768); assert.ok(d.prompts.every((x) => x.includes('newtok9x') && !x.includes('zed8x')));
  // an edited prompt keeps its text and gets the new word
  await page.fill('textarea[aria-label="Preview prompt 1"]', 'zed8xy and newtok9x on a boat');
  await page.click('[data-act="lt-back"]'); await page.fill('input[aria-label="Trigger word"]', 'thirdx7'); await captions();
  assert.equal((await D()).prompts[0], 'zed8xy and thirdx7 on a boat');
  await page.fill('.lt-caps textarea >> nth=0', '');
  const sent = []; page.on('request', (q) => { if (/upload\/image/.test(q.url())) sent.push(q.postData() || ''); });
  await page.click('[data-act="lt-queue"]'); await page.waitForSelector('.lm-job');
  assert.ok(sent.some((x) => x.includes('a picture in thirdx7 style')), 'the emptied caption'); assert.ok(!sent.some((x) => /photo of/.test(x)));
  const p = await app((id) => fetch(`/api/lora-builds/${id}`).then((r) => r.json()), build);
  assert.deepEqual([p.trainedSlug, p.trainedFamily, p.trainedTrigger], ['zed-two', 'flux3', 'thirdx7']);
  await app(() => window.conceptApp.loraManager.setTab('build')); await page.waitForSelector('[data-step="training"]');
  await page.waitForFunction(() => /It is in the queue/.test(document.querySelector('[data-step="training"]').textContent));
  // trained for another model: no round 2, and why
  fake.jobs.at(-1).state = 'done';
  await edit((pr) => { pr.trainedFamily = 'zimage'; }); await app(() => window.conceptApp.loraManager.loadQueue().then(() => window.conceptApp.loraManager.paint()));
  await page.waitForSelector('[data-act="lb-noround2"]'); assert.equal(await page.$('[data-act="lb-round2"]'), null);
});

test('Library: finger-size filters, the queue badge as before, Favorite keeps what you typed; the picker keeps your picks and shows the Library names', async () => {
  await app(() => window.conceptApp.loraManager.setTab('queue')); await page.waitForSelector('.lm-state');
  assert.ok(await page.$eval('.lm-state', (e) => e.getBoundingClientRect().height < 26));
  for (const vp of [PHONE, TABLET]) {
    await page.setViewportSize(vp);
    await app(() => window.conceptApp.loraManager.setTab('library')); await page.waitForSelector('.lm-chip');
    assert.ok((await page.$$eval('.lm-chip', (c) => Math.min(...c.map((x) => x.getBoundingClientRect().height)))) >= 40, `at ${vp.width}`);
  }
  await page.click('.lm-row[data-key="concept/flux3/pim"]');
  await page.fill('input[aria-label="Note"]', 'for client work'); await page.fill('input[aria-label="Name shown in the list"]', 'My robot');
  await page.click('[data-act="lm-fav-one"]'); await page.waitForFunction(() => /^Favorite$/.test(document.querySelector('[data-act="lm-fav-one"]')?.textContent || ''));
  assert.equal(await page.inputValue('input[aria-label="Note"]'), 'for client work');
  await page.click('[data-act="lm-back"]'); await page.click('[data-act="lm-add"]');
  await pick('Model it is for', 'wan22'); assert.equal(await page.textContent('.lm-import .dd-text'), 'Wan 2.2');
  await page.keyboard.press('Escape'); await page.goBack();
  const r = await app(async () => {
    const { LoraSheet, LoraRow } = await import('/js/ui/lora-picker.js');
    const off = []; off.offline = true; let got = null;
    new LoraSheet().open({ family: 'flux3', files: off, picks: [{ file: 'a', strength: 0.7 }], onDone: (l) => { got = l; } });
    document.querySelector('[data-act="lora-done"]').click();
    const root = document.createElement('div'), row = new LoraRow({ root }); row.family = 'flux3'; await row.open();
    const names = [...document.querySelectorAll('.lr-name')].map((x) => x.textContent); row.sheet.close();
    return { got, names };
  });
  assert.deepEqual(r.got, [{ file: 'a', strength: 0.7 }]); assert.deepEqual(r.names, ['My robot']);
  assert.deepEqual(errors, []);
});
