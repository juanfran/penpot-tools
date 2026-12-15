/**
 * Variant switch: what the copy overrode itself (`own`) versus what the old
 * variant's main carries in its own layers (its design, which the new
 * variant replaces). Only the former is carried or warned about.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { simulate } from '../simulate.ts';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../types.ts';
import {
  planCombineAsVariants,
  planCreateComponent,
  planInstantiate,
  planOverride,
  planSwitchVariant,
} from './index.ts';

type Rec = Record<string, any>;

/** Apply a plan, then its inverse; the file must be back where it was. */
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

function label(o: Rec): Shape {
  const t: Rec = { ...rect({ name: 'Label', width: 80, height: 20, ...o }), type: 'text' };
  for (const k of ['r1', 'r2', 'r3', 'r4', 'proportion', 'proportionLock', 'fills', 'strokes'])
    delete t[k];
  const leaf = {
    text: 'Tag',
    fontId: 'sourcesanspro',
    fontFamily: 'sourcesanspro',
    fontVariantId: 'regular',
    fontSize: '14',
    fontWeight: '400',
    fontStyle: 'normal',
    fills: [{ fillColor: '#000000', fillOpacity: 1 }],
  };
  const { text: _t, ...attrs } = leaf;
  t['growType'] = 'fixed';
  t['content'] = {
    type: 'root',
    children: [
      { type: 'paragraph-set', children: [{ type: 'paragraph', ...attrs, children: [leaf] }] },
    ],
  };
  return t as unknown as Shape;
}

const kids = (o: Rec, id: string): Rec[] => (o[id]['shapes'] as string[]).map((k) => o[k]);
const leafText = (s: Rec) => s['content'].children[0].children[0].children[0].text;

/**
 * Tag (a board with one child), and Button / Primary, Button / Ghost: each
 * holds a Tag copy whose child the main overrides with `override(child, i)`.
 * Returns an untouched copy of Primary.
 */
function kit(child: (parentId: Uuid) => Shape, override: (i: number) => Rec) {
  let file: ReplicaFile = makeFile();
  const pageId = (file as Rec)['pageId'] as Uuid;
  const tagBoard = frame({ name: 'Tag', x: 500, y: 0, width: 100, height: 30 });
  seed(file, pageId, [tagBoard, child(tagBoard.id as Uuid)]);
  const tag = planCreateComponent(file, { pageId, shapeIds: [tagBoard.id as Uuid] });
  file = apply(file, tag);
  const primary = frame({ name: 'Button / Primary', x: 0, y: 0, width: 120, height: 40 });
  const ghost = frame({ name: 'Button / Ghost', x: 0, y: 100, width: 120, height: 40 });
  seed(file, pageId, [primary, ghost]);
  for (const [i, p] of [primary, ghost].entries()) {
    const c = planInstantiate(file, null, tag.componentId, {
      pageId,
      parentId: p.id as Uuid,
      x: Number(p['x']) + 5,
      y: Number(p['y']) + 5,
    });
    file = apply(file, c);
    const inner = kids(objectsOf(file, pageId), c.copyId)[0]!;
    file = apply(file, planOverride(file, inner['id'], override(i)));
  }
  const a = planCreateComponent(file, { pageId, shapeIds: [primary.id as Uuid] });
  file = apply(file, a);
  const b = planCreateComponent(file, { pageId, shapeIds: [ghost.id as Uuid] });
  file = apply(file, b);
  file = apply(file, planCombineAsVariants(file, { pageId, mainIds: [primary.id, ghost.id] }));
  const copy = planInstantiate(file, null, a.componentId, { pageId, x: 0, y: 600 });
  file = apply(file, copy);
  /** The copy's innermost layer (copy → Tag copy → child). */
  const inner = (f: ReplicaFile) => {
    const o = objectsOf(f, pageId);
    return kids(o, kids(o, copy.copyId)[0]!['id'])[0]!;
  };
  return { file, pageId, copyId: copy.copyId, inner };
}

