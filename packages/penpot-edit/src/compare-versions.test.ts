import type { HexColor } from '@penpot-tools/converter/types';
import { describe, expect, it } from 'vitest';
import { compareVersions } from './compare-versions.ts';
import {
  frame,
  makeFile,
  objectsOf,
  path,
  rect,
  seed,
  text,
  textContent,
  uuid,
} from './ops/test-helpers.ts';

describe('compareVersions', () => {
  it('folds whole subtrees, shows a reparent once and skips derived data and board translations', () => {
    const prev = makeFile();
    const p = prev.pageId;
    const board = frame({ name: 'Board' });
    const child = rect({ name: 'Still', parentId: board.id });
    const icon = path({ d: 'M0,0 L10,10', parentId: board.id });
    const item = rect({ name: 'Item', parentId: board.id });
    seed(prev, p, [board, child, icon, item]);
    const next = structuredClone(prev);
    const o = objectsOf(next, p);
    for (const s of [board, child, icon])
      Object.assign(o[s.id], {
        x: 80,
        y: 25,
        positionData: [{}],
        points: [],
        touched: ['geometry-group'],
      });
    o[icon.id]['content'] = 'M80,25 L90,35';
    const added = frame({ name: 'New' });
    seed(next, p, [
      added,
      frame({ name: 'Inner', parentId: added.id }),
      rect({ name: 'Badge', parentId: added.id }),
    ]);
    o[board.id]['shapes'] = [child.id, icon.id];
    seed(next, p, [{ ...item, parentId: added.id }]);
    const result = compareVersions(prev, next);
    expect(result).toContain('3 added, 0 deleted, 1 moved, 1 changed');
    expect(result).toContain('x 0 → 80');
    expect(result).toContain(`moved ${item.id} "Board / Item" → "New / Item"`);
    expect(result).toContain(`added ${added.id} "New" · +2 inside`);
    expect(result).not.toMatch(/Still|Badge|Path|points|touched|positionData|shapes/);
    expect(compareVersions(next, prev)).toContain(`deleted ${added.id} "New" · +2 inside`);
  });

  it('counts what only the layout moved or sized; x and y are from the board', () => {
    const prev = makeFile();
    const list = frame({ name: 'List', x: 500, layout: 'flex' } as never);
    const inList = { parentId: list.id, frameId: list.id, x: 500 };
    const footer = rect({ name: 'Footer', ...inList, y: 40 });
    const badge = rect({ name: 'Badge', ...inList, y: 0, layoutItemAbsolute: true } as never);
    const wide = rect({ name: 'Wide', ...inList, width: 50, layoutItemHSizing: 'fill' } as never);
    seed(prev, prev.pageId, [list, footer, badge, wide]);
    const next = structuredClone(prev);
    const o = objectsOf(next, next.pageId);
    Object.assign(o[footer.id], { y: 60 });
    Object.assign(o[wide.id], { width: 80 });
    Object.assign(o[badge.id], { x: 512 });
    const result = compareVersions(prev, next);
    expect(result).toContain('1 changed · 2 more only moved or resized by their layout');
    expect(result).toContain('"List / Badge" · x 0 → 12');
    expect(result).not.toMatch(/Footer|Wide/);
    // a size given by hand is a change
    Object.assign(o[footer.id], { height: 77 });
    expect(compareVersions(prev, next)).toMatch(/"List \/ Footer" · height \d+ → 77/);
  });

  it('shows text edits and visual values along with the other attribute names', () => {
    const prev = makeFile();
    const title = text({ name: 'Title', text: 'Old', color: '#111111' });
    const box = rect({ strokes: [{ strokeColor: '#222222' }] });
    seed(prev, prev.pageId, [title, box]);
    const next = structuredClone(prev);
    const o = objectsOf(next, next.pageId);
    const content = textContent('New\n## Ignore this', '#ff0000');
    Object.assign(content.children[0].children[0].children[0], {
      fontFamily: 'Inter',
      fontSize: '24',
    });
    Object.assign(o[title.id], { content, hidden: true, name: 'Header' });
    Object.assign(o[box.id], {
      width: 125,
      height: 82,
      opacity: 0.2,
      strokes: [{ strokeColor: '#555555' }],
      fills: [{ fillColor: '#ffffff' }],
    });
    const result = compareVersions(prev, next);
    for (const change of [
      'name "Title" → "Header"',
      'text "Old" → "New\\n## Ignore this"',
      'fontFamily "sourcesanspro" → "Inter"',
      'fontSize 14 → 24',
      'fill "#111111" → "#ff0000"',
      'hidden false → true',
      'width 100 → 125',
      'height 100 → 82',
      'opacity',
      'stroke "#222222" → "#555555"',
      'fill "#B1B2B5" → "#ffffff"',
    ])
      expect(result).toContain(change);
    expect(result).not.toContain('opacity 1');
  });

  it('counts copies following the main but keeps a different edit on the same attribute', () => {
    const prev = makeFile();
    const componentId = uuid();
    const common = { componentId, componentFile: prev.id, componentRoot: true };
    const main = frame({ ...common, name: 'Button', mainInstance: true });
    const copy = frame({ ...common, name: 'Copy', shapeRef: main.id });
    const custom = frame({ ...common, name: 'Override', shapeRef: main.id });
    seed(prev, prev.pageId, [main, copy, custom]);
    prev.data.components = {
      [componentId]: {
        id: componentId,
        name: 'Button',
        mainInstanceId: main.id,
        mainInstancePage: prev.pageId,
      },
    };
    const next = structuredClone(prev);
    const o = objectsOf(next, next.pageId);
    for (const s of [main, copy, custom]) o[s.id]['width'] = s === custom ? 210 : 160;
    const result = compareVersions(prev, next);
    expect(result).toContain('"Button" · width 100 → 160 · 1 copy followed');
    expect(result).toContain('"Override" · width 100 → 210');
    expect(result).not.toContain(copy.id);

    const child = rect({ name: 'Icon', parentId: main.id });
    seed(next, next.pageId, [
      child,
      rect({ name: 'Copied icon', parentId: copy.id, shapeRef: child.id }),
    ]);
    expect(compareVersions(prev, next)).toContain('"Button / Icon" · 1 copy followed');
    expect(compareVersions(next, prev)).toContain('"Button / Icon" · 1 copy followed');
  });

  it('narrows to a page present on either side, with no library changes', () => {
    const prev = makeFile();
    const next = structuredClone(prev);
    next.data.pagesIndex[next.pageId].name = 'Review';
    const extra = makeFile();
    extra.data.pagesIndex[extra.pageId].name = 'Delivery';
    next.data.pages.push(extra.pageId);
    Object.assign(next.data.pagesIndex, extra.data.pagesIndex);
    const color = uuid();
    next.data.colors = { [color]: { id: color, name: 'Brand' } };
    expect(compareVersions(prev, next)).toContain('renamed page "Page 1" → "Review"');
    expect(compareVersions(prev, next, 'Review')).not.toMatch(/Delivery|Brand/);
    expect(compareVersions(prev, next, extra.pageId)).toContain('added page "Delivery"');
    expect(compareVersions(next, prev, extra.pageId)).toContain('removed page "Delivery"');
    expect(() => compareVersions(prev, next, 'Missing')).toThrow('No page');
  });

  it('reports library entities once, including soft-deleted components, with no token-set churn', () => {
    const prev = makeFile();
    const component = uuid(),
      color = uuid(),
      type = uuid();
    prev.data.components = { [component]: { id: component, name: 'Old' } };
    prev.data.colors = { [color]: { id: color, name: 'Brand', color: '#112233' as HexColor } };
    prev.tokens = {
      sets: [
        {
          id: uuid(),
          name: 'Core',
          tokens: [{ id: uuid(), name: 'size', type: 'number', value: 8 }],
        },
      ],
      themes: [],
      activeThemes: [],
    };
    const next = structuredClone(prev);
    next.data.colors![color].color = '#ffffff' as HexColor;
    next.data.components![component].deleted = true;
    next.tokens!.sets[0].tokens[0].value = 16;
    next.data.typographies = {
      [type]: {
        id: type,
        name: 'Heading',
        fontId: 'inter',
        fontFamily: 'Inter',
        fontWeight: '400',
        fontSize: '20',
        fontStyle: 'normal',
        fontVariantId: 'regular',
        lineHeight: '1.2',
        letterSpacing: '0',
        textTransform: 'none',
      },
    };
    const result = compareVersions(prev, next);
    expect(result).toContain('4 library changes');
    expect(result).toContain('removed component "Old"');
    expect(result).toContain('added typography "Heading"');
    expect(result).toContain('color "#112233" → "#ffffff"');
    expect(result).toContain('value 8 → 16');
    expect(result).not.toContain('token-set');
    expect(compareVersions(prev, next, prev.pageId)).toBe('No differences.');
  });

  it('does not present migrated stroke flags and derived values as edits', () => {
    const prev = makeFile();
    const blur = { type: 'background-blur', value: 8, hidden: false };
    const box = rect({ blur, strokes: [{ strokeColor: '#222222', strokePerSide: false }] });
    seed(prev, prev.pageId, [box]);
    const next = structuredClone(prev);
    Object.assign(objectsOf(next, next.pageId)[box.id], {
      hidden: false,
      blur: undefined,
      backgroundBlur: blur,
      strokes: [{ strokeColor: '#222222' }],
      selrect: {},
      positionData: [],
      touched: ['fill-group'],
      remoteSynced: true,
    });
    expect(compareVersions(prev, next)).toBe('No differences.');
  });

  it('shows where a long text changed even when its first 120 characters match', () => {
    const prev = makeFile();
    const prefix = 'same '.repeat(60);
    const title = text({ name: 'Paragraph', text: prefix + 'before' });
    seed(prev, prev.pageId, [title]);
    const next = structuredClone(prev);
    objectsOf(next, next.pageId)[title.id]['content'] = textContent(prefix + 'after');
    expect(compareVersions(prev, next)).toMatch(/before" → "….*after"/);
  });

  it('bounds a long review and still counts all layers', () => {
    const prev = makeFile();
    const next = structuredClone(prev);
    seed(
      next,
      next.pageId,
      Array.from({ length: 400 }, (_, i) => rect({ name: 'Item ' + i })),
    );
    const result = compareVersions(prev, next);
    expect(result).toContain('400 added');
    expect(result).toMatch(/\d+ more lines omitted.*pageId/);
    expect(result.length).toBeLessThan(16500);
  });
});
