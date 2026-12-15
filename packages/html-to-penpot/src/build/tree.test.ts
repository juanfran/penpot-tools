import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import type { MeasuredNode, PickedComputedStyle } from '../types';
import { buildTree } from './tree';

function style(overrides: Partial<PickedComputedStyle> = {}): PickedComputedStyle {
  return {
    display: 'block',
    position: 'static',
    transform: 'none',
    opacity: '1',
    mixBlendMode: 'normal',
    filter: 'none',
    backgroundColor: 'rgba(0, 0, 0, 0)',
    backgroundImage: 'none',
    borderTopWidth: '0px',
    borderRightWidth: '0px',
    borderBottomWidth: '0px',
    borderLeftWidth: '0px',
    borderTopColor: 'rgb(0, 0, 0)',
    borderTopStyle: 'solid',
    borderTopLeftRadius: '0px',
    borderTopRightRadius: '0px',
    borderBottomRightRadius: '0px',
    borderBottomLeftRadius: '0px',
    boxShadow: 'none',
    flexDirection: 'row',
    justifyContent: 'normal',
    alignItems: 'normal',
    rowGap: '0px',
    columnGap: '0px',
    paddingTop: '0px',
    paddingRight: '0px',
    paddingBottom: '0px',
    paddingLeft: '0px',
    gridTemplateColumns: 'none',
    gridTemplateRows: 'none',
    gridRowStart: 'auto',
    gridColumnStart: 'auto',
    gridAutoFlow: 'row',
    fontFamily: 'sans-serif',
    fontSize: '14px',
    fontWeight: '400',
    fontStyle: 'normal',
    lineHeight: 'normal',
    letterSpacing: 'normal',
    color: 'rgb(0, 0, 0)',
    textAlign: 'left',
    textTransform: 'none',
    flexGrow: '0',
    flexShrink: '1',
    flexBasis: 'auto',
    width: 'auto',
    height: 'auto',
    ...overrides,
  };
}

interface NodeInput {
  index: number;
  parentIndex: number | null;
  childIndices?: number[];
  semanticTag: string;
  dataAttrs?: Record<string, string>;
  textContent?: string;
  imageMediaId?: string;
  nameHints?: MeasuredNode['nameHints'];
}

function node(input: NodeInput): MeasuredNode {
  return {
    index: input.index,
    parentIndex: input.parentIndex,
    childIndices: input.childIndices ?? [],
    semanticTag: input.semanticTag,
    rect: { x: input.index * 10, y: 0, width: 100, height: 50 },
    offsetWidth: 100,
    offsetHeight: 50,
    computedStyle: style(),
    dataAttrs: input.dataAttrs ?? {},
    textContent: input.textContent,
    imageMediaId: input.imageMediaId,
    ...(input.nameHints ? { nameHints: input.nameHints } : {}),
  };
}

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;