const toGhost = (k: { file: ReplicaFile; copyId: Uuid }) =>
  planSwitchVariant(k.file, [], k.copyId, { property: 'Property 1', value: 'Ghost' });

describe('switch between mains that override a nested layer themselves', () => {
  it('an untouched copy shows the new variant’s text, not the old main’s', () => {
    const k = kit(
      (parentId) => label({ x: 510, y: 5, parentId, frameId: parentId }),
      (i) => ({ text: i === 0 ? 'Buy' : 'Learn' }),
    );
    expect(leafText(k.inner(k.file))).toBe('Buy');
    const plan = toGhost(k);
    const file = apply(k.file, plan);
    const t = k.inner(file);
    expect(leafText(t)).toBe('Learn');
    expect(t['touched'] ?? []).not.toContain('content-group');
    const note = plan.diff.find((d) => d.id === k.copyId)?.attrs ?? [];
    expect(note.join(' ')).not.toMatch(/restyled/);
    expect(plan.warnings.filter((w) => /not kept/.test(w))).toEqual([]);
  });

  it('a copy that changed the text itself still keeps it (restyled)', () => {
    const k = kit(
      (parentId) => label({ x: 510, y: 5, parentId, frameId: parentId }),
      (i) => ({ text: i === 0 ? 'Buy' : 'Learn' }),
    );
    const file0 = apply(k.file, planOverride(k.file, k.inner(k.file)['id'], { text: 'Mine' }));
    const file = apply(file0, toGhost({ file: file0, copyId: k.copyId }));
    expect(leafText(k.inner(file))).toBe('Mine');
  });

  it('an untouched copy takes the new variant’s token even when both colours match', () => {
    const fills = [{ fillColor: '#112233', fillOpacity: 1 }];
    const k = kit(
      (parentId) =>
        rect({
          name: 'Dot',
          x: 505,
          y: 5,
          width: 10,
          height: 10,
          parentId,
          frameId: parentId,
          fills: [{ fillColor: '#ffffff', fillOpacity: 1 }],
        }),
      (i) => ({ fills, appliedTokens: { fill: i === 0 ? 'color.a' : 'color.b' } }),
    );
    const plan = toGhost(k);
    const file = apply(k.file, plan);
    const d = k.inner(file);
    expect(d['appliedTokens']).toEqual({ fill: 'color.b' });
    expect(d['touched'] ?? []).not.toContain('fill-group');
  });

  it('a token the copy bound itself, same value on both sides, is still carried', () => {
    const fills = [{ fillColor: '#112233', fillOpacity: 1 }];
    const k = kit(
      (parentId) =>
        rect({ name: 'Dot', x: 505, y: 5, width: 10, height: 10, parentId, frameId: parentId }),
      () => ({ fills }),
    );
    const file0 = apply(
      k.file,
      planOverride(k.file, k.inner(k.file)['id'], { appliedTokens: { fill: 'color.mine' } }),
    );
    const file = apply(file0, toGhost({ file: file0, copyId: k.copyId }));
    expect(k.inner(file)['appliedTokens']).toEqual({ fill: 'color.mine' });
  });
});

