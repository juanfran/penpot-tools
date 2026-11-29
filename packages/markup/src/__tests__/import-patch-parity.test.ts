/**
 * Import and patch accept the same CSS forms. Each declaration goes through
 * `planMarkupImport` (Chromium measures plain HTML) and `planMarkupPatch`
 * (the editable markup of an equivalent board, edited): both must store the
 * same values and bind the same tokens per side / corner.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges, planTokens, simulate, type ReplicaFile } from '@penpot-tools/penpot-edit';
import { frame, makeFile, rect, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { sameSizeText } from './helpers.ts';

const TOKENS = [
  { name: 'space.4', type: 'spacing', value: '4' },
  { name: 'space.12', type: 'spacing', value: '12' },
  { name: 'space.20', type: 'spacing', value: '20' },
  { name: 'radius.s', type: 'border-radius', value: '4' },
  { name: 'radius.m', type: 'border-radius', value: '8' },
  { name: 'size.min', type: 'sizing', value: '80' },
];

function withTokens<F extends ReplicaFile>(file: F): F {
  const plan = planTokens(file, [
    { op: 'create-set', name: 'core', tokens: TOKENS },
    { op: 'create-theme', group: 'Mode', name: 'Base', sets: ['core'] },
    { op: 'activate-theme', theme: 'Mode/Base' },
  ]);
  applyChanges(file, plan.changes);
  return file;
}

/** The attributes a declaration can set, normalised for comparison. */
function picked(s: Record<string, any>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const applied = (s['appliedTokens'] ?? {}) as Record<string, string>;
  for (const k of keys) {
    if (k === 'tokens')
      out[k] = Object.fromEntries(Object.entries(applied).sort(([a], [b]) => a.localeCompare(b)));
    else if (k === 'layoutPadding' || k === 'layoutItemMargin' || k === 'layoutGap')
      out[k] = s[k] ?? null;
    else out[k] = s[k] ?? null;
  }
  return out;
}

const PARENT = 'display:flex;flex-direction:column;align-items:flex-start;width:400px;height:300px';
const BOX = 'display:flex;width:100px;height:60px';

async function viaImport(decl: string, keys: readonly string[]) {
  const file = withTokens(makeFile());
  const plan = await planMarkupImport({
    file,
    pageId: file.pageId,
    markup: `<div data-name="Parent" style="${PARENT}"><div data-name="Box" style="${BOX};background:#eeeeee;${decl}"><div data-name="A" style="width:10px;height:10px;background:#ff0000"></div><div data-name="B" style="width:10px;height:10px;background:#00ff00"></div></div></div>`,
    position: { x: 0, y: 0 },
    build: { autoLoadFonts: false },
  });
  const objects = pageObjects(simulate(file, plan.changes).post, file.pageId);
  const box = Object.values(objects).find((o) => o['name'] === 'Box')!;
  return { attrs: picked(box, keys), warnings: plan.warnings };
}

async function viaPatch(decl: string, keys: readonly string[]) {
  const file = withTokens(makeFile());
  const parent = frame({
    id: uuid(),
    name: 'Parent',
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    layout: 'flex',
    layoutFlexDir: 'column',
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
  });
  const box = frame({
    id: uuid(),
    name: 'Box',
    x: 0,
    y: 0,
    width: 100,
    height: 60,
    parentId: parent.id,
    frameId: parent.id,
    fills: [{ fillColor: '#eeeeee', fillOpacity: 1 }],
    layout: 'flex',
    layoutFlexDir: 'row',
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutAlignItems: 'stretch',
    layoutJustifyContent: 'start',
    layoutItemHSizing: 'fix',
    layoutItemVSizing: 'fix',
  });
  const child = (name: string, x: number, color: string) =>
    rect({
      id: uuid(),
      name,
      x,
      y: 0,
      width: 10,
      height: 10,
      parentId: box.id,
      frameId: box.id,
      fills: [{ fillColor: color, fillOpacity: 1 }],
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
    });
  // flex children are stored back to front
  seed(file, file.pageId, [parent, box, child('B', 10, '#00ff00'), child('A', 0, '#ff0000')]);
  const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
  const edited = markup.replace(
    /(data-name="Box"[^>]*style=")([^"]*)"/,
    (_m, head: string, style: string) => `${head}${style};${decl.replaceAll('"', "'")}"`,
  );
  expect(edited).not.toBe(markup);
  const plan = await planMarkupPatch({
    file,
    pageId: file.pageId,
    target: 'page',
    markup: edited,
    measureText: sameSizeText,
  });
  const objects = pageObjects(simulate(file, plan.changes).post, file.pageId);
  return { attrs: picked(objects[box.id]!, keys), warnings: plan.warnings };
}

const PAD = ['layoutPadding', 'tokens'] as const;
const RADIUS = ['r1', 'r2', 'r3', 'r4', 'tokens'] as const;
const GAP = ['layoutGap', 'tokens'] as const;
const MARGIN = ['layoutItemMargin', 'tokens'] as const;
const MIN = ['layoutItemMinW', 'tokens'] as const;

const pad = (p1: number, p2: number, p3: number, p4: number) => ({ p1, p2, p3, p4 });

