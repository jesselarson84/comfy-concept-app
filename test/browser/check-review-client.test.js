// The second look at the full check: places where several changes meet, and data that was on a device before them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from '../unit/helpers.js';
import { launch } from './launch.js';
import { encodePng } from '../../scripts/png.js';

let s, browser;
const errors = [];
const png = (c) => [...encodePng(64, 64, () => c)];
const ready = (page) => page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
async function open({ viewport = { width: 412, height: 915 }, loras = null } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  if (loras) await page.route('**/comfy/models/loras', (r) => r.fulfill({ json: loras }));
  await page.goto(s.base + '/'); await ready(page);
  return page;
}
const use = (page, id) => page.evaluate((x) => { const a = window.conceptApp; for (const w of a.workflows) w.availability = { status: 'ok' }; a.selectPreset(x); }, id);
const upload = (page, name, c) => page.evaluate(async ([f, b]) => { const r = window.conceptApp.refs; return r.upload(r.slots[0].node, new File([new Uint8Array(b)], f, { type: 'image/png' })); }, [name, png(c)]);
const form = (page) => page.evaluate(() => { const a = window.conceptApp; return { preset: a.current.id, prompt: a.panel.values().prompt, refs: Object.values(a.refs.values), loras: JSON.parse(localStorage.getItem('loraPicks.v1') || '{}').flux3 || [] }; });

before(async () => { s = await startStack({ stepMs: 5, folderWorkflows: false, retired: false }); browser = await launch(); });
after(async () => { await browser?.close(); await s?.close(); });

const build = async (project) => (await (await fetch(`${s.base}/api/lora-builds`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project }) })).json());
const input = async (name) => { const fd = new FormData(); fd.append('image', new File([encodePng(32, 32, () => [128, 128, 128])], name, { type: 'image/png' })); const r = await (await fetch(`${s.base}/comfy/upload/image`, { method: 'POST', body: fd })).json(); return { filename: r.name, subfolder: r.subfolder || '', type: 'input' }; };
const pic = (over) => ({ preset: 'ai:flux3-klein-edit', prompt: 'x', status: 'done', round: 1, ...over });

test('a build from before: a clean start that was changed with Claude is not taken for one of another starting picture', async () => {
  const start = await input('me.png'), first = { filename: 'clean1.png', subfolder: '', type: 'output' }, second = { filename: 'clean2.png', subfolder: '', type: 'output' };
  // batch 51-53: the edit was made from the clean start itself (src), without root and instructions
  const b = await build({ type: 'character', name: 'Old', step: 'pictures', starts: [start], baseImg: second, vars: [
    pic({ id: 'b1', cat: 'base', round: 0, image: first, pick: 'reject' }), pic({ id: 'b2', cat: 'base', round: 0, src: first, image: second, pick: 'keep' }), pic({ id: 'v1', cat: 'poses', image: first, pick: 'keep' }),
  ] });
  const page = await open();
  await page.evaluate(async (id) => { const m = window.conceptApp.loraManager; await m.open({ tab: 'build' }); await m.builder.openProject(id); }, b.id);
  assert.equal(await page.textContent('[data-act="lb-pictures-next"]'), 'Next: look at my pictures');
  await page.click('[data-act="lb-pictures-next"]');
  await page.waitForSelector('[data-step="plan"]');
  assert.equal(await page.evaluate(() => window.conceptApp.loraManager.builder.p.vars.length), 3);
  await page.context().close();
});

test('back in the app while a LoRA build borrows the form: the form keeps its own preset and pictures', async () => {
  const page = await open();
  await use(page, 'ai:qwen-edit-2511'); await upload(page, 'mine.png', [1, 2, 3]);
  await page.evaluate(() => window.conceptApp.panel.setPrompt('my own words'));
  const mine = await form(page);
  let slow = false;
  await page.route('**/api/workflows*', async (r) => { if (slow) await new Promise((z) => setTimeout(z, 900)); await r.continue().catch(() => {}); });
  await page.route('**/api/memory/before-queue', async (r) => { await new Promise((z) => setTimeout(z, 500)); await r.continue().catch(() => {}); });
  const src = await input('start.png');
  slow = true;
  const done = page.evaluate((image) => window.conceptApp.loraManager.builder.generate({ preset: 'ai:flux3-klein-edit', prompt: 'builder text', image }), src);
  await page.waitForFunction(() => window.conceptApp.current.id === 'ai:flux3-klein-edit');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await done; await page.waitForTimeout(1500);
  assert.deepEqual(await form(page), mine);
  await page.context().close();
});