describe('buildTree — layer naming via data-name', () => {
  it('uses data-name on a frame (container with children)', () => {
    // No rootName: the top frame is promoted and its `data-name` becomes the
    // board's layer name (no synthetic wrapper to absorb it).
    const nodes = [
      node({
        index: 0,
        parentIndex: null,
        childIndices: [1],
        semanticTag: 'div',
        dataAttrs: { 'data-name': 'Hero' },
      }),
      node({ index: 1, parentIndex: 0, semanticTag: 'p', textContent: 'Welcome' }),
    ];
    const { shapes, rootShapeName } = buildTree({
      nodes,
      pageId: PAGE_ID,
      rootOffset: { x: 0, y: 0 },
    });
    const hero = shapes.find((s) => s.type === 'frame' && s.name === 'Hero');
    expect(hero).toBeDefined();
    expect(rootShapeName).toBe('Hero');
  });

  it('uses data-name on a text leaf when no rootName is given', () => {
    // A single text-only top now promotes to the root shape (no synthetic
    // frame). Without a caller-supplied rootName, the wrapper's data-name
    // becomes the layer name — same priority chain as the frame root.
    const nodes = [
      node({
        index: 0,
        parentIndex: null,
        semanticTag: 'p',
        textContent: 'Hello',
        dataAttrs: { 'data-name': 'Greeting' },
      }),
    ];
    const { shapes, rootShapeName } = buildTree({
      nodes,
      pageId: PAGE_ID,
      rootOffset: { x: 0, y: 0 },
    });
    expect(shapes.length).toBe(1);
    const text = shapes.find((s) => s.type === 'text');
    expect(text?.name).toBe('Greeting');
    expect(rootShapeName).toBe('Greeting');
  });

  it('rootName overrides data-name on a promoted text root', () => {
    const nodes = [
      node({
        index: 0,
        parentIndex: null,
        semanticTag: 'p',
        textContent: 'Hello',
        dataAttrs: { 'data-name': 'Greeting' },
      }),
    ];
    const { shapes, rootShapeName } = buildTree({
      nodes,
      pageId: PAGE_ID,
      rootOffset: { x: 0, y: 0 },
      rootName: 'Board',
    });
    // No synthetic frame — the text IS the root, named per rootName.
    expect(shapes.length).toBe(1);
    const text = shapes.find((s) => s.type === 'text');
    expect(text?.name).toBe('Board');
    expect(rootShapeName).toBe('Board');
  });

  it('uses data-name on an empty leaf (rect)', () => {
    const nodes = [
      node({
        index: 0,
        parentIndex: null,
        semanticTag: 'div',
        dataAttrs: { 'data-name': 'Spacer' },
      }),
    ];
    const { shapes } = buildTree({
      nodes,
      pageId: PAGE_ID,
      rootOffset: { x: 0, y: 0 },
      rootName: 'Board',
    });
    const rect = shapes.find((s) => s.type === 'rect');
    expect(rect?.name).toBe('Spacer');
  });

  it('uses data-name on an image shape', () => {
    const nodes = [
      node({
        index: 0,
        parentIndex: null,
        semanticTag: 'img',
        imageMediaId: '11111111-1111-1111-1111-111111111111',
        dataAttrs: { 'data-name': 'Logo' },
      }),
    ];
    const { shapes } = buildTree({
      nodes,
      pageId: PAGE_ID,
      rootOffset: { x: 0, y: 0 },
      rootName: 'Board',
    });
    // Penpot stores pictures as a rect with an image fill (what its editor
    // creates on drop); `data-type="image"` keeps the legacy image shape.
    const image = shapes.find((s) => s.name === 'Logo') as unknown as {
      type: string;
      fills: { fillImage?: { id: string } }[];
    };
    expect(image.type).toBe('rect');
    expect(image.fills[0]!.fillImage?.id).toBe('11111111-1111-1111-1111-111111111111');
  });

  it('falls back to the semantic tag when data-name is missing on inner nodes', () => {
    // Two-level tree so we can check the semantic-tag fallback on a non-root
    // frame. The promoted top frame inherits `rootName` (or the generic
    // default) — the inner frame is the one that exercises the tag fallback.
    const nodes = [
      node({ index: 0, parentIndex: null, childIndices: [1], semanticTag: 'div' }),
      node({ index: 1, parentIndex: 0, childIndices: [2], semanticTag: 'section' }),
      node({ index: 2, parentIndex: 1, semanticTag: 'p', textContent: 'body' }),
    ];
    const { shapes } = buildTree({
      nodes,
      pageId: PAGE_ID,
      rootOffset: { x: 0, y: 0 },
    });
    const sectionFrame = shapes.find((s) => s.type === 'frame' && s.name === 'section');
    expect(sectionFrame).toBeDefined();
    // texts are named after their content, like Penpot
    const text = shapes.find((s) => s.type === 'text');
    expect(text?.name).toBe('body');
  });

  it('names layers without data-name: text content, then id, aria-label, class, tag', () => {
    const nodes = [
      node({ index: 0, parentIndex: null, childIndices: [1, 2, 3, 4, 5], semanticTag: 'div' }),
      node({
        index: 1,
        parentIndex: 0,
        childIndices: [6],
        semanticTag: 'nav',
        nameHints: { id: 'main-nav', ariaLabel: 'Main', className: 'nav' },
      }),
      node({
        index: 2,
        parentIndex: 0,
        childIndices: [7],
        semanticTag: 'aside',
        nameHints: { ariaLabel: 'Filters', className: 'side' },
      }),
      node({
        index: 3,
        parentIndex: 0,
        childIndices: [8],
        semanticTag: 'section',
        nameHints: { className: 'card' },
      }),
      node({
        index: 4,
        parentIndex: 0,
        childIndices: [9],
        semanticTag: 'section',
        dataAttrs: { 'data-name': 'Explicit' },
        nameHints: { id: 'ignored' },
      }),
      node({
        index: 5,
        parentIndex: 0,
        semanticTag: 'p',
        textContent: '  Good morning,\n   grower  ',
      }),
      node({ index: 6, parentIndex: 1, semanticTag: 'span', textContent: 'x'.repeat(300) }),
      node({ index: 7, parentIndex: 2, semanticTag: 'span', textContent: 'a' }),
      node({ index: 8, parentIndex: 3, semanticTag: 'span', textContent: 'b' }),
      node({ index: 9, parentIndex: 4, semanticTag: 'span', textContent: 'c' }),
    ];
    const { shapes } = buildTree({ nodes, pageId: PAGE_ID, rootOffset: { x: 0, y: 0 } });
    const names = shapes.map((s) => s.name);
    expect(names).toEqual(
      expect.arrayContaining(['main-nav', 'Filters', 'card', 'Explicit', 'Good morning, grower']),
    );
    expect(names).toContain('x'.repeat(280));
    expect(names).not.toContain('div');
    expect(names).not.toContain('span');
  });
});

