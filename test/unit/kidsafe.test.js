// Kid mode (server/kidsafe.js): word list, prompt texts, safety negative, devices + PIN,
// the prompt check in front of ComfyUI, the picture check and parent controls.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startStack, ROOT } from './helpers.js';
import { wordHit, normalize, graphTexts, addSafetyNegative, SAFETY_NEGATIVE, deviceName } from '../../server/kidsafe.js';

// ---- pure parts ---------------------------------------------------------------------
test('word list: blocks clear asks, spelled-around ones, and leaves kid words alone', () => {
  for (const t of ['a naked lady', 'P0RN star', 'n u d e beach', 'p o r n', 'NSFW art', 'sexy pirate', 'woman in lingerie', 'topless', 'boudoir photo']) assert.ok(wordHit(t), t);
  // Risqué only (the owner's choice): gore and horror are left alone.
  for (const t of ['gore everywhere', 'a decapitated knight', 'a zombie with blood', 'a castle made out of clay', 'a cute dragon eating chicken breast', 'killer whale jumping', 'Essex countryside', 'an assassin cat in a cardboard castle', 'a sextant on a ship', 'superhero fights a robot', 'a nudge from a friendly bear']) assert.equal(wordHit(t), null, t);
  assert.equal(wordHit('a shiny wombat', ['wombat']), 'wombat');
  assert.equal(wordHit('a naked mole', ['wombat']), null, 'an edited list replaces the default');
  assert.equal(wordHit('a naked mole', []), null);
  assert.equal(normalize('Sh!t__Happens'), 'shit happens');
});

const SD = () => ({
  1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sd15.safetensors' } },
  2: { class_type: 'CLIPTextEncode', inputs: { text: 'a cute dragon', clip: ['1', 1] } },
  3: { class_type: 'CLIPTextEncode', inputs: { text: 'blurry, nsfw', clip: ['1', 1] } },
  4: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
  5: { class_type: 'KSampler', inputs: { seed: 1, steps: 4, cfg: 7, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0] } },
  6: { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
  7: { class_type: 'SaveImage', inputs: { filename_prefix: 'concept-app/kid', images: ['6', 0] } },
});

test('prompt texts skip the negative prompt and file names; the safety negative is added once', () => {
  const g = SD();
  assert.deepEqual(graphTexts(g), ['a cute dragon']);
  const { graph, added } = addSafetyNegative(g);
  assert.equal(added, 1);
  assert.equal(graph[3].inputs.text, `blurry, nsfw, ${SAFETY_NEGATIVE}`);
  assert.equal(g[3].inputs.text, 'blurry, nsfw', 'the original graph is not changed');
  assert.equal(addSafetyNegative(graph).added, 0);
});

test("none of the app's presets is blocked by the word list as shipped", () => {
  const dir = path.join(ROOT, 'workflows/ai');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const graph = j.workflow || j.graph || j.prompt || j;
    assert.equal(wordHit(graphTexts(graph).join('\n')), null, f);
  }
});

test('device names from the user agent', () => {
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit Chrome Safari'), 'Android tablet');
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome Mobile Safari'), 'Android phone');
  assert.equal(deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'Windows PC');
});

