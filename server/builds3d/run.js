// run.js - runs the Python and Blender parts of the 3D builds (COMFY-617), and stops them for real.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';

/** The newest Blender on this PC, or blenderPath from config.local.json. null: none. */
export function findBlender(cfg = {}, env = process.env) {
  const ok = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  if (cfg.blenderPath) return ok(cfg.blenderPath) ? cfg.blenderPath : null;
  const found = [];
  for (const base of [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean)) {
    const root = path.join(base, 'Blender Foundation');
    let dirs = []; try { dirs = fs.readdirSync(root); } catch { continue; }
    for (const d of dirs) {
      const v = /(\d+)\.(\d+)/.exec(d), exe = path.join(root, d, 'blender.exe');
      if (v && ok(exe)) found.push({ exe, n: Number(v[1]) * 1000 + Number(v[2]) });
    }
  }
  return found.sort((a, b) => b.n - a.n)[0]?.exe || null;
}

/** Runs a program to its end. -> { code, out } (the last 200 KB). Stopping, or taking too long, ends it and what it started. */
export function run(cmd, args, { cwd, env = {}, signal = null, timeoutMs = 45 * 60000, input = null, onLine = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('stopped'));
    const win = process.platform === 'win32';
    const p = spawn(cmd, args, { cwd, env: { ...process.env, PYTHONIOENCODING: 'utf8', PYTHONUTF8: '1', ...env }, windowsHide: true, detached: !win, stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    if (input !== null) { p.stdin.on('error', () => {}); p.stdin.end(input); } // it may end before it has read all
    let out = '', rest = '', why = null;
    const kill = (reason) => {
      why = why || reason;
      if (win) execFile('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }, () => {});
      else try { process.kill(-p.pid, 'SIGKILL'); } catch { p.kill('SIGKILL'); }
    };
    const halt = () => kill(new Error('stopped'));
    const timer = setTimeout(() => kill(new Error(`took longer than ${Math.round(timeoutMs / 60000)} minutes`)), timeoutMs);
    signal?.addEventListener('abort', halt, { once: true });
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', halt); };
    const take = (d) => {
      out = (out + d).slice(-200000);
      const lines = (rest + d).split(/\r?\n/); rest = lines.pop();
      for (const l of lines) onLine(l);
    };
    p.stdout.setEncoding('utf8').on('data', take);
    p.stderr.setEncoding('utf8').on('data', take);
    p.on('error', (e) => { done(); reject(e); });
    p.on('close', (code) => { done(); if (why) reject(why); else resolve({ code, out }); });
  });
}
