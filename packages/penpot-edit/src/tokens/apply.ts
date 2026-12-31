/**
 * Apply / unapply tokens to shapes, and propagate token values.
 *
 * Applying a token (Penpot `apply-token` + the type's `on-update-shape`):
 *   - `appliedTokens` is edited key by key: the token name goes on each
 *     requested attribute, the other keys stay. Composite and atomic
 *     typography exclude each other (applying `typography` drops
 *     `fontSize`…, applying `fontSize` drops `typography`).
 *   - the resolved value is written into the shape (fills, radius, size,
 *     text content…), see `write.ts`.
 * Unapplying removes the keys only; the shape keeps its values.
 * Propagating re-writes the resolved value of every applied token (what
 * Penpot does after a theme / set / value change).
 *
 * Several ops in one call run in order on a scratch copy, so they compose.
 */
import type { FontCatalog } from '@penpot-tools/penpot-text';
import { type ShapeRecord } from '../apply/util.ts';
import { checkSelector, didYouMean, findShapes, SelectorError } from '../find/index.ts';
import { tokenHint } from '../suggest.ts';
import type { Selector } from '../find/index.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import {
  appliableAttrs,
  GAP_KEYS,
  isTokenAttr,
  MARGIN_KEYS,
  normalizeAttrs,
  STROKE_WIDTH_KEYS,
  TOKEN_TYPE_INFO,
  TYPOGRAPHY_ATOMIC_KEYS,
  type TokenAttr,
  type TokenType,
} from './attributes.ts';
import { PlanBuilder, PlanError, type TokenWritePlan } from './plan.ts';
import { resolveTokens, type ResolvedToken } from './resolve.ts';
import { writeTokenValue } from './write.ts';
import { effectiveTokensLib, tokenSourceLabel, tokensSourceId } from './source.ts';

type Rec = Record<string, unknown>;

/** Shapes to act on: ids (on `pageId`, or looked up on every page) or a selector. */
export interface TokenTarget {
  pageId?: Uuid;
  shapeIds?: Uuid[];
  selector?: Selector;
  /**
   * Groups take no tokens: apply to their children instead (Penpot does this
   * for selected groups). Default true.
   */
  expandGroups?: boolean;
}

export interface ApplyTokenOp extends TokenTarget {
  /** Token name (`color.primary`). Resolved through the active sets. */
  token: string;
  /**
   * Token attributes (`fill`, `strokeColor`, `r1`, `width`, `p1`, …, or the
   * aliases `radius`, `padding`, `margin`, `gap`, `strokeWidth`). Default:
   * the type's defaults (`fill` for colours, all four corners for radius…).
   */
  attributes?: string[];
}

export interface UnapplyTokenOp extends TokenTarget {
  /** Only remove keys holding this token name. Without it the attributes are cleared whatever they hold. */
  token?: string;
  /** Default: every attribute of the token's type (all keys when no token is given). */
  attributes?: string[];
}

export interface TokenApplyOptions {
  /** Font catalog with the team's fonts (default: Penpot's builtin + Google fonts). */
  catalog?: FontCatalog;
  /**
   * Index of the first op in the caller's whole batch (messages say `op #N`,
   * 0-based like `$N`). Given, every message is labelled even for one op.
   */
  firstOpIndex?: number;
}

// ---------------------------------------------------------------------------
// Public planners
// ---------------------------------------------------------------------------

export function planApplyToken(
  file: ReplicaFile,
  op: ApplyTokenOp | ApplyTokenOp[],
  opts: TokenApplyOptions = {},
): TokenWritePlan {
  const b = new PlanBuilder(file);
  const ops = Array.isArray(op) ? op : [op];
  const base = opts.firstOpIndex;
  ops.forEach((o, i) => {
    b.label =
      base !== undefined || ops.length > 1 ? `op #${(base ?? 0) + i} (apply ${o.token})` : '';
    b.track((base ?? 0) + i, `apply ${o.token}`, () => applyTokenInto(b, o, opts));
  });
  b.label = '';
  return b.finish();
}

