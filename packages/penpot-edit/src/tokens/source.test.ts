/**
 * Tokens source (Penpot `generate-set-tokens-source`): a file that takes
 * its tokens from a linked library resolves the library's tokens with its
 * own active themes / sets; switching copies the library's status, keeps the
 * file's own aside and restores it on the way back; editing the tokens from
 * the consumer is refused.
 */
import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { getOwnTokensStatus, getTokensStatus } from '../apply/tokens.ts';
import { makeFile, objectsOf, rect, seed } from '../testing/fixtures.ts';
import { simulate } from '../simulate.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import { planTokens, type TokenOp } from './ops.ts';
import { resolveTokens } from './resolve.ts';
import { effectiveStatus } from './status.ts';
import { effectiveTokensLib, rememberTokenSource, tokenSourceProblem } from './source.ts';
import { withTokens } from './testing.ts';
import { withTokenResync } from './resync.ts';

const LIGHT = '#ffffff';
const DARK = '#111111';
const OWN = '#7b2222';

function kit() {
  const lib = makeFile();
  lib.name = 'Brand DS';
  const libIds = withTokens(
    lib,
    { light: { bg: ['color', LIGHT] }, dark: { bg: ['color', DARK] } },
    { themes: { 'Mode/Light': ['light'], 'Mode/Dark': ['dark'] }, activeThemes: ['Mode/Light'] },
  );
  const file = makeFile();
  file.name = 'App';
  const ownIds = withTokens(file, { local: { bg: ['color', OWN] } }, { activeSets: ['local'] });
  const r = rect({ name: 'Card', fills: [{ fillColor: OWN, fillOpacity: 1 }] });
  (r as unknown as Record<string, unknown>)['appliedTokens'] = { fill: 'bg' };
  seed(file, file.pageId, [r]);
  rememberTokenSource(file, lib);
  const linked = [{ id: lib.id, name: lib.name }];
  return { lib, file, libIds, ownIds, rectId: r.id, linked };
}

const data = (f: ReplicaFile) => f.data as unknown as Record<string, unknown>;
const fill = (f: ReplicaFile, pageId: Uuid, id: Uuid) =>
  (objectsOf(f, pageId)[id]!['fills'] as Array<{ fillColor: string }>)[0]!.fillColor;

function plan(k: ReturnType<typeof kit>, f: ReplicaFile, ops: TokenOp | TokenOp[]) {
  return planTokens(f, ops, { linkedLibraries: k.linked });
}

function applied(f: ReplicaFile, changes: readonly Change[]): ReplicaFile {
  const out = structuredClone(f);
  applyChanges(out, changes);
  return out;
}

describe('effective tokens source', () => {
  it('a file whose source is a library resolves the library tokens with its own status', () => {
    const k = kit();
    data(k.file)['tokensSource'] = k.lib.id;
    data(k.file)['tokensStatus'] = {
      activeThemeIds: [k.libIds.themes['Mode/Dark']],
      activeSetIds: [k.libIds.sets['dark']],
    };
    expect(effectiveTokensLib(k.file)).toBe(k.file.tokenSources![k.lib.id]!.tokens);
    expect(resolveTokens(k.file).get('bg')?.resolved).toBe(DARK);
  });

  it('a source that was not read resolves nothing and says why', () => {
    const k = kit();
    k.file.tokenSources = {};
    data(k.file)['tokensSource'] = k.lib.id;
    expect(resolveTokens(k.file).size).toBe(0);
    expect(tokenSourceProblem(k.file)).toMatch(/was not read/);
  });

  it('a file without an external source resolves its own tokens as before', () => {
    const k = kit();
    expect(resolveTokens(k.file).get('bg')?.resolved).toBe(OWN);
    expect(effectiveStatus(k.file).activeSetIds).toEqual([k.ownIds.sets['local']]);
  });
});

