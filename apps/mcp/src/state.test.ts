import { chmod, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetStateWarnings,
  _resetTokenCaches,
  explainPenpotError,
  getTokenInfo,
  PenpotAccessError,
  readState,
  readStateSync,
  requireToken,
  requireWriteToken,
} from './state.ts';

const ENV_KEYS = [
  'PENPOT_TOKEN',
  'PENPOT_TOKEN_KIND',
  'PENPOT_BASE_URL',
  'PENPOT_RANDOM_STATE_FILE',
] as const;
const saved: Record<string, string | undefined> = {};
let dir: string;
let stateFile: string;

beforeEach(async () => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  for (const k of ENV_KEYS) delete process.env[k];
  dir = await mkdtemp(join(tmpdir(), 'mcp-state-'));
  stateFile = join(dir, 'state.json');
  process.env['PENPOT_RANDOM_STATE_FILE'] = stateFile;
  process.env['PENPOT_BASE_URL'] = 'http://penpot.test';
  _resetStateWarnings();
  _resetTokenCaches();
});

afterEach(async () => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

/** Fake fetch answering by path. */
function fakeFetch(routes: Record<string, { status: number; body: unknown }>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const key = Object.keys(routes).find((p) => url.pathname.endsWith(p));
    const r = key ? routes[key]! : { status: 404, body: { type: 'not-found' } };
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), {
      status: r.status,
    });
  }) as typeof fetch;
}

