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

/**
 * A dashboard page shaped like a real one for the `get_html` outline: three
 * top-level boards (sidebar, main, right bar), nested blocks of cards whose
 * texts, radii and paddings carry tokens (one with `_` in its name), library
 * colours, component copies, and repeated icons (a few designs, many copies),
 * ~150k chars of code. Deterministic (seeded ids).
 */
export function dashboardFile(): ReplicaFile & { pageId: Uuid } {
  let n = 0;
  const id = () => `d0000000-0000-4000-8000-${String(++n).padStart(12, '0')}` as Uuid;
  const file = makeFile();
  file.name = 'Dashboard';
  const shapes: Shape[] = [];
  const fill = (c: string) => [{ fillColor: c, fillOpacity: 1 }];
  const flex = (dir: 'row' | 'column', gap: number, pad: number) => ({
    layout: 'flex',
    layoutFlexDir: dir,
    layoutGap: { rowGap: gap, columnGap: gap },
    layoutPadding: { p1: pad, p2: pad, p3: pad, p4: pad },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
  });
  const item = { layoutItemHSizing: 'fix', layoutItemVSizing: 'fix' };
  const tokens = (pad: number, r: number) => ({
    appliedTokens: {
      p1: 'space_md',
      p2: 'space_md',
      p3: 'space_md',
      p4: 'space_md',
      r1: 'radius.card',
      r2: 'radius.card',
      r3: 'radius.card',
      r4: 'radius.card',
    },
    r1: r,
    r2: r,
    r3: r,
    r4: r,
    layoutPadding: { p1: pad, p2: pad, p3: pad, p4: pad },
  });
  const ICONS = 6;
  const icon = (parent: Uuid, x: number, y: number, design: number): void => {
    const g = frame({
      id: id(),
      name: ['Bell', 'Star', 'Search', 'Chart', 'User', 'Gear'][design],
      x,
      y,
      width: 20,
      height: 20,
      fills: [],
      parentId: parent,
      frameId: parent,
      ...item,
    });
    const pts = [
      [2, 2],
      [18, 2],
      [18, 18],
      [14 - design, 15],
      [10, 12 + design / 2],
      [6, 15],
      [4, 16.5],
      [3, 17.25],
      [2, 18],
    ];
    const path = {
      ...rect({ id: id(), name: 'Vector', x: x + 2, y: y + 2, width: 16, height: 16 }),
      type: 'path',
      parentId: g.id,
      frameId: parent,
      fills: fill('#6b7280'),
      content: [
        ...pts.map(([px, py], i) => ({
          command: i ? 'line-to' : 'move-to',
          params: { x: x + px!, y: y + py! },
        })),
        { command: 'close-path', params: {} },
      ],
    } as unknown as Shape;
    shapes.push(g, path);
  };
  const text = (parent: Uuid, name: string, x: number, y: number, w: number, label: string) =>
    shapes.push(
      textShape({
        id: id(),
        name,
        x,
        y,
        width: w,
        height: 20,
        parentId: parent,
        text: label,
        size: 14,
        ...item,
        appliedTokens: { fontSize: 'font.size.body' },
      }),
    );
  const card = (parent: Uuid, x: number, y: number, k: number): Uuid => {
    const c = frame({
      id: id(),
      name: 'Card',
      x,
      y,
      width: 200,
      height: 120,
      fills: fill(k % 3 ? '#ffffff' : '#eef2ff'),
      parentId: parent,
      frameId: parent,
      ...flex('column', 8, 16),
      ...item,
      ...tokens(16, 12),
      componentId: 'c0000000-0000-4000-8000-000000000001',
      componentFile: file.id,
      componentRoot: true,
      shapeRef: 'c0000000-0000-4000-8000-0000000000a1',
    });
    shapes.push(c);
    const row = frame({
      id: id(),
      name: 'Header',
      x: x + 16,
      y: y + 16,
      width: 168,
      height: 20,
      fills: [],
      parentId: c.id,
      frameId: c.id,
      ...flex('row', 8, 0),
      ...item,
    });
    shapes.push(row);
    icon(row.id, x + 16, y + 16, k % ICONS);
    text(row.id, 'Title', x + 44, y + 16, 120, `Metric number ${k}`);
    text(c.id, 'Value', x + 16, y + 44, 168, `${(k * 7919) % 100000} visits this week`);
    text(c.id, 'Caption', x + 16, y + 72, 168, `Compared with the previous period, item ${k}`);
    return c.id;
  };
  const block = (parent: Uuid, name: string, x: number, y: number, cards: number, k0: number) => {
    const b = frame({
      id: id(),
      name,
      x,
      y,
      width: 680,
      height: 140 * Math.ceil(cards / 3),
      fills: fill('#f9fafb'),
      parentId: parent,
      frameId: parent,
      ...flex('row', 12, 8),
      layoutWrapType: 'wrap',
      ...item,
    });
    shapes.push(b);
    for (let i = 0; i < cards; i++)
      card(b.id, x + 8 + (i % 3) * 212, y + 8 + Math.floor(i / 3) * 132, k0 + i);
    return b.id;
  };
  const board = (name: string, x: number, blocks: number[]) => {
    const b = frame({
      id: id(),
      name,
      x,
      y: 0,
      width: 720,
      height: 2400,
      fills: fill('#ffffff'),
      ...flex('column', 24, 20),
    });
    shapes.push(b);
    let y = 20;
    let k = x;
    blocks.forEach((cards, i) => {
      block(b.id, `Block ${i + 1}`, x + 20, y, cards, k);
      y += 140 * Math.ceil(cards / 3) + 24;
      k += cards;
    });
  };
  board('Sidebar', 0, [3, 6, 2, 6]);
  board('Main', 800, [12, 9, 6, 3, 15, 12, 9]);
  board('Right Bar', 1600, [6, 6, 9]);
  seed(file, file.pageId, shapes);
  return file;
}