describe('a text kept restyled takes the new variant’s text-style tokens', () => {
  function buttons(tokens: [Rec, Rec]) {
    let file: ReplicaFile = makeFile();
    const pageId = (file as Rec)['pageId'] as Uuid;
    const mains = ['Primary', 'Ghost'].map((n, i) => {
      const f = frame({ name: `Button / ${n}`, x: 0, y: i * 100, width: 120, height: 40 });
      const t = label({ x: 10, y: i * 100 + 10, parentId: f.id, frameId: f.id });
      const leaf = (t as Rec)['content'].children[0].children[0].children[0];
      leaf.text = n;
      if (Object.keys(tokens[i]!).length) (t as Rec)['appliedTokens'] = tokens[i];
      seed(file, pageId, [f, t]);
      return f;
    });
    const ids = mains.map((m) => {
      const p = planCreateComponent(file, { pageId, shapeIds: [m.id as Uuid] });
      file = apply(file, p);
      return p.componentId;
    });
    file = apply(file, planCombineAsVariants(file, { pageId, mainIds: mains.map((m) => m.id) }));
    const copy = planInstantiate(file, null, ids[0]!, { pageId, x: 0, y: 600 });
    file = apply(file, copy);
    const t = kids(objectsOf(file, pageId), copy.copyId)[0]!;
    file = apply(file, planOverride(file, t['id'], { text: 'Mine' }));
    const plan = toGhost({ file, copyId: copy.copyId });
    const post = apply(file, plan);
    return { t: kids(objectsOf(post, pageId), copy.copyId)[0]!, plan };
  }

  it('the new main’s textCase token stays', () => {
    const { t, plan } = buttons([{}, { textCase: 'case.upper' }]);
    expect(leafText(t)).toBe('Mine');
    expect(plan.diff.find((d) => d.id === t['parentId'])?.attrs?.join(' ')).toMatch(/restyled/);
    expect(t['appliedTokens']).toEqual({ textCase: 'case.upper' });
  });

  it('the old main’s textDecoration token does not come along', () => {
    const { t } = buttons([{ textDecoration: 'deco.under' }, {}]);
    expect(leafText(t)).toBe('Mine');
    expect(t['appliedTokens'] ?? {}).toEqual({});
  });
});

describe('switch keeping a resized copy’s size', () => {
  function icons(outer: Rec = {}) {
    let file: ReplicaFile = makeFile();
    const pageId = (file as Rec)['pageId'] as Uuid;
    const icon = (name: string, x: number) => {
      const box = frame({
        name: `Icon / ${name}`,
        x,
        y: 0,
        width: 24,
        height: 24,
        fills: [],
        ...outer,
      });
      const p = rect({
        name: 'path',
        x: x + 2,
        y: 2,
        width: 10,
        height: 20,
        parentId: box.id,
        frameId: box.id,
        constraintsH: 'scale',
        constraintsV: 'scale',
      });
      return [box, p];
    };
    const a = icon('A', 0);
    const b = icon('B', 100);
    seed(file, pageId, [...a, ...b]);
    const ca = planCreateComponent(file, { pageId, shapeIds: [a[0]!.id as Uuid] });
    file = apply(file, ca);
    const cb = planCreateComponent(file, { pageId, shapeIds: [b[0]!.id as Uuid] });
    file = apply(file, cb);
    file = apply(file, planCombineAsVariants(file, { pageId, mainIds: [a[0]!.id, b[0]!.id] }));
    const copy = planInstantiate(file, null, ca.componentId, { pageId, x: 0, y: 400 });
    file = apply(file, copy);
    file = apply(file, planOverride(file, copy.copyId, { width: 18, height: 18 }));
    return { file, pageId, copyId: copy.copyId };
  }

  it('a child moved inside the copy: the move is warned, not dropped silently', () => {
    const k = icons();
    const child = kids(objectsOf(k.file, k.pageId), k.copyId)[0]!;
    const file0 = apply(k.file, planOverride(k.file, child['id'], { x: Number(child['x']) + 5 }));
    const plan = planSwitchVariant(file0, [], k.copyId, { property: 'Property 1', value: 'B' });
    const file = apply(file0, plan);
    const o = objectsOf(file, k.pageId);
    expect(o[k.copyId]!['width']).toBeCloseTo(18);
    expect(kids(o, k.copyId)[0]!['x']).toBeCloseTo(Number(child['x']));
    expect(plan.warnings).toEqual([
      'overrides on "path" in "Icon" not kept in "Icon [Property 1=B]": position / size (the copy keeps its size: its layers take their constraint places)',
    ]);
  });

  it('in a flex copy the layout places the child: no warning', () => {
    const k = icons({ layout: 'flex', layoutFlexDir: 'row' });
    const child = kids(objectsOf(k.file, k.pageId), k.copyId)[0]!;
    // where the layout pass would have put it after the resize
    const file0 = apply(k.file, planOverride(k.file, child['id'], { x: Number(child['x']) + 5 }));
    const plan = planSwitchVariant(file0, [], k.copyId, { property: 'Property 1', value: 'B' });
    apply(file0, plan);
    expect(plan.warnings).toEqual([]);
  });

  it('only resized (children followed their constraints): no warning', () => {
    const k = icons();
    // the resize touched the child's geometry too, as in Penpot
    expect(kids(objectsOf(k.file, k.pageId), k.copyId)[0]!['touched']).toContain('geometry-group');
    const plan = planSwitchVariant(k.file, [], k.copyId, { property: 'Property 1', value: 'B' });
    apply(k.file, plan);
    expect(plan.warnings).toEqual([]);
  });
});