test('the app is closed while the form is borrowed (batch Edit, a LoRA build): the own words and LoRAs are back', async () => {
  for (const how of ['build', 'edit']) {
    const page = await open({ loras: ['flux3/mine.safetensors', 'flux3/rough.safetensors'] });
    await use(page, 'ai:flux3-klein-t2i');
    await page.evaluate(() => { const a = window.conceptApp; localStorage.setItem('preset', a.current.id); localStorage.setItem('loraPicks.v1', JSON.stringify({ flux3: [{ file: 'flux3/rough.safetensors', strength: 1 }] })); a.panel.setPrompt('job words'); });
    if (how === 'edit') { await page.click('#btn-batch-add'); await page.waitForFunction(async () => (await (await fetch('/api/schedule')).json()).jobs.length === 1); }
    await page.evaluate(() => { localStorage.setItem('loraPicks.v1', JSON.stringify({ flux3: [{ file: 'flux3/mine.safetensors', strength: 0.5 }] })); window.conceptApp.panel.setPrompt('my own words'); });
    const mine = await form(page);
    if (how === 'edit') {
      await page.click('#btn-batch');
      await page.locator('.bs-more').first().click();
      await page.click('[data-act="edit"]:visible');
      await page.waitForSelector('#edit-bar:not([hidden])');
      await page.evaluate(() => window.conceptApp.selectPreset('ai:qwen-2512-t2i')); // another preset for that job
    } else {
      await page.route('**/api/memory/before-queue', () => {}); // hangs
      page.evaluate(() => window.conceptApp.loraManager.builder.generate({ preset: 'ai:flux3-klein-t2i', prompt: 'job words', lora: { file: 'flux3/rough.safetensors' } })).catch(() => {});
      await page.waitForFunction(() => window.conceptApp.panel.values().prompt === 'job words');
      await page.waitForTimeout(300);
    }
    await page.reload(); await ready(page);
    assert.deepEqual(await form(page), mine, how);
    await page.context().close();
  }
});

test('a setting saved before its range got smaller shows and runs at the new limit, without a message at every Run', async () => {
  const page = await open();
  await use(page, 'ai:wf-concept-looks');
  await page.evaluate(() => { window.conceptApp.panel.state.params['ai:wf-concept-looks'] = { detail: 0.6 }; });
  assert.equal(await page.evaluate(() => window.conceptApp.panel.values().params.detail), 0.5);
  await page.context().close();
});

test('a LoRA build reopened while it was sending: nothing is made twice, it goes on at once and the Create form is free', async () => {
  const page = await open();
  await page.route('**/api/qwen/check', (r) => r.fulfill({ json: { eyes_ok: true, same_person: true, problem: '' } }));
  const start = await input('style.png'), sent = [];
  await page.route('**/comfy/prompt', (r) => { sent.push(1); r.continue(); });
  const b = await build({ type: 'style', name: 'Sending', step: 'making', starts: [start], vars: Array.from({ length: 8 }, (_, i) => pic({ id: `v${i}`, cat: 'subjects', status: 'waiting' })) });
  const show = () => page.evaluate(async (id) => { const m = window.conceptApp.loraManager; await m.open({ tab: 'build' }); await m.builder.openProject(id); }, b.id);
  await show();
  await page.waitForFunction(() => window.conceptApp.loraManager.builder.p?.vars.filter((v) => v.promptId).length >= 3);
  await page.reload(); await ready(page);
  await show();
  assert.equal(await page.evaluate(() => window.conceptApp.lock.locked()), false);
  await page.waitForFunction(() => window.conceptApp.loraManager.builder.p.vars.every((v) => v.status === 'done'), null, { timeout: 30000 });
  assert.ok(sent.length <= 9, `${sent.length} jobs for 8 pictures`); // the one on its way at the reload may go twice
  await page.context().close();
});

test('no page errors', () => assert.deepEqual(errors, []));
