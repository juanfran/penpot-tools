/**
 * Stored text geometry stays fresh across every write path: component sync
 * (copies whose text is overridden), undo (partial and token-level), and the
 * `remeasure` op. "Fresh" = the glyphs (`positionData`) sit in the text's box.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from './apply/index.ts';
import { planCreateComponent, planInstantiate, planOverride } from './components/index.ts';
import { executeUndo, executeWrite } from './execute.ts';
import { Journal } from './journal.ts';
import type { MeasureInput, TextMeasurer } from './layout/index.ts';
import { planEdit } from './ops/index.ts';
import { ReplicaStore } from './replica.ts';
import {
  FakePenpotClient,
  frame,
  makeFile,
  objectsOf as rawObjects,
  rect,
  seed,
} from './testing/index.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from './types.ts';

type Rec = Record<string, any>;
const objectsOf = (f: ReplicaFile, p: Uuid) => rawObjects(f, p) as Record<string, Rec>;

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function content(text: string) {
  return {
    type: 'root',
    children: [
      {
        type: 'paragraph-set',
        children: [
          {
            type: 'paragraph',
            children: [{ text, fontId: 'sourcesanspro', fontSize: '14', fills: [] }],
          },
        ],
      },
    ],
  };
}

const CHAR = 7;
const textOf = (c: Rec): string =>
  c?.['text'] ?? ((c?.['children'] as Rec[] | undefined) ?? []).map(textOf).join('');

/** 7px per character, 20px lines; glyphs start at the box's left edge. */
const measurer: TextMeasurer = async (inputs: MeasureInput[]) =>
  inputs.map((i) => {
    const t = textOf(i.content as Rec);
    const width = i.growType === 'auto-width' ? t.length * CHAR : (i.width ?? 0);
    return {
      width,
      height: 20,
      positionData: [
        { x: i.x ?? 0, y: (i.y ?? 0) + 20, width: t.length * CHAR, height: 20, text: t, fills: [] },
      ],
      warnings: [],
    };
  });

function text(o: Rec): Shape {
  const t = o['text'] as string;
  const s: Rec = {
    ...rect({ ...o, width: t.length * CHAR, height: 20 }),
    type: 'text',
    growType: 'auto-width',
    content: content(t),
  };
  s['positionData'] = [
    { x: s['x'], y: s['y'] + 20, width: t.length * CHAR, height: 20, text: t, fills: [] },
  ];
  for (const k of ['r1', 'r2', 'r3', 'r4', 'proportion', 'proportionLock', 'text']) delete s[k];
  return s as unknown as Shape;
}

const plan = (changes: Change[]): WritePlan => ({
  changes,
  inverse: [],
  preconditions: [],
  diff: [],
  warnings: [],
  rootIds: [],
});

const set = (pageId: Uuid, id: Uuid, attrs: Rec) =>
  ({
    type: 'mod-obj',
    pageId,
    id,
    operations: Object.entries(attrs).map(([attr, val]) => ({ type: 'set', attr, val })),
  }) as unknown as Change;

/** Glyph left edge minus box left edge (0 when fresh). */
function drift(file: ReplicaFile, pageId: Uuid, id: Uuid): number {
  const s = objectsOf(file, pageId)[id] as Rec;
  const pd = s['positionData'] as Rec[] | null;
  if (!pd?.length) return NaN;
  return pd[0]!['x'] - s['selrect']['x'];
}

function env(file: ReplicaFile) {
  const client = new FakePenpotClient([file]);
  const store = new ReplicaStore(client);
  const dir = mkdtempSync(join(tmpdir(), 'penpot-text-fresh-'));
  dirs.push(dir);
  return {
    client,
    common: {
      client,
      store,
      fileId: file.id,
      journal: new Journal({ dir: join(dir, 'journal') }),
      lock: { dir: join(dir, 'locks') } as const,
    },
    store,
  };
}

