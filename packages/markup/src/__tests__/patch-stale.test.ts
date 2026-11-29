/**
 * Regressions from an end-to-end run: markup re-sent after one's own write,
 * stale markup, and new empty layout boards.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges, planEdit, type Change } from '@penpot-tools/penpot-edit';
import { MarkupError, planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { cardFile, sameSizeText } from './helpers.ts';

type Add = Change & { id: string; obj: Record<string, unknown>; parentId: string };

const SVG =
  '<svg data-name="Bell icon" viewBox="0 0 24 24" style="width:24px;height:24px;flex-shrink:0"><path d="M4 12L9 17L20 6" stroke="#00aa00" stroke-width="1.6666666666666667" fill="none"/></svg>';

/** The card with a new svg icon in its list, written (as if by a first patch). */
async function withIcon() {
  const { file, ids } = cardFile();
  const base = await toEditableMarkup(file, [], { pageId: file.pageId });
  const anchor = new RegExp(`(<div data-id="${ids.c}"[^\\n]*)`);
  const plan = await planMarkupPatch({
    file,
    pageId: file.pageId,
    target: 'page',
    markup: base.replace(anchor, `$1\n${SVG}`),
    measureText: sameSizeText,
  });
  applyChanges(file, plan.changes);
  const icon = (plan.changes.find(
    (c) => c.type === 'add-obj' && (c as Add).obj['name'] === 'Bell icon',
  ) as Add)!.id;
  return { file, ids, icon };
}

describe('markup read before a write of its own', () => {
  it('an <svg> whose layer moved since (same drawing, shifted coordinates) is not an edit', async () => {
    const { file, ids, icon } = await withIcon();
    const read = await toEditableMarkup(file, [], { pageId: file.pageId });
    expect(read).toContain('data-name="Bell icon"');
    // the agent's own write moves the icon (here: the whole card), so every
    // absolute coordinate inside the svg changes
    const moved = planEdit(file, {
      pageId: file.pageId,
      ops: [{ op: 'move', ids: ids.card, dx: 6, dy: 8 }],
    });
    applyChanges(file, moved.changes);
    const now = await toEditableMarkup(file, [], { pageId: file.pageId });
    // the group's path: its own <svg> (page coordinates)
    const glyph = (pageObjects(file, file.pageId)[icon]!['shapes'] as string[])[0]!;
    const svgOf = (m: string) => new RegExp(`<svg data-id="${glyph}"[^]*?</svg>`).exec(m)![0];
    expect(svgOf(now)).not.toBe(svgOf(read));
    // the old markup, with one real edit (a colour), is accepted: only the colour is written
    const edited = read.replace(/background-color:#ff0000/, 'background-color:#00ff00');
    expect(edited).not.toBe(read);
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: edited,
      measureText: sameSizeText,
    });
    const touched = plan.changes.filter((c) => c.type === 'mod-obj').map((c) => (c as Add).id);
    expect(touched).not.toContain(icon);
    // the path follows the card back like every layer (the stale markup's
    // position), but its drawing is not an edit: no paint written
    const glyphOps = plan.changes
      .filter((c) => c.type === 'mod-obj' && (c as Add).id === glyph)
      .flatMap((c) => (c as unknown as { operations: Array<{ attr: string }> }).operations)
      .map((o) => o.attr);
    expect(glyphOps).not.toContain('strokes');
    expect(glyphOps).not.toContain('fills');
    expect(plan.changes.length).toBeGreaterThan(0);
  });

  it('a real edit inside the <svg> of a path is written on that path, in place', async () => {
    const { file, icon } = await withIcon();
    const glyph = (pageObjects(file, file.pageId)[icon]!['shapes'] as string[])[0]!;
    const read = await toEditableMarkup(file, [], { pageId: file.pageId });
    const edited = read.replace(/stroke="#00aa00"/, 'stroke="#ff0000"');
    expect(edited).not.toBe(read);
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: edited,
      measureText: sameSizeText,
    });
    expect(plan.changes.map((c) => [c.type, (c as Add).id])).toEqual([['mod-obj', glyph]]);
  });

  it('refusals of markup older than the file say it is stale first', async () => {
    const { file, ids } = cardFile();
    const read = await toEditableMarkup(file, [], { pageId: file.pageId });
    const header = `<!-- penpot file=${file.id} page=${file.pageId} target=page rev=3 -->\n`;
    const bad = read.replace(
      `data-id="${ids.a}" data-type="rect"`,
      `data-id="${ids.a}" data-type="circle"`,
    );
    expect(bad).not.toBe(read);
    const run = (currentRevn?: number) =>
      planMarkupPatch({
        file,
        pageId: file.pageId,
        target: 'page',
        markup: header + bad,
        measureText: sameSizeText,
        ...(currentRevn !== undefined ? { currentRevn } : {}),
      });
    const err = await run(5).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MarkupError);
    const issues = (err as MarkupError).issues;
    expect(issues[0]).toMatch(
      /^markup is stale: it was read at rev 3 and the file is at rev 5.*get_html\(\{editable:true\}\)/,
    );
    expect(issues.slice(1).join('\n')).toMatch(/data-type cannot change/);
    // read at the current revision: just the refusal
    const fresh = await run(3).catch((e: unknown) => e);
    expect((fresh as MarkupError).issues[0]).not.toMatch(/stale/);
  });
});

