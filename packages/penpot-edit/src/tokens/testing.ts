/**
 * Test builders for token libraries and text shapes (used by the token and
 * library tests, and handy for other packages' tests).
 */
import { randomUUID } from 'node:crypto';
import { emptyTokensLib } from '../apply/tokens.ts';
import { ROOT_ID } from '../apply/util.ts';
import { makeFile, rect, seed } from '../testing/fixtures.ts';
import type { ReplicaFile, Shape, TokenSetModel, TokenThemeModel, Uuid } from '../types.ts';

export const LIGHT = '#ffffff';
export const DARK = '#111111';
export const OWN = '#7b2222';

export type TokenSpec = Record<string, [type: string, value: unknown]>;

/**
 * Give `file` a token library: `sets` in order (name → tokens), `themes`
 * (`group/name` → set names) and the active themes / sets (by name).
 * Returns name → id maps.
 */
export function withTokens(
  file: ReplicaFile,
  sets: Record<string, TokenSpec>,
  opts: {
    themes?: Record<string, string[]>;
    activeThemes?: string[];
    activeSets?: string[];
  } = {},
): { sets: Record<string, Uuid>; themes: Record<string, Uuid> } {
  const lib = emptyTokensLib();
  const setIds: Record<string, Uuid> = {};
  for (const [name, tokens] of Object.entries(sets)) {
    const id = randomUUID() as Uuid;
    setIds[name] = id;
    const set: TokenSetModel = {
      id,
      name,
      description: '',
      tokens: Object.entries(tokens).map(([tn, [type, value]]) => ({
        id: randomUUID() as Uuid,
        name: tn,
        type,
        value,
        description: '',
      })),
    };
    lib.sets.push(set);
  }
  const themeIds: Record<string, Uuid> = {};
  for (const [path, setNames] of Object.entries(opts.themes ?? {})) {
    const i = path.lastIndexOf('/');
    const t: TokenThemeModel = {
      id: randomUUID() as Uuid,
      group: i >= 0 ? path.slice(0, i) : '',
      name: i >= 0 ? path.slice(i + 1) : path,
      description: '',
      isSource: false,
      sets: setNames,
    };
    themeIds[path] = t.id;
    lib.themes.push(t);
  }
  file.tokens = lib;
  const activeThemeIds = (opts.activeThemes ?? []).map((p) => themeIds[p]!);
  const fromThemes = new Set((opts.activeThemes ?? []).flatMap((p) => opts.themes?.[p] ?? []));
  const activeSetIds = lib.sets
    .filter((s) => fromThemes.has(s.name) || (opts.activeSets ?? []).includes(s.name))
    .map((s) => s.id);
  (file.data as unknown as { tokensStatus: unknown }).tokensStatus = {
    activeThemeIds,
    activeSetIds,
  };
  return { sets: setIds, themes: themeIds };
}

export interface TextOpts {
  id?: Uuid;
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  text?: string;
  parentId?: Uuid;
  frameId?: Uuid;
  growType?: 'auto-width' | 'auto-height' | 'fixed';
  leaf?: Record<string, unknown>;
}

/** A one-paragraph text shape in Source Sans Pro 14, with position data. */
export function textShape(o: TextOpts = {}): Shape {
  const { x = 0, y = 0, width = 100, height = 20 } = o;
  const leafAttrs = {
    fontId: 'sourcesanspro',
    fontFamily: 'sourcesanspro',
    fontVariantId: 'regular',
    fontSize: '14',
    fontWeight: '400',
    fontStyle: 'normal',
    letterSpacing: '0',
    textDecoration: 'none',
    textTransform: 'none',
    lineHeight: '1.2',
    fills: [{ fillColor: '#000000', fillOpacity: 1 }],
    ...o.leaf,
  };
  const text = o.text ?? 'Hello';
  return {
    id: o.id ?? (randomUUID() as Uuid),
    type: 'text',
    name: o.name ?? text,
    x,
    y,
    width,
    height,
    rotation: 0,
    selrect: { x, y, width, height, x1: x, y1: y, x2: x + width, y2: y + height },
    points: [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ],
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    parentId: o.parentId ?? ROOT_ID,
    frameId: o.frameId ?? ROOT_ID,
    growType: o.growType ?? 'auto-width',
    content: {
      type: 'root',
      verticalAlign: 'top',
      children: [
        {
          type: 'paragraph-set',
          children: [
            {
              type: 'paragraph',
              textAlign: 'left',
              textDirection: 'ltr',
              ...leafAttrs,
              children: [{ text, ...leafAttrs }],
            },
          ],
        },
      ],
    },
    positionData: [
      {
        x,
        y: y + height,
        width,
        height,
        text,
        direction: 'ltr',
        ...leafAttrs,
        fontSize: `${leafAttrs.fontSize}px`,
        letterSpacing: `${leafAttrs.letterSpacing}px`,
      },
    ],
  } as unknown as Shape;
}

/**
 * A library with themes Mode/Light and Mode/Dark (Light active), and a
 * consumer with its own `bg` token (OWN) applied to a rectangle's fill.
 */
export function tokenSourceKit() {
  const lib = makeFile();
  lib.name = 'Brand DS';
  const libIds = withTokens(
    lib,
    { light: { bg: ['color', LIGHT] }, dark: { bg: ['color', DARK] } },
    { themes: { 'Mode/Light': ['light'], 'Mode/Dark': ['dark'] }, activeThemes: ['Mode/Light'] },
  );
  const file = makeFile();
  file.name = 'App';
  const ownIds = withTokens(file, { local: { bg: ['color', OWN] } }, { activeSets: ['local'] });
  const r = rect({ name: 'Card', fills: [{ fillColor: OWN, fillOpacity: 1 }] });
  (r as unknown as Record<string, unknown>)['appliedTokens'] = { fill: 'bg' };
  seed(file, file.pageId, [r]);
  return { lib, file, libIds, ownIds, rectId: r.id };
}
