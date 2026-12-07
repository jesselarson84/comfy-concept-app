// Batch 37: Android import pickers. "From this device" pickers open the file picker
// (Drive, Downloads, gallery) with no Camera choice; reference slots get a Files
// button; audio slots list audio files only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.js';

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const java = read('android/app/src/main/java/app/jesse/comfyconcept/MainActivity.java');
const chooser = java.slice(java.indexOf('private void launchFileChooser'), java.indexOf('private static boolean acceptsOnly('));

test('Android: no camera offered beside the file picker', () => {
  assert.doesNotMatch(java, /EXTRA_INITIAL_INTENTS/, 'the camera is never added to the picker');
  // the camera intents are only built inside the isCaptureEnabled branch
  const cap = chooser.indexOf('params.isCaptureEnabled() && !audioOnly');
  assert.ok(cap > 0);
  for (const m of chooser.matchAll(/captureIntent\(/g)) assert.ok(m.index > cap && m.index < cap + 600, 'captureIntent only for <input capture>');
  assert.match(chooser, /startActivityForResult\(pick, REQ_FILE_CHOOSER\)/, 'the document picker opens directly (Drive in its side menu)');
  assert.match(chooser, /Intent\.ACTION_OPEN_DOCUMENT/);
});

test('Android: audio pickers list audio only', () => {
  assert.match(chooser, /EXTRA_MIME_TYPES, new String\[\] \{"audio\/\*", "application\/ogg"\}/);
  assert.match(java, /private static boolean acceptsOnlyAudio/);
  assert.match(read('app/js/ui/file-inputs.js'), /audio: 'audio\/\*'/);
  assert.match(read('app/js/ui/import-sheet.js'), /audioFile: input\('audio\/\*'\)/);
});

test('Reference slots: Files button next to Gallery, no capture on it', () => {
  const ref = read('app/js/ui/reference.js');
  assert.match(ref, /dataset: \{ from: 'files' \}, onclick: \(\) => fileIn\.click\(\) \}, 'Files'/);
  assert.ok(ref.indexOf("'Gallery'") < ref.indexOf("'Files'") && ref.indexOf("'Files'") < ref.indexOf("'Camera'"));
  assert.match(ref, /const fileIn = h\('input', \{ type: 'file', accept: 'image\/\*', hidden: true/);
});

test('Picker inputs that are not cameras carry no capture attribute', () => {
  assert.match(read('app/js/ui/import-sheet.js'), /device: input\('image\/\*,video\/\*'\)/);
  assert.match(read('app/js/main.js'), /const photoPick = h\('input', \{ type: 'file', accept: 'image\/\*', hidden: true \}\)/);
  const lora = read('app/js/ui/lora-manager.js');
  assert.doesNotMatch(lora, /capture:/);
});

test('versionCode 8 and shell-v56', () => {
  assert.match(read('android/app/build.gradle'), /versionCode = 8/);
  assert.match(read('app/sw.js'), /shell-v56/);
});
