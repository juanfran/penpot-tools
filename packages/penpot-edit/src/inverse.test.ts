import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from './apply/index.ts';
import { invertChangesWithReport } from './inverse.ts';
import {
  frame,
  group,
  makeFile,
  objectsOf,
  rect,
  ROOT_ID,
  seed,
  uuid,
} from './testing/fixtures.ts';
import type { ReplicaFile, Uuid } from './types.ts';
import { HIDDEN_THEME_ID } from './apply/tokens.ts';

const ch = (c: unknown) => c as Change;

/** Equality modulo JSON nulls on shapes (Penpot treats nil and absent alike) and false flips. */
export function normalize(f: ReplicaFile): unknown {
  const c = structuredClone(f) as unknown as Record<string, any>;
  // flipX/flipY false ≡ absent: reg-objects writes `false` on groups that had none.
  const strip = (o: Record<string, unknown>) => {
    for (const k of Object.keys(o)) {
      if (o[k] === null || o[k] === undefined) delete o[k];
      else if ((k === 'flipX' || k === 'flipY') && o[k] === false) delete o[k];
    }
    return o;
  };
  for (const page of Object.values(c['data'].pagesIndex) as any[]) {
    for (const s of Object.values(page.objects) as any[]) strip(s);
  }
  for (const comp of Object.values(c['data'].components ?? {}) as any[]) {
    for (const s of Object.values(comp.objects ?? {}) as any[]) strip(s);
  }
  if (c['tokens']) for (const t of c['tokens'].themes) t.sets = [...t.sets].sort();
  return c;
}

function base() {
  const f = makeFile();
  const p = f.pageId;
  const board = frame({ name: 'Board', x: 0, y: 0, width: 400, height: 300 });
  const g = group({
    name: 'G',
    parentId: board.id,
    frameId: board.id,
    x: 10,
    y: 10,
    width: 60,
    height: 60,
  });
  const r1 = rect({
    name: 'r1',
    parentId: g.id,
    frameId: board.id,
    x: 10,
    y: 10,
    width: 20,
    height: 20,
  });
  const r2 = rect({
    name: 'r2',
    parentId: g.id,
    frameId: board.id,
    x: 50,
    y: 50,
    width: 20,
    height: 20,
  });
  const r3 = rect({ name: 'r3', parentId: board.id, frameId: board.id });
  const inner = frame({ name: 'Inner', parentId: board.id, frameId: board.id });
  const r4 = rect({ name: 'r4', parentId: inner.id, frameId: inner.id });
  const loose = rect({ name: 'loose', x: 600 });
  const copy = frame({
    name: 'Copy',
    x: 800,
    shapeRef: uuid(),
    componentId: uuid(),
    componentRoot: true,
    remoteSynced: true,
  });
  const copyKid = rect({
    name: 'kid',
    parentId: copy.id,
    frameId: copy.id,
    shapeRef: uuid(),
    touched: ['name-group'],
  });
  seed(f, p, [board, g, r1, r2, r3, inner, r4, loose, copy, copyKid]);

  const p2 = uuid();
  applyChanges(f, [
    ch({ type: 'add-page', id: p2, name: 'Second' }),
    ch({ type: 'add-color', color: { id: uuid(), name: 'red', color: '#ff0000', opacity: 1 } }),
    ch({
      type: 'add-typography',
      typography: { id: uuid(), name: 'H1', fontId: 'x', fontSize: '24' },
    }),
  ]);
  const main = frame({ name: 'Main', x: 1000, mainInstance: true, componentRoot: true });
  const mainKid = rect({ name: 'mk', parentId: main.id, frameId: main.id });
  seed(f, p, [main, mainKid]);
  const compId = uuid();
  const deletedComp = uuid();
  applyChanges(f, [
    ch({
      type: 'add-component',
      id: compId,
      name: 'Btn',
      path: 'ui',
      mainInstanceId: main.id,
      mainInstancePage: p,
      variantId: uuid(),
      variantProperties: [{ name: 'State', value: 'On' }],
    }),
    ch({
      type: 'add-component',
      id: deletedComp,
      name: 'Old',
      path: '',
      mainInstanceId: mainKid.id,
      mainInstancePage: p,
    }),
    ch({ type: 'del-component', id: deletedComp }),
  ]);

  const sets = { light: uuid(), dark: uuid(), core: uuid() };
  const toks = { a: uuid(), b: uuid(), c: uuid() };
  const themes = { light: uuid(), dark: uuid() };
  applyChanges(f, [
    ch({ type: 'set-token-set', id: sets.light, attrs: { id: sets.light, name: 'Brand/Light' } }),
    ch({ type: 'set-token-set', id: sets.dark, attrs: { id: sets.dark, name: 'Brand/Dark' } }),
    ch({ type: 'set-token-set', id: sets.core, attrs: { id: sets.core, name: 'Core' } }),
    ch({
      type: 'set-token',
      setId: sets.core,
      tokenId: toks.a,
      attrs: { id: toks.a, name: 'space.s', type: 'spacing', value: '4' },
    }),
    ch({
      type: 'set-token',
      setId: sets.core,
      tokenId: toks.b,
      attrs: { id: toks.b, name: 'space.m', type: 'spacing', value: '8' },
    }),
    ch({
      type: 'set-token',
      setId: sets.core,
      tokenId: toks.c,
      attrs: { id: toks.c, name: 'space.l', type: 'spacing', value: '16' },
    }),
    ch({
      type: 'set-token-theme',
      id: themes.light,
      attrs: {
        id: themes.light,
        name: 'Light',
        group: 'Mode',
        sets: ['Brand/Light', 'Core'],
        externalId: 'x1',
      },
    }),
    ch({
      type: 'set-token-theme',
      id: themes.dark,
      attrs: {
        id: themes.dark,
        name: 'Dark',
        group: 'Mode',
        sets: ['Brand/Dark', 'Core'],
        externalId: 'x2',
      },
    }),
    ch({ type: 'set-tokens-status', themeIds: [themes.light], setIds: [sets.light, sets.core] }),
  ]);
  return {
    f,
    p,
    p2,
    board,
    g,
    r1,
    r2,
    r3,
    inner,
    r4,
    loose,
    copy,
    copyKid,
    main,
    mainKid,
    compId,
    deletedComp,
    sets,
    toks,
    themes,
  };
}

