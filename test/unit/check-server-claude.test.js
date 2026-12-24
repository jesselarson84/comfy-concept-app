// Claude (server/claude.js): long answers are streamed, failures say what is wrong, no second model steps in.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from './helpers.js';
import { costOfReply, describeError } from '../../server/claude.js';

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

test('refusals before any output are free, except the kinds that are billed', () => {
  const refused = (category, output_tokens) => ({ content: [], stop_reason: 'refusal', stop_details: { category }, usage: { input_tokens: 1e6, output_tokens } });
  assert.equal(costOfReply(refused('cyber', 0)), 0);
  assert.equal(costOfReply(refused('bio', 0)), 4);
  assert.equal(costOfReply(refused('cyber', 1e6)), 24);
  assert.equal(costOfReply({ content: [], stop_reason: 'end_turn', usage: { input_tokens: 1e6, output_tokens: 0 } }), 4);
});

test('a declined request is not passed on to another model', async () => {
  const r = await ask('REFUSE');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.reply, /Claude declined this request/);
  assert.deepEqual(r.sent.map((x) => x.body.model), ['claude-opus-5-6']);
  assert.ok(!('fallbacks' in r.sent[0].body));
  assert.doesNotMatch(r.sent[0].headers['anthropic-beta'], /fallback/);
});
