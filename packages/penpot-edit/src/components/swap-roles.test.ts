/**
 * Swaps that keep overrides by role, not only by name path (deliberate
 * differences from Penpot, see swap.ts `keepTouched` / `sizeToKeep`), copy
 * resizes that follow the children's constraints, and text kept across a
 * variant switch whose mains differ in text and style.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { simulate } from '../simulate.ts';
import { planTokens } from '../tokens/index.ts';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../types.ts';
import {
  planCombineAsVariants,
  planCreateComponent,
  planInstantiate,
  planOverride,
  planSwap,
  planSwitchVariant,
} from './index.ts';

type Rec = Record<string, any>;

const strokes = (c: string) => [
  {
    strokeColor: c,
    strokeOpacity: 1,
    strokeWidth: 2,
    strokeStyle: 'solid',
    strokeAlignment: 'center',
  },
];
const INK = '#0F1A20';
const ACCENT = '#126F69';

function apply(file: ReplicaFile, plan: WritePlan): ReplicaFile {
  const sim = simulate(file, plan.changes);
  expect(sim.hazards).toEqual([]);
  expect(sim.structure).toEqual([]);
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  const back = structuredClone(post);
  applyChanges(back, plan.inverse);
  expect(compareReplicas(back, file)).toEqual([]);
  return post;
}

/**
 * An icon as the trial built them: `Icon / <name>` (24×24) > board `<name>`
 * > `paths` glyphs named "path", strokes tokenized, scale constraints.
 */
function icon(name: string, x: number, paths: number, size = 24): Shape[] {
  const outer = frame({ name: `Icon / ${name}`, x, y: 0, width: size, height: size, fills: [] });
  const inner = frame({
    name,
    x,
    y: 0,
    width: size,
    height: size,
    fills: [],
    parentId: outer.id,
    frameId: outer.id,
    constraintsH: 'scale',
    constraintsV: 'scale',
  });
  const glyphs = Array.from({ length: paths }, (_, i) =>
    rect({
      name: 'path',
      x: x + 2 + i * 10,
      y: 2,
      width: 10,
      height: 20,
      parentId: inner.id,
      frameId: inner.id,
      fills: [],
      strokes: strokes(INK),
      appliedTokens: { strokeColor: 'color.text' },
      constraintsH: 'scale',
      constraintsV: 'scale',
    }),
  );
  return [outer, inner, ...glyphs];
}

function component(file: ReplicaFile, pageId: Uuid, id: Uuid) {
  const p = planCreateComponent(file, { pageId, shapeIds: [id] });
  return { file: apply(file, p), componentId: p.componentId };
}

const kids = (o: Rec, id: Uuid): Rec[] => (o[id]['shapes'] as Uuid[]).map((k) => o[k]);
const box = (s: Rec) => ({
  x: Math.round(s['selrect'].x * 100) / 100,
  y: Math.round(s['selrect'].y * 100) / 100,
  w: Math.round(s['selrect'].width * 100) / 100,
  h: Math.round(s['selrect'].height * 100) / 100,
});

/** Icons Wind (1 path), Swell (2 paths), Big (32 px); a Stat card main with an 18 px accent Wind; a copy of it. */
function statKit() {
  let file: ReplicaFile = makeFile();
  const pageId = (file as Rec)['pageId'] as Uuid;
  const wind = icon('Wind', 500, 1);
  const swell = icon('Swell', 600, 2);
  const big = icon('Big', 700, 1, 32);
  const stat = frame({ name: 'Stat', x: 0, y: 0, width: 200, height: 80 });
  seed(file, pageId, [...wind, ...swell, ...big, stat]);
  const ids: Record<string, Uuid> = {};
  for (const [k, s] of [
    ['wind', wind[0]!],
    ['swell', swell[0]!],
    ['big', big[0]!],
  ] as const) {
    const c = component(file, pageId, s.id);
    file = c.file;
    ids[k] = c.componentId;
  }
  const nested = planInstantiate(file, null, ids['wind']!, {
    pageId,
    parentId: stat.id,
    x: 8,
    y: 8,
  });
  file = apply(file, nested);
  ids['mainIcon'] = nested.copyId;
  // the slot in the main: 18 px, accent (the trial's `width:18px;color:var(--color-accent)`)
  file = apply(file, planOverride(file, nested.copyId, { width: 18, height: 18 }));
  let o = objectsOf(file, pageId);
  const glyph = kids(o, kids(o, nested.copyId)[0]!['id'])[0]!;
  file = apply(
    file,
    planOverride(file, glyph['id'], {
      strokes: strokes(ACCENT),
      appliedTokens: { strokeColor: 'color.accent' },
    }),
  );
  const s = component(file, pageId, stat.id);
  file = s.file;
  ids['stat'] = s.componentId;
  const copy = planInstantiate(file, null, ids['stat']!, { pageId, x: 0, y: 400 });
  file = apply(file, copy);
  ids['copy'] = copy.copyId;
  o = objectsOf(file, pageId);
  ids['icon'] = kids(o, copy.copyId).find((k) => k['componentId'] === ids['wind'])!['id'];
  return { file, pageId, ids };
}

