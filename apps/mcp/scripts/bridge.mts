/**
 * Dev bridge: keeps one MCP server alive over stdio and exposes its tools on
 * a local HTTP port, so a person (or a script) can drive it call by call.
 *
 *   PENPOT_BASE_URL=http://localhost:3450 npx tsx scripts/bridge.mts [port]
 *   curl -s localhost:7341/call -d '{"tool":"find","args":{...},"image":"/abs/out.png"}'
 *   curl -s localhost:7341/tools                       # instructions + tools (descriptions, schemas)
 *   curl -s 'localhost:7341/resource?uri=penpot://write-guide'
 *
 * Uses a private temporary state file (the user's selection is not touched).
 * Token: PENPOT_TOKEN, else `token` of ~/.config/penpot-tools/state.json.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../../..');
const PORT = Number(process.argv[2] ?? 7341);
const BASE = process.env['PENPOT_BASE_URL'] ?? 'http://localhost:3450';
const TOKEN =
  process.env['PENPOT_TOKEN'] ??
  (
    JSON.parse(readFileSync(join(homedir(), '.config/penpot-tools/state.json'), 'utf8')) as {
      token: string;
    }
  ).token;

const tmp = mkdtempSync(join(tmpdir(), 'pt-mcp-bridge-'));
const stateFile = join(tmp, 'state.json');
writeFileSync(stateFile, JSON.stringify({ baseUrl: BASE }), { mode: 0o600 });

const transport = new StdioClientTransport({
  command: 'node',
  args: [join(ROOT, 'apps/mcp/bin/mcp.mjs')],
  cwd: join(ROOT, 'apps/mcp'),
  env: {
    PATH: process.env['PATH'] ?? '',
    HOME: process.env['HOME'] ?? '',
    PENPOT_BASE_URL: BASE,
    PENPOT_TOKEN: TOKEN,
    PENPOT_RANDOM_STATE_FILE: stateFile,
    PENPOT_JOURNAL_DIR: join(tmp, 'journal'),
    PENPOT_LOCK_DIR: join(tmp, 'locks'),
  },
  stderr: 'inherit',
});
const client = new Client({ name: 'bridge', version: '0' });
await client.connect(transport);

createServer((req, res) => {
  if (req.method === 'GET') {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://x');
        if (url.pathname === '/tools') {
          const { tools } = await client.listTools();
          const { resources } = await client.listResources().catch(() => ({ resources: [] }));
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify(
              { instructions: client.getInstructions() ?? '', tools, resources },
              null,
              1,
            ),
          );
        } else if (url.pathname === '/resource') {
          const r = await client.readResource({ uri: url.searchParams.get('uri') ?? '' });
          res.end(r.contents.map((c) => ('text' in c ? c.text : '')).join('\n'));
        } else {
          res.statusCode = 404;
          res.end('GET /tools, GET /resource?uri=…, POST /call');
        }
      } catch (e) {
        res.statusCode = 500;
        res.end(String(e));
      }
    })();
    return;
  }
  let body = '';
  req.on('data', (d: Buffer) => (body += d.toString()));
  req.on('end', () => {
    void (async () => {
      try {
        const { tool, args, image } = JSON.parse(body) as {
          tool: string;
          args?: Record<string, unknown>;
          image?: string;
        };
        const t0 = performance.now();
        const r = (await client.callTool({ name: tool, arguments: args ?? {} }, undefined, {
          timeout: 300_000,
        })) as {
          content: Array<{ type: string; text?: string; data?: string }>;
          isError?: boolean;
        };
        const ms = Math.round(performance.now() - t0);
        const text = r.content
          .filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('\n');
        const img = r.content.find((c) => c.type === 'image');
        if (img?.data && image) writeFileSync(image, Buffer.from(img.data, 'base64'));
        res.end(
          `${r.isError ? '[isError] ' : ''}[${ms} ms, ${text.length} chars${img ? ', image' : ''}]\n${text}\n`,
        );
      } catch (e) {
        res.statusCode = 500;
        res.end(String(e));
      }
    })();
  });
}).listen(PORT, '127.0.0.1', () => console.error(`[bridge] listening on 127.0.0.1:${PORT}`));