export function planUnapplyToken(
  file: ReplicaFile,
  op: UnapplyTokenOp | UnapplyTokenOp[],
  opts: Pick<TokenApplyOptions, 'firstOpIndex'> = {},
): TokenWritePlan {
  const b = new PlanBuilder(file);
  const ops = Array.isArray(op) ? op : [op];
  const base = opts.firstOpIndex;
  ops.forEach((o, i) => {
    b.label = base !== undefined || ops.length > 1 ? `op #${(base ?? 0) + i} (unapply)` : '';
    b.track((base ?? 0) + i, `unapply${o.token ? ` ${o.token}` : ''}`, () =>
      unapplyTokenInto(b, o),
    );
  });
  b.label = '';
  return b.finish();
}

/** Re-write the value of every applied token in the file (or in `pageIds`). */
export function planPropagateTokens(
  file: ReplicaFile,
  opts: TokenApplyOptions & { pageIds?: Uuid[] } = {},
): TokenWritePlan {
  const b = new PlanBuilder(file);
  propagateInto(b, opts);
  return b.finish();
}

// ---------------------------------------------------------------------------
// Building blocks (shared with ops.ts)
// ---------------------------------------------------------------------------

interface Target {
  pageId: Uuid;
  id: Uuid;
}

function hasLayout(s: ShapeRecord | undefined): boolean {
  return s?.type === 'frame' && (s['layout'] === 'flex' || s['layout'] === 'grid');
}

/**
 * The shapes `t` names, groups expanded to their leaves (unless
 * `expandGroups: false`), in layer-panel order. `selector.limit` caps what
 * the selector targets after that expansion: never more than N shapes
 * through it.
 */
export function resolveTargets(b: PlanBuilder, t: TokenTarget): Target[] {
  const out: Target[] = [];
  const seen = new Set<string>();
  /** Adds `id` (a group: its leaves, when expanding); false once `cap` is reached. */
  const add = (pageId: Uuid, id: Uuid, cap: { left: number }): boolean => {
    const s = b.shape(pageId, id);
    if (s?.type === 'group' && t.expandGroups !== false) {
      const children = (s['shapes'] as Uuid[] | undefined) ?? [];
      // the panel lists a parent's last child first
      for (let i = children.length - 1; i >= 0; i--) {
        if (!add(pageId, children[i]!, cap)) return false;
      }
      return true;
    }
    const k = `${pageId}|${id}`;
    if (!seen.has(k)) {
      if (cap.left <= 0) return false;
      cap.left--;
      seen.add(k);
      out.push({ pageId, id });
    }
    return true;
  };
  if (t.shapeIds?.length) {
    const all = { left: Infinity };
    for (const id of t.shapeIds) {
      const pages = t.pageId ? [t.pageId] : b.work.data.pages;
      const pageId = pages.find((p) => !!b.shape(p, id));
      if (!pageId) b.fail(`shape ${id} not found${t.pageId ? ` on page ${t.pageId}` : ''}`);
      add(pageId, id, all);
    }
  }
  if (t.selector) {
    const errors = checkSelector(t.selector);
    if (errors.length) throw new SelectorError(errors);
    const { limit, ...unlimited } = t.selector;
    const r = findShapes(b.work, {
      ...(t.pageId ? { pageId: t.pageId } : {}),
      selector: unlimited,
    });
    const cap = { left: limit ?? Infinity };
    for (const m of r.matches) if (!add(m.pageId, m.id, cap)) break;
    for (const note of r.notes ?? []) b.warn(note);
    if (r.suggestions) b.warn(`selector matched nothing; ${didYouMean(r.suggestions)}`);
  }
  if (!t.shapeIds?.length && !t.selector) b.fail('no target: give shapeIds or a selector');
  return out;
}

