// COMFY-617: the 3D builds screens from the picture's menu to the export, on a tablet and a phone (the PC side is a stand-in).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startStack } from '../unit/helpers.js';
import { createMock3d } from '../mock-builds3d.js';
import { GLB } from '../mock-comfy.js';
import { launch } from './launch.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><rect width="600" height="800" fill="#777"/></svg>';
// a square: 4 points, 4 edges, 1 face, 1 quad
const EDGES = Buffer.concat([new Uint32Array([4, 4, 1, 1]), new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), new Uint32Array([0, 1, 1, 2, 2, 3, 3, 0])].map((a) => Buffer.from(a.buffer)));
let s, browser, drive;
const errors = [];
before(async () => {
  const m = createMock3d({ any: PNG, 'model.glb': GLB, 'model.edges': EDGES }, { stepMs: 250 });
  s = await startStack({ folderWorkflows: false, retired: false, claude: true, data: { 'claude-settings.json': { enabled: true }, 'claude-key.json': { key: 'sk-ant-test-000000000000000000' } }, appOptions: { pipeline3d: m.pipeline3d, blender3d: m.blender3d, fetchImpl: async (u, o) => (String(u).includes('study.png') ? new Response(PNG) : fetch(u, o)) } });
  drive = path.dirname(s.app.cfg.driveDir); fs.mkdirSync(path.join(drive, 'Props'), { recursive: true });
  browser = await launch();
});
after(async () => { await browser?.close(); await s?.close(); });

for (const [name, viewport] of [['tablet', { width: 1280, height: 800 }], ['phone', { width: 412, height: 915 }]]) {
  test(`${name}: from a picture to a model in Google Drive`, async () => {
    const ctx = await browser.newContext({ viewport, hasTouch: true, serviceWorkers: 'block' });
    const p = await ctx.newPage(); p.setDefaultTimeout(15000);
    p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
    await p.route(/study\.png/, (r) => r.fulfill({ contentType: 'image/svg+xml', body: SVG }));
    await p.goto(s.base + '/');
    await p.waitForFunction(() => window.conceptApp?.builds3d);
    await p.evaluate(() => window.conceptApp.viewer.open(() => [{ image: { filename: 'study.png', subfolder: '', type: 'output' }, meta: { prompt: 'a study' }, historyId: 'h1', at: Date.now(), tags: [] }], 0));
    await p.click('.viewer-top [data-act="more"]'); await p.click('.amenu [data-act="build3d"]');
    await p.waitForSelector('.b3-pick img');
    const wide = () => p.evaluate(() => { const r = document.querySelector('.builds3d'); return r.scrollWidth - r.clientWidth; });
    await p.waitForFunction(() => document.querySelector('.b3-pick').getBoundingClientRect().height > 100);
    const r = await p.locator('.b3-pick').boundingBox();
    await p.mouse.move(r.x + r.width * 0.2, r.y + r.height * 0.2); await p.mouse.down(); await p.mouse.move(r.x + r.width * 0.5, r.y + r.height * 0.5); await p.mouse.move(r.x + r.width * 0.7, r.y + r.height * 0.8); await p.mouse.up();
    await p.fill('[data-key="what"]', 'Wooden armchair'); await p.fill('[data-key="height"]', '110');
    await p.click('[data-act="b3-create"]');
    await p.waitForSelector('.b3-three'); assert.ok(await wide() <= 0);
    await p.fill('.b3-cl textarea', 'The back legs should be plain'); await p.click('.b3-cl [data-act="send"]');
    await p.waitForSelector('[data-act="b3-remake"]');
    await p.click('[data-act="b3-views"]'); await p.waitForSelector('[data-act="b3-accept"]'); assert.ok(await wide() <= 0);
    await p.click('[data-act="b3-accept"]'); await p.click(`[data-act="${name === 'phone' ? 'b3-plan' : 'b3-build'}"]`);
    await p.waitForFunction(() => /^\d+%$/.test(document.querySelector('.b3-pct')?.textContent) && /left$/.test(document.querySelector('.b3-left').textContent));
    await p.waitForSelector('[data-act="b3-export"]'); assert.ok(await wide() <= 0);
    await p.waitForSelector('.b3-stage[data-state="ready"]');
    assert.match(await p.locator('.b3-stats').textContent(), name === 'phone' ? /\d vertices · \d+ triangles/ : /^4 vertices · 1 faces · 100% quads$/);
    // all of the model is in sight
    assert.ok(await p.evaluate(() => { const g = window.conceptApp.builds3d.stage; return g.frame.ends.every((e) => { const v = e.clone().add(g.frame.mid).project(g.camera); return Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1; }); }));
    const look = () => p.evaluate(() => { const g = window.conceptApp.builds3d.stage, m = g.meshes[0]; return [m.mesh.material === m.own ? 'own' : m.mesh.material === g.clay ? 'clay' : 'hidden', (m.wire || g.net).visible]; });
    for (const [mode, want] of [['clay', ['clay', false]], ['wireframe', ['hidden', true]], ['both', ['clay', true]], ['shaded', ['own', false]]]) { await p.click(`.b3-modes [data-mode="${mode}"]`); assert.deepEqual(await look(), want); }
    await p.click('[data-act="b3-full"]'); await p.waitForSelector('.b3-fullview .b3-stage canvas');
    assert.ok((await p.locator('.b3-fullview .b3-stage').boundingBox()).width >= viewport.width - 1);
    await p.evaluate(() => window.conceptApp.builds3d.paint()); assert.equal(await p.locator('.b3-fullview .b3-stage').count(), 1); // a repaint behind it leaves it full screen
    await p.goBack(); await p.waitForSelector('.b3-slot .b3-stage canvas'); assert.ok(await wide() <= 0);
    await p.click('[data-act="b3-ask"]'); assert.equal(await p.locator('.b3-cl .lb-chip.on').textContent(), name === 'phone' ? 'PC Build' : 'API Build'); await p.click('[data-act="b3-ask"]');
    await p.click('.lb-chip[data-format="fbx"]'); await p.click('[data-act="b3-export"]');
    await p.waitForSelector('.drive-sheet .df-crumb.on');
    if (!(await p.locator('.drive-sheet [data-folder="Props"]').count())) await p.locator('.df-crumb').first().click();
    await p.click('.drive-sheet [data-folder="Props"]');
    await p.waitForFunction(() => document.querySelector('.drive-sheet .df-crumb.on')?.textContent.includes('Props'));
    await p.click('[data-act="save-here"]');
    await p.waitForFunction(() => /Exported to Google Drive/.test(document.querySelector('#toast')?.textContent || ''));
    await p.goBack(); await p.waitForSelector('.lb-list');
    await p.goBack(); await p.waitForFunction(() => !window.conceptApp.builds3d.on);
    await ctx.close();
  });
}
test('the export went to the chosen folder, and no page error', () => {
  assert.deepEqual(fs.readdirSync(path.join(drive, 'Props')).sort(), ['Wooden armchair (2).blend', 'Wooden armchair (2).fbx', 'Wooden armchair.blend', 'Wooden armchair.fbx']);
  assert.deepEqual(errors, []);
});