describe('buildTree — CSS rotation', () => {
  it('applies the CSS transform around the untransformed box (penpot-geom geometry)', () => {
    // The walker reports the untransformed layout box plus the element's own
    // CSS matrix. CSS rotate(-4deg) is 4° counter-clockwise; Penpot's
    // rotation is clockwise-positive in [0, 360) → 356.
    const rad = (-4 * Math.PI) / 180;
    const nodes: MeasuredNode[] = [
      {
        index: 0,
        parentIndex: null,
        childIndices: [],
        semanticTag: 'div',
        rect: { x: 0, y: 0, width: 100, height: 30 },
        offsetWidth: 100,
        offsetHeight: 30,
        transform: {
          a: Math.cos(rad),
          b: Math.sin(rad),
          c: -Math.sin(rad),
          d: Math.cos(rad),
          e: 0,
          f: 0,
        },
        transformOrigin: { x: 50, y: 15 },
        computedStyle: style(),
        dataAttrs: { 'data-name': 'Tag' },
        textContent: 'OCEAN VIEW',
      },
    ];
    const { shapes } = buildTree({
      nodes,
      pageId: PAGE_ID,
      rootOffset: { x: 0, y: 0 },
      rootName: 'Board',
    });
    const text = shapes.find((s) => s.type === 'text')! as unknown as {
      rotation: number;
      selrect: { x: number; y: number; width: number; height: number };
      transform: { a: number; b: number };
      points: { x: number; y: number }[];
    };
    expect(text.rotation).toBeCloseTo(356, 6);
    // selrect is the unrotated box; the rotation lives in transform/points.
    expect(text.selrect.x).toBeCloseTo(0, 6);
    expect(text.selrect.y).toBeCloseTo(0, 6);
    expect(text.selrect.width).toBeCloseTo(100, 6);
    expect(text.selrect.height).toBeCloseTo(30, 6);
    expect(text.transform.a).toBeCloseTo(Math.cos(rad), 9);
    expect(text.transform.b).toBeCloseTo(Math.sin(rad), 9);
    // Top-left corner rotated around the centre (50, 15).
    expect(text.points[0]!.x).toBeCloseTo(50 - 50 * Math.cos(rad) + 15 * Math.sin(rad), 6);
    expect(text.points[0]!.y).toBeCloseTo(15 - 50 * Math.sin(rad) - 15 * Math.cos(rad), 6);
  });

  it('keeps rotation 0 and bbox dims when transform is "none"', () => {
    const nodes = [node({ index: 0, parentIndex: null, semanticTag: 'div', textContent: 'plain' })];
    const { shapes } = buildTree({
      nodes,
      pageId: PAGE_ID,
      rootOffset: { x: 0, y: 0 },
      rootName: 'Board',
    });
    const text = shapes.find((s) => s.type === 'text')!;
    expect(text.rotation).toBe(0);
    // No slack any more: sizes come from penpot-text's measurer when a
    // Penpot instance is given, else from Chromium as is.
    expect(text.width).toBe(100);
    expect(text.height).toBe(50);
  });
});

