import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import { getTokensStatus } from '../apply/tokens.ts';
import { simulate } from '../simulate.ts';
import { makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import { planApplyToken } from './apply.ts';
import { planTokens } from './ops.ts';
import { resolveTokens } from './resolve.ts';
import { withTokens } from './testing.ts';

type Rec = Record<string, any>;

function post(file: ReplicaFile, changes: unknown[]) {
  const f = structuredClone(file);
  applyChanges(f, changes as never);
  return f;
}

/**
 * The plan's inverse brings the file back (shapes, library and status),
 * set order included. `setOrder: false` only compares sets, tokens and
 * themes regardless of order.
 */
function expectInvertible(file: ReplicaFile, changes: unknown[], o: { setOrder?: boolean } = {}) {
  const sim = simulate(file, changes as never);
  const back = structuredClone(sim.post);
  applyChanges(back, sim.inverse);
  for (const p of file.data.pages) expect(objectsOf(back, p)).toEqual(objectsOf(file, p));
  if (!file.tokens) {
    // the inverse cannot remove a library created by the plan; it is left empty
    expect(back.tokens!.sets).toEqual([]);
    expect(getTokensStatus(back)!.activeSetIds).toEqual([]);
    return;
  }
  expect(getTokensStatus(back)).toEqual(getTokensStatus(file));
  if (o.setOrder === false) {
    const bySet = (l: ReplicaFile['tokens']) =>
      [...l!.sets].sort((a, b) => a.name.localeCompare(b.name));
    expect(bySet(back.tokens)).toEqual(bySet(file.tokens));
    expect(back.tokens!.themes.map((t) => ({ ...t, sets: [...t.sets].sort() }))).toEqual(
      file.tokens.themes.map((t) => ({ ...t, sets: [...t.sets].sort() })),
    );
    return;
  }
  expect(sim.inexact, JSON.stringify(sim.inexact)).toEqual([]);
  expect(back.tokens).toEqual(file.tokens);
}

function themedFile() {
  const file = makeFile();
  const r = rect({ name: 'Card', x: 0, y: 0, width: 100, height: 100 });
  seed(file, file.pageId, [r]);
  const ids = withTokens(
    file,
    {
      core: { 'space.base': ['spacing', '4'], 'radius.md': ['border-radius', '{space.base} * 2'] },
      'mode/light': { 'color.bg': ['color', '#ffffff'], 'color.fg': ['color', '{color.bg}'] },
      'mode/dark': { 'color.bg': ['color', '#000000'] },
    },
    {
      themes: { 'mode/Light': ['core', 'mode/light'], 'mode/Dark': ['core', 'mode/dark'] },
      activeThemes: ['mode/Light'],
    },
  );
  const applied = post(
    file,
    planApplyToken(file, [
      { pageId: file.pageId, shapeIds: [r.id], token: 'color.bg' },
      { pageId: file.pageId, shapeIds: [r.id], token: 'radius.md' },
    ]).changes,
  );
  return { file: applied, ids, rect: r, pageId: file.pageId };
}

describe('planTokens: sets', () => {
  it('creating a set keeps every other set and theme (the set-tokens-lib bug)', () => {
    const { file } = themedFile();
    const plan = planTokens(file, {
      op: 'create-set',
      name: 'brand/acme',
      tokens: [{ name: 'color.brand', type: 'color', value: '#ff6600' }],
    });
    expect(plan.changes.map((c) => c.type)).toEqual(['set-token-set', 'set-token']);
    expect(plan.changes.some((c) => (c.type as string) === 'set-tokens-lib')).toBe(false);
    const after = post(file, plan.changes);
    expect(after.tokens!.sets.map((s) => s.name)).toEqual([
      'core',
      'mode/light',
      'mode/dark',
      'brand/acme',
    ]);
    expect(after.tokens!.themes).toEqual(file.tokens!.themes);
    expect(getTokensStatus(after)).toEqual(getTokensStatus(file));
    expect(plan.warnings.join()).toMatch(/not active/);
    expectInvertible(file, plan.changes);
  });

  it('the first token of a file without sets goes into an active "Global" set', () => {
    const file = makeFile();
    const plan = planTokens(file, {
      op: 'create-token',
      name: 'color.primary',
      type: 'color',
      value: '#3366ff',
    });
    const after = post(file, plan.changes);
    expect(after.tokens!.sets.map((s) => s.name)).toEqual(['Global']);
    const st = getTokensStatus(after)!;
    expect(st.activeSetIds).toEqual([after.tokens!.sets[0]!.id]);
    expect(
      after.tokens!.themes.find((t) => t.name === '__PENPOT__HIDDEN__TOKEN__THEME__')!.sets,
    ).toEqual(['Global']);
    expect(resolveTokens(after).get('color.primary')!.resolved).toBe('#3366ff');
  });

  it('renames a set in place (themes follow), moves and deletes', () => {
    const { file } = themedFile();
    const plan = planTokens(file, { op: 'rename-set', set: 'mode/light', newName: 'mode/day' });
    const after = post(file, plan.changes);
    expect(after.tokens!.sets.map((s) => s.name)).toEqual(['core', 'mode/day', 'mode/dark']);
    expect(after.tokens!.themes.find((t) => t.name === 'Light')!.sets).toEqual([
      'core',
      'mode/day',
    ]);
    expect(after.tokens!.sets[1]!.tokens).toHaveLength(2);
    expectInvertible(file, plan.changes);

    const moved = post(
      file,
      planTokens(file, { op: 'move-set', set: 'mode/dark', before: 'mode/light' }).changes,
    );
    expect(moved.tokens!.sets.map((s) => s.name)).toEqual(['core', 'mode/dark', 'mode/light']);

    const del = planTokens(file, { op: 'delete-set', set: 'mode/dark' });
    expect(post(file, del.changes).tokens!.sets.map((s) => s.name)).toEqual(['core', 'mode/light']);
    expectInvertible(file, del.changes);
  });

  it('renames a set group keeping its place', () => {
    const { file } = themedFile();
    const plan = planTokens(file, { op: 'rename-set-group', path: 'mode', newName: 'scheme' });
    const after = post(file, plan.changes);
    expect(after.tokens!.sets.map((s) => s.name)).toEqual(['core', 'scheme/light', 'scheme/dark']);
    expectInvertible(file, plan.changes);
  });
});

describe('planTokens: tokens', () => {
  it('validates names, types and values; missing references are warnings', () => {
    const { file } = themedFile();
    expect(() =>
      planTokens(file, {
        op: 'create-token',
        set: 'core',
        name: 'bad name',
        type: 'color',
        value: '#fff',
      }),
    ).toThrow(/invalid token name/);
    expect(() =>
      planTokens(file, {
        op: 'create-token',
        set: 'core',
        name: 'space.base',
        type: 'spacing',
        value: '2',
      }),
    ).toThrow(/already has/);
    expect(() =>
      planTokens(file, {
        op: 'create-token',
        set: 'core',
        name: 'space',
        type: 'spacing',
        value: '2',
      }),
    ).toThrow(/"space" collides with token .*: name it "space.default"$/);
    expect(() =>
      planTokens(file, {
        op: 'create-token',
        set: 'core',
        name: 'space.base.wide',
        type: 'spacing',
        value: '2',
      }),
    ).toThrow(
      /name it "space.base-wide", or first \{op:"rename-token", set:"core", name:"space.base", newName:"space.base.default"\}$/,
    );
    expect(() =>
      planTokens(file, {
        op: 'create-token',
        set: 'core',
        name: 'x',
        type: 'colour',
        value: '#fff',
      }),
    ).toThrow(/unknown token type/);
    expect(() =>
      planTokens(file, { op: 'create-token', set: 'core', name: 'o', type: 'opacity', value: '2' }),
    ).toThrow(/outside 0\.\.1/);
    expect(() =>
      planTokens(file, {
        op: 'create-token',
        set: 'core',
        name: 'me',
        type: 'color',
        value: '{me}',
      }),
    ).toThrow(/references itself/);
    expect(() =>
      planTokens(file, {
        op: 'create-token',
        set: 'core',
        name: 'a',
        type: 'spacing',
        value: '{radius.md}',
      }),
    ).not.toThrow();
    const plan = planTokens(file, {
      op: 'create-token',
      set: 'core',
      name: 'c.x',
      type: 'color',
      value: '{nope.missing}',
    });
    expect(plan.warnings.join()).toMatch(/missing reference \{nope\.missing\}/);
    // DTCG types are accepted
    const dt = post(
      file,
      planTokens(file, {
        op: 'create-token',
        set: 'core',
        name: 'r.sm',
        type: 'borderRadius',
        value: 2,
      }).changes,
    );
    expect(dt.tokens!.sets[0]!.tokens.find((t) => t.name === 'r.sm')).toMatchObject({
      type: 'border-radius',
      value: '2',
    });
  });

  it('detects a cycle a new token would close', () => {
    const file = makeFile();
    withTokens(file, { s: { a: ['spacing', '{b}'] } }, { activeSets: ['s'] });
    expect(() =>
      planTokens(file, { op: 'create-token', set: 's', name: 'b', type: 'spacing', value: '{a}' }),
    ).toThrow(/circular reference: (a → b → a|b → a → b)/);
  });

  it('updating a value propagates it to shapes', () => {
    const { file, rect: r, pageId } = themedFile();
    const plan = planTokens(file, {
      op: 'update-token',
      set: 'core',
      name: 'space.base',
      value: '6',
    });
    const s = objectsOf(post(file, plan.changes), pageId)[r.id] as Rec;
    expect([s['r1'], s['r4']]).toEqual([12, 12]);
    expectInvertible(file, plan.changes);
  });

  it('renaming a token remaps shapes and references (Penpot remap)', () => {
    const { file, rect: r, pageId } = themedFile();
    const plan = planTokens(file, {
      op: 'rename-token',
      set: 'mode/light',
      name: 'color.bg',
      newName: 'color.surface',
    });
    const after = post(file, plan.changes);
    const s = objectsOf(after, pageId)[r.id] as Rec;
    expect(s['appliedTokens']['fill']).toBe('color.surface');
    expect(after.tokens!.sets[1]!.tokens.find((t) => t.name === 'color.fg')!.value).toBe(
      '{color.surface}',
    );
    // the dark set still has a color.bg → warned
    expect(plan.warnings.join()).toMatch(/another set still has a token "color.bg"/);
    expectInvertible(file, plan.changes);
  });

  it('deleting a token keeps its applications (like Penpot) unless asked', () => {
    const { file, rect: r, pageId } = themedFile();
    const keep = planTokens(file, { op: 'delete-token', set: 'core', name: 'radius.md' });
    // said once, as the token is gone from the library, with the call that unlinks it
    const said = keep.warnings.filter((w) => w.includes('"radius.md"'));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(
      /token "radius\.md" is not in the token library .*1 layer still links it .*op:"unapply", token:"radius\.md", ids:\[".*Penpot keeps the links; delete-token with unapply: true removes them/,
    );
    const drop = planTokens(file, {
      op: 'delete-token',
      set: 'core',
      name: 'radius.md',
      unapply: true,
    });
    expect((objectsOf(post(file, drop.changes), pageId)[r.id] as Rec)['appliedTokens']).toEqual({
      fill: 'color.bg',
    });
    expectInvertible(file, drop.changes);
  });

  it('asks for the set when a name is ambiguous', () => {
    const { file } = themedFile();
    expect(() =>
      planTokens(file, { op: 'update-token', name: 'color.bg', value: '#123456' }),
    ).toThrow(/several sets/);
  });
});

describe('planTokens: themes and activation', () => {
  it('activating a theme switches its group, writes tokensStatus and propagates', () => {
    const { file, ids, rect: r, pageId } = themedFile();
    const plan = planTokens(file, { op: 'activate-theme', theme: 'mode/Dark' });
    const after = post(file, plan.changes);
    expect(getTokensStatus(after)).toEqual({
      activeThemeIds: [ids.themes['mode/Dark']],
      activeSetIds: [ids.sets['core'], ids.sets['mode/dark']],
    });
    expect((objectsOf(after, pageId)[r.id] as Rec)['fills'][0].fillColor).toBe('#000000');
    expectInvertible(file, plan.changes);
  });

  it('a bare theme name works when one group has it; else the error lists Group/Name', () => {
    const { file, ids } = themedFile();
    const plan = planTokens(file, { op: 'activate-theme', theme: 'Dark' });
    expect(getTokensStatus(post(file, plan.changes))?.activeThemeIds).toEqual([
      ids.themes['mode/Dark'],
    ]);
    expect(() => planTokens(file, { op: 'activate-theme', theme: 'Dim' })).toThrow(
      /theme "Dim" not found \(themes, as "Group\/Name": .*"mode\/Dark"/,
    );
    const two = post(
      file,
      planTokens(file, { op: 'create-theme', group: 'contrast', name: 'Dark', sets: ['core'] })
        .changes,
    );
    expect(() => planTokens(two, { op: 'activate-theme', theme: 'Dark' })).toThrow(
      /theme "Dark" is in several groups: use one of "mode\/Dark", "contrast\/Dark"/,
    );
  });

  it('toggling a set by hand deactivates the themes (Penpot semantics)', () => {
    const { file, ids } = themedFile();
    const plan = planTokens(file, { op: 'activate-set', set: 'mode/dark' });
    expect(getTokensStatus(post(file, plan.changes))).toEqual({
      activeThemeIds: [],
      activeSetIds: [ids.sets['core'], ids.sets['mode/light'], ids.sets['mode/dark']],
    });
    expect(plan.warnings.join()).toMatch(/deactivated the active themes/);
  });

  // Penpot's `make-token-theme` fills a missing externalId with a random one:
  // sent by us, the theme we journal is the theme Penpot stores (undo works)
  it('a new theme carries its externalId, as the editor sends it', () => {
    const { file } = themedFile();
    const created = planTokens(file, {
      op: 'create-theme',
      group: 'contrast',
      name: 'High',
      sets: ['core'],
    }).changes;
    const imported = planTokens(file, {
      op: 'import-dtcg',
      json: {
        extra: { c: { $type: 'color', $value: '#000000' } },
        $themes: [
          { name: 'A', group: 'TS', selectedTokenSets: { extra: 'enabled' } },
          { name: 'B', group: 'TS', id: 'ts-b', selectedTokenSets: { extra: 'enabled' } },
        ],
      },
    }).changes;
    const ext = (changes: unknown[]) =>
      (changes as { type: string; attrs: Record<string, unknown> | null }[])
        .filter((c) => c.type === 'set-token-theme' && c.attrs)
        .map((c) => c.attrs!['externalId']);
    const [one] = ext(created);
    expect(one).toMatch(/^[0-9a-f-]{36}$/);
    const [a, b] = ext(imported);
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(b).toBe('ts-b');
    const stored = post(file, created).tokens!.themes.find((t) => t.name === 'High');
    expect(stored?.externalId).toBe(one);
  });

  it('creates, edits (re-syncing active sets) and deletes themes', () => {
    const { file, ids } = themedFile();
    const created = planTokens(file, {
      op: 'create-theme',
      group: 'brand',
      name: 'Acme',
      sets: ['core'],
    });
    const a1 = post(file, created.changes);
    expect(a1.tokens!.themes.find((t) => t.name === 'Acme')).toMatchObject({
      group: 'brand',
      sets: ['core'],
    });
    expectInvertible(file, created.changes);

    const edited = planTokens(file, {
      op: 'update-theme',
      theme: 'mode/Light',
      removeSets: ['core'],
    });
    const a2 = post(file, edited.changes);
    expect(getTokensStatus(a2)!.activeSetIds).toEqual([ids.sets['mode/light']]);
    expectInvertible(file, edited.changes);

    expect(() => planTokens(file, { op: 'create-theme', group: 'mode', name: 'Light' })).toThrow(
      /already exists/,
    );
    const del = planTokens(file, { op: 'delete-theme', theme: 'mode/Dark' });
    expect(post(file, del.changes).tokens!.themes.some((t) => t.name === 'Dark')).toBe(false);
  });
});

describe('planTokens: DTCG import', () => {
  it('imports sets, tokens and themes as granular changes, merging into the library', () => {
    const { file } = themedFile();
    const json = {
      core: {
        space: { $type: 'spacing', base: { $value: '4' }, lg: { $value: '{space.base} * 4' } },
        font: {
          body: {
            $type: 'typography',
            $value: { fontFamily: 'Inter', fontSize: '16px', lineHeight: '150%' },
          },
        },
      },
      'brand/acme': {
        color: {
          brand: { $type: 'color', $value: '#ff6600' },
          unknown: { $type: 'cubicBezier', $value: [0, 0, 1, 1] },
        },
      },
      $themes: [
        {
          name: 'Acme',
          group: 'brand',
          selectedTokenSets: { core: 'source', 'brand/acme': 'enabled', missing: 'enabled' },
        },
      ],
      $metadata: {
        tokenSetOrder: ['core', 'brand/acme'],
        activeThemes: ['brand/Acme'],
        activeSets: [],
      },
    };
    const plan = planTokens(file, { op: 'import-dtcg', json });
    expect(new Set(plan.changes.map((c) => c.type))).toEqual(
      new Set(['set-token', 'set-token-set', 'set-token-theme', 'set-tokens-status']),
    );
    const after = post(file, plan.changes);
    expect(after.tokens!.sets.map((s) => s.name)).toEqual([
      'core',
      'mode/light',
      'mode/dark',
      'brand/acme',
    ]);
    expect(after.tokens!.sets[0]!.tokens.map((t) => t.name)).toEqual([
      'space.base',
      'radius.md',
      'space.lg',
      'font.body',
    ]);
    expect(after.tokens!.sets[0]!.tokens.find((t) => t.name === 'font.body')!.value).toEqual({
      fontFamily: ['Inter'],
      fontSize: '16px',
      lineHeight: '150%',
    });
    // both theme groups active: mode/Light stays, brand/Acme is added
    const r = resolveTokens(after);
    expect(r.get('space.lg')!.resolved).toBe(16);
    expect(r.get('color.brand')!.resolved).toBe('#ff6600');
    expect(r.get('color.bg')!.resolved).toBe('#ffffff');
    expect(plan.warnings.join('\n')).toMatch(/unsupported type "cubicBezier"/);
    expect(plan.warnings.join('\n')).toMatch(/missing are not in the document/);
    expectInvertible(file, plan.changes);
  });
});

describe('planTokens: import-dtcg activate (no $metadata)', () => {
  const plain = { brand: { color: { $type: 'color', primary: { $value: '#ff0066' } } } };

  it('activate: true switches the imported set on as the set toggle does: themes off, their sets kept', () => {
    const { file, rect: r, pageId } = themedFile();
    const before = getTokensStatus(file)!;
    const plan = planTokens(file, {
      op: 'import-dtcg',
      json: plain,
      setName: 'brand',
      activate: true,
    });
    const after = post(file, plan.changes);
    const st = getTokensStatus(after)!;
    const brand = after.tokens!.sets.find((s) => s.name === 'brand')!;
    expect(st.activeThemeIds).toEqual([]);
    expect([...st.activeSetIds].sort()).toEqual([...before.activeSetIds, brand.id].sort());
    // the imported token resolves; the theme's tokens keep resolving (their sets stay on)
    const res = resolveTokens(after);
    expect(res.get('brand.color.primary')!.resolved).toBe('#ff0066');
    expect(res.get('color.bg')!.resolved).toBe('#ffffff');
    expect((objectsOf(after, pageId)[r.id] as Rec)['fills'][0].fillColor).toBe('#ffffff');
    const w = plan.warnings.join('\n');
    expect(w).toMatch(
      /activate: set\(s\) "brand" switched on by hand: as Penpot's set toggle, that turned off the active theme\(s\) "mode\/Light" \(the sets they had on stay on: "core", "mode\/light"\)/,
    );
    expect(w).not.toMatch(/not active/);
    expectInvertible(file, plan.changes);
  });

  it('activate: true without themes only adds the imported sets', () => {
    const file = makeFile();
    withTokens(file, { core: { 'space.base': ['spacing', '4'] } }, { activeSets: ['core'] });
    const plan = planTokens(file, {
      op: 'import-dtcg',
      json: plain,
      setName: 'brand',
      activate: true,
    });
    const after = post(file, plan.changes);
    const names = (ids: readonly string[]) =>
      after.tokens!.sets.filter((s) => ids.includes(s.id)).map((s) => s.name);
    expect(names(getTokensStatus(after)!.activeSetIds)).toEqual(['core', 'brand']);
    expect(plan.warnings.join('\n')).not.toMatch(/turned off/);
  });

  it('unset: the themes stay in charge and the warning says how to switch the set on', () => {
    const { file } = themedFile();
    const plan = planTokens(file, { op: 'import-dtcg', json: plain, setName: 'brand' });
    const after = post(file, plan.changes);
    expect(getTokensStatus(after)).toEqual(getTokensStatus(file));
    const w = plan.warnings.filter((x) => /inactive|not active/.test(x));
    expect(w).toEqual([
      'set(s) "brand" left inactive: the active theme(s) "mode/Light" decide which sets are on. activate: true switches them on by hand (and turns the themes off, as Penpot\'s set toggle), or add them to a theme (update-theme {theme, addSets})',
    ]);
  });

  it('activate: false writes no status', () => {
    const { file } = themedFile();
    const plan = planTokens(file, {
      op: 'import-dtcg',
      json: plain,
      setName: 'brand',
      activate: false,
    });
    expect(plan.changes.some((c) => c.type === 'set-tokens-status')).toBe(false);
  });

  it('activate: true on sets that are already on writes no status', () => {
    const { file } = themedFile();
    const once = post(
      file,
      planTokens(file, { op: 'import-dtcg', json: plain, setName: 'brand', activate: true })
        .changes,
    );
    const again = planTokens(once, {
      op: 'import-dtcg',
      json: plain,
      setName: 'brand',
      activate: true,
    });
    expect(again.changes).toEqual([]);
  });
});

describe('planTokens: import-dtcg is idempotent and warns once per inactive set', () => {
  const doc = () => ({
    core: { space: { $type: 'spacing', xl: { $value: '32' } } },
    'brand/acme': {
      color: {
        $type: 'color',
        a: { $value: '#ff0000' },
        b: { $value: '#00ff00' },
        c: { $value: '#0000ff' },
      },
    },
    'brand/off': { size: { $type: 'sizing', s: { $value: '4' }, m: { $value: '8' } } },
    $themes: [
      {
        name: 'Acme',
        group: 'brand',
        selectedTokenSets: { core: 'enabled', 'brand/acme': 'enabled' },
      },
    ],
    $metadata: {
      tokenSetOrder: ['core', 'brand/acme', 'brand/off'],
      activeThemes: ['brand/Acme'],
      activeSets: [],
    },
  });

  it('a set activated by a theme of the same import gets no warning; an inactive one gets one', () => {
    const { file } = themedFile();
    const plan = planTokens(file, { op: 'import-dtcg', json: doc() });
    const inactive = plan.warnings.filter((w) => /not active/.test(w));
    expect(inactive).toHaveLength(1);
    expect(inactive[0]).toMatch(/set "brand\/off" is not active: its 2 new token/);
  });

  it('a set of an inactive theme is said to resolve with that theme, not flagged as a mistake', () => {
    const { file } = themedFile();
    const plan = planTokens(file, [
      {
        op: 'create-set',
        name: 'mode/dim',
        tokens: [{ name: 'color.bg', type: 'color', value: '#000000' }],
      },
      { op: 'create-theme', group: 'Mode', name: 'Dim', sets: ['mode/dim'] },
    ]);
    const w = plan.warnings.join('\n');
    expect(w).toMatch(
      /set "mode\/dim" belongs to theme "Mode\/Dim", not active now: its tokens resolve when that theme is activated/,
    );
    expect(w).not.toMatch(/will not resolve/);
  });

  it('importing the same document again writes nothing', () => {
    const { file } = themedFile();
    const once = post(file, planTokens(file, { op: 'import-dtcg', json: doc() }).changes);
    const again = planTokens(once, { op: 'import-dtcg', json: doc() });
    expect(again.changes).toEqual([]);
    // an update-theme that changes nothing (sets in another order) is a no-op too
    const t = once.tokens!.themes.find((x) => x.name === 'Acme')!;
    const same = planTokens(once, {
      op: 'update-theme',
      theme: t.id,
      sets: [...t.sets].reverse(),
    });
    expect(same.changes).toEqual([]);
  });
});

describe('composition', () => {
  it('many ops in one plan see each other', () => {
    const file = makeFile();
    const plan = planTokens(file, [
      { op: 'create-set', name: 'base' },
      { op: 'create-token', set: 'base', name: 'c.a', type: 'color', value: '#111111' },
      { op: 'create-token', set: 'base', name: 'c.b', type: 'color', value: '{c.a}' },
      { op: 'create-set', name: 'alt' },
      { op: 'create-token', set: 'alt', name: 'c.a', type: 'color', value: '#222222' },
      { op: 'create-theme', name: 'Alt', sets: ['base', 'alt'], active: true },
    ]);
    const after = post(file, plan.changes);
    expect(resolveTokens(after).get('c.b')!.resolved).toBe('#222222');
    expectInvertible(file, plan.changes);
  });
});

describe('planTokens: no-op detection', () => {
  it('an update-token to the value it has writes nothing and says so', () => {
    const { file } = themedFile();
    const plan = planTokens(file, {
      op: 'update-token',
      set: 'mode/light',
      name: 'color.bg',
      value: '#ffffff',
    });
    expect(plan.changes).toEqual([]);
    expect(plan.warnings.join('\n')).toMatch(/nothing to change/);
  });

  it('an unchanged op in a batch is dropped and named; the others are written', () => {
    const { file } = themedFile();
    const plan = planTokens(
      file,
      [
        { op: 'update-token', set: 'mode/light', name: 'color.bg', value: '#ffffff' },
        { op: 'update-token', set: 'mode/light', name: 'color.bg', value: '#fafafa' },
      ],
      { firstOpIndex: 0 },
    );
    expect(plan.noopOps?.map((n) => n.index)).toEqual([0]);
    expect(plan.changes.filter((c) => c.type === 'set-token')).toHaveLength(1);
  });

  it('switching themes changes the status: not a no-op, even in a batch', () => {
    const { file } = themedFile();
    const plan = planTokens(
      file,
      [
        { op: 'deactivate-theme', theme: 'mode/Light' },
        { op: 'activate-theme', theme: 'mode/Dark' },
      ],
      { firstOpIndex: 0 },
    );
    expect(plan.noopOps ?? []).toEqual([]);
    expect(plan.warnings.join('\n')).not.toMatch(/nothing to change/);
  });

  it('activating the active theme is a no-op', () => {
    const { file } = themedFile();
    const plan = planTokens(file, { op: 'activate-theme', theme: 'mode/Light' });
    expect(plan.changes).toEqual([]);
    expect(plan.warnings.join('\n')).toMatch(/nothing to change/);
  });
});

describe('unknown token names', () => {
  it('suggest close names', () => {
    const { file, rect: r, pageId } = themedFile();
    expect(() => planApplyToken(file, { pageId, shapeIds: [r.id], token: 'color.gb' })).toThrow(
      /does not exist in any set; did you mean "color.bg"/,
    );
    expect(() => planTokens(file, { op: 'delete-token', name: 'space.bse' })).toThrow(
      /token "space.bse" not found; did you mean "space.base"/,
    );
  });
});

void (null as unknown as Uuid);
