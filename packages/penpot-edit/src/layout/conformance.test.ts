/**
 * Live conformance of the layout engine against the Penpot editor.
 *
 * Two files with the same shapes and ids: O (ours) and T (theirs).
 *
 * 1. Solver parity from a stale state: every case is written with its
 *    children at wrong positions. T is laid out by the editor
 *    (`:layout/update` on the case boards); O's state is laid out in memory
 *    by `reflowBoards`. Every shape must match within 0.01 px. (Cases with
 *    nested layouts are reported but not asserted here: from a stale state
 *    the editor lays a parent out only once, so it can leave a nested hug
 *    inconsistent.)
 * 2. Edits: both files are first laid out by the editor (same start). Then
 *    each case's edit is done in T with the editor's own events and in O
 *    with our planners through `executeWrite` (layout pass on, text measurer
 *    from penpot-text), and every shape of the case is compared.
 *
 * The engine lays out as the oracle's editor does: `PENPOT_ORACLE_RENDERER`
 * `wasm` (default) → the WASM rules, `svg` → the CLJS ones, `profile` →
 * whatever the token's profile picks (`PenpotClient.editorRenderer`).
 *
 * `pnpm test:conformance --only layout`.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { measureTexts } from '@penpot-tools/penpot-text';
import type { Change } from '@penpot-tools/penpot-model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PenpotClient } from '../client/index.ts';
import {
  planCombineAsVariants,
  planCreateComponent,
  planInstantiate,
  planOverride,
} from '../components/index.ts';
import { trackFiles } from '../components/conformance/cleanup.ts';
import { oracleRenderer, PenpotOracle } from '../components/conformance/oracle.ts';
import { executeWrite } from '../execute.ts';
import { planEdit } from '../ops/index.ts';
import type { EditOp } from '../ops/index.ts';
import { ReplicaStore } from '../replica.ts';
import { conformanceEnv, frontendInfo, resolveTeamId } from '../testing/conformance-env.ts';
import { frame, group, rect } from '../testing/fixtures.ts';
import { inRange, knownDiffs, suiteLeftTestsOut } from '../testing/known-diffs.ts';
import {
  multiply,
  rotate,
  scale,
  transformShape,
  type StoredGeometry,
} from '@penpot-tools/penpot-geom';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../types.ts';
import type { EditorRenderer } from '../client/editor-renderer.ts';
import { reflowBoards } from './engine.ts';
import type { TextMeasurer } from './reflow.ts';

const CONF = conformanceEnv();
const enabled = CONF.enabled;
const FRONT = enabled ? await frontendInfo(CONF.baseUrl) : null;
const devBuild = !!FRONT?.devBuild;
// Cases where the instance's editor is known to differ (strict: testing/known-diffs.ts).
const known = knownDiffs({
  suite: 'layout',
  version: FRONT?.version,
  renderer: oracleRenderer(),
  out: process.env['PENPOT_KNOWN_DIFFS_OUT'],
});

type Rec = Record<string, unknown>;
type Objects = Record<string, Rec>;

const u = (x: string) => `P.uuid('${x}')`;
const SH = `P.ns('app.main.data.workspace.shapes')`;
const TR = `P.ns('app.main.data.workspace.transforms')`;
const SL = `P.ns('app.main.data.workspace.shape_layout')`;
const SEL = `P.ns('app.main.data.workspace.selection')`;
const clj = (o: unknown) => `P.c.js__GT_clj(${JSON.stringify(o)}, P.kw('keywordize-keys'), true)`;
/** cljs map with keyword values for the given keys. */
const kwmap = (o: Record<string, unknown>, kwVals: string[] = []) =>
  `(() => { let m = ${clj(o)}; ${kwVals
    .map((k) => `m = P.c.assoc(m, P.kw('${k}'), P.kw(${JSON.stringify(o[k])}));`)
    .join(' ')} return m; })()`;
const layoutUpdate = (ids: string[]) =>
  `globalThis.potok.v2.core.data_event(P.kw('layout/update'), P.map({ids: P.c.vector(${ids.map(u).join(', ')})}))`;

