/**
 * Paint overrides on copy layers change what they name and keep the rest of
 * the main's paint: `border-color` alone recolours the stroke (width, caps,
 * alignment kept), `background-color` alone the colour fill; an override
 * that removes a fill or stroke the main has is warned.
 */
import { describe, expect, it } from 'vitest';
import {
  applyChanges,
  planCreateComponent,
  planTokens,
  simulate,
  type ReplicaFile,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import { makeFile } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { pageObjects, type Objects } from '../shapes.ts';

type Rec = Record<string, unknown>;

const ICON = `<div data-name="Icon" style="display:flex;width:24px;height:24px"><svg data-name="Vector" width="24" height="24" viewBox="0 0 24 24" fill="none"><path data-name="Glyph" d="M2 8c2.5 0 2.5-2 5-2s2.5 2 5 2" stroke="#121b21" stroke-width="1.75" stroke-linecap="round"/></svg></div>`;
const TILE = `<div data-name="Tile" style="display:flex;width:40px;height:40px"><div data-name="Face" style="width:40px;height:40px;background-image:linear-gradient(90deg,#ff0000,#0000ff);background-color:#00ff00;border:2px dashed #333333"></div></div>`;

async function kit() {
  let file: ReplicaFile = makeFile();
  const pageId = (file as ReplicaFile & { pageId: Uuid }).pageId;
  applyChanges(
    file,
    planTokens(file, [
      {
        op: 'create-set',
        name: 'core',
        tokens: [
          { name: 'color.text', type: 'color', value: '#121b21' },
          { name: 'color.accent', type: 'color', value: '#0b6f6a' },
        ],
      },
      { op: 'create-theme', group: 'Mode', name: 'Light', sets: ['core'] },
      { op: 'activate-theme', theme: 'Mode/Light' },
    ]).changes,
  );
  for (const [markup, x] of [
    [ICON, 0],
    [TILE, 100],
  ] as const) {
    const imp = await planMarkupImport({
      file,
      pageId,
      markup,
      position: { x, y: 0 },
      build: { autoLoadFonts: false },
    });
    applyChanges(file, imp.changes);
    const p = planCreateComponent(file, { pageId, shapeIds: [imp.rootIds[0]!] });
    file = simulate(file, p.changes).post;
  }
  return { file, pageId };
}

function layer(objects: Objects, rootId: Uuid, name: string): Rec | undefined {
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    const s = objects[id];
    if (!s) continue;
    if (id !== rootId && s['name'] === name) return s;
    stack.push(...((s['shapes'] as Uuid[] | undefined) ?? []));
  }
  return undefined;
}

async function overrideIn(markup: string) {
  const k = await kit();
  const main = Object.values(pageObjects(k.file, k.pageId)) as Rec[];
  const plan = await planMarkupImport({
    file: k.file,
    pageId: k.pageId,
    markup,
    position: { x: 0, y: 200 },
    build: { autoLoadFonts: false },
  });
  const o = pageObjects(simulate(k.file, plan.changes).post, k.pageId) as Objects;
  const copy = plan.rootIds[0]!;
  return { plan, o, copy, main };
}

