/**
 * `tokenLibraryDiff` names what a token write (or its undo) changed in the
 * library: set order and set descriptions too, also when the same write
 * adds or removes a set (an undo of a write that deleted one and moved
 * another restores both).
 */
import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import { makeFile } from '../testing/fixtures.ts';
import type { ReplicaFile } from '../types.ts';
import { tokenLibraryDiff } from './describe.ts';
import { planTokens, type TokenOp } from './ops.ts';
import { withTokens } from './testing.ts';

function lib(): ReplicaFile {
  const f = makeFile();
  withTokens(
    f,
    {
      core: { 'space.m': ['spacing', '8'] },
      light: { 'color.bg': ['color', '#ffffff'] },
      dark: { 'color.bg': ['color', '#000000'] },
      extra: { 'x.y': ['spacing', '1'] },
    },
    { activeSets: ['core', 'light'] },
  );
  return f;
}

function after(f: ReplicaFile, ops: TokenOp[]): ReplicaFile {
  const p = planTokens(f, ops);
  const out = structuredClone(f);
  applyChanges(out, p.changes);
  return out;
}

describe('tokenLibraryDiff: set order and description', () => {
  it('a moved set and a set description, with a set deleted in the same write', () => {
    const pre = lib();
    const post = after(pre, [
      { op: 'delete-set', set: 'extra' },
      { op: 'move-set', set: 'dark', before: 'core' },
      { op: 'update-set', set: 'light', description: 'light mode' },
    ]);
    const lines = tokenLibraryDiff(pre, post);
    expect(lines).toContain('- set "extra" (1 token: "x.y")');
    expect(lines).toContain('~ set order: "dark" moved (now "dark", "core", "light")');
    expect(lines).toContain('~ set "light" description: (none) → "light mode"');
    // the undo reads the same way back
    const back = tokenLibraryDiff(post, pre);
    expect(back).toContain('+ set "extra" (1 token)');
    expect(back).toContain('~ set order: "dark" moved (now "core", "light", "dark", "extra")');
    expect(back).toContain('~ set "light" description: "light mode" → (none)');
  });

  it('an unchanged library has no lines', () => {
    const pre = lib();
    expect(tokenLibraryDiff(pre, structuredClone(pre))).toEqual([]);
  });
});
