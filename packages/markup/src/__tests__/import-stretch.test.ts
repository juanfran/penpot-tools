/**
 * Boxes the browser stretched are never imported hugging (design trial r6,
 * `tmp/design-trial/gpt/r6/desktop.html`): a `width:100%` stack in a
 * `align-items:flex-start` panel, `justify-content:space-between` rows at
 * `width:100%`, and copies at `width:100%` inside them. Penpot's layout pass
 * (ours, as executeWrite runs it) must leave every box where Chromium drew
 * it, and no hugging board may keep children that fill it.
 */
import { describe, expect, it } from 'vitest';
import { simulate, withLayout, type ReplicaFile } from '@penpot-tools/penpot-edit';
import { planMarkupImport } from '../import.ts';
import { pageObjects, type Rec } from '../shapes.ts';
import { cardFile, sameSizeText } from './helpers.ts';

const row = (day: string) =>
  `<div data-name="${day} row" style="display:flex;justify-content:space-between;width:100%;"><div data-name="${day}" style="white-space:nowrap">${day}</div><div data-name="${day} wind" style="white-space:nowrap">14 NE</div></div>`;

// The trial's forecast panel, plain layers.
const FORECAST = `<div data-name="Forecast" style="display:flex;flex-direction:column;gap:16px;width:440px;padding:24px;box-sizing:border-box;align-items:flex-start;font-family:Inter">
  <div data-name="Forecast heading" style="display:flex;width:100%;justify-content:space-between;align-items:center"><div data-name="Title" style="white-space:nowrap">7-day forecast</div><div data-name="Legend" style="white-space:nowrap">knots</div></div>
  <div data-name="Forecast rows" style="display:flex;flex-direction:column;gap:4px;width:100%">${row('Wed')}${row('Thu')}</div>
</div>`;

// The same with the rows as copies of a "Day row" component at width:100%.
const COPIES = `<div data-main="Day row" style="display:flex;justify-content:space-between;width:300px;font-family:Inter"><div data-name="Day" style="white-space:nowrap">Mon</div><div data-name="Wind" style="white-space:nowrap">10 E</div></div>
<div data-name="Forecast" style="display:flex;flex-direction:column;gap:16px;width:440px;padding:24px;box-sizing:border-box;align-items:flex-start;font-family:Inter">
  <div data-name="Forecast rows" style="display:flex;flex-direction:column;gap:4px;width:100%">
    <div data-name="Wed row" data-component="Day row" style="width:100%"><div data-name="Day">Wed</div></div>
    <div data-name="Thu row" data-component="Day row" style="width:100%"><div data-name="Day">Thu</div></div>
  </div>
</div>`;

async function importLaidOut(markup: string) {
  const { file } = cardFile();
  const plan = await planMarkupImport({
    file,
    pageId: file.pageId,
    markup,
    position: { x: 0, y: 800 },
    build: { autoLoadFonts: false },
  });
  const planned = simulate(file, plan.changes, plan.intents ? { intents: plan.intents } : {}).post;
  const lay = await withLayout(file, plan.changes, {
    measureText: sameSizeText as never,
    ...(plan.intents ? { intents: plan.intents } : {}),
  });
  const after = simulate(file, lay.changes, plan.intents ? { intents: plan.intents } : {}).post;
  return { plan, planned, after, pageId: file.pageId };
}

const objectsNamed = (f: ReplicaFile, pageId: string, name: string): Rec[] =>
  Object.values(pageObjects(f, pageId as never)).filter((o) => o['name'] === name);
const named = (f: ReplicaFile, pageId: string, name: string): Rec =>
  objectsNamed(f, pageId, name)[0]!;