describe('new layout boards', () => {
  it('an empty display:flex element becomes a flex board (not a rect), sized to be visible', async () => {
    const { file, ids } = cardFile();
    const read = await toEditableMarkup(file, [], { pageId: file.pageId });
    const anchor = new RegExp(`(<div data-id="${ids.c}"[^\\n]*)`);
    const row = '<div data-name="Actions" style="display:flex;flex-direction:row;gap:8px"></div>';
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: read.replace(anchor, `$1\n${row}`),
      measureText: sameSizeText,
    });
    const add = plan.changes.find(
      (c) => c.type === 'add-obj' && (c as Add).obj['name'] === 'Actions',
    ) as Add;
    expect(add.obj).toMatchObject({
      type: 'frame',
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutGap: { columnGap: 8 },
      parentId: ids.list,
    });
    expect(add.obj['width'] as number).toBeGreaterThan(0);
    expect(add.obj['height'] as number).toBeGreaterThan(0);
    expect(plan.warnings.join('\n')).toMatch(/"Actions" \(frame, new\): empty layout board/);
    // and children can be added to it later
    applyChanges(file, plan.changes);
    const again = await toEditableMarkup(file, [], { pageId: file.pageId });
    const tag = new RegExp(`(<div data-id="${add.id}"[^>]*>)`);
    const plan2 = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: again.replace(
        tag,
        '$1<div data-name="Dot" style="width:10px;height:10px;background-color:#000000"></div>',
      ),
      measureText: sameSizeText,
    });
    const dot = plan2.changes.find(
      (c) => c.type === 'add-obj' && (c as Add).obj['name'] === 'Dot',
    ) as Add;
    expect(dot.parentId).toBe(add.id);
    expect(pageObjects(file, file.pageId)[add.id]!['type']).toBe('frame');
  });

  it('display:grid with no children is a board too (refused as a new grid, not as a rect)', async () => {
    const { file, ids } = cardFile();
    const read = await toEditableMarkup(file, [], { pageId: file.pageId });
    const anchor = new RegExp(`(<div data-id="${ids.c}"[^\\n]*)`);
    const err = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: read.replace(
        anchor,
        '$1\n<div data-name="Cells" style="display:grid;width:100px;height:40px"></div>',
      ),
      measureText: sameSizeText,
    }).catch((e: unknown) => e);
    const issues = (err as MarkupError).issues.join('\n');
    expect(issues).toMatch(/"Cells" \(frame, new\)/);
    expect(issues).not.toMatch(/only boards/);
  });
});

describe('new flex children', () => {
  it('align-self:stretch on the cross axis fills the parent', async () => {
    const { file, ids } = cardFile();
    const read = await toEditableMarkup(file, [], { pageId: file.pageId });
    const anchor = new RegExp(`(<div data-id="${ids.c}"[^\\n]*)`);
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: read.replace(
        anchor,
        '$1\n<div data-name="Bar" style="height:6px;align-self:stretch;background-color:#000000"></div>',
      ),
      measureText: sameSizeText,
    });
    const add = plan.changes.find(
      (c) => c.type === 'add-obj' && (c as Add).obj['name'] === 'Bar',
    ) as Add;
    // List is a 260px column: the bar spans it
    expect(add.obj).toMatchObject({ layoutItemHSizing: 'fill', width: 260, height: 6 });
  });
});