describe('resizing a copy applies its children’s constraints', () => {
  it('scale constraints scale the inner board and the glyph; no warning', () => {
    let file: ReplicaFile = makeFile();
    const pageId = (file as Rec)['pageId'] as Uuid;
    const wind = icon('Wind', 500, 1);
    seed(file, pageId, wind);
    const c = component(file, pageId, wind[0]!.id);
    file = c.file;
    const copy = planInstantiate(file, null, c.componentId, { pageId, x: 0, y: 0 });
    file = apply(file, copy);
    const plan = planOverride(file, copy.copyId, { width: 18, height: 18 });
    expect(plan.warnings.filter((w) => /resized|constraints/.test(w))).toEqual([]);
    file = apply(file, plan);
    const o = objectsOf(file, pageId);
    const inner = kids(o, copy.copyId)[0]!;
    expect(box(inner)).toEqual({ x: 0, y: 0, w: 18, h: 18 });
    expect(box(kids(o, inner['id'])[0]!)).toEqual({ x: 1.5, y: 1.5, w: 7.5, h: 15 });
    expect(inner['touched']).toContain('geometry-group');
  });

  it('left/top children keep their place and size (Penpot’s default constraints)', () => {
    let file: ReplicaFile = makeFile();
    const pageId = (file as Rec)['pageId'] as Uuid;
    const card = frame({ name: 'Card', x: 0, y: 0, width: 100, height: 50 });
    const dot = rect({
      name: 'Dot',
      x: 80,
      y: 10,
      width: 10,
      height: 10,
      parentId: card.id,
      frameId: card.id,
    });
    const bar = rect({
      name: 'Bar',
      x: 0,
      y: 40,
      width: 100,
      height: 10,
      parentId: card.id,
      frameId: card.id,
      constraintsH: 'leftright',
      constraintsV: 'bottom',
    });
    seed(file, pageId, [card, dot, bar]);
    const c = component(file, pageId, card.id);
    file = c.file;
    const copy = planInstantiate(file, null, c.componentId, { pageId, x: 0, y: 200 });
    file = apply(file, copy);
    file = apply(file, planOverride(file, copy.copyId, { width: 200, height: 80 }));
    const o = objectsOf(file, pageId);
    const [d, b] = kids(o, copy.copyId);
    expect(box(d!)).toEqual({ x: 80, y: 210, w: 10, h: 10 });
    expect(box(b!)).toEqual({ x: 0, y: 270, w: 200, h: 10 });
  });
});

