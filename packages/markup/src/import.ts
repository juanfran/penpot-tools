/**
 * `planMarkupImport`: plain web HTML → new layers (no ids, no diff). Wraps
 * html-to-penpot's builder (Chromium lays the page out, boxes are copied),
 * placed on top of its siblings, in a free spot right of the existing content
 * when no position is given.
 */
import { htmlToChanges, type BuildContext, type TokenCatalog } from '@penpot-tools/html-to-penpot';
import { tokenToCssVarName } from '@penpot-tools/converter/tokens';
import {
  appliableAttrs,
  capturePreconditions,
  diffOf,
  isTokenType,
  resolveTokens,
  simulate,
  tokensInScope,
  TOKEN_TYPE_INFO,
  type Change,
  type ReplicaFile,
  type TokenAttr,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import { boxOf, childrenOf, frameIdFor, pageObjects, rootIdOf, type Rec } from './shapes.ts';

export interface MarkupImportInput {
  file: ReplicaFile;
  pageId: Uuid;
  /** Board to import into (default: the page). */
  parentId?: Uuid;
  /** Page-absolute top-left of the new board. Default: a free spot right of the existing content. */
  position?: { x: number; y: number };
  markup: string;
  /** Name of the new board (default: the top element's data-name). */
  name?: string;
  /** Penpot instance: measure with its fonts, size texts with penpot-text. */
  penpot?: { baseUrl: string; token?: string };
  /** Extra builder options (tokens CSS, fonts CSS, …). */
  build?: Partial<
    Omit<BuildContext, 'pageId' | 'parentId' | 'frameId' | 'rootName' | 'rootPosition'>
  >;
}

/** Gap left between the existing content and an imported board (when placing inside a board). */
export const IMPORT_GAP = 100;

/** Right of the parent's children, top-aligned with them (used inside boards). */
export function freeSpot(objects: Record<string, Rec>, parentId: Uuid): { x: number; y: number } {
  const kids = childrenOf(objects as never, parentId);
  const parent = objects[parentId];
  const isRoot = parent && parent['parentId'] === parent['id'];
  if (!kids.length) {
    if (!parent || isRoot) return { x: 0, y: 0 };
    const b = boxOf(parent as never);
    return { x: b.x, y: b.y };
  }
  let maxX = -Infinity;
  let minY = Infinity;
  for (const id of kids) {
    const b = boxOf(objects[id] as never);
    maxX = Math.max(maxX, b.x + b.width);
    minY = Math.min(minY, b.y);
  }
  return { x: Math.round(maxX + IMPORT_GAP), y: Math.round(minY) };
}

/**
 * The file's tokens for the builder: `var(--x)` links only to one of these,
 * of a type that fits the attribute, on a layer that accepts it (Penpot's
 * `apply-token` rules, from penpot-edit).
 */
export function tokenCatalogOf(file: ReplicaFile): TokenCatalog {
  const seen = new Set<string>();
  const tokens: TokenCatalog['tokens'][number][] = [];
  for (const t of tokensInScope(file, { scope: 'all' })) {
    if (seen.has(t.name)) continue;
    seen.add(t.name);
    tokens.push({
      name: t.name,
      type: t.type,
      attrs: isTokenType(t.type) ? TOKEN_TYPE_INFO[t.type].all : [],
    });
  }
  return {
    tokens,
    appliable: (attrs, shape, parentHasLayout) =>
      appliableAttrs(attrs as TokenAttr[], shape, parentHasLayout),
  };
}

const PX_TYPES = new Set([
  'spacing',
  'sizing',
  'dimensions',
  'border-radius',
  'stroke-width',
  'font-size',
  'letter-spacing',
]);

/** A resolved token as a CSS value (px for dimension types), or null when it has none. */
export function tokenCssValue(t: { type: string; resolved: unknown }): string | null {
  const v = t.resolved;
  let css: string | null = null;
  if (typeof v === 'number') css = PX_TYPES.has(t.type) ? `${v}px` : String(v);
  else if (typeof v === 'string') css = /^-?[\d.]+$/.test(v) && PX_TYPES.has(t.type) ? `${v}px` : v;
  else if (Array.isArray(v) && t.type === 'font-family')
    css = (v as string[]).map((f) => (/[\s,]/.test(f) ? JSON.stringify(f) : f)).join(', ');
  return css === null || /[;{}]/.test(css) ? null : css;
}

/**
 * `:root { --<css name>: <resolved value> }` for the file's tokens, so a
 * `var(--x)` the builder links is laid out (and filled) with the token's own
 * value, not the author's fallback.
 */
export function tokensCssOf(file: ReplicaFile): string {
  const decls: string[] = [];
  // Active sets win; tokens only in inactive sets still lay out with their value.
  const all = new Map([...resolveTokens(file, { scope: 'all' }), ...resolveTokens(file)]);
  for (const t of all.values()) {
    const css = tokenCssValue(t);
    if (css !== null) decls.push(`  --${tokenToCssVarName(t.name)}: ${css};`);
  }
  return decls.length ? `:root {\n${decls.join('\n')}\n}` : '';
}

export async function planMarkupImport(input: MarkupImportInput): Promise<WritePlan> {
  const { file, pageId } = input;
  const objects = pageObjects(file, pageId);
  const rootId = rootIdOf(objects);
  const parentId = input.parentId ?? rootId;
  if (!objects[parentId]) throw new Error(`parent ${parentId} is not a layer of page ${pageId}`);
  // On the page the builder finds a free spot itself (`existingObjects`);
  // inside a board we place right of its children.
  const position =
    input.position ?? (parentId === rootId ? undefined : freeSpot(objects as never, parentId));
  const tokensCss = tokensCssOf(file);
  const bundle = await htmlToChanges(input.markup, {
    autoLoadFonts: !input.penpot,
    tokens: tokenCatalogOf(file),
    typographies: { fileId: file.id, typographies: Object.values(file.data.typographies ?? {}) },
    ...(tokensCss ? { tokensCss } : {}),
    ...input.build,
    pageId,
    parentId,
    frameId: frameIdFor(objects, parentId),
    existingObjects: objects as never,
    ...(input.penpot
      ? {
          penpotBaseUrl: input.penpot.baseUrl,
          ...(input.penpot.token ? { penpotToken: input.penpot.token } : {}),
        }
      : {}),
    ...(input.name ? { rootName: input.name } : {}),
    ...(position ? { rootPosition: position } : {}),
  });
  // Roots are appended on top of their siblings (no `index`); children land in
  // the lists their parents already declare.
  const changes = bundle.changes as unknown as Change[];
  const sim = simulate(file, changes);
  const warnings = [...bundle.warnings];
  for (const h of sim.hazards) warnings.push(`hazard: ${h}`);
  const rootIds = ((bundle as { rootIds?: string[] }).rootIds ?? [bundle.rootShapeId]) as Uuid[];
  return {
    changes,
    inverse: sim.inverse,
    preconditions: capturePreconditions(file, pageId, [parentId], ['shapes']),
    diff: diffOf(file, sim.post, changes),
    warnings,
    rootIds,
  };
}
