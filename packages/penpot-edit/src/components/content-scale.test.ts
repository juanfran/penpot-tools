/**
 * Penpot 2.21 keeps the factor of its scale tool in each layer
 * (`content-scale`): a scaled copy shows what its main changes later at its
 * own scale (`placed-like`, logic/libraries.cljc).
 */
import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import { planEdit } from '../ops/plan.ts';
import { withComponentSync } from './sync.ts';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import { text } from '../ops/test-helpers.ts';
import { as221, overrideProblems221 } from '../testing/overrides-221.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { planCreateComponent, planInstantiate, planResetOverrides } from './index.ts';

type Rec = Record<string, any>;

function apply(file: ReplicaFile, plan: Pick<WritePlan, 'changes'>): ReplicaFile {
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  return post;
}

/** Card (100×50) with a Box and a Label, and a copy of it at 400,0 scaled to twice its size. */
function kit(as: (f: ReplicaFile) => ReplicaFile) {
  let file = as(makeFile());
  const pageId = file.data.pages[0]!;
  const card = frame({ name: 'Card', x: 0, y: 0, width: 100, height: 50 });
  const inCard = { parentId: card.id, frameId: card.id };
  const box = rect({ name: 'Box', x: 10, y: 10, width: 20, height: 10, ...inCard });
  const label = text({
    name: 'Label',
    x: 40,
    y: 10,
    width: 40,
    height: 20,
    text: 'Hi',
    ...inCard,
  });
  seed(file, pageId, [card, box, label]);
  const c = planCreateComponent(file, { pageId, shapeIds: [card.id] });
  file = apply(file, c);
  const i = planInstantiate(file, null, c.componentId, { pageId, x: 400, y: 0 });
  file = apply(file, i);
  const at = (f: ReplicaFile, id: Uuid): Rec => objectsOf(f, pageId)[id] as Rec;
  const edit = (f: ReplicaFile, ...ops: Rec[]) =>
    apply(f, withComponentSync(f, planEdit(f, { pageId, ops: ops as never }).changes));
  file = edit(file, { op: 'resize', ids: i.copyId, width: 200, scale: true });
  const kids = (f: ReplicaFile) => (at(f, i.copyId)['shapes'] as Uuid[]).map((id) => at(f, id));
  return { file, pageId, card, box, label, copyId: i.copyId, at, edit, kids };
}
const leaf = (s: Rec) => s['content'].children[0].children[0].children[0];
const stroke = (w: number) => [
  { strokeColor: '#000000', strokeOpacity: 1, strokeWidth: w, strokeAlignment: 'inner' },
];

describe('a copy scaled with its content', () => {
  it('keeps the factor in every layer on 2.21, and nothing before it', () => {
    const k = kit(as221);
    for (const s of [k.at(k.file, k.copyId), ...k.kids(k.file)]) expect(s['contentScale']).toBe(2);
    const old = kit((f) => f);
    for (const s of [old.at(old.file, old.copyId), ...old.kids(old.file)])
      expect('contentScale' in s).toBe(false);
  });

  it('is an override of its size alone: the layers in it follow their main on 2.21', () => {
    const k = kit(as221);
    expect(k.at(k.file, k.copyId)['touched']).toContain('geometry-group');
    for (const s of k.kids(k.file)) expect(s['touched'] ?? []).toEqual([]);
    const f = k.edit(k.file, { op: 'resize', ids: k.box.id, width: 30 });
    expect(k.kids(f)[0]!['selrect'].width).toBe(60);
    // a hand resize too, whatever the constraints do to them
    const wide = k.edit(k.file, { op: 'resize', ids: k.copyId, width: 260 });
    for (const s of k.kids(wide)) expect(s['touched'] ?? []).toEqual([]);
    const box = k.edit(k.file, { op: 'resize', ids: k.kids(k.file)[0]!['id'], width: 70 });
    expect(k.kids(box)[0]!['touched']).toEqual(['geometry-group']);
  });

  it('scaled back, the factor goes', () => {
    const k = kit(as221);
    const f = k.edit(k.file, { op: 'resize', ids: k.copyId, width: 100, scale: true });
    for (const s of [k.at(f, k.copyId), ...k.kids(f)]) expect(s['contentScale'] ?? null).toBeNull();
  });

  it('shows what the main changes at its own scale', () => {
    const k = kit(as221);
    const f = k.edit(k.file, { op: 'set', ids: k.box.id, props: { strokes: stroke(3), r1: 4 } });
    const box = k.kids(f)[0]!;
    expect(box['strokes'][0].strokeWidth).toBe(6);
    expect(box['r1']).toBe(8);
    expect(box['selrect']).toMatchObject({ width: 40, height: 20 });
    expect(leaf(k.kids(f)[1]!).fontSize).toBe('28');
    expect(overrideProblems221(f)).toEqual([]);
  });

  it('takes a layer added to the main at its own scale', () => {
    const k = kit(as221);
    const file = structuredClone(k.file);
    const f = k.edit(file, { op: 'duplicate', ids: k.label.id });
    const added = k.kids(f).at(-1)!;
    expect(added['name']).toBe('Label');
    expect(leaf(added).fontSize).toBe('28');
    expect(added['contentScale']).toBe(2);
  });

  it('a main scaled the same way later changes nothing in it', () => {
    const k = kit(as221);
    const f = k.edit(k.file, { op: 'resize', ids: k.card.id, width: 200, scale: true });
    expect(k.at(f, k.card.id)['contentScale']).toBe(2);
    expect(k.kids(f).map((s) => [s['selrect'].width, s['contentScale']])).toEqual(
      k.kids(k.file).map((s) => [s['selrect'].width, s['contentScale']]),
    );
    expect(leaf(k.kids(f)[1]!).fontSize).toBe('28');
  });

  it('a reset takes the main as it is', () => {
    const k = kit(as221);
    const f = apply(k.file, planResetOverrides(k.file, [], k.copyId));
    expect(k.at(f, k.copyId)['contentScale'] ?? null).toBeNull();
    expect(leaf(k.kids(f)[1]!).fontSize).toBe('14');
    expect(k.at(f, k.copyId)['selrect']).toMatchObject({ width: 100, height: 50 });
  });
});

