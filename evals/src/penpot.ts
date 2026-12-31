/** The Penpot the cases run on: throwaway files in the conformance project. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { PenpotClient, type Uuid } from '@penpot-tools/penpot-edit';
import { conformanceEnv } from '@penpot-tools/penpot-edit/testing';
import type { EvalFile, Mcp } from './types.ts';
import { ROOT } from './variant.ts';

/** Every file the evals make starts so; nothing else is ever deleted. */
const PREFIX = 'zz-eval-';

process.env['PENPOT_CONFORMANCE'] = '1';
const env = conformanceEnv();
export const baseUrl = env.baseUrl;
export const token = () => env.token();

const client = new PenpotClient({ baseUrl: env.baseUrl, token: env.token() });
export const readFile = (f: EvalFile) => client.getFile(f.id as Uuid);

export async function createFile(label: string): Promise<EvalFile> {
  const name = `${PREFIX}${label}`;
  const { id } = await client.createFile(env.projectId as Uuid, name);
  const file = await client.getFile(id);
  const pageId = file.data.pages[0]!;
  return { id, name, pageId, url: `${baseUrl}/#/workspace?file-id=${id}&page-id=${pageId}` };
}

export async function deleteFile(f: EvalFile): Promise<void> {
  if (!f.name.startsWith(PREFIX)) throw new Error(`${f.name} is not an eval file`);
  await client.deleteFile(f.id as Uuid);
}

/** What a killed run left behind. */
export async function deleteOldFiles(): Promise<void> {
  const old = Date.now() - 2 * 3_600_000;
  for (const f of await client.getProjectFiles(env.projectId as Uuid))
    if (f.name.startsWith(PREFIX) && Date.parse(String(f.modifiedAt)) < old)
      await client.deleteFile(f.id);
}

/** Where an MCP of the evals keeps its state: never the user's. */
export function mcpEnv(dir: string, mode: string): Record<string, string> {
  mkdirSync(dir, { recursive: true });
  const state = join(dir, 'state.json');
  writeFileSync(state, JSON.stringify({ baseUrl }), { mode: 0o600 });
  return {
    PENPOT_BASE_URL: baseUrl,
    PENPOT_MCP_MODE: mode,
    PENPOT_MCP_BROWSER: 'none',
    PENPOT_RANDOM_STATE_FILE: state,
    PENPOT_JOURNAL_DIR: join(dir, 'journal'),
    PENPOT_LOCK_DIR: join(dir, 'locks'),
  };
}

/** The working tree's MCP, called by the harness itself. */
export async function startMcp(dir: string): Promise<{ mcp: Mcp; close(): Promise<void> }> {
  const c = new Client({ name: 'evals', version: '0' });
  await c.connect(
    new StdioClientTransport({
      command: 'node',
      args: [join(ROOT, 'apps/mcp/bin/mcp.mjs')],
      env: {
        ...(process.env as Record<string, string>),
        ...mcpEnv(dir, 'read-write'),
        PENPOT_TOKEN: token(),
      },
      stderr: 'ignore',
    }),
  );
  const mcp: Mcp = async (name, args) => {
    const r = (await c.callTool({ name, arguments: args }, undefined, { timeout: 120_000 })) as {
      isError?: boolean;
      content: Array<{ type: string; text?: string; data?: string }>;
    };
    return {
      text: r.content.flatMap((x) => (x.type === 'text' ? [x.text!] : [])).join('\n'),
      error: r.isError === true,
      images: r.content.flatMap((x) =>
        x.type === 'image' ? [Buffer.from(x.data!, 'base64')] : [],
      ),
    };
  };
  return { mcp, close: () => c.close() };
}
