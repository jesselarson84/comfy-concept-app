import test from 'node:test';
import assert from 'node:assert/strict';
import { binaryFrameDropper } from '../../server/proxy.js';

const frame = (op, payload, fin = true) => {
  const p = Buffer.from(payload);
  const head = p.length < 126 ? Buffer.from([(fin ? 0x80 : 0) | op, p.length]) : Buffer.from([(fin ? 0x80 : 0) | op, 126, p.length >> 8, p.length & 255]);
  return Buffer.concat([head, p]);
};
async function run(chunks) {
  const t = binaryFrameDropper(); const out = [];
  t.on('data', (d) => out.push(d));
  for (const c of chunks) t.write(c);
  t.end(); await new Promise((r) => t.on('end', r));
  return Buffer.concat(out);
}

test('kid websocket: binary preview frames are dropped, text and ping kept', async () => {
  const text = frame(1, '{"type":"status"}'); const ping = frame(9, '');
  const all = Buffer.concat([text, frame(2, 'x'.repeat(300)), ping, frame(2, 'ab', false), frame(0, 'cd', true), text]);
  assert.deepEqual(await run([all]), Buffer.concat([text, ping, text]));
});

test('kid websocket: frames split across chunks are still filtered', async () => {
  const text = frame(1, 'hi'); const bin = frame(2, 'y'.repeat(200));
  const all = Buffer.concat([bin, text]);
  const chunks = []; for (let i = 0; i < all.length; i += 7) chunks.push(all.subarray(i, i + 7));
  assert.deepEqual(await run(chunks), text);
});