describe('swap keeps overrides by role', () => {
  it('nested icon swap: the 18 px size and the accent token stay, on every path', () => {
    const k = statKit();
    const plan = planSwap(k.file, [], k.ids['icon']!, k.ids['swell']!, { keepTouched: true });
    const post = apply(k.file, plan);
    const o = objectsOf(post, k.pageId);
    const head = o[k.ids['icon']!]!;
    expect(head['componentId']).toBe(k.ids['swell']);
    expect(box(head)).toEqual({ x: 8, y: 408, w: 18, h: 18 });
    const inner = kids(o, head['id'] as Uuid)[0]!;
    expect(box(inner)).toEqual({ x: 8, y: 408, w: 18, h: 18 });
    const paths = kids(o, inner['id']);
    expect(paths).toHaveLength(2);
    for (const p of paths) {
      expect(p['strokes']).toEqual(strokes(ACCENT));
      expect(p['appliedTokens']).toEqual({ strokeColor: 'color.accent' });
      expect(p['touched']).toContain('stroke-group');
    }
    expect(box(paths[1]!)).toEqual({ x: 17, y: 409.5, w: 7.5, h: 15 });
    expect(plan.warnings.filter((w) => /not kept/.test(w))).toEqual([]);
    const note = plan.diff.find((d) => d.id === k.ids['icon'])!.attrs!.join(' ');
    expect(note).toContain('the copy (size 18×18)');
    expect(note).toContain('"path" (strokes, token strokeColor)');
  });

  it('two paths back to one: the remaining path keeps the colour, the extra one is not warned', () => {
    const k = statKit();
    let file = apply(
      k.file,
      planSwap(k.file, [], k.ids['icon']!, k.ids['swell']!, { keepTouched: true }),
    );
    const plan = planSwap(file, [], k.ids['icon']!, k.ids['wind']!, { keepTouched: true });
    file = apply(file, plan);
    const o = objectsOf(file, k.pageId);
    const inner = kids(o, k.ids['icon']!)[0]!;
    const paths = kids(o, inner['id']);
    expect(paths).toHaveLength(1);
    expect(paths[0]!['strokes']).toEqual(strokes(ACCENT));
    expect(box(o[k.ids['icon']!]!)).toMatchObject({ w: 18, h: 18 });
    expect(plan.warnings.filter((w) => /not kept/.test(w))).toEqual([]);
  });

  it('a main of another size: Penpot’s rule (its size), the size loss is warned', () => {
    const k = statKit();
    const plan = planSwap(k.file, [], k.ids['icon']!, k.ids['big']!, { keepTouched: true });
    const post = apply(k.file, plan);
    const o = objectsOf(post, k.pageId);
    expect(box(o[k.ids['icon']!]!)).toMatchObject({ w: 32, h: 32 });
    expect(kids(o, kids(o, k.ids['icon']!)[0]!['id'])[0]!['strokes']).toEqual(strokes(ACCENT));
    expect(plan.warnings).toContainEqual(
      expect.stringMatching(/overrides on "Stat \/ Icon \/ Wind" not kept.*width/),
    );
  });

  it('a plain swap (keepTouched off) stays Penpot’s: main size and paint', () => {
    const k = statKit();
    const post = apply(k.file, planSwap(k.file, [], k.ids['icon']!, k.ids['swell']!));
    const o = objectsOf(post, k.pageId);
    expect(box(o[k.ids['icon']!]!)).toMatchObject({ w: 24, h: 24 });
    const inner = kids(o, k.ids['icon']!)[0]!;
    expect(kids(o, inner['id'])[0]!['strokes']).toEqual(strokes(INK));
  });
});

