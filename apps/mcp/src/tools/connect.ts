/** `connect`: sends the user to the page where they connect Penpot (`src/connect`). */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { openConnectPage } from '../connect/session-page.ts';
import { fail, guard, ok } from './result.ts';
import { READ_ANNOTATIONS } from './write/schemas.ts';

export function registerConnectTool(server: McpServer, onConnected: () => void): void {
  server.registerTool(
    'connect',
    {
      title: 'Connect Penpot',
      description:
        'Opens a page where the user connects Penpot: address, access token, whether you may edit. When none is connected, the token is refused, or to change any of them.',
      inputSchema: {},
      annotations: READ_ANNOTATIONS,
    },
    guard('connect', async () => {
      if (process.env['PENPOT_TOKEN']) {
        return fail(
          'connect: the token is PENPOT_TOKEN in this app’s MCP settings, which wins over the page. The user can change it there themselves (never in this chat), or delete PENPOT_TOKEN, PENPOT_BASE_URL and PENPOT_MCP_MODE from that entry, restart the app and call connect again.',
        );
      }
      const { url, opened } = await openConnectPage(onConnected);
      return ok(
        `${opened ? 'Opening in the user’s browser' : 'No browser could be opened. The user has to open'}: ${url}\n` +
          'Tell them, with the link (it works on this computer only): there they choose their Penpot, paste an access token (the page says how to get one) and decide whether you may edit. ' +
          'Never ask for the token in this chat. Once they say it is done, go on with what they asked: no restart needed.',
      );
    }),
  );
}
