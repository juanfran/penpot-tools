import { mkdtemp, readdir, readFile, rm, stat, writeFile, mkdir, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  _resetStateCache,
  getStateFilePath,
  readState,
  updateState,
  withLogin,
  withSelection,
  writeState,
  type McpState,
} from './mcp-state';
import { restrictFileMode, writePrivateFile } from './private-file';

const posix = process.platform !== 'win32';
const mode = async (path: string) => (await stat(path)).mode & 0o777;

let home: string;
const prevHome = process.env['HOME'];
const prevStateFile = process.env['PENPOT_RANDOM_STATE_FILE'];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'viewer-state-'));
  process.env['HOME'] = home;
  delete process.env['PENPOT_RANDOM_STATE_FILE'];
  _resetStateCache();
});

afterEach(async () => {
  process.env['HOME'] = prevHome;
  if (prevStateFile === undefined) delete process.env['PENPOT_RANDOM_STATE_FILE'];
  else process.env['PENPOT_RANDOM_STATE_FILE'] = prevStateFile;
  await rm(home, { recursive: true, force: true });
});

describe.runIf(posix)('state.json permissions', () => {
  it('creates the file 0600 inside a 0700 directory', async () => {
    await writeState({ token: 'secret' });
    const path = getStateFilePath();
    expect(path).toBe(join(home, '.config', 'penpot-tools', 'state.json'));
    expect(await mode(path)).toBe(0o600);
    expect(await mode(join(home, '.config', 'penpot-tools'))).toBe(0o700);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ token: 'secret' });
  });

  it('fixes an existing world-readable file and directory on write', async () => {
    const dir = join(home, '.config', 'penpot-tools');
    await mkdir(dir, { recursive: true, mode: 0o755 });
    await chmod(dir, 0o755);
    await writeFile(join(dir, 'state.json'), '{"token":"old"}', { mode: 0o644 });
    await chmod(join(dir, 'state.json'), 0o644);

    await writeState({ token: 'new' });

    expect(await mode(join(dir, 'state.json'))).toBe(0o600);
    expect(await mode(dir)).toBe(0o700);
  });

  it('tightens a loose file as soon as the viewer reads it', async () => {
    const dir = join(home, '.config', 'penpot-tools');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'state.json'), '{"token":"t"}');
    await chmod(join(dir, 'state.json'), 0o644);

    expect(await readState()).toEqual({ token: 't' });
    expect(await mode(join(dir, 'state.json'))).toBe(0o600);
  });

  it('writes atomically, leaving no temp file behind', async () => {
    await writeState({ token: 'a' });
    await Promise.all(Array.from({ length: 10 }, (_, i) => writeState({ token: `t${i}` })));
    const dir = join(home, '.config', 'penpot-tools');
    expect(await readdir(dir)).toEqual(['state.json']);
    // Whatever write won, the file is complete JSON.
    expect(JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')).token).toMatch(/^t\d$/);
  });

  it('creates an overridden directory private but never chmods an existing shared one', async () => {
    const shared = join(home, 'shared');
    await mkdir(shared, { mode: 0o755 });
    await chmod(shared, 0o755);
    process.env['PENPOT_RANDOM_STATE_FILE'] = join(shared, 'state.json');
    await writeState({ token: 'x' });
    expect(await mode(shared)).toBe(0o755);
    expect(await mode(join(shared, 'state.json'))).toBe(0o600);

    const fresh = join(home, 'fresh', 'nested', 'state.json');
    await writePrivateFile(fresh, '{}');
    expect(await mode(join(home, 'fresh', 'nested'))).toBe(0o700);
  });

  it('restrictFileMode ignores missing and already-private files', async () => {
    expect(await restrictFileMode(join(home, 'missing'))).toBe(false);
    await writePrivateFile(join(home, 'p.json'), '{}');
    expect(await restrictFileMode(join(home, 'p.json'))).toBe(false);
  });
});