/** Resolve `name` for application: active sets; a token only in inactive sets is forced in (with a warning). */
export function resolveForApply(b: PlanBuilder, name: string): ResolvedToken {
  const active = resolveTokens(b.work);
  let r = active.get(name);
  if (!r) {
    const owner = effectiveTokensLib(b.work)?.sets.find((s) =>
      s.tokens.some((t) => t.name === name),
    );
    if (!owner) b.fail(`token "${name}" does not exist in any set${tokenHint(b.work, name)}`);
    const forced = resolveTokens(b.work, { forceSetId: owner.id });
    r = forced.get(name)!;
    b.warn(
      `token "${name}" is only in the inactive set "${owner.name}": its value was written, but Penpot will not resolve it until that set (or a theme with it) is active`,
    );
  }
  if (r.errors.length) b.fail(`token "${name}" does not resolve: ${r.errors.join('; ')}`);
  for (const w of r.warnings) b.warn(`token "${name}": ${w}`);
  return r;
}

export function applyTokenInto(
  b: PlanBuilder,
  op: ApplyTokenOp,
  opts: TokenApplyOptions = {},
): void {
  const token = resolveForApply(b, op.token);
  const type = token.type as TokenType;
  const info = TOKEN_TYPE_INFO[type];
  if (!info || info.all.length === 0)
    b.fail(`tokens of type "${token.type}" cannot be applied to shapes`);
  let explicit: TokenAttr[] | null = null;
  if (op.attributes?.length) {
    const { attrs, unknown } = normalizeAttrs(op.attributes);
    if (unknown.length) b.fail(`unknown token attribute(s): ${unknown.join(', ')}`);
    const bad = attrs.filter((a) => !info.all.includes(a));
    if (bad.length) {
      b.fail(`a ${type} token cannot go on ${bad.join(', ')} (allowed: ${info.all.join(', ')})`);
    }
    explicit = attrs;
  }
  const targets = resolveTargets(b, op);
  if (targets.length === 0) b.warn(`no shapes matched; "${op.token}" was not applied`);
  for (const t of targets) {
    const s = b.shape(t.pageId, t.id);
    if (!s) continue;
    const parent = b.shape(t.pageId, s['parentId'] as Uuid);
    const parentLayout = hasLayout(parent);
    let wanted: TokenAttr[];
    if (explicit) wanted = explicit;
    else if (type === 'spacing') {
      // Penpot `apply-spacing-token-separated`: children of a layout get margins, others gaps.
      wanted = parentLayout ? [...MARGIN_KEYS] : [...GAP_KEYS];
    } else wanted = [...info.defaults];
    let attrs = appliableAttrs(wanted, s, parentLayout);
    const dropped = wanted.filter((a) => !attrs.includes(a));
    const label = `"${String(s.name)}" (${String(s.type)})`;
    if (attrs.length === 0) {
      b.warn(`${label} takes none of ${wanted.join(', ')}; "${op.token}" not applied to it`);
      continue;
    }
    if (dropped.length)
      b.warn(`${label} cannot take ${dropped.join(', ')}; applied to ${attrs.join(', ')} only`);
    // all sides by name (strokeWidthTop…) is deliberate; the alias / default is not
    const bySide = (op.attributes ?? []).some((a) =>
      /^stroke-?width-?(top|right|bottom|left)$/i.test(a),
    );
    const sides = bySide ? null : keepStrokeSides(s, attrs);
    if (sides) {
      attrs = sides.attrs;
      b.warn(
        `${label}: its stroke is on the ${sides.drawn.join(' + ')} side${sides.drawn.length > 1 ? 's' : ''} only; "${op.token}" applied to ${attrs.join(', ')} (all sides would add the missing borders; list the sides, e.g. strokeWidthTop, to set them)`,
      );
    }
    setAppliedTokens(b, t.pageId, t.id, type, attrs, token.name, sides?.clear ?? []);
    writeTokenValue(
      b,
      t.pageId,
      t.id,
      type,
      attrs,
      token.resolved!,
      opts.catalog ? { catalog: opts.catalog } : {},
    );
  }
}

