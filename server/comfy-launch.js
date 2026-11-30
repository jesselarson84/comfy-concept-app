// comfy-launch.js - batch 24: start Comfy Desktop on this PC from the app
// ("ComfyUI isn't running" -> Launch ComfyUI).
// -----------------------------------------------------------------------------
// The app's server already runs on the PC as you, so it can start the program
// the way a double-click would: detached, nothing passed to it, the window opens
// on the PC as usual. Only the one configured program is ever started:
//   config.local.json "comfyLaunchPath", else COMFY_LAUNCH_PATH, else Comfy
//   Desktop's default install: %LOCALAPPDATA%\Programs\Comfy Desktop\Comfy Desktop.exe
// Nothing happens when ComfyUI already answers. The phone then waits for
// /api/config to say comfyReachable (ComfyUI takes 20-40 s to start).
// -----------------------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

/** The program to start, or null when none is configured / found. */
export function launchPath(cfg, env = process.env) {
  if (cfg.comfyLaunchPath) return cfg.comfyLaunchPath;
  if (env.COMFY_LAUNCH_PATH) return env.COMFY_LAUNCH_PATH;
  if (env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, 'Programs', 'Comfy Desktop', 'Comfy Desktop.exe');
  return null;
}

/**
 * @param o.probe()   async -> { ok } is ComfyUI answering
 * @param o.start(exe) test seam; default: spawn detached
 */
export function createComfyLauncher({ cfg, probe, env = process.env, exists = (p) => fs.existsSync(p), start, log = () => {} }) {
  let startedAt = 0;
  const run = start || ((exe) => { const c = spawn(exe, [], { detached: true, stdio: 'ignore', cwd: path.dirname(exe) }); c.on('error', (e) => log('launch:', e.message)); c.unref(); });

  async function launch() {
    if ((await probe()).ok) return { started: false, running: true };
    const exe = launchPath(cfg, env);
    if (!exe || !exists(exe)) {
      const e = new Error(`Comfy Desktop was not found${exe ? ` at ${exe}` : ''}. Set "comfyLaunchPath" in config.local.json to the program that starts ComfyUI.`);
      e.status = 404; throw e;
    }
    // A second tap while it is still starting does not start it twice.
    if (Date.now() - startedAt < 90000) return { started: true, already: true };
    run(exe);
    startedAt = Date.now();
    log('launch: started', path.basename(exe));
    return { started: true };
  }

  return { launch };
}
