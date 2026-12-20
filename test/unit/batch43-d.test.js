// Batch 43, agent D: video editor (conflict copy, Back on sheets, frame shape menu on phones,
// text drag with a second finger, "Added to" length), the Android app (cookies on native
// downloads, new-window links, video full screen, Back after a share, shared names, keep-going
// after a reload, playback at a cut), the Python nodes, the preset generator and line endings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './helpers.js';

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const ED = 'app/js/ui/editor/editor.js';

test('editor: a failed "Save mine as a copy" or Back on the conflict sheet keeps my changes', () => {
  const s = read(ED);
  // the sheet's close (Back through its layer) answers null; a failed copy answers null
  assert.match(s, /s\.close = \(\) => \{ close\(\); if \(!done\) \{ done = true; resolve\(null\); \} \};/);
  assert.match(s, /if \(load === null\) return null;/);
  assert.match(s, /catch \(e\) \{ toast\(`Copy not saved: \$\{e\.message\}`, 8000\); return null; \}/);
  assert.doesNotMatch(s, /toast\(e\.message, 8000\); return true;/, 'no more "load theirs" after a failed copy');
  // #save: null keeps the doc and its backup, and says why
  assert.match(s, /if \(load === null\) \{ this\.#keep\(\); this\.permanentError = 'changed on another device, copy not saved'; return; \}/);
  // open(): null is like false (the edit is not opened, the backup stays)
  assert.match(s, /else if \(await this\.#conflict\(backup\.doc, server\)\) \{ doc = server; \} else return false;/);
});

test('editor: the Sheet layer owns Back (no second {sheet} entry, Play does not wait for a popstate)', () => {
  const s = read(ED);
  assert.doesNotMatch(s, /pushState\(\{ \.\.\.history\.state, sheet: true \}/);
  assert.doesNotMatch(s, /history\.state\?\.sheet/);
  assert.doesNotMatch(s, /swapping/);
  assert.match(s, /this\.closeSheet\(\); go\(\);/);
  // the popstate listener is left with the full screen preview only
  assert.match(s, /window\.addEventListener\('popstate', \(\) => \{\n\s+if \(this\.full && !history\.state\?\.full\) this\.#setFull\(false\);\n\s+\}\);/);
});

test('editor: the frame shape menu stays on screen when its button is at the left (phones)', () => {
  const s = read(ED);
  const m = s.match(/const place = \(\) => \{([\s\S]*?)\n {4}\};/);
  assert.ok(m, 'place() found');
  // run place() with a fake button at the left of a 360 px phone
  const el = { offsetWidth: 320, style: {} };
  const fn = new Function('window', 's', 'r', `const shapeBtn = { getBoundingClientRect: () => r }; const self = { shapeBtn }; return (function () {${m[1].replace(/this\./g, 'self.')}\n})();`);
  for (const [vw, btn] of [[360, { left: 10, right: 90, bottom: 100 }], [412, { left: 10, right: 90, bottom: 100 }], [1280, { left: 1100, right: 1180, bottom: 50 }]]) {
    el.style = {};
    fn({ innerWidth: vw, innerHeight: 800 }, { el }, btn);
    const left = parseFloat(el.style.left);
    assert.equal(el.style.right, 'auto');
    assert.ok(left >= 8 && left + 320 <= vw - 8 + 0.5, `${vw}: ${left}`);
    if (vw === 1280) assert.equal(left, 1180 - 320, 'wide screen: right edge under the button');
  }
  assert.match(s, /window\.addEventListener\('resize', place\);/);
  assert.match(s, /s\.onClose = \(\) => window\.removeEventListener\('resize', place\);/);
});

test('timeline: a second finger keeps a text clip\'s move (and puts a shown-only move back)', () => {
  const s = read('app/js/ui/editor/timeline.js');
  assert.match(s, /else if \(was\?\.mode === 'move' && was\.kind === 'text' && was\.changed\) this\.hooks\.onChange\('move'\);/);
  assert.match(s, /else if \(was\?\.mode === 'move'\) this\.render\(\);/);
});

test('"Added to" toast: the length comes from the saved edit', () => {
  const s = read('app/js/ui/editor/edits-view.js');
  assert.match(s, /const saved = await api\.save\(doc\.id, doc, doc\.rev\);\n\s+toast\(`Added to "\$\{saved\.name\}" \(\$\{editLength\(layout\(saved\)\.total\)\}\)`\);/);
});

test('Android: native downloads, shares and uploads send the WebView\'s cookies', () => {
  const s = read('android/app/src/main/java/app/jesse/comfyconcept/Net.java');
  assert.match(s, /String ck = webViewCookies\(url\);\n\s+if \(ck != null && !ck\.isEmpty\(\)\) c\.setRequestProperty\("Cookie", ck\);\n\s+return c;/);
  assert.match(s, /android\.webkit\.CookieManager\.getInstance\(\)\.getCookie\(url\)/);
});

test('Android: new-window links over the app, video full screen, Back after a share, shared names, keep-going, playback at a cut', () => {
  const s = read('android/app/src/main/java/app/jesse/comfyconcept/MainActivity.java');
  assert.match(s, /s\.setSupportMultipleWindows\(true\);\n\s+s\.setJavaScriptCanOpenWindowsAutomatically\(false\);/);
  assert.match(s, /public boolean onCreateWindow\(WebView view, boolean isDialog, boolean isUserGesture, android\.os\.Message resultMsg\)/);
  assert.match(s, /\(\(WebView\.WebViewTransport\) resultMsg\.obj\)\.setWebView\(openPopup\(\)\);/);
  // the popup: no scripts, the server's own pages only
  const popup = s.slice(s.indexOf('private WebView openPopup()'), s.indexOf('private void closePopup()'));
  assert.match(popup, /s\.setJavaScriptEnabled\(false\);/);
  assert.match(popup, /if \(ServerConfig\.isServerUrl\(request\.getUrl\(\)\.toString\(\), server\)\) return false;/);
  assert.match(s, /public void onShowCustomView\(View view, CustomViewCallback callback\)/);
  assert.match(s, /public void onHideCustomView\(\) \{\n\s+hideCustomView\(\);/);
  assert.match(s, /if \(customView != null\) \{\n\s+hideCustomView\(\);\n\s+return;\n\s+\}/, 'Back leaves full screen first');
  assert.match(s, /clearHistoryOnFinish = true;\n\s+loadServerUrl\(ShareUploader\.target\(srv, location\)\);/);
  assert.match(s, /list\.add\(new String\[\] \{ url, uniqueName\(name, used\) \}\);/);
  assert.match(s, /setKeepAwake\(false\);\n\s+runActive = false;/);
  assert.match(s, /s\.setMediaPlaybackRequiresUserGesture\(false\);/);
  // uniqueName, run as JavaScript (same steps)
  const uniqueName = (name, used) => {
    const clean = name; let base = clean, ext = '';
    const dot = clean.lastIndexOf('.'); if (dot > 0) { base = clean.slice(0, dot); ext = clean.slice(dot); }
    let n = clean; for (let k = 2; used.has(n.toLowerCase()) || !used.add(n.toLowerCase()); k++) n = `${base} (${k})${ext}`;
    return n;
  };
  const used = new Set();
  assert.deepEqual(['a.png', 'a.png', 'A.png', 'b.png'].map((n) => uniqueName(n, used)), ['a.png', 'a (2).png', 'A (3).png', 'b.png']);
  const g = read('android/app/build.gradle');
  assert.match(g, /versionCode = 10\n\s+versionName = '10'/);
});

test('make-ai-workflows.mjs writes exactly the preset files in workflows/ai', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'b43-gen-'));
  try {
    for (const d of ['workflows/ai', 'workflows/retired']) fs.cpSync(path.join(ROOT, d), path.join(tmp, d), { recursive: true });
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/make-ai-workflows.mjs'), tmp], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const written = r.stdout.trim().split(/\r?\n/).filter(Boolean);
    assert.ok(written.length >= 15, written.join());
    for (const id of written) {
      const f = `workflows/ai/${id}.json`;
      assert.equal(fs.readFileSync(path.join(tmp, f), 'utf8'), read(f), `${f} differs from what the generator makes`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('.gitattributes checks text out with LF (Windows scripts with CRLF)', () => {
  const s = read('.gitattributes');
  assert.match(s, /^\* text=auto eol=lf$/m);
  assert.match(s, /^\*\.bat text eol=crlf$/m);
});

// The Python nodes need numpy (and torch for the image nodes): run what this computer has.
const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const hasNumpy = spawnSync(PY, ['-c', 'import numpy, scipy'], { encoding: 'utf8' }).status === 0;

test('audio_tools: Fix Pops on a clip under 20 ms; Match to Input leaves audio under the cap alone', { skip: !hasNumpy && 'numpy / scipy not installed' }, () => {
  const code = `
import sys, types, importlib.util, json, numpy as np
sys.modules.setdefault('torch', types.ModuleType('torch'))
spec = importlib.util.spec_from_file_location('at', sys.argv[1])
at = importlib.util.module_from_spec(spec); spec.loader.exec_module(at)
sr = 44100
out = {}
out['short'] = [len(at.find_clicks(np.random.randn(n) * 0.1, sr)) for n in (0, 1, 300, 800)]
t = np.arange(sr) / sr
ref = (0.5 * np.sin(2 * np.pi * 220 * t))[None, :]
y = (0.25 * np.sin(2 * np.pi * 220 * t))[None, :]
m, _, lag = at.match_to(y.copy(), sr, ref, sr)
out['diff'] = float(np.abs(m - 2 * y).max())
y2 = y.copy(); y2[0, 1000] = 5.0
m2, _, _ = at.match_to(y2, sr, ref, sr)
out['peak'] = float(np.abs(m2).max())
print(json.dumps(out))
`;
  const r = spawnSync(PY, ['-I', '-c', code, path.join(ROOT, 'comfyui/ComfyUI-AIWorkflowMenu/audio_tools.py')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.deepEqual(o.short, [0, 0, 0, 0]);
  assert.ok(o.diff < 1e-5, `a clip under the cap is only levelled (${o.diff})`);
  assert.ok(o.peak <= 0.999, `a peak over the cap is limited (${o.peak})`);
});

test('Seamless Model: the roll comes from the seed and the step, not one generator kept across runs', () => {
  const s = read('comfyui/ComfyUI-AIWorkflowMenu/seamless.py');
  assert.match(s, /gen = torch\.Generator\(\)\.manual_seed\(step_seed\(seed, args\.get\("timestep"\)\)\)/);
  assert.doesNotMatch(s, /gen = torch\.Generator\(\)\.manual_seed\(int\(seed\) % \(2 \*\* 63\)\)/);
});

test('Pattern Tile: one failed picture takes its own fallback; other sizes are resized, not dropped', () => {
  const s = read('comfyui/ComfyUI-AIWorkflowMenu/pattern_tile.py');
  assert.match(s, /t = fallback\[min\(i, fallback\.shape\[0\] - 1\)\]/);
  assert.doesNotMatch(s, /return \(fallback,\)/);
  assert.doesNotMatch(s, /outs = \[outs\[0\]\]/);
  assert.match(s, /return \(torch\.stack\(same_size\(outs\)\)\.to\(image\.dtype\),\)/);
});