describe('switch of a copy with a fixed width in a flex column', () => {
  /** Buttons A (100 wide) and B (`bWidth`) as variants; a copy of A fixed to 260 in a flex column. */
  function fixed(bWidth: number, sizing: 'fix' | undefined = 'fix') {
    let file: ReplicaFile = makeFile();
    const pageId = (file as Rec)['pageId'] as Uuid;
    const a = frame({ name: 'Button / A', x: 0, y: 0, width: 100, height: 40 });
    const b = frame({ name: 'Button / B', x: 0, y: 100, width: bWidth, height: 40 });
    const column = frame({
      name: 'Copies',
      x: 400,
      y: 0,
      width: 400,
      height: 200,
      ...(sizing ? { layout: 'flex', layoutFlexDir: 'column', layoutAlignItems: 'start' } : {}),
    } as Rec);
    seed(file, pageId, [a, b, column]);
    const ca = planCreateComponent(file, { pageId, shapeIds: [a.id as Uuid] });
    file = apply(file, ca);
    const cb = planCreateComponent(file, { pageId, shapeIds: [b.id as Uuid] });
    file = apply(file, cb);
    file = apply(file, planCombineAsVariants(file, { pageId, mainIds: [a.id, b.id] }));
    const copy = planInstantiate(file, null, ca.componentId, {
      pageId,
      parentId: column.id as Uuid,
      x: 410,
      y: 10,
    });
    file = apply(file, copy);
    file = apply(
      file,
      planOverride(file, copy.copyId, {
        width: 260,
        ...(sizing ? { layoutItemHSizing: sizing } : {}),
      }),
    );
    const plan = planSwitchVariant(file, [], copy.copyId, { property: 'Property 1', value: 'B' });
    const o = objectsOf(apply(file, plan), pageId)[copy.copyId]!;
    return { plan, width: o['width'] as number, selrect: (o['selrect'] as Rec)['width'] as number };
  }

  // Penpot test-switch-with-layout-item-h-sizing-fix: the new variant's width
  it('variants of different widths: the new variant’s width, stored and warned alike', () => {
    const r = fixed(140);
    expect(r.width).toBeCloseTo(140);
    expect(r.selrect).toBeCloseTo(140);
    expect(r.plan.warnings.join('\n')).toMatch(
      /not kept .*width \(the two components differ in it\)/,
    );
  });

  it('variants of the same width: the 260 is kept, no warning', () => {
    const r = fixed(100);
    expect(r.width).toBeCloseTo(260);
    expect(r.selrect).toBeCloseTo(260);
    expect(r.plan.warnings).toEqual([]);
  });

  it('outside a layout: the new variant’s width, warned', () => {
    const r = fixed(140, undefined);
    expect(r.width).toBeCloseTo(140);
    expect(r.selrect).toBeCloseTo(140);
    expect(r.plan.warnings.join('\n')).toMatch(/not kept .*width/);
  });
});
