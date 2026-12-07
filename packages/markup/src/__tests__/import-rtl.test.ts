/**
 * Right-to-left pages: Penpot has no writing direction, so an rtl flex row is
 * stored as a row-reverse (its start is the right edge) and keeps the
 * browser's positions through Penpot's layout pass.
 */
import { describe, expect, it } from 'vitest';
import { executeWrite, ReplicaStore, simulate } from '@penpot-tools/penpot-edit';
import { FakePenpotClient, makeFile } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { pageObjects } from '../shapes.ts';

type Rec = Record<string, any>;

async function written(markup: string) {
  const file = makeFile();
  const plan = await planMarkupImport({
    file,
    pageId: file.pageId,
    markup,
    position: { x: 0, y: 0 },
    build: { autoLoadFonts: false },
  });
  const planned = pageObjects(simulate(file, plan.changes).post, file.pageId) as Record<
    string,
    Rec
  >;
  const client = new FakePenpotClient([file]);
  const store = new ReplicaStore(client);
  const res = await executeWrite({
    client,
    store,
    fileId: file.id,
    plan,
    journal: null,
    lock: false,
    validate: null,
  });
  expect(res.status, (res.warnings ?? []).join('\n')).toBe('written');
  const after = pageObjects(await store.get(file.id), file.pageId) as Record<string, Rec>;
  return { planned, after };
}

const byName = (objs: Record<string, Rec>, n: string) =>
  Object.values(objs).filter((o) => o['name'] === n);

describe('import: rtl', () => {
  it('an rtl flex row is a row-reverse; the layout pass keeps the browser positions', async () => {
    const { planned, after } = await written(
      `<html dir="rtl"><head><style>.bar{display:flex;gap:8px;width:600px}.bar span{display:block;width:60px;height:20px;padding:12px 20px;background:#eee}</style></head><body><div class="bar" data-name="Bar"><span data-name="A">one</span><span data-name="B">two</span><span data-name="C">three</span></div></body></html>`,
    );
    const bar = byName(after, 'Bar')[0]!;
    expect(bar['layoutFlexDir']).toBe('row-reverse');
    const x = (objs: Record<string, Rec>, n: string) => byName(objs, n)[0]!['x'] as number;
    // A at the right edge, C at the left
    expect(x(after, 'A')).toBeGreaterThan(x(after, 'B'));
    expect(x(after, 'B')).toBeGreaterThan(x(after, 'C'));
    for (const n of ['A', 'B', 'C']) expect(x(after, n), n).toBeCloseTo(x(planned, n), 0);
    expect(bar['height']).toBeCloseTo(byName(planned, 'Bar')[0]!['height'], 0);
    // packed at the right edge (CSS's start in rtl; Penpot's reverse keeps start at the left)
    expect(bar['layoutJustifyContent']).toBe('end');
    expect(x(after, 'A') + byName(after, 'A')[0]!['width']).toBeCloseTo(600, 0);
  });

  it('a row-reverse (ltr) packs at the right too', async () => {
    const { planned, after } = await written(
      `<div data-name="Row" style="display:flex;flex-direction:row-reverse;gap:8px;width:400px"><div data-name="P" style="width:50px;height:20px;background:#000"></div><div data-name="Q" style="width:50px;height:20px;background:#000"></div></div>`,
    );
    const x = (objs: Record<string, Rec>, n: string) => byName(objs, n)[0]!['x'] as number;
    expect(x(after, 'P')).toBe(350);
    expect(x(after, 'Q')).toBe(292);
    for (const n of ['P', 'Q']) expect(x(after, n), n).toBeCloseTo(x(planned, n), 0);
  });

  it("an rtl column's items start at the right edge", async () => {
    const { after } = await written(
      `<div dir="rtl" data-name="Col" style="display:flex;flex-direction:column;align-items:flex-start;width:300px"><div data-name="Item" style="width:100px;height:20px;background:#000"></div></div>`,
    );
    expect(byName(after, 'Col')[0]!['layoutAlignItems']).toBe('end');
    expect(byName(after, 'Item')[0]!['x']).toBe(200);
  });
});

/** Every item of `markup` where the browser drew it, after Penpot's layout pass. */
async function matchesChromium(markup: string, items: string[]) {
  const { planned, after } = await written(markup);
  const off: string[] = [];
  for (const n of items) {
    const p = byName(planned, n)[0];
    const a = byName(after, n)[0];
    if (!p || !a) {
      off.push(`${n}: missing`);
      continue;
    }
    if (Math.abs(p['x'] - a['x']) > 0.5 || Math.abs(p['y'] - a['y']) > 0.5)
      off.push(`${n}: Chromium ${p['x']},${p['y']} → ${a['x']},${a['y']}`);
  }
  return off;
}

