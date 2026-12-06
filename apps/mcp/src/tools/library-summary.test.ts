import { describe, expect, it } from 'vitest';
import type { ReplicaFile, Uuid } from '@penpot-tools/penpot-edit';
import { makeFile, uuid } from '@penpot-tools/penpot-edit/testing';
import { librarySummary, tokenUsageLines } from './library-summary.ts';

/** The independent run's library: core + mode/light + mode/dark, Light active. */
function landing(active: 'Light' | 'Dark'): ReplicaFile {
  const file = makeFile();
  const set = (name: string, tokens: Array<[string, string, string]>) => ({
    id: uuid() as Uuid,
    name,
    description: '',
    tokens: tokens.map(([n, type, value]) => ({
      id: uuid() as Uuid,
      name: n,
      type,
      value,
      description: '',
    })),
  });
  const core = set('core', [
    ['space.m', 'spacing', '24'],
    ['space.l', 'spacing', '{space.m} * 3'],
  ]);
  const light = set('mode/light', [
    ['color.bg', 'color', '#FBF6EF'],
    ['color.surface', 'color', '#FFFFFF'],
  ]);
  const dark = set('mode/dark', [
    ['color.bg', 'color', '#1A1512'],
    ['color.surface', 'color', '#2A211C'],
  ]);
  const theme = (name: string, sets: string[]) => ({
    id: uuid() as Uuid,
    group: 'Mode',
    name,
    description: '',
    isSource: false,
    sets,
  });
  const tl = theme('Light', ['core', 'mode/light']);
  const td = theme('Dark', ['core', 'mode/dark']);
  file.tokens = { sets: [core, light, dark], themes: [tl, td], activeThemes: [] } as never;
  const on = active === 'Light' ? [tl, light] : [td, dark];
  (file.data as unknown as { tokensStatus: unknown }).tokensStatus = {
    activeThemeIds: [on[0]!.id],
    activeSetIds: [core.id, on[1]!.id],
  };
  return file;
}

describe('librarySummary', () => {
  it('states the active theme / sets and resolves with them (not the last set)', () => {
    const out = librarySummary(landing('Light'));
    expect(out).toContain('active: theme Mode/Light · sets core, mode/light (later sets win)');
    expect(out).toContain('set "mode/light" (active): 2 token(s)');
    // Light's own value, not Dark's (#1a1512) as before
    expect(out).toMatch(/^ {2}color\.bg var\(--color-bg\) color #FBF6EF$/m);
    expect(out).not.toMatch(/color\.bg var\(--color-bg\) color #FBF6EF = /);
    expect(out).toContain('  space.l var(--space-l) spacing {space.m} * 3 = 72');
    // an inactive set shows its own values, labelled inactive
    expect(out).toContain('set "mode/dark" (inactive): 2 token(s)');
    expect(out).toMatch(/^ {2}color\.surface var\(--color-surface\) color #2A211C$/m);
  });

  it('follows the theme switch', () => {
    const out = librarySummary(landing('Dark'));
    expect(out).toContain('active: theme Mode/Dark · sets core, mode/dark');
    expect(out).toContain('set "mode/light" (inactive)');
    expect(out).toContain('set "mode/dark" (active)');
  });

  it('marks a token of an active set shadowed by a later active set', () => {
    const file = landing('Light');
    const lib = file.tokens!;
    // activate both modes: dark (later) wins
    (
      file.data as unknown as { tokensStatus: { activeSetIds: string[] } }
    ).tokensStatus.activeSetIds = lib.sets.map((s) => s.id);
    const out = librarySummary(file);
    expect(out).toContain(
      '  color.bg var(--color-bg) color #FBF6EF (overridden by set "mode/dark" → #1a1512)',
    );
  });
});

describe('tokenUsageLines', () => {
  it('one line per token and value, its attributes with layer counts', () => {
    expect(
      tokenUsageLines([
        { name: 'space.m', attribute: 'p2', value: '16px', usageCount: 6 },
        { name: 'radius.m', attribute: 'r1', value: '12px', usageCount: 7 },
        { name: 'space.m', attribute: 'p4', value: '16px', usageCount: 6 },
        { name: 'color.x', attribute: 'fill', value: '', usageCount: 1 },
      ]),
    ).toEqual(['space.m 16px — p2 ×6, p4 ×6', 'radius.m 12px — r1 ×7', 'color.x — fill ×1']);
  });
});
