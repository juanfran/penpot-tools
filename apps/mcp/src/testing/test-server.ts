/**
 * Tool-level test harness: the real server (`createServer`) connected to an
 * in-memory MCP client. Files are served by `TestPenpotClient` (penpot-edit's
 * `FakePenpotClient`, backed by the real local applier); a fake Penpot HTTP
 * server answers the side calls (profile, team permissions, comments).
 * Journal and lock files go to a temp dir. `spawnStdioServer` runs
 * `src/index.ts` as a child process to test the entry point as shipped.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ReplicaFile, Uuid } from '@penpot-tools/penpot-edit';
import { FakePenpotClient, makeFile } from '@penpot-tools/penpot-edit/testing';
import { startFakePenpot, type FakePenpot, type FakePenpotOptions } from './fake-penpot.ts';
import { createServer, type Mode } from '../server.ts';
import { configureRuntime } from '../runtime.ts';
import type { McpSelection, McpState } from '../state.ts';

/** FakePenpotClient plus the extra calls the tools use (media, files). */
export class TestPenpotClient extends FakePenpotClient {
  readonly uploads: Array<{ fileId: string; name: string; mime?: string; bytes: number }> = [];
  /** Delay every updateFile (concurrency tests). */
  writeDelayMs = 0;
  /** In-flight updateFile calls, and the maximum seen. */
  inflight = 0;
  maxInflight = 0;

  override async updateFile(args: Parameters<FakePenpotClient['updateFile']>[0]) {
    this.inflight++;
    this.maxInflight = Math.max(this.maxInflight, this.inflight);
    try {
      if (this.writeDelayMs) await new Promise((r) => setTimeout(r, this.writeDelayMs));
      return await super.updateFile(args);
    } finally {
      this.inflight--;
    }
  }

  async uploadMedia(fileId: Uuid, bytes: Uint8Array, name: string, mime?: string) {
    this.uploads.push({ fileId, name, mime, bytes: bytes.length });
    return { id: randomUUID() as Uuid, name, width: 64, height: 32, mtype: mime ?? 'image/png' };
  }

  async createFile(projectId: Uuid, name: string) {
    const f = makeFile();
    f.name = name;
    f.projectId = projectId;
    this.addFile(f);
    return {
      id: f.id,
      name,
      revn: 0,
      vern: 0,
      projectId,
      fileFeatures: [],
    };
  }

  async renameFile(fileId: Uuid, name: string) {
    this.server(fileId).name = name;
    return { id: fileId, name };
  }
}

export interface ToolResult {
  isError: boolean;
  /** Every text block, joined with blank lines. */
  text: string;
  content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
}

export interface TestServer {
  client: Client;
  server: McpServer;
  /** Fake Penpot HTTP server (profile, team, comments). */
  penpot: FakePenpot;
  /** The engine's Penpot: files live here. */
  penpotClient: TestPenpotClient;
  stateFile: string;
  journalDir: string;
  callTool(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  listToolNames(): Promise<string[]>;
  writeState(state: McpState): Promise<void>;
  close(): Promise<void>;
}

export interface TestServerOptions {
  mode?: Mode;
  /** Files served by the engine client. The first one is selected by default. */
  files?: ReplicaFile[];
  /** Options for the fake HTTP Penpot (its file id defaults to the first file's). */
  penpot?: FakePenpotOptions;
  /** Selection written to state.json. Defaults to the first file's first page. `null` = none. */
  selection?: Partial<McpSelection> | null;
  tokenVia?: 'env' | 'state-file';
  env?: Record<string, string | undefined>;
}

const MANAGED_ENV = [
  'PENPOT_BASE_URL',
  'PENPOT_TOKEN',
  'PENPOT_TOKEN_KIND',
  'PENPOT_RANDOM_STATE_FILE',
  'PENPOT_MCP_MODE',
] as const;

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

export async function createTestServer(opts: TestServerOptions = {}): Promise<TestServer> {
  const files = opts.files?.length ? opts.files : [makeFile()];
  const first = files[0]!;
  const penpotClient = new TestPenpotClient(files);
  const penpot = await startFakePenpot({
    fileId: first.id,
    pageId: first.data.pages[0],
    ...opts.penpot,
  });
  const dir = await mkdtemp(join(tmpdir(), 'penpot-mcp-test-'));
  const stateFile = join(dir, 'state.json');
  const journalDir = join(dir, 'journal');

  const tokenVia = opts.tokenVia ?? 'env';
  const selection =
    opts.selection === null
      ? undefined
      : { fileId: first.id, pageId: first.data.pages[0]!, ...opts.selection };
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

  const server = createServer({
    mode: opts.mode ?? 'read-write',
    runtime: {
      createClient: () => penpotClient,
      journalDir,
      lockDir: join(dir, 'locks'),
      textMeasurement: false,
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'penpot-tools-test-client', version: '0.0.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    client,
    server,
    penpot,
    penpotClient,
    stateFile,
    journalDir,
    callTool: async (name, args = {}) => toResult(await client.callTool({ name, arguments: args })),
    listToolNames: async () => (await client.listTools()).tools.map((t) => t.name).sort(),
    writeState,
    close: async () => {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
      configureRuntime({});
      restoreEnv();
      await penpot.close();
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
