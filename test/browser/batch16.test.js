// Batch 16 browser tests, updated for batch 17 and batch 31 (one Claude button: the
// chat bottom right knows the screen; no Claude in the prompt box or the Files
// selection bar; Opus 5.6 / Sonnet 5.6, no Haiku). Claude on the phone (never the
// real API - the server's SDK talks to test/mock-claude.js). Off by default and
// hidden; Settings asks for the key first and never shows it; prompt help from the
// prompt's ⋮ (Write prompt… / Talk prompt) in a sheet with the model switch;
// Claude fills the form and stops (orange marks until the run finishes, no
// summary, no Undo, no chat memory); voice that sends by itself; the floating
// Ask Claude button (answers only); Ask Claude from the viewer and from Files
// (back on the form with no stale Back step and the top bar in place); a built
// workflow as a one-off preset; variations into the batch (not started); the
// monthly limit message. Plus the node view fit fix.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startStack, ROOT } from '../unit/helpers.js';
import { launch, toggleFiles } from './launch.js';

const SHOTS = path.join(ROOT, 'test/browser/screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
const KEY = 'sk-ant-test-0123456789abcdefghijklmnop';
let s, browser, ctx, page;
const errors = [];

before(async () => {
  s = await startStack({ stepMs: 30, folderWorkflows: false, claude: true, ollamaOptions: { exclude: ['qwen4:35b-a3b'] } });
  browser = await launch();
  ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  // A stand-in for the phone's speech recognizer (Web Speech): hears two partials, then the user stops talking.
  await ctx.addInitScript(() => {
    class FakeRec {
      start() {
        window.__recStarted = (window.__recStarted || 0) + 1;
        const said = window.__say || 'make it rain at night';
        const res = (t, final) => { const r = [{ transcript: t }]; r.isFinal = final; return { results: [r] }; };
        setTimeout(() => this.onresult?.(res(said.split(' ').slice(0, 2).join(' '), false)), 80);
        setTimeout(() => this.onresult?.(res(said, true)), 400);
        this.t = setTimeout(() => this.onend?.(), window.__silenceMs || 900);
      }
      stop() { clearTimeout(this.t); setTimeout(() => this.onend?.(), 10); }
      abort() { clearTimeout(this.t); setTimeout(() => this.onend?.(), 10); }
    }
    window.SpeechRecognition = FakeRec; window.webkitSpeechRecognition = FakeRec; // Chrome has an unprefixed one too
  });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.goto(s.base + '/');
  await page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current);
});
after(async () => { await browser?.close(); await s?.close(); });

const app = (fn, arg) => page.evaluate(fn, arg);
const shot = (name) => page.screenshot({ path: path.join(SHOTS, `b16-${name}.png`) });
const comfyPrompts = async () => (await (await fetch(s.mockBase + '/mock/requests')).json()).filter((r) => r.path === '/prompt').length;
/** A finished picture in This session (the strip is empty again after a reload). */
async function ensureResult() {
  if (await page.locator('#thumbs .thumb.s-done').count()) return;
  await pick('ai:klein-4b-t2i');
  if (!(await page.inputValue('#prompt')).trim()) await page.fill('#prompt', 'a scout mech');
  await page.fill('#batch', '1'); await page.locator('#batch').dispatchEvent('change');
  await page.click('#btn-generate');
  await page.waitForSelector('#thumbs .thumb.s-done', { timeout: 15000 });
  await page.waitForFunction(() => !window.conceptApp.lock.locked());
}
const claudeReqs = async () => (await fetch(s.claudeBase + '/mock/requests')).json();
const resetClaude = () => fetch(s.claudeBase + '/mock/reset', { method: 'POST' });
async function pick(id) { await page.click('#preset-btn'); await page.click(`#picker .ent[data-preset="${id}"] .nm`); await page.waitForFunction((x) => window.conceptApp.current?.id === x, id); }
async function reload() { await page.reload(); await page.waitForFunction(() => (window.conceptApp?.workflows?.length || 0) > 10 && window.conceptApp.current && window.conceptApp.claude?.status); }
/** Batch 31: the Claude button's chat: type, send; resolves on the answer or an error. */
async function chatSend(text) {
  if (!(await page.locator('.claude-sheet[data-mode="chat"]').count())) await page.click('.claude-fab');
  await page.waitForSelector('.claude-sheet[data-mode="chat"]');
  const n = await page.locator('.claude-sheet .cl-said').count();
  await page.fill('.claude-sheet .cl-input', text);
  await page.click('.claude-sheet [data-act="send"]');
  await page.waitForFunction((k) => document.querySelectorAll('.claude-sheet .cl-said').length > k || document.querySelector('.claude-sheet .cl-error'), n, { timeout: 15000 });
}
const closeSheet = () => app(() => { window.conceptApp.claude.sheet.close(); window.conceptApp.claude.chat.close(); window.conceptApp.claude.variationsSheet.close(); }); // batch 19: + the chat
/** The top bar is on screen and the page frame never moved (only the form scrolls). */
const frameInPlace = () => app(() => ({ scrolled: document.scrollingElement.scrollTop, topBar: Math.round(document.querySelector('.topbar').getBoundingClientRect().top) }));

