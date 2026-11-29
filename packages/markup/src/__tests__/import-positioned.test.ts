/**
 * Positioned top-level elements of an import (design trial r6):
 *
 * - an inline `<svg>` sits where the browser draws the element, whatever its
 *   viewBox origin and however far its paths reach outside the viewport
 *   (`tmp/design-trial/gpt/r6/mobile-wave-crop.html` landed at -96.41,-1.89);
 * - `position:absolute` into a flex / grid board is a `layoutItemAbsolute`
 *   item placed where the browser draws it in the board, painted like the
 *   browser paints it (Opus r6: it became a flow item).
 */
import { describe, expect, it } from 'vitest';
import { simulate, withLayout, type ReplicaFile, type Uuid } from '@penpot-tools/penpot-edit';
import { planMarkupImport, type MarkupImportInput } from '../import.ts';
import { pageObjects, type Rec } from '../shapes.ts';
import { cardFile, sameSizeText } from './helpers.ts';

// The trial's crop: a 350×148 viewport onto a nonzero-origin viewBox, paths
// drawn up to ~96px left of it.
const WAVE = (style: string) =>
  `<svg data-name="Wave" style="${style}" width="350" height="148" viewBox="167.5 27.3 608.1 257.1" xmlns="http://www.w3.org/2000/svg"><circle data-name="Sun" cx="676" cy="101" r="56" fill="#f5d29b"/><path data-name="Crest" d="M72 200 C 300 60, 500 60, 790 210 L 790 290 L 72 290 Z" fill="#1b7a72"/></svg>`;

async function run(
  input: Partial<Omit<MarkupImportInput, 'parentId'>> & { markup: string; into?: 'free' | 'card' },
) {
  const { file, ids } = cardFile();
  const { into, ...rest } = input;
  const plan = await planMarkupImport({
    file,
    pageId: file.pageId,
    build: { autoLoadFonts: false },
    ...(into ? { parentId: ids[into]! } : {}),
    ...rest,
  });
  const lay = await withLayout(file, plan.changes, { measureText: sameSizeText as never });
  const post = simulate(file, lay.changes).post;
  return { plan, post, file, ids };
}

const named = (f: ReplicaFile, name: string): Rec =>
  Object.values(pageObjects(f, (f as unknown as { pageId: Uuid }).pageId)).find(
    (o) => o['name'] === name,
  )!;
const at = (s: Rec) => [Number(s['x']), Number(s['y']), Number(s['width']), Number(s['height'])];

describe('import: an svg sits where the browser draws it', () => {
  it('into a board without layout, left:0;top:0 at index 0: the board origin', async () => {
    const { plan, post } = await run({
      into: 'free',
      index: 0,
      markup: WAVE('position:absolute;left:0px;top:0px'),
    });
    expect(at(named(post, 'Wave'))).toEqual([500, 100, 350, 148]);
    expect(plan.landed[0]).toMatch(/ · at 0,0 350×148$/);
  });

  it('into a board without layout, right / bottom insets: against the board', async () => {
    const { post } = await run({
      into: 'free',
      markup: WAVE('position:absolute;right:0;bottom:0'),
    });
    // Free is 200×200 at 500,100
    expect(at(named(post, 'Wave'))).toEqual([700 - 350, 300 - 148, 350, 148]);
  });

  it('into a flex board: the same box, as an absolute item', async () => {
    const { post, ids } = await run({
      into: 'card',
      index: 0,
      markup: WAVE('position:absolute;left:0px;top:0px'),
    });
    const wave = named(post, 'Wave');
    expect(wave['parentId']).toBe(ids.card);
    expect(wave['layoutItemAbsolute']).toBe(true);
    expect(at(wave)).toEqual([100, 100, 350, 148]);
  });

  it('on the page: the svg box at the given position, not its paths', async () => {
    const { post } = await run({ position: { x: 0, y: 800 }, markup: WAVE('') });
    expect(at(named(post, 'Wave'))).toEqual([0, 800, 350, 148]);
    const { post: post2 } = await run({
      position: { x: 0, y: 800 },
      markup: `<div data-name="Hero" style="position:relative;width:400px;height:200px">${WAVE('position:absolute;left:20px;top:10px')}</div>`,
    });
    expect(at(named(post2, 'Wave'))).toEqual([20, 810, 350, 148]);
  });
});

const ART = (style: string) =>
  `<div data-name="Art" style="position:absolute;width:120px;height:60px;background:#ff0000;${style}"></div>`;