type Ctx = ReturnType<typeof base>;

function roundTrip(ctx: Ctx, changes: Change[]) {
  const original = structuredClone(ctx.f);
  const { inverse, inexact } = invertChangesWithReport(ctx.f, changes);
  const work = structuredClone(ctx.f);
  applyChanges(work, changes);
  const afterForward = structuredClone(work);
  applyChanges(work, inverse);
  return { original, work, afterForward, inverse, inexact };
}

const cases: Array<[string, (c: Ctx) => Change[], { inexact?: boolean }?]> = [
  [
    'add-obj nested + into copy',
    (c) => {
      const b = frame({ name: 'New' });
      const k = rect({ parentId: b.id, frameId: b.id });
      const intoCopy = rect({ parentId: c.copy.id, frameId: c.copy.id });
      return [
        ch({
          type: 'add-obj',
          pageId: c.p,
          id: b.id,
          obj: b,
          frameId: ROOT_ID,
          parentId: ROOT_ID,
          index: 1,
        }),
        ch({ type: 'add-obj', pageId: c.p, id: k.id, obj: k, frameId: b.id, parentId: b.id }),
        ch({
          type: 'add-obj',
          pageId: c.p,
          id: intoCopy.id,
          obj: intoCopy,
          frameId: c.copy.id,
          parentId: c.copy.id,
        }),
      ];
    },
  ],
  [
    'add-obj over an existing id',
    (c) => [
      ch({
        type: 'add-obj',
        pageId: c.p,
        id: c.g.id,
        obj: { ...rect({ name: 'replaced' }), id: c.g.id },
        frameId: ROOT_ID,
        parentId: ROOT_ID,
      }),
    ],
  ],
  ['del-obj subtree', (c) => [ch({ type: 'del-obj', pageId: c.p, id: c.board.id })]],
  [
    'del-obj inside copy drops remoteSynced',
    (c) => [ch({ type: 'del-obj', pageId: c.p, id: c.copyKid.id })],
  ],
  [
    'mod-obj with touched on copy',
    (c) => [
      ch({
        type: 'mod-obj',
        pageId: c.p,
        id: c.copyKid.id,
        operations: [
          { type: 'set', attr: 'fills', val: [{ fillColor: '#000000', fillOpacity: 1 }] },
          { type: 'set', attr: 'blocked', val: true },
          { type: 'set', attr: 'name', val: 'x' },
          { type: 'set', attr: 'name', val: 'y' },
        ],
      }),
      ch({
        type: 'mod-obj',
        pageId: c.p,
        id: c.copy.id,
        operations: [{ type: 'set', attr: 'opacity', val: 0.2 }],
      }),
    ],
  ],
  [
    'mod-obj set-touched / remote-synced / removals',
    (c) => [
      ch({
        type: 'mod-obj',
        pageId: c.p,
        id: c.copy.id,
        operations: [
          { type: 'set-touched', touched: ['geometry-group'] },
          { type: 'set-remote-synced', remoteSynced: false },
        ],
      }),
      ch({
        type: 'mod-obj',
        pageId: c.p,
        id: c.r1.id,
        operations: [
          { type: 'set', attr: 'fills', val: null },
          { type: 'set', attr: 'proportionLock', val: null },
        ],
      }),
    ],
  ],
  [
    'mov-objects across parents and frames',
    (c) => [
      ch({
        type: 'mov-objects',
        pageId: c.p,
        parentId: c.inner.id,
        shapes: [c.r1.id, c.g.id === c.r1.id ? c.r2.id : c.r3.id],
        index: 0,
      }),
      ch({ type: 'mov-objects', pageId: c.p, parentId: ROOT_ID, shapes: [c.r4.id, c.g.id] }),
    ],
  ],
  [
    'mov-objects within the same parent',
    (c) => [
      ch({ type: 'mov-objects', pageId: c.p, parentId: c.board.id, shapes: [c.g.id], index: 3 }),
      ch({ type: 'mov-objects', pageId: c.p, parentId: ROOT_ID, shapes: [c.loose.id], index: 0 }),
    ],
  ],
  [
    'mov-objects parent and child together',
    (c) => [
      ch({
        type: 'mov-objects',
        pageId: c.p,
        parentId: ROOT_ID,
        shapes: [c.inner.id, c.r2.id],
        afterShape: c.loose.id,
      }),
    ],
  ],
  [
    'mov-objects into a copy with allowAlteringCopies',
    (c) => [
      ch({
        type: 'mov-objects',
        pageId: c.p,
        parentId: c.copy.id,
        shapes: [c.loose.id],
        allowAlteringCopies: true,
      }),
    ],
  ],
  [
    'invalid mov-objects is a no-op',
    (c) => [ch({ type: 'mov-objects', pageId: c.p, parentId: c.r1.id, shapes: [c.board.id] })],
  ],
  [
    'reorder-children',
    (c) => [
      ch({
        type: 'reorder-children',
        pageId: c.p,
        parentId: c.board.id,
        shapes: [c.inner.id, c.r3.id, c.g.id],
      }),
    ],
  ],
  [
    'reg-objects after moving a child',
    (c) => [
      ch({
        type: 'mod-obj',
        pageId: c.p,
        id: c.r2.id,
        operations: [
          { type: 'set', attr: 'x', val: 300 },
          {
            type: 'set',
            attr: 'points',
            val: [
              { x: 300, y: 50 },
              { x: 320, y: 50 },
              { x: 320, y: 70 },
              { x: 300, y: 70 },
            ],
          },
        ],
      }),
      ch({ type: 'reg-objects', pageId: c.p, shapes: [c.r2.id] }),
    ],
  ],
  [
    'pages add / mod / mov / del',
    (c) => {
      const p3 = uuid();
      return [
        ch({ type: 'add-page', id: p3, name: 'Third' }),
        ch({ type: 'mod-page', id: c.p, name: 'Renamed', background: '#101010' }),
        ch({ type: 'mov-page', id: p3, index: 0 }),
        ch({ type: 'mov-page', id: c.p, index: 3 }),
        ch({ type: 'del-page', id: c.p2 }),
      ];
    },
  ],
  ['del-page of a page with shapes', (c) => [ch({ type: 'del-page', id: c.p })]],
  [
    'colors and typographies',
    (c) => {
      const colorId = Object.keys(c.f.data.colors!)[0]!;
      const typoId = Object.keys(c.f.data.typographies!)[0]!;
      return [
        ch({
          type: 'mod-color',
          color: { id: colorId, name: 'Red2', color: '#ee0000', opacity: 1, path: 'p' },
        }),
        ch({
          type: 'add-color',
          color: { id: uuid(), name: 'blue', color: '#0000ff', opacity: 1 },
        }),
        ch({
          type: 'mod-typography',
          typography: { id: typoId, name: 'H1', fontSize: '30', path: 'x' },
        }),
        ch({
          type: 'add-typography',
          typography: { id: uuid(), name: 'H2', fontId: 'y', fontSize: '20' },
        }),
      ];
    },
  ],
  [
    'del color / typography',
    (c) => [
      ch({ type: 'del-color', id: Object.keys(c.f.data.colors!)[0]! }),
      ch({ type: 'del-typography', id: Object.keys(c.f.data.typographies!)[0]! }),
    ],
  ],
  [
    'components add / mod / del / restore',
    (c) => {
      const nc = uuid();
      return [
        ch({
          type: 'add-component',
          id: nc,
          name: 'N',
          path: '',
          mainInstanceId: c.r3.id,
          mainInstancePage: c.p,
        }),
        ch({ type: 'mod-component', id: c.compId, name: 'Button' }),
        ch({ type: 'del-component', id: c.compId }),
        ch({ type: 'restore-component', id: c.deletedComp, pageId: c.p }),
      ];
    },
  ],
  [
    'tokens: add/update/rename/delete token',
    (c) => {
      const t = uuid();
      return [
        ch({
          type: 'set-token',
          setId: c.sets.core,
          tokenId: t,
          attrs: { id: t, name: 'space.xl', type: 'spacing', value: '32' },
        }),
        ch({
          type: 'set-token',
          setId: c.sets.core,
          tokenId: c.toks.a,
          attrs: { name: 'space.xs', value: '2' },
        }),
        ch({ type: 'set-token', setId: c.sets.core, tokenId: c.toks.b, attrs: null }),
      ];
    },
  ],
  [
    'tokens: rename set (themes follow), add set, delete set',
    (c) => {
      const s = uuid();
      return [
        ch({
          type: 'set-token-set',
          id: c.sets.light,
          attrs: { id: c.sets.light, name: 'Brand/Day', tokens: {} },
        }),
        ch({ type: 'set-token-set', id: s, attrs: { id: s, name: 'Brand/Extra' } }),
        ch({ type: 'set-token-set', id: c.sets.core, attrs: null }),
      ];
    },
  ],
  [
    'tokens: delete a non-last set (order restored with move-token-set)',
    (c) => [ch({ type: 'set-token-set', id: c.sets.light, attrs: null })],
  ],
  [
    'tokens: themes and status',
    (c) => {
      const t = uuid();
      return [
        ch({
          type: 'set-token-theme',
          id: t,
          attrs: { id: t, name: 'HC', group: 'Mode', sets: ['Core'], externalId: 'x3' },
        }),
        ch({
          type: 'set-token-theme',
          id: c.themes.light,
          attrs: { id: c.themes.light, name: 'Day', group: 'Mode', sets: ['Core'] },
        }),
        ch({ type: 'set-tokens-status', themeIds: [t], setIds: [] }),
        ch({ type: 'set-token-theme', id: t, attrs: null }),
      ];
    },
  ],
  [
    'tokens: delete last theme of its group',
    (c) => [ch({ type: 'set-token-theme', id: c.themes.dark, attrs: null })],
  ],
  [
    'tokens: delete a non-last theme (position not restorable)',
    (c) => [ch({ type: 'set-token-theme', id: c.themes.light, attrs: null })],
    { inexact: true },
  ],
  [
    'mixed batch',
    (c) => {
      const b = frame({ name: 'B2' });
      return [
        ch({ type: 'add-obj', pageId: c.p, id: b.id, obj: b, frameId: ROOT_ID }),
        ch({ type: 'mov-objects', pageId: c.p, parentId: b.id, shapes: [c.loose.id, c.r3.id] }),
        ch({
          type: 'mod-obj',
          pageId: c.p,
          id: c.loose.id,
          operations: [{ type: 'set', attr: 'name', val: 'moved' }],
        }),
        ch({ type: 'del-obj', pageId: c.p, id: c.g.id }),
        ch({ type: 'reorder-children', pageId: c.p, parentId: ROOT_ID, shapes: [b.id] }),
        ch({ type: 'del-obj', pageId: c.p, id: b.id }),
      ];
    },
  ],
];

