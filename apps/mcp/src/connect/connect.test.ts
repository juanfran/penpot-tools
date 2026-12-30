import { readFile, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { READ_TOOLS, WRITE_TOOLS } from '../server.ts';
import type { McpState } from '../state.ts';
import {
  createTestServer,
  type TestServer,
  type TestServerOptions,
} from '../testing/test-server.ts';
import { startConnectServer, type Connected, type ConnectServer } from './connect-server.ts';
import { closeConnectPage } from './session-page.ts';

let h: TestServer;
let page: ConnectServer | undefined;

const setup = async (opts: TestServerOptions = {}) => {
  h = await createTestServer({
    mode: 'user',
    tokenVia: 'state-file',
    ...opts,
    env: { PENPOT_MCP_BROWSER: 'none', PENPOT_BASE_URL: undefined, ...opts.env },
  });
};
afterEach(async () => {
  await page?.close();
  page = undefined;
  await closeConnectPage();
  await h.close();
});

const saved = async () => JSON.parse(await readFile(h.stateFile, 'utf8')) as McpState;

const post = async (url: string, form: object, headers: Record<string, string> = {}) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: new URL(url).origin, ...headers },
    body: JSON.stringify(form),
  });
const answer = async (url: string, form: object) =>
  (await (await post(url, form)).json()) as { ok: boolean; message?: string; field?: string };

