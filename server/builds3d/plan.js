// plan.js - lets Claude Code on this PC do the Blender step of a 3D build (COMFY-617), on the owner's Claude plan instead of API credit.
// -----------------------------------------------------------------------------
// It starts the installed Claude Code once per build, in the background, with the same instructions and pictures as the
// API gets. Claude Code has no tools of its own there: no files, no commands, no web, none of the person's settings,
// hooks or connectors. It only gets the build's own tools, served for that one build on this PC (serveTools).
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { MODEL } from '../claude.js';
import { run } from './run.js';

const plain = (message, status = 0) => Object.assign(new Error(message), { plain: true, ...(status ? { status } : {}) });
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/** Claude Code on this PC: claudePath from config.local.json, or where its installers put it. null: none. */
export function findClaude(cfg = {}, env = process.env) {
  if (cfg.claudePath) return isFile(cfg.claudePath) ? cfg.claudePath : null;
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude', home = env.USERPROFILE || env.HOME || '';
  const dirs = [home && path.join(home, '.local', 'bin'), ...String(env.PATH || env.Path || '').split(path.delimiter)].filter(Boolean);
  // npm puts a claude.cmd on the PATH; the program itself is in the package beside it
  return dirs.flatMap((d) => [path.join(d, exe), path.join(d, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', exe)]).find(isFile) || null;
}

/** The build's tools as an MCP server on this PC only, behind a secret path. call(name, input) -> { content } or { err }. */
export async function serveTools(tools, call) {
  const secret = `/${crypto.randomBytes(24).toString('hex')}`;
  let last = Promise.resolve(); // Blender does one thing at a time
  const block = (c) => (c.type === 'image' ? { type: 'image', data: c.source.data, mimeType: c.source.media_type } : { type: 'text', text: c.text });
  async function answer({ method, params }) {
    if (method === 'initialize') return { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'blender', version: '1' } };
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })) };
    if (method !== 'tools/call') throw Object.assign(new Error('unknown method'), { code: -32601 });
    const mine = last.then(() => call(params?.name, params?.arguments || {}));
    last = mine.catch(() => {});
    const r = await mine;
    return r.err ? { isError: true, content: [{ type: 'text', text: r.err }] } : { content: r.content.map(block) };
  }
  const server = http.createServer(async (req, res) => {
    const end = (status, body) => { res.writeHead(status, body ? { 'content-type': 'application/json' } : {}); res.end(body && JSON.stringify(body)); };
    if (req.url !== secret) return end(404);
    if (req.method !== 'POST') return end(405);
    let m;
    try { const parts = []; for await (const d of req) parts.push(d); m = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return end(400); }
    if (m.id === undefined) return end(202); // a notification
    try { end(200, { jsonrpc: '2.0', id: m.id, result: await answer(m) }); } catch (e) { end(200, { jsonrpc: '2.0', id: m.id, error: { code: e.code || -32603, message: e.message } }); }
  });
  server.requestTimeout = 0;
  await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
  return { url: `http://127.0.0.1:${server.address().port}${secret}`, close: () => { server.closeAllConnections(); server.close(); } };
}

/** What would make Claude Code pay with something else than the plan, or think it runs inside another Claude session. */
const notTheseVars = (env) => Object.fromEntries(Object.keys(env).filter((k) => /^(ANTHROPIC_|CLAUDE)/i.test(k) && !/^CLAUDE_CONFIG_DIR$/i.test(k)).map((k) => [k, undefined]));

/** What went wrong, in words for the person. */
function why(text) {
  if (/not logged in|\/login|authenticat|login (expired|reached)|oauth/i.test(text)) return plain('Claude Code on the PC is not signed in to your Claude plan. In a terminal there, run: claude auth login. Then try again.');
  if (/limit/i.test(text)) return plain(`Your Claude plan's limit is reached. ${text.trim().slice(0, 160)}`);
  return plain(`Claude Code on the PC stopped: ${text.trim().slice(0, 200) || 'no reason given'}`);
}

/** One conversation to its end. -> Claude's last words. dir: an empty folder of the build to work in. */
export async function onPlan({ exe, dir, system, tools, content, call, signal, timeoutMs, env = process.env, extraEnv = {}, runImpl = run, log = () => {} }) {
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const served = await serveTools(tools, call), own = new AbortController();
  let done = null, wrong = null;
  const onLine = (l) => {
    if (l[0] !== '{') return;
    let m; try { m = JSON.parse(l); } catch { return; }
    if (m.type === 'result') { done = m; log(`builds3d: Claude Code ended: ${m.subtype}, ${m.num_turns} turns, ${Math.round((m.duration_ms || 0) / 1000)} s`); }
    if (m.type === 'system' && m.subtype === 'init') log(`builds3d: Claude Code started: ${m.model}, key source ${m.apiKeySource}, tools ${(m.tools || []).join(' ')}`);
    // An API key saved in Claude Code would be billed. That is not what the button says, so it does not run.
    if (m.type === 'system' && m.subtype === 'init' && /key/i.test(m.apiKeySource || '')) { wrong = plain('Claude Code on the PC is signed in with an API key, not with your Claude plan. Sign in with the plan there, or use Build it now.'); own.abort(); }
  };
  try {
    fs.writeFileSync(path.join(dir, 'system.md'), system);
    fs.writeFileSync(path.join(dir, 'tools.json'), JSON.stringify({ mcpServers: { blender: { type: 'http', url: served.url, timeout: 15 * 60000, alwaysLoad: true } } }));
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', MODEL, '--effort', 'medium', '--system-prompt-file', 'system.md',
      '--tools', '', '--strict-mcp-config', '--mcp-config', 'tools.json', '--allowedTools', tools.map((t) => `mcp__blender__${t.name}`).join(','), '--permission-mode', 'dontAsk',
      '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence'];
    let r;
    try {
      r = await runImpl(exe, args, { cwd: dir, timeoutMs, onLine, signal: signal ? AbortSignal.any([signal, own.signal]) : own.signal,
        input: `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`,
        env: { ...notTheseVars(env), MAX_MCP_OUTPUT_TOKENS: '200000', DISABLE_AUTOUPDATER: '1', ...extraEnv } });
    } catch (e) { throw wrong || e; }
    if (!done) throw why(r.out.split(/\r?\n/).filter((l) => l && l[0] !== '{').slice(-3).join(' '));
    if (done.is_error || done.subtype !== 'success') throw why(String(done.result || done.errors?.join(' ') || done.subtype || ''));
    return String(done.result || '').trim();
  } finally { served.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