const item = (n: string) =>
  `<div data-name="${n}" style="width:60px;height:20px;flex:none;background:#000"></div>`;

describe('import: justify-content on every flex direction, ltr and rtl', () => {
  it('each keyword packs where Chromium packs it', async () => {
    const dirs = ['row', 'row-reverse', 'column', 'column-reverse'];
    const justify = [
      'normal',
      'flex-start',
      'flex-end',
      'start',
      'end',
      'left',
      'right',
      'center',
      'space-between',
    ];
    const boards: string[] = [];
    const names: string[] = [];
    for (const d of dirs)
      for (const w of ['ltr', 'rtl'])
        for (const j of justify) {
          const id = `${d}-${w}-${j}`;
          const kids = ['K1', 'K2'].map((k) => `${id}-${k}`);
          names.push(...kids);
          boards.push(
            `<div dir="${w}" data-name="${id}" style="display:flex;flex-direction:${d};justify-content:${j};gap:8px;width:300px;height:120px">${kids.map(item).join('')}</div>`,
          );
        }
    const off = await matchesChromium(
      `<div data-name="All" style="display:flex;flex-direction:column;gap:4px;width:300px">${boards.join('')}</div>`,
      names,
    );
    expect(off).toEqual([]);
  });

  it('wrapping reversed flows keep Chromium’s lines', async () => {
    const cases = [
      ['row-rtl', 'rtl', 'row', 'normal'],
      ['rowrev-ltr', 'ltr', 'row-reverse', 'normal'],
      ['rowrev-rtl', 'rtl', 'row-reverse', 'normal'],
      ['row-rtl-end', 'rtl', 'row', 'flex-end'],
      ['row-rtl-between', 'rtl', 'row', 'space-between'],
      ['colrev', 'ltr', 'column-reverse', 'normal'],
      ['colrev-end', 'ltr', 'column-reverse', 'flex-end'],
    ];
    const names: string[] = [];
    const boards = cases.map(([id, w, d, j]) => {
      const kids = ['K1', 'K2', 'K3', 'K4', 'K5'].map((k) => `${id}-${k}`);
      names.push(...kids);
      const size = d!.startsWith('row') ? 'width:200px' : 'width:300px;height:80px';
      return `<div dir="${w}" data-name="${id}" style="display:flex;flex-wrap:wrap;flex-direction:${d};justify-content:${j};align-content:flex-start;gap:8px;${size}">${kids.map(item).join('')}</div>`;
    });
    const off = await matchesChromium(
      `<div data-name="All" style="display:flex;flex-direction:column;gap:4px;width:300px">${boards.join('')}</div>`,
      names,
    );
    expect(off).toEqual([]);
  });

  it('one item with space-between packs at the flow start, as flex-start (verifier R6a)', async () => {
    const names: string[] = [];
    const boards: string[] = [];
    for (const d of ['row', 'row-reverse', 'column', 'column-reverse'])
      for (const w of ['ltr', 'rtl'])
        for (const j of ['space-between', 'space-around', 'space-evenly'])
          for (const wrap of ['nowrap', 'wrap']) {
            const id = `${d}-${w}-${j}-${wrap}`;
            names.push(`${id}-K1`);
            boards.push(
              `<div dir="${w}" data-name="${id}" style="display:flex;flex-wrap:${wrap};flex-direction:${d};justify-content:${j};width:300px;height:120px">${item(`${id}-K1`)}</div>`,
            );
          }
    const off = await matchesChromium(
      `<div data-name="All" style="display:flex;flex-direction:column;gap:4px;width:300px">${boards.join('')}</div>`,
      names,
    );
    expect(off).toEqual([]);
  });

  it('a wrapping reversed flow whose last line holds one item (space-between) is warned', async () => {
    const file = makeFile();
    const kids = ['K1', 'K2', 'K3', 'K4'].map((k) => item(`W-${k}`)).join('');
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      markup: `<div dir="rtl" data-name="W" style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;width:200px">${kids}</div>`,
      position: { x: 0, y: 0 },
      build: { autoLoadFonts: false },
    });
    expect(plan.warnings.join('\n')).toMatch(
      /"W".*a line with one item: CSS packs it at the flow start \(right\), Penpot at the left/,
    );
  });
});
