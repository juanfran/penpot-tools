import { describe, it, expect } from 'vitest';
import { flexContainerStyle, flexSpacingStyle } from './flex';
import type { FrameShape, RectShape, Shape, Uuid } from '../../penpot.types';

const makeFrame = (overrides: Partial<FrameShape> = {}): FrameShape => ({
  id: 'frame-1' as Uuid,
  name: 'Frame',
  type: 'frame',
  x: 0,
  y: 0,
  width: 400,
  height: 300,
  shapes: [],
  selrect: { x: 0, y: 0, width: 400, height: 300 },
  points: [],
  transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  parentId: 'frame-1' as Uuid,
  frameId: 'frame-1' as Uuid,
  layoutType: 'flex',
  ...overrides,
});

const makeRect = (overrides: Partial<RectShape>): Shape =>
  ({
    id: 'r' as Uuid,
    name: 'Rect',
    type: 'rect',
    x: 0,
    y: 0,
    width: 50,
    height: 20,
    rotation: 0,
    selrect: { x: 0, y: 0, width: 50, height: 20 },
    points: [],
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    parentId: 'frame-1' as Uuid,
    frameId: 'frame-1' as Uuid,
    flipX: null,
    flipY: null,
    proportionLock: false,
    fills: [],
    strokes: [],
    ...overrides,
  }) as Shape;

describe('flexContainerStyle', () => {
  it('always includes display: flex', () => {
    expect(flexContainerStyle(makeFrame())).toContain('display: flex;');
  });

  it('maps row direction to flex-direction: row', () => {
    expect(flexContainerStyle(makeFrame({ layoutFlexDir: 'row' }))).toContain(
      'flex-direction: row;',
    );
  });

  it('maps column direction to flex-direction: column', () => {
    expect(flexContainerStyle(makeFrame({ layoutFlexDir: 'column' }))).toContain(
      'flex-direction: column;',
    );
  });

  it('maps row-reverse to flex-direction: row (Penpot stores reverse children in visual order)', () => {
    const result = flexContainerStyle(makeFrame({ layoutFlexDir: 'row-reverse' }));
    expect(result).toContain('flex-direction: row;');
    expect(result).not.toContain('row-reverse');
  });

  it('maps column-reverse to flex-direction: column', () => {
    const result = flexContainerStyle(makeFrame({ layoutFlexDir: 'column-reverse' }));
    expect(result).toContain('flex-direction: column;');
    expect(result).not.toContain('column-reverse');
  });

  // Penpot lays a reverse board's main axis left to right / top to bottom
  // (render-wasm flex_layout.rs, common positions.cljc): only the child order
  // flips, `start` stays at the padded start. Swapping start/end here, as CSS
  // `row-reverse` would need, breaks parity with Penpot's render.
  it.each([
    ['row-reverse', 'start', 'flex-start'],
    ['row-reverse', 'end', 'flex-end'],
    ['column-reverse', 'start', 'flex-start'],
    ['column-reverse', 'end', 'flex-end'],
  ] as const)('%s keeps justify-content %s as %s', (dir, justify, css) => {
    const result = flexContainerStyle(
      makeFrame({ layoutFlexDir: dir, layoutJustifyContent: justify }),
    );
    expect(result).toContain(`justify-content: ${css};`);
  });

  it('maps alignItems start to align-items: flex-start', () => {
    expect(flexContainerStyle(makeFrame({ layoutAlignItems: 'start' }))).toContain(
      'align-items: flex-start;',
    );
  });

  it('maps alignItems center to align-items: center', () => {
    expect(flexContainerStyle(makeFrame({ layoutAlignItems: 'center' }))).toContain(
      'align-items: center;',
    );
  });

  it('maps alignItems end to align-items: flex-end', () => {
    expect(flexContainerStyle(makeFrame({ layoutAlignItems: 'end' }))).toContain(
      'align-items: flex-end;',
    );
  });

  it('maps alignItems stretch to align-items: stretch', () => {
    expect(flexContainerStyle(makeFrame({ layoutAlignItems: 'stretch' }))).toContain(
      'align-items: stretch;',
    );
  });

  it('maps justifyContent start to justify-content: flex-start', () => {
    expect(flexContainerStyle(makeFrame({ layoutJustifyContent: 'start' }))).toContain(
      'justify-content: flex-start;',
    );
  });

  it('maps justifyContent center to justify-content: center', () => {
    expect(flexContainerStyle(makeFrame({ layoutJustifyContent: 'center' }))).toContain(
      'justify-content: center;',
    );
  });

  it('maps justifyContent end to justify-content: flex-end', () => {
    expect(flexContainerStyle(makeFrame({ layoutJustifyContent: 'end' }))).toContain(
      'justify-content: flex-end;',
    );
  });

  it('maps justifyContent space-between to justify-content: space-between', () => {
    expect(flexContainerStyle(makeFrame({ layoutJustifyContent: 'space-between' }))).toContain(
      'justify-content: space-between;',
    );
  });

  it('maps justifyContent space-around to justify-content: space-around', () => {
    expect(flexContainerStyle(makeFrame({ layoutJustifyContent: 'space-around' }))).toContain(
      'justify-content: space-around;',
    );
  });

  it('maps justifyContent space-evenly to justify-content: space-evenly', () => {
    expect(flexContainerStyle(makeFrame({ layoutJustifyContent: 'space-evenly' }))).toContain(
      'justify-content: space-evenly;',
    );
  });

  it('maps wrap to flex-wrap: wrap', () => {
    expect(flexContainerStyle(makeFrame({ layoutWrapType: 'wrap' }))).toContain('flex-wrap: wrap;');
  });

  it('omits flex-wrap when wrap type is no-wrap (CSS default is nowrap)', () => {
    const result = flexContainerStyle(makeFrame({ layoutWrapType: 'no-wrap' }));
    expect(result).not.toContain('flex-wrap');
  });

  it('omits flex-wrap when wrap type is nowrap (Penpot canonical form)', () => {
    const result = flexContainerStyle(makeFrame({ layoutWrapType: 'nowrap' }));
    expect(result).not.toContain('flex-wrap');
  });

  it('emits flex-wrap: wrap when row children fall on multiple rows despite nowrap flag', () => {
    // Anonymized repro of the Read tools / Write tools pattern: flex row
    // flagged nowrap, but Penpot stored child positions span two rows.
    const frame = makeFrame({
      layoutFlexDir: 'row',
      layoutWrapType: 'nowrap',
      layoutRowGap: 6,
      layoutColumnGap: 6,
    });
    const children: Shape[] = [
      makeRect({ id: 'a' as Uuid, x: 0, y: 0, width: 100, height: 24 }),
      makeRect({ id: 'b' as Uuid, x: 106, y: 0, width: 100, height: 24 }),
      makeRect({ id: 'c' as Uuid, x: 212, y: 0, width: 100, height: 24 }),
      makeRect({ id: 'd' as Uuid, x: 318, y: 0, width: 100, height: 24 }),
      makeRect({ id: 'e' as Uuid, x: 0, y: 30, width: 100, height: 24 }),
    ];
    // Read-mode HTML infers it from the stored positions…
    expect(flexContainerStyle(frame, children, true)).toContain('flex-wrap: wrap;');
    // …the default (editable markup) states only what is stored.
    expect(flexContainerStyle(frame, children)).not.toContain('flex-wrap');
  });

  it('keeps single-row align variations (mixed heights, align-items center) without wrapping', () => {
    // Anonymized repro of the Brand / Hero CTAs pattern: row of children of
    // different heights centered vertically — Y coords differ but children
    // belong to a single line.
    const frame = makeFrame({
      layoutFlexDir: 'row',
      layoutAlignItems: 'center',
      layoutWrapType: 'nowrap',
    });
    const children: Shape[] = [
      makeRect({ id: 'a' as Uuid, x: 0, y: 6, width: 60, height: 48 }),
      makeRect({ id: 'b' as Uuid, x: 70, y: 18, width: 60, height: 24 }),
    ];
    expect(flexContainerStyle(frame, children, true)).not.toContain('flex-wrap');
  });

  it('emits flex-wrap: wrap when column children fall on multiple columns', () => {
    const frame = makeFrame({
      layoutFlexDir: 'column',
      layoutWrapType: 'nowrap',
    });
    const children: Shape[] = [
      makeRect({ id: 'a' as Uuid, x: 0, y: 0, width: 60, height: 30 }),
      makeRect({ id: 'b' as Uuid, x: 0, y: 36, width: 60, height: 30 }),
      makeRect({ id: 'c' as Uuid, x: 70, y: 0, width: 60, height: 30 }),
    ];
    expect(flexContainerStyle(frame, children, true)).toContain('flex-wrap: wrap;');
    expect(flexContainerStyle(frame, children)).not.toContain('flex-wrap');
  });

  it('does not wrap a single child', () => {
    const frame = makeFrame({ layoutFlexDir: 'row', layoutWrapType: 'nowrap' });
    const children: Shape[] = [makeRect({ id: 'a' as Uuid, x: 0, y: 0, width: 100, height: 24 })];
    expect(flexContainerStyle(frame, children)).not.toContain('flex-wrap');
  });

  it('combines multiple layout properties', () => {
    const result = flexContainerStyle(
      makeFrame({
        layoutFlexDir: 'column',
        layoutAlignItems: 'center',
        layoutJustifyContent: 'space-between',
        layoutWrapType: 'wrap',
      }),
    );
    expect(result).toContain('display: flex;');
    expect(result).toContain('flex-direction: column;');
    expect(result).toContain('align-items: center;');
    expect(result).toContain('justify-content: space-between;');
    expect(result).toContain('flex-wrap: wrap;');
  });
});

