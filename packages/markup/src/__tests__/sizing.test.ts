/**
 * Hug and fill sizes in the editable markup, and the inherited text style
 * of new layers. Regression for the dashboard repro: a longer title must
 * widen its hugging column (no wrap), and nothing outside the header moves.
 */
import { describe, expect, it } from 'vitest';
import { simulate, type Change, type Uuid } from '@penpot-tools/penpot-edit';
import { makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { inferSizing } from '../map.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { charWidthText, frame, modsOf, rect, tagOf, text, uuid } from './helpers.ts';

describe('inferSizing', () => {
  it('reads the flex keywords as CSS does: auto grows, none does not', () => {
    const main = (flex: string) =>
      inferSizing(new Map([['flex', flex]]), 'h', 'flex', true, undefined, { type: 'rect' });
    expect(main('auto')).toBe('fill');
    expect(main('1')).toBe('fill');
    expect(main('none')).toBe('fix');
    expect(main('0 0 auto')).toBe('fix');
  });
});

function dashboard() {
  const file = makeFile();
  const ids = {
    main: uuid(),
    header: uuid(),
    column: uuid(),
    title: uuid(),
    subtitle: uuid(),
    button: uuid(),
    stats: uuid(),
  };
  const flex = (dir: 'row' | 'column', extra: Record<string, unknown> = {}) => ({
    fills: [],
    layout: 'flex',
    layoutFlexDir: dir,
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutAlignItems: 'stretch',
    layoutJustifyContent: 'start',
    ...extra,
  });
  const main = frame({
    id: ids.main,
    name: 'Main',
    x: 0,
    y: 0,
    width: 1000,
    height: 300,
    ...flex('column', {
      layoutGap: { rowGap: 24, columnGap: 24 },
      layoutPadding: { p1: 20, p2: 20, p3: 20, p4: 20 },
      fills: [{ fillColor: '#f4f1ea', fillOpacity: 1 }],
    }),
  });
  const header = frame({
    id: ids.header,
    name: 'Header',
    x: 20,
    y: 20,
    width: 960,
    height: 44,
    parentId: ids.main,
    frameId: ids.main,
    layoutItemHSizing: 'fill',
    layoutItemVSizing: 'auto',
    ...flex('row', { layoutAlignItems: 'center', layoutJustifyContent: 'space-between' }),
  });
  const column = frame({
    id: ids.column,
    name: 'Column',
    x: 20,
    y: 20,
    width: 200,
    height: 44,
    parentId: ids.header,
    frameId: ids.header,
    layoutItemHSizing: 'auto',
    layoutItemVSizing: 'auto',
    ...flex('column', { layoutGap: { rowGap: 4, columnGap: 4 } }),
  });
  const title = text({
    id: ids.title,
    name: 'Title',
    x: 20,
    y: 20,
    width: 200,
    height: 20,
    parentId: ids.column,
    frameId: ids.column,
    text: 'Good morning, grower',
    growType: 'auto-height',
    layoutItemHSizing: 'fill',
    layoutItemVSizing: 'auto',
  });
  const subtitle = text({
    id: ids.subtitle,
    name: 'Subtitle',
    x: 20,
    y: 44,
    width: 200,
    height: 20,
    parentId: ids.column,
    frameId: ids.column,
    text: 'Three online',
    growType: 'auto-height',
    layoutItemHSizing: 'fill',
    layoutItemVSizing: 'auto',
    color: '#6b7a70',
  });
  const button = frame({
    id: ids.button,
    name: 'Button',
    x: 839,
    y: 22,
    width: 141,
    height: 40,
    parentId: ids.header,
    frameId: ids.header,
    fills: [{ fillColor: '#1d2b24', fillOpacity: 1 }],
    layoutItemHSizing: 'fix',
    layoutItemVSizing: 'fix',
  });
  const stats = rect({
    id: ids.stats,
    name: 'Stats',
    x: 20,
    y: 88,
    width: 960,
    height: 100,
    parentId: ids.main,
    frameId: ids.main,
    layoutItemHSizing: 'fill',
    layoutItemVSizing: 'fix',
  });
  // flex children are stored back to front
  seed(file, file.pageId, [main, stats, header, button, column, subtitle, title]);
  return { file, ids };
}

describe('hug and fill sizes are not pinned in px', () => {
  it('writes fill as stretch/flex and hug without a length', async () => {
    const { file, ids } = dashboard();
    const markup = await toEditableMarkup(file, [ids.main], { pageId: file.pageId, legend: false });
    // header: fill on the column's cross axis, hug height (main axis)
    expect(tagOf(markup, ids.header)).toContain('align-self:stretch');
    expect(tagOf(markup, ids.header)).not.toMatch(/[;"]width:|[;"]height:/);
    // column: hug in a row → no width (main), fit-content height (cross)
    expect(tagOf(markup, ids.column)).not.toMatch(/[;"]width:/);
    expect(tagOf(markup, ids.column)).toContain('height:fit-content');
    // title: fill width (stretch) and auto-height (no height)
    expect(tagOf(markup, ids.title)).not.toMatch(/[;"](width|height):/);
    // fixed sizes and the root keep px
    expect(tagOf(markup, ids.button)).toContain('width:141px');
    expect(tagOf(markup, ids.stats)).toContain('height:100px');
    expect(tagOf(markup, ids.main)).toContain('width:1000px');
    // and it round-trips with zero changes
    const p = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.main,
      markup,
      measureText: charWidthText,
    });
    expect(p.changes).toEqual([]);
  });

  it('a px width given to a hugging board fixes it at that width (as resizing it in the editor)', async () => {
    const { file, ids } = dashboard();
    const markup = await toEditableMarkup(file, [ids.main], { pageId: file.pageId });
    const tag = tagOf(markup, ids.column);
    expect(tag).toContain('data-sizing="auto auto"');
    const p = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.main,
      markup: markup.replace(tag, tag.replace('style="', 'style="width:300px;')),
      measureText: charWidthText,
    });
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    expect(post[ids.column]).toMatchObject({
      width: 300,
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'auto',
    });
  });

  it('a longer title widens its hugging column instead of wrapping; nothing outside the header moves', async () => {
    const { file, ids } = dashboard();
    const markup = await toEditableMarkup(file, [ids.main], { pageId: file.pageId });
    const p = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.main,
      markup: markup.replace('>Good morning, grower<', '>Good afternoon, grower<'),
      measureText: charWidthText,
    });
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    // 22 characters × 10px on one 20px line
    expect(post[ids.title]).toMatchObject({ width: 220, height: 20, x: 20, y: 20 });
    expect(post[ids.column]).toMatchObject({ width: 220, height: 44 });
    expect(post[ids.subtitle]).toMatchObject({ width: 220, height: 20, y: 44 });
    // siblings outside the column keep their place
    expect(post[ids.button]).toMatchObject({ x: 839, y: 22 });
    expect(post[ids.header]).toMatchObject({ y: 20, height: 44 });
    expect(post[ids.stats]).toMatchObject({ y: 88 });
    // only the column and its texts are written
    const touched = new Set(p.changes.map((c) => (c as { id?: string }).id));
    expect([...touched].sort()).toEqual([ids.column, ids.subtitle, ids.title].sort());
    expect(modsOf(p.changes, ids.title)).toEqual(
      expect.arrayContaining(['content', 'width', 'positionData']),
    );
  });

  it('a title that must wrap (fixed column) grows in height and pushes what follows', async () => {
    const { file, ids } = dashboard();
    const objects = pageObjects(file, file.pageId);
    objects[ids.column]!['layoutItemHSizing'] = 'fix';
    const markup = await toEditableMarkup(file, [ids.main], { pageId: file.pageId });
    const p = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.main,
      markup: markup.replace('>Good morning, grower<', '>Good afternoon, grower<'),
      measureText: charWidthText,
    });
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    expect(post[ids.title]).toMatchObject({ width: 200, height: 40 });
    expect(post[ids.column]).toMatchObject({ width: 200, height: 64 });
    expect(post[ids.subtitle]).toMatchObject({ y: 64 });
    expect(post[ids.header]).toMatchObject({ height: 64 });
    expect(post[ids.stats]).toMatchObject({ y: 108 });
  });
});