describe('import: position:absolute into a flex / grid board', () => {
  it('a layout item out of the flow, where the browser draws it; the flow is untouched', async () => {
    const { file, post, ids, plan } = await run({
      into: 'card',
      markup: ART('left:10px;top:20px'),
    });
    const art = named(post, 'Art');
    expect(art).toMatchObject({ layoutItemAbsolute: true, parentId: ids.card });
    // Card is at 100,100
    expect(at(art)).toEqual([110, 120, 120, 60]);
    // the card's own items did not move
    for (const id of [ids.title, ids.list, ids.button])
      expect(at(pageObjects(post, file.pageId)[id]!)).toEqual(
        at(pageObjects(file, file.pageId)[id]!),
      );
    // appended: painted on top of the flow, as the browser does; nothing to warn
    expect(plan.warnings.join('\n')).not.toMatch(/drawn behind/);
    expect(plan.landed[0]).toMatch(/: absolute in flex column "Card" · at 10,20 120×60$/);
  });

  it('right / bottom insets resolve against the board and become constraints', async () => {
    const { post } = await run({
      into: 'card',
      markup: ART('right:0;bottom:0'),
    });
    const art = named(post, 'Art');
    // Card: 300×276 at 100,100
    expect(at(art)).toEqual([400 - 120, 376 - 60, 120, 60]);
    expect(art).toMatchObject({ constraintsH: 'right', constraintsV: 'bottom' });
  });

  it('z-order: index 0 puts it behind the flow (warned); z-index:-1 says so and is kept', async () => {
    const behind = await run({
      into: 'card',
      index: 0,
      markup: ART('left:0;top:0'),
    });
    expect(behind.plan.warnings.join('\n')).toContain(
      '"Art": position:absolute, drawn behind 3 in-flow layers of "Card"',
    );
    const minus = await run({
      into: 'card',
      index: 0,
      markup: ART('left:0;top:0;z-index:-1'),
    });
    expect(named(minus.post, 'Art')['layoutItemZIndex']).toBe(-1);
    expect(minus.plan.warnings.join('\n')).not.toMatch(/drawn behind/);
  });

  it('with in-flow siblings in the markup: the absolute one paints above them', async () => {
    const { post, ids, plan } = await run({
      into: 'card',
      markup: `${ART('left:0;top:0')}<div data-name="Note" style="width:80px;height:30px;background:#00ff00"></div>`,
    });
    const card = pageObjects(post, (post as unknown as { pageId: Uuid }).pageId)[ids.card]!;
    const kids = card['shapes'] as string[];
    const art = named(post, 'Art')['id'] as string;
    const note = named(post, 'Note')['id'] as string;
    // a flex column paints the first of `shapes` on top; Note is the last item
    expect(kids.indexOf(art)).toBeLessThan(kids.indexOf(note));
    expect(kids.indexOf(note)).toBe(1); // [Art, Note, Button, List, Title]
    expect(plan.warnings.join('\n')).not.toMatch(/drawn behind/);
  });

  it('into a grid: absolute, in no cell', async () => {
    const f = cardFile();
    const gridId = '0f0f0f0f-0000-4000-8000-000000000001' as Uuid;
    const objects = pageObjects(f.file, f.file.pageId);
    objects[gridId] = {
      ...objects[f.ids.free]!,
      id: gridId,
      name: 'Grid',
      x: 1000,
      y: 0,
      shapes: [],
      layout: 'grid',
      layoutGridDir: 'row',
      layoutGridRows: [{ type: 'flex', value: 1 }],
      layoutGridColumns: [{ type: 'flex', value: 1 }],
      layoutGridCells: {
        c: {
          id: 'c',
          row: 1,
          column: 1,
          rowSpan: 1,
          columnSpan: 1,
          position: 'auto',
          shapes: [],
        },
      },
      layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
      layoutGap: { rowGap: 0, columnGap: 0 },
    } as never;
    const root = objects['00000000-0000-0000-0000-000000000000']!;
    root['shapes'] = [...(root['shapes'] as Uuid[]), gridId];
    const plan = await planMarkupImport({
      file: f.file,
      pageId: f.file.pageId,
      parentId: gridId,
      markup: ART('left:5px;top:5px'),
      build: { autoLoadFonts: false },
    });
    const post = simulate(f.file, plan.changes).post;
    const art = named(post, 'Art');
    expect(art).toMatchObject({ layoutItemAbsolute: true, parentId: gridId });
    expect(at(art)).toEqual([1005, 5, 120, 60]);
    const cells = pageObjects(post, f.file.pageId)[gridId]!['layoutGridCells'] as Record<
      string,
      { shapes: string[] }
    >;
    expect(cells['c']!.shapes).toEqual([]);
  });
});
