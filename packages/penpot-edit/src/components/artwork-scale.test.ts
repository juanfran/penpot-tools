/**
 * Icons as the markup import builds them (`Icon / Bell` board > the svg's
 * clipping board > paths): a main made of artwork gets `scale` constraints
 * so a copy sized to another px size scales its drawing (Penpot imports an
 * svg as a group, which always scales). A write whose resize leaves a
 * board's layers where they were (they no longer fit) says so.
 */
import { describe, expect, it } from 'vitest';
import { layoutFitWarnings } from '../lint/fit.ts';
import { planEdit } from '../ops/index.ts';
import { simulate } from '../simulate.ts';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import type { ReplicaFile, Shape, Uuid } from '../types.ts';
import { applied as apply } from '../testing/apply-plan.ts';
import { planCreateComponent, planInstantiate, planOverride } from './index.ts';

type Rec = Record<string, any>;

function bell(): Shape[] {
  const outer = frame({
    name: 'Icon / Bell',
    x: 500,
    y: 0,
    width: 24,
    height: 24,
    fills: [],
    showContent: true,
  });
  const svg = frame({
    name: 'Bell',
    x: 500,
    y: 0,
    width: 24,
    height: 24,
    fills: [],
    parentId: outer.id,
    frameId: outer.id,
  });
  const glyph = {
    ...rect({
      name: 'path',
      x: 503,
      y: 2,
      width: 18,
      height: 20,
      parentId: svg.id,
      frameId: svg.id,
      fills: [],
    }),
    type: 'path',
  } as unknown as Shape;
  return [outer, svg, glyph];
}

/** `fixed`: a main whose layers keep Penpot's default constraints, as in older files. */
function iconKit(opts: { fixed?: boolean } = {}) {
  let file: ReplicaFile = makeFile();
  const pageId = (file as Rec)['pageId'] as Uuid;
  const [outer, svg, glyph] = bell();
  seed(file, pageId, [outer!, svg!, glyph!]);
  const made = planCreateComponent(file, { pageId, shapeIds: [outer!.id as Uuid] });
  file = apply(file, made);
  if (opts.fixed)
    for (const l of [svg!, glyph!]) {
      const s = (objectsOf(file, pageId) as Rec)[l.id];
      delete s['constraintsH'];
      delete s['constraintsV'];
    }
  const copy = planInstantiate(file, null, made.componentId, { pageId, x: 0, y: 100 });
  file = apply(file, copy);
  const o = objectsOf(file, pageId) as Rec;
  const svgCopy = o[o[copy.copyId]['shapes'][0]];
  const glyphCopy = o[svgCopy['shapes'][0]];
  return { file, pageId, made, copyId: copy.copyId, svg, glyph, svgCopy, glyphCopy };
}

const box = (s: Rec) => {
  const r = s['selrect'];
  return [r.x, r.y, r.width, r.height].map((n: number) => Math.round(n * 100) / 100);
};

describe('artwork mains scale their layers', () => {
  it('creating the component turns the default constraints into scale, noted', () => {
    const k = iconKit();
    const o = objectsOf(k.file, k.pageId) as Rec;
    for (const id of [k.svg.id, k.glyph.id])
      expect(o[id]).toMatchObject({ constraintsH: 'scale', constraintsV: 'scale' });
    expect(k.made.diff.flatMap((d) => d.attrs ?? []).join(' ')).toMatch(/artwork.*scale/);
  });

  it('a copy resized to 18 px scales its drawing; nothing to warn', () => {
    const k = iconKit();
    const plan = planOverride(k.file, k.copyId, { width: 18, height: 18 });
    const post = simulate(k.file, plan.changes).post;
    const o = objectsOf(post, k.pageId) as Rec;
    expect(box(o[k.svgCopy['id']])).toEqual([0, 100, 18, 18]);
    expect(box(o[k.glyphCopy['id']])).toEqual([2.25, 101.5, 13.5, 15]);
    expect(layoutFitWarnings(k.file, post, plan.changes)).toEqual([]);
  });

  it('a board with a text is not artwork: its constraints stay', () => {
    let file: ReplicaFile = makeFile();
    const pageId = (file as Rec)['pageId'] as Uuid;
    const [outer, svg, glyph] = bell();
    const label = { ...rect({ name: 'T', parentId: outer!.id, frameId: outer!.id }), type: 'text' };
    seed(file, pageId, [outer!, svg!, glyph!, label as unknown as Shape]);
    file = apply(file, planCreateComponent(file, { pageId, shapeIds: [outer!.id as Uuid] }));
    expect((objectsOf(file, pageId) as Rec)[svg!.id]['constraintsH']).toBeUndefined();
  });
});