/** [declaration, attributes compared, expected (subset)] */
const TABLE: Array<[string, readonly string[], Record<string, unknown>]> = [
  [
    'padding:var(--space-12, 12px) var(--space-20, 20px)',
    PAD,
    {
      layoutPadding: expect.objectContaining(pad(12, 20, 12, 20)),
      tokens: { p1: 'space.12', p2: 'space.20', p3: 'space.12', p4: 'space.20' },
    },
  ],
  [
    'padding:var(--space-12, 12px) 20px var(--space-4, 4px)',
    PAD,
    {
      layoutPadding: expect.objectContaining(pad(12, 20, 4, 20)),
      tokens: { p1: 'space.12', p3: 'space.4' },
    },
  ],
  [
    'padding:var(--space-20)',
    PAD,
    {
      layoutPadding: expect.objectContaining(pad(20, 20, 20, 20)),
      tokens: { p1: 'space.20', p2: 'space.20', p3: 'space.20', p4: 'space.20' },
    },
  ],
  [
    'padding:0.75rem 1.25rem',
    PAD,
    { layoutPadding: expect.objectContaining(pad(12, 20, 12, 20)), tokens: {} },
  ],
  [
    'padding:12px;padding-left:var(--space-4, 4px)',
    PAD,
    { layoutPadding: expect.objectContaining(pad(12, 12, 12, 4)), tokens: { p4: 'space.4' } },
  ],
  [
    'border-radius:var(--radius-s, 4px) var(--radius-m, 8px)',
    RADIUS,
    {
      r1: 4,
      r2: 8,
      r3: 4,
      r4: 8,
      tokens: { r1: 'radius.s', r2: 'radius.m', r3: 'radius.s', r4: 'radius.m' },
    },
  ],
  ['border-radius:0.25rem', RADIUS, { r1: 4, r2: 4, r3: 4, r4: 4, tokens: {} }],
  [
    'gap:var(--space-12, 12px) var(--space-20, 20px)',
    GAP,
    {
      layoutGap: expect.objectContaining({ rowGap: 12, columnGap: 20 }),
      tokens: { rowGap: 'space.12', columnGap: 'space.20' },
    },
  ],
  [
    'gap:0.25rem',
    GAP,
    { layoutGap: expect.objectContaining({ rowGap: 4, columnGap: 4 }), tokens: {} },
  ],
  [
    'margin:var(--space-4, 4px) var(--space-12, 12px)',
    MARGIN,
    {
      layoutItemMargin: expect.objectContaining({ m1: 4, m2: 12, m3: 4, m4: 12 }),
      tokens: { m1: 'space.4', m2: 'space.12', m3: 'space.4', m4: 'space.12' },
    },
  ],
  [
    'margin-top:var(--space-12, 12px)',
    MARGIN,
    {
      layoutItemMargin: expect.objectContaining({ m1: 12, m2: 0, m3: 0, m4: 0 }),
      tokens: { m1: 'space.12' },
    },
  ],
  [
    'min-width:var(--size-min, 80px)',
    MIN,
    { layoutItemMinW: 80, tokens: { layoutItemMinW: 'size.min' } },
  ],
  [
    'padding:calc(var(--space-4, 4px) * 3) 1rem',
    PAD,
    { layoutPadding: expect.objectContaining(pad(12, 16, 12, 16)), tokens: {} },
  ],
  [
    'border-radius:var(--radius-m, 8px) 0',
    RADIUS,
    { r1: 8, r2: 0, r3: 8, r4: 0, tokens: { r1: 'radius.m', r3: 'radius.m' } },
  ],
  [
    'width:var(--size-min, 80px)',
    ['width', 'tokens'],
    { width: 80, tokens: { width: 'size.min' } },
  ],
];

describe('import / patch parity', () => {
  it.each(TABLE)('%s', async (decl, keys, expected) => {
    const imp = await viaImport(decl, keys);
    const pat = await viaPatch(decl, keys);
    expect(imp.attrs, 'import').toMatchObject(expected);
    expect(pat.attrs, 'patch').toMatchObject(expected);
    expect(pat.attrs.tokens, 'same tokens').toEqual(imp.attrs.tokens);
  });

  it('a var() inside calc() is used for its value and reported as not linked by both', async () => {
    const decl = 'padding:calc(var(--space-4, 4px) * 3)';
    const imp = await viaImport(decl, PAD);
    const pat = await viaPatch(decl, PAD);
    expect(imp.warnings.join('\n')).toMatch(/space-4[\s\S]*whole value|whole value[\s\S]*space-4/);
    expect(pat.warnings.join('\n')).toMatch(/--space-4 not linked/);
  });
});

describe('patch: offsets as the import measures them', () => {
  async function absoluteChild(decl: string) {
    const file = withTokens(makeFile());
    const board = frame({ id: uuid(), name: 'Board', x: 0, y: 0, width: 400, height: 200 });
    const dot = rect({
      id: uuid(),
      name: 'Dot',
      x: 0,
      y: 0,
      width: 20,
      height: 20,
      parentId: board.id,
      frameId: board.id,
    });
    seed(file, file.pageId, [board, dot]);
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const edited = markup.replace(
      /(data-name="Dot"[^>]*style=")([^"]*)"/,
      (_m, head: string, style: string) =>
        `${head}${style.replace(/left:[^;]*;?|top:[^;]*;?/g, '')};${decl}"`,
    );
    const plan = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: edited,
      measureText: sameSizeText,
    });
    const s = pageObjects(simulate(file, plan.changes).post, file.pageId)[dot.id]!;
    return { x: s['x'], y: s['y'] };
  }

  it('inset, rem and % place an absolute child', async () => {
    expect(await absoluteChild('inset:10px auto auto 1.25rem')).toEqual({ x: 20, y: 10 });
    expect(await absoluteChild('left:50%;top:calc(100% - 30px)')).toEqual({ x: 200, y: 170 });
  });
});
