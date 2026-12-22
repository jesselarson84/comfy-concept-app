// Kid mode in the real app: a LoRA build made on another device opens without its prompts, and its planned
// pictures are not sent to ComfyUI without them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from '../unit/helpers.js';
import { launch } from './launch.js';

test("a kid device can open another device's build, but not make its planned pictures without the prompts", async () => {
  const classifier = { start: async () => {}, status: () => ({ state: 'ready', error: '' }), scores: async (p) => p.map(() => 0.02) };
  const s = await startStack({ folderWorkflows: false, retired: false, appOptions: { classifier, kidsafeOptions: { qwen: { moderate: async () => ({ ok: true }) } } } });
  const browser = await launch();
  try {
    const cookie = 'cdev=adultadultadultadult';
    const adult = async (m, p, b) => (await fetch(s.base + p, { method: m, headers: { cookie, 'Content-Type': 'application/json' }, body: b && JSON.stringify(b) })).json();
    await adult('GET', '/api/config'); await adult('POST', '/api/kidsafe/pin', { pin: '2468' });
    const b = await adult('POST', '/api/lora-builds', { project: { type: 'theme', name: 'Robo', step: 'making', starts: [{ filename: 'a.png' }], vars: [{ id: 'v1', cat: 'objects', label: 'A lamp', prompt: 'a secret lamp', preset: 'ai:flux3-klein-edit', status: 'waiting' }] } });
    const page = await (await browser.newContext()).newPage();
    const errors = [], sent = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (r) => { if (r.method() === 'POST' && /\/comfy\/prompt/.test(r.url())) sent.push(r.url()); });
    await page.goto(s.base + '/');
    await page.evaluate(() => fetch('/api/kidsafe/device', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"on":true}' }).then((r) => { if (!r.ok) throw new Error(String(r.status)); }));
    await page.reload();
    await page.waitForFunction(() => window.conceptApp?.current);
    await page.evaluate(() => window.conceptApp.loraManager.open({ tab: 'build' }));
    await page.evaluate((id) => window.conceptApp.loraManager.builder.openProject(id), b.id);
    await page.waitForFunction(() => /planned on another device/.test(document.body.textContent), null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => document.body.textContent.includes('a secret lamp')), false);
    await page.waitForTimeout(800); // a wrong send or save would come now
    assert.deepEqual(sent, []); assert.deepEqual(errors, []);
    const real = await adult('GET', `/api/lora-builds/${b.id}`);
    assert.deepEqual([real.vars[0].prompt, real.vars[0].status], ['a secret lamp', 'waiting']);
  } finally { await browser.close(); await s.close(); }
});
