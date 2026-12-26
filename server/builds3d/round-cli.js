// round-cli.js - runs one round of a 3D build for Claude Code on the PC (COMFY-617; see BRIEF.md in the build's folder).
//   node server/builds3d/round-cli.js <build folder>                      build it and check it
//   node server/builds3d/round-cli.js <build folder> --done "notes"       hand the last round that worked to the app
import path from 'node:path';
import { loadConfig } from '../config.js';
import { findPython } from '../kidsafe.js';
import { createBlender } from './blender.js';

const [dir, flag, notes] = process.argv.slice(2);
const cfg = loadConfig();
const root = path.join(cfg.dataDir, 'builds3d') + path.sep;
try {
  if (!dir || !path.resolve(dir).startsWith(root)) throw new Error('Give the folder of a 3D build.');
  const blender = createBlender({ cfg, claude: null, python: () => findPython(cfg), log: console.error });
  if (flag === '--done') { blender.cliDone(path.resolve(dir), notes || ''); console.log('Handed in. The app shows the model now.'); } else console.log(await blender.cliRound(path.resolve(dir)));
} catch (e) { console.error(e.message); process.exitCode = 1; }