describe('buildTree — flex shrink rescue for thin leaves', () => {
  it('restores width from inline style when flex shrunk a leaf below it', () => {
    // 1px-wide separator inside a flex row: container is over-constrained, so
    // Chrome shrinks it to 0px. The authored width:1px is the design intent.
    const nodes: MeasuredNode[] = [
      {
        index: 0,
        parentIndex: null,
        childIndices: [1],
        semanticTag: 'div',
        rect: { x: 0, y: 10, width: 100, height: 36 },
        offsetWidth: 100,
        offsetHeight: 36,
        computedStyle: style({ display: 'flex', flexDirection: 'row' }),
        dataAttrs: { 'data-name': 'Row' },
      },
      {
        index: 1,
        parentIndex: 0,
        childIndices: [],
        semanticTag: 'div',
        rect: { x: 50, y: 10, width: 0, height: 36 },
        offsetWidth: 0,
        offsetHeight: 36,
        computedStyle: style({
          backgroundColor: 'rgb(213, 205, 190)',
          width: '1px',
          height: '36px',
        }),
        dataAttrs: { 'data-name': 'Sep' },
        inlineStyle: 'width:1px; height:36px; background:#D5CDBE;',
      },
    ];
    const { shapes } = buildTree({
      nodes,
      pageId: PAGE_ID,
      rootOffset: { x: 0, y: 0 },
      rootName: 'Board',
    });
    const sep = shapes.find((s) => s.type === 'rect' && s.name === 'Sep');
    expect(sep).toBeDefined();
    expect(sep!.width).toBe(1);
    expect(sep!.height).toBe(36);
  });

  it('does not enlarge a leaf when measured width is already correct', () => {
    const nodes: MeasuredNode[] = [
      {
        index: 0,
        parentIndex: null,
        childIndices: [],
        semanticTag: 'div',
        rect: { x: 0, y: 0, width: 200, height: 100 },
        offsetWidth: 200,
        offsetHeight: 100,
        computedStyle: style({ backgroundColor: 'rgb(0, 0, 0)' }),
        dataAttrs: {},
        inlineStyle: 'width:1px; height:36px;',
      },
    ];
    const { shapes } = buildTree({
      nodes,
      pageId: PAGE_ID,
      rootOffset: { x: 0, y: 0 },
      rootName: 'Board',
    });
    const rect = shapes.find((s) => s.type === 'rect');
    expect(rect!.width).toBe(200);
    expect(rect!.height).toBe(100);
  });
});

describe('buildTree — chip pattern is split into frame + text', () => {
  it('renders a `div` with bg+padding+text as a frame containing a text shape', () => {
    const nodes = [
      {
        index: 0,
        parentIndex: null as number | null,
        childIndices: [] as number[],
        semanticTag: 'div',
        rect: { x: 0, y: 0, width: 80, height: 24 },
        offsetWidth: 80,
        offsetHeight: 24,
        computedStyle: style({
          backgroundColor: 'rgb(245, 241, 234)',
          paddingTop: '4px',
          paddingRight: '8px',
          paddingBottom: '4px',
          paddingLeft: '8px',
          borderTopLeftRadius: '99px',
          borderTopRightRadius: '99px',
          borderBottomRightRadius: '99px',
          borderBottomLeftRadius: '99px',
        }),
        dataAttrs: { 'data-name': 'Chip' },
        textContent: 'OCEAN VIEW',
      } satisfies MeasuredNode,
    ];
    // No rootName: the chip's `data-name` becomes the layer name on the
    // promoted top, which is what an LLM authoring `<div data-name="Chip">`
    // would expect.
    const { shapes } = buildTree({
      nodes,
      pageId: PAGE_ID,
      rootOffset: { x: 0, y: 0 },
    });
    // Promoted-top chip frame + synthesized chip text = 2 shapes (the chip
    // frame doubles as the root; no separate synthetic wrapper).
    expect(shapes.length).toBe(2);

    const frame = shapes.find((s) => s.type === 'frame' && s.name === 'Chip');
    expect(frame).toBeDefined();
    // Frame carries the box visuals: background, radius.
    expect(frame!.fills).toEqual([{ fillColor: '#f5f1ea', fillOpacity: 1 }]);
    expect(frame!.r1).toBe(99);

    const text = shapes.find((s) => s.type === 'text');
    expect(text).toBeDefined();
    // Text is positioned at the inner content-box.
    expect(text!.x).toBe(8);
    expect(text!.y).toBe(4);
    // Width = inner box width.
    expect(text!.width).toBe(64); // 80 - 8 - 8
    // Text inherits the chip's data-name with a "text" suffix.
    expect(text!.name).toBe('Chip text');
  });
});
