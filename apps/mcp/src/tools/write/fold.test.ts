import { describe, expect, it } from 'vitest';
import type { DiffEntry } from '@penpot-tools/penpot-edit';
import { foldLayoutOnly, formatDiff } from './run.ts';

const o = (parentId: string, name: string, type = 'frame') => ({ parentId, name, type });
const ROOT = '00000000-0000-0000-0000-000000000000';
const objects = {
  screen: o(ROOT, 'Screen'),
  form: o('screen', 'Form'),
  title: o('form', 'Title', 'text'),
  list: o('screen', 'List'),
  card: o('list', 'Card'),
  price: o('card', 'Price', 'text'),
  icon: o('card', 'Icon', 'path'),
  tabs: o('screen', 'Tabs'),
};
const mod = (id: string, attrs: string[]): DiffEntry =>
  ({
    kind: 'modified',
    id,
    name: objects[id as keyof typeof objects].name,
    path: id,
    attrs,
  }) as never;

describe('foldLayoutOnly (write_markup patch diff)', () => {
  it('folds layers that were only moved into the board that reflowed them', () => {
    const diff = [
      mod('title', ['content', 'positionData', 'width', 'selrect', 'points']),
      mod('form', ['height', 'selrect', 'points']),
      mod('list', ['y', 'selrect', 'points']),
      mod('card', ['y', 'selrect', 'points']),
      mod('price', ['y', 'selrect', 'points', 'positionData']),
      mod('icon', ['selrect', 'points', 'content']),
      mod('tabs', ['y', 'selrect', 'points']),
    ];
    const out = foldLayoutOnly(diff, objects);
    expect(out.map((d) => [d.id, d.attrs])).toEqual([
      ['title', ['content', 'positionData', 'width', 'selrect', 'points']],
      ['screen', ['reflowed 6 layers']],
    ]);
    expect(formatDiff(out)).toEqual([
      '~ title [content, positionData, width, selrect, points]',
      '~ Screen [reflowed 6 layers]',
    ]);
  });

  it('an edited board keeps its own attributes and gets the note', () => {
    const diff = [
      mod('form', ['layoutGap', 'height', 'selrect']),
      mod('title', ['y', 'selrect', 'points']),
      mod('list', ['y', 'selrect', 'points']),
    ];
    const out = foldLayoutOnly(diff, objects);
    expect(out.find((d) => d.id === 'form')!.attrs).toEqual([
      'layoutGap',
      'height',
      'selrect',
      'reflowed 1 layer',
    ]);
    expect(out.find((d) => d.id === 'screen')!.attrs).toEqual(['reflowed 1 layer']);
    expect(out.some((d) => d.id === 'title' || d.id === 'list')).toBe(false);
  });

  it('a single moved layer is listed as is; a text content edit is never folded', () => {
    expect(foldLayoutOnly([mod('list', ['y'])], objects)).toEqual([mod('list', ['y'])]);
    const diff = [mod('price', ['content', 'positionData']), mod('title', ['content'])];
    expect(foldLayoutOnly(diff, objects)).toEqual(diff);
  });

  it("merges with the layout engine's own note for the same board", () => {
    const diff = [
      mod('card', ['reflowed 2 layers']),
      mod('price', ['y', 'selrect']),
      mod('icon', ['selrect', 'points', 'content']),
      mod('title', ['y']),
    ];
    const out = foldLayoutOnly(diff, objects);
    expect(out.find((d) => d.id === 'card')!.attrs).toEqual(['reflowed 2 layers']);
  });
});

describe('formatDiff', () => {
  it('tells apart layers with the same path (a board and its copy) by id', () => {
    const e = (kind: DiffEntry['kind'], id: string, path: string, attrs?: string[]): DiffEntry =>
      ({ kind, id, name: path.split(' / ').pop(), path, ...(attrs ? { attrs } : {}) }) as never;
    expect(
      formatDiff([
        e('deleted', 'b1', 'Checkout', ['flow "Buy" removed']),
        e('modified', 'a1', 'Home / Buy', ['interactions']),
        e('modified', 'a2', 'Home / Buy', ['interactions']),
        e('modified', 'h1', 'Home', ['exports']),
      ]),
    ).toEqual([
      '- Checkout [flow "Buy" removed]',
      '~ Home / Buy [interactions] a1',
      '~ Home / Buy [interactions] a2',
      '~ Home [exports]',
    ]);
  });
});
