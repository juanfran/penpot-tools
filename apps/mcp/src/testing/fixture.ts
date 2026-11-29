/**
 * A small design for tool tests: a recipe card (flex column board) with a
 * title text, a flex row of three ingredient chips, a "Cook" button with a
 * label, and a free-standing note board with a dot.
 */
import type { ReplicaFile, Shape, Uuid } from '@penpot-tools/penpot-edit';
import { frame, makeFile, rect, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { buildTextContent } from '@penpot-tools/penpot-text';

export function textShape(opts: {
  id: Uuid;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  parentId: Uuid;
  text: string;
  size?: number;
  color?: string;
  [k: string]: unknown;
}): Shape {
  const { text, size = 16, color = '#1f2933', ...rest } = opts;
  const { content } = buildTextContent(
    {
      paragraphs: [{ leaves: [{ text }] }],
      style: { fontFamily: 'Inter', fontSize: size, color },
    },
    { key: () => 'k' },
  );
  const base = rect({ ...rest, frameId: opts.parentId }) as unknown as Record<string, unknown>;
  for (const k of ['r1', 'r2', 'r3', 'r4']) delete base[k];
  return {
    ...base,
    type: 'text',
    growType: 'auto-width',
    fills: [],
    content,
    positionData: [
      {
        x: opts.x,
        y: opts.y + opts.height,
        width: opts.width,
        height: opts.height,
        text,
        fills: [{ fillColor: color, fillOpacity: 1 }],
        fontFamily: 'Inter',
        fontSize: String(size),
        fontWeight: '400',
        fontStyle: 'normal',
        direction: 'ltr',
        textDecoration: 'none',
        textTransform: 'none',
        letterSpacing: '0',
        fontId: 'gfont-inter',
      },
    ],
  } as unknown as Shape;
}

export interface RecipeFixture {
  file: ReplicaFile & { pageId: Uuid };
  ids: Record<
    'card' | 'title' | 'chips' | 'chipA' | 'chipB' | 'chipC' | 'button' | 'label' | 'note' | 'dot',
    Uuid
  >;
}

export function recipeFile(): RecipeFixture {
  const file = makeFile();
  file.name = 'Recipe app';
  const ids = {
    card: uuid(),
    title: uuid(),
    chips: uuid(),
    chipA: uuid(),
    chipB: uuid(),
    chipC: uuid(),
    button: uuid(),
    label: uuid(),
    note: uuid(),
    dot: uuid(),
  };
  const fill = (c: string) => [{ fillColor: c, fillOpacity: 1 }];
  const card = frame({
    id: ids.card,
    name: 'Recipe card',
    x: 0,
    y: 0,
    width: 320,
    height: 184,
    fills: fill('#fff8f0'),
    layout: 'flex',
    layoutFlexDir: 'column',
    layoutGap: { rowGap: 16, columnGap: 16 },
    layoutPadding: { p1: 20, p2: 20, p3: 20, p4: 20 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
    r1: 16,
    r2: 16,
    r3: 16,
    r4: 16,
  });
  const title = textShape({
    id: ids.title,
    name: 'Title',
    x: 20,
    y: 20,
    width: 160,
    height: 24,
    parentId: ids.card,
    text: 'Lemon risotto',
    size: 20,
    layoutItemHSizing: 'auto',
    layoutItemVSizing: 'auto',
  });
  const chips = frame({
    id: ids.chips,
    name: 'Chips',
    x: 20,
    y: 60,
    width: 280,
    height: 32,
    fills: [],
    parentId: ids.card,
    frameId: ids.card,
    layout: 'flex',
    layoutFlexDir: 'row',
    layoutGap: { rowGap: 8, columnGap: 8 },
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
    layoutItemHSizing: 'fix',
    layoutItemVSizing: 'fix',
  });
  const chip = (id: Uuid, name: string, x: number, color: string) =>
    rect({
      id,
      name,
      x,
      y: 60,
      width: 80,
      height: 32,
      fills: fill(color),
      parentId: ids.chips,
      frameId: ids.chips,
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
    });
  const button = frame({
    id: ids.button,
    name: 'Cook button',
    x: 20,
    y: 108,
    width: 120,
    height: 44,
    fills: fill('#e4572e'),
    parentId: ids.card,
    frameId: ids.card,
    layout: 'flex',
    layoutFlexDir: 'row',
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutPadding: { p1: 12, p2: 20, p3: 12, p4: 20 },
    layoutAlignItems: 'center',
    layoutJustifyContent: 'center',
    layoutItemHSizing: 'fix',
    layoutItemVSizing: 'fix',
  });
  const label = textShape({
    id: ids.label,
    name: 'Cook label',
    x: 40,
    y: 120,
    width: 80,
    height: 20,
    parentId: ids.button,
    text: 'Cook',
    color: '#ffffff',
    layoutItemHSizing: 'auto',
    layoutItemVSizing: 'auto',
  });
  const note = frame({
    id: ids.note,
    name: 'Note',
    x: 420,
    y: 0,
    width: 200,
    height: 120,
    fills: fill('#fdf0c4'),
  });
  const dot = rect({
    id: ids.dot,
    name: 'Dot',
    x: 440,
    y: 20,
    width: 16,
    height: 16,
    parentId: ids.note,
    frameId: ids.note,
    fills: fill('#3a7d44'),
  });
  // Penpot stores flex children back to front (the visual first child last).
  seed(file, file.pageId, [
    card,
    button,
    chips,
    title,
    chip(ids.chipC, 'Parmesan', 196, '#f2d0a4'),
    chip(ids.chipB, 'Lemon', 108, '#f7e07b'),
    chip(ids.chipA, 'Rice', 20, '#e9e3d5'),
    label,
    note,
    dot,
  ]);
  return { file, ids };
}
