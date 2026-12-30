import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { restrictFileMode, writePrivateFile } from './private-file.ts';
import { getStateFilePath, updateStateFile, withLogin, type PenpotState } from './state-file.ts';

const save = (state: PenpotState) => updateStateFile(() => state);
const onDisk = async () => JSON.parse(await readFile(getStateFilePath(), 'utf8')) as PenpotState;
const posix = process.platform !== 'win32';
const mode = async (path: string) => (await stat(path)).mode & 0o777;

let home: string;
const prevHome = process.env['HOME'];
const prevStateFile = process.env['PENPOT_RANDOM_STATE_FILE'];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'local-state-'));
  process.env['HOME'] = home;
  delete process.env['PENPOT_RANDOM_STATE_FILE'];
});

afterEach(async () => {
  process.env['HOME'] = prevHome;
  if (prevStateFile === undefined) delete process.env['PENPOT_RANDOM_STATE_FILE'];
  else process.env['PENPOT_RANDOM_STATE_FILE'] = prevStateFile;
  await rm(home, { recursive: true, force: true });
});

describe.runIf(posix)('state.json permissions', () => {
  it('creates the file 0600 inside a 0700 directory', async () => {
    await save({ token: 'secret' });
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

    await save({ token: 'new' });

    expect(await mode(join(dir, 'state.json'))).toBe(0o600);
    expect(await mode(dir)).toBe(0o700);
  });

  it('tightens a loose file on sight, written or not', async () => {
    const dir = join(home, '.config', 'penpot-tools');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'state.json'), '{"token":"t"}');
    await chmod(join(dir, 'state.json'), 0o644);

    await updateStateFile(() => null);
    expect(await mode(join(dir, 'state.json'))).toBe(0o600);
  });

  it('writes atomically, leaving no temp file behind', async () => {
    await save({ token: 'a' });
    await Promise.all(Array.from({ length: 10 }, (_, i) => save({ token: `t${i}` })));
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
    await save({ token: 'x' });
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

describe('withLogin', () => {
  const now = new Date('2026-11-26T00:00:00.000Z');
  const selection = { fileId: 'f', pageId: 'p' };
  const state: PenpotState = {
    token: 'a',
    tokenKind: 'read-only',
    baseUrl: 'https://design.penpot.app',
    editing: false,
    selection,
  };

  it('drops the selection when logging into another instance', () => {
    expect(withLogin(state, 'b', 'http://localhost:3450', now).selection).toBeUndefined();
    expect(withLogin(state, 'b', 'https://design.penpot.app', now).selection).toEqual(selection);
  });

  it('keeps the editing choice; what the old token could do does not describe the new one', () => {
    const next = withLogin(state, 'b', 'https://design.penpot.app', now);
    expect(next.editing).toBe(false);
    expect(next).not.toHaveProperty('tokenKind');
    expect(withLogin(state, 'a', 'https://design.penpot.app', now).tokenKind).toBe('read-only');
  });
});

describe('updateStateFile', () => {
  it('changes made at once all land, in order, on top of what other processes wrote', async () => {
    await save({ token: 'a' });
    await writeFile(getStateFilePath(), JSON.stringify({ token: 'b', editing: false }));
    await Promise.all([
      updateStateFile((s) => ({ ...s, selection: { fileId: 'f', pageId: '1' } })),
      updateStateFile((s) => ({ ...s, selection: { fileId: 'f', pageId: '2' } })),
    ]);
    expect(await onDisk()).toEqual({
      token: 'b',
      editing: false,
      selection: { fileId: 'f', pageId: '2' },
    });
  });

  it('a missing or broken file reads as an empty state', async () => {
    const seen: PenpotState[] = [];
    const look = () => updateStateFile((s) => (seen.push(s), null));
    await look();
    await save({});
    await writeFile(getStateFilePath(), '{"tok');
    await look();
    await writeFile(getStateFilePath(), '[]');
    await look();
    expect(seen).toEqual([{}, {}, {}]);
  });

  it('a failed update does not block the next', async () => {
    await expect(
      updateStateFile(() => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await save({ token: 'after' });
    expect((await onDisk()).token).toBe('after');
  });
});
