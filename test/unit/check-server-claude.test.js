// Claude (server/claude.js): long answers are streamed, failures say what is wrong, a second model is paid for too.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from './helpers.js';
import { costOf, costOfReply, keepBlocks, describeError } from '../../server/claude.js';

const KEY = 'sk-ant-test-0123456789abcdef';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let s;
before(async () => { s = await startStack({ claude: true, appOptions: { claude: { replyMs: 3000 } } }); await post('/api/claude/key', { key: KEY }); await post('/api/claude', { enabled: true }); });
after(() => s?.close());
const post = async (p, body) => { const r = await fetch(s.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const ask = async (text) => { s.claudeMock.requests.length = 0; const r = await post('/api/claude/ask', { mode: 'chat', text, form: { preset: 'ai:klein-4b-t2i' } }); return { ...r, sent: s.claudeMock.requests }; };
const spent = async () => (await (await fetch(s.base + '/api/claude')).json()).spentUsd;

test('a slow but steady answer arrives whole, with one streamed request', async () => {
  const r = await ask('SLOWLY please');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.reply, 'A long answer that takes its time and arrives in many small pieces.');
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0].body.stream, true);
});

test('an answer that stops halfway for good: "took too long" (504), asked once, and what it cost so far is counted', async () => {
  const was = await spent(), t = Date.now();
  const r = await ask('STALLED');
  assert.deepEqual([r.status, r.body.error, r.sent.length], [504, 'Claude took too long. Try again or ask for less at once.', 1]);
  assert.ok(Date.now() - t < 6000);
  assert.ok(await spent() > was);
});

test('failures in plain words', async () => {
  for (const [text, status, re] of [
    ['CUTOFF', 503, /broke off before the answer was complete/], ['OVERLOADED', 503, /problem on its side/],
    ['HTTP 402', 502, /no credit left/], ['HTTP 404', 502, /not available for this API key/], ['HTTP 413', 413, /too much for one message/]]) {
    const r = await ask(text);
    assert.equal(r.status, status, text); assert.match(r.body.error, re); assert.doesNotMatch(r.body.error, /raw API text/);
  }
  class APIConnectionError extends Error {} class APIConnectionTimeoutError extends APIConnectionError {}
  const SDK = { APIConnectionError, APIConnectionTimeoutError };
  assert.equal(describeError(new APIConnectionTimeoutError('x'), SDK).status, 504, 'a timeout is not "no internet"');
  assert.match(describeError(new APIConnectionError('x'), SDK).message, /no internet/);
});

test('another model steps in halfway: only its own tool calls run, the old thinking is not sent back, both are paid', async () => {
  const was = await spent();
  const r = await ask('STEPDOWN');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.actions.find((a) => a.type === 'form').changes.prompt, 'from after the switch');
  const back = r.sent[1].body.messages.at(-2).content;
  assert.deepEqual(back.map((b) => b.type), ['text', 'fallback', 'tool_use']);
  assert.equal(r.sent[1].body.messages.at(-1).content.length, 1, 'one tool result');
  const first = (2000 * 4 + 50 * 20 + 1000 * 5 + 100 * 25) / 1e6;
  const second = costOf(r.sent[1].body.model, { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 2000 });
  assert.ok(Math.abs((await spent()) - was - first - second) < 1e-9);
});

test('refusals before any output are free, except the kinds that are billed', () => {
  const opus = 'claude-opus-5-5', use = (model, input_tokens, output_tokens, type = 'message') => ({ type, model, input_tokens, output_tokens });
  const res = (category, out) => ({ model: 'claude-opus-4-8', content: [{ type: 'fallback', trigger: { type: 'refusal', category } }, { type: 'text', text: 'x' }], stop_reason: 'end_turn', usage: { input_tokens: 1e6, output_tokens: 0, iterations: [use(opus, 1e6, out), use('claude-opus-4-8', 1e6, 0, 'fallback_message')] } });
  assert.equal(costOfReply(opus, res('cyber', 0)), 5);
  assert.equal(costOfReply(opus, res('bio', 0)), 9);
  assert.equal(costOfReply(opus, res('cyber', 1e6)), 29);
  assert.equal(costOfReply(opus, { model: opus, content: [], stop_reason: 'refusal', stop_details: { category: 'cyber' }, usage: { input_tokens: 1e6, output_tokens: 0 } }), 0);
  assert.equal(costOfReply(opus, { model: opus, content: [], stop_reason: 'end_turn', usage: { input_tokens: 1e6, output_tokens: 0 } }), 4);
  assert.equal(costOf('claude-opus-5-5-20260901', { output_tokens: 1e6 }), 20, 'a dated id');
  const plain = [{ type: 'thinking' }, { type: 'text' }, { type: 'tool_use' }];
  assert.deepEqual(keepBlocks(plain), plain, 'no switch: everything stays');
});