/** The `appliedTokens` edit of `apply-token`. */
function setAppliedTokens(
  b: PlanBuilder,
  pageId: Uuid,
  id: Uuid,
  type: TokenType,
  attrs: readonly TokenAttr[],
  name: string,
  clear: readonly string[] = [],
): void {
  const s = b.shape(pageId, id)!;
  const next: Rec = { ...(s['appliedTokens'] as Rec | undefined) };
  for (const k of clear) delete next[k];
  const remove: string[] =
    type === 'typography'
      ? [...TYPOGRAPHY_ATOMIC_KEYS]
      : attrs.some((a) => (TYPOGRAPHY_ATOMIC_KEYS as readonly string[]).includes(a))
        ? ['typography']
        : [];
  for (const k of remove) delete next[k];
  for (const a of attrs) next[a] = name;
  b.mod(pageId, id, { appliedTokens: next });
}

const SIDE_NAMES: Record<(typeof STROKE_WIDTH_KEYS)[number], string> = {
  strokeWidthTop: 'top',
  strokeWidthRight: 'right',
  strokeWidthBottom: 'bottom',
  strokeWidthLeft: 'left',
};

/**
 * A stroke-width token for every side, on a stroke drawn on some sides only
 * (a CSS `border-bottom` import): the sides that have no border keep none.
 * Returns the sides to apply it to, the drawn side names, and the token keys
 * of the undrawn sides to drop (a width token there would draw them).
 */
function keepStrokeSides(
  s: ShapeRecord,
  attrs: readonly TokenAttr[],
): { attrs: TokenAttr[]; drawn: string[]; clear: string[] } | null {
  if (!STROKE_WIDTH_KEYS.every((k) => attrs.includes(k))) return null;
  const st = ((s['strokes'] as Rec[] | undefined) ?? [])[0];
  if (!st) return null;
  const base = Number(st['strokeWidth'] ?? 0);
  const width = (k: string) => (typeof st[k] === 'number' ? (st[k] as number) : base);
  const drawn = STROKE_WIDTH_KEYS.filter((k) => width(k) > 0);
  if (drawn.length === 0 || drawn.length === STROKE_WIDTH_KEYS.length) return null;
  const undrawn = STROKE_WIDTH_KEYS.filter((k) => !drawn.includes(k));
  const applied = (s['appliedTokens'] as Rec | undefined) ?? {};
  return {
    attrs: attrs.filter((a) => !undrawn.includes(a as never)),
    drawn: drawn.map((k) => SIDE_NAMES[k]),
    clear: undrawn.filter((k) => applied[k] !== undefined),
  };
}

export function unapplyTokenInto(b: PlanBuilder, op: UnapplyTokenOp): void {
  let attrs: string[] | null = null;
  if (op.attributes?.length) {
    const n = normalizeAttrs(op.attributes);
    if (n.unknown.length) b.fail(`unknown token attribute(s): ${n.unknown.join(', ')}`);
    attrs = n.attrs;
  } else if (op.token) {
    const owner = effectiveTokensLib(b.work)
      ?.sets.flatMap((s) => s.tokens)
      .find((t) => t.name === op.token);
    attrs = owner ? [...(TOKEN_TYPE_INFO[owner.type as TokenType]?.all ?? [])] : null;
  } else b.fail('unapply needs a token name or attributes');
  for (const t of resolveTargets(b, op)) {
    const s = b.shape(t.pageId, t.id);
    const cur = (s?.['appliedTokens'] as Rec | undefined) ?? {};
    const next: Rec = {};
    for (const [k, v] of Object.entries(cur)) {
      const inAttrs = attrs ? attrs.includes(k) : true;
      const matches = op.token ? v === op.token : true;
      if (!(inAttrs && matches)) next[k] = v;
    }
    if (Object.keys(next).length === Object.keys(cur).length) continue;
    b.mod(t.pageId, t.id, { appliedTokens: Object.keys(next).length ? next : null });
  }
}

/**
 * Penpot `propagate-tokens`: for each shape with applied tokens, write the
 * resolved value of each one (grouped by token so multi-attribute tokens
 * such as radius write once). Unresolvable tokens are skipped with a warning.
 */
