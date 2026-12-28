// The Claude button (2026-12-15): it never covers content. It sits in the top bar
// of whatever is in front (the app's top bar on the form / Files / LoRAs, the
// picture viewer's, a player's, Settings') and is hidden while its own chat is
// open. Checked on a phone and a tablet.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from '../unit/helpers.js';
import { allFiles, launch } from './launch.js';

const KEY = 'sk-ant-test-0123456789abcdefghijklmnop';
let s, browser;
before(async () => {
  s = await startStack({ stepMs: 20, folderWorkflows: false, claude: true });
  browser = await launch();
});
after(async () => { await browser?.close(); await s?.close(); });

/** Where the button is: its bar, and whether it is fully inside that bar with nothing else under or over it. */
const where = (page) => page.evaluate(() => {
  const f = document.querySelector('.claude-fab');
  if (!f || f.hidden || !f.getClientRects().length) return null;
  const b = f.getBoundingClientRect(), bar = f.parentElement, bb = bar.getBoundingClientRect();
  const clash = [...bar.children].filter((c) => c !== f && c.getClientRects().length).some((c) => { const r = c.getBoundingClientRect(); return r.right > b.left + 1 && r.left < b.right - 1 && r.bottom > b.top + 1 && r.top < b.bottom - 1; });
  const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
  return { bar: bar.className, inside: b.left >= bb.left - 1 && b.right <= bb.right + 1 && b.top >= bb.top - 1 && b.bottom <= bb.bottom + 1, clash, reachable: !!hit && (f === hit || f.contains(hit)), overflow: bar.scrollWidth > bar.clientWidth + 1 };
});

for (const [name, viewport] of [['phone', { width: 360, height: 760 }], ['tablet', { width: 800, height: 1280 }]]) {
  test(`${name}: the Claude button is in the front screen's top bar, never over content`, async () => {
    const ctx = await browser.newContext({ viewport, hasTouch: true, isMobile: name === 'phone' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(s.base + '/');
    await page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
    const ok = async (bar, label) => {
      await page.waitForFunction((c) => { const f = document.querySelector('.claude-fab'); return f && !f.hidden && f.parentElement?.classList.contains(c); }, bar);
      const w = await where(page);
      assert.ok(w, `${label}: shown`);
      assert.equal(w.inside, true, `${label}: inside its bar`);
      assert.equal(w.clash, false, `${label}: no other control under it`);
      assert.equal(w.overflow, false, `${label}: the bar still fits`);
      assert.equal(w.reachable, true, `${label}: nothing on top of it`);
    };
    // off (the first run only; the server remembers it): hidden
    if (name === 'phone') assert.equal(await page.isVisible('.claude-fab'), false);
    // Settings (a page): turn it on; the button stays in the app's top bar, none beside the ✕
    await page.$eval('#btn-settings', (b) => b.click());
    await page.waitForSelector('.settings-sheet');
    if (!(await page.isChecked('#st-claude-on'))) await page.check('#st-claude-on');
    if (await page.isVisible('#st-key')) { await page.fill('#st-key', KEY); await page.click('[data-act="save-key"]'); await page.waitForSelector('[data-key="saved"]'); }
    assert.equal(await page.locator('.settings-sheet .claude-fab').count(), 0);
    await ok('topbar', 'Settings');
    await page.goBack(); // Settings is a page: no X (item 167)
    await page.waitForSelector('.settings-sheet', { state: 'detached' });
    await ok('topbar', 'form');
    // a few pictures, then the viewer
    await page.click('#preset-btn'); await page.click('#picker .ent[data-preset="ai:klein-4b-t2i"] .nm');
    await page.fill('#prompt', 'a long prompt that wraps over two lines under the picture in the viewer, like the one in the screenshot, running right to the edge');
    await page.fill('#batch', '3'); await page.locator('#batch').dispatchEvent('change');
    await page.click('#btn-generate');
    await page.waitForFunction(() => document.querySelectorAll('#thumbs .thumb.s-done').length >= 3, null, { timeout: 20000 });
    await page.waitForFunction(() => !window.conceptApp.lock.locked());
    await ok('topbar', 'form with results');
    await page.click('#thumbs .thumb.s-done');
    await page.waitForSelector('.viewer:not([hidden])');
    await ok('viewer-top', 'viewer');
    // the prompt text under the picture is clear of it
    const cap = await page.locator('.viewer-caption').boundingBox(), fab = await page.locator('.claude-fab').boundingBox();
    assert.ok(fab.y + fab.height < cap.y, 'viewer: well above the prompt text');
    await page.click('.viewer .claude-fab');
    await page.waitForSelector('.claude-sheet[data-mode="chat"]');
    assert.equal(await page.textContent('.claude-sheet [data-act="chat-screen"]'), 'Viewer');
    await page.waitForFunction(() => document.querySelector('.claude-fab').hidden, null, { timeout: 2000 });
    await page.evaluate(() => window.conceptApp.claude.chat.close());
    await ok('viewer-top', 'viewer after the chat');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.viewer', { state: 'hidden' });
    await ok('topbar', 'back on the form');
    // Files and LoRAs keep the app's top bar
    await allFiles(page); await page.waitForSelector('.history');
    await ok('topbar', 'Files');
    await page.evaluate(() => window.conceptApp.goPage('create'));
    await page.$eval('#nav-loras', (b) => b.click());
    await ok('topbar', 'LoRAs');
    await page.evaluate(() => window.conceptApp.goPage('create'));
    // players: their own top bar
    await page.evaluate(() => window.conceptApp.openFile({ filename: 'clip_00001_.webm', subfolder: 'concept-app', type: 'output' }, {}));
    await page.waitForSelector('.video-player:not([hidden])');
    await ok('ov-top', 'video player');
    await page.goBack(); await page.waitForSelector('.video-player', { state: 'hidden' });
    await page.evaluate(() => window.conceptApp.openFile({ filename: 'tone_00001.flac', subfolder: 'concept-app', type: 'output' }, { prompt: 'a short tone' }));
    await page.waitForSelector('.audio-player:not([hidden])');
    await ok('ov-top', 'audio player');
    await page.goBack(); await page.waitForSelector('.audio-player', { state: 'hidden' });
    await ok('topbar', 'back again');
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}
