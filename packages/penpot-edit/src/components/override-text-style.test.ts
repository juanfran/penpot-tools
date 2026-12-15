/**
 * `override` takes the text style props `edit set` takes (fontFamily incl.
 * the team's fonts, fontSize, fontWeight, fontStyle, lineHeight,
 * letterSpacing, their CSS names) on a copy's text, written the way `set`
 * writes them, so Penpot marks the text-content touched groups and the
 * component sync keeps the override.
 */
import { describe, expect, it } from 'vitest';
import { catalogWithTeamFonts } from '@penpot-tools/penpot-text';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { frame, makeFile, objectsOf, seed } from '../testing/index.ts';
import { text } from '../ops/test-helpers.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { planCreateComponent, planInstantiate, planOverride } from './index.ts';
import { withComponentSync } from './sync.ts';

type Rec = Record<string, any>;

function apply(file: ReplicaFile, plan: WritePlan): ReplicaFile {
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  return post;
}

/** A Badge component (board + BadgeText) and one copy of it. */
function badge() {
  let file: ReplicaFile = makeFile();
  const pageId = (file as Rec)['pageId'] as Uuid;
  const b = frame({ name: 'Badge', x: 0, y: 0, width: 120, height: 40 });
  const t = text({
    name: 'BadgeText',
    text: 'New',
    x: 8,
    y: 8,
    width: 100,
    height: 20,
    parentId: b.id,
    frameId: b.id,
  });
  seed(file, pageId, [b, t]);
  const c = planCreateComponent(file, { pageId, shapeIds: [b.id] });
  file = apply(file, c);
  const inst = planInstantiate(file, null, c.componentId, { pageId, x: 300, y: 0 });
  file = apply(file, inst);
  const o = objectsOf(file, pageId);
  const copyText = (o[inst.copyId]!['shapes'] as Uuid[])[0]!;
  return { file, pageId, mainText: t.id, copyText, copyId: inst.copyId };
}

const leaves = (s: Rec): Rec[] =>
  s['content'].children[0].children.flatMap((p: Rec) => p['children'] as Rec[]);

const TEAM = catalogWithTeamFonts([
  {
    id: 'custom-33333333-3333-3333-3333-333333333333',
    family: 'Brand Sans',
    name: 'Brand Sans',
    backend: 'custom',
    variants: [
      { id: 'normal-400', name: '400', weight: '400', style: 'normal', files: {} },
      { id: 'normal-700', name: '700', weight: '700', style: 'normal', files: {} },
    ],
  },
]);

describe('override text style on a copy', () => {
  it('fontFamily (a team font from the catalog), fontWeight, fontSize, lineHeight, letterSpacing', () => {
    const k = badge();
    const plan = planOverride(
      k.file,
      k.copyText,
      {
        fontFamily: 'Brand Sans',
        fontWeight: 'bold',
        fontSize: 30,
        lineHeight: 1.5,
        letterSpacing: 2,
      },
      { catalog: TEAM },
    );
    const post = apply(k.file, plan);
    const s = objectsOf(post, k.pageId)[k.copyText]!;
    for (const leaf of leaves(s))
      expect(leaf).toMatchObject({
        fontId: 'custom-33333333-3333-3333-3333-333333333333',
        fontFamily: 'Brand Sans',
        fontVariantId: 'normal-700',
        fontWeight: '700',
        fontSize: '30',
        lineHeight: '1.5',
        letterSpacing: '2',
      });
    expect(s['touched']).toContain('text-content-attribute');
    expect(s['touched']).not.toContain('text-content-text');
    // the main keeps its style
    const main = objectsOf(post, k.pageId)[k.mainText]!;
    expect(leaves(main)[0]).toMatchObject({ fontFamily: 'sourcesanspro', fontSize: '14' });
  });

  it('CSS names (font-family, font-size "30px", letter-spacing)', () => {
    const k = badge();
    const plan = planOverride(
      k.file,
      k.copyText,
      { 'font-family': 'Brand Sans', 'font-size': '30px', 'letter-spacing': '1px' },
      { catalog: TEAM },
    );
    const s = objectsOf(apply(k.file, plan), k.pageId)[k.copyText]!;
    expect(leaves(s)[0]).toMatchObject({
      fontFamily: 'Brand Sans',
      fontSize: '30',
      letterSpacing: '1',
    });
  });

  it('text and style together keep both, and survive a sync from the main', () => {
    const k = badge();
    let file = apply(k.file, planOverride(k.file, k.copyText, { text: 'Sale', fontSize: 22 }));
    let s = objectsOf(file, k.pageId)[k.copyText]!;
    expect(leaves(s)[0]).toMatchObject({ text: 'Sale', fontSize: '22' });
    expect(s['touched']).toEqual(
      expect.arrayContaining(['text-content-text', 'text-content-attribute']),
    );
    // the main's text changes: the copy keeps its own text and size
    const content = structuredClone(objectsOf(file, k.pageId)[k.mainText]!['content']) as Rec;
    content.children[0].children[0].children[0].text = 'Hot';
    content.children[0].children[0].children[0].fontWeight = '700';
    const edit = [
      {
        type: 'mod-obj',
        pageId: k.pageId,
        id: k.mainText,
        operations: [{ type: 'set', attr: 'content', val: content }],
      },
    ] as unknown as Change[];
    const synced = withComponentSync(file, edit);
    file = apply(file, { changes: synced.changes } as WritePlan);
    s = objectsOf(file, k.pageId)[k.copyText]!;
    expect(leaves(s)[0]).toMatchObject({ text: 'Sale', fontSize: '22' });
  });

  it('a font not in the catalog is warned, like edit set', () => {
    const k = badge();
    const plan = planOverride(k.file, k.copyText, { fontFamily: 'Brand Sans' });
    expect(plan.warnings.join('\n')).toMatch(/not available/);
  });

  it('font props on a copy layer that is not a text are skipped with a warning', () => {
    const k = badge();
    const plan = planOverride(k.file, k.copyId, { fontSize: 30 });
    expect(plan.changes).toEqual([]);
    expect(plan.warnings.join('\n')).toMatch(/fontSize not set on "Badge".*not a text/);
  });

  it('a bad value is refused with set’s reason', () => {
    const k = badge();
    expect(() => planOverride(k.file, k.copyText, { fontSize: -3 })).toThrow(
      /props\.fontSize: expected a number > 0/,
    );
  });

  it('an unknown key suggests real names', () => {
    const k = badge();
    expect(() => planOverride(k.file, k.copyText, { fontFamly: 'X' })).toThrow(
      /unknown key fontFamly; did you mean fontFamily/,
    );
  });
});
