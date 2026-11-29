/**
 * Variant switch with a swapped nested icon: the variants draw their icon
 * slot in different colours (Secondary ink, Ghost accent). The swapped copy
 * shows the new variant's colour unless the copy recoloured it itself; a
 * colour of its own that differs from the new variant's is warned.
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
  planSwap,
  planSwitchVariant,
} from './index.ts';

type Rec = Record<string, any>;

const INK = '#0F1A20';
const ACCENT = '#126F69';
const strokes = (c: string) => [
  {
    strokeColor: c,
    strokeOpacity: 1,
    strokeWidth: 2,
    strokeStyle: 'solid',
    strokeAlignment: 'center',
  },
];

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

/** `Icon / <name>` (24×24) > `paths` ink strokes bound to color.text. */
function icon(name: string, x: number, paths: number): Shape[] {
  const outer = frame({ name: `Icon / ${name}`, x, y: 0, width: 24, height: 24, fills: [] });
  const glyphs = Array.from({ length: paths }, (_, i) =>
    rect({
      name: 'path',
      x: x + 2 + i * 10,
      y: 2,
      width: 10,
      height: 20,
      parentId: outer.id,
      frameId: outer.id,
      fills: [],
      strokes: strokes(INK),
      appliedTokens: { strokeColor: 'color.text' },
    }),
  );
  return [outer, ...glyphs];
}

const kids = (o: Rec, id: Uuid): Rec[] => (o[id]['shapes'] as Uuid[]).map((k) => o[k]);

/**
 * Icons Plus and Share; Button / Secondary (Plus as designed) and
 * Button / Ghost (Plus recoloured to the accent in the main), combined.
 * `copyOf` instantiates one and swaps its icon to Share (as the markup does).
 */
function buttonKit() {
  let file: ReplicaFile = makeFile();
  const pageId = (file as Rec)['pageId'] as Uuid;
  const plus = icon('Plus', 500, 1);
  const share = icon('Share', 600, 2);
  const secondary = frame({ name: 'Button / Secondary', x: 0, y: 0, width: 120, height: 40 });
  const ghost = frame({ name: 'Button / Ghost', x: 0, y: 100, width: 120, height: 40 });
  seed(file, pageId, [...plus, ...share, secondary, ghost]);
  const comp = (id: Uuid) => {
    const p = planCreateComponent(file, { pageId, shapeIds: [id] });
    file = apply(file, p);
    return p.componentId;
  };
  const plusId = comp(plus[0]!.id as Uuid);
  const shareId = comp(share[0]!.id as Uuid);
  for (const [i, b] of [secondary, ghost].entries()) {
    const c = planInstantiate(file, null, plusId, {
      pageId,
      parentId: b.id as Uuid,
      x: Number(b['x']) + 8,
      y: Number(b['y']) + 8,
    });
    file = apply(file, c);
    if (i === 1)
      file = apply(
        file,
        planOverride(file, c.copyId, { color: ACCENT, colorToken: 'color.accent' }),
      );
  }
  const sec = comp(secondary.id as Uuid);
  comp(ghost.id as Uuid);
  file = apply(file, planCombineAsVariants(file, { pageId, mainIds: [secondary.id, ghost.id] }));
  return { file, pageId, sec, ghostMain: ghost.id as Uuid, shareId };
}

function copyOf(k: ReturnType<typeof buttonKit>, componentId: Uuid) {
  let file = k.file;
  const copy = planInstantiate(file, null, componentId, { pageId: k.pageId, x: 0, y: 600 });
  file = apply(file, copy);
  const iconId = kids(objectsOf(file, k.pageId), copy.copyId)[0]!['id'] as Uuid;
  file = apply(file, planSwap(file, [], iconId, k.shareId, { keepTouched: true }));
  return { file, copyId: copy.copyId, iconId };
}

const paints = (file: ReplicaFile, pageId: Uuid, iconId: Uuid) =>
  kids(objectsOf(file, pageId), iconId).map((p) => ({
    color: String(p['strokes'][0].strokeColor).toUpperCase(),
    token: p['appliedTokens']?.['strokeColor'],
  }));

const switchTo = (file: ReplicaFile, copyId: Uuid, value: string) =>
  planSwitchVariant(file, [], copyId, { property: 'Property 1', value });

describe('switch: a swapped nested icon takes the new variant’s colour', () => {
  it('Secondary → Ghost: the swapped Share turns accent (no own override)', () => {
    const k = buttonKit();
    const c = copyOf(k, k.sec);
    expect(paints(c.file, k.pageId, c.iconId)[0]).toEqual({ color: INK, token: 'color.text' });
    const plan = switchTo(c.file, c.copyId, 'Ghost');
    const file = apply(c.file, plan);
    expect(paints(file, k.pageId, c.iconId)).toEqual([
      { color: ACCENT, token: 'color.accent' },
      { color: ACCENT, token: 'color.accent' },
    ]);
    expect(plan.warnings.filter((w) => /colour/.test(w))).toEqual([]);
  });

  it('Ghost → Secondary: the accent the swap carried from Ghost goes back to ink', () => {
    const k = buttonKit();
    const ghostComp = (objectsOf(k.file, k.pageId)[k.ghostMain] as Rec)['componentId'] as Uuid;
    const c = copyOf(k, ghostComp);
    expect(paints(c.file, k.pageId, c.iconId)[0]).toEqual({ color: ACCENT, token: 'color.accent' });
    const file = apply(c.file, switchTo(c.file, c.copyId, 'Secondary'));
    expect(paints(file, k.pageId, c.iconId)).toEqual([
      { color: INK, token: 'color.text' },
      { color: INK, token: 'color.text' },
    ]);
  });

  it('a colour the copy set itself is kept, and warned when the variant draws another', () => {
    const k = buttonKit();
    const c = copyOf(k, k.sec);
    const mine = apply(c.file, planOverride(c.file, c.iconId, { color: '#AA0000' }));
    const plan = switchTo(mine, c.copyId, 'Ghost');
    const file = apply(mine, plan);
    expect(paints(file, k.pageId, c.iconId).map((p) => p.color)).toEqual(['#AA0000', '#AA0000']);
    expect(plan.warnings.join('\n')).toMatch(
      /swapped copy "Icon \/ Share" keeps the colour #aa0000 the copy gave it; .*Ghost.* draws it in color\.accent/i,
    );
  });
});