describe('write-time warning: a resize that leaves the layers behind', () => {
  it('a copy of a left/top main resized to 18 px: warned, with the fix', () => {
    const k = iconKit({ fixed: true });
    const plan = planOverride(k.file, k.copyId, { width: 18, height: 18 });
    const post = simulate(k.file, plan.changes).post;
    const lines = layoutFitWarnings(k.file, post, plan.changes);
    expect(lines.join('\n')).toMatch(
      /layout: "Bell \/ Bell" no longer fits "Icon \/ Bell" \(18×18\) after its resize \(6px right, 6px below\): its constraints keep it.*scale/,
    );
  });

  it('a new copy whose main fits, made smaller in the same write: warned', () => {
    const k = iconKit({ fixed: true });
    // the copy and its resize in one write (as a markup import does)
    let file = k.file;
    const before = structuredClone(file);
    const copy = planInstantiate(file, null, k.made.componentId, {
      pageId: k.pageId,
      x: 0,
      y: 300,
    });
    file = apply(file, copy);
    const resize = planOverride(file, copy.copyId, { width: 18, height: 18 });
    const changes = [...copy.changes, ...resize.changes];
    const post = simulate(before, changes).post;
    expect(layoutFitWarnings(before, post, changes).join('\n')).toMatch(/no longer fits/);
  });

  it('a plain board shrunk by edit resize: warned; a move inside a board is not', () => {
    const f = makeFile();
    const board = frame({ name: 'Card', x: 0, y: 0, width: 100, height: 100, showContent: true });
    const dot = rect({
      name: 'Dot',
      x: 60,
      y: 60,
      width: 30,
      height: 30,
      parentId: board.id,
      frameId: board.id,
    });
    seed(f, f.pageId, [board, dot]);
    const shrink = planEdit(f, {
      pageId: f.pageId,
      ops: [{ op: 'resize', ids: board.id, width: 50, height: 50 }],
    });
    const post = simulate(f, shrink.changes).post;
    expect(layoutFitWarnings(f, post, shrink.changes).join('\n')).toMatch(
      /"Card \/ Dot".* "Card" \(50×50\)/,
    );
    const move = planEdit(f, {
      pageId: f.pageId,
      ops: [{ op: 'move', ids: dot.id, x: 90, y: 90 }],
    });
    const moved = simulate(f, move.changes).post;
    expect(layoutFitWarnings(f, moved, move.changes).join('\n')).not.toMatch(/no longer fits/);
  });

  it('an artwork crop this write made on existing layers is reported; an imported one is not', () => {
    const f = makeFile();
    const [, svg, glyph] = bell();
    const art = { ...svg!, parentId: undefined, frameId: undefined } as unknown as Shape;
    seed(f, f.pageId, [art, glyph!]);
    const move = planEdit(f, {
      pageId: f.pageId,
      ops: [{ op: 'move', ids: glyph!.id, x: 512, y: 2, relativeTo: 'page' }],
    });
    const moved = simulate(f, move.changes).post;
    expect(layoutFitWarnings(f, moved, move.changes).join('\n')).toMatch(
      /cropped by artwork board "Bell"/,
    );
    // the same drawing written new (an svg whose path overflows its viewBox)
    const empty = makeFile({ id: f.id, pageId: f.pageId } as never);
    const adds = Object.values(objectsOf(moved, f.pageId) as Rec)
      .filter((s) => s['id'] === art.id || s['id'] === glyph!.id)
      .map((s) => ({
        type: 'add-obj',
        pageId: f.pageId,
        id: s['id'],
        obj: { ...s, shapes: [] },
        parentId: s['parentId'],
        frameId: s['frameId'],
      }));
    const fresh = simulate(empty, adds as never).post;
    expect(layoutFitWarnings(empty, fresh, adds as never).join('\n')).not.toMatch(/cropped/);
  });
});
