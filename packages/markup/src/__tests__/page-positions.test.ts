/**
 * Page mode: a top-level layer's place on the page is its
 * `position:absolute` + `transform:translate(x, y)`. Markup that leaves
 * them out (a board's own markup, read with it as target, sent as the page)
 * must not move the board to 0,0.
 */
import { describe, expect, it } from 'vitest';
import { simulate } from '@penpot-tools/penpot-edit';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { cardFile, sameSizeText } from './helpers.ts';

const pagePlan = (file: ReturnType<typeof cardFile>['file'], markup: string) =>
  planMarkupPatch({
    file,
    pageId: file.pageId,
    target: 'page',
    markup,
    measureText: sameSizeText,
  });

describe('page mode keeps top-level positions the markup does not give', () => {
  it("a board's own markup sent as the page: text edited, board not moved", async () => {
    const { file, ids } = cardFile();
    const own = await toEditableMarkup(file, [ids.card], { pageId: file.pageId });
    expect(own).not.toMatch(/translate\(100px/);
    const p = await pagePlan(file, own.replace('Hello card', 'Hello there'));
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    expect(post[ids.card]).toMatchObject({ x: 100, y: 100 });
    expect(post[ids.title]).toMatchObject({ x: 120, y: 120 });
    expect(p.diff.map((d) => d.path)).toEqual(['Card / Title']);
    expect(p.warnings.join('\n')).toMatch(
      /"Card" \(frame [0-9a-f]+\): top-level layer without its page position/,
    );
  });

  it('a rotation in a position-less top-level element is kept with its place', async () => {
    const { file, ids } = cardFile();
    const own = await toEditableMarkup(file, [ids.card], { pageId: file.pageId });
    const rotated = own.replace(
      /(data-name="Card"[^>]*style=")position:relative;/,
      '$1transform:rotate(90deg);',
    );
    expect(rotated).toContain('transform:rotate(90deg)');
    const p = await pagePlan(file, rotated);
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    // same box (Penpot keeps the unrotated selrect), rotated about its centre
    expect(post[ids.card]).toMatchObject({ x: 100, y: 100, rotation: 90 });
  });

  it('a new empty element on the page is a board, as when imported', async () => {
    const { file } = cardFile();
    const markup = `<!-- penpot page=${file.pageId} target=page --><div data-name="Screen" style="position:absolute;transform:translate(900px, 0px);width:390px;height:844px"><div data-name="Dot" style="width:9px;height:9px;background:#000"></div></div><div data-name="Empty" style="position:absolute;transform:translate(1400px, 0px);width:390px;height:844px"></div>`;
    const p = await pagePlan(file, markup);
    const made = Object.values(pageObjects(simulate(file, p.changes).post, file.pageId));
    const typeOf = (name: string) => made.find((s) => s.name === name)?.type;
    expect(['Screen', 'Dot', 'Empty'].map(typeOf)).toEqual(['frame', 'rect', 'frame']);
  });

  it('display:flex added and position:relative left out: the top board stays, no error', async () => {
    const { file, ids } = cardFile();
    const own = await toEditableMarkup(file, [ids.list!], { pageId: file.pageId });
    const board = pageObjects(file, file.pageId);
    // the target is itself in a board without layout
    delete board[ids.card!]!['layout'];
    delete board[ids.list!]!['layout'];
    const read = await toEditableMarkup(file, [ids.list!], { pageId: file.pageId });
    expect(read).toMatch(/data-name="List"[^>]*position:relative/);
    expect(own).toContain('position:relative');
    const markup = read.replace('position:relative;', 'display:flex;flex-direction:column;');
    for (const target of [ids.list!, 'page', ids.card!] as const) {
      const p = await planMarkupPatch({
        file,
        pageId: file.pageId,
        target,
        markup,
        measureText: sameSizeText,
      });
      const { x, y } = board[ids.list!]!;
      expect(pageObjects(simulate(file, p.changes).post, file.pageId)[ids.list!]).toMatchObject({
        layout: 'flex',
        layoutFlexDir: 'column',
        x,
        y,
      });
    }
  });

  it('page markup still moves a board through its translate()', async () => {
    const { file, ids } = cardFile();
    const page = await toEditableMarkup(file, [], { pageId: file.pageId });
    const p = await pagePlan(
      file,
      page.replace('translate(100px, 100px)', 'translate(150px, 80px)'),
    );
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    expect(post[ids.card]).toMatchObject({ x: 150, y: 80 });
    expect(p.warnings.join('\n')).not.toMatch(/without its page position/);
  });
});