describe('a copy resized by hand', () => {
  const box = (s: Rec) => [s['selrect'].x, s['selrect'].width];
  /** The kit's copy back at its size, then 200 wide; Box stretches and Label keeps to the right. */
  function resized(as: (f: ReplicaFile) => ReplicaFile) {
    const k = kit(as);
    let f = k.edit(k.file, { op: 'resize', ids: k.copyId, width: 100, scale: true });
    f = k.edit(
      f,
      { op: 'set', ids: k.box.id, props: { constraintsH: 'leftright' } },
      { op: 'set', ids: k.label.id, props: { constraintsH: 'right' } },
    );
    f = k.edit(f, { op: 'resize', ids: k.copyId, width: 200 });
    return { ...k, file: f };
  }

  it('on 2.21 its layers go where the main’s would, resized the same way', () => {
    const k = resized(as221);
    expect(k.kids(k.file).map(box)).toEqual([
      [410, 120],
      [540, 40],
    ]);
    for (const s of k.kids(k.file)) expect(s['touched'] ?? []).toEqual([]);
    let f = k.edit(k.file, { op: 'resize', ids: k.box.id, width: 30 });
    expect(k.kids(f).map(box)[0]).toEqual([410, 130]);
    f = k.edit(f, { op: 'move', ids: k.label.id, dx: -10 });
    expect(k.kids(f).map(box)[1]).toEqual([530, 40]);
    expect(overrideProblems221(f)).toEqual([]);
  });

  it('a constraint changed in it keeps the layer where it is', () => {
    const k = resized(as221);
    const label = k.kids(k.file)[1]!['id'];
    let f = k.edit(k.file, { op: 'set', ids: label, props: { constraintsH: 'left' } });
    expect(k.at(f, label)['touched']).toEqual(['constraints-group', 'geometry-group']);
    f = k.edit(f, { op: 'resize', ids: k.box.id, width: 30 });
    expect(box(k.at(f, label))).toEqual([540, 40]);
  });

  it('before 2.21 every layer it changes is an override', () => {
    const k = resized((f) => f);
    for (const s of k.kids(k.file)) expect(s['touched']).toContain('geometry-group');
  });

  it('in a board that is flipped, it stays flipped through a sync', () => {
    const k = kit(as221);
    const host = frame({ name: 'Host', x: 380, y: 0, width: 400, height: 200 });
    let f = structuredClone(k.file);
    seed(f, k.pageId, [host]);
    f = k.edit(f, { op: 'reparent', ids: k.copyId, parent: host.id });
    f = k.edit(f, { op: 'resize', ids: k.copyId, width: 260 });
    f = k.edit(f, { op: 'flip', ids: host.id, axis: 'horizontal' });
    const shown = (x: ReplicaFile) =>
      [k.at(x, k.copyId), ...k.kids(x)].map((s) => [!!s['flipX'], ...box(s)]);
    expect(k.at(f, k.copyId)['flipX']).toBe(true);
    const synced = k.edit(f, { op: 'set', ids: k.box.id, props: { r1: 4 } });
    expect(k.kids(synced)[0]!['r1']).toBe(8);
    expect(shown(synced)).toEqual(shown(f));
  });
});
