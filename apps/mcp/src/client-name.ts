import { readFileSync } from 'node:fs';

/** From `package.json`, one folder up from the sources, the bundle and the published package alike. */
export const SERVER_VERSION = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

/**
 * `x-client` of every request the MCP sends to Penpot: the engine client
 * and every raw fetch (comments, assets, render RPCs, token probes, team
 * fonts). Instances with `client-header-check` refuse RPC calls without it
 * (403), and Penpot's audit log attributes the calls by it.
 */
export const CLIENT_NAME = `penpot-tools-mcp/${SERVER_VERSION}`;
