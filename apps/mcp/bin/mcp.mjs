#!/usr/bin/env node
/** Starts the server from its bundle (`bundle.mjs`), in this process. */
import { enableCompileCache, flushCompileCache } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bundledServer } from './bundle.mjs';

let bundle;
try {
  bundle = await bundledServer();
} catch (err) {
  // stdout belongs to the protocol
  console.error(
    `penpot-tools MCP: could not bundle the server. In the penpot-tools folder run \`pnpm mcp:install\` (or \`pnpm install\` if you develop it) and start it again.\n${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
}
// V8's compiled code, kept between starts; a folder it cannot write is ignored.
enableCompileCache(join(dirname(bundle.file), 'compile-cache'));
await import(pathToFileURL(bundle.file).href);
// Clients often kill the server, and then Node does not save it on exit.
if (bundle.built) flushCompileCache();