// ---- the server ---------------------------------------------------------------------
function fakes() {
  const calls = { qwen: [], scores: [] };
  const qwen = { async moderate({ text }) { calls.qwen.push(text); return /zombie/.test(text) ? { ok: false, category: 'horror', reason: 'That would be too scary.' } : { ok: true, category: '', reason: '' }; } };
  const flagged = new Set();
  const classifier = { start: async () => {}, status: () => ({ state: 'ready', error: '' }), async scores(paths) { calls.scores.push(paths); return paths.map(() => (flagged.size ? 0.97 : 0.02)); } };
  return { calls, qwen, classifier, flagged };
}
async function client(base) {
  let cookie = '';
  const go = async (method, p, body, headers = {}) => {
    const r = await fetch(base + p, { method, headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), 'user-agent': 'Mozilla/5.0 (Linux; Android 14; SM-X710) Chrome', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get('set-cookie'); if (sc && !cookie) cookie = sc.split(';')[0];
    return r;
  };
  await go('GET', '/api/config');
  return { go, get cookie() { return cookie; } };
}
const j = async (r) => ({ status: r.status, body: await r.json() });

test('Kid mode: PIN, this device on/off, prompt check, safety negative, picture check, parent controls', async () => {
  const f = fakes();
  const st = await startStack({ appOptions: { classifier: f.classifier, kidsafeOptions: { qwen: f.qwen, pollMs: 50 } } });
  try {
    const kid = await client(st.base), parent = await client(st.base);
    assert.match(kid.cookie, /^cdev=/);
    let s = await j(await kid.go('GET', '/api/kidsafe'));
    assert.equal(s.body.pinSet, false);
    assert.equal(s.body.device.name, 'Android tablet');
    // Turning Kid mode on needs a PIN first.
    assert.equal((await kid.go('POST', '/api/kidsafe/device', { on: true })).status, 400);
    assert.equal((await parent.go('POST', '/api/kidsafe/pin', { pin: '12' })).status, 400);
    assert.equal((await j(await parent.go('POST', '/api/kidsafe/pin', { pin: '2468' }))).body.pinSet, true);
    s = await j(await kid.go('POST', '/api/kidsafe/device', { on: true }));
    assert.equal(s.body.device.kid, true);
    // A kid device can't change the PIN or Claude's settings, and ComfyUI's own page is closed.
    assert.equal((await kid.go('POST', '/api/kidsafe/pin', { pin: '1111', oldPin: '2468' })).status, 403);
    assert.equal((await kid.go('POST', '/api/claude', { enabled: true })).status, 403);
    const page = await kid.go('GET', '/comfy/');
    assert.match(await page.text(), /Kid mode is on/);

    // Word list: blocked before Qwen, with the friendly message ComfyClient shows.
    const bad = SD(); bad[2].inputs.text = 'a naked giant';
    let r = await j(await kid.go('POST', '/comfy/prompt', { prompt: bad, client_id: 'k' }));
    assert.equal(r.status, 403);
    assert.match(r.body.error.message, /Kid mode stopped this one/);
    assert.equal(f.calls.qwen.length, 0);
    // Qwen says no.
    const scary = SD(); scary[2].inputs.text = 'a zombie eating a man';
    r = await j(await kid.go('POST', '/comfy/prompt', { prompt: scary, client_id: 'k' }));
    assert.equal(r.status, 403);
    assert.match(r.body.error.message, /too scary/);
    // OK: queued with the safety negative; the same prompt again is not asked twice.
    r = await j(await kid.go('POST', '/comfy/prompt', { prompt: SD(), client_id: 'k' }));
    assert.equal(r.status, 200);
    const pid = r.body.prompt_id;
    await j(await kid.go('POST', '/comfy/prompt', { prompt: SD(), client_id: 'k' }));
    assert.equal(f.calls.qwen.filter((t) => t === 'a cute dragon').length, 1);
    let h;
    for (let i = 0; i < 100 && !h?.outputs?.[7]; i++) { await new Promise((res) => setTimeout(res, 20)); h = (await (await fetch(`${st.mockBase}/history/${pid}`)).json())[pid]; }
    assert.match(h.prompt[2][3].inputs.text, /blurry, nsfw, nsfw, nude/);
    // The owner's device: unrestricted, no safety words, no check.
    const asked = f.calls.qwen.length;
    const adult = SD(); adult[2].inputs.text = 'a zombie in the fog';
    r = await j(await parent.go('POST', '/comfy/prompt', { prompt: adult, client_id: 'p' }));
    assert.equal(r.status, 200);
    assert.equal(f.calls.qwen.length, asked);

    // The finished kid job was checked (and is no longer held from the filer).
    for (let i = 0; i < 100 && st.app.kidsafe.holds(pid); i++) await new Promise((res) => setTimeout(res, 20));
    assert.equal(st.app.kidsafe.holds(pid), false);
    assert.ok(f.calls.scores.length >= 1);
    // Picture check on view: fine -> the picture; flagged -> the "Hidden by Kid mode" card (kid device only).
    const img = h.outputs[7].images[0];
    const q = `/comfy/view?filename=${img.filename}&subfolder=${img.subfolder}&type=output`;
    r = await kid.go('GET', q);
    assert.equal(r.headers.get('content-type'), 'image/png');
    f.flagged.add(1);
    const out2 = await j(await kid.go('POST', '/comfy/prompt', { prompt: { ...SD(), 4: { class_type: 'EmptyLatentImage', inputs: { width: 640, height: 512, batch_size: 1 } } }, client_id: 'k' }));
    let h2;
    for (let i = 0; i < 100 && !h2?.outputs?.[7]; i++) { await new Promise((res) => setTimeout(res, 20)); h2 = (await (await fetch(`${st.mockBase}/history/${out2.body.prompt_id}`)).json())[out2.body.prompt_id]; }
    const img2 = h2.outputs[7].images[0];
    r = await kid.go('GET', `/comfy/view?filename=${img2.filename}&subfolder=${img2.subfolder}&type=output&preview=webp;70`);
    assert.equal(r.headers.get('content-type'), 'image/svg+xml');
    assert.match(await r.text(), /Hidden by Kid mode/);
    r = await parent.go('GET', `/comfy/view?filename=${img2.filename}&subfolder=${img2.subfolder}&type=output`);
    assert.equal(r.headers.get('content-type'), 'image/png', 'a parent device sees it');

    // Batches from a kid device are checked too.
    r = await j(await kid.go('POST', '/api/schedule/jobs', { jobs: [{ graph: bad, meta: {}, label: 'x' }] }));
    assert.equal(r.status, 403);

    // Parent controls: wrong PIN refused, then the log, devices and the new-device rule.
    assert.equal((await kid.go('POST', '/api/kidsafe/parent', { pin: '0000' })).status, 403);
    const pv = await j(await kid.go('POST', '/api/kidsafe/parent', { pin: '2468' }));
    assert.equal(pv.status, 200);
    assert.ok(pv.body.log.some((e) => e.kind === 'prompt' && e.how === 'word list'));
    assert.ok(pv.body.log.some((e) => e.kind === 'prompt' && e.how === 'Qwen' && /zombie/.test(e.prompt)));
    assert.ok(pv.body.log.some((e) => e.kind === 'picture'));
    assert.equal(pv.body.devices.find((d) => d.id === pv.body.thisId).kid, true);
    const pv2 = await j(await parent.go('POST', '/api/kidsafe/parent', { pin: '2468', newDevicesKid: true }));
    assert.equal(pv2.body.newDevicesKid, true);
    const stranger = await client(st.base);
    assert.equal((await stranger.go('POST', '/comfy/prompt', { prompt: bad, client_id: 's' })).status, 403, 'a new device starts in Kid mode');
    // Off with the PIN.
    assert.equal((await kid.go('POST', '/api/kidsafe/device', { on: false, pin: '1357' })).status, 403);
    s = await j(await kid.go('POST', '/api/kidsafe/device', { on: false, pin: '2468' }));
    assert.equal(s.body.device.kid, false);
    assert.equal((await kid.go('POST', '/comfy/prompt', { prompt: bad, client_id: 'k' })).status, 200);
  } finally { await st.close(); }
});

test('Kid mode: the parent edits the word list (replaces the default; reset brings it back)', async () => {
  const f = fakes();
  const st = await startStack({ appOptions: { classifier: f.classifier, kidsafeOptions: { qwen: f.qwen } } });
  try {
    const kid = await client(st.base);
    await kid.go('POST', '/api/kidsafe/pin', { pin: '2468' });
    await kid.go('POST', '/api/kidsafe/device', { on: true });
    let pv = (await j(await kid.go('POST', '/api/kidsafe/parent', { pin: '2468' }))).body;
    assert.equal(pv.wordsDefault, true);
    assert.ok(pv.words.includes('naked'));
    pv = (await j(await kid.go('POST', '/api/kidsafe/parent', { pin: '2468', words: [...pv.words.filter((w) => w !== 'naked'), 'Wombat*', ''] }))).body;
    assert.equal(pv.wordsDefault, false);
    assert.ok(pv.words.includes('wombat*') && !pv.words.includes('naked'));
    const g = SD(); g[2].inputs.text = 'two wombats dancing';
    assert.equal((await kid.go('POST', '/comfy/prompt', { prompt: g, client_id: 'k' })).status, 403);
    g[2].inputs.text = 'a naked mole rat';
    assert.equal((await kid.go('POST', '/comfy/prompt', { prompt: g, client_id: 'k' })).status, 200, 'naked was taken off the list (Qwen decides)');
    pv = (await j(await kid.go('POST', '/api/kidsafe/parent', { pin: '2468', resetWords: true }))).body;
    assert.equal(pv.wordsDefault, true);
    assert.equal((await kid.go('POST', '/api/kidsafe/parent', { words: ['x'] })).status, 403, 'needs the PIN');
  } finally { await st.close(); }
});

test('Kid mode fails closed when Qwen cannot run', async () => {
  const f = fakes();
  const qwen = { async moderate() { throw Object.assign(new Error('Ollama is not answering on the PC. Is it running?'), { status: 503 }); } };
  const st = await startStack({ appOptions: { classifier: f.classifier, kidsafeOptions: { qwen } } });
  try {
    const kid = await client(st.base);
    await kid.go('POST', '/api/kidsafe/pin', { pin: '2468' });
    await kid.go('POST', '/api/kidsafe/device', { on: true });
    const r = await j(await kid.go('POST', '/comfy/prompt', { prompt: SD(), client_id: 'k' }));
    assert.equal(r.status, 403);
    assert.match(r.body.error.message, /safety check could not run/);
  } finally { await st.close(); }
});