describe.runIf(process.platform !== 'win32')('state file permission warning', () => {
  it('warns once on stderr when the file is readable by others', async () => {
    await writeFile(stateFile, JSON.stringify({ token: 'secret-token' }));
    await chmod(stateFile, 0o644);
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    await readState();
    readStateSync();
    await readState();

    expect(spy).toHaveBeenCalledTimes(1);
    const msg = String(spy.mock.calls[0]![0]);
    expect(msg).toContain('mode 0644');
    expect(msg).toContain(`chmod 600 ${stateFile}`);
    expect(msg).not.toContain('secret-token');
  });

  it('stays quiet for a 0600 file', async () => {
    await writeFile(stateFile, JSON.stringify({ token: 't' }), { mode: 0o600 });
    await chmod(stateFile, 0o600);
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await readState();
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('token kinds', () => {
  it('prefers PENPOT_TOKEN over the state file', async () => {
    await writeFile(stateFile, JSON.stringify({ token: 'from-file' }), { mode: 0o600 });
    process.env['PENPOT_TOKEN'] = 'from-env';
    expect(await requireToken()).toBe('from-env');
  });

  it('rejects an invalid PENPOT_TOKEN_KIND', async () => {
    process.env['PENPOT_TOKEN'] = 't';
    process.env['PENPOT_TOKEN_KIND'] = 'admin';
    await expect(requireToken()).rejects.toThrow(/PENPOT_TOKEN_KIND="admin"/);
  });

  it('refuses every call with a declared MCP token, explaining why', async () => {
    process.env['PENPOT_TOKEN'] = 't';
    process.env['PENPOT_TOKEN_KIND'] = 'mcp';
    const err = await requireToken().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PenpotAccessError);
    expect((err as PenpotAccessError).reason).toBe('mcp-token');
    expect((err as Error).message).toMatch(/personal access token/);
  });

  it('lets a read-only token read but not write', async () => {
    process.env['PENPOT_TOKEN'] = 't';
    process.env['PENPOT_TOKEN_KIND'] = 'read-only';
    expect(await requireToken()).toBe('t');
    await expect(requireWriteToken()).rejects.toThrow(/declared read-only \(PENPOT_TOKEN_KIND/);
  });

  it('honours tokenKind in the state file', async () => {
    await writeFile(stateFile, JSON.stringify({ token: 'f', tokenKind: 'read-only' }), {
      mode: 0o600,
    });
    await expect(requireWriteToken()).rejects.toThrow(/"tokenKind": "read-only"/);
  });

  it('refuses a write when the profile is a Viewer of the file team', async () => {
    process.env['PENPOT_TOKEN'] = 't';
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      fakeFetch({
        '/get-team': {
          status: 200,
          body: { id: 'team-1', name: 'Design', permissions: { canEdit: false } },
        },
      }),
    );
    await expect(requireWriteToken('file-1')).rejects.toThrow(/role in team "Design" is Viewer/);
    expect(String(spy.mock.calls[0]![0])).toBe(
      'http://penpot.test/api/main/methods/get-team?file-id=file-1',
    );
  });

  it('lets a write through when the profile can edit (or Penpot does not say)', async () => {
    process.env['PENPOT_TOKEN'] = 't';
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      fakeFetch({ '/get-team': { status: 200, body: { permissions: { canEdit: true } } } }),
    );
    expect(await requireWriteToken('file-1')).toBe('t');
    vi.spyOn(globalThis, 'fetch').mockImplementation(fakeFetch({}));
    expect(await requireWriteToken('file-2')).toBe('t');
  });
});

describe('getTokenInfo', () => {
  it('returns null without a token', async () => {
    expect(await getTokenInfo({ probe: false })).toBeNull();
  });

  it('detects a personal token from get-profile', async () => {
    process.env['PENPOT_TOKEN'] = 't';
    const info = await getTokenInfo({
      fetch: fakeFetch({
        '/get-profile': { status: 200, body: { id: 'p-1', email: 'a@b.c' } },
        '/get-team': { status: 200, body: { id: 'tm', permissions: { canEdit: true } } },
      }),
      fileId: 'f-1',
    });
    expect(info).toMatchObject({
      source: 'env',
      baseUrl: 'http://penpot.test',
      kind: 'personal',
      kindFrom: 'detected',
      valid: true,
      profile: { id: 'p-1', email: 'a@b.c' },
      canWrite: true,
      file: { fileId: 'f-1', canEdit: true },
    });
    expect(JSON.stringify(info)).not.toContain('"t"');
  });

  it('detects an MCP token from the 403 and then fails fast', async () => {
    process.env['PENPOT_TOKEN'] = 't';
    const info = await getTokenInfo({
      fetch: fakeFetch({
        '/get-profile': {
          status: 403,
          body: { type: 'authorization', code: 'token-auth-required' },
        },
      }),
    });
    expect(info).toMatchObject({ kind: 'mcp', kindFrom: 'detected', canWrite: false });
    expect(info?.problem).toMatch(/MCP token/);
    await expect(requireToken()).rejects.toThrow(/MCP token/);
  });

  it('flags an unknown token (anonymous profile)', async () => {
    process.env['PENPOT_TOKEN'] = 't';
    const info = await getTokenInfo({
      fetch: fakeFetch({
        '/get-profile': {
          status: 200,
          body: { id: '00000000-0000-0000-0000-000000000000', fullname: 'Anonymous User' },
        },
      }),
    });
    expect(info).toMatchObject({ valid: false, canWrite: false, kind: 'unknown' });
  });
});

describe('explainPenpotError', () => {
  it('explains an MCP token rejection', () => {
    const r = explainPenpotError({
      method: 'update-file',
      status: 403,
      body: '{"type":"authorization","code":"token-auth-required"}',
    });
    expect(r.reason).toBe('mcp-token');
    expect(r.message).toMatch(/^Penpot refused update-file \(HTTP 403 token-auth-required\)/);
  });

  it('explains a write 404 as missing edit rights, or another account’s file', () => {
    const r = explainPenpotError({
      method: 'update-file',
      status: 404,
      body: { type: 'not-found', code: 'object-not-found' },
    });
    expect(r.reason).toBe('no-edit-permission');
    expect(r.message).toMatch(
      /Viewer role.*another account or team, is deleted, or the id is wrong/,
    );
    expect(r.message).not.toMatch(/not exist/);
  });

  it('explains a bare 403 as the x-client header check', () => {
    expect(explainPenpotError({ method: 'get-file', status: 403, body: '' }).reason).toBe(
      'client-header',
    );
  });

  it('explains an HTML 403 (a CDN bot challenge) as a proxy block, not the x-client check', () => {
    const r = explainPenpotError({
      method: 'get-profile',
      status: 403,
      body: '<!DOCTYPE html><html><head><title>Just a moment...</title></head></html>',
    });
    expect(r.reason).toBe('blocked-by-proxy');
    expect(r.message).toMatch(/^Penpot refused get-profile \(HTTP 403\)/);
    expect(r.message).toMatch(/not from Penpot/);
    expect(r.message).toMatch(/Cloudflare/);
    expect(r.message).not.toMatch(/x-client/);
  });

  it('explains a 401 as an invalid token', () => {
    const r = explainPenpotError({
      method: 'get-file',
      status: 401,
      body: { type: 'authentication', code: 'authentication-required' },
    });
    expect(r.reason).toBe('invalid-token');
  });

  it('lists missing operator permissions', () => {
    const r = explainPenpotError({
      method: 'get-error-reports',
      status: 403,
      body: { type: 'authorization', code: 'missing-perms', required: ['error-reports:read'] },
    });
    expect(r.message).toMatch(/error-reports:read/);
  });
});

describe('readState: an unreadable state file', () => {
  it('reads as the last state read from it (token, instance, selection); a missing one as empty', async () => {
    const good = {
      token: 'tok',
      baseUrl: 'http://penpot.test',
      selection: { fileId: 'f', pageId: 'p', shapeId: 's' },
    };
    await writeFile(stateFile, JSON.stringify(good));
    expect(await readState()).toEqual(good);
    for (const junk of ['{ not json', '', 'null', '[]']) {
      await writeFile(stateFile, junk);
      expect(await readState()).toEqual(good);
      expect(readStateSync()).toEqual(good);
    }
    await expect(requireToken()).resolves.toBe('tok');
    await rm(stateFile);
    expect(await readState()).toEqual({});
    // gone, then back as junk: nothing stands for it
    await writeFile(stateFile, '{ not json');
    expect(await readState()).toEqual({});
  });
});

describe('readState: an unchanged state file is not read again', () => {
  it('still sees every change the viewer writes, even one that keeps the old mtime', async () => {
    const at = (fileId: string) => ({ token: 't', selection: { fileId, pageId: 'p' } });
    const old = new Date(Date.now() - 60_000);
    await writeFile(stateFile, JSON.stringify(at('a')));
    await utimes(stateFile, old, old);
    expect(await readState()).toEqual(at('a'));
    expect(readStateSync()).toEqual(at('a'));
    // the viewer selects another file
    await writeFile(stateFile, JSON.stringify(at('b')));
    expect(await readState()).toEqual(at('b'));
    // same size, mtime set back: the inode change time still moved
    await writeFile(stateFile, JSON.stringify(at('c')));
    await utimes(stateFile, old, old);
    expect(readStateSync()).toEqual(at('c'));
    expect(await readState()).toEqual(at('c'));
  });
});
