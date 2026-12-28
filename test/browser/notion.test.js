// COMFY-631: Batch > From Notion, against a stand-in Notion, Claude and ComfyUI.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from '../unit/helpers.js';
import { createMockNotion, NOTION_TEST_KEY } from '../mock-notion.js';
import { launch } from './launch.js';

let s, m, browser, page, tick;
const errors = [];
const shot = (name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : null);
const post = (p, b) => fetch(s.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
const txt = (sel) => page.textContent(sel);
const row = (name) => page.locator('.nr', { has: page.locator('.m b', { hasText: name }) });

before(async () => {
  m = createMockNotion(); const baseURL = await m.start();
  s = await startStack({ gpu: { name: 'NVIDIA GeForce RTX 5080', totalMB: 16303, freeMB: 15000 }, stepMs: 10, claude: true, retired: false, folderWorkflows: false, projects: true, appOptions: { notion: { baseURL }, gpuUtil: async () => 0 } });
  await post('/api/claude/key', { key: 'sk-ant-test-0123456789abcdef' }); await post('/api/claude', { enabled: true });
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'] });
  page = await ctx.newPage(); page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(s.base); await page.waitForFunction(() => window.conceptApp?.current);
});
after(async () => { clearInterval(tick); await browser?.close(); await s?.close(); await m?.close(); });
const fromNotion = async () => { await page.click('#btn-batch'); await page.click('[data-act="from-notion"]'); };

test('without a key it leads to Settings; the key is saved once and never comes back', async () => {
  await fromNotion();
  await page.click('[data-act="notion-settings"]');
  await page.waitForSelector('[data-group="notion"] #st-notion-key');
  assert.match(await page.getAttribute('[data-group="notion"] a', 'href'), /^https:\/\/www\.notion\.so\/developers\/tokens$/);
  await page.fill('#st-notion-key', NOTION_TEST_KEY); await page.click('[data-act="save-notion"]');
  await page.waitForSelector('[data-key="notion-saved"]');
  assert.ok(!(await page.content()).includes(NOTION_TEST_KEY));
  assert.ok(!(await (await fetch(`${s.base}/api/notion`)).text()).includes(NOTION_TEST_KEY));
  await page.click('#sec-image');
});

test('the lists come live from Notion, with where they are and how many rows; the i explains and copies', async () => {
  await fromNotion();
  await page.waitForSelector('[data-part="all"] .nl-list');
  await page.waitForFunction(() => [...document.querySelectorAll('.nl-n')].every((n) => !n.hidden));
  assert.match(await page.locator('.nl-list', { hasText: 'Asset list' }).first().textContent(), /7 rows/);
  await page.click('.nl-i');
  assert.match(await txt('.nl-about'), /Only two columns are a must/);
  await page.click('[data-act="copy-instructions"]');
  await page.waitForFunction(() => /Copied/.test(document.querySelector('[data-act="copy-instructions"]').textContent));
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /Notion/);
  await page.keyboard.press('Escape');
});

test('first time: match the columns; after that the list opens on its rows', async () => {
  await page.locator('.nl-list', { hasText: 'Asset list' }).first().click();
  await page.waitForSelector('[data-act="see-rows"]');
  assert.equal(await txt('.nl-title'), 'Match the columns');
  assert.match(await txt('.nl-unused'), /Not used: Owner/);
  await page.click('[data-act="see-rows"]');
  await page.waitForSelector('.nr');
  assert.equal(await page.locator('.nr').count(), 7);
  assert.equal(await row('Forklift').locator('.ck').getAttribute('aria-checked'), 'false', 'a cut row starts unticked');
  assert.match(await row('Forklift').textContent(), /Cut/);
  assert.match(await row('Cargo crane').locator('.ch').textContent(), /Qwen 2512.*Pixal3D/);
  await page.goBack(); await page.waitForSelector('[data-part="recent"]');
  await page.locator('[data-part="recent"] .nl-list').first().click();
  await page.waitForSelector('.nr');
});

test('a row without a description cannot start; Claude writes one; counts and ticks change the total', async () => {
  assert.ok(await page.isDisabled('.nl-foot [data-act="start"]'));
  await row('Harbor theme').locator('.ck').click(); // no song model in the stand-in
  await row('Old lantern').locator('[data-act="write-one"]').click();
  await page.waitForFunction(() => !document.querySelector('.nl-foot [data-act="start"]').disabled);
  assert.match(await row('Old lantern').textContent(), /old lantern, worn steel/);
  const before = Number(/(\d+) runs/.exec(await txt('.nl-foot'))[1]);
  await row('Harbor at night').locator('.st button[aria-label="More"]').click();
  assert.equal(Number(/(\d+) runs/.exec(await txt('.nl-foot'))[1]), before + 1);
  await row('Harbor at night').locator('.st button[aria-label="Fewer"]').click();
});

