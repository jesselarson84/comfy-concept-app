// Batch 50: LoRA Build UI (one button set, flow footer, flat disabled, tappable steps, build menu, tabs hidden in a build)
// and the Android blank-screen guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.js';
import { cleanProject } from '../../server/lora-builds.js';
import { summary, newProject } from '../../app/js/lib/lora-build.js';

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