describe('invertChanges: apply(changes) then apply(inverse) restores the file', () => {
  for (const [name, build, opts] of cases) {
    it(name, () => {
      const ctx = base();
      const changes = build(ctx);
      const { original, work, afterForward, inexact } = roundTrip(ctx, changes);
      expect(normalize(afterForward)).not.toEqual(
        name === 'invalid mov-objects is a no-op' ? {} : normalize(original),
      );
      if (opts?.inexact) {
        expect(inexact.length).toBeGreaterThan(0);
      } else {
        expect(inexact).toEqual([]);
        expect(normalize(work)).toEqual(normalize(original));
      }
    });
  }
});

// Deterministic pseudo-random sequences of shape edits.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('invertChanges: random shape edit sequences', () => {
  it('restores the file for 150 random sequences', () => {
    for (let seedN = 1; seedN <= 150; seedN++) {
      const ctx = base();
      const r = rng(seedN);
      const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
      const scratch = structuredClone(ctx.f);
      const changes: Change[] = [];
      for (let i = 0; i < 6; i++) {
        const objs = objectsOf(scratch, ctx.p);
        const ids = Object.keys(objs).filter((id) => id !== ROOT_ID) as Uuid[];
        const containers = Object.keys(objs).filter(
          (id) => objs[id]!['type'] === 'frame' || objs[id]!['type'] === 'group',
        ) as Uuid[];
        if (ids.length === 0) break;
        let c: Change;
        switch (Math.floor(r() * 6)) {
          case 0: {
            const parent = pick(containers);
            const s = rect({ parentId: parent });
            const frameId =
              objs[parent]!['type'] === 'frame' ? parent : (objs[parent]!['frameId'] as Uuid);
            c = ch({
              type: 'add-obj',
              pageId: ctx.p,
              id: s.id,
              obj: s,
              parentId: parent,
              frameId,
              index: r() < 0.5 ? Math.floor(r() * 4) : undefined,
            });
            break;
          }
          case 1:
            c = ch({ type: 'del-obj', pageId: ctx.p, id: pick(ids) });
            break;
          case 2:
            c = ch({
              type: 'mod-obj',
              pageId: ctx.p,
              id: pick(ids),
              operations: [
                {
                  type: 'set',
                  attr: pick(['name', 'opacity', 'fills', 'hidden']),
                  val: pick([null, 'v', 0.3, true, [{ fillColor: '#123456', fillOpacity: 1 }]]),
                },
              ],
            });
            break;
          case 3:
            c = ch({
              type: 'mov-objects',
              pageId: ctx.p,
              parentId: pick(containers),
              shapes: [pick(ids), pick(ids)].filter((x, j, a) => a.indexOf(x) === j),
              index: r() < 0.5 ? Math.floor(r() * 5) : undefined,
              allowAlteringCopies: r() < 0.3,
            });
            break;
          case 4: {
            const parent = pick(containers);
            const kids = [...((objs[parent]!['shapes'] as Uuid[]) ?? [])].sort(() => r() - 0.5);
            c = ch({
              type: 'reorder-children',
              pageId: ctx.p,
              parentId: parent,
              shapes: kids,
              allowAlteringCopies: true,
            });
            break;
          }
          default:
            c = ch({ type: 'reg-objects', pageId: ctx.p, shapes: [pick(ids)] });
        }
        applyChanges(scratch, [c]);
        changes.push(c);
      }
      const { original, work, inexact } = roundTrip(ctx, changes);
      expect(inexact, `seed ${seedN}`).toEqual([]);
      expect(normalize(work), `seed ${seedN}`).toEqual(normalize(original));
    }
  });
});

it('hidden theme exists in the base fixture', () => {
  expect(base().f.tokens!.themes.some((t) => t.id === HIDDEN_THEME_ID)).toBe(true);
});