describe('set-source', () => {
  it('uses the library: copies its status, keeps the own one aside, re-applies the values', () => {
    const k = kit();
    const p = plan(k, k.file, { op: 'set-source', library: 'Brand DS' });
    expect(p.changes.slice(0, 3)).toEqual([
      { type: 'set-tokens-source', fileId: k.file.id, libraryId: k.lib.id },
      {
        type: 'set-tokens-status',
        themeIds: [k.libIds.themes['Mode/Light']],
        setIds: [k.libIds.sets['light']],
      },
      { type: 'set-own-tokens-status', themeIds: [], setIds: [k.ownIds.sets['local']] },
    ]);
    const post = applied(k.file, p.changes);
    expect(fill(post, k.file.pageId, k.rectId)).toBe(LIGHT);
    expect(p.atomic).toBe(true);
    expect(p.warnings.join('\n')).toMatch(
      /tokens source: this file → library "Brand DS" .*; active now: theme Mode\/Light · sets light \(copied from the library/,
    );
  });

  it('then activating Dark in the consumer switches the layers, without touching the library', () => {
    const k = kit();
    const post = applied(k.file, plan(k, k.file, { op: 'set-source', library: k.lib.id }).changes);
    const p = plan(k, post, { op: 'activate-theme', theme: 'Mode/Dark' });
    expect(p.changes[0]).toEqual({
      type: 'set-tokens-status',
      themeIds: [k.libIds.themes['Mode/Dark']],
      setIds: [k.libIds.sets['dark']],
    });
    expect(p.changes.some((c) => c.type === 'set-token' || c.type === 'set-token-theme')).toBe(
      false,
    );
    expect(fill(applied(post, p.changes), k.file.pageId, k.rectId)).toBe(DARK);
  });

  it('back to the own tokens restores the status kept aside and the own values', () => {
    const k = kit();
    const viaLib = applied(
      k.file,
      plan(k, k.file, { op: 'set-source', library: k.lib.id }).changes,
    );
    const p = plan(k, viaLib, { op: 'set-source', library: null });
    const back = applied(viaLib, p.changes);
    expect(data(back)['tokensSource']).toBeUndefined();
    expect(getOwnTokensStatus(back)).toBeUndefined();
    expect(getTokensStatus(back)).toEqual({
      activeThemeIds: [],
      activeSetIds: [k.ownIds.sets['local']],
    });
    expect(fill(back, k.file.pageId, k.rectId)).toBe(OWN);
  });

  it('the inverse restores the source, both statuses and the layers', () => {
    const k = kit();
    const p = plan(k, k.file, { op: 'set-source', library: k.lib.id });
    const post = applied(k.file, p.changes);
    const undone = withTokenResync(post, {
      changes: p.inverse,
      inverse: [],
      preconditions: [],
      diff: [],
      warnings: [],
      rootIds: [],
    });
    const back = applied(post, undone.changes);
    expect(data(back)['tokensSource']).toBeUndefined();
    expect(getOwnTokensStatus(back)).toBeUndefined();
    expect(getTokensStatus(back)).toEqual(getTokensStatus(k.file));
    expect(fill(back, k.file.pageId, k.rectId)).toBe(OWN);
    // redo (the inverse of the undo) needs the library again: the replica still knows it
    const redo = withTokenResync(back, {
      changes: simulate(post, undone.changes).inverse,
      inverse: [],
      preconditions: [],
      diff: [],
      warnings: [],
      rootIds: [],
    });
    const again = applied(back, redo.changes);
    expect(data(again)['tokensSource']).toBe(k.lib.id);
    expect(fill(again, k.file.pageId, k.rectId)).toBe(LIGHT);
  });

  it('library to library keeps the own status aside as it was', () => {
    const k = kit();
    const other = makeFile();
    other.name = 'Other';
    withTokens(other, { base: { bg: ['color', '#00ff00'] } }, { activeSets: ['base'] });
    rememberTokenSource(k.file, other);
    const linked = [...k.linked, { id: other.id, name: other.name }];
    const viaLib = applied(
      k.file,
      plan(k, k.file, { op: 'set-source', library: k.lib.id }).changes,
    );
    const p = planTokens(
      viaLib,
      { op: 'set-source', library: 'Other' },
      { linkedLibraries: linked },
    );
    expect(p.changes.map((c) => c.type)).not.toContain('set-own-tokens-status');
    const post = applied(viaLib, p.changes);
    expect(getOwnTokensStatus(post)).toEqual(getOwnTokensStatus(viaLib));
    expect(fill(post, k.file.pageId, k.rectId)).toBe('#00ff00');
  });

  it('the same source again is a no-op', () => {
    const k = kit();
    const p = plan(k, k.file, { op: 'set-source', library: null });
    expect(p.changes).toEqual([]);
  });

  it('warns about applied tokens the new source does not have, with how many layers', () => {
    const k = kit();
    const r = rect({ name: 'Badge' });
    (r as unknown as Record<string, unknown>)['appliedTokens'] = { fill: 'accent' };
    seed(k.file, k.file.pageId, [r]);
    k.file.tokens!.sets[0]!.tokens.push({
      id: 'acc' as Uuid,
      name: 'accent',
      type: 'color',
      value: '#ff0000',
    });
    const p = plan(k, k.file, { op: 'set-source', library: k.lib.id });
    expect(p.warnings.join('\n')).toMatch(
      /token "accent" is not in the token library \(not in library "Brand DS", the new tokens source\): 1 layer still links it/,
    );
  });

  it.each([['not linked', { library: 'Nope' }, /is not linked to this file \(linked: "Brand DS"/]])(
    'refuses a library %s',
    (_what, op, msg) => {
      const k = kit();
      expect(() => plan(k, k.file, { op: 'set-source', ...op } as TokenOp)).toThrow(msg);
    },
  );

  it('refuses a library without tokens, or one that uses another source', () => {
    const k = kit();
    const empty = makeFile();
    empty.name = 'Icons';
    rememberTokenSource(k.file, empty);
    const chained = makeFile();
    chained.name = 'Chained';
    withTokens(chained, { s: { bg: ['color', '#000000'] } });
    data(chained)['tokensSource'] = k.lib.id;
    rememberTokenSource(k.file, chained);
    const linked = [
      { id: empty.id, name: 'Icons' },
      { id: chained.id, name: 'Chained' },
    ];
    expect(() =>
      planTokens(k.file, { op: 'set-source', library: 'Icons' }, { linkedLibraries: linked }),
    ).toThrow(/has no tokens of its own/);
    expect(() =>
      planTokens(k.file, { op: 'set-source', library: 'Chained' }, { linkedLibraries: linked }),
    ).toThrow(/takes its tokens from another library/);
  });

  it('with an external source, token / set / theme edits are refused and say where to edit', () => {
    const k = kit();
    const viaLib = applied(
      k.file,
      plan(k, k.file, { op: 'set-source', library: k.lib.id }).changes,
    );
    for (const op of [
      { op: 'create-token', name: 'x', type: 'color', value: '#000' },
      { op: 'update-token', name: 'bg', value: '#000' },
      { op: 'delete-set', set: 'light' },
      { op: 'create-theme', name: 'T' },
      { op: 'import-dtcg', json: {} },
    ] as TokenOp[]) {
      expect(() => plan(k, viaLib, op)).toThrow(
        new RegExp(`takes its tokens from library "Brand DS" ${k.lib.id}.*fileId:"${k.lib.id}"`),
      );
    }
    expect(() => plan(k, viaLib, { op: 'deactivate-set', set: 'light' })).not.toThrow();
  });

  it('under an external source, a missing token is said to be missing from the source, with where to add it', () => {
    const k = kit();
    const r = rect({ name: 'Badge' });
    (r as unknown as Record<string, unknown>)['appliedTokens'] = { fill: 'accent' };
    seed(k.file, k.file.pageId, [r]);
    const viaLib = applied(
      k.file,
      plan(k, k.file, { op: 'set-source', library: k.lib.id }).changes,
    );
    const p = plan(k, viaLib, { op: 'activate-theme', theme: 'Mode/Dark' });
    const w = p.warnings.join('\n');
    expect(w).toMatch(
      /token "accent" is not in the token library \(not in library "Brand DS" .*, the tokens source\)/,
    );
    expect(w).toContain(`fileId:"${k.lib.id}"`);
    expect(w).not.toMatch(/create the token again|import undone/);
  });

  it("the refusal speaks the caller's interface (hints.editSource)", () => {
    const k = kit();
    const viaLib = applied(
      k.file,
      plan(k, k.file, { op: 'set-source', library: k.lib.id }).changes,
    );
    expect(() =>
      planTokens(
        viaLib,
        { op: 'create-token', name: 'x', type: 'color', value: '#000' },
        {
          hints: {
            activate: '--activate',
            addToTheme: '-',
            activateTheme: '-',
            editSource: (id) => `sync into --file ${id}`,
          },
        },
      ),
    ).toThrow(new RegExp(`sync into --file ${k.lib.id}`));
  });
});