test('off by default: no floating button, no Claude in the prompt ⋮, the viewer or Files; nothing sent', async () => {
  assert.equal(await page.isVisible('#btn-menu'), true, 'gear in the top bar');
  assert.equal(await page.isVisible('.claude-fab'), false);
  await page.click('#prompt-more');
  assert.equal(await page.locator('.amenu [data-act="write-prompt"]').count(), 0);
  assert.equal(await page.locator('.amenu [data-act="expand"]').count(), 1);
  await page.keyboard.press('Escape');
  // a result to open in the viewer (and for Files later)
  await pick('ai:klein-4b-t2i');
  await page.fill('#prompt', 'a weathered scout mech crouched in a foggy pine forest');
  await page.fill('#batch', '2'); await page.locator('#batch').dispatchEvent('change');
  await page.click('#btn-generate');
  await page.waitForFunction(() => [...document.querySelectorAll('#thumbs .thumb')].filter((e) => e.className.includes('s-done')).length === 2, null, { timeout: 15000 });
  await page.click('#thumbs .thumb.s-done');
  await page.click('.viewer [data-act="more"]');
  assert.equal(await page.locator('.amenu [data-act="ask-claude"]').count(), 0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.viewer', { state: 'hidden' });
  assert.equal((await claudeReqs()).length, 0);
});

test('Settings: turning Claude on with no key asks for the key first; the key never comes back', async () => {
  await page.$eval('#btn-settings', (b) => b.click());
  await page.waitForSelector('.settings-sheet');
  assert.match(await page.textContent('.settings-sheet'), /About \$0\.00 of \$50\.00 used this month/, 'batch 31: $50 by default');
  // batch 31: the Claude card: model Opus 5.6 / Sonnet 5.6 (no Haiku), pictures per message 12 with its cost
  assert.deepEqual(await page.$$eval('.settings-sheet .cl-seg button', (b) => b.map((x) => x.textContent)), ['Opus 5.6', 'Sonnet 5.6']);
  assert.equal(await page.getAttribute('.settings-sheet .cl-seg [data-model="opus"]', 'aria-checked'), 'true');
  assert.equal(await page.inputValue('#st-pics'), '12');
  assert.match(await page.textContent('#st-pics-cost'), /12 pictures add up to about \$0\.07 to each message with Opus 5\.6/);
  assert.doesNotMatch(await page.textContent('.settings-sheet'), /Haiku/);
  assert.match(await page.textContent('.settings-sheet'), /platform\.claude\.com/);
  assert.match(await page.textContent('.settings-sheet'), /Reset to defaults when the app closes/);
  assert.doesNotMatch(await page.textContent('.settings-sheet'), /null|undefined/);
  assert.equal(await page.isChecked('#st-claude-on'), false);
  await page.check('#st-claude-on');
  await page.waitForSelector('#st-key');
  assert.match(await page.textContent('.settings-sheet'), /Add your API key below/);
  assert.equal(await app(() => document.activeElement?.id), 'st-key');
  assert.equal(await app(() => window.conceptApp.claude.fab.hidden), true, 'still off until the key is saved');
  await page.fill('#st-key', KEY);
  await page.click('[data-act="save-key"]');
  await page.waitForSelector('[data-key="saved"]');
  assert.match(await page.textContent('[data-key="saved"]'), /Saved on your PC/);
  assert.equal(await page.isChecked('#st-claude-on'), true);
  await page.waitForFunction(() => !window.conceptApp.claude.fab.hidden);
  await shot('settings');
  const html = await page.content();
  assert.doesNotMatch(html, /sk-ant-test/, 'the key is not in the page');
  assert.doesNotMatch(JSON.stringify(await app(() => window.conceptApp.claude.status)), /sk-ant/);
  await page.goBack(); // Settings is a page: no X (item 167)
});

test('batch 31: the prompt ⋮ has no Claude (Write / Talk prompt are Qwen only, and Qwen is not installed here)', async () => {
  await pick('ai:qwen-2512-t2i');
  assert.equal(await page.locator('#claude-box, #claude-host').count(), 0, 'no Claude box on the form');
  await page.click('#prompt-more');
  assert.equal(await page.locator('.amenu [data-act="write-prompt"], .amenu [data-act="talk-prompt"]').count(), 0);
  assert.equal(await page.locator('.amenu .claude-logo').count(), 0);
  await page.keyboard.press('Escape');
});

test('the Claude button (batch 19: a chat; batch 31: knows the screen): answers, remembers the chat, voice, the model switch', async () => {
  const fab = await page.locator('.claude-fab').boundingBox();
  assert.equal(await app(() => document.querySelector('.claude-fab').parentElement.className), 'topbar', 'in the top bar on the form');
  assert.ok(fab.x + fab.width > 200 && fab.y < 60, 'top right, before Files, Edit and the menu');
  const before_ = await app(() => JSON.stringify(window.conceptApp.panel.state));
  await app(() => sessionStorage.removeItem('claudeChat.v1'));
  await resetClaude();
  await page.click('.claude-fab');
  await page.waitForSelector('.claude-sheet[data-mode="chat"]');
  assert.equal(await page.textContent('.claude-sheet [data-act="chat-screen"]'), 'Create', 'the screen label');
  assert.deepEqual(await page.$$eval('.claude-sheet .cl-seg button', (b) => b.map((x) => x.dataset.model)), ['opus', 'sonnet']);
  assert.equal(await page.getAttribute('.claude-sheet .cl-seg [data-model="opus"]', 'aria-checked'), 'true', 'Opus 5.6 by default');
  assert.equal(await page.locator('.claude-sheet .cl-pill [data-act="talk"]').count(), 1, 'the mic');
  await page.fill('.claude-sheet .cl-input', 'QUESTION what does guidance do?');
  await page.click('.claude-sheet [data-act="send"]');
  await page.waitForSelector('.claude-sheet .cl-said .cl-text');
  assert.equal(await app(() => JSON.stringify(window.conceptApp.panel.state)), before_, 'a question changes nothing');
  const req = (await claudeReqs())[0].body;
  assert.equal(req.model, 'claude-opus-5-6');
  assert.deepEqual(req.tools.map((t) => t.name), ['get_form', 'list_presets', 'get_preset', 'search_history', 'view_picture', 'set_form', 'set_preset_settings', 'load_pictures', 'add_variations', 'get_preset_graph', 'node_info', 'propose_graph']);
  assert.match(JSON.stringify(req.messages.at(-1)), /\[Screen: Create\]/);
  assert.match(await page.textContent('.claude-sheet .cl-said .cl-cost'), /Opus 5\.6 · /);
  await shot('chat');
  // Sonnet for this chat
  await page.click('.claude-sheet .cl-seg [data-model="sonnet"]');
  await resetClaude();
  await page.fill('.claude-sheet .cl-input', 'QUESTION and steps?');
  await page.click('.claude-sheet [data-act="send"]');
  await page.waitForFunction(() => document.querySelectorAll('.claude-sheet .cl-said').length === 2);
  assert.equal((await claudeReqs())[0].body.model, 'claude-sonnet-5-6');
  await page.click('.claude-sheet .cl-seg [data-model="opus"]');
  await closeSheet();
  // the chat is still there when it opens again (wiped only when the app closes)
  await page.click('.claude-fab');
  await page.waitForSelector('.claude-sheet[data-mode="chat"] .cl-said');
  await page.fill('.claude-sheet .cl-input', 'REMEMBER');
  await page.click('.claude-sheet [data-act="send"]');
  await page.waitForFunction(() => /I see 4 earlier message/.test(document.querySelector('.claude-sheet .cl-chat')?.textContent || ''));
  // voice: listens, shows the words and sends by itself when you stop talking
  await resetClaude();
  await app(() => { window.__say = 'QUESTION what is a negative prompt'; window.__silenceMs = 900; });
  await page.click('.claude-sheet [data-act="talk"]');
  await page.waitForSelector('.claude-sheet .cl-listen:not([hidden])');
  await page.waitForFunction(() => /negative prompt/.test([...document.querySelectorAll('.claude-sheet .cl-you')].at(-1)?.textContent || '') && document.querySelectorAll('.claude-sheet .cl-said').length === 4, null, { timeout: 10000 });
  assert.match(JSON.stringify((await claudeReqs())[0].body.messages.at(-1)), /QUESTION what is a negative prompt/);
  await closeSheet();
  // also on Files (in the corner)
  await toggleFiles(page);
  await page.waitForSelector('.history .thumb[data-id]');
  assert.equal(await page.isVisible('.claude-fab'), true);
  await app(() => window.conceptApp.historyView.close());
});

test('viewer: ⋮ Ask Claude about this opens the same chat with the picture; a fix lands on the form, no stale Back step', async () => {
  await ensureResult();
  await page.click('#thumbs .thumb.s-done');
  await page.click('.viewer [data-act="more"]');
  assert.equal(await page.locator('.amenu [data-act="ask-claude"]').count(), 1);
  await page.click('.amenu [data-act="ask-claude"]');
  await page.waitForSelector('.claude-sheet[data-mode="chat"][data-screen="viewer"]');
  assert.equal(await page.textContent('.claude-sheet [data-act="chat-screen"]'), 'Viewer');
  assert.equal(await page.locator('.claude-sheet .cl-attach-strip .cl-bigpic img').count(), 1, 'the picture is attached (batch 54: one picture shows big, without a thumbnail row)');
  assert.match(await page.textContent('.claude-sheet .cl-attach-strip'), /1 picture sent with each message/);
  await shot('viewer-chat');
  await resetClaude();
  await chatSend('Fix this result: the hands look melted and the armor is way too clean');
  await page.waitForSelector('.claude-sheet .cl-changed', { timeout: 10000 });
  await page.waitForSelector('.viewer', { state: 'hidden' });
  assert.equal(await page.textContent('.claude-sheet [data-act="chat-screen"]'), 'Create', 'the chat follows to the form');
  const req = (await claudeReqs())[0].body;
  assert.equal(req.model, 'claude-opus-5-6');
  const img = req.messages.at(-1).content.find((c) => c.type === 'image');
  assert.ok(img && img.source.media_type === 'image/jpeg' && img.source.data.length > 50, 'the picture went along (JPEG)');
  assert.match(JSON.stringify(req.messages.at(-1)), /\[Screen: Viewer\][^]*seed \d+/);
  assert.match(await app(() => window.conceptApp.panel.state.prompt), /five-fingered hands/);
  assert.equal(await page.locator('.prompt-field.claude-changed').count(), 1, 'orange mark on what changed');
  assert.equal(await app(() => history.state?.viewer || null), null, 'the viewer left no Back entry');
  await closeSheet();
  assert.deepEqual(await frameInPlace(), { scrolled: 0, topBar: 0 });
});

test('Files: no Claude button in the selection bar; the Claude button sees the selection (tap order); the selection stays; a merge builds a one-off workflow', async () => {
  await toggleFiles(page);
  await page.waitForSelector('.history .thumb[data-id]');
  const ids = await page.$$eval('.history .thumb[data-id]', (b) => b.map((x) => x.dataset.id));
  assert.ok(ids.length >= 2);
  await app((x) => { const hv = window.conceptApp.historyView; hv.startSelect(x[1]); hv.toggleSelect(x[0]); }, ids);
  assert.equal(await page.locator('.sel-bar [data-act="ask-claude"]').count(), 0, 'batch 31: gone from the selection bar');
  assert.equal(await page.locator('.sel-bar [data-act="more"]').count(), 0, 'batch 17: no ⋮ in the selection bar');
  await app(() => sessionStorage.removeItem('claudeChat.v1'));
  await page.click('.claude-fab');
  await page.waitForSelector('.claude-sheet[data-mode="chat"][data-screen="files"]');
  assert.equal(await page.textContent('.claude-sheet [data-act="chat-screen"]'), 'Files, 2 selected');
  assert.deepEqual(await page.$$eval('.claude-sheet .cl-attach-strip .cl-pick b', (b) => b.map((x) => x.textContent)), ['1', '2']);
  await shot('files-chat');
  // a question: answered in the chat, nothing changed, the selection stays
  await resetClaude();
  await chatSend('QUESTION which one is sharper?');
  assert.match(await page.textContent('.claude-sheet .cl-said:last-child'), /2 picture\(s\)/);
  const q = (await claudeReqs())[0].body;
  assert.equal(q.model, 'claude-opus-5-6');
  // tap order: picture 1 is the one tapped first
  const last = JSON.stringify(q.messages.at(-1).content);
  assert.match(last, new RegExp(`Picture 1[^]*Picture 2`));
  assert.match(last, new RegExp(`picture 1 \\(history id ${ids[1]}\\)`));
  assert.equal(await app(() => window.conceptApp.historyView.selecting), true, 'the selection stays while the chat is open');
  // merge: Claude builds a workflow, checked against ComfyUI, loaded as a one-off preset
  await chatSend('The robot from 3, lighting from 1, colours from 2');
  await page.waitForFunction(() => window.conceptApp.current?.claude);
  assert.equal(await app(() => window.conceptApp.current.label), 'Merge 4 looks');
  assert.equal(await page.isVisible('#history-host'), true, 'Files stays, with the selection');
  assert.equal(await app(() => window.conceptApp.historyView.selecting), true);
  await page.click('.claude-sheet [data-act="show-form"]');
  await page.waitForSelector('.claude-sheet', { state: 'detached' });
  await page.waitForSelector('#history-host', { state: 'hidden' });
  assert.equal(await page.textContent('#preset-crumb'), 'Claude');
  assert.equal(await page.locator('#preset-btn.one-off').count(), 1);
  assert.equal(await app(() => history.state?.history || null), null, 'Files left no Back entry');
  assert.deepEqual(await frameInPlace(), { scrolled: 0, topBar: 0 });
  const refsFilled = await app(() => Object.values(window.conceptApp.refs.values).filter(Boolean).length);
  assert.ok(refsFilled >= 1, 'the pictures went into its slots');
  await shot('files-result');
  await pick('ai:klein-4b-t2i');
});

test('variations: N jobs land in the batch NOT started, each editable / removable', async () => {
  await pick('ai:klein-4b-t2i');
  const before_ = (await (await fetch(s.base + '/api/schedule')).json());
  await resetClaude();
  await chatSend('Give me 6 takes on this: 3 lighting moods, each from a low and a high angle');
  await page.waitForSelector('.cl-variations', { timeout: 15000 });
  assert.equal((await claudeReqs())[0].body.model, 'claude-opus-5-6', 'Opus 5.6 (the default)');
  assert.match(await page.textContent('.cl-variations'), /Added 6 jobs to the batch — not started/);
  assert.equal(await page.locator('.cl-variations .cl-job').count(), 6);
  const sched = await (await fetch(s.base + '/api/schedule')).json();
  const added = sched.jobs.slice(before_.jobs.length);
  assert.equal(added.length, 6);
  assert.ok(added.every((j) => j.status === 'waiting'));
  assert.equal(sched.state, 'idle', 'not started');
  assert.equal(new Set(added.map((j) => j.meta.prompt)).size, 6, 'each job differs');
  assert.equal(await page.textContent('#batch-count'), String(before_.jobs.filter((j) => j.status === 'waiting').length + 6));
  await shot('variations');
  // Remove all takes them out again
  await page.click('.cl-variations [data-act="remove-all"]');
  await page.waitForFunction(async (n) => (await (await fetch('/api/schedule')).json()).jobs.length === n, before_.jobs.length);
  await closeSheet();
});

test('monthly limit reached: a plain message in the chat, nothing sent', async () => {
  const st = await (await fetch(s.base + '/api/claude')).json();
  await fetch(s.base + '/api/claude', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ limitUsd: Math.floor(st.spentUsd * 100) / 100 }) });
  await resetClaude();
  await chatSend('make it rain');
  assert.match(await page.textContent('.claude-sheet .cl-error'), /Monthly limit reached: about \$[\d.]+ of \$[\d.]+ used\. Claude is back on/);
  assert.equal((await claudeReqs()).length, 0);
  await closeSheet();
  await page.$eval('#btn-settings', (b) => b.click());
  await page.waitForSelector('.settings-sheet');
  assert.match(await page.textContent('.settings-sheet'), /The limit is reached/);
  await shot('limit');
  await page.goBack(); // Settings is a page: no X (item 167)
  await fetch(s.base + '/api/claude', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ limitUsd: 20 }) });
});