describe('text layer names follow their content (Penpot rule)', () => {
  it('renames a text named after its content, keeps an explicit name', async () => {
    const { file, ids } = dashboard();
    pageObjects(file, file.pageId)[ids.title]!.name = 'Good morning, grower';
    const markup = await toEditableMarkup(file, [ids.main], { pageId: file.pageId });
    const edited = markup
      .replace('>Good morning, grower<', '>Good afternoon, grower<')
      .replace('>Three online<', '>Four online<');
    const p = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.main,
      markup: edited,
      measureText: charWidthText,
    });
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    expect(post[ids.title]!.name).toBe('Good afternoon, grower');
    expect(post[ids.subtitle]!.name).toBe('Subtitle');
  });
});

describe('new layers inherit the design text style', () => {
  it('the root carries the dominant font-family and colour; a new text takes them', async () => {
    const { file, ids } = dashboard();
    const markup = await toEditableMarkup(file, [ids.main], { pageId: file.pageId, legend: false });
    const root = tagOf(markup, ids.main);
    expect(root).toContain('font-family:Inter');
    expect(root).toContain('color:#111111');
    const statsTag = new RegExp(`<div data-id="${ids.stats}"[^>]*></div>`).exec(markup)![0];
    const p = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.main,
      markup: markup.replace(
        statsTag,
        `${statsTag}\n<div data-name="Alert" style="font-size:14px">Rain tank below 20%</div>`,
      ),
      measureText: charWidthText,
    });
    const add = p.changes.find((c) => c.type === 'add-obj') as Change & {
      obj: Record<string, unknown>;
    };
    const json = JSON.stringify(add.obj['content']);
    expect(json).toContain('"fontFamily":"Inter"');
    expect(json).toContain('"fontId":"gfont-inter"');
    expect(json).toContain('"fillColor":"#111111"');
    // the hint itself is never written
    expect(
      p.changes.filter((c) => c.type === 'mod-obj' && (c as { id: Uuid }).id === ids.main),
    ).toEqual([]);
  });

  it('changing the hint on a board writes nothing and warns', async () => {
    const { file, ids } = dashboard();
    const markup = await toEditableMarkup(file, [ids.main], { pageId: file.pageId, legend: false });
    const p = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.main,
      markup: markup.replace('font-family:Inter', 'font-family:Roboto'),
      measureText: charWidthText,
    });
    expect(p.changes).toEqual([]);
    expect(p.warnings.join('\n')).toMatch(/only styles new texts/);
  });
});

describe('authored sizes of leaves', () => {
  it('a new px height on a fixed rect resizes it and pushes what follows', async () => {
    const { file, ids } = dashboard();
    const markup = await toEditableMarkup(file, [ids.main], { pageId: file.pageId });
    const p = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: ids.main,
      markup: markup.replace('height:100px', 'height:130px'),
      measureText: charWidthText,
    });
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    expect(post[ids.stats]).toMatchObject({ y: 88, height: 130 });
    expect(p.changes).toHaveLength(1);
  });

  it('an auto-width text in a plain board takes its new content width', async () => {
    const { file } = dashboard();
    const free = frame({ id: uuid(), name: 'Free', x: 1200, y: 0, width: 300, height: 100 });
    const label = text({
      id: uuid(),
      name: 'Label',
      x: 1210,
      y: 10,
      width: 50,
      height: 20,
      parentId: free.id,
      frameId: free.id,
      text: 'Hello',
    });
    seed(file, file.pageId, [free, label]);
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const p = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: markup.replace('>Hello<', '>Hello world<'),
      measureText: charWidthText,
    });
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    expect(post[label.id]).toMatchObject({ x: 1210, y: 10, width: 110, height: 20 });
  });
});
