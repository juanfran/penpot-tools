/**
 * Margins and min/max on flex items (designer report 4.6: a card with
 * `margin` collapsed to 0.01 px after the import). Penpot's CLJS layout (the
 * SVG renderer, a profile's default) ignores the cross-start margin and hugs
 * a `fill` item's cross size as 0.01 under `align-items: stretch`; the import
 * stores `start` on such boards, so both of Penpot's layouts leave every box
 * where Chromium drew it.
 */
import { describe, expect, it } from 'vitest';
import { simulate, withLayout, type ReplicaFile } from '@penpot-tools/penpot-edit';
import { makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects, type Rec } from '../shapes.ts';
import { cardFile, frame, rect, sameSizeText, uuid } from './helpers.ts';

const MARKUP = `<section data-name="Layout margins" style="width:640px;box-sizing:border-box;display:flex;flex-direction:column;gap:24px;padding:24px;background:#F8FAFC">
  <div data-name="Cards" style="display:flex;gap:12px;background:#E2E8F0">
    <div data-name="Card A" style="flex:1;margin:12px;height:60px;background:#fff;border-radius:8px"></div>
    <div data-name="Card B" style="flex:1;margin:12px;min-height:80px;background:#fff;border-radius:8px"></div>
  </div>
  <div data-name="Row A" style="display:flex;gap:12px;background:#E2E8F0;padding:8px">
    <div data-name="A1" style="flex:1;margin:8px;min-width:100px;max-width:200px;min-height:60px;background:#6366F1"></div>
    <div data-name="A2" style="flex:1;margin:0 16px;min-height:60px;background:#22C55E"></div>
    <div data-name="A3" style="width:80px;margin-top:20px;min-height:40px;background:#F97316"></div>
  </div>
  <div data-name="Col B" style="display:flex;flex-direction:column;height:240px;background:#E2E8F0">
    <div data-name="B1" style="margin:12px 24px;min-height:50px;max-height:80px;background:#6366F1"></div>
    <div data-name="B2" style="flex:1;margin:12px;min-height:40px;background:#22C55E"></div>
  </div>
  <div data-name="Col C" style="display:flex;flex-direction:column;align-items:flex-start;background:#E2E8F0">
    <div data-name="C1" style="margin:16px;min-height:48px;min-width:200px;background:#6366F1"></div>
  </div>
</section>`;

const NAMES = ['Cards', 'Card A', 'Card B', 'Row A', 'A1', 'A2', 'A3', 'Col B', 'B1', 'B2', 'C1'];

async function importLaidOut(renderer: 'svg' | 'wasm') {
  const { file } = cardFile();
  const plan = await planMarkupImport({
    file,
    pageId: file.pageId,
    markup: MARKUP,
    position: { x: 0, y: 800 },
    build: { autoLoadFonts: false },
  });
  const planned = simulate(file, plan.changes).post;
  const lay = await withLayout(file, plan.changes, {
    measureText: sameSizeText as never,
    renderer,
  });
  const after = simulate(file, lay.changes).post;
  return { planned, after, pageId: file.pageId };
}

const named = (f: ReplicaFile, pageId: string, name: string): Rec =>
  Object.values(pageObjects(f, pageId as never)).find((o) => o['name'] === name)!;
const box = (s: Rec) =>
  [s['x'], s['y'], s['width'], s['height']].map((v) => Math.round((v as number) * 100) / 100);

describe('flex items with margins and min/max (import)', () => {
  it.each(['svg', 'wasm'] as const)(
    "Penpot's %s layout keeps every box where the browser drew it",
    async (renderer) => {
      const { planned, after, pageId } = await importLaidOut(renderer);
      for (const n of NAMES)
        expect([n, ...box(named(after, pageId, n))]).toEqual([
          n,
          ...box(named(planned, pageId, n)),
        ]);
      // a card with a margin keeps its height (it was 0.01 under CLJS)
      expect(named(after, pageId, 'Card A')['height']).toBe(60);
      expect(named(after, pageId, 'Cards')['height']).toBe(104);
    },
  );

  it('stores align-items start only on the boards whose items need it', async () => {
    const { planned, pageId } = await importLaidOut('svg');
    expect(named(planned, pageId, 'Cards')['layoutAlignItems']).toBe('start');
    expect(named(planned, pageId, 'Row A')['layoutAlignItems']).toBe('start');
    expect(named(planned, pageId, 'Col B')['layoutAlignItems']).toBe('start');
    // fill-width children of a fixed-width column without margins: stretch stays
    expect(named(planned, pageId, 'Layout margins')['layoutAlignItems']).toBe('stretch');
    expect(named(planned, pageId, 'Col C')['layoutAlignItems']).toBe('start');
  });
});

describe('a margin added by a patch to an item of a stretch board', () => {
  it('stores the board as start, so the SVG renderer layout keeps the margin', async () => {
    const file = makeFile();
    const ids = { col: uuid(), a: uuid() };
    seed(file, file.pageId, [
      frame({
        id: ids.col,
        name: 'Col',
        x: 0,
        y: 0,
        width: 300,
        height: 200,
        layout: 'flex',
        layoutFlexDir: 'column',
        layoutGap: { rowGap: 0, columnGap: 0 },
        layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
        layoutAlignItems: 'stretch',
        layoutJustifyContent: 'start',
      }),
      rect({
        id: ids.a,
        name: 'A',
        x: 0,
        y: 0,
        width: 300,
        height: 40,
        parentId: ids.col,
        frameId: ids.col,
        layoutItemHSizing: 'fill',
        layoutItemVSizing: 'fix',
      }),
    ]);
    const m = await toEditableMarkup(file, [ids.col], { pageId: file.pageId });
    const tag = new RegExp(`<div data-id="${ids.a}"[^>]*>`).exec(m)![0];
    const edited = m.replace(tag, tag.replace(/style="([^"]*)"/, 'style="$1;margin:12px 24px"'));
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.col,
      markup: edited,
      measureText: sameSizeText,
    });
    expect(plan.warnings.join('\n')).toMatch(/"Col": align-items stored as flex-start/);
    const lay = await withLayout(file, plan.changes, {
      measureText: sameSizeText as never,
      renderer: 'svg',
    });
    const after = simulate(file, lay.changes).post;
    expect(named(after, file.pageId, 'Col')['layoutAlignItems']).toBe('start');
    expect(box(named(after, file.pageId, 'A'))).toEqual([24, 12, 252, 40]);
    // the read-back says it, and sending it back writes nothing more
    const back = await toEditableMarkup(after, [ids.col], { pageId: file.pageId });
    expect(back).toMatch(/align-items:flex-start/);
  });
});