describe('the connect page', () => {
  let connected: Connected[];
  const open = async (opts: TestServerOptions = {}, idleMs?: number) => {
    await setup(opts);
    connected = [];
    page = await startConnectServer({ onConnected: (c) => connected.push(c), idleMs });
    return page.url;
  };
  const form = (over: object = {}) => ({
    baseUrl: h.penpot.url,
    token: h.penpot.token,
    editing: false,
    ...over,
  });

  it('checks the login with Penpot, saves it for its owner only and says who it is', async () => {
    const url = await open();
    await h.writeState({ editing: true });
    const res = await post(url, form({ baseUrl: `${h.penpot.url}/#/workspace?x=1` }));
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      ok: true,
      baseUrl: h.penpot.url,
      name: 'Fake Designer',
      editing: false,
    });
    expect(text).not.toContain(h.penpot.token);
    expect(await saved()).toMatchObject({
      token: h.penpot.token,
      baseUrl: h.penpot.url,
      editing: false,
    });
    if (process.platform !== 'win32') expect((await stat(h.stateFile)).mode & 0o777).toBe(0o600);
    expect(connected).toHaveLength(1);
  });

  it('refuses what does not work, in plain words, and saves nothing', async () => {
    const url = await open();
    await h.writeState({ token: 'before', baseUrl: 'https://penpot.example.com' });
    for (const [over, field, message] of [
      [{ token: 'wrong' }, 'token', /doesn’t accept that token/],
      [{ token: '' }, 'token', /Paste an access token/],
      [{ token: 'ñandú\nx' }, 'token', /isn’t a Penpot token/],
      [{ baseUrl: 'ftp://x' }, 'address', /web address/],
      [{ baseUrl: 'http://127.0.0.1:9' }, 'address', /Nothing answers/],
    ] as const) {
      const res = await answer(url, form(over));
      expect(res, JSON.stringify(over)).toMatchObject({ ok: false, field });
      expect(res.message).toMatch(message);
    }
    expect((await saved()).token).toBe('before');
    expect(connected).toEqual([]);
  });

  it('an empty token keeps the saved one, on the same Penpot only', async () => {
    const url = await open();
    expect(await answer(url, form({ token: '', editing: true }))).toMatchObject({ ok: true });
    expect(await saved()).toMatchObject({ token: h.penpot.token, editing: true });
    const other = h.penpot.url.replace('127.0.0.1', 'localhost');
    expect(await answer(url, form({ token: '', baseUrl: other }))).toMatchObject({
      ok: false,
      field: 'token',
    });
  });

  it('the page never holds the token and loads nothing from elsewhere', async () => {
    const url = await open();
    const res = await fetch(url);
    const html = await res.text();
    expect(html).toContain('already have one saved');
    expect(html).not.toContain(h.penpot.token);
    const csp = res.headers.get('content-security-policy')!;
    expect(csp).toContain("default-src 'none'");
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)![1]!;
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('answers only its own address and its own page', async () => {
    const url = await open();
    const { origin, port, pathname } = new URL(url);
    expect((await fetch(origin)).status).toBe(404);
    expect((await fetch(`${origin}/x`)).status).toBe(404);
    expect((await post(url, form(), { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(url, form(), { 'Content-Type': 'text/plain' })).status).toBe(403);
    expect((await post(url, form({ token: 'x'.repeat(20_000) }))).status).toBe(400);
    // a domain that points here (DNS rebinding)
    const rebound = await new Promise<number | undefined>((resolve) => {
      request(
        { host: '127.0.0.1', port, path: pathname, headers: { Host: `evil.example:${port}` } },
        (r) => resolve(r.resume().statusCode),
      ).end();
    });
    expect(rebound).toBe(404);
    expect(connected).toEqual([]);
  });

  it('what the client’s settings fix is shown, and cannot be changed', async () => {
    const url = await open({ env: { PENPOT_MCP_MODE: 'read-only' } });
    process.env['PENPOT_BASE_URL'] = h.penpot.url;
    expect(await (await fetch(url)).text()).toContain('Set in your app’s settings');
    const res = await answer(url, form({ baseUrl: 'https://other.example', editing: true }));
    expect(res).toMatchObject({ ok: true, baseUrl: h.penpot.url, editing: false });
    expect(await saved()).not.toHaveProperty('editing');
  });

  it('closes by itself when nobody uses it', async () => {
    const url = await open({}, 30);
    // asked less often than it closes: each request counts as use
    await vi.waitFor(() => expect(fetch(url)).rejects.toThrow(), { interval: 300, timeout: 5_000 });
  });
});

describe('connect tool and the editing choice', () => {
  const connectUrl = async () => /http:\S+/.exec((await h.callTool('connect')).text)![0];

  it('from not connected to working, without a restart', async () => {
    await setup();
    await h.writeState({});
    const before = await h.callTool('list_files');
    expect(before.isError).toBe(true);
    expect(before.text).toMatch(/not connected yet. Call connect/);

    const url = await connectUrl();
    expect(await connectUrl()).toBe(url);
    await answer(url, { baseUrl: h.penpot.url, token: h.penpot.token, editing: true });
    const page = await h.callTool('get_page_overview', { fileId: h.penpot.file.id });
    expect(page.isError, page.text).toBe(false);
  });

  it('turning editing off and on hides and shows the write tools, and tells the client', async () => {
    await setup();
    const changed = vi.fn();
    h.client.setNotificationHandler(ToolListChangedNotificationSchema, changed);
    const all = [...READ_TOOLS, ...WRITE_TOOLS].sort();
    expect(await h.listToolNames()).toEqual(all);

    const url = await connectUrl();
    const choose = (editing: boolean) => answer(url, { baseUrl: h.penpot.url, token: '', editing });
    await choose(false);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(await h.listToolNames()).toEqual([...READ_TOOLS].sort());
    const refused = await h.callTool('edit', { ops: [] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/^edit: the user chose not to let you edit/);

    // by another process (`penpot-tools-mcp connect`): seen on the next call
    await writeFile(h.stateFile, JSON.stringify({ ...(await saved()), editing: true }));
    expect(await h.listToolNames()).toEqual(all);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('a token in the client’s settings wins: says so instead of opening a page', async () => {
    await setup({ tokenVia: 'env' });
    const res = await h.callTool('connect');
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/PENPOT_TOKEN in this app’s MCP settings/);
    expect(res.text).not.toContain(h.penpot.token);
  });

  it('PENPOT_MCP_MODE wins over the choice', async () => {
    await setup({ mode: 'read-write' });
    await h.writeState({ ...(await saved()), editing: false });
    expect(await h.listToolNames()).toEqual([...READ_TOOLS, ...WRITE_TOOLS].sort());
  });
});