describe('flexSpacingStyle', () => {
  it('returns empty string when no gap or padding', () => {
    expect(flexSpacingStyle(makeFrame())).toBe('');
  });

  it('emits gap: Npx when row and column gap are equal', () => {
    expect(flexSpacingStyle(makeFrame({ layoutRowGap: 8, layoutColumnGap: 8 }))).toContain(
      'gap: 8px;',
    );
  });

  it('emits row-gap and column-gap when gaps differ', () => {
    const result = flexSpacingStyle(makeFrame({ layoutRowGap: 4, layoutColumnGap: 8 }));
    expect(result).toContain('column-gap: 8px;');
    expect(result).toContain('row-gap: 4px;');
  });

  it('emits row-gap when only rowGap is set', () => {
    expect(flexSpacingStyle(makeFrame({ layoutRowGap: 16 }))).toContain('row-gap: 16px;');
  });

  it('emits padding: Npx when all paddings are equal', () => {
    const result = flexSpacingStyle(
      makeFrame({ layoutPadding: { p1: 12, p2: 12, p3: 12, p4: 12 } }),
    );
    expect(result).toContain('padding: 12px;');
  });

  it('emits 4-value padding when sides differ', () => {
    const result = flexSpacingStyle(makeFrame({ layoutPadding: { p1: 4, p2: 8, p3: 12, p4: 16 } }));
    expect(result).toContain('padding: 4px 8px 12px 16px;');
  });
});
