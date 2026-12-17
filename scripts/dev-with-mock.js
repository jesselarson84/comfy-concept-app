// dev-with-mock.js - run the mock ComfyUI, a mock Ollama and the app together (no GPU needed).
// The mock Ollama keeps the app away from the real Ollama / Qwen (batch 40): without it a mock
// run would load Qwen on the real GPU. Ports: MOCK_PORT (ComfyUI, 18188), MOCK_OLLAMA_PORT (18434).
// Browser tests: playwright-core is a devDependency; run `npm install` in this folder before
// `npm run test:browser` (it is not installed in comfy-concept-app-live).
import { createMockComfy } from '../test/mock-comfy.js';
import { createMockOllama } from '../test/mock-ollama.js';
import { createApp } from '../server/index.js';
import { loadConfig } from '../server/config.js';
const mockPort = Number(process.env.MOCK_PORT || 18188);
const ollamaPort = Number(process.env.MOCK_OLLAMA_PORT || 18434);
createMockOllama().server.listen(ollamaPort, '127.0.0.1', () => {
  createMockComfy().server.listen(mockPort, '127.0.0.1', () => {
    const cfg = loadConfig({ comfyUrl: `http://127.0.0.1:${mockPort}`, ollamaUrl: `http://127.0.0.1:${ollamaPort}`, dataDir: process.env.DATA_DIR || 'data-mock' });
    const app = createApp(cfg);
    app.scheduler.start_(); // batch 13: saved batches run here too (the mock is always free)
    app.server.listen(cfg.port, cfg.host, () => console.log(`App http://${cfg.host}:${cfg.port}/  ->  mock ComfyUI ${cfg.comfyUrl}, mock Ollama ${cfg.ollamaUrl}`));
  });
});
