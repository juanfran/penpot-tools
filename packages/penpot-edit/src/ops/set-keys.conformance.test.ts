/**
 * Every property `set` accepts, sent once to a real Penpot: stored as planned
 * and undone. A new key needs a sample here (checked without Penpot too).
 *
 *   PENPOT_CONFORMANCE=1 npx vitest run src/ops/set-keys.conformance.test.ts
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { isPenpot221File, PenpotClient } from '../client/index.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { executeUndo, executeWrite } from '../execute.ts';
import { Journal } from '../journal.ts';
import { ReplicaStore } from '../replica.ts';
import { conformanceEnv } from '../testing/conformance-env.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import { planEdit } from './plan.ts';
import { SET_KEYS } from './props.ts';
import { frame, rect, ROOT_ID, text, uuid } from './test-helpers.ts';
import { barePlan } from '../testing/fixtures.ts';

const CONF = conformanceEnv();

const S = {
  flex: frame({ name: 'Flex', x: 0, y: 0, width: 400, height: 200, layout: 'flex' }),
  grid: frame({ name: 'Grid', x: 0, y: 300, width: 400, height: 200, layout: 'grid' }),
  board: frame({ name: 'Board', x: 0, y: 600, width: 400, height: 200 }),
};
const item = rect({ name: 'Item', parentId: S.flex.id, frameId: S.flex.id, width: 40, height: 40 });
const box = rect({
  name: 'Box',
  // undo leaves the namespace it wrote to, as Penpot's dissoc
  pluginData: { 'shared/pt-test': {} },
  parentId: S.board.id,
  frameId: S.board.id,
  x: 20,
  y: 620,
  width: 40,
  height: 40,
});
const label = text({
  name: 'Label',
  text: 'Hello',
  parentId: S.board.id,
  frameId: S.board.id,
  x: 100,
  y: 620,
  width: 120,
  height: 20,
});
const { flex, grid, board } = S;
const shadow = (style: string) => ({
  id: uuid(),
  style,
  color: { color: '#000000', opacity: 0.5 },
  offsetX: 1,
  offsetY: 2,
  blur: 3,
  spread: 4,
  hidden: false,
});

/** Key → the layer it is set on and a value that changes it. */
const SAMPLES: Record<string, [{ id: Uuid }, unknown]> = {
  name: [box, 'Renamed'],
  hidden: [box, true],
  blocked: [box, true],
  fills: [box, [{ fillColor: '#3366ff', fillOpacity: 0.5 }]],
  strokes: [
    box,
    [
      {
        strokeColor: '#112233',
        strokeOpacity: 1,
        strokeWidth: 2,
        strokeAlignment: 'inner',
        strokeStyle: 'dashed',
      },
    ],
  ],
  stroke: [box, '#112233'],
  shadow: [box, [shadow('drop-shadow')]],
  shadows: [box, [shadow('inner-shadow')]],
  blur: [box, { id: uuid(), type: 'layer-blur', value: 6, hidden: false }],
  backgroundBlur: [box, 8],
  opacity: [box, 0.4],
  blendMode: [box, 'multiply'],
  r1: [box, 1],
  r2: [box, 2],
  r3: [box, 3],
  r4: [box, 4],
  radius: [box, [4, 5, 6, 7]],
  constraintsH: [box, 'right'],
  constraintsV: [box, 'bottom'],
  proportionLock: [box, true],
  fixedScroll: [box, true],
  text: [label, 'Bye\nnow'],
  fontFamily: [label, 'Inter'],
  fontSize: [label, 20],
  fontWeight: [label, 700],
  fontStyle: [label, 'italic'],
  lineHeight: [label, 1.5],
  letterSpacing: [label, 2],
  color: [label, '#3366ff'],
  textAlign: [label, 'center'],
  textDirection: [label, 'rtl'],
  listStyleType: [label, 'disc'],
  textTransform: [label, 'uppercase'],
  textDecoration: [label, 'underline'],
  verticalAlign: [label, 'bottom'],
  growType: [label, 'auto-width'],
  width: [box, 60],
  height: [box, 70],
  showContent: [board, true],
  hideFillOnExport: [board, true],
  appliedTokens: [box, { fill: 'color.brand' }],
  layout: [board, 'flex'],
  layoutFlexDir: [flex, 'column'],
  layoutGap: [flex, { rowGap: 4, columnGap: 8 }],
  rowGap: [flex, 4],
  columnGap: [flex, 8],
  layoutGapType: [flex, 'simple'],
  layoutWrapType: [flex, 'wrap'],
  layoutPadding: [flex, { p1: 1, p2: 2, p3: 3, p4: 4 }],
  layoutPaddingType: [flex, 'multiple'],
  layoutJustifyContent: [flex, 'center'],
  layoutJustifyItems: [grid, 'center'],
  layoutAlignContent: [flex, 'center'],
  layoutAlignItems: [flex, 'end'],
  layoutGridDir: [grid, 'column'],
  layoutGridRows: [grid, [{ type: 'fixed', value: 50 }]],
  layoutGridColumns: [grid, [{ type: 'flex', value: 1 }]],
  layoutItemHSizing: [item, 'fill'],
  layoutItemVSizing: [item, 'fill'],
  layoutItemMinW: [item, 10],
  layoutItemMaxW: [item, 300],
  layoutItemMinH: [item, 10],
  layoutItemMaxH: [item, 300],
  layoutItemAlignSelf: [item, 'center'],
  layoutItemAbsolute: [item, true],
  layoutItemZIndex: [item, 2],
  layoutItemMargin: [item, { m1: 1, m2: 2, m3: 3, m4: 4 }],
  layoutItemMarginType: [item, 'multiple'],
  exports: [box, [{ type: 'png', scale: 2, suffix: '@2x' }]],
  hideInViewer: [board, true],
  flipX: [box, true],
  flipY: [box, true],
  grids: [
    board,
    [
      {
        type: 'square',
        display: true,
        params: { size: 16, color: { color: '#ff0000', opacity: 0.2 } },
      },
    ],
  ],
  pluginData: [box, { 'pt-test': { key: 'value' } }],
};