describe('variant switch keeps the label text when the mains differ in text and style', () => {
  function label(text: string, color: string, x: number, y: number, parentId: Uuid): Shape {
    const r: Rec = rect({
      name: 'Label',
      x,
      y,
      width: 80,
      height: 20,
      parentId,
      frameId: parentId,
    });
    for (const k of ['r1', 'r2', 'r3', 'r4', 'proportion', 'proportionLock', 'fills', 'strokes'])
      delete r[k];
    const leaf = {
      text,
      fontId: 'sourcesanspro',
      fontFamily: 'sourcesanspro',
      fontVariantId: 'regular',
      fontSize: '14',
      fontWeight: '400',
      fontStyle: 'normal',
      fills: [{ fillColor: color, fillOpacity: 1 }],
    };
    const { text: _t, ...attrs } = leaf;
    return {
      ...r,
      type: 'text',
      growType: 'fixed',
      content: {
        type: 'root',
        children: [
          { type: 'paragraph-set', children: [{ type: 'paragraph', ...attrs, children: [leaf] }] },
        ],
      },
    } as unknown as Shape;
  }

  it('keeps the letters with the new variant’s styles and says "text, restyled"', () => {
    let file: ReplicaFile = makeFile();
    const pageId = (file as Rec)['pageId'] as Uuid;
    const primary = frame({ name: 'Button / Primary', x: 0, y: 0, width: 120, height: 40 });
    const ghost = frame({ name: 'Button / Ghost', x: 0, y: 100, width: 120, height: 40 });
    seed(file, pageId, [
      primary,
      ghost,
      label('Primary', '#FFFFFF', 20, 10, primary.id),
      label('Ghost', '#075E78', 20, 110, ghost.id),
    ]);
    const a = component(file, pageId, primary.id);
    const b = component(a.file, pageId, ghost.id);
    file = apply(
      b.file,
      planCombineAsVariants(b.file, { pageId, mainIds: [primary.id, ghost.id] }),
    );
    const copy = planInstantiate(file, null, a.componentId, { pageId, x: 0, y: 600 });
    file = apply(file, copy);
    let o = objectsOf(file, pageId);
    const lbl = kids(o, copy.copyId)[0]!['id'] as Uuid;
    file = apply(file, planOverride(file, lbl, { text: 'See Pro features' }));
    const plan = planSwitchVariant(file, [], copy.copyId, {
      property: 'Property 1',
      value: 'Ghost',
    });
    file = apply(file, plan);
    o = objectsOf(file, pageId);
    const leaf = kids(o, copy.copyId)[0]!['content'].children[0].children[0].children[0];
    expect(leaf.text).toBe('See Pro features');
    expect(leaf.fills).toEqual([{ fillColor: '#075E78', fillOpacity: 1 }]);
    expect(plan.warnings.filter((w) => /not kept/.test(w))).toEqual([]);
    const note = plan.diff.find((d) => d.id === copy.copyId)!.attrs!.join(' ');
    expect(note).toContain('"Label" (text, restyled)');
  });
});

describe('override color (currentColor on a copy)', () => {
  function iconCopy() {
    let file: ReplicaFile = makeFile();
    const pageId = (file as Rec)['pageId'] as Uuid;
    applyChanges(
      file,
      planTokens(file, [
        {
          op: 'create-set',
          name: 'core',
          tokens: [{ name: 'color.accent', type: 'color', value: '#126f69' }],
        },
        { op: 'activate-set', set: 'core' },
      ]).changes,
    );
    const shapes = icon('Swell', 500, 2);
    // a hidden stroke and a gradient fill stay as they are
    (shapes[3] as Rec)['strokes'] = [...strokes(INK), { ...strokes(INK)[0], hidden: true }];
    (shapes[3] as Rec)['fills'] = [
      {
        fillOpacity: 1,
        fillColorGradient: {
          type: 'linear',
          startX: 0,
          startY: 0,
          endX: 1,
          endY: 1,
          width: 1,
          stops: [
            { color: '#000000', opacity: 1, offset: 0 },
            { color: '#ffffff', opacity: 1, offset: 1 },
          ],
        },
      },
    ];
    seed(file, pageId, shapes);
    const c = component(file, pageId, shapes[0]!.id);
    file = c.file;
    const copy = planInstantiate(file, null, c.componentId, { pageId, x: 0, y: 0 });
    file = apply(file, copy);
    return { file, pageId, copyId: copy.copyId };
  }

  it('a token name recolours every visible stroke of the paths inside and binds it', () => {
    const k = iconCopy();
    const plan = planOverride(k.file, k.copyId, { color: 'color.accent' });
    expect(plan.warnings).toEqual([]);
    const o = objectsOf(apply(k.file, plan), k.pageId);
    const paths = kids(o, kids(o, k.copyId)[0]!['id']);
    expect(paths[0]!['strokes']).toEqual(strokes('#126f69'));
    expect(paths[0]!['appliedTokens']).toEqual({ strokeColor: 'color.accent' });
    expect(paths[0]!['fills']).toEqual([]);
    expect((paths[1]!['strokes'] as Rec[]).map((s) => [s['strokeColor'], s['hidden']])).toEqual([
      ['#126f69', undefined],
      [INK, true],
    ]);
    expect((paths[1]!['fills'] as Rec[])[0]!['fillColorGradient']).toBeDefined();
  });

  it('a hex colour unbinds the stroke token; an unknown token is refused', () => {
    const k = iconCopy();
    const o = objectsOf(
      apply(k.file, planOverride(k.file, k.copyId, { color: '#ff00ff' })),
      k.pageId,
    );
    const p = kids(o, kids(o, k.copyId)[0]!['id'])[0]!;
    expect(p['strokes']).toEqual(strokes('#ff00ff'));
    expect(p['appliedTokens']).toEqual({});
    expect(() => planOverride(k.file, k.copyId, { color: 'nope.nope' })).toThrow(
      /neither a colour nor an active colour token/,
    );
  });

  it('a translucent paint keeps its opacity and is not linked to an opaque token (warned)', () => {
    const k = iconCopy();
    const o0 = objectsOf(k.file, k.pageId);
    const first = kids(o0, kids(o0, k.copyId)[0]!['id'])[0]!;
    // a 50 % duotone path, filled
    let file = apply(
      k.file,
      planOverride(k.file, first['id'], {
        strokes: [{ ...strokes(INK)[0], strokeOpacity: 0.5 }],
        fills: [{ fillColor: INK, fillOpacity: 0.5 }],
      }),
    );
    const plan = planOverride(file, k.copyId, { color: 'color.accent' });
    file = apply(file, plan);
    const o = objectsOf(file, k.pageId);
    const [half, full] = kids(o, kids(o, k.copyId)[0]!['id']);
    expect(half!['strokes']).toEqual([{ ...strokes('#126f69')[0], strokeOpacity: 0.5 }]);
    expect(half!['fills']).toEqual([{ fillColor: '#126f69', fillOpacity: 0.5 }]);
    expect(half!['appliedTokens'] ?? {}).toEqual({});
    expect(full!['appliedTokens']).toEqual({ strokeColor: 'color.accent' });
    expect(plan.warnings).toEqual([
      `"Icon / Swell": {color.accent} not linked to 1 layer(s) with translucent paint: translucent, not linked (a colour token would set the paint's opacity to 100%; a token with that alpha links); the colour was used`,
    ]);
  });
});

