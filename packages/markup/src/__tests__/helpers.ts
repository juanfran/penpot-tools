import { readdirSync, readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { applyChanges, executeWrite, planTokens, ReplicaStore } from '@penpot-tools/penpot-edit';
import type { Change, ReplicaFile, Shape, Uuid, WritePlan } from '@penpot-tools/penpot-edit';
import {
  FakePenpotClient,
  frame,
  makeFile,
  rect,
  seed,
  uuid,
  ROOT_ID,
} from '@penpot-tools/penpot-edit/testing';
import { buildTextContent } from '@penpot-tools/penpot-text';
import { planMarkupPatch, type MarkupPatchInput, type TextMeasurer } from '../patch.ts';
import type { Objects, Rec } from '../shapes.ts';

export { frame, rect, uuid, ROOT_ID };

const FIXTURES = new URL('../../../converter/src/intengration/', import.meta.url);

export function fixtureNames(): string[] {
  return readdirSync(FIXTURES)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''))
    .sort();
}

export function fixturePage(name: string): {
  id: string;
  name: string;
  objects: Record<string, unknown>;
} {
  return JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURES), 'utf8'));
}

/** A file around a bare page. */
export function fileFromPage(page: {
  id?: string;
  name?: string;
  objects: Record<string, unknown>;
}): ReplicaFile & { pageId: Uuid } {
  const pageId = (page.id ?? 'page') as Uuid;
  return {
    id: 'file' as Uuid,
    name: 'fixture',
    revn: 0,
    vern: 0,
    features: [],
    data: {
      pages: [pageId],
      pagesIndex: {
        [pageId]: { id: pageId, name: page.name ?? 'Page', objects: structuredClone(page.objects) },
      },
    } as unknown as ReplicaFile['data'],
    tokens: null,
    pageId,
  };
}

export function text(opts: {
  id?: Uuid;
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  parentId?: Uuid;
  frameId?: Uuid;
  text: string;
  growType?: 'auto-width' | 'auto-height' | 'fixed';
  size?: number;
  color?: string;
  [k: string]: unknown;
}): Shape {
  const { text: t, size = 16, color = '#111111', growType = 'auto-width', ...rest } = opts;
  const { content } = buildTextContent(
    {
      paragraphs: [{ leaves: [{ text: t }] }],
      style: { fontFamily: 'Inter', fontSize: size, color },
    },
    { key: () => 'k' },
  );
  const base = rect({ width: 80, height: 20, ...rest }) as unknown as Record<string, unknown>;
  delete base['r1'];
  delete base['r2'];
  delete base['r3'];
  delete base['r4'];
  return {
    ...base,
    type: 'text',
    name: opts.name ?? t,
    growType,
    fills: [],
    content,
    positionData: [
      {
        x: base['x'],
        y: (base['y'] as number) + 20,
        width: 40,
        height: 20,
        text: t,
        fills: [{ fillColor: color, fillOpacity: 1 }],
      },
    ],
  } as unknown as Shape;
}

/**
 * A card: a flex column board (`Card`) holding a title text, a flex row
 * `Button` (with a text label) and three coloured rects in a flex column
 * `List`.
 */
