import { mkdtempSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { executeWrite } from '../execute.ts';
import { planEdit } from '../ops/index.ts';
import { ReplicaStore } from '../replica.ts';
import { FakePenpotClient } from '../testing/fake-client.ts';
import { frame, makeFile, rect, seed } from '../testing/fixtures.ts';
import { textShape } from '../tokens/testing.ts';
import type { Change } from '@penpot-tools/penpot-model';
import type { Shape } from '../types.ts';
import { layoutFitWarnings } from './fit.ts';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

function setup(shapes: (pageId: string) => Shape[]) {
  const f = makeFile();
  seed(f, f.pageId, shapes(f.pageId));
  const client = new FakePenpotClient([f]);
  const store = new ReplicaStore(client);
  const dir = mkdtempSync(join(tmpdir(), 'penpot-fit-'));
  dirs.push(dir);
  const write = (ops: Parameters<typeof planEdit>[1]['ops'], dryRun = false) =>
    executeWrite({
      client,
      store,
      fileId: f.id,
      plan: planEdit(f, { pageId: f.pageId, ops }),
      dryRun,
      journal: null,
      lock: { dir: join(dir, 'locks') },
    });
  return { f, write };
}

const layoutLines = (w: readonly string[] | undefined) =>
  (w ?? []).filter((l) => l.startsWith('layout:'));

describe('layout warnings on writes', () => {
  // A card filling the height of a row that hugs it is sized by
  // its siblings; an 8th day row overflowed it and the write said nothing.
  function forecast() {
    const row = frame({
      name: 'Row',
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutItemVSizing: 'auto',
    });
    const side = rect({ name: 'Side', x: 0, y: 0, width: 100, height: 200, parentId: row.id });
    const card = frame({
      name: 'Forecast',
      x: 100,
      y: 0,
      width: 150,
      height: 200,
      parentId: row.id,
      frameId: row.id,
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutItemVSizing: 'fill',
    });
    const days = [0, 1, 2].map((i) =>
      rect({
        name: 'Day row',
        x: 100,
        y: i * 50,
        width: 150,
        height: 50,
        parentId: card.id,
        frameId: card.id,
      }),
    );
    return { row, side, card, days };
  }

  it('reports a child that the write pushes out of its layout board, with the fill/hug cause', async () => {
    const s = forecast();
    const { write } = setup(() => [s.row, s.side, s.card, ...s.days]);
    const quiet = await write([{ op: 'rename', ids: s.side.id, name: 'Sidebar' }]);
    expect(layoutLines(quiet.warnings)).toEqual([]);
    const res = await write([{ op: 'duplicate', ids: s.days[0]!.id, count: 3 }]);
    expect(res.status).toBe('written');
    // 6 rows of 50 in a card the 200px row gives it: two are out, one line.
    expect(layoutLines(res.warnings)).toEqual([
      'layout: 2 layers "Forecast / Day row" sticks out of layout board "Forecast" (up to 100px below): the overflow is clipped → "Forecast" fills height in "Row" that hugs: Penpot sizes it from its siblings, not its content; make it hug (auto) or fixed',
    ]);
  });

  it('dryRun resize previews the overflow without writing', async () => {
    const col = frame({
      name: 'Stack',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      layout: 'flex',
      layoutFlexDir: 'column',
    });
    const a = rect({ name: 'A', width: 100, height: 40, parentId: col.id, frameId: col.id });
    const b = rect({ name: 'B', y: 40, width: 100, height: 40, parentId: col.id, frameId: col.id });
    const { write } = setup(() => [col, a, b]);
    const res = await write([{ op: 'resize', ids: col.id, height: 60 }], true);
    expect(res.status).toBe('dry-run');
    expect(layoutLines(res.warnings)).toEqual([
      'layout: "Stack / A" sticks out of layout board "Stack" (20px below): the overflow is clipped → let it shrink (fill/auto sizing), or make the board hug or grow',
    ]);
  });

  it('a resize that squeezes a fill layer to 0.01 names it, what took the space and the fix', async () => {
    // verifier B5 F1: narrowing a row whose fixed siblings keep their size
    const row = frame({
      name: 'Row',
      x: 0,
      y: 0,
      width: 400,
      height: 40,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutGap: { rowGap: 0, columnGap: 10 },
    });
    const kid = (name: string, width: number, extra: Record<string, unknown> = {}) =>
      rect({ name, width, height: 40, parentId: row.id, frameId: row.id, ...extra });
    const grow = kid('Grow', 40, { layoutItemHSizing: 'fill' });
    const a = kid('Fixed A', 200);
    const b = kid('Fixed B', 140);
    const { write } = setup(() => [row, grow, a, b]);
    const res = await write([{ op: 'resize', ids: row.id, width: 360 }]);
    expect(res.status).toBe('written');
    expect(layoutLines(res.warnings)).toEqual([
      'layout: "Row / Grow" collapsed to 0.01×40 (width): its siblings take the whole width of "Row" (fixed "Fixed A" 200px, "Fixed B" 140px; gaps and margins 20px: 360 of 360px), so Penpot gives this fill layer its min width → give it a min width (layoutItemMinW), or let a fixed sibling "Fixed A" fill too (layoutItemHSizing: "fill", with a min width) so it shrinks with "Row"',
    ]);
    // already collapsed: a further resize does not repeat it
    const again = await write([{ op: 'resize', ids: row.id, width: 359 }]);
    expect(layoutLines(again.warnings)).toEqual([]);
  });

  it('an issue already there is not new after a rename or a few px more', async () => {
    const col = frame({
      name: 'Stack',
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      layout: 'flex',
      layoutFlexDir: 'column',
    });
    const a = rect({ name: 'A', y: 40, width: 100, height: 40, parentId: col.id, frameId: col.id });
    const b = rect({ name: 'B', width: 100, height: 40, parentId: col.id, frameId: col.id });
    const { write } = setup(() => [col, a, b]);
    const renamed = await write([
      { op: 'rename', ids: col.id, name: 'Pile' },
      { op: 'rename', ids: a.id, name: 'First' },
      { op: 'set', ids: a.id, props: { opacity: 0.9 } },
    ]);
    expect(renamed.status).toBe('written');
    expect(layoutLines(renamed.warnings)).toEqual([]);
    const taller = await write([{ op: 'resize', ids: col.id, height: 56 }]);
    expect(taller.status).toBe('written');
    expect(layoutLines(taller.warnings)).toEqual([]);
  });

  it('edit set fill in a hugging parent fixes the parent (as the editor does): nothing collapses', async () => {
    const row = frame({
      name: 'Toolbar',
      x: 0,
      y: 0,
      width: 200,
      height: 40,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutItemHSizing: 'auto',
    });
    const btn = rect({ name: 'Button', width: 80, height: 40, parentId: row.id, frameId: row.id });
    const { write } = setup(() => [row, btn]);
    const res = await write([{ op: 'set', ids: btn.id, props: { layoutItemHSizing: 'fill' } }]);
    expect(layoutLines(res.warnings)).toEqual([]);
  });
});

describe('overlaps a write creates', () => {
  // a plain panel: two cards side by side (each with a text), two loose texts
  function panel() {
    const p = frame({ name: 'Panel', x: 0, y: 0, width: 600, height: 300 });
    const kid = { parentId: p.id, frameId: p.id };
    const a = frame({ name: 'Card A', x: 0, y: 0, width: 200, height: 100, ...kid });
    const b = frame({ name: 'Card B', x: 150, y: 0, width: 200, height: 100, ...kid });
    const t = (name: string, x: number, y: number, w: number, parent: Shape) =>
      textShape({
        name,
        x,
        y,
        width: w,
        height: 20,
        growType: 'fixed',
        parentId: parent.id,
        frameId: parent.id,
      });
    const left = t('LeftText', 10, 10, 180, a);
    const mover = t('Mover', 210, 40, 130, b);
    const title = t('Title', 10, 200, 150, p);
    const sub = t('Sub', 10, 250, 150, p);
    return { shapes: [p, a, b, left, mover, title, sub], left, mover, title, sub };
  }
  const overlapLines = (w: readonly string[] | undefined) =>
    layoutLines(w).filter((l) => / overlaps /.test(l));

  it('a text moved onto a sibling text', async () => {
    const s = panel();
    const { write } = setup(() => s.shapes);
    const res = await write([{ op: 'move', ids: s.sub.id, dy: -45 }]);
    expect(res.status).toBe('written');
    expect(overlapLines(res.warnings)).toEqual([
      expect.stringMatching(/^layout: "Panel \/ Sub" overlaps "Title" by 150×15px/),
    ]);
    // already there: a rename does not repeat it
    const again = await write([{ op: 'rename', ids: s.sub.id, name: 'Subtitle' }]);
    expect(overlapLines(again.warnings)).toEqual([]);
  });

  it('a text moved onto a text in a neighbouring card', async () => {
    const s = panel();
    const { write } = setup(() => s.shapes);
    const res = await write([{ op: 'move', ids: s.mover.id, dx: -50, dy: -30 }]);
    expect(res.status).toBe('written');
    expect(overlapLines(res.warnings)).toEqual([
      expect.stringMatching(/^layout: "Card B \/ Mover" text overlaps text "LeftText" by 30×/),
    ]);
  });

  it('new overlapping sibling texts (an import)', () => {
    const s = panel();
    const pre = makeFile();
    seed(pre, pre.pageId, s.shapes.slice(0, 3));
    const post = structuredClone(pre);
    const n1 = textShape({
      name: 'New 1',
      x: 300,
      y: 150,
      width: 150,
      height: 20,
      growType: 'fixed',
      parentId: s.shapes[0]!.id,
      frameId: s.shapes[0]!.id,
    });
    const n2 = textShape({
      name: 'New 2',
      x: 320,
      y: 155,
      width: 150,
      height: 20,
      growType: 'fixed',
      parentId: s.shapes[0]!.id,
      frameId: s.shapes[0]!.id,
    });
    seed(post, post.pageId, [n1, n2]);
    const changes = [n1, n2].map(
      (x) => ({ type: 'add-obj', pageId: pre.pageId, id: x.id, obj: x }) as unknown as Change,
    );
    expect(layoutFitWarnings(pre, post, changes).filter((l) => / overlaps /.test(l))).toEqual([
      expect.stringMatching(/^layout: "Panel \/ New 2" overlaps "New 1"/),
    ]);
  });

  it('clip lines: the same issue on many boards is one line, the names aside', () => {
    const pre = makeFile();
    const post = structuredClone(pre);
    const made: Shape[] = [];
    for (let i = 0; i < 6; i++) {
      const card = frame({ name: `Card${i}`, x: i * 120, y: 0, width: 100, height: 40 });
      made.push(
        card,
        textShape({
          name: `Label${i}`,
          x: i * 120 + 10,
          y: 30,
          width: 80,
          height: 20,
          growType: 'fixed',
          parentId: card.id,
          frameId: card.id,
        }),
      );
    }
    seed(post, post.pageId, made);
    const changes = made.map(
      (x) => ({ type: 'add-obj', pageId: pre.pageId, id: x.id, obj: x }) as unknown as Change,
    );
    const lines = layoutFitWarnings(pre, post, changes);
    expect(lines.filter((l) => /cut by board/.test(l))).toEqual([
      expect.stringMatching(
        /^layout: 6 layers "Card\d \/ Label\d", "Card\d \/ Label\d", "Card\d \/ Label\d" … text cut by board "Card\d" \(\+5 more\) \(clips content\)/,
      ),
    ]);
    expect(lines.join('\n')).not.toMatch(/more \(lint lists them\)/);
  });
});

describe('a copy’s auto-width text past its padding', () => {
  // Designer report: a long label in a 260 px button copy ran into its
  // padding (1 px short of the edge), and nothing said so.
  function copyWith(textWidth: number, sizing: 'fix' | 'auto' = 'fix') {
    const f = makeFile();
    const copy = frame({
      name: 'Button copy',
      x: 0,
      y: 0,
      width: 100,
      height: 40,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutPadding: { p1: 10, p2: 16, p3: 10, p4: 16 },
      layoutItemHSizing: sizing,
      shapeRef: 'main-id',
    } as never);
    const label = textShape({
      name: 'Label',
      x: 16,
      y: 10,
      width: textWidth,
      height: 20,
      growType: 'auto-width',
      parentId: copy.id,
      frameId: copy.id,
    });
    seed(f, f.pageId, [copy, label]);
    return { f, label };
  }
  const widen = (f: ReturnType<typeof makeFile>, id: string, width: number) => {
    const post = structuredClone(f);
    const objs = post.data.pagesIndex[f.pageId]!.objects as unknown as Record<string, any>;
    const s = objs[id]!;
    s.width = width;
    s.positionData = null; // the box, as the glyphs of a re-measured text
    s.selrect = { ...s.selrect, width, x2: s.selrect.x1 + width };
    s.points = [
      { x: s.x, y: s.y },
      { x: s.x + width, y: s.y },
      { x: s.x + width, y: s.y + s.height },
      { x: s.x, y: s.y + s.height },
    ];
    const changes = [
      { type: 'mod-obj', id, pageId: f.pageId, operations: [] },
    ] as unknown as Change[];
    return layoutFitWarnings(f, post, changes);
  };

  it('is warned when the write makes it run into the padding of a fixed copy', () => {
    const { f, label } = copyWith(60);
    const lines = widen(f, label.id, 80);
    expect(lines).toEqual([
      'layout: "Button copy / Label" runs past the padding of component copy "Button copy" (12px right): Penpot does not wrap an auto-width text → let the text wrap (auto-height with fill width), shorten it, or widen / hug the copy',
    ]);
  });

  it('not when it still fits, or the copy hugs', () => {
    const { f, label } = copyWith(60);
    expect(widen(f, label.id, 68)).toEqual([]);
    const hug = copyWith(60, 'auto');
    expect(widen(hug.f, hug.label.id, 80)).toEqual([]);
  });
});