describe('variant switch: what the old variant’s own layers carried is not an override', () => {
  it('Primary (18 px Wind) → Ghost (18 px Swell): no warning about the old main’s icon', () => {
    let file: ReplicaFile = makeFile();
    const pageId = (file as Rec)['pageId'] as Uuid;
    const wind = icon('Wind', 500, 1);
    const swell = icon('Swell', 600, 2);
    const primary = frame({ name: 'Button / Primary', x: 0, y: 0, width: 120, height: 40 });
    const ghost = frame({ name: 'Button / Ghost', x: 0, y: 100, width: 120, height: 40 });
    seed(file, pageId, [...wind, ...swell, primary, ghost]);
    const w = component(file, pageId, wind[0]!.id);
    const sw = component(w.file, pageId, swell[0]!.id);
    file = sw.file;
    for (const [main, comp] of [
      [primary, w.componentId],
      [ghost, sw.componentId],
    ] as const) {
      const n = planInstantiate(file, null, comp, {
        pageId,
        parentId: main.id,
        x: 8,
        y: Number(main.y) + 11,
      });
      file = apply(file, n);
      file = apply(file, planOverride(file, n.copyId, { width: 18, height: 18 }));
    }
    const a = component(file, pageId, primary.id);
    const b = component(a.file, pageId, ghost.id);
    file = apply(
      b.file,
      planCombineAsVariants(b.file, { pageId, mainIds: [primary.id, ghost.id] }),
    );
    const copy = planInstantiate(file, null, a.componentId, { pageId, x: 0, y: 600 });
    file = apply(file, copy);
    const plan = planSwitchVariant(file, [], copy.copyId, {
      property: 'Property 1',
      value: 'Ghost',
    });
    expect(plan.warnings.filter((x) => /not kept/.test(x))).toEqual([]);
    const o = objectsOf(apply(file, plan), pageId);
    const head = kids(o, copy.copyId)[0]!;
    expect(head['componentId']).toBe(sw.componentId);
    expect(box(head)).toMatchObject({ w: 18, h: 18 });
  });
});

