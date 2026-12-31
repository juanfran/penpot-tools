/**
 * Min / max on an axis sized by its content (designer report: a "button at
 * least 260 wide" written as min-width stayed 145 wide, silently). Penpot up
 * to 2.20 ignores them there and so does the layout pass: the write warns,
 * with the fixed size that does it.
 */
import { describe, expect, it } from 'vitest';
import { executeWrite } from '../execute.ts';
import { planEdit } from '../ops/plan.ts';
import { ReplicaStore } from '../replica.ts';
import { FakePenpotClient, frame, makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import { as221 } from '../testing/overrides-221.ts';
import type { ReplicaFile, Uuid } from '../types.ts';

type Rec = Record<string, any>;

const flex: Rec = {
  layout: 'flex',
  layoutFlexDir: 'row',
  layoutGap: { rowGap: 0, columnGap: 0 },
  layoutGapType: 'multiple',
  layoutPadding: { p1: 10, p2: 16, p3: 10, p4: 16 },
  layoutPaddingType: 'multiple',
  layoutAlignItems: 'start',
  layoutJustifyContent: 'start',
  layoutWrapType: 'nowrap',
};

/** A column holding "Button", a board that hugs a 113 × 29 rect (145 × 49). */
function scene() {
  const file = makeFile();
  const p = file.pageId;
  const col = frame({
    name: 'Column',
    width: 400,
    height: 300,
    ...flex,
    layoutFlexDir: 'column',
    layoutItemHSizing: 'fix',
    layoutItemVSizing: 'fix',
  });
  const btn = frame({
    name: 'Button',
    x: 16,
    y: 10,
    width: 145,
    height: 49,
    parentId: col.id,
    frameId: col.id,
    ...flex,
    layoutItemHSizing: 'auto',
    layoutItemVSizing: 'auto',
  });
  const label = rect({
    name: 'Label',
    x: 32,
    y: 20,
    width: 113,
    height: 29,
    parentId: btn.id,
    frameId: btn.id,
  });
  seed(file, p, [col, btn, label]);
  return { file, p, btn: btn.id as Uuid };
}

async function write(props: Rec, format: (f: ReplicaFile) => ReplicaFile = (f) => f) {
  const s = scene();
  const file = format(s.file);
  const client = new FakePenpotClient([file]);
  const store = new ReplicaStore(client);
  const plan = planEdit(file, { pageId: s.p, ops: [{ op: 'set', ids: s.btn, props }] });
  const res = await executeWrite({
    client,
    store,
    fileId: file.id,
    plan,
    journal: null,
    lock: false,
  });
  return { res, s, file: () => client.server(file.id) };
}

describe('min / max on an axis that fits its content', () => {
  it('a min-width above the hugged width: stored, not applied, warned with the fixed width', async () => {
    const { res, s } = await write({ layoutItemMinW: 260 });
    const w = (res.warnings ?? []).filter((x) => x.includes('min-width 260'));
    expect(w).toEqual([
      `"Button" ${s.btn} fits its content (145 wide): its min-width 260 is stored but not applied, since Penpot up to 2.20 ignores min / max sizes on an axis sized by its content (2.21 applies them). For that width, fix it: edit {op:"resize", ids:"${s.btn}", width:260} (markup: width:260px)`,
    ]);
  });

  it('a max-height below the hugged height is warned too', async () => {
    const { res } = await write({ layoutItemMaxH: 30 });
    expect((res.warnings ?? []).join('\n')).toMatch(
      /fits its content \(49 high\): its max-height 30/,
    );
  });

  it('a file of Penpot 2.21 applies it: the board takes the size, no warning', async () => {
    const { res, s, file } = await write({ layoutItemMinW: 260, layoutItemMaxH: 30 }, as221);
    expect((res.warnings ?? []).join('\n')).not.toMatch(/fits its content/);
    expect(objectsOf(file(), s.p)[s.btn]).toMatchObject({ width: 260, height: 30 });
  });

  it('a bound already met, or on a fixed axis, says nothing', async () => {
    for (const props of [
      { layoutItemMinW: 100 },
      { layoutItemMaxW: 400 },
      { layoutItemHSizing: 'fix', layoutItemMinW: 260 },
    ]) {
      const { res } = await write(props);
      expect((res.warnings ?? []).join('\n')).not.toMatch(/fits its content/);
    }
  });
});
