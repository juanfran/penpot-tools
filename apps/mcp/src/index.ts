/** stdio entry: `PENPOT_MCP_MODE` (read-write | read-only) → `createServer`. */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { closeAllChromium } from '@penpot-tools/chromium';
import { closeTextMeasurer } from '@penpot-tools/penpot-text';
import { keepConnections } from './keep-alive.ts';
import { closePenpotRenderer } from './render/penpot-render.ts';
import { createServer, resolveMode } from './server.ts';

keepConnections();
const server = createServer({ mode: resolveMode() });
await server.connect(new StdioServerTransport());

// The headless browsers (Penpot render and preview; text and HTML measurement)
// keep the event loop alive: exit when the client goes away instead of lingering.
let closing = false;
async function shutdown(code = 0): Promise<never> {
  if (!closing) {
    closing = true;
    const grace = new Promise((r) => setTimeout(r, 3000).unref());
    await Promise.race([
      Promise.allSettled([
        server.close(),
        closePenpotRenderer(),
        closeTextMeasurer(),
        closeAllChromium(),
      ]),
      grace,
    ]);
  }
  process.exit(code);
}
process.stdin.on('end', () => void shutdown());
process.stdin.on('close', () => void shutdown());
process.on('SIGTERM', () => void shutdown(143));
process.on('SIGINT', () => void shutdown(130));
// Playwright handles it while a browser runs, and then Node no longer exits by itself.
process.on('SIGHUP', () => void shutdown(129));
