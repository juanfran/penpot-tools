import { describe, expect, it } from 'vitest';
import { frame, makeFile, rect, seed } from '@penpot-tools/penpot-edit/testing';
import { scopeLine, scopeLines, selectorMatches } from './scope.ts';

function fixture() {
  const f = makeFile();
  const p = f.pageId;
  const boards = ['Mobile', 'Desktop', 'Tablet', 'Watch', 'TV'].map((name, i) =>
    frame({ name, x: i * 500, y: 0, width: 400, height: 400 }),
  );
  const [mobile] = boards;
  const tab = frame({
    name: 'Nav / Forecast',
    x: 10,
    y: 300,
    width: 80,
    height: 40,
    parentId: mobile!.id,
  });
  Object.assign(tab as unknown as Record<string, unknown>, {
    componentRoot: true,
    componentId: 'c0000000-0000-4000-8000-000000000001',
    shapeRef: 'c0000000-0000-4000-8000-000000000002',
  });
  const label = rect({ name: 'Label', x: 12, y: 302, width: 20, height: 10, parentId: tab.id });
  Object.assign(label as unknown as Record<string, unknown>, {
    shapeRef: 'c0000000-0000-4000-8000-000000000003',
  });
  const cards = boards.map((b) =>
    rect({ name: 'Forecast', x: 10, y: 10, width: 50, height: 50, parentId: b.id }),
  );
  seed(f, p, [...boards, tab, label, ...cards]);
  return { f, p, boards, tab, label, cards };
}

describe('selector scope line', () => {
  it('silent when every match is in one board, outside copies', () => {
    const { f, p, cards } = fixture();
    expect(scopeLine(f, { index: 0, pageId: p, ids: [cards[0]!.id] })).toBeUndefined();
  });

  it('names the boards and the copies a selector reached, capped', () => {
    const { f, p, cards, label } = fixture();
    expect(scopeLine(f, { index: 0, pageId: p, ids: [cards[0]!.id, label.id] })).toBe(
      'op #0 scope: 2 layers in board "Mobile" · 1 in 1 component copy ("Nav / Forecast")',
    );
    expect(scopeLine(f, { index: 3, pageId: p, ids: cards.map((c) => c.id) })).toBe(
      'op #3 scope: 5 layers in 5 top-level boards ("Mobile", "Desktop", "Tablet", +2 more)',
    );
  });

  it('selectorMatches + scopeLines: at most 5 lines, then a count', () => {
    const { f, p } = fixture();
    const m = selectorMatches(f, 0, p, { name: 'Forecast' });
    expect(m.ids).toHaveLength(5); // the copy "Nav / Forecast" is not a match
    const lines = scopeLines(
      f,
      Array.from({ length: 7 }, (_, i) => ({ ...m, index: i })),
    );
    expect(lines).toHaveLength(6);
    expect(lines[5]).toBe('scope: 2 more ops matched across boards / component copies');
    // an invalid selector matches nothing here (the planner reports it)
    expect(selectorMatches(f, 0, p, { nope: 1 }).ids).toEqual([]);
  });
});