test('switching Claude off hides everything again', async () => {
  await page.$eval('#btn-settings', (b) => b.click());
  await page.uncheck('#st-claude-on');
  await page.waitForFunction(() => window.conceptApp.claude.fab.hidden);
  await page.goBack(); // Settings is a page: no X (item 167)
  await page.click('#prompt-more');
  assert.equal(await page.locator('.amenu [data-act="write-prompt"], .amenu [data-act="talk-prompt"]').count(), 0);
  await page.keyboard.press('Escape');
  await ensureResult();
  await page.click('#thumbs .thumb.s-done');
  await page.click('.viewer [data-act="more"]');
  assert.equal(await page.locator('.amenu [data-act="ask-claude"]').count(), 0);
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  await page.waitForSelector('.viewer', { state: 'hidden' });
  await toggleFiles(page);
  await page.waitForSelector('.history .thumb[data-id]');
  const id = await page.$eval('.history .thumb[data-id]', (b) => b.dataset.id);
  await app((x) => window.conceptApp.historyView.startSelect(x), id);
  assert.equal(await page.isVisible('.claude-fab'), false);
  await app(() => window.conceptApp.historyView.close()); // close() leaves the selection too, in one Back step
});

test('the node view fits the whole graph into view when it is loaded or shown', async () => {
  await pick('ai:z-image-turbo');
  await page.$eval('#btn-canvas', (b) => b.click());
  await page.waitForSelector('#node-view iframe');
  const frame = await (await page.$('#node-view iframe')).contentFrame();
  await frame.waitForLoadState('domcontentloaded');
  // A stand-in for ComfyUI's app with LiteGraph's DragAndScale (screen = (pos + offset) * scale).
  // Like on the phone, a loaded graph lands far outside the view at 90 % zoom.
  await frame.evaluate(() => {
    const el = document.getElementById('graph'); el.style.height = '600px';
    const nodes = [];
    window.app = {
      graph: { _nodes: nodes, arrange() {}, setDirtyCanvas() {} },
      canvas: { canvas: el, ds: { scale: 0.9, offset: [0, 0] }, setDirty() {} },
      async loadApiJson(wf) { nodes.length = 0; Object.keys(wf).forEach((k, i) => nodes.push({ id: k, pos: [3000 + (i % 4) * 320, 2400 + Math.floor(i / 4) * 220], size: [280, 160] })); },
    };
    window.inView = () => { const { ds } = window.app.canvas, w = el.clientWidth, h = el.clientHeight; return window.app.graph._nodes.filter((n) => { const x = (n.pos[0] + ds.offset[0]) * ds.scale, y = (n.pos[1] + ds.offset[1]) * ds.scale; return x >= 0 && y >= 0 && x + n.size[0] * ds.scale <= w + 1 && y + n.size[1] * ds.scale <= h + 1; }).length; };
  });
  await frame.waitForFunction(() => window.app.graph._nodes.length > 0, null, { timeout: 25000 });
  await frame.waitForFunction(() => window.inView() === window.app.graph._nodes.length, null, { timeout: 5000 });
  const n = await frame.evaluate(() => ({ all: window.app.graph._nodes.length, inView: window.inView() }));
  assert.ok(n.all >= 5, `nodes loaded: ${n.all}`);
  assert.equal(n.inView, n.all, 'every node within the visible canvas');
  // shown again after being scrolled away: fitted again
  await page.$eval('#btn-canvas', (b) => b.click());
  await frame.evaluate(() => { window.app.canvas.ds.offset = [-9000, -9000]; });
  await page.$eval('#btn-canvas', (b) => b.click());
  await frame.waitForFunction(() => window.inView() === window.app.graph._nodes.length, null, { timeout: 5000 });
  await page.$eval('#btn-canvas', (b) => b.click());
});

test('no page errors in the batch 16 run', () => { assert.deepEqual(errors, []); });
