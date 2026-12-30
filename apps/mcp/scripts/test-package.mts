/**
 * The npm package as a new user meets it: `npx` installs the tarball into an
 * empty home, the server starts, the user connects a (fake) Penpot through
 * the page, and the parts that depend on the system work: the native
 * formatter, the browser download and a screenshot, `connect` from a
 * terminal, and ending with the client. CI runs it on Linux, macOS and
 * Windows. `pnpm --filter @penpot-tools/mcp test:package`
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startFakePenpot } from '../src/testing/fake-penpot.ts';

const windows = process.platform === 'win32';
const dist = resolve(import.meta.dirname, '..', 'dist-npm');
const home = mkdtempSync(join(tmpdir(), 'penpot tools ñ '));
const started = Date.now();
const step = (what: string) =>
  console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(6)} s  ${what}`);

/** Nothing of this machine's: an empty home, no npm cache, no browsers. */
const env: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env))
  if (v !== undefined && !/^(npm_|pnpm_|PENPOT_|PLAYWRIGHT_|XDG_|NODE_)/i.test(k)) env[k] = v;
Object.assign(env, {
  HOME: home,
  USERPROFILE: home,
  LOCALAPPDATA: join(home, 'AppData', 'Local'),
  APPDATA: join(home, 'AppData', 'Roaming'),
  PENPOT_MCP_BROWSER: 'none',
});
mkdirSync(join(home, 'AppData', 'Roaming', 'npm'), { recursive: true });

const npm = (args: string[]) =>
  windows ? { command: 'cmd', args: ['/c', ...args] } : { command: args[0]!, args: args.slice(1) };
const run = (args: string[]) => {
  const c = npm(args);
  return execFileSync(c.command, c.args, { cwd: home, env, encoding: 'utf8' });
};
const packed = run(['npm', 'pack', dist, '--silent']).trim().split(/\s+/).at(-1)!;
const npx = (...args: string[]) =>
  npm(['npx', '-y', `--package=./${packed}`, '--', 'penpot-tools-mcp', ...args]);
step(`packed ${packed}`);

const box = { x: 10, y: 10, width: 200, height: 100 };
const penpot = await startFakePenpot({
  shapes: [
    {
      id: randomUUID(),
      type: 'rect',
      name: 'Card',
      ...box,
      selrect: { ...box, x1: 10, y1: 10, x2: 210, y2: 110 },
      points: [
        { x: 10, y: 10 },
        { x: 210, y: 10 },
        { x: 210, y: 110 },
        { x: 10, y: 110 },
      ],
      transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
      transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
      fills: [{ fillColor: '#00866c', fillOpacity: 1 }],
      strokes: [],
    },
  ],
});
const save = async (page: string, form: object) => {
  const res = await fetch(page, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: new URL(page).origin },
    body: JSON.stringify(form),
  });
  return (await res.json()) as { ok: boolean };
};

const client = new Client({ name: 'package-test', version: '0' });
const timeout = { timeout: 180_000 };
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const res = await client.callTool({ name, arguments: args }, undefined, timeout);
  const content = res.content as Array<{ type: string; text?: string }>;
  return {
    isError: !!res.isError,
    images: content.filter((c) => c.type === 'image').length,
    text: content.map((c) => c.text ?? '').join('\n'),
  };
};

const transport = new StdioClientTransport({ ...npx(), cwd: home, env, stderr: 'inherit' });
await client.connect(transport, timeout);
const { tools } = await client.listTools();
step(`installed and started: ${tools.length} tools, ${client.getServerVersion()?.version}`);

const before = await call('list_files');
assert.match(before.text, /not connected yet/);
const page = /http:\S+/.exec((await call('connect')).text)![0];
assert.match(await (await fetch(page)).text(), /Connect Penpot/);
assert.equal((await save(page, { baseUrl: penpot.url, token: 'wrong', editing: false })).ok, false);
const form = { baseUrl: penpot.url, token: penpot.token, editing: false };
assert.equal((await save(page, form)).ok, true);
const state = JSON.parse(
  readFileSync(join(home, '.config', 'penpot-tools', 'state.json'), 'utf8'),
) as { baseUrl: string };
assert.equal(state.baseUrl, penpot.url);
step('connected through the page');

const target = { fileId: penpot.file.id, pageId: penpot.file.pages[0] };
const html = await call('get_html', { ...target, format: 'jsx' });
assert.equal(html.isError, false, html.text);
assert.match(html.text, /className=/);
assert.doesNotMatch(html.text, /oxfmt|not formatted|unformatted/i);
step('a page read as JSX');

let shot = await call('get_screenshot', target);
while (/still downloading/.test(shot.text)) {
  step('the browser is downloading');
  await new Promise((r) => setTimeout(r, 5000));
  shot = await call('get_screenshot', target);
}
assert.equal(shot.images, 1, shot.text);
step(`screenshot: ${shot.text.split('\n')[0]!.slice(0, 100)}`);

const { pid } = transport;
await client.close();
const alive = () => {
  try {
    process.kill(pid!, 0);
    return true;
  } catch {
    return false;
  }
};
for (let i = 0; alive() && i < 50; i++) await new Promise((r) => setTimeout(r, 100));
assert.equal(alive(), false, 'the server is still running after its client left');
step('ended with its client');

const cli = npx('connect');
const child = spawn(cli.command, cli.args, {
  cwd: home,
  env,
  stdio: ['ignore', 'pipe', 'inherit'],
});
let output = '';
let sent: Promise<{ ok: boolean }> | undefined;
child.stdout.on('data', (d: Buffer) => {
  output += d.toString();
  const url = /http:\/\/127\S+(?=\s)/.exec(output)?.[0];
  if (url) sent ??= save(url, { ...form, editing: true });
});
const code = await new Promise((r) => child.once('close', r));
assert.equal(code, 0, output);
assert.equal((await sent)?.ok, true);
assert.match(output, /Connected to .* as Fake Designer\. Editing is on\./);
assert.doesNotMatch(output, new RegExp(penpot.token));
step('`connect` from a terminal');

await penpot.close();
rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
