// The full check, screens part: colours, words, and one place for Escape and the keyboard focus.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const files = (dir, ext) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`, ext) : ext.test(e.name) ? [`${dir}/${e.name}`] : []));
const css = read('app/styles.css');

test('grey text can be read on every grey it sits on (4.5 : 1)', () => {
  const lum = (hex) => hex.match(/\w\w/g).map((x) => parseInt(x, 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
  const token = (n) => new RegExp(`--c-${n}: #(\\w{6})`).exec(css)[1];
  const muted = lum(token('muted'));
  for (const bg of ['canvas', 'bg', 'card', 'input']) {
    const ratio = (muted + 0.05) / (lum(token(bg)) + 0.05);
    assert.ok(ratio >= 4.5, `muted on ${bg}: ${ratio.toFixed(2)}`);
  }
});

test('no teal is left in the app', () => {
  for (const f of files('app', /\.(css|js|html)$/)) assert.ok(!/#1[24]c2a[a3]/i.test(read(f)), f);
});

test('the same spelling everywhere: license', () => {
  for (const f of [...files('app/js', /\.js$/), ...files('workflows/ai', /\.json$/), 'config/models.json']) assert.ok(!/licence/i.test(read(f)), f);
});

test('Escape closes things in one place only (ui/layers.js); a control of its own stops at itself', () => {
  for (const f of files('app/js', /\.js$/)) {
    if (f === 'app/js/ui/layers.js') continue;
    assert.ok(!/(?:document|window)\.addEventListener\('keydown'[^\n]*Escape/.test(read(f)), f);
  }
});

test('the new module is in the offline list', () => {
  assert.ok(read('app/sw.js').includes("'/js/ui/focus.js'"));
});
