// Batch 50: LoRA Build UI (one button set, flow footer, flat disabled, tappable steps, build menu, tabs hidden in a build)
// and the Android blank-screen guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, startStack } from './helpers.js';
import { toolsFor } from '../../server/claude.js';
import { cleanProject } from '../../server/lora-builds.js';
import { summary, newProject, planClaudeEdit, CLAUDE_EDIT_KEEP } from '../../app/js/lib/lora-build.js';

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

test('the step button is not sticky and a disabled button is flat, not faded', () => {
  const css = read('app/styles.css');
  assert.doesNotMatch(css, /\.lb-cta \{[^}]*position: sticky/);
  assert.match(css, /\.lb-cta \.btn:disabled[^{]*\{ opacity: 1; background: #26272c/);
  assert.doesNotMatch(css, /\.lb-cta \.btn:disabled \{ opacity: \.45/);
});

test('builds: long-press menu (Move to project, Delete), no Delete links in the steps', () => {
  const s = read('app/js/ui/lora-builder.js');
  assert.doesNotMatch(s, /lb-dots/, 'no three-dots button');
  assert.match(s, /long-press on the card/);
  assert.match(s, /'Move to project'/);
  assert.doesNotMatch(s, /Delete this build/);
  assert.match(s, /setTimeout\(\(\) => \{ t = null; this\.pressed = true;/);
  assert.match(read('app/js/main.js'), /pickProject: \(\) => projectSheet\.pick\(/);
});

test('a build keeps the Files project it was moved to, and the list summary carries it', () => {
  const p = { ...newProject({ type: 'character' }), fproject: 'p_ab12cd34' };
  assert.equal(cleanProject(p, p.id).fproject, 'p_ab12cd34');
  assert.equal(cleanProject({ ...p, fproject: '../x' }, p.id).fproject, '');
  assert.equal(summary(cleanProject(p, p.id)).project, 'p_ab12cd34');
});

test('steps are tappable and start over asks first; the tab strip hides inside a build', () => {
  const s = read('app/js/ui/lora-builder.js');
  assert.match(s, /dataset: \{ act: 'lb-goto', step: go\[k\] \}/);
  assert.match(s, /confirmDialog\(msg, 'Start over'\)/);
  assert.match(s, /The PC is still making pictures\. Wait until it is done/);
  assert.match(read('app/js/ui/lora-manager.js'), /this\.tabsEl\.hidden = this\.tab === 'build' && this\.builder\.view !== 'list'/);
});

test('Android: an empty saved page is not "restored", and a blank page reloads on resume and on the icon launch', () => {
  const j = read('android/app/src/main/java/app/jesse/comfyconcept/MainActivity.java');
  assert.match(j, /saved\.getSize\(\) > 0/);
  assert.match(j, /private void ensurePageShowing\(\)/);
  assert.match(j, /Intent\.ACTION_MAIN\.equals/);
  assert.match(j, /"about:blank"\.equals\(u\)\)\) loadHome\(\)/);
});

test('the LoRA Build styles use the app colors: no teal, no red fills, no private blue', () => {
  const css = read('app/styles.css');
  const lb = css.slice(css.indexOf('.lb-new {'));
  for (const c of ['#14c2a3', '#0e8af0', '#3a1d22', '#4a1f26', '#ff9aa0', '#ffb0b6', '#ff8b92']) assert.ok(!lb.includes(c), `${c} left in the LoRA Build styles`);
});

// ---- batch 51: Claude edits the picture on screen in a LoRA build --------------------------------
test('edit_build_picture is only offered on the LoRA Build screen, never queues or starts anything', () => {
  const names = (screen) => toolsFor(true, false, 'chat', screen).map((t) => t.name);
  assert.ok(names('lora-build').includes('edit_build_picture'));
  for (const sc of ['create', 'files', 'lora-train', 'lora-library', 'viewer']) assert.ok(!names(sc).includes('edit_build_picture'), sc);
  assert.ok(!toolsFor(true).some((t) => t.name === 'edit_build_picture'));
  const t = toolsFor(true, false, 'chat', 'lora-build').find((x) => x.name === 'edit_build_picture');
  assert.deepEqual(t.input_schema.properties.target.enum, ['base', 'current']);
});

test('a Claude edit is one Klein edit from the picture on screen, as a new picture', () => {
  const src = { filename: 'a.png', subfolder: 'x', type: 'output' };
  const base = planClaudeEdit({ target: 'base', instruction: '  he is wearing\n an undershirt  ', src });
  assert.equal(base.cat, 'base'); assert.equal(base.round, 0); assert.equal(base.preset, 'ai:flux3-klein-edit');
  assert.ok(base.prompt.startsWith(`${CLAUDE_EDIT_KEEP} he is wearing an undershirt.`) || base.prompt.includes('he is wearing an undershirt.'));
  assert.deepEqual(base.src, src);
  const cur = planClaudeEdit({ target: 'current', instruction: 'x'.repeat(400), src, round: 2 });
  assert.equal(cur.cat, 'claude'); assert.equal(cur.round, 2); assert.ok(cur.label.length < 40); assert.ok(cur.prompt.length < 760);
  const p = { ...newProject({ type: 'character' }), vars: [{ ...cur, status: 'done', image: src }] };
  assert.deepEqual(cleanProject(p, p.id).vars[0].src, src, 'the source picture is saved with the build');
});

test('Claude chat on the LoRA Build screen: undershirt request returns a buildEdit action (only there)', async () => {
  const s = await startStack({ claude: true, folderWorkflows: false });
  const call = async (method, p, body) => { const r = await fetch(s.base + p, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };
  try {
    await call('POST', '/api/claude/key', { key: 'sk-ant-test-0123456789abcdefghijklmnop' });
    await call('POST', '/api/claude', { enabled: true });
    const pic = { media: 'image/jpeg', data: 'AAAA', image: { filename: 'c.png', subfolder: 'concept-build/x', type: 'input' }, meta: {} };
    const ok = await call('POST', '/api/claude/ask', { mode: 'chat', text: 'UNDERSHIRT make him wear an undershirt', pictures: [pic], pictureTotal: 1, screen: { id: 'lora-build', label: 'LoRA Build, Pimbo', context: '{"step":"base"}' }, form: {} });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body.actions, [{ type: 'buildEdit', target: 'base', instruction: 'he is wearing a white undershirt' }]);
    const other = await call('POST', '/api/claude/ask', { mode: 'chat', text: 'UNDERSHIRT', screen: { id: 'create', label: 'Create' }, form: {} });
    assert.ok(!other.body.actions.some((a) => a.type === 'buildEdit'));
  } finally { await s.close(); }
});

test('the app: the top-bar Claude button is the only way in, and a build edit is queued from main.js', () => {
  const m = read('app/js/main.js'), b = read('app/js/ui/lora-builder.js'), lm = read('app/js/ui/lora-manager.js');
  assert.match(m, /loraManager\.builder\.claudeEdit\(buildEdit\.instruction\)/);
  assert.match(lm, /pictures: sp \? \[\{ image: sp\.image/);
  assert.match(b, /inputFor\(v\)/);
  assert.doesNotMatch(b, /Ask Claude/, 'no new Claude buttons in the builder');
});