describe('withLogin / withSelection', () => {
  const now = new Date('2026-11-26T00:00:00.000Z');
  const selection = { fileId: 'f', pageId: 'p' };

  it('drops the selection when logging into another instance', () => {
    const state: McpState = { token: 'a', baseUrl: 'https://design.penpot.app', selection };
    expect(withLogin(state, 'b', 'http://localhost:3450', now).selection).toBeUndefined();
    expect(withLogin(state, 'b', 'https://design.penpot.app', now).selection).toEqual(selection);
  });

  it("records the session's instance and token with the selection", () => {
    const state: McpState = { token: 'old', baseUrl: 'https://design.penpot.app', selection };
    const next = withSelection(
      state,
      selection,
      { token: 'local', baseUrl: 'http://localhost:3450' },
      now,
    );
    expect(next).toEqual({
      token: 'local',
      baseUrl: 'http://localhost:3450',
      selection,
      updatedAt: now.toISOString(),
    });
  });

  it('skips the write when nothing changed', () => {
    const state: McpState = { token: 't', baseUrl: 'http://localhost:3450', selection };
    expect(
      withSelection(state, { ...selection }, { token: 't', baseUrl: 'http://localhost:3450' }, now),
    ).toBeNull();
    expect(withSelection(state, { ...selection }, undefined, now)).toBeNull();
  });

  describe('selectionChangedAt: only another file or page moves it', () => {
    const before = '2026-11-25T00:00:00.000Z';
    const base: McpState = {
      token: 't',
      baseUrl: 'http://localhost:3450',
      selection: { ...selection, shapeId: 's1' },
      updatedAt: before,
      selectionChangedAt: before,
    };
    const session = { token: 't', baseUrl: 'http://localhost:3450' };

    it('another page or file: now', () => {
      const next = withSelection(base, { fileId: 'f', pageId: 'p2' }, session, now)!;
      expect(next.selectionChangedAt).toBe(now.toISOString());
      const other = withSelection(base, { fileId: 'g', pageId: 'p' }, session, now)!;
      expect(other.selectionChangedAt).toBe(now.toISOString());
    });

    it('a shape click, a cleared shape or a new token: updatedAt only', () => {
      for (const next of [
        withSelection(base, { ...selection, shapeId: 's2' }, session, now)!,
        withSelection(base, { ...selection }, session, now)!,
        withSelection(base, { ...selection, shapeId: 's1' }, { ...session, token: 'u' }, now)!,
      ]) {
        expect(next.updatedAt).toBe(now.toISOString());
        expect(next.selectionChangedAt).toBe(before);
      }
    });

    it('a state from an older viewer: no selectionChangedAt is made up on the same page', () => {
      // its updatedAt may be a layer click: not a choice of page
      const old: McpState = { ...base, selectionChangedAt: undefined };
      const next = withSelection(old, { ...selection, shapeId: 's2' }, session, now)!;
      expect(next).not.toHaveProperty('selectionChangedAt');
      expect(next.updatedAt).toBe(now.toISOString());
      // another page: now
      const moved = withSelection(old, { fileId: 'f', pageId: 'p2' }, session, now)!;
      expect(moved.selectionChangedAt).toBe(now.toISOString());
    });

    it('a reload (no layer shown) clears the stored layer, keeps the team, and is no choice of page', () => {
      const withTeam: McpState = { ...base, selection: { ...base.selection!, teamId: 'team' } };
      const next = withSelection(withTeam, { ...selection }, session, now)!;
      expect(next.selection).toEqual({ ...selection, teamId: 'team' });
      expect(next.selectionChangedAt).toBe(before);
      // sent again (StrictMode runs effects twice): nothing to write
      expect(withSelection(next, { ...selection }, session, now)).toBeNull();
    });
  });
});

describe('updateState', () => {
  it('two selections sent a few ms apart both land, the later one last (file and memory)', async () => {
    const session = { token: 't', baseUrl: 'http://localhost:3450' };
    await writeState({ ...session, selection: { fileId: 'f', pageId: 'p' } });
    for (let i = 0; i < 20; i++) {
      const chosen = { fileId: 'f', pageId: 'p', shapeId: `s${i}` };
      const cleared = { fileId: 'f', pageId: 'p' };
      await Promise.all([
        updateState((s) => withSelection(s, chosen, session, new Date())),
        updateState((s) => withSelection(s, cleared, session, new Date())),
      ]);
      expect((await readState()).selection).toEqual(cleared);
      const onDisk = JSON.parse(await readFile(getStateFilePath(), 'utf8')) as McpState;
      expect(onDisk.selection).toEqual(cleared);
    }
  });

  it('a failed update does not block the next', async () => {
    await expect(
      updateState(() => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await updateState(() => ({ token: 'after' }));
    expect((await readState()).token).toBe('after');
  });
});
