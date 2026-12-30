#!/usr/bin/env node
/** What `npx penpot-tools-mcp` runs: the bundled server, or a plain message on an old Node. */
import { existsSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { fileURLToPath } from 'node:url';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  // stdout belongs to the protocol
  console.error(
    `penpot-tools needs Node.js 22.12 or newer, and this is ${process.versions.node}. Install the current LTS version from https://nodejs.org and start it again.`,
  );
  process.exit(1);
}
// V8's compiled code, kept between starts; a folder it cannot write is ignored.
const cache = fileURLToPath(new URL('../dist/compile-cache', import.meta.url));
const first = !existsSync(cache);
nodeModule.enableCompileCache(cache);
await import('../dist/mcp.mjs');
// Clients often kill the server, and then Node does not save it on exit.
if (first) nodeModule.flushCompileCache();