export function cardFile(): {
  file: ReplicaFile & { pageId: Uuid };
  ids: Record<string, Uuid>;
} {
  const file = makeFile();
  const ids = {
    card: uuid(),
    title: uuid(),
    list: uuid(),
    a: uuid(),
    b: uuid(),
    c: uuid(),
    button: uuid(),
    label: uuid(),
    free: uuid(),
    dot: uuid(),
  };
  const fill = (c: string) => [{ fillColor: c, fillOpacity: 1 }];
  const card = frame({
    id: ids.card,
    name: 'Card',
    x: 100,
    y: 100,
    width: 300,
    height: 276,
    fills: fill('#ffffff'),
    layout: 'flex',
    layoutFlexDir: 'column',
    layoutGap: { rowGap: 16, columnGap: 16 },
    layoutPadding: { p1: 20, p2: 20, p3: 20, p4: 20 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
    layoutItemHSizing: 'fix',
    layoutItemVSizing: 'auto',
    r1: 12,
    r2: 12,
    r3: 12,
    r4: 12,
    appliedTokens: { r1: 'radius-m', r2: 'radius-m', r3: 'radius-m', r4: 'radius-m' },
  });
  const title = text({
    id: ids.title,
    name: 'Title',
    x: 120,
    y: 120,
    width: 120,
    height: 24,
    text: 'Hello card',
    size: 20,
    parentId: ids.card,
    frameId: ids.card,
    layoutItemHSizing: 'auto',
    layoutItemVSizing: 'auto',
  });
  const list = frame({
    id: ids.list,
    name: 'List',
    x: 120,
    y: 160,
    width: 260,
    height: 136,
    fills: [],
    parentId: ids.card,
    frameId: ids.card,
    layout: 'flex',
    layoutFlexDir: 'column',
    layoutGap: { rowGap: 8, columnGap: 8 },
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
    layoutItemHSizing: 'fix',
    layoutItemVSizing: 'auto',
  });
  const item = (id: Uuid, name: string, y: number, color: string) =>
    rect({
      id,
      name,
      x: 120,
      y,
      width: 260,
      height: 40,
      fills: fill(color),
      parentId: ids.list,
      frameId: ids.list,
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
    });
  const button = frame({
    id: ids.button,
    name: 'Button',
    x: 120,
    y: 312,
    width: 120,
    height: 44,
    fills: fill('#2b2118'),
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
  const label = text({
    id: ids.label,
    name: 'Label',
    x: 140,
    y: 324,
    width: 80,
    height: 20,
    text: 'Start',
    parentId: ids.button,
    frameId: ids.button,
    layoutItemHSizing: 'auto',
    layoutItemVSizing: 'auto',
    color: '#ffffff',
  });
  const free = frame({
    id: ids.free,
    name: 'Free',
    x: 500,
    y: 100,
    width: 200,
    height: 200,
    fills: fill('#eeeeee'),
  });
  const dot = rect({
    id: ids.dot,
    name: 'Dot',
    x: 520,
    y: 120,
    width: 20,
    height: 20,
    parentId: ids.free,
    frameId: ids.free,
    fills: fill('#ff0000'),
  });
  // Penpot stores flex children back to front: the visual first child is last.
  seed(file, file.pageId, [
    card,
    button,
    list,
    title,
    item(ids.c, 'C', 256, '#0000ff'),
    item(ids.b, 'B', 208, '#00ff00'),
    item(ids.a, 'A', 160, '#ff0000'),
    label,
    free,
    dot,
  ]);
  return { file, ids };
}

/** Text measurer double: the box the text already has, one line of position-data. */
export const sameSizeText: TextMeasurer = async (inputs) =>
  inputs.map((i) => ({
    width: i.width ?? 80,
    height: i.height ?? 20,
    contentWidth: i.width ?? 80,
    contentHeight: i.height ?? 20,
    positionData: [{ x: 0, y: 20, width: 40, height: 20, text: 'x' }] as never,
    warnings: [],
  }));

/** Text measurer double: width = 10px per character. */
export const charWidthText: TextMeasurer = async (inputs) =>
  inputs.map((i) => {
    const txt =
      JSON.stringify(i.content)
        .match(/"text":"([^"]*)"/g)
        ?.map((m) => m.slice(8, -1))
        .join('') ?? '';
    const w = i.growType === 'auto-width' ? txt.length * 10 : (i.width ?? 80);
    return {
      width: w,
      // auto-height wraps: one 20px line per `width` worth of characters
      height:
        i.height && i.growType === 'fixed'
          ? i.height
          : i.growType === 'auto-height' && i.width
            ? 20 * Math.max(1, Math.ceil((txt.length * 10) / i.width - 1e-9))
            : 20,
      contentWidth: w,
      contentHeight: 20,
      positionData: [{ x: 0, y: 20, width: w, height: 20, text: txt }] as never,
      warnings: [],
    };
  });

/** 10px per character, the height the text already has (no font-metrics noise). */
export const widthOnlyText: TextMeasurer = async (inputs) =>
  (await charWidthText(inputs)).map((m, i) => ({
    ...m,
    height: inputs[i]!.height ?? m.height,
    contentHeight: inputs[i]!.height ?? m.contentHeight,
  }));

/** `planMarkupPatch` of the whole page, texts keeping their size. */
export const patchPage = (
  file: ReplicaFile & { pageId: Uuid },
  markup: string,
  extra: Partial<MarkupPatchInput> = {},
) =>
  planMarkupPatch({
    file,
    pageId: file.pageId,
    target: 'page',
    markup,
    measureText: sameSizeText,
    ...extra,
  });

/** Write the plan to a fake backend; the stored file after it. */
export async function writePlan(file: ReplicaFile, plan: WritePlan): Promise<ReplicaFile> {
  const client = new FakePenpotClient([file]);
  const store = new ReplicaStore(client);
  const res = await executeWrite({
    client,
    store,
    fileId: file.id,
    plan,
    journal: null,
    lock: false,
    validate: null,
  });
  expect(res.status, (res.warnings ?? []).join('\n')).toBe('written');
  return store.get(file.id);
}

/** The opening tag of the element with `id` in `markup`. */
export function tagOf(markup: string, id: string): string {
  const m = new RegExp(`<[a-z]+ data-id="${id}"[^>]*>`).exec(markup);
  if (!m) throw new Error(`no element ${id}`);
  return m[0];
}

/** The copy's layer named `name` (direct or nested). */
export function layer(objects: Objects, rootId: Uuid, name: string): Rec | undefined {
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    const s = objects[id];
    if (!s) continue;
    if (id !== rootId && s['name'] === name) return s;
    stack.push(...((s['shapes'] as Uuid[] | undefined) ?? []));
  }
  return undefined;
}

export function types(changes: readonly Change[]): string[] {
  return changes.map((c) => c.type);
}

export function modsOf(changes: readonly Change[], id: string): string[] {
  return changes
    .filter((c) => c.type === 'mod-obj' && (c as { id: string }).id === id)
    .flatMap((c) => (c as { operations: Array<{ attr: string }> }).operations.map((o) => o.attr));
}

/** The dogfood file's tokens: a core set, light / dark colour sets, one theme group. */
export function pricingFile() {
  const file = makeFile();
  const plan = planTokens(file, [
    {
      op: 'create-set',
      name: 'core',
      active: true,
      tokens: [
        { name: 'space.xs', type: 'spacing', value: '4' },
        { name: 'space.s', type: 'spacing', value: '8' },
        { name: 'space.m', type: 'spacing', value: '16' },
        { name: 'space.l', type: 'spacing', value: '24' },
        { name: 'space.xl', type: 'spacing', value: '40' },
        { name: 'radius.s', type: 'border-radius', value: '8' },
        { name: 'radius.m', type: 'border-radius', value: '16' },
        { name: 'radius.pill', type: 'border-radius', value: '999' },
        { name: 'font.size.s', type: 'font-size', value: '14' },
        { name: 'font.size.m', type: 'font-size', value: '16' },
        { name: 'font.size.l', type: 'font-size', value: '24' },
        { name: 'font.size.xl', type: 'font-size', value: '40' },
        {
          name: 'type.heading',
          type: 'typography',
          value: { fontFamily: 'Inter', fontSize: '40', fontWeight: '700', lineHeight: '1.2' },
        },
        {
          name: 'type.body',
          type: 'typography',
          value: { fontFamily: 'Inter', fontSize: '16', fontWeight: '400', lineHeight: '1.5' },
        },
      ],
    },
    {
      op: 'create-set',
      name: 'mode/light',
      tokens: [
        { name: 'color.bg', type: 'color', value: '#FFFFFF' },
        { name: 'color.surface', type: 'color', value: '#F4F5F7' },
        { name: 'color.text', type: 'color', value: '#111827' },
        { name: 'color.muted', type: 'color', value: '#6B7280' },
        { name: 'color.accent', type: 'color', value: '#4F46E5' },
      ],
    },
    {
      op: 'create-set',
      name: 'mode/dark',
      tokens: [
        { name: 'color.bg', type: 'color', value: '#0B0F19' },
        { name: 'color.surface', type: 'color', value: '#161B26' },
        { name: 'color.text', type: 'color', value: '#F9FAFB' },
        { name: 'color.muted', type: 'color', value: '#9CA3AF' },
        { name: 'color.accent', type: 'color', value: '#818CF8' },
      ],
    },
    { op: 'create-theme', group: 'Mode', name: 'Light', sets: ['core', 'mode/light'] },
    { op: 'create-theme', group: 'Mode', name: 'Dark', sets: ['core', 'mode/dark'] },
    { op: 'activate-theme', theme: 'Mode/Light' },
  ] as never);
  applyChanges(file, plan.changes);
  return file;
}