it('every key of set has a sample', () => {
  expect(Object.keys(SAMPLES).sort()).toEqual([...SET_KEYS].sort());
});

describe.skipIf(!CONF.enabled)('set, one property at a time (real backend)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'penpot-set-keys-'));
  const journal = new Journal({ dir: join(dir, 'journal') });
  let client: PenpotClient;
  let store: ReplicaStore;
  let fileId: Uuid;
  let pageId: Uuid;
  let before: ReplicaFile;

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    store = new ReplicaStore(client);
    const name = `set-keys-conformance-${new Date().toISOString()}`;
    fileId = (await client.createFile(CONF.projectId as Uuid, name)).id;
    pageId = (await store.get(fileId)).data.pages[0]!;
    const changes = [flex, grid, board, item, box, label].map(
      (obj) =>
        ({
          type: 'add-obj',
          id: obj.id,
          pageId,
          parentId: obj.parentId ?? ROOT_ID,
          frameId: obj.frameId ?? ROOT_ID,
          obj,
        }) as unknown as Change,
    );
    const seeded = await executeWrite({
      client,
      store,
      fileId,
      journal: null,
      lock: false,
      plan: barePlan(changes),
    });
    expect(seeded.status, JSON.stringify(seeded.warnings)).toBe('written');
    before = await client.getFile(fileId);
  }, 60_000);

  afterAll(async () => {
    rmSync(dir, { recursive: true, force: true });
    if (fileId) await client.deleteFile(fileId);
  }, 60_000);

  it.for(Object.entries(SAMPLES))('%s', async ([key, [layer, value]], ctx) => {
    if (key === 'listStyleType' && !isPenpot221File(before)) return ctx.skip();
    const plan = planEdit(await store.get(fileId, { force: true }), {
      pageId,
      ops: [{ op: 'set', ids: layer.id, props: { [key]: value } }],
    });
    expect(plan.changes, plan.warnings.join('\n')).not.toEqual([]);
    const res = await executeWrite({ client, store, fileId, journal, lock: false, plan });
    expect(res.status, JSON.stringify([res.warnings, res.rejected])).toBe('written');
    const planned = structuredClone(before);
    applyChanges(planned, res.plan.changes);
    const after = await client.getFile(fileId);
    const undo = await executeUndo({
      client,
      store,
      fileId,
      journal,
      lock: false,
      writeId: res.writeId,
    });
    expect(compareReplicas(planned, after), 'stored as planned').toEqual([]);
    expect(undo.status, JSON.stringify(undo.warnings)).toBe('written');
    expect(compareReplicas(before, await client.getFile(fileId)), 'undone').toEqual([]);
  });
});
