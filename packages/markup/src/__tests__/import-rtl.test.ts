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