describe('swap keeps a whole-icon recolour', () => {
  /** Icon / Alert: two stroked paths and a filled "!" dot, all in the ink token. */
  function alertIcon(x: number): Shape[] {
    const shapes = icon('Alert', x, 2);
    const inner = shapes[1]!;
    const dot: Rec = rect({
      name: 'dot',
      x: x + 11,
      y: 18,
      width: 2,
      height: 2,
      parentId: inner.id,
      frameId: inner.id,
      fills: [{ fillColor: INK, fillOpacity: 1 }],
      strokes: [],
      appliedTokens: { fill: 'color.text' },
    });
    dot['type'] = 'circle';
    return [...shapes, dot as Shape];
  }

  /** The accent sits on the Stat main's nested Wind: the copy inherits it. */
  function kit() {
    const k = statKit();
    const alert = alertIcon(900);
    seed(k.file, k.pageId, alert);
    const c = component(k.file, k.pageId, alert[0]!.id);
    return { ...k, file: c.file, alert: c.componentId };
  }

  it('the inherited accent lands on every vector paint of the new icon, dot included', () => {
    const k = kit();
    const plan = planSwap(k.file, [], k.ids['icon']!, k.alert, { keepTouched: true });
    expect(plan.warnings.filter((w) => /not kept/.test(w))).toEqual([]);
    const o = objectsOf(apply(k.file, plan), k.pageId);
    const layers = kids(o, kids(o, k.ids['icon']!)[0]!['id']);
    expect(layers.map((l) => l['type'])).toEqual(['rect', 'rect', 'circle']);
    for (const p of layers.slice(0, 2)) {
      expect(p['strokes']).toEqual(strokes(ACCENT));
      expect(p['appliedTokens']).toEqual({ strokeColor: 'color.accent' });
    }
    expect(layers[2]!['fills']).toEqual([{ fillColor: ACCENT, fillOpacity: 1 }]);
    expect(layers[2]!['appliedTokens']).toEqual({ fill: 'color.accent' });
    expect(layers[2]!['touched']).toContain('fill-group');
    const note = plan.diff.find((d) => d.id === k.ids['icon'])!.attrs!.join(' ');
    expect(note).toContain('the colour color.accent (every vector layer)');
  });

  it('an explicit recolour follows in the same write (recolored): paint neither carried nor warned', () => {
    const k = kit();
    const plan = planSwap(k.file, [], k.ids['icon']!, k.alert, {
      keepTouched: true,
      recolored: true,
    });
    expect(plan.warnings.filter((w) => /not kept/.test(w))).toEqual([]);
    const o = objectsOf(apply(k.file, plan), k.pageId);
    const layers = kids(o, kids(o, k.ids['icon']!)[0]!['id']);
    // the new main's paint, for the caller's override to replace
    expect(layers[0]!['strokes']).toEqual(strokes(INK));
    expect(layers[2]!['fills']).toEqual([{ fillColor: INK, fillOpacity: 1 }]);
  });

  it('paint mixed across the layers keeps the per-layer rules; warnings name the copy', () => {
    const k = kit();
    let file = apply(
      k.file,
      planSwap(k.file, [], k.ids['icon']!, k.ids['swell']!, { keepTouched: true }),
    );
    let o = objectsOf(file, k.pageId);
    const second = kids(o, kids(o, k.ids['icon']!)[0]!['id'])[1]!;
    file = apply(file, planOverride(file, second['id'], { strokes: strokes('#FF0000') }));
    const plan = planSwap(file, [], k.ids['icon']!, k.alert, { keepTouched: true });
    o = objectsOf(apply(file, plan), k.pageId);
    const layers = kids(o, kids(o, k.ids['icon']!)[0]!['id']);
    expect(layers[0]!['strokes']).toEqual(strokes(ACCENT));
    expect(layers[1]!['strokes']).toEqual(strokes('#FF0000'));
    expect(layers[2]!['fills']).toEqual([{ fillColor: INK, fillOpacity: 1 }]);
    for (const w of plan.warnings.filter((x) => /not kept/.test(x)))
      expect(w).toMatch(/in "Stat \/ Icon \/ Swell"/);
  });
});