export function propagateInto(
  b: PlanBuilder,
  opts: TokenApplyOptions & {
    pageIds?: Uuid[];
    shapeIds?: ReadonlySet<string>;
    /** Only these attributes of each shape (a shape not in it: all of its applied tokens). */
    attrs?: ReadonlyMap<string, ReadonlySet<string>>;
  } = {},
): void {
  const resolved = resolveTokens(b.work);
  const broken = new Set<string>();
  // tokens the library does not have at all (deleted, an undone import):
  // the layers still linking them, for one warning per token at the end
  const inLibrary = new Set(
    (effectiveTokensLib(b.work)?.sets ?? []).flatMap((x) => x.tokens.map((t) => t.name)),
  );
  const missing = new Map<string, Array<{ id: Uuid; name: string }>>();
  for (const pageId of opts.pageIds ?? b.work.data.pages) {
    const layers = b.scan(pageId);
    for (const id of Object.keys(layers) as Uuid[]) {
      if (opts.shapeIds && !opts.shapeIds.has(id)) continue;
      const s = layers[id];
      const applied = s?.['appliedTokens'] as Record<string, string> | undefined;
      if (!applied) continue;
      const byToken = new Map<string, TokenAttr[]>();
      for (const [attr, name] of Object.entries(applied)) {
        if (!isTokenAttr(attr) || (opts.attrs?.has(id) && !opts.attrs.get(id)!.has(attr))) continue;
        const list = byToken.get(name) ?? [];
        list.push(attr);
        byToken.set(name, list);
      }
      for (const [name, attrs] of byToken) {
        const r = resolved.get(name);
        if (!r && !inLibrary.has(name)) {
          const list = missing.get(name) ?? [];
          list.push({ id, name: String(s?.name ?? id) });
          missing.set(name, list);
          continue;
        }
        if (!r || r.errors.length || r.resolved === undefined) {
          if (!broken.has(name)) {
            broken.add(name);
            b.warn(
              `token "${name}" ${r ? `does not resolve (${r.errors[0] ?? 'no value'})` : 'is not in any active set'}; shapes using it keep their values`,
            );
          }
          continue;
        }
        writeTokenValue(
          b,
          pageId,
          id,
          r.type,
          attrs,
          r.resolved,
          opts.catalog ? { catalog: opts.catalog } : {},
        );
      }
    }
  }
  for (const [name, layers] of missing) {
    // said once per plan (a delete-token says it for the layers it leaves)
    if (b.warnings.some((w) => w.includes(missingTokenLead(name)))) continue;
    const sourceId = tokensSourceId(b.work);
    b.warn(
      sourceId && !b.missingCause
        ? missingTokenWarning(
            name,
            layers,
            `not in ${tokenSourceLabel(b.work)}, the tokens source`,
            `add it to the source library (tokens with fileId:"${sourceId}")`,
          )
        : missingTokenWarning(name, layers, b.missingCause, b.missingRemedy),
    );
  }
}

const missingTokenLead = (name: string) => `token "${name}" is not in the token library`;

/** At most this many layer ids in the ready `unapply` call (a selector beyond). */
const UNAPPLY_IDS = 20;

/**
 * A token no set of the library has that layers still link: they keep the
 * value it last gave them, and nothing will update them. The ready call
 * unlinks them.
 */
export function missingTokenWarning(
  name: string,
  layers: ReadonlyArray<{ id: Uuid; name: string }>,
  cause = 'deleted, or its import undone',
  remedy = 'create the token again',
): string {
  const n = layers.length;
  const shown = layers
    .slice(0, 3)
    .map((l) => `"${l.name}" ${l.id}`)
    .join(', ');
  const target =
    n <= UNAPPLY_IDS
      ? `ids:${JSON.stringify(layers.map((l) => l.id))}`
      : `selector:${JSON.stringify({ token: name })}`;
  return `${missingTokenLead(name)} (${cause}): ${n} layer${n === 1 ? '' : 's'} still link${n === 1 ? 's' : ''} it and keep${n === 1 ? 's' : ''} the value it gave (${shown}${n > 3 ? ` and ${n - 3} more` : ''}); unlink: tokens {ops:[{op:"unapply", token:"${name}", ${target}}]}, or ${remedy}`;
}

export { PlanError };