function content(text: string, fontSize = '14') {
  return {
    type: 'root',
    children: [
      {
        type: 'paragraph-set',
        children: [
          {
            type: 'paragraph',
            children: [
              {
                text,
                fontId: 'sourcesanspro',
                fontFamily: 'sourcesanspro',
                fontVariantId: 'regular',
                fontSize,
                fontWeight: '400',
                fontStyle: 'normal',
                fills: [{ fillColor: '#000000', fillOpacity: 1 }],
              },
            ],
          },
        ],
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// case builders

interface Built {
  shapes: Shape[];
  ids: Record<string, Uuid>;
  /** Root board of the case (compared subtree). */
  root: Uuid;
  /** Boards the stale-state parity lays out. */
  boards: Uuid[];
  nested?: boolean;
}

type Side = 'O' | 'T';
interface SetupIo {
  write<P extends WritePlan>(build: (f: ReplicaFile) => P): Promise<P>;
}
type Extra = Record<string, Uuid>;

interface Edit {
  ours: (f: ReplicaFile, page: Uuid, b: Built, x: Extra) => WritePlan | Promise<WritePlan>;
  /** Editor events on T (after `theirs`, if any). */
  editor: (b: Built, x: Extra) => string[];
  /**
   * For planner ops without a one-to-one editor event: the same planner on T
   * with the layout pass off; the editor then lays it out (`editor` events).
   */
  theirs?: (f: ReplicaFile, page: Uuid, b: Built, x: Extra) => WritePlan | Promise<WritePlan>;
}

interface Case {
  /** Penpot versions it runs on (`inRange`); unset = all. */
  penpot?: string;
  name: string;
  build: (x: number, y: number) => Built;
  /** Planner setup on each side before the baseline (components…); returns extra ids. */
  setup?: (io: SetupIo, page: Uuid, b: Built) => Promise<Extra>;
  edit?: Edit;
}

const id = () => randomUUID() as Uuid;

function board(
  name: string,
  x: number,
  y: number,
  w: number,
  h: number,
  o: Rec,
  parent?: Uuid,
): Shape {
  if (o['layout'] === null) {
    const { layout: _l, ...rest } = o;
    return frame({
      id: id(),
      name,
      x,
      y,
      width: w,
      height: h,
      ...(parent ? { parentId: parent, frameId: parent } : {}),
      ...rest,
    });
  }
  return frame({
    id: id(),
    name,
    x,
    y,
    width: w,
    height: h,
    layout: 'flex',
    layoutFlexDir: 'row',
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutGapType: 'multiple',
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutPaddingType: 'multiple',
    layoutWrapType: 'nowrap',
    layoutJustifyContent: 'start',
    layoutAlignItems: 'start',
    layoutAlignContent: 'start',
    ...(parent ? { parentId: parent, frameId: parent } : {}),
    ...o,
  });
}

const grid = (name: string, x: number, y: number, w: number, h: number, o: Rec, parent?: Uuid) =>
  board(
    name,
    x,
    y,
    w,
    h,
    { layout: 'grid', layoutGridDir: 'row', layoutJustifyItems: 'start', ...o },
    parent,
  );

function kid(name: string, parent: Shape, w: number, h: number, o: Rec = {}): Shape {
  // stale position: everything at the parent's origin + 3
  const x = Number(parent['x' as never]) + 3;
  const y = Number(parent['y' as never]) + 3;
  return rect({
    id: id(),
    name,
    x,
    y,
    width: w,
    height: h,
    parentId: parent.id,
    frameId: parent.id,
    ...o,
  });
}

function textKid(
  name: string,
  parent: Shape,
  w: number,
  h: number,
  text: string,
  o: Rec = {},
): Shape {
  const t: Rec = {
    ...kid(name, parent, w, h),
    type: 'text',
    growType: 'auto-width',
    content: content(text),
    ...o,
  };
  for (const k of ['r1', 'r2', 'r3', 'r4', 'proportion', 'proportionLock']) delete t[k];
  return t as unknown as Shape;
}

/** Wire children into their parent (in `shapes` order = given order) and collect ids. */
function built(root: Shape, list: Shape[], extra: Partial<Built> = {}): Built {
  const all = [root, ...list];
  const byId = new Map(all.map((s) => [s.id, s]));
  for (const s of list) {
    const p = byId.get(s.parentId);
    if (p)
      (p as unknown as Rec)['shapes'] = [
        ...(((p as unknown as Rec)['shapes'] as Uuid[]) ?? []),
        s.id,
      ];
  }
  const ids: Record<string, Uuid> = {};
  for (const s of all) ids[String(s.name)] = s.id;
  const boards = all.filter((s) => (s as unknown as Rec)['layout']).map((s) => s.id);
  return { shapes: all, ids, root: root.id, boards, ...extra };
}

const JUSTIFY = ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'];
const ALIGN = ['start', 'center', 'end', 'stretch'];
const CONTENT = [
  'start',
  'center',
  'end',
  'space-between',
  'space-around',
  'space-evenly',
  'stretch',
];

const resize =
  (name: string, w?: number, h?: number): Edit['ours'] =>
  (f, page, b) =>
    planEdit(f, {
      pageId: page,
      ops: [
        {
          op: 'resize',
          ids: [b.ids[name]!],
          ...(w ? { width: w } : {}),
          ...(h ? { height: h } : {}),
        } as EditOp,
      ],
    });
const resizeEd = (name: string, w?: number, h?: number) => (b: Built) => [
  ...(w ? [`${TR}.update_dimensions(P.c.vector(${u(b.ids[name]!)}), P.kw('width'), ${w})`] : []),
  ...(h ? [`${TR}.update_dimensions(P.c.vector(${u(b.ids[name]!)}), P.kw('height'), ${h})`] : []),
];
const layoutEd = (name: string, props: Rec) => (b: Built) => [
  `${SL}.update_layout(P.c.vector(${u(b.ids[name]!)}), ${clj(props)})`,
];
const setProps =
  (name: string, props: Rec): Edit['ours'] =>
  (f, page, b) =>
    planEdit(f, { pageId: page, ops: [{ op: 'set', ids: [b.ids[name]!], props } as EditOp] });

function flexCase(
  name: string,
  dir: 'row' | 'column',
  o: Rec,
  edit: 'gap' | 'padding' | 'resize-child' | 'resize-board',
): Case {
  return {
    name,
    build: (x, y) => {
      const r = board('B', x, y, dir === 'row' ? 360 : 140, dir === 'row' ? 140 : 360, {
        layoutFlexDir: dir,
        layoutGap: { rowGap: 8, columnGap: 8 },
        layoutPadding: { p1: 5, p2: 15, p3: 25, p4: 35 },
        layoutAlignItems: 'center',
        ...o,
      });
      return built(r, [kid('a', r, 40, 30), kid('b', r, 60, 50), kid('c', r, 30, 20)]);
    },
    edit:
      edit === 'gap'
        ? {
            ours: setProps('B', { layoutGap: { rowGap: 12, columnGap: 12 } }),
            editor: layoutEd('B', { 'layout-gap': { 'row-gap': 12, 'column-gap': 12 } }),
          }
        : edit === 'padding'
          ? {
              ours: setProps('B', { layoutPadding: { p1: 10, p2: 4, p3: 2, p4: 20 } }),
              editor: layoutEd('B', { 'layout-padding': { p1: 10, p2: 4, p3: 2, p4: 20 } }),
            }
          : edit === 'resize-child'
            ? {
                ours: resize('b', dir === 'row' ? 90 : undefined, dir === 'row' ? undefined : 90),
                editor: resizeEd(
                  'b',
                  dir === 'row' ? 90 : undefined,
                  dir === 'row' ? undefined : 90,
                ),
              }
            : {
                ours: resize('B', dir === 'row' ? 300 : undefined, dir === 'row' ? undefined : 300),
                editor: resizeEd(
                  'B',
                  dir === 'row' ? 300 : undefined,
                  dir === 'row' ? undefined : 300,
                ),
              },
  };
}

function wrapCase(name: string, dir: 'row' | 'column', content0: string): Case {
  return {
    name,
    build: (x, y) => {
      const r = board('B', x, y, dir === 'row' ? 200 : 180, dir === 'row' ? 180 : 200, {
        layoutFlexDir: dir,
        layoutWrapType: 'wrap',
        layoutGap: { rowGap: 6, columnGap: 10 },
        layoutPadding: { p1: 4, p2: 6, p3: 8, p4: 10 },
        layoutAlignContent: content0,
        layoutJustifyContent: 'start',
        layoutAlignItems: 'start',
      });
      return built(
        r,
        [40, 70, 50, 60, 30].map((w, i) =>
          kid(`k${i}`, r, dir === 'row' ? w : 30, dir === 'row' ? 30 : w),
        ),
      );
    },
    edit: {
      ours: resize('B', dir === 'row' ? 150 : undefined, dir === 'row' ? undefined : 150),
      editor: resizeEd('B', dir === 'row' ? 150 : undefined, dir === 'row' ? undefined : 150),
    },
  };
}

const ALL_CASES: Case[] = [
  ...JUSTIFY.map((j) => flexCase(`row justify ${j}`, 'row', { layoutJustifyContent: j }, 'gap')),
  ...ALIGN.map((a) => flexCase(`row align ${a}`, 'row', { layoutAlignItems: a }, 'padding')),
  ...JUSTIFY.map((j) =>
    flexCase(`column justify ${j}`, 'column', { layoutJustifyContent: j }, 'gap'),
  ),
  ...ALIGN.map((a) =>
    flexCase(`column align ${a}`, 'column', { layoutAlignItems: a }, 'resize-child'),
  ),
  flexCase(
    'row reverse',
    'row',
    { layoutFlexDir: 'row-reverse', layoutJustifyContent: 'end' },
    'resize-child',
  ),
  flexCase('column reverse', 'column', { layoutFlexDir: 'column-reverse' }, 'resize-board'),
  ...CONTENT.map((c) => wrapCase(`row wrap content ${c}`, 'row', c)),
  wrapCase('column wrap', 'column', 'start'),
  {
    name: 'fill / fix with min / max, board resized',
    build: (x, y) => {
      const r = board('B', x, y, 400, 80, {
        layoutGap: { rowGap: 0, columnGap: 10 },
        layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
      });
      return built(r, [
        kid('fillMax', r, 20, 30, { layoutItemHSizing: 'fill', layoutItemMaxW: 80 }),
        kid('fillMin', r, 20, 30, { layoutItemHSizing: 'fill', layoutItemMinW: 120 }),
        kid('fix', r, 50, 30),
        kid('fillV', r, 30, 10, { layoutItemVSizing: 'fill', layoutItemMaxH: 40 }),
      ]);
    },
    edit: { ours: resize('B', 300), editor: resizeEd('B', 300) },
  },
  {
    name: 'margins, align end; margin edited',
    build: (x, y) => {
      const r = board('B', x, y, 360, 120, {
        layoutAlignItems: 'end',
        layoutGap: { rowGap: 0, columnGap: 4 },
      });
      return built(r, [
        kid('m1', r, 40, 30, {
          layoutItemMargin: { m1: 5, m2: 10, m3: 15, m4: 20 },
          layoutItemMarginType: 'multiple',
        }),
        kid('m2', r, 40, 30, {
          layoutItemMargin: { m1: 8, m2: 8, m3: 8, m4: 8 },
          layoutItemMarginType: 'simple',
        }),
        kid('m3', r, 40, 30),
      ]);
    },
    edit: {
      ours: setProps('m2', { layoutItemMargin: { m1: 2, m2: 30, m3: 2, m4: 30 } }),
      editor: (b) => [
        `${SL}.update_layout_child(P.c.vector(${u(b.ids['m2']!)}), ${clj({ 'layout-item-margin': { m1: 2, m2: 30, m3: 2, m4: 30 } })})`,
      ],
    },
  },
  {
    // m3/m4 left over from a `multiple` margin: which margins does the
    // editor lay out with, child-margins ([m1 m2 m1 m2]) or m1..m4 as stored?
    name: 'simple margin with uneven stored m1..m4',
    build: (x, y) => {
      const r = board('B', x, y, 360, 120, {
        layoutAlignItems: 'end',
        layoutGap: { rowGap: 0, columnGap: 4 },
      });
      return built(r, [
        kid('s1', r, 40, 30, {
          layoutItemMargin: { m1: 5, m2: 10, m3: 15, m4: 20 },
          layoutItemMarginType: 'simple',
        }),
        kid('s2', r, 40, 30, {
          layoutItemMargin: { m1: 2, m2: 0, m3: 25, m4: 30 },
          layoutItemMarginType: 'simple',
        }),
        kid('s3', r, 40, 30),
      ]);
    },
  },
  {
    name: 'absolute, hidden and z-index items',
    build: (x, y) => {
      const r = board('B', x, y, 300, 100, {
        layoutGap: { rowGap: 0, columnGap: 10 },
        layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
      });
      return built(r, [
        kid('a', r, 40, 40),
        kid('abs', r, 30, 30, {
          layoutItemAbsolute: true,
          x: Number(r['x' as never]) + 200,
          y: Number(r['y' as never]) + 50,
        }),
        kid('hid', r, 50, 50, { hidden: true }),
        kid('z', r, 40, 40, { layoutItemZIndex: 3 }),
        kid('c', r, 40, 40),
      ]);
    },
    edit: { ours: resize('a', 70), editor: resizeEd('a', 70) },
  },
  {
    name: 'align-self over align-items',
    build: (x, y) => {
      const r = board('B', x, y, 300, 120, {
        layoutAlignItems: 'center',
        layoutGap: { rowGap: 0, columnGap: 6 },
      });
      return built(r, [
        kid('s', r, 40, 20, { layoutItemAlignSelf: 'start' }),
        kid('e', r, 40, 20, { layoutItemAlignSelf: 'end' }),
        kid('c', r, 40, 20, { layoutItemAlignSelf: 'center' }),
        kid('n', r, 40, 20),
      ]);
    },
    edit: {
      ours: setProps('B', { layoutAlignItems: 'end' }),
      editor: (b) => [
        `${SL}.update_layout(P.c.vector(${u(b.ids['B']!)}), ${kwmap({ 'layout-align-items': 'end' }, ['layout-align-items'])})`,
      ],
    },
  },
  {
    name: 'sizing fix → fill',
    build: (x, y) => {
      const r = board('B', x, y, 300, 60, { layoutGap: { rowGap: 0, columnGap: 10 } });
      return built(r, [kid('a', r, 40, 40), kid('b', r, 40, 40), kid('c', r, 40, 40)]);
    },
    edit: {
      ours: setProps('b', { layoutItemHSizing: 'fill' }),
      editor: (b) => [
        `${SL}.update_layout_child(P.c.vector(${u(b.ids['b']!)}), ${kwmap({ 'layout-item-h-sizing': 'fill' }, ['layout-item-h-sizing'])})`,
      ],
    },
  },
  {
    name: 'nested hug containers cascade',
    build: (x, y) => {
      const outer = board('Outer', x, y, 50, 50, {
        layoutFlexDir: 'column',
        layoutGap: { rowGap: 10, columnGap: 0 },
        layoutPadding: { p1: 12, p2: 12, p3: 12, p4: 12 },
        layoutItemHSizing: 'auto',
        layoutItemVSizing: 'auto',
      });
      const inner = board(
        'Inner',
        x,
        y,
        30,
        30,
        {
          layoutGap: { rowGap: 0, columnGap: 6 },
          layoutPadding: { p1: 4, p2: 8, p3: 4, p4: 8 },
          layoutItemHSizing: 'auto',
          layoutItemVSizing: 'auto',
        },
        outer.id,
      );
      const r1 = kid('r1', inner, 30, 20);
      const r2 = kid('r2', inner, 40, 30);
      const below = kid('below', outer, 120, 20);
      return built(outer, [below, inner, r1, r2], { nested: true });
    },
    edit: { ours: resize('r2', 90, 44), editor: resizeEd('r2', 90, 44) },
  },
  {
    name: 'fill board child re-lays its own children',
    build: (x, y) => {
      const outer = board('Outer', x, y, 400, 100, {
        layoutGap: { rowGap: 0, columnGap: 10 },
        layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
      });
      const side = kid('side', outer, 60, 60);
      const fillB = board(
        'FillB',
        x,
        y,
        100,
        60,
        {
          layoutFlexDir: 'column',
          layoutAlignItems: 'center',
          layoutItemHSizing: 'fill',
          layoutGap: { rowGap: 4, columnGap: 0 },
        },
        outer.id,
      );
      const f1 = kid('f1', fillB, 20, 20, { layoutItemHSizing: 'fill' });
      const f2 = kid('f2', fillB, 30, 20);
      return built(outer, [fillB, f1, f2, side], { nested: true });
    },
    edit: { ours: resize('Outer', 300), editor: resizeEd('Outer', 300) },
  },
  {
    name: 'text grows in a hug button',
    build: (x, y) => {
      const btn = board('Button', x, y, 40, 20, {
        layoutPadding: { p1: 8, p2: 16, p3: 8, p4: 16 },
        layoutAlignItems: 'center',
        layoutGap: { rowGap: 0, columnGap: 6 },
        layoutItemHSizing: 'auto',
        layoutItemVSizing: 'auto',
      });
      const icon = kid('icon', btn, 16, 16);
      const label = textKid('label', btn, 30, 17, 'Book');
      return built(btn, [label, icon]);
    },
    edit: {
      ours: setProps('label', { text: 'Book wheel base appointment' }),
      editor: (b) => [
        `${SH}.update_shapes(P.c.vector(${u(b.ids['label']!)}), (s) => { const js = P.c.clj__GT_js(P.c.get(s, P.kw('content'))); js.children[0].children[0].children[0].text = 'Book wheel base appointment'; return P.c.assoc(s, P.kw('content'), P.c.js__GT_clj(js, P.kw('keywordize-keys'), true)); })`,
      ],
    },
  },
  {
    name: 'auto-height text in a column rewraps when the board narrows',
    build: (x, y) => {
      const col = board('Col', x, y, 260, 200, {
        layoutFlexDir: 'column',
        layoutGap: { rowGap: 8, columnGap: 0 },
        layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
      });
      const t = textKid(
        'para',
        col,
        240,
        17,
        'A paragraph long enough to wrap onto more lines when narrow',
        {
          growType: 'auto-height',
          layoutItemHSizing: 'fill',
        },
      );
      const after = kid('after', col, 50, 20);
      return built(col, [after, t]);
    },
    edit: { ours: resize('Col', 130), editor: resizeEd('Col', 130) },
  },
  {
    name: 'duplicate inside a flex row',
    build: (x, y) => {
      const r = board('B', x, y, 400, 60, { layoutGap: { rowGap: 0, columnGap: 10 } });
      return built(r, [kid('a', r, 40, 40), kid('dot', r, 20, 20), kid('c', r, 40, 40)]);
    },
    edit: {
      ours: (f, page, b) =>
        // where the editor puts it: ours goes after its original (docs/penpot-deviations.md)
        planEdit(f, {
          pageId: page,
          ops: [{ op: 'duplicate', ids: [b.ids['dot']!], above: b.ids['dot']! } as EditOp],
        }),
      editor: (b) => [`${SEL}.duplicate_shapes(P.set([${u(b.ids['dot']!)}]))`],
    },
  },
  {
    name: 'delete inside a flex column',
    build: (x, y) => {
      const r = board('B', x, y, 100, 300, {
        layoutFlexDir: 'column',
        layoutGap: { rowGap: 10, columnGap: 0 },
        layoutJustifyContent: 'center',
      });
      return built(r, [kid('a', r, 40, 40), kid('gone', r, 40, 60), kid('c', r, 40, 40)]);
    },
    edit: {
      ours: (f, page, b) =>
        planEdit(f, { pageId: page, ops: [{ op: 'delete', ids: [b.ids['gone']!] } as EditOp] }),
      editor: (b) => [`${SH}.delete_shapes(P.set([${u(b.ids['gone']!)}]))`],
    },
  },
  {
    name: 'reorder inside a flex row',
    build: (x, y) => {
      const r = board('B', x, y, 400, 60, { layoutGap: { rowGap: 0, columnGap: 10 } });
      return built(r, [kid('a', r, 40, 40), kid('b', r, 70, 20), kid('c', r, 20, 40)]);
    },
    edit: {
      ours: (f, page, b) =>
        planEdit(f, {
          pageId: page,
          ops: [{ op: 'reorder', ids: [b.ids['a']!], to: 'front' } as EditOp],
        }),
      editor: (b) => [`${SH}.relocate_shapes(P.set([${u(b.ids['a']!)}]), ${u(b.ids['B']!)}, 3)`],
    },
  },
  ...gridCases(),
  ...limitCases(),
  ...rendererCases(),
  ...plannerCases(),
  ...rotatedCases(),
];
const CASES = ALL_CASES.filter((c) => !c.penpot || inRange(FRONT?.version, c.penpot));

/** Rotate / flip a whole case around its root's centre (children turn with it, as in Penpot). */
function turned(b: Built, deg: number, flipX = false): Built {
  const root = b.shapes[0] as unknown as Rec;
  const sr = root['selrect'] as { x: number; y: number; width: number; height: number };
  const c = { x: sr.x + sr.width / 2, y: sr.y + sr.height / 2 };
  let m = rotate(deg, c);
  if (flipX) m = multiply(m, scale(-1, 1, c));
  for (const sh of b.shapes) Object.assign(sh, transformShape(sh as unknown as StoredGeometry, m));
  return b;
}

function rotatedCases(): Case[] {
  return [
    {
      name: 'rotated 30° row: center, fill child, gap edited',
      build: (x, y) => {
        const r = board('B', x, y + 80, 360, 120, {
          layoutGap: { rowGap: 0, columnGap: 8 },
          layoutPadding: { p1: 5, p2: 15, p3: 25, p4: 35 },
          layoutJustifyContent: 'center',
          layoutAlignItems: 'center',
        });
        return turned(
          built(r, [
            kid('a', r, 40, 30),
            kid('fill', r, 30, 50, { layoutItemHSizing: 'fill' }),
            kid('c', r, 30, 20),
          ]),
          30,
        );
      },
      edit: {
        ours: setProps('B', { layoutGap: { rowGap: 0, columnGap: 20 } }),
        editor: layoutEd('B', { 'layout-gap': { 'row-gap': 0, 'column-gap': 20 } }),
      },
    },
    {
      name: 'flipped column, align end; child resized',
      build: (x, y) => {
        const r = board('B', x, y, 160, 300, {
          layoutFlexDir: 'column',
          layoutGap: { rowGap: 10, columnGap: 0 },
          layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 30 },
          layoutAlignItems: 'end',
        });
        return turned(
          built(r, [kid('a', r, 40, 30), kid('b', r, 60, 50), kid('c', r, 30, 20)]),
          0,
          true,
        );
      },
      edit: { ours: resize('b', 90), editor: resizeEd('b', 90) },
    },
    {
      name: 'rotated 45° hug board re-hugs',
      build: (x, y) => {
        const r = board('Hug', x + 100, y + 100, 50, 50, {
          layoutGap: { rowGap: 0, columnGap: 6 },
          layoutPadding: { p1: 8, p2: 8, p3: 8, p4: 8 },
          layoutItemHSizing: 'auto',
          layoutItemVSizing: 'auto',
          layoutAlignItems: 'center',
        });
        return turned(built(r, [kid('a', r, 40, 30), kid('b', r, 60, 20)]), 45);
      },
      edit: { ours: resize('a', 90, 40), editor: resizeEd('a', 90, 40) },
    },
  ];
}

/** Regression repros found by an independent verifier run: cases whose setup or edit goes through our planners. */
function plannerCases(): Case[] {
  const relayout = (name: string) => (b: Built) => [layoutUpdate([b.ids[name]!])];
  const row = (x: number, y: number, o: Rec = {}) =>
    board('Row', x, y, 420, 80, {
      layoutGap: { rowGap: 0, columnGap: 10 },
      layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
      layoutAlignItems: 'center',
      ...o,
    });
  const mainBoard = (name: string, x: number, y: number, parent?: Uuid) =>
    board(
      name,
      x,
      y,
      40,
      20,
      {
        layoutPadding: { p1: 6, p2: 12, p3: 6, p4: 12 },
        layoutItemHSizing: 'auto',
        layoutItemVSizing: 'auto',
        layoutGap: { rowGap: 0, columnGap: 4 },
      },
      parent,
    );
  return [
    {
      name: 'planner: instantiate into a flex parent',
      build: (x, y) => {
        const host = board('Case', x, y, 440, 200, { layout: null });
        const r = row(x, y + 100, { parentId: host.id, frameId: host.id });
        const comp = mainBoard('Chip', x, y, host.id);
        const dot = kid('dot', comp, 30, 14);
        const a = kid('a', r, 50, 40);
        const c = kid('c', r, 60, 30);
        return built(host, [comp, dot, r, a, c], { boards: [comp.id, r.id] });
      },
      setup: async (io, page, b) => {
        const p = await io.write((f) =>
          planCreateComponent(f, { pageId: page, shapeIds: [b.ids['Chip']!] }),
        );
        return { componentId: p.componentId };
      },
      edit: {
        ours: (f, page, b, x) =>
          planInstantiate(f, null, x['componentId']!, {
            pageId: page,
            parentId: b.ids['Row']!,
            index: 1,
          }),
        theirs: (f, page, b, x) =>
          planInstantiate(f, null, x['componentId']!, {
            pageId: page,
            parentId: b.ids['Row']!,
            index: 1,
          }),
        editor: relayout('Row'),
      },
    },
    {
      name: 'planner: every child reparented out of a hug row',
      build: (x, y) => {
        const r = row(x, y, {
          layoutItemHSizing: 'auto',
          layoutItemVSizing: 'auto',
          width: 150,
          height: 60,
        });
        return built(r, [kid('a', r, 40, 40), kid('b', r, 60, 30)]);
      },
      edit: {
        ours: (f, page, b) =>
          planEdit(f, {
            pageId: page,
            ops: [{ op: 'reparent', ids: [b.ids['a']!, b.ids['b']!], parent: 'root' } as EditOp],
          }),
        editor: (b) => [
          `${SH}.relocate_shapes(P.set([${u(b.ids['a']!)}, ${u(b.ids['b']!)}]), P.uuid('00000000-0000-0000-0000-000000000000'), 0)`,
        ],
      },
    },
    {
      name: 'planner: wrap-in-board flex (editor: add flex layout to selection)',
      build: (x, y) => {
        const host = board('Case', x, y, 440, 200, { layout: null });
        const k = [0, 1, 2].map((i) =>
          rect({
            id: id(),
            name: `ib${i}`,
            x: x + 20 + i * 44,
            y: y + 40,
            width: 32,
            height: 32,
            parentId: host.id,
            frameId: host.id,
          }),
        );
        return built(host, k, { boards: [] });
      },
      edit: {
        ours: (f, page, b) =>
          planEdit(f, {
            pageId: page,
            ops: [
              {
                op: 'wrap-in-board',
                ids: ['ib0', 'ib1', 'ib2'].map((n) => b.ids[n]!),
                layout: 'flex',
              } as EditOp,
            ],
          }),
        editor: (b) => [
          `${SEL}.select_shapes(P.oset([${['ib0', 'ib1', 'ib2'].map((n) => u(b.ids[n]!)).join(', ')}]))`,
          `${SL}.create_layout_from_selection(P.kw('flex'))`,
        ],
      },
    },
    {
      name: 'planner: wrap-in-board flex with a gap inside a toolbar row',
      build: (x, y) => {
        const bar = board('Toolbar', x, y, 420, 60, {
          layoutGap: { rowGap: 0, columnGap: 12 },
          layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
          layoutAlignItems: 'center',
        });
        // shapes order: last is laid out first
        return built(bar, [
          kid('ib2', bar, 32, 32),
          kid('ib1', bar, 32, 32),
          kid('ib0', bar, 32, 32),
          kid('title', bar, 120, 24),
        ]);
      },
      edit: {
        ours: (f, page, b) =>
          planEdit(f, {
            pageId: page,
            ops: [
              {
                op: 'wrap-in-board',
                ids: ['ib0', 'ib1', 'ib2'].map((n) => b.ids[n]!),
                name: 'Board',
                layout: 'flex',
                props: { layoutGap: { rowGap: 0, columnGap: 2 } },
              } as EditOp,
            ],
          }),
        editor: (b) => [
          `${SEL}.select_shapes(P.oset([${['ib0', 'ib1', 'ib2'].map((n) => u(b.ids[n]!)).join(', ')}]))`,
          `${SL}.create_layout_from_selection(P.kw('flex'))`,
          `(() => { const sel = P.c.first(P.c.get(P.c.get(P.state(), P.kw('workspace-local')), P.kw('selected'))); return ${SL}.update_layout(P.c.vector(sel), ${clj({ 'layout-gap': { 'row-gap': 0, 'column-gap': 2 } })}); })()`,
        ],
      },
    },
    {
      name: 'planner: group inside a flex row',
      build: (x, y) => {
        const r = row(x, y);
        return built(r, [
          kid('a', r, 40, 40),
          kid('b', r, 30, 20),
          kid('c', r, 50, 30),
          kid('d', r, 20, 20),
        ]);
      },
      edit: {
        ours: (f, page, b) =>
          planEdit(f, {
            pageId: page,
            ops: [{ op: 'group', ids: [b.ids['b']!, b.ids['c']!], name: 'G' } as EditOp],
          }),
        theirs: (f, page, b) =>
          planEdit(f, {
            pageId: page,
            ops: [{ op: 'group', ids: [b.ids['b']!, b.ids['c']!], name: 'G' } as EditOp],
          }),
        editor: relayout('Row'),
      },
    },
    {
      name: 'planner: wrap-in-board with flex and padding',
      build: (x, y) => {
        const r = row(x, y);
        return built(r, [kid('a', r, 40, 40), kid('chipText', r, 50, 20), kid('c', r, 30, 30)]);
      },
      edit: {
        ours: (f, page, b) =>
          planEdit(f, {
            pageId: page,
            ops: [
              {
                op: 'wrap-in-board',
                ids: [b.ids['chipText']!],
                name: 'Chip',
                layout: 'flex',
                props: {
                  layoutPadding: { p1: 6, p2: 14, p3: 6, p4: 14 },
                  layoutItemHSizing: 'auto',
                  layoutItemVSizing: 'auto',
                },
              } as EditOp,
            ],
          }),
        theirs: (f, page, b) =>
          planEdit(f, {
            pageId: page,
            ops: [
              {
                op: 'wrap-in-board',
                ids: [b.ids['chipText']!],
                name: 'Chip',
                layout: 'flex',
                props: {
                  layoutPadding: { p1: 6, p2: 14, p3: 6, p4: 14 },
                  layoutItemHSizing: 'auto',
                  layoutItemVSizing: 'auto',
                },
              } as EditOp,
            ],
          }),
        editor: (_b, x) => [layoutUpdate([x['created']!])],
      },
    },
    {
      name: 'planner: main enlarged, synced copy re-hugs',
      build: (x, y) => {
        const host = board('Case', x, y, 440, 200, { layout: null });
        const comp = mainBoard('Pill', x + 10, y + 10, host.id);
        const dot = kid('dot', comp, 30, 14);
        return built(host, [comp, dot], { boards: [comp.id] });
      },
      setup: async (io, page, b) => {
        const p = await io.write((f) =>
          planCreateComponent(f, { pageId: page, shapeIds: [b.ids['Pill']!] }),
        );
        const c = await io.write((f) =>
          planInstantiate(f, null, p.componentId, {
            pageId: page,
            parentId: b.ids['Case']!,
            x: Number(b.shapes[0]!['x' as never]) + 10,
            y: Number(b.shapes[0]!['y' as never]) + 100,
          }),
        );
        return { componentId: p.componentId, copy: c.copyId };
      },
      edit: {
        ours: resize('dot', 120, 30),
        editor: resizeEd('dot', 120, 30),
      },
    },
    {
      name: 'planner: text override on a component copy re-hugs it',
      build: (x, y) => {
        const host = board('Case', x, y, 440, 200, { layout: null });
        const comp = mainBoard('Tag', x + 10, y + 10, host.id);
        const label = textKid('label', comp, 30, 17, 'Book');
        return built(host, [comp, label], { boards: [comp.id] });
      },
      setup: async (io, page, b) => {
        const p = await io.write((f) =>
          planCreateComponent(f, { pageId: page, shapeIds: [b.ids['Tag']!] }),
        );
        const c = await io.write((f) =>
          planInstantiate(f, null, p.componentId, {
            pageId: page,
            parentId: b.ids['Case']!,
            x: Number(b.shapes[0]!['x' as never]) + 10,
            y: Number(b.shapes[0]!['y' as never]) + 100,
          }),
        );
        return { componentId: p.componentId, copy: c.copyId };
      },
      edit: {
        ours: (f, page, b, x) =>
          planOverride(f, firstChild(f, page, x['copy']!), { text: 'Book wheel base' }),
        theirs: (f, page, b, x) =>
          planOverride(f, firstChild(f, page, x['copy']!), { text: 'Book wheel base' }),
        editor: () => [],
      },
    },
    {
      name: 'planner: combine as variants inside a flex row',
      build: (x, y) => {
        const r = row(x, y, { width: 440, height: 120 });
        const m1 = mainBoard('Btn / Primary', x, y, r.id);
        const k1 = kid('k1', m1, 40, 20);
        const m2 = mainBoard('Btn / Secondary', x, y, r.id);
        const k2 = kid('k2', m2, 60, 20);
        const tail = kid('tail', r, 30, 30);
        return built(r, [tail, m2, k2, m1, k1], { nested: true });
      },
      setup: async (io, page, b) => {
        await io.write((f) =>
          planCreateComponent(f, { pageId: page, shapeIds: [b.ids['Btn / Primary']!] }),
        );
        await io.write((f) =>
          planCreateComponent(f, { pageId: page, shapeIds: [b.ids['Btn / Secondary']!] }),
        );
        return {};
      },
      edit: {
        ours: (f, page, b) =>
          planCombineAsVariants(f, {
            pageId: page,
            mainIds: [b.ids['Btn / Primary']!, b.ids['Btn / Secondary']!],
          }),
        theirs: (f, page, b) =>
          planCombineAsVariants(f, {
            pageId: page,
            mainIds: [b.ids['Btn / Primary']!, b.ids['Btn / Secondary']!],
          }),
        editor: relayout('Row'),
      },
    },
  ];
}

function firstChild(f: ReplicaFile, page: Uuid, id: Uuid): Uuid {
  const o = f.data.pagesIndex[page]!.objects as unknown as Objects;
  const kids = (o[id]?.['shapes'] as Uuid[] | undefined) ?? [];
  return kids.find((k) => o[k]?.['type'] === 'text') ?? kids[0]!;
}

function gridCell(row: number, column: number, shape?: Uuid, o: Rec = {}) {
  const cid = id();
  return [
    cid,
    {
      id: cid,
      row,
      column,
      rowSpan: 1,
      columnSpan: 1,
      position: shape ? 'manual' : 'auto',
      alignSelf: 'auto',
      justifySelf: 'auto',
      shapes: shape ? [shape] : [],
      ...o,
    },
  ] as const;
}

/**
 * Cases where the WASM and the CLJS layouts disagree (flex-cljs.ts,
 * grid-cljs.ts headers): each passes only when the engine follows the
 * oracle editor's renderer.
 */
function rendererCases(): Case[] {
  return [
    {
      name: 'align-items stretch with cross margins',
      build: (x, y) => {
        const r = board('B', x, y, 300, 100, {
          layoutAlignItems: 'stretch',
          layoutGap: { rowGap: 0, columnGap: 8 },
          layoutPadding: { p1: 6, p2: 6, p3: 6, p4: 6 },
        });
        return built(r, [
          kid('a', r, 40, 20, {
            layoutItemMargin: { m1: 7, m2: 0, m3: 0, m4: 5 },
            layoutItemMarginType: 'multiple',
          }),
          kid('b', r, 40, 20, {
            layoutItemVSizing: 'fill',
            layoutItemMargin: { m1: 3, m2: 0, m3: 4, m4: 0 },
            layoutItemMarginType: 'multiple',
          }),
          kid('c', r, 30, 30),
        ]);
      },
      edit: {
        ours: setProps('B', { layoutPadding: { p1: 12, p2: 6, p3: 2, p4: 6 } }),
        editor: layoutEd('B', { 'layout-padding': { p1: 12, p2: 6, p3: 2, p4: 6 } }),
      },
    },
    {
      name: 'wrap: next child past the main space by less than 0.5',
      build: (x, y) => {
        const r = board('B', x, y, 100, 80, {
          layoutWrapType: 'wrap',
          layoutAlignContent: 'start',
        });
        // laid out a, then b: 50 + 50.3 overflows 100 by 0.3
        return built(r, [kid('b', r, 50.3, 20), kid('a', r, 50, 20)]);
      },
      edit: { ours: resize('a', 49.8), editor: resizeEd('a', 49.8) },
    },
    {
      name: 'hug row with a fill child that has a min width',
      build: (x, y) => {
        const r = board('B', x, y, 50, 50, {
          layoutGap: { rowGap: 0, columnGap: 5 },
          layoutPadding: { p1: 4, p2: 4, p3: 4, p4: 4 },
          layoutItemHSizing: 'auto',
          layoutItemVSizing: 'auto',
          layoutAlignItems: 'center',
        });
        return built(r, [
          kid('b', r, 30, 20),
          kid('f', r, 30, 20, { layoutItemHSizing: 'fill', layoutItemMinW: 50 }),
          kid('a', r, 40, 30),
        ]);
      },
      edit: { ours: resize('a', 60), editor: resizeEd('a', 60) },
    },
    {
      name: 'hug row with space-evenly',
      build: (x, y) => {
        const r = board('B', x, y, 50, 50, {
          layoutJustifyContent: 'space-evenly',
          layoutGap: { rowGap: 0, columnGap: 6 },
          layoutPadding: { p1: 2, p2: 3, p3: 4, p4: 5 },
          layoutItemHSizing: 'auto',
          layoutItemVSizing: 'auto',
        });
        return built(r, [kid('b', r, 30, 10), kid('a', r, 40, 20)]);
      },
      edit: {
        ours: setProps('B', { layoutGap: { rowGap: 0, columnGap: 10 } }),
        editor: layoutEd('B', { 'layout-gap': { 'row-gap': 0, 'column-gap': 10 } }),
      },
    },
    {
      name: 'column: align-self start over align-items end, simple padding',
      build: (x, y) => {
        const r = board('B', x, y, 160, 300, {
          layoutFlexDir: 'column',
          layoutAlignItems: 'end',
          layoutJustifyContent: 'center',
          layoutGap: { rowGap: 6, columnGap: 0 },
          // simple with leftover p3/p4: CLJS reads [p1 p2 p1 p2]
          layoutPadding: { p1: 10, p2: 20, p3: 40, p4: 2 },
          layoutPaddingType: 'simple',
        });
        return built(r, [
          kid('s', r, 40, 30, { layoutItemAlignSelf: 'start' }),
          kid('n', r, 50, 30),
        ]);
      },
      edit: { ours: resize('B', undefined, 260), editor: resizeEd('B', undefined, 260) },
    },
    {
      name: 'fill grid board in a flex row (its content is its min)',
      build: (x, y) => {
        const r = board('B', x, y, 260, 100, {
          layoutGap: { rowGap: 0, columnGap: 10 },
          layoutAlignItems: 'center',
        });
        const g = grid(
          'G',
          x,
          y,
          50,
          60,
          {
            layoutItemHSizing: 'fill',
            layoutGap: { rowGap: 0, columnGap: 4 },
            layoutGridColumns: [
              { type: 'fixed', value: 60 },
              { type: 'fixed', value: 60 },
            ],
            layoutGridRows: [{ type: 'fixed', value: 40 }],
          },
          r.id,
        );
        const g1 = kid('g1', g, 20, 20);
        (g as unknown as Rec)['layoutGridCells'] = Object.fromEntries([
          gridCell(1, 1, g1.id),
          gridCell(1, 2),
        ]);
        const side = kid('side', r, 80, 40, { layoutItemHSizing: 'fill' });
        return built(r, [side, g, g1], { nested: true });
      },
      edit: { ours: resize('B', 200), editor: resizeEd('B', 200) },
    },
    {
      name: 'grid auto tracks with child margins and a fill flex board',
      build: (x, y) => {
        const g = grid('G', x, y, 360, 160, {
          layoutGap: { rowGap: 6, columnGap: 6 },
          layoutPadding: { p1: 8, p2: 8, p3: 8, p4: 8 },
          layoutGridColumns: [
            { type: 'auto', value: 1 },
            { type: 'auto', value: 1 },
            { type: 'flex', value: 1 },
          ],
          layoutGridRows: [{ type: 'auto', value: 1 }],
          layoutJustifyContent: 'start',
          layoutAlignContent: 'start',
        });
        const a = kid('a', g, 40, 30, {
          layoutItemMargin: { m1: 4, m2: 10, m3: 0, m4: 6 },
          layoutItemMarginType: 'multiple',
        });
        const f = board(
          'F',
          x,
          y,
          20,
          40,
          {
            layoutItemHSizing: 'fill',
            layoutGap: { rowGap: 0, columnGap: 4 },
          },
          g.id,
        );
        const f1 = kid('f1', f, 30, 20);
        const f2 = kid('f2', f, 30, 20);
        const c = kid('c', g, 20, 20);
        (g as unknown as Rec)['layoutGridCells'] = Object.fromEntries([
          gridCell(1, 1, a.id),
          gridCell(1, 2, f.id),
          gridCell(1, 3, c.id),
        ]);
        return built(g, [a, c, f, f1, f2], { nested: true });
      },
      edit: { ours: resize('G', 300), editor: resizeEd('G', 300) },
    },
    {
      name: 'grid span to the last auto track, 0.5fr tracks, centred items with margins',
      build: (x, y) => {
        const g = grid('G', x, y, 360, 200, {
          layoutGap: { rowGap: 4, columnGap: 4 },
          layoutGridColumns: [
            { type: 'auto', value: 1 },
            { type: 'auto', value: 1 },
            { type: 'auto', value: 1 },
          ],
          layoutGridRows: [
            { type: 'flex', value: 0.5 },
            { type: 'flex', value: 1.5 },
          ],
          layoutJustifyContent: 'start',
          layoutAlignContent: 'start',
          layoutAlignItems: 'center',
          layoutJustifyItems: 'center',
        });
        const a = kid('a', g, 30, 20, {
          layoutItemMargin: { m1: 10, m2: 0, m3: 2, m4: 8 },
          layoutItemMarginType: 'multiple',
        });
        const b = kid('b', g, 20, 20);
        const wide = kid('wide', g, 150, 20);
        (g as unknown as Rec)['layoutGridCells'] = Object.fromEntries([
          gridCell(1, 1, a.id),
          gridCell(1, 2, b.id),
          gridCell(1, 3),
          gridCell(2, 2, wide.id, { columnSpan: 2 }),
          gridCell(2, 1),
        ]);
        return built(g, [a, b, wide]);
      },
      edit: { ours: resize('wide', 190), editor: resizeEd('wide', 190) },
    },
    {
      // CLJS sizes the flex track with the fill board's content (86, then
      // 116), WASM with its min: the free space (80) is the track.
      name: 'fill flex board in a grid flex track narrower than its content',
      build: (x, y) => {
        const g = grid('G', x, y, 240, 120, {
          layoutGap: { rowGap: 0, columnGap: 10 },
          layoutGridColumns: [
            { type: 'flex', value: 1 },
            { type: 'fixed', value: 150 },
          ],
          layoutGridRows: [{ type: 'fixed', value: 90 }],
          layoutJustifyContent: 'start',
          layoutAlignContent: 'start',
        });
        const f = board(
          'F',
          x,
          y,
          60,
          40,
          {
            layoutItemHSizing: 'fill',
            layoutItemVSizing: 'fill',
            layoutGap: { rowGap: 0, columnGap: 6 },
            layoutPadding: { p1: 5, p2: 5, p3: 5, p4: 5 },
          },
          g.id,
        );
        const f1 = kid('f1', f, 40, 20);
        const f2 = kid('f2', f, 30, 30);
        const c = kid('c', g, 30, 30);
        (g as unknown as Rec)['layoutGridCells'] = Object.fromEntries([
          gridCell(1, 1, f.id),
          gridCell(1, 2, c.id),
        ]);
        return built(g, [c, f, f1, f2], { nested: true });
      },
      edit: { ours: resize('f1', 70), editor: resizeEd('f1', 70) },
    },
    {
      // After one update the CLJS editor has rewrapped F's children but left
      // F and H at their old heights; the WASM one hugs F again but leaves H
      // at its old height. We write where a second update settles (known
      // diffs, both renderers).
      name: 'hugging column: a sibling grows, a fill wrap board rewraps',
      build: (x, y) => {
        const h = board('H', x, y, 100, 100, {
          layoutFlexDir: 'column',
          layoutItemHSizing: 'auto',
          layoutItemVSizing: 'auto',
        });
        const g = board(
          'G',
          x,
          y,
          100,
          20,
          { layoutItemHSizing: 'auto', layoutItemVSizing: 'auto' },
          h.id,
        );
        // laid out already: Penpot <2.20 (WASM) does not lay a hug board
        // nested in the updated root out again (the NESTED_HUG diffs)
        const xs = kid('X', g, 100, 20, { x, y });
        const f = board(
          'F',
          x,
          y,
          100,
          80,
          { layoutWrapType: 'wrap', layoutItemHSizing: 'fill', layoutItemVSizing: 'auto' },
          h.id,
        );
        const ks = [1, 2, 3, 4].map((n) => kid(`k${n}`, f, 60, 20));
        return built(h, [f, ...ks, g, xs], { nested: true });
      },
      edit: { ours: resize('X', 250), editor: resizeEd('X', 250) },
    },
  ];
}

function gridCases(): Case[] {
  return [
    {
      name: 'grid fr / auto / fixed tracks with a span',
      build: (x, y) => {
        const g = grid('G', x, y, 360, 220, {
          layoutGap: { rowGap: 8, columnGap: 10 },
          layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
          layoutGridColumns: [
            { type: 'fixed', value: 60 },
            { type: 'flex', value: 1 },
            { type: 'auto', value: 1 },
          ],
          layoutGridRows: [
            { type: 'auto', value: 1 },
            { type: 'fixed', value: 50 },
          ],
          layoutJustifyItems: 'center',
          layoutAlignItems: 'center',
        });
        const a = kid('a', g, 30, 30);
        const b = kid('b', g, 70, 40);
        const c = kid('c', g, 20, 20, { layoutItemHSizing: 'fill' });
        const d = kid('d', g, 25, 25);
        const cells = Object.fromEntries([
          gridCell(1, 1, a.id),
          gridCell(1, 2, d.id),
          gridCell(1, 3, b.id),
          gridCell(2, 1, c.id, { columnSpan: 2 }),
          gridCell(2, 3),
        ]);
        (g as unknown as Rec)['layoutGridCells'] = cells;
        return built(g, [a, b, c, d]);
      },
      edit: { ours: resize('G', 300), editor: resizeEd('G', 300) },
    },
    {
      name: 'grid area, percent and fr 2 tracks',
      build: (x, y) => {
        const g = grid('G', x, y, 400, 260, {
          layoutGap: { rowGap: 6, columnGap: 6 },
          layoutGridColumns: [
            { type: 'percent', value: 25 },
            { type: 'flex', value: 2 },
            { type: 'flex', value: 1 },
          ],
          layoutGridRows: [
            { type: 'flex', value: 1 },
            { type: 'flex', value: 1 },
            { type: 'fixed', value: 40 },
          ],
        });
        const hero = kid('hero', g, 30, 30, {
          layoutItemHSizing: 'fill',
          layoutItemVSizing: 'fill',
        });
        const s1 = kid('s1', g, 40, 20);
        const s2 = kid('s2', g, 40, 20, { layoutItemVSizing: 'fill' });
        const foot = kid('foot', g, 50, 20, { layoutItemHSizing: 'fill' });
        const cells = Object.fromEntries([
          gridCell(1, 1, hero.id, {
            rowSpan: 2,
            columnSpan: 2,
            position: 'area',
            areaName: 'hero',
          }),
          gridCell(1, 3, s1.id),
          gridCell(2, 3, s2.id),
          gridCell(3, 1, foot.id, { columnSpan: 3 }),
        ]);
        (g as unknown as Rec)['layoutGridCells'] = cells;
        return built(g, [hero, s1, s2, foot]);
      },
      edit: {
        ours: setProps('G', { layoutGap: { rowGap: 12, columnGap: 20 } }),
        editor: layoutEd('G', { 'layout-gap': { 'row-gap': 12, 'column-gap': 20 } }),
      },
    },
    {
      name: 'grid hug with auto tracks',
      build: (x, y) => {
        const g = grid('G', x, y, 50, 50, {
          layoutGap: { rowGap: 4, columnGap: 4 },
          layoutPadding: { p1: 6, p2: 6, p3: 6, p4: 6 },
          layoutGridColumns: [
            { type: 'auto', value: 1 },
            { type: 'auto', value: 1 },
          ],
          layoutGridRows: [{ type: 'auto', value: 1 }],
          layoutItemHSizing: 'auto',
          layoutItemVSizing: 'auto',
          layoutAlignItems: 'end',
        });
        const a = kid('a', g, 40, 30);
        const b = kid('b', g, 60, 20);
        (g as unknown as Rec)['layoutGridCells'] = Object.fromEntries([
          gridCell(1, 1, a.id),
          gridCell(1, 2, b.id),
        ]);
        return built(g, [a, b]);
      },
      edit: { ours: resize('a', 80, 45), editor: resizeEd('a', 80, 45) },
    },
    {
      name: 'grid justify-content center, align-content space-between',
      build: (x, y) => {
        const g = grid('G', x, y, 300, 240, {
          layoutGap: { rowGap: 5, columnGap: 5 },
          layoutPadding: { p1: 10, p2: 30, p3: 10, p4: 10 },
          layoutGridColumns: [
            { type: 'fixed', value: 50 },
            { type: 'fixed', value: 70 },
          ],
          layoutGridRows: [
            { type: 'fixed', value: 40 },
            { type: 'fixed', value: 40 },
          ],
          layoutJustifyContent: 'center',
          layoutAlignContent: 'space-between',
          layoutJustifyItems: 'end',
        });
        const a = kid('a', g, 20, 20);
        const b = kid('b', g, 30, 30, {
          layoutItemMargin: { m1: 2, m2: 4, m3: 6, m4: 8 },
          layoutItemMarginType: 'multiple',
        });
        const c = kid('c', g, 20, 20);
        (g as unknown as Rec)['layoutGridCells'] = Object.fromEntries([
          gridCell(1, 1, a.id),
          gridCell(1, 2, b.id, { alignSelf: 'center', justifySelf: 'start' }),
          gridCell(2, 1, c.id),
          gridCell(2, 2),
        ]);
        return built(g, [a, b, c]);
      },
      edit: {
        ours: setProps('G', { layoutPadding: { p1: 20, p2: 10, p3: 0, p4: 40 } }),
        editor: layoutEd('G', { 'layout-padding': { p1: 20, p2: 10, p3: 0, p4: 40 } }),
      },
    },
    {
      // A fill wrapping row whose content (fill chips with a min width) is
      // its min in a 1fr grid column. The CLJS editor carries the fill shift
      // over to the next wrap line, so that min follows the row's own width
      // and the row grows on every update, drifting and rewrapping; we stop
      // the shift at each line (docs/penpot-deviations.md) and write the
      // state of two updates (known diffs, SVG).
      name: 'grid 1fr column > fill wrap row of fill chips with a min width',
      build: (x, y) => {
        const g = grid('G', x, y, 600, 200, {
          layoutGap: { rowGap: 8, columnGap: 8 },
          layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
          layoutGridColumns: [{ type: 'flex', value: 1 }],
          layoutGridRows: [{ type: 'auto', value: 1 }],
        });
        const w = board(
          'W',
          x + 3,
          y + 3,
          580,
          60,
          {
            layoutWrapType: 'wrap',
            layoutGap: { rowGap: 10, columnGap: 10 },
            layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
            layoutItemHSizing: 'fill',
            layoutItemVSizing: 'auto',
          },
          g.id,
        );
        const chips = [0, 1, 2, 3].map((n) =>
          kid(`chip${n}`, w, 170, 30, { layoutItemHSizing: 'fill', layoutItemMinW: 150 }),
        );
        (g as unknown as Rec)['layoutGridCells'] = Object.fromEntries([gridCell(1, 1, w.id)]);
        return built(g, [w, ...chips], { nested: true });
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// comparison

/**
 * What Penpot 2.21 lays out differently from 2.20: min / max on a board that
 * fits its content, percent and 0fr tracks, a grid that fills a grid cell,
 * `space-between` with one track or line, uneven `simple` padding, and a
 * child narrower than its left + right constraints. Each version is compared
 * with its own rules.
 */
function limitCases(): Case[] {
  const pad = { p1: 10, p2: 10, p3: 10, p4: 10 };
  const gap8 = { rowGap: 8, columnGap: 8 };
  const gapEdit = (name: string): Edit => ({
    ours: setProps(name, { layoutGap: { rowGap: 14, columnGap: 14 } }),
    editor: layoutEd(name, { 'layout-gap': { 'row-gap': 14, 'column-gap': 14 } }),
  });
  const hug = { layoutItemHSizing: 'auto', layoutItemVSizing: 'auto' };
  /** A hugging flex board with three children. */
  const hugging = (name: string, dir: 'row' | 'column', o: Rec, edit?: Edit): Case => ({
    name,
    build: (x, y) => {
      const r = board('B', x, y, 200, 120, {
        layoutFlexDir: dir,
        layoutGap: gap8,
        layoutPadding: pad,
        ...hug,
        ...o,
      });
      return built(r, [kid('a', r, 60, 30), kid('b', r, 50, 40), kid('c', r, 70, 20)]);
    },
    edit: edit ?? gapEdit('B'),
  });
  /** A grid, its children one per cell in reading order. */
  const gridOf = (
    name: string,
    size: [number, number],
    columns: Rec[],
    rows: Rec[],
    kids: Array<[number, number, Rec?]>,
    o: Rec,
  ): Case => ({
    name,
    build: (x, y) => {
      const g = grid('G', x, y, size[0], size[1], {
        layoutGap: gap8,
        layoutPadding: pad,
        layoutGridColumns: columns,
        layoutGridRows: rows,
        ...o,
      });
      const list = kids.map(([w, h, k], i) => kid(`k${i}`, g, w, h, k));
      (g as unknown as Rec)['layoutGridCells'] = Object.fromEntries(
        list.map((k, i) =>
          gridCell(Math.floor(i / columns.length) + 1, (i % columns.length) + 1, k.id),
        ),
      );
      return built(g, list);
    },
    edit: gapEdit('G'),
  });
  const auto = { type: 'auto', value: 1 };
  const fr = (value: number) => ({ type: 'flex', value });
  return [
    hugging('hug row with a min width and height', 'row', {
      layoutItemMinW: 300,
      layoutItemMinH: 90,
      layoutJustifyContent: 'center',
      layoutAlignItems: 'center',
    }),
    hugging('hug row with a max width', 'row', { layoutItemMaxW: 150 }),
    hugging(
      'hug row given a min width',
      'row',
      { layoutJustifyContent: 'end' },
      {
        ours: setProps('B', { layoutItemMinW: 280 }),
        editor: (b) => [
          `${SL}.update_layout_child(P.c.vector(${u(b.ids['B']!)}), ${clj({ 'layout-item-min-w': 280 })})`,
        ],
      },
    ),
    hugging('hug wrap row with a max width', 'row', {
      layoutItemMaxW: 160,
      layoutWrapType: 'wrap',
    }),
    hugging(
      'hug column with a min height, a child grows past it',
      'column',
      { layoutItemMinH: 140, layoutJustifyContent: 'end' },
      { ours: resize('b', undefined, 90), editor: resizeEd('b', undefined, 90) },
    ),
    hugging('uneven simple padding', 'row', {
      layoutPadding: { p1: 6, p2: 20, p3: 30, p4: 40 },
      layoutPaddingType: 'simple',
    }),
    hugging('row wrap, one line, content space-between', 'row', {
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
      width: 300,
      height: 160,
      layoutWrapType: 'wrap',
      layoutAlignContent: 'space-between',
    }),
    gridOf(
      'hug grid with a max width',
      [200, 100],
      [auto, auto],
      [auto],
      [
        [90, 30],
        [80, 30],
      ],
      { ...hug, layoutItemMaxW: 140 },
    ),
    gridOf(
      'hug grid with a min width and fr columns',
      [200, 100],
      [fr(1), fr(1)],
      [auto],
      [
        [50, 30],
        [40, 30, { layoutItemHSizing: 'fill' }],
      ],
      { ...hug, layoutItemMinW: 260 },
    ),
    {
      // before, the percentage is of the size it gives the board: every update shrinks it again
      penpot: '>=2.21',
      ...gridOf(
        'hug grid with a percent column',
        [200, 100],
        [{ type: 'percent', value: 50 }, auto],
        [auto],
        [
          [50, 30],
          [40, 30],
        ],
        hug,
      ),
    },
    gridOf(
      'grid with a 0fr column',
      [300, 100],
      [fr(0), fr(1)],
      [auto],
      [
        [50, 30],
        [40, 30, { layoutItemHSizing: 'fill' }],
      ],
      {},
    ),
    gridOf(
      'grid with one auto column, content space-between',
      [300, 160],
      [auto],
      [auto],
      [[50, 30]],
      { layoutJustifyContent: 'space-between', layoutAlignContent: 'space-between' },
    ),
    gridOf(
      'grid children centred and at the end with margins',
      [300, 160],
      [fr(1), fr(1)],
      [fr(1)],
      [
        [50, 30, { layoutItemMargin: { m1: 4, m2: 10, m3: 12, m4: 20 } }],
        [40, 30, { layoutItemMargin: { m1: 6, m2: 6, m3: 6, m4: 6 } }],
      ].map(([w, h, o], i) => [
        w as number,
        h as number,
        {
          ...(o as Rec),
          layoutItemMarginType: 'multiple',
          layoutItemAlignSelf: i ? 'end' : 'center',
        },
      ]),
      { layoutJustifyItems: 'center', layoutAlignItems: 'end' },
    ),
    {
      name: 'fill grid inside an auto grid column',
      build: (x, y) => {
        const g = grid('G', x, y, 360, 200, {
          layoutGap: gap8,
          layoutPadding: pad,
          layoutGridColumns: [auto, fr(1)],
          layoutGridRows: [auto],
        });
        const inner = grid(
          'I',
          x + 3,
          y + 3,
          60,
          40,
          {
            layoutGap: gap8,
            layoutPadding: pad,
            layoutGridColumns: [auto, auto],
            layoutGridRows: [auto],
            layoutItemHSizing: 'fill',
            layoutItemVSizing: 'fill',
          },
          g.id,
        );
        const a = kid('a', inner, 70, 30);
        const b = kid('b', inner, 50, 40);
        const c = kid('c', g, 40, 20);
        (inner as unknown as Rec)['layoutGridCells'] = Object.fromEntries([
          gridCell(1, 1, a.id),
          gridCell(1, 2, b.id),
        ]);
        (g as unknown as Rec)['layoutGridCells'] = Object.fromEntries([
          gridCell(1, 1, inner.id),
          gridCell(1, 2, c.id),
        ]);
        return built(g, [inner, c, a, b], { nested: true });
      },
      edit: gapEdit('G'),
    },
    ...(
      [
        ['a group', {}, {}],
        ['a group kept to the right', { constraintsH: 'right', constraintsV: 'bottom' }, {}],
        ['a group that stretches', { constraintsH: 'leftright', constraintsV: 'scale' }, {}],
        [
          'a group that stretches, its layers with constraints',
          { constraintsH: 'leftright' },
          { constraintsH: 'right', constraintsV: 'top' },
        ],
      ] as Array<[string, Rec, Rec]>
    ).flatMap(([what, own, inner]) =>
      [false, true].map(
        (flex): Case => ({
          name: `${what} in a resized ${flex ? 'flex row' : 'board'}`,
          build: (x, y) => {
            const r = board('B', x, y, 200, 100, flex ? { layoutPadding: pad } : { layout: null });
            const g = Object.assign(
              group({
                id: id(),
                name: 'g',
                x: x + 10,
                y: y + 10,
                width: 90,
                height: 40,
                parentId: r.id,
                frameId: r.id,
              }),
              own,
            );
            const leaf = (name: string, dx: number, o: Rec) =>
              rect({
                id: id(),
                name,
                x: x + 10 + dx,
                y: y + 10,
                width: 30,
                height: 40,
                parentId: g.id,
                frameId: r.id,
                ...o,
              });
            return built(r, [g, leaf('a', 0, {}), leaf('b', 60, inner)]);
          },
          edit: { ours: resize('B', 260), editor: resizeEd('B', 260) },
        }),
      ),
    ),
    {
      name: 'left + right constraints in a board narrower than them',
      // the WASM renderer of 2.20 mirrors the child; its CLJS geometry does as 2.21
      ...(oracleRenderer() === 'svg' ? {} : { penpot: '>=2.21' }),
      build: (x, y) => {
        const r = board('B', x, y, 200, 100, { layout: null });
        const a = rect({
          id: id(),
          name: 'a',
          x: x + 80,
          y: y + 40,
          width: 40,
          height: 30,
          parentId: r.id,
          frameId: r.id,
          constraintsH: 'leftright',
          constraintsV: 'topbottom',
        });
        return built(r, [a]);
      },
      edit: { ours: resize('B', 120), editor: resizeEd('B', 120) },
    },
  ];
}

function geomDiff(o: Objects, t: Objects, a: string, b: string, out: string[], path = ''): void {
  const sa = o[a];
  const sb = t[b];
  if (!sa || !sb) {
    out.push(`${path}: missing (${!sa ? 'ours' : 'editor'})`);
    return;
  }
  const label = `${path}${path ? '/' : ''}${String(sa['name'])}`;
  if (sa['name'] !== sb['name'])
    out.push(`${label}: name ${String(sa['name'])} ≠ ${String(sb['name'])}`);
  for (const k of ['layoutItemHSizing', 'layoutItemVSizing']) {
    if ((sa[k] ?? 'fix') !== (sb[k] ?? 'fix'))
      out.push(`${label}.${k}: ${String(sa[k])} ≠ ${String(sb[k])}`);
  }
  const ra = sa['selrect'] as Rec;
  const rb = sb['selrect'] as Rec;
  for (const k of ['x', 'y', 'width', 'height']) {
    const d = Math.abs(Number(ra[k]) - Number(rb[k]));
    if (!(d <= 0.01))
      out.push(`${label}.${k}: ${Number(ra[k]).toFixed(3)} ≠ ${Number(rb[k]).toFixed(3)}`);
  }
  const pa = (sa['points'] as Rec[]) ?? [];
  const pb = (sb['points'] as Rec[]) ?? [];
  pa.forEach((p, i) => {
    const q = pb[i];
    if (!q) return;
    if (
      Math.abs(Number(p['x']) - Number(q['x'])) > 0.01 ||
      Math.abs(Number(p['y']) - Number(q['y'])) > 0.01
    )
      out.push(`${label}.points[${i}]`);
  });
  const ka = (sa['shapes'] as string[] | undefined) ?? [];
  const kb = (sb['shapes'] as string[] | undefined) ?? [];
  if (ka.length !== kb.length) out.push(`${label}: ${ka.length} children ≠ ${kb.length}`);
  // same ids in both files; shapes only one side has (created by the edit) pair in order
  const restA = ka.filter((x) => !kb.includes(x));
  const restB = kb.filter((x) => !ka.includes(x));
  for (const x of ka) if (kb.includes(x)) geomDiff(o, t, x, x, out, label);
  for (let i = 0; i < Math.min(restA.length, restB.length); i++)
    geomDiff(o, t, restA[i]!, restB[i]!, out, label);
  const orderA = ka.map((x) => String(o[x]?.['name']));
  const orderB = kb.map((x) => String(t[x]?.['name']));
  if (orderA.join('|') !== orderB.join('|'))
    out.push(`${label}: order ${orderA.join(',')} ≠ ${orderB.join(',')}`);
}

// ---------------------------------------------------------------------------

describe.skipIf(!enabled || !devBuild)('layout engine vs the Penpot editor', () => {
  let client: PenpotClient;
  let store: ReplicaStore;
  let oracle: PenpotOracle;
  let O: Uuid;
  let T: Uuid;
  let pageO: Uuid;
  let pageT: Uuid;
  let files: ReturnType<typeof trackFiles> | undefined;
  const builtCases: Built[] = [];
  const extras: Record<Side, Extra[]> = { O: [], T: [] };
  let measure: TextMeasurer;
  /** How the engine lays out: the oracle editor's renderer. */
  let renderer: EditorRenderer = 'wasm';
  const report: string[] = [];
  /** Our one-shot reflow of the stale state (parity test). */
  let oursParity: Objects | null = null;

  async function objs(f: Uuid, page: Uuid): Promise<Objects> {
    return (await client.getFile(f)).data.pagesIndex[page]!.objects as unknown as Objects;
  }

  async function editor(file: Uuid, page: Uuid, events: string[]): Promise<void> {
    await oracle.open(file, page);
    for (const e of events) await oracle.emit(e);
  }

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    store = new ReplicaStore(client);
    const teamId = await resolveTeamId(CONF);
    const want = oracleRenderer();
    renderer = want === 'profile' ? await client.editorRenderer(teamId as Uuid) : want;
    report.push(`renderer ${renderer} (oracle ${want})`);
    measure = (inputs, o) =>
      measureTexts(inputs as never, {
        baseUrl: CONF.baseUrl,
        token: CONF.token(),
        renderer: o?.renderer ?? renderer,
      }) as never;
    oracle = new PenpotOracle({
      baseUrl: CONF.baseUrl,
      token: CONF.token(),
      teamId,
      timeoutMs: 60_000,
    });
    // files of killed earlier runs (older than 1 h)
    for (const f of await client.getProjectFiles(CONF.projectId as Uuid)) {
      const m = /^conformance-layout-(ours|theirs)-(.+)$/.exec(f.name);
      if (m && Date.now() - Date.parse(m[2]!) > 3_600_000)
        await client.deleteFile(f.id).catch(() => undefined);
    }
    files = trackFiles(client);
    const stamp = new Date().toISOString();
    O = (await client.createFile(CONF.projectId as Uuid, `conformance-layout-ours-${stamp}`)).id;
    files.add(O);
    T = (await client.createFile(CONF.projectId as Uuid, `conformance-layout-theirs-${stamp}`)).id;
    files.add(T);
    pageO = (await client.getFile(O)).data.pages[0]!;
    pageT = (await client.getFile(T)).data.pages[0]!;
    CASES.forEach((c, i) => builtCases.push(c.build((i % 8) * 480, Math.floor(i / 8) * 480)));
    for (const [f, page] of [
      [O, pageO],
      [T, pageT],
    ] as const) {
      const file = await client.getFile(f);
      const changes = builtCases.flatMap((b) =>
        b.shapes.map(
          (s) =>
            ({
              type: 'add-obj',
              pageId: page,
              id: s.id,
              obj: (() => {
                const o = structuredClone(s) as unknown as Rec;
                if ('shapes' in o) o['shapes'] = [];
                return o;
              })(),
              parentId: s.parentId,
              frameId: s.frameId,
            }) as unknown as Change,
        ),
      );
      await client.updateFile({
        fileId: f,
        revn: file.revn,
        vern: file.vern,
        features: file.features,
        changes,
      });
    }
    // per-case planner setup (components, copies) on both sides
    for (const [side, f, page] of [
      ['O', O, pageO],
      ['T', T, pageT],
    ] as const) {
      const io: SetupIo = {
        write: async (build) => {
          const plan = build(await store.get(f, { force: true }));
          const res = await executeWrite({
            client,
            store,
            fileId: f,
            plan,
            journal: null,
            lock: false,
            layout: { renderer },
          });
          expect(res.status, JSON.stringify(res.warnings)).toBe('written');
          return plan;
        },
      };
      for (let i = 0; i < CASES.length; i++) {
        const setup = CASES[i]!.setup;
        extras[side][i] = setup ? await setup(io, page, builtCases[i]!) : {};
      }
    }
    await oracle.start();
  }, 180_000);

  // (vitest hands the suite as the 2nd argument; the 1st must be destructured)
  // oxlint-disable-next-line no-empty-pattern
  afterAll(async ({}, suite) => {
    // a known diff whose case/check never ran its comparison (renamed?)
    const unchecked = suiteLeftTestsOut(suite) ? [] : known.unchecked();
    // throwaway files go whatever else fails
    try {
      await oracle?.stop();
    } finally {
      await files?.release();
    }
    if (report.length) {
      const dir = new URL('../../../../tmp/verify/layout/', import.meta.url);
      mkdirSync(dir, { recursive: true });
      writeFileSync(new URL('oracle-report.txt', dir), `${report.join('\n')}\n`);
    }
    expect(unchecked).toEqual([]);
  }, 120_000);

  it('solver parity from a stale state (editor :layout/update vs reflowBoards)', async () => {
    const stale = await client.getFile(O);
    const ours = structuredClone(stale);
    const res = await reflowBoards(
      ours,
      pageO,
      builtCases.map((b) => b.root),
      {
        measureText: measure,
        measureAllTexts: true,
        renderer,
      },
    );
    const { applyChanges } = await import('../apply/index.ts');
    applyChanges(ours, res.changes);
    await editor(T, pageT, [layoutUpdate(builtCases.map((b) => b.root))]);
    expect(oracle.errors).toEqual([]);
    const theirs = await objs(T, pageT);
    const o = ours.data.pagesIndex[pageO]!.objects as unknown as Objects;
    oursParity = o;
    const failures: string[] = [];
    CASES.forEach((c, i) => {
      const b = builtCases[i]!;
      const raw: string[] = [];
      geomDiff(o, theirs, b.root, b.root, raw);
      const out = [...known.take(c.name, raw, 'parity'), ...known.gone(c.name, 'parity')];
      const label = out.length
        ? b.nested
          ? 'DIFF(nested)'
          : 'FAIL'
        : raw.length
          ? 'KNOWN'
          : 'ok  ';
      report.push(
        `parity  ${label} ${c.name}${raw.length || out.length ? `: ${[...out, ...raw].slice(0, 6).join('; ')}` : ''}`,
      );
      if (out.length && !b.nested) failures.push(`${c.name}: ${out.slice(0, 6).join('; ')}`);
    });
    expect(failures).toEqual([]);
  }, 300_000);

  // The edit comparison runs in phases (one test each, sharing this state) so
  // each has its own time budget and a slow phase shows in the timings.
  let editsReady = false;

  it('edits: same start (the editor lays out both files)', async () => {
    // twice: from a stale state the editor lays a parent out once per update,
    // so a nested hug needs a second one to settle
    const roots = builtCases.map((b) => b.root);
    await editor(O, pageO, [layoutUpdate(roots), layoutUpdate(roots)]);
    await editor(T, pageT, [layoutUpdate(roots), layoutUpdate(roots)]);
    const startO = await objs(O, pageO);
    const startT = await objs(T, pageT);
    const startDiff: string[] = [];
    builtCases.forEach((b) => geomDiff(startO, startT, b.root, b.root, startDiff));
    report.push(...startDiff.map((d) => `start   DIFF ${d}`));
    expect(startDiff).toEqual([]);
    // Nested cases: the editor needed a second update to settle; our single
    // reflow must already be that settled state.
    if (oursParity) {
      const settled: string[] = [];
      builtCases.forEach((b, i) => {
        if (!b.nested) return;
        const raw: string[] = [];
        geomDiff(oursParity!, startT, b.root, b.root, raw);
        const name = CASES[i]!.name;
        const out = [...known.take(name, raw, 'settled'), ...known.gone(name, 'settled')];
        const label = out.length ? 'FAIL' : raw.length ? 'KNOWN' : 'ok  ';
        report.push(
          `settled ${label} ${name}${raw.length || out.length ? `: ${[...out, ...raw].slice(0, 6).join('; ')}` : ''}`,
        );
        settled.push(...out);
      });
      expect(settled).toEqual([]);
    }
    editsReady = true;
  }, 300_000);

  it('edits: our engine writes each case', async () => {
    expect(editsReady, 'the same-start phase failed').toBe(true);
    for (let i = 0; i < CASES.length; i++) {
      const c = CASES[i]!;
      if (!c.edit) continue;
      const file = await store.get(O, { force: true });
      const plan = await c.edit.ours(file, pageO, builtCases[i]!, extras.O[i]!);
      const res = await executeWrite({
        client,
        store,
        fileId: O,
        plan,
        journal: null,
        lock: false,
        layout: { measureText: measure, renderer },
      });
      expect(res.status, `${c.name}: ${JSON.stringify(res.warnings)}`).toBe('written');
      report.push(
        `ours    ${c.name}: layout ${JSON.stringify(res.plan.layout ?? null)}${[...res.plan.warnings, ...(res.warnings ?? [])].map((w) => ` | ${w}`).join('')}`,
      );
    }
  }, 600_000);

  it('edits: the editor does each case (planner steps)', async () => {
    expect(editsReady, 'the same-start phase failed').toBe(true);
    // planner steps without our layout pass, then the editor
    for (let i = 0; i < CASES.length; i++) {
      const theirs = CASES[i]!.edit?.theirs;
      if (!theirs) continue;
      const file = await store.get(T, { force: true });
      const plan = await theirs(file, pageT, builtCases[i]!, extras.T[i]!);
      const created = (plan as { results?: Array<{ created: Uuid[] }> }).results?.[0]?.created[0];
      if (created) extras.T[i]!['created'] = created;
      const res = await executeWrite({
        client,
        store,
        fileId: T,
        plan,
        journal: null,
        lock: false,
        layout: false,
      });
      expect(res.status, `${CASES[i]!.name} (theirs): ${JSON.stringify(res.warnings)}`).toBe(
        'written',
      );
    }
  }, 300_000);

  // The editor's events, half the cases per session (each event waits for the
  // editor to go idle, so one session for all of them nears a test's budget).
  const half = Math.ceil(CASES.length / 2);
  for (const [part, from, to] of [
    ['first half', 0, half],
    ['second half', half, CASES.length],
  ] as const) {
    it(`edits: the editor does each case (${part})`, async () => {
      expect(editsReady, 'the same-start phase failed').toBe(true);
      const events = CASES.slice(from, to).flatMap((c, k) =>
        c.edit ? c.edit.editor(builtCases[from + k]!, extras.T[from + k]!) : [],
      );
      await editor(T, pageT, events);
      expect(oracle.errors).toEqual([]);
      if (to < CASES.length) return;
      // Text edits: the headless editor re-measures a text whose content
      // changed when the file is opened again (its size heal), then lays it
      // out. The heal waits for the fonts, so an opening can miss it: open
      // the file until no text of the cases is left without position data
      // and an opening changes nothing more (at least two, at most six), and
      // report how many it took.
      const roots = new Set(builtCases.map((b) => b.root as string));
      const unhealed = (o: Objects) =>
        Object.values(o).filter((x) => {
          if (x['type'] !== 'text') return false;
          let p = x['parentId'] as string | undefined;
          while (p && !roots.has(p) && o[p] && p !== o[p]!['parentId'])
            p = o[p]!['parentId'] as string;
          const pd = x['positionData'] as unknown[] | null | undefined;
          return !!p && roots.has(p) && !(pd && pd.length);
        }).length;
      let before = JSON.stringify(await objs(T, pageT));
      let openings = 0;
      let left = 0;
      for (; openings < 6; ) {
        await editor(T, pageT, []);
        await oracle.waitIdle(3000);
        openings++;
        const o = await objs(T, pageT);
        const after = JSON.stringify(o);
        left = unhealed(o);
        if (openings >= 2 && left === 0 && after === before) break;
        before = after;
      }
      report.push(
        `reopen  ${openings} openings for the text heal (texts left without position data: ${left})`,
      );
    }, 600_000);
  }

  it('edits: our engine vs the editor, case by case', async () => {
    expect(editsReady, 'the same-start phase failed').toBe(true);
    const o = await objs(O, pageO);
    const t = await objs(T, pageT);
    const failures: string[] = [];
    CASES.forEach((c, i) => {
      if (!c.edit) return;
      const b = builtCases[i]!;
      const raw: string[] = [];
      geomDiff(o, t, b.root, b.root, raw);
      const out = [...known.take(c.name, raw, 'edit'), ...known.gone(c.name, 'edit')];
      const label = out.length ? 'FAIL' : raw.length ? 'KNOWN' : 'ok  ';
      report.push(
        `edit    ${label} ${c.name}${raw.length || out.length ? `: ${[...out, ...raw].slice(0, 6).join('; ')}` : ''}`,
      );
      if (out.length) failures.push(`${c.name}: ${out.slice(0, 6).join('; ')}`);
    });
    expect(failures).toEqual([]);
  }, 120_000);
});
