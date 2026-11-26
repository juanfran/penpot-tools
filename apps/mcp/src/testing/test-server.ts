/**
 * Tool-level test harness: an `McpServer` with a chosen set of tools,
 * connected to an in-memory MCP client, pointed at a fake Penpot.
 *
 * `index.ts` registers its tools at module load and connects stdio, so it
 * cannot be imported here. Instead the harness takes the same
 * `register*Tool(server)` functions `index.ts` calls (`tools/**`). To test the
 * real entry point as shipped (e.g. which tools read-only mode exposes), use
 * `spawnStdioServer`, which runs `src/index.ts` as a child process.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { startFakePenpot, type FakePenpot, type FakePenpotOptions } from './fake-penpot.ts';
import type { McpSelection, McpState } from '../state.ts';

export type ToolRegistrar = (server: McpServer) => void;

export interface ToolResult {
  isError: boolean;
  /** Every text block, joined with blank lines. */
  text: string;
  content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
}

export interface TestServer {
  client: Client;
  server: McpServer;
  penpot: FakePenpot;
  /** Path of the temporary state.json the server under test reads. */
  stateFile: string;
  callTool(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  listToolNames(): Promise<string[]>;
  /** Rewrite the temporary state.json (selection, token...). */
  writeState(state: McpState): Promise<void>;
  close(): Promise<void>;
}

export interface TestServerOptions {
  /** `register*Tool` functions to install on the fresh server. */
  tools: ToolRegistrar[];
  /** Options for the fake Penpot, or an already started one (not closed by `close`). */
  penpot?: FakePenpotOptions | FakePenpot;
  /** Selection written to state.json. Defaults to the fake file's first page. */
  selection?: Partial<McpSelection> | null;
  /**
   * Put the token in `PENPOT_TOKEN` (default) or only in state.json, the way
   * the viewer does.
   */
  tokenVia?: 'env' | 'state-file';
  /** Extra env vars for the run (restored by `close`). */
  env?: Record<string, string | undefined>;
}

const MANAGED_ENV = [
  'PENPOT_BASE_URL',
  'PENPOT_TOKEN',
  'PENPOT_TOKEN_KIND',
  'PENPOT_RANDOM_STATE_FILE',
  'PENPOT_MCP_MODE',
] as const;

function isFake(p: TestServerOptions['penpot']): p is FakePenpot {
  return !!p && typeof (p as FakePenpot).close === 'function' && 'url' in p;
}

function applyEnv(vars: Record<string, string | undefined>): () => void {
  const saved = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    saved.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return () => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

function toResult(raw: unknown): ToolResult {
  const r = raw as { isError?: boolean; content?: ToolResult['content'] };
  const content = r.content ?? [];
  return {
    isError: r.isError === true,
    text: content
      .filter((c) => c.type === 'text')
      .map((c) => c.text ?? '')
      .join('\n\n'),
    content,
  };
}

/**
 * Start a fake Penpot (unless one is passed), write a temporary state.json,
 * point the env at both, build a fresh `McpServer` with `tools` and connect
 * an in-memory client. Tools read the env on every call, so this works with
 * the tools as they are.
 *
 * The env is process-wide: don't run two test servers concurrently in one
 * test file.
 */
export async function createTestServer(opts: TestServerOptions): Promise<TestServer> {
  const ownPenpot = !isFake(opts.penpot);
  const penpot = isFake(opts.penpot)
    ? opts.penpot
    : await startFakePenpot(opts.penpot as FakePenpotOptions | undefined);
  const dir = await mkdtemp(join(tmpdir(), 'penpot-mcp-test-'));
  const stateFile = join(dir, 'state.json');

  const tokenVia = opts.tokenVia ?? 'env';
  const selection =
    opts.selection === null
      ? undefined
      : { fileId: penpot.fileId, pageId: penpot.pageId, ...opts.selection };
  const writeState = (state: McpState) =>
    writeFile(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
  await writeState({
    baseUrl: penpot.url,
    selection: selection as McpSelection | undefined,
    ...(tokenVia === 'state-file' ? { token: penpot.token } : {}),
  });

  const restoreEnv = applyEnv({
    ...Object.fromEntries(MANAGED_ENV.map((k) => [k, undefined])),
    PENPOT_BASE_URL: penpot.url,
    PENPOT_RANDOM_STATE_FILE: stateFile,
    PENPOT_TOKEN: tokenVia === 'env' ? penpot.token : undefined,
    ...opts.env,
  });

  const server = new McpServer({ name: 'penpot-viewer-test', version: '0.0.0' });
  for (const register of opts.tools) register(server);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'penpot-tools-test-client', version: '0.0.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    client,
    server,
    penpot,
    stateFile,
    callTool: async (name, args = {}) => toResult(await client.callTool({ name, arguments: args })),
    listToolNames: async () => (await client.listTools()).tools.map((t) => t.name).sort(),
    writeState,
    close: async () => {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
      restoreEnv();
      if (ownPenpot) await penpot.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const MCP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface StdioTestServer {
  client: Client;
  callTool(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  listToolNames(): Promise<string[]>;
  close(): Promise<void>;
}

/**
 * Run the real entry point (`src/index.ts` through tsx) as a child process
 * over stdio, with `env` on top of a minimal environment. Slower (~1-2 s to
 * boot) but exercises `index.ts` exactly as an MCP client would.
 */
export async function spawnStdioServer(env: Record<string, string>): Promise<StdioTestServer> {
  const transport = new StdioClientTransport({
    command: join(MCP_ROOT, 'node_modules', '.bin', 'tsx'),
    args: [join(MCP_ROOT, 'src', 'index.ts')],
    cwd: MCP_ROOT,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: process.env['HOME'] ?? '',
      ...env,
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'penpot-tools-test-client', version: '0.0.0' });
  await client.connect(transport);
  return {
    client,
    callTool: async (name, args = {}) => toResult(await client.callTool({ name, arguments: args })),
    listToolNames: async () => (await client.listTools()).tools.map((t) => t.name).sort(),
    close: () => client.close(),
  };
}
