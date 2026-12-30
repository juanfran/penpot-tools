/**
 * Whether the write tools are offered. `PENPOT_MCP_MODE` decides it for good;
 * without it, the user does on the connect page (`editing` in the state
 * file), and a change there applies without a restart.
 */
import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { readState, readStateSync } from './state.ts';
import { fail } from './tools/result.ts';

export type Mode = 'read-only' | 'read-write';

/** The mode the client's settings fix, if any. */
export function fixedMode(raw = process.env['PENPOT_MCP_MODE']): Mode | undefined {
  const v = raw?.trim().toLowerCase();
  if (!v) return undefined;
  if (v === 'read-only' || v === 'read-write') return v;
  throw new Error(`Invalid PENPOT_MCP_MODE="${raw}". Expected "read-only" or "read-write".`);
}

/** Whether writes are allowed now. A user who never chose has them, as before there was a choice. */
export async function editingAllowed(): Promise<boolean> {
  const mode = fixedMode();
  return mode ? mode === 'read-write' : (await readState()).editing !== false;
}

export function editingAllowedSync(): boolean {
  return readStateSync().editing !== false;
}

const EDITING_OFF =
  'the user chose not to let you edit (nothing written). If they want this change, call connect: they can turn editing on there.';

/**
 * Keep `tools` (the write tools, registered afterwards) in step with the
 * user's choice: looked at before every listing and every call, and by the
 * returned function. Clients are told when it changed; one that keeps showing
 * the tools gets a refusal that says why.
 */
export function followEditing(server: McpServer, tools: Map<string, RegisteredTool>): () => void {
  const sync = (): void => {
    const allowed = editingAllowedSync();
    let changed = false;
    for (const tool of tools.values()) {
      if (tool.enabled === allowed) continue;
      tool.enabled = allowed;
      changed = true;
    }
    if (changed && server.isConnected()) server.sendToolListChanged();
  };
  const low = server.server;
  const set = low.setRequestHandler.bind(low) as (s: unknown, h: unknown) => void;
  (low as { setRequestHandler: unknown }).setRequestHandler = (
    schema: unknown,
    handler: (req: { params: { name: string } }, extra: unknown) => Promise<unknown>,
  ) =>
    set(
      schema,
      schema === ListToolsRequestSchema || schema === CallToolRequestSchema
        ? async (req: { params: { name: string } }, extra: unknown) => {
            sync();
            if (schema === CallToolRequestSchema && tools.get(req.params.name)?.enabled === false)
              return fail(`${req.params.name}: ${EDITING_OFF}`);
            return handler(req, extra);
          }
        : handler,
    );
  return sync;
}