describe('text geometry stays fresh', () => {
  it('component sync does not drift an overridden copy text further on every write', async () => {
    // Main "Row" (flex row, hugging): [Day "Mon"][Speed "12 kn"]. A copy with
    // a longer Day ("Saturday") pushes its Speed right; both texts overridden.
    let file: ReplicaFile = makeFile();
    const pageId = file.data.pages[0]!;
    const row = frame({
      name: 'Row',
      width: 200,
      height: 20,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutGap: { rowGap: 0, columnGap: 8 },
      layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
      layoutItemHSizing: 'auto',
    });
    const day = text({ name: 'Day', text: 'Mon', parentId: row.id, frameId: row.id });
    const speed = text({
      name: 'Speed',
      text: '12 kn',
      x: 29,
      parentId: row.id,
      frameId: row.id,
    });
    // flex flow runs from the end of `shapes`: Day first
    seed(file, pageId, [row, speed, day]);
    const apply = (p: WritePlan) => {
      const next = structuredClone(file);
      applyChanges(next, p.changes);
      file = next;
    };
    const comp = planCreateComponent(file, { pageId, shapeIds: [row.id] });
    apply(comp);
    const inst = planInstantiate(file, null, comp.componentId, { pageId, x: 0, y: 100 });
    apply(inst);
    const kids = objectsOf(file, pageId)[inst.copyId]!['shapes'] as Uuid[];
    const [copySpeed, copyDay] = kids as [Uuid, Uuid];
    const { common, client } = env(file);
    const layout = { measureText: measurer };
    for (const [id, t] of [
      [copyDay, 'Saturday'],
      [copySpeed, '14 kn'],
    ] as const) {
      const w = await executeWrite({
        ...common,
        plan: planOverride(await common.store.get(file.id), id, { text: t }),
        layout,
      });
      expect(w.warnings).toEqual([]);
      expect(w.status).toBe('written');
    }
    const server = () => client.server(file.id);
    expect(objectsOf(server(), pageId)[copySpeed]!['selrect']['x']).toBe(8 * CHAR + 8);
    expect(drift(server(), pageId, copySpeed)).toBeCloseTo(0);
    // edit the main again and again: the copy is synced and re-laid out each time
    for (let i = 0; i < 6; i++) {
      {
        // with and without a text measurer
        const res = await executeWrite({
          ...common,
          plan: plan([set(pageId, row.id, { opacity: i % 2 ? 1 : 0.9 })]),
          layout: i < 3 ? layout : {},
        });
        expect(res.status).toBe('written');
        expect(res.plan.componentSync?.copies).toBe(1);
        expect(drift(server(), pageId, copySpeed)).toBeCloseTo(0);
        if (i < 3) {
          expect(res.warnings?.join('\n') ?? '').not.toMatch(/sticks out/);
          expect(objectsOf(server(), pageId)[copySpeed]!['selrect']['x']).toBe(8 * CHAR + 8);
        }
      }
    }
  });

  it('undo re-measures the texts its re-layout resizes, and layout-only changes do not block it', async () => {
    // Column (hugging) with a fill-width auto-height text; write #1 changes the
    // text; a later write re-lays the column out (padding) and moves the text.
    const file = makeFile();
    const pageId = file.data.pages[0]!;
    const col = frame({
      name: 'Col',
      width: 200,
      height: 20,
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutGap: { rowGap: 0, columnGap: 0 },
      layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
      layoutItemVSizing: 'auto',
    });
    const t = text({ name: 'T', text: 'Hello', parentId: col.id, frameId: col.id });
    seed(file, pageId, [col, t]);
    const { common, client } = env(file);
    const layout = { measureText: measurer };
    const edit = planEdit(await common.store.get(file.id), {
      pageId,
      ops: [{ op: 'set', ids: t.id, props: { text: 'Hello there' } }],
    });
    const a = await executeWrite({ ...common, plan: edit, layout });
    expect(a.status).toBe('written');
    const o = () => objectsOf(client.server(file.id), pageId);
    expect(o()[t.id]!['width']).toBe(11 * CHAR);
    const b = await executeWrite({
      ...common,
      plan: plan([set(pageId, col.id, { layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 } })]),
      layout,
    });
    expect(b.status).toBe('written');
    expect(o()[t.id]!['selrect']['x']).toBe(10);
    const u = await executeUndo({ ...common, writeId: a.writeId, layout });
    expect(u.status).toBe('written');
    expect(u.refused).toEqual([]);
    expect(u.warnings?.join('\n') ?? '').not.toMatch(/not re-measured|changed after/);
    expect(textOf(o()[t.id]!['content'])).toBe('Hello');
    // the later padding is kept, the text is measured again in place
    expect(o()[t.id]!['selrect']['x']).toBe(10);
    expect(o()[t.id]!['width']).toBe(5 * CHAR);
    expect(drift(client.server(file.id), pageId, t.id)).toBeCloseTo(0);
  });

  it('remeasure re-measures stale texts and re-lays out; nothing to write when fresh', async () => {
    const file = makeFile();
    const pageId = file.data.pages[0]!;
    const row = frame({
      name: 'Row',
      width: 200,
      height: 20,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutGap: { rowGap: 0, columnGap: 0 },
      layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
      layoutItemHSizing: 'auto',
    });
    const a = text({ name: 'A', text: 'abc', parentId: row.id, frameId: row.id });
    const b = text({ name: 'B', text: 'de', x: 21, parentId: row.id, frameId: row.id });
    seed(file, pageId, [row, b, a]);
    // stale: A's glyphs 40px off its box, and A's box too narrow for "abc"
    const sa = objectsOf(file, pageId)[a.id] as Rec;
    sa['positionData'] = [{ x: 40, y: 20, width: 21, height: 20, text: 'abc', fills: [] }];
    const { common, client } = env(file);
    const layout = { measureText: measurer };
    const op = (f: ReplicaFile) =>
      planEdit(f, { pageId, ops: [{ op: 'remeasure', selector: { within: row.id } }] });
    const res = await executeWrite({
      ...common,
      plan: op(await common.store.get(file.id)),
      layout,
    });
    expect(res.status).toBe('written');
    expect(drift(client.server(file.id), pageId, a.id)).toBeCloseTo(0);
    expect(res.plan.diff.some((d) => d.id === a.id)).toBe(true);
    const again = await executeWrite({
      ...common,
      plan: op(await common.store.get(file.id)),
      layout,
    });
    expect(again.status).toBe('noop');
    const off = await executeWrite({
      ...common,
      plan: op(await common.store.get(file.id)),
      layout: {},
    });
    expect(off.status).toBe('noop');
    expect(off.plan.warnings.join('\n')).toMatch(/remeasure: text measurement is off/);
  });
});