describe('paint overrides on copy layers', () => {
  it('border-color alone recolours the stroke and keeps its width, caps and alignment', async () => {
    const { plan, o, copy, main } = await overrideIn(
      `<div data-component="Icon"><div data-name="Glyph" style="border-color:var(--color-accent, #0b6f6a)"></div></div>`,
    );
    const mainGlyph = main.find((s) => s['name'] === 'Glyph' && !s['shapeRef'])!;
    const before = (mainGlyph['strokes'] as Rec[])[0]!;
    const glyph = layer(o, copy, 'Glyph')!;
    const strokes = glyph['strokes'] as Rec[];
    expect(strokes).toHaveLength(1);
    expect(strokes[0]).toEqual({ ...before, strokeColor: '#0b6f6a', strokeOpacity: 1 });
    expect(glyph['fills']).toEqual(mainGlyph['fills']);
    expect((glyph['appliedTokens'] as Rec)['strokeColor']).toBe('color.accent');
    expect(plan.warnings.join('\n')).not.toMatch(/stroke|border/);
  });

  it('border-color alone keeps a dashed 2px stroke; without a stroke it is warned', async () => {
    const { plan, o, copy } = await overrideIn(
      `<div data-component="Tile"><div data-name="Face" style="border-color:#ff00ff"></div></div>`,
    );
    expect((layer(o, copy, 'Face')!['strokes'] as Rec[])[0]).toMatchObject({
      strokeColor: '#ff00ff',
      strokeStyle: 'dashed',
      strokeWidth: 2,
      strokeAlignment: 'inner',
    });
    expect(plan.warnings.join('\n')).not.toMatch(/stroke/);
    const root = await overrideIn(`<div data-component="Tile" style="border-color:#ff00ff"></div>`);
    expect(root.o[root.copy]!['strokes']).toEqual([]);
    expect(root.plan.warnings.join('\n')).toMatch(
      /"Tile": border-color ignored: the layer has no stroke/,
    );
  });

  it('background-color on a path without fills adds that fill', async () => {
    const { o, copy } = await overrideIn(
      `<div data-component="Icon"><div data-name="Glyph" style="background-color:#ff00ff"></div></div>`,
    );
    expect(layer(o, copy, 'Glyph')!['fills']).toEqual([{ fillColor: '#ff00ff', fillOpacity: 1 }]);
  });

  it('background-color alone recolours the colour fill and keeps the gradient', async () => {
    const { plan, o, copy, main } = await overrideIn(
      `<div data-component="Tile"><div data-name="Face" style="background-color:#ffffff"></div></div>`,
    );
    const mainFace = main.find((s) => s['name'] === 'Face' && !s['shapeRef'])!;
    const fills = layer(o, copy, 'Face')!['fills'] as Rec[];
    const mainFills = mainFace['fills'] as Rec[];
    expect(fills).toHaveLength(mainFills.length);
    expect(fills.filter((f) => f['fillColorGradient'])).toEqual(
      mainFills.filter((f) => f['fillColorGradient']),
    );
    expect(fills.find((f) => f['fillColor'])).toMatchObject({ fillColor: '#ffffff' });
    expect(plan.warnings.join('\n')).not.toMatch(/fill/);
  });

  it('color on a vector layer recolours its stroke (currentColor)', async () => {
    const { o, copy } = await overrideIn(
      `<div data-component="Icon"><div data-name="Glyph" style="color:var(--color-accent)"></div></div>`,
    );
    const glyph = layer(o, copy, 'Glyph')!;
    expect((glyph['strokes'] as Rec[])[0]).toMatchObject({
      strokeColor: '#0b6f6a',
      strokeWidth: 1.75,
      strokeCapStart: 'round',
    });
    expect(glyph['fills']).toEqual([]);
    expect((glyph['appliedTokens'] as Rec)['strokeColor']).toBe('color.accent');
  });

  it('an override that removes the main stroke or fills is warned', async () => {
    const a = await overrideIn(
      `<div data-component="Icon"><div data-name="Glyph" style="border:none"></div></div>`,
    );
    expect(layer(a.o, a.copy, 'Glyph')!['strokes']).toEqual([]);
    expect(a.plan.warnings.join('\n')).toMatch(/"Icon \/ Glyph": .*removes the main's stroke/);
    const b = await overrideIn(
      `<div data-component="Tile"><div data-name="Face" style="background:#ffffff"></div></div>`,
    );
    expect(layer(b.o, b.copy, 'Face')!['fills']).toHaveLength(1);
    expect(b.plan.warnings.join('\n')).toMatch(/"Tile \/ Face": .*removes 1 of the main's 2 fills/);
  });

  it('color on the copy itself recolours every path inside, with its token', async () => {
    const { plan, o, copy } = await overrideIn(
      `<div data-component="Icon" style="color:var(--color-accent)"></div>`,
    );
    const glyph = layer(o, copy, 'Glyph')!;
    expect((glyph['strokes'] as Rec[])[0]).toMatchObject({
      strokeColor: '#0b6f6a',
      strokeWidth: 1.75,
    });
    expect(glyph['fills']).toEqual([]);
    expect((glyph['appliedTokens'] as Rec)['strokeColor']).toBe('color.accent');
    expect(glyph['touched']).toContain('stroke-group');
    expect(plan.warnings.join('\n')).not.toMatch(/color|ignored/);
  });

  it('color on a nested copy (a copy inside a copy) recolours its paths', async () => {
    const k = await kit();
    const icon = Object.values(pageObjects(k.file, k.pageId)).find(
      (s) => (s as Rec)['name'] === 'Icon' && (s as Rec)['mainInstance'],
    ) as Rec;
    const card = await planMarkupImport({
      file: k.file,
      pageId: k.pageId,
      markup: `<div data-name="Card" style="display:flex;padding:8px;width:80px;height:40px"><div data-component="Icon"></div></div>`,
      position: { x: 300, y: 0 },
      build: { autoLoadFonts: false },
    });
    let file = simulate(k.file, card.changes).post;
    file = simulate(
      file,
      planCreateComponent(file, { pageId: k.pageId, shapeIds: [card.rootIds[0]!] }).changes,
    ).post;
    const plan = await planMarkupImport({
      file,
      pageId: k.pageId,
      markup: `<div data-component="Card"><div data-name="Icon" style="color:#ff00ff"></div></div>`,
      position: { x: 0, y: 300 },
      build: { autoLoadFonts: false },
    });
    const o = pageObjects(simulate(file, plan.changes).post, k.pageId) as Objects;
    const glyph = layer(o, plan.rootIds[0]!, 'Glyph')!;
    expect((glyph['strokes'] as Rec[])[0]).toMatchObject({ strokeColor: '#ff00ff' });
    expect((glyph['appliedTokens'] as Rec | undefined)?.['strokeColor']).toBeUndefined();
    expect(icon).toBeDefined();
    expect(plan.warnings.join('\n')).not.toMatch(/ignored/);
  });

  it('color with nothing to recolour is warned', async () => {
    const k = await kit();
    const label = await planMarkupImport({
      file: k.file,
      pageId: k.pageId,
      markup: `<div data-name="Label box" style="display:flex;width:80px;height:20px"><p data-name="Label" style="font-size:12px">Hi</p></div>`,
      position: { x: 300, y: 0 },
      build: { autoLoadFonts: false },
    });
    let file = simulate(k.file, label.changes).post;
    file = simulate(
      file,
      planCreateComponent(file, { pageId: k.pageId, shapeIds: [label.rootIds[0]!] }).changes,
    ).post;
    const plan = await planMarkupImport({
      file,
      pageId: k.pageId,
      markup: `<div data-component="Label box" style="color:#ff00ff"></div>`,
      position: { x: 0, y: 300 },
      build: { autoLoadFonts: false },
    });
    expect(plan.warnings.join('\n')).toMatch(/"Label box": color recoloured nothing/);
  });

  it('a nested data-component swap keeps the slot’s colour, token and size (structural match)', async () => {
    const k = await kit();
    let file = k.file;
    const ICON2 = `<div data-name="Icon B" style="display:flex;width:24px;height:24px"><svg data-name="B" width="24" height="24" viewBox="0 0 24 24" fill="none"><path data-name="p" d="M2 2h8" stroke="#121b21" stroke-width="1.75"/><path data-name="p" d="M2 12h20" stroke="#121b21" stroke-width="1.75"/></svg></div>`;
    for (const [markup, x] of [
      [ICON2, 500],
      [
        `<div data-name="Card" style="display:flex;padding:8px;width:80px;height:40px"><div data-component="Icon" style="width:18px;height:18px;color:var(--color-accent)"></div></div>`,
        300,
      ],
    ] as const) {
      const imp = await planMarkupImport({
        file,
        pageId: k.pageId,
        markup,
        position: { x, y: 0 },
        build: { autoLoadFonts: false },
      });
      expect(imp.warnings.join('\n')).not.toMatch(/resized|constraints/);
      file = simulate(file, imp.changes).post;
      file = simulate(
        file,
        planCreateComponent(file, { pageId: k.pageId, shapeIds: [imp.rootIds[0]!] }).changes,
      ).post;
    }
    const plan = await planMarkupImport({
      file,
      pageId: k.pageId,
      markup: `<div data-component="Card"><div data-name="Icon" data-component="Icon B"></div></div>`,
      position: { x: 0, y: 300 },
      build: { autoLoadFonts: false },
    });
    expect(plan.warnings.join('\n')).not.toMatch(/not kept/);
    const o = pageObjects(simulate(file, plan.changes).post, k.pageId) as Objects;
    const head = Object.values(o).find(
      (s) => s['parentId'] === plan.rootIds[0] && s['componentId'],
    )!;
    expect((head['selrect'] as Rec)['width']).toBeCloseTo(18);
    const under = (id: Uuid): Rec[] =>
      ((o[id]!['shapes'] as Uuid[] | undefined) ?? []).flatMap((c) => [o[c]!, ...under(c)]);
    const paths = under(head['id'] as Uuid).filter((s) => s['type'] === 'path');
    expect(paths).toHaveLength(2);
    for (const p of paths) {
      expect((p['strokes'] as Rec[])[0]).toMatchObject({ strokeColor: '#0b6f6a' });
      expect((p['appliedTokens'] as Rec)['strokeColor']).toBe('color.accent');
    }
  });
});
