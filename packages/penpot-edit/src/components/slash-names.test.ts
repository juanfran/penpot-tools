/** Layer references (overrides, `layer:`) when layer names contain slashes. */
import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import { mapOverrides, planCreateComponent, planInstantiate, resolveLayer } from './index.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';

const run = (f: ReplicaFile, p: WritePlan) => {
  const post = structuredClone(f);
  applyChanges(post, p.changes);
  return post;
};

/**
 * A copy of `Card`: `Badge` > `Icon / Wind` (one layer) > `Glyph`, and a
 * group-like `Icon` > `Wind` that the same words also describe.
 */
function scene() {
  let file: ReplicaFile = makeFile();
  const pageId = file.data.pages[0]!;
  const at = { x: 0, y: 0, width: 20, height: 20 };
  const card = frame({ name: 'Card', x: 0, y: 0, width: 100, height: 100 });
  const badge = frame({ ...at, name: 'Badge', parentId: card.id, frameId: card.id });
  const icon = frame({ ...at, name: 'Icon / Wind', parentId: badge.id, frameId: badge.id });
  const glyph = rect({ ...at, name: 'Glyph', parentId: icon.id, frameId: icon.id });
  const other = frame({ ...at, name: 'Icon', parentId: card.id, frameId: card.id });
  const wind = rect({ ...at, name: 'Wind', parentId: other.id, frameId: other.id });
  seed(file, pageId, [card, badge, icon, glyph, other, wind]);
  const c = planCreateComponent(file, { pageId, shapeIds: [card.id as Uuid], name: 'Card' });
  file = run(file, c);
  const inst = planInstantiate(file, null, c.componentId, { pageId, x: 0, y: 500 });
  file = run(file, inst);
  const o = objectsOf(file, pageId);
  const byName = (n: string) =>
    Object.values(o).find((s) => s['name'] === n && isInCopy(s['id'] as Uuid))!['id'] as Uuid;
  const isInCopy = (id: Uuid): boolean => {
    let cur: Uuid | undefined = id;
    while (cur && cur !== '00000000-0000-0000-0000-000000000000') {
      if (cur === inst.copyId) return true;
      cur = o[cur]?.['parentId'] as Uuid | undefined;
    }
    return false;
  };
  return {
    file,
    copy: inst.copyId,
    nested: byName('Icon / Wind'),
    glyph: byName('Glyph'),
    wind: byName('Wind'),
  };
}

describe('layer names with slashes', () => {
  it('a layer named "Icon / Wind" is reached by its name, as a path segment, or escaped', () => {
    const { file, copy, nested, glyph, wind } = scene();
    // plain " / " reads as a path first: Icon > Wind
    expect(resolveLayer(file, [], copy, 'Icon / Wind')).toBe(wind);
    // `\/` keeps the slash inside one layer name
    expect(resolveLayer(file, [], copy, 'Icon \\/ Wind')).toBe(nested);
    expect(resolveLayer(file, [], copy, 'Badge / Icon \\/ Wind / Glyph')).toBe(glyph);
    expect(resolveLayer(file, [], copy, 'Card / Badge / Icon \\/ Wind')).toBe(nested);
    // unescaped full paths still match the joined name
    expect(resolveLayer(file, [], copy, 'Badge / Icon / Wind / Glyph')).toBe(glyph);
    expect(mapOverrides(file, [], copy, ['Icon \\/ Wind / Nope']).missing).toEqual([
      'Icon \\/ Wind / Nope',
    ]);
  });

  it('the exact layer name wins over a suffix reading', () => {
    const { file, copy, nested } = scene();
    expect(resolveLayer(file, [], copy, 'Badge / Icon / Wind')).toBe(nested);
  });
});
