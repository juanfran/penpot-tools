/**
 * stdio entry: `PENPOT_MCP_MODE` (read-write | read-only, else what the user
 * chose) → `createServer`. `connect`: only the page to connect Penpot.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { autoInstallChromium, closeAllChromium } from '@penpot-tools/chromium';
import { closeTextMeasurer } from '@penpot-tools/penpot-text';
import { connectCommand } from './connect/connect-command.ts';
import { fixedMode } from './editing.ts';
import { keepConnections } from './keep-alive.ts';
import { closePenpotRenderer } from './render/penpot-render.ts';
import { createServer } from './server.ts';

if (process.argv[2] === 'connect') process.exit(await connectCommand());
if (process.stdin.isTTY) {
  process.stderr.write(
    'This is an MCP server: your AI app starts it, there is nothing to type here.\n' +
      'To connect it to Penpot, run it again with the word "connect" at the end.\n',
  );
}

keepConnections();
const server = createServer({ mode: fixedMode() ?? 'user' });
await server.connect(new StdioServerTransport());
autoInstallChromium();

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
