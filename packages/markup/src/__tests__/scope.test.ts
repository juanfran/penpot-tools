/**
 * A layer reads the same whatever the read's root (page, an ancestor, its
 * parent): only the root itself carries its own box.
 */
import { describe, expect, it } from 'vitest';
import { frame, makeFile, rect, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { toEditableMarkup } from '../serialize.ts';

function scene() {
  const file = makeFile();
  const ids = { page: uuid(), grid: uuid(), image: uuid(), note: uuid() };
  const screen = frame({
    id: ids.page,
    name: 'Screen',
    x: 0,
    y: 0,
    width: 900,
    height: 500,
    layout: 'flex',
    layoutFlexDir: 'column',
    layoutAlignItems: 'stretch',
    layoutJustifyContent: 'start',
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
  });
  const grid = frame({
    id: ids.grid,
    name: 'Hero',
    x: 0,
    y: 0,
    width: 900,
    height: 400,
    parentId: ids.page,
    frameId: ids.page,
    layout: 'grid',
    layoutGridDir: 'row',
    layoutGridRows: [{ type: 'fixed', value: 400 }],
    layoutGridColumns: [
      { type: 'flex', value: 1 },
      { type: 'fixed', value: 560 },
    ],
    layoutGridCells: {
      c1: {
        id: 'c1',
        row: 1,
        column: 2,
        rowSpan: 1,
        columnSpan: 1,
        position: 'manual',
        shapes: [ids.image],
      },
    },
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutItemHSizing: 'fill',
    layoutItemVSizing: 'fix',
  });
  const image = rect({
    id: ids.image,
    name: 'Hero image',
    x: 340,
    y: 0,
    width: 560,
    height: 400,
    parentId: ids.grid,
    frameId: ids.grid,
    layoutItemHSizing: 'fix',
    layoutItemVSizing: 'fix',
  });
  seed(file, file.pageId, [screen, grid, image]);
  return { file, ids };
}

const tagOf = (markup: string, id: string) =>
  new RegExp(`<div data-id="${id}"[^>]*>`).exec(markup)![0];

describe('scope-independent reads', () => {
  it('a fixed grid child reads the same from the page, an ancestor or its grid', async () => {
    const { file, ids } = scene();
    const read = (root: string[]) =>
      toEditableMarkup(file, root, { pageId: file.pageId, legend: false });
    const fromPage = tagOf(await read([]), ids.image);
    const fromScreen = tagOf(await read([ids.page]), ids.image);
    const fromGrid = tagOf(await read([ids.grid]), ids.image);
    expect(fromPage).toContain('width:560px');
    expect(fromPage).not.toContain('100%');
    expect(fromScreen).toBe(fromPage);
    expect(fromGrid).toBe(fromPage);
  });
});
