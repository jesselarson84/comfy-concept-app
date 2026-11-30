// Batch 24: Launch ComfyUI from the app (server/comfy-launch.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { ROOT } from './helpers.js';
import { launchPath, createComfyLauncher } from '../../server/comfy-launch.js';

test('which program: config, then COMFY_LAUNCH_PATH, then Comfy Desktop\'s default install', () => {
  assert.equal(launchPath({ comfyLaunchPath: 'X:\\Comfy.exe' }, {}), 'X:\\Comfy.exe');
  assert.equal(launchPath({}, { COMFY_LAUNCH_PATH: 'Y:\\c.exe' }), 'Y:\\c.exe');
  assert.equal(launchPath({}, { LOCALAPPDATA: 'L:' }), path.join('L:', 'Programs', 'Comfy Desktop', 'Comfy Desktop.exe'));
  assert.equal(launchPath({}, {}), null);
});

test('launch: starts the program once; not when ComfyUI already answers; a clear error when it is missing', async () => {
  let up = false; const started = [];
  const l = createComfyLauncher({ cfg: { comfyLaunchPath: 'C:\\Comfy.exe' }, probe: async () => ({ ok: up }), exists: () => true, start: (exe) => started.push(exe) });
  assert.deepEqual(await l.launch(), { started: true });
  assert.deepEqual(await l.launch(), { started: true, already: true }, 'a second tap does not start it twice');
  assert.deepEqual(started, ['C:\\Comfy.exe']);
  up = true;
  assert.deepEqual(await l.launch(), { started: false, running: true });
  const missing = createComfyLauncher({ cfg: { comfyLaunchPath: 'C:\\nope.exe' }, probe: async () => ({ ok: false }), exists: () => false, start: () => assert.fail('must not start') });
  await assert.rejects(missing.launch(), (e) => e.status === 404 && /comfyLaunchPath/.test(e.message));
});

test('batch 25: status says when Comfy Desktop is open but ComfyUI is not answering', async () => {
  const l = createComfyLauncher({ cfg: { comfyLaunchPath: 'C:\\Comfy.exe' }, probe: async () => ({ ok: false }), exists: () => true, start: () => {}, isRunning: async () => true });
  assert.deepEqual(await l.status(), { comfyRunning: false, desktopRunning: true, startedAt: null });
  const up = createComfyLauncher({ cfg: { comfyLaunchPath: 'C:\\Comfy.exe' }, probe: async () => ({ ok: true }), isRunning: async () => true });
  assert.equal((await up.status()).comfyRunning, true);
  assert.match(fs.readFileSync(path.join(ROOT, 'app/js/ui/comfy-launch.js'), 'utf8'), /Comfy Desktop is open but hasn't started ComfyUI/);
});
