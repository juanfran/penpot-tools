/**
 * A write that re-lays out a flex row whose `fill` layers have a min / max
 * (designer report §4.6, verifier ff30c4f slice B F2): `R1 a` flex:1
 * min-width:120 margin 4/8 and `R1 b` flex:1 max-width:90 matched the
 * browser at 600 (346 / 90 here), but an `edit resize` of the row to 408
 * stored 190 / 70 where a browser draws 170 / 90, with no warning. Penpot's
 * layout is kept (it is what the editor does) and the write now says so,
 * with both sizes and the fix.
 */
import { describe, expect, it } from 'vitest';
import { cssFillShares, penpotFillShares } from '@penpot-tools/penpot-geom';
import { executeWrite } from '../execute.ts';
import { planEdit } from '../ops/plan.ts';
import { ReplicaStore } from '../replica.ts';
import { FakePenpotClient, frame, makeFile, rect, seed } from '../testing/index.ts';
import type { Uuid } from '../types.ts';

type Rec = Record<string, any>;

const flex: Rec = {
  layout: 'flex',
  layoutFlexDir: 'row',
  layoutGap: { rowGap: 8, columnGap: 8 },
  layoutGapType: 'multiple',
  layoutPadding: { p1: 8, p2: 8, p3: 8, p4: 8 },
  layoutPaddingType: 'multiple',
  layoutAlignItems: 'start',
  layoutJustifyContent: 'start',
  layoutWrapType: 'nowrap',
};

/** Row1 of the verifier's fixture at 584 wide, laid out as Penpot (and the browser) do. */
function scene(minB?: number) {
  const file = makeFile();
  const p = file.pageId;
  const row = frame({ name: 'Row1', width: 584, height: 64, ...flex });
  const item = (name: string, x: number, width: number, extra: Rec) =>
    rect({
      name,
      x,
      y: 8,
      width,
      height: 40,
      parentId: row.id,
      frameId: row.id,
      layoutItemVSizing: 'fix',
      ...extra,
    });
  const a = item('R1 a', 16, 346, {
    layoutItemHSizing: 'fill',
    layoutItemMinW: 120,
    layoutItemMargin: { m1: 4, m2: 8, m3: 4, m4: 8 },
    layoutItemMarginType: 'multiple',
  });
  const b = item('R1 b', 378, 90, {
    layoutItemHSizing: 'fill',
    layoutItemMaxW: 90,
    ...(minB !== undefined ? { layoutItemMinW: minB } : {}),
  });
  const c = item('R1 c', 476, 100, { layoutItemHSizing: 'fix' });
  // Penpot lays out the last of `shapes` first
  seed(file, p, [row, c, b, a]);
  return { file, p, row: row.id as Uuid, a: a.id as Uuid, b: b.id as Uuid, c: c.id as Uuid };
}

async function write(s: ReturnType<typeof scene>, ops: Rec[]) {
  const client = new FakePenpotClient([s.file]);
  const store = new ReplicaStore(client);
  const plan = planEdit(s.file, { pageId: s.p, ops: ops as never });
  return executeWrite({
    client,
    store,
    fileId: s.file.id,
    plan,
    dryRun: true,
    layout: { renderer: 'wasm' },
  });
}

describe('the two sharings', () => {
  it('Row1 at 408: Penpot 190 / 70, CSS 170 / 90', () => {
    // content 392 − gaps 16 − a's margins 16 − c 100
    const fills = [
      { min: 120, max: Infinity },
      { min: 0.01, max: 90 },
    ];
    expect(penpotFillShares(fills, 260).map(Math.round)).toEqual([190, 70]);
    expect(cssFillShares(fills, 260)).toEqual([170, 90]);
  });

  it('CSS freezes a min-held item and shares the rest (sidebar 300 / main 200 in 500)', () => {
    expect(
      cssFillShares(
        [
          { min: 300, max: Infinity },
          { min: 0, max: Infinity },
        ],
        500,
      ),
    ).toEqual([300, 200]);
    expect(
      penpotFillShares(
        [
          { min: 300, max: Infinity },
          { min: 0.01, max: Infinity },
        ],
        500,
      ).map(Math.round),
    ).toEqual([400, 100]);
  });

  it('CSS: no room, every item at its min', () => {
    expect(
      cssFillShares(
        [
          { min: 120, max: Infinity },
          { min: 0, max: 90 },
        ],
        100,
      ),
    ).toEqual([120, 0]);
  });
});

describe('a write that re-lays out min / max fill layers away from CSS', () => {
  it('edit resize of the row warns once, with both sizes and the fix', async () => {
    const s = scene();
    const res = await write(s, [{ op: 'resize', ids: s.row, width: 408 }]);
    const w = (res.warnings ?? []).filter((x) => x.includes('sized by Penpot'));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain(
      `"Row1" ${s.row}: at 408px its fill layers are sized by Penpot's layout, not as a browser would size them in that box: "R1 a" 190px (CSS flexbox 170px); "R1 b" 70px (CSS flexbox 90px)`,
    );
    expect(w[0]).toContain(
      `edit {op:"resize", ids:"${s.a}", width:170}, {op:"resize", ids:"${s.b}", width:90}`,
    );
  });

  it('the size where both agree says nothing', async () => {
    const s = scene();
    const res = await write(s, [{ op: 'resize', ids: s.row, width: 700 }]);
    expect((res.warnings ?? []).join('\n')).not.toMatch(/sized by Penpot/);
  });

  it('an unrelated edit of a board that already differed repeats nothing', async () => {
    const s = scene();
    const first = await write(s, [{ op: 'resize', ids: s.row, width: 408 }]);
    expect((first.warnings ?? []).join('\n')).toMatch(/sized by Penpot/);
    // the file as that write left it (190 / 70), then a recolour of a sibling
    const s2 = scene();
    const objs = s2.file.data.pagesIndex[s2.p]!.objects as unknown as Record<string, Rec>;
    Object.assign(objs[s2.row]!, {
      width: 408,
      selrect: { ...objs[s2.row]!['selrect'], width: 408 },
    });
    const set = (id: Uuid, x: number, width: number) =>
      Object.assign(objs[id]!, { x, width, selrect: { ...objs[id]!['selrect'], x, width } });
    set(s2.a, 16, 190);
    set(s2.b, 222, 70);
    set(s2.c, 300, 100);
    const res = await write(s2, [
      { op: 'set', ids: s2.c, props: { fills: [{ fillColor: '#ff0000', fillOpacity: 1 }] } },
    ]);
    expect((res.warnings ?? []).join('\n')).not.toMatch(/sized by Penpot/);
  });

  it('fill layers without min / max are never compared', async () => {
    const s = scene();
    const objs = s.file.data.pagesIndex[s.p]!.objects as unknown as Record<string, Rec>;
    delete objs[s.a]!['layoutItemMinW'];
    delete objs[s.b]!['layoutItemMaxW'];
    const res = await write(s, [{ op: 'resize', ids: s.row, width: 408 }]);
    expect((res.warnings ?? []).join('\n')).not.toMatch(/sized by Penpot/);
  });
});