/** Hugging flex boards that keep `fill` children on that axis (Penpot collapses them). */
function hugsAroundFills(f: ReplicaFile, pageId: string): string[] {
  const objects = pageObjects(f, pageId as never);
  const out: string[] = [];
  for (const s of Object.values(objects)) {
    if (s['layout'] !== 'flex') continue;
    const kids = ((s['shapes'] as string[]) ?? []).map((k) => objects[k]!).filter(Boolean);
    const col = String(s['layoutFlexDir']).startsWith('column');
    const inFlow = kids.filter((k) => !k['layoutItemAbsolute']);
    const fw = inFlow.filter((k) => k['layoutItemHSizing'] === 'fill');
    const fh = inFlow.filter((k) => k['layoutItemVSizing'] === 'fill');
    if (
      s['layoutItemHSizing'] === 'auto' &&
      fw.length &&
      (col ? fw.length === inFlow.length : true)
    )
      out.push(`${String(s['name'])} width`);
    if (
      s['layoutItemVSizing'] === 'auto' &&
      fh.length &&
      (col ? true : fh.length === inFlow.length)
    )
      out.push(`${String(s['name'])} height`);
  }
  return out;
}

describe('import: what the browser stretched does not hug', () => {
  it('a width:100% stack and space-between rows keep the panel width after the layout pass', async () => {
    const { planned, after, pageId } = await importLaidOut(FORECAST);
    for (const n of ['Forecast heading', 'Forecast rows', 'Wed row', 'Thu row']) {
      const s = named(after, pageId, n);
      expect(s['layoutItemHSizing'], n).not.toBe('auto');
      expect(s['width'], n).toBeCloseTo(392, 1);
    }
    // the layout pass leaves every box where Chromium drew it
    for (const s of Object.values(pageObjects(planned, pageId as never))) {
      const a = pageObjects(after, pageId as never)[s['id'] as string]!;
      for (const k of ['x', 'y', 'width', 'height'])
        expect(Math.abs(Number(a[k]) - Number(s[k])), `${String(s['name'])} ${k}`).toBeLessThan(1);
    }
    // the legend stays at the right end of its row
    const legend = named(after, pageId, 'Legend');
    expect(Number(legend['x']) + Number(legend['width'])).toBeCloseTo(24 + 392, 0);
    expect(hugsAroundFills(after, pageId)).toEqual([]);
  });

  it('copies at width:100% fill the stack: nothing collapses, the rows span the panel', async () => {
    const { plan, after, pageId } = await importLaidOut(COPIES);
    expect(plan.warnings.join('\n')).not.toMatch(/collapses/);
    expect(hugsAroundFills(after, pageId)).toEqual([]);
    for (const n of ['Wed row', 'Thu row']) {
      const s = named(after, pageId, n);
      expect(s['layoutItemHSizing'], n).toBe('fill');
      expect(s['width'], n).toBeCloseTo(392, 1);
      const wind = Object.values(pageObjects(after, pageId as never)).find(
        (o) => o['parentId'] === s['id'] && o['name'] === 'Wind',
      )!;
      expect(Number(wind['x']) + Number(wind['width']), `${n} wind at the right end`).toBeCloseTo(
        Number(s['x']) + 392,
        0,
      );
    }
  });

  it('a copy filling a board that hugs it: the board keeps its measured size, fixed (as the editor), noted', async () => {
    // inline-flex: the column shrink-wraps, the copy fills it (width:100%)
    const markup = `<div data-main="Chip" style="display:flex;padding:4px 8px;width:120px;background:#dddddd;font-family:Inter"><div data-name="Label" style="white-space:nowrap">Chip</div></div>
<div data-name="Shelf" style="display:flex;gap:8px;font-family:Inter">
  <div data-name="Stack" style="display:inline-flex;flex-direction:column;gap:4px;background:#f0f0f0">
    <div data-name="A" data-component="Chip" style="width:100%"></div>
    <div data-name="B" data-component="Chip" style="width:100%"></div>
  </div>
</div>`;
    const { plan, planned, after, pageId } = await importLaidOut(markup);
    const stack = named(after, pageId, 'Stack');
    expect(stack['layoutItemHSizing']).toBe('fix');
    expect(Number(stack['width'])).toBeCloseTo(Number(named(planned, pageId, 'Stack')['width']), 1);
    expect(Number(named(after, pageId, 'A')['width'])).toBeGreaterThan(1);
    expect(hugsAroundFills(after, pageId)).toEqual([]);
    expect(plan.warnings.join('\n')).toMatch(/"Stack" \(width\)/);
  });
});