test('fix one row: words, an added step, and back to Notion only when asked', async () => {
  await shot('notion-check');
  await row('Harbor at night').click();
  await page.waitForSelector('.nl-side');
  await page.fill('.nl-side .ta', 'A quiet harbor at night');
  await page.click('.nl-side [data-act="add-step"]');
  assert.equal(await page.locator('.nl-side .stp').count(), 2);
  await page.click('.nl-side [data-act="row-done"]');
  await page.waitForSelector('.nl-side', { state: 'detached' });
  assert.match(await row('Harbor at night').textContent(), /A quiet harbor at night/);
  assert.equal(await row('Harbor at night').locator('.cp').count(), 2);
  assert.equal(m.requests.filter((r) => r.method === 'PATCH' && /pages/.test(r.url || r.path)).length, 0, 'nothing was written to Notion');
});

test('Start: the rows run by themselves, one line each in the Batch sheet, and Notion gets the Comfy column', async () => {
  await page.click('.nl-tools [data-act="more"]'); await page.keyboard.press('Escape'); // the menu closes alone
  await page.locator('.nl-h [data-act="none"]').click();
  await row('Cargo crane').locator('.ck').click(); await row('Ship horn').locator('.ck').click();
  await page.click('.nl-foot [data-mode="now"]');
  await page.click('.nl-foot [data-act="start"]');
  await page.waitForSelector('.batch-sheet .bs-step.nrun');
  assert.equal(await page.isVisible('.overlay.notion-lists'), false);
  assert.equal(await page.locator('.bs-step.nrun').count(), 2, 'a line per row');
  assert.match(await txt('.bs-src'), /Asset list.*Open in Notion/);
  await shot('notion-run');
  tick = setInterval(() => s.app.scheduler.tick(), 100);
  for (let i = 0; i < 150 && s.app.scheduler.view().jobs.some((j) => !['done', 'failed'].includes(j.status)); i++) await page.waitForTimeout(200);
  assert.deepEqual(s.app.scheduler.view().jobs.map((j) => j.error).filter(Boolean), []);
  await page.keyboard.press('Escape'); await page.click('#btn-batch');
  await page.waitForTimeout(500);
  assert.match(await txt('.batch-sheet'), /Done · picture and 3D model in Files/);
  await s.app.notionLists.flush();
  assert.equal(m.cell('Cargo crane', 'Comfy'), 'Done');
});

test('a failed step says why, and Try again makes only that step', async () => {
  const j = s.app.scheduler.notionJobs().filter((x) => x.notion.row === 'Cargo crane' && x.notion.role === 'd3')[0];
  const r = await page.evaluate(async (id) => { const { rowsOf } = await import('/js/ui/batch-sheet.js'); const d = await (await fetch('/api/schedule')).json();
    const jobs = d.jobs.map((x) => (x.id === id ? { ...x, status: 'failed', error: 'CUDA out of memory. Allocation on device' } : x));
    const b = document.querySelector('.batch-sheet'); void b; return rowsOf(jobs).map((x) => x.status); }, j.id);
  assert.ok(r.includes('failed'));
  await page.route('**/api/schedule', async (q) => { const a = await q.fetch(); const d = await a.json(); for (const x of d.jobs) if (x.id === j.id) { x.status = 'failed'; x.error = 'CUDA out of memory'; } await q.fulfill({ json: d }); });
  await page.keyboard.press('Escape'); await page.click('#btn-batch');
  await page.waitForSelector('.bs-step.nrun.failed');
  assert.match(await txt('.bs-step.nrun.failed'), /3D model failed: the graphics card was full/);
  assert.match(await txt('.bs-status, .batch-sheet'), /1 failed/);
  const [q] = await Promise.all([page.waitForRequest('**/api/notion/retry'), page.click('.bs-step.nrun.failed [data-act="try-again"]')]);
  assert.deepEqual(q.postDataJSON(), { run: j.notion.run, page: j.notion.page });
  await page.unroute('**/api/schedule');
});

test('a kid device has no From Notion', async () => {
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.body.classList.add('kid-mode'));
  await page.click('#btn-batch');
  assert.equal(await page.locator('[data-act="from-notion"]').count(), 0);
  await page.evaluate(() => document.body.classList.remove('kid-mode'));
});

test('no page errors', () => assert.deepEqual(errors, []));
