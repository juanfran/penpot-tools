/**
 * `planMarkupPatch`: markup in the dialect → a minimal {@link WritePlan}.
 *
 * 1. Render the current target with the serializer (the baseline: exactly
 *    what `get_html({ editable: true })` returned) and parse both.
 * 2. Diff in CSS space: per `data-id`, only declarations / data-* whose text
 *    changed are mapped back to Penpot attributes. Unchanged declarations are
 *    never re-read, so lossy conversions never rewrite anything.
 * 3. Texts: edit a copy of the stored content (leaf by leaf), re-measure with
 *    penpot-text.
 * 4. If anything layout-affecting changed: differential measurement of the
 *    old and new documents in Chromium; deltas applied to stored geometry.
 * 5. Structure: add-obj / mov-objects (LIS-minimal) / del-obj (prune only).
 * 6. Preconditions on everything touched; inverse + diff via simulate.
 */
import {
  captureEntityPrecondition,
  capturePreconditions,
  ComponentError,
  layerRename,
  normalizePathName,
  deleteCleanupOf,
  deleteCleanupPageChanges,
  diffOf,
  placeInGrid,
  appliableAttrs,
  isTokenAttr,
  PlanBuilder,
  propagateInto,
  TOKEN_TYPE_INFO,
  resizeGridTracks,
  resolveTokens,
  type GridCellPlace,
  simulate,
  type Change,
  type ResolvedToken,
  type Precondition,
  type ReplicaFile,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import type {
  MeasuredText,
  MeasureTextInput,
  FontCatalog,
  NormalLineHeight,
} from '@penpot-tools/penpot-text';
import { contentToText, measureNormalLineHeights, measureTexts } from '@penpot-tools/penpot-text';
import {
  findTypography as findTypographyIn,
  inactiveSvgPaintNote,
  stretchAlignQuirk,
  textGrowForSizing,
  resolveBoardFillShares,
  placeGridItems,
  keepSvgBox,
  type AxisTemplate,
  type PlacementItemInput,
} from '@penpot-tools/html-to-penpot';
import { tokenToCssVarName } from '@penpot-tools/converter/tokens';
import { didYouMeanNames } from '@penpot-tools/penpot-model';
import {
  expandBox,
  parseStyle,
  parsePx,
  splitTopLevel,
  valuesEqual,
  fmtPx,
  type DeclMap,
} from './css.ts';
import { reconcileStrokes } from './strokes.ts';
import {
  ATTR,
  INHERITED_TEXT_PROPS,
  READ_ONLY_ATTRS,
  ELIDED,
  parseSizing,
  parseTokenList,
  type Sizing,
} from './dialect.ts';
import { fillFragments, keepPlaceInParent } from './fragment.ts';
import {
  cloneNode,
  parseHtml,
  serializeNodes,
  walkElements,
  type MElement,
  type MNode,
} from './html.ts';
import {
  fixedFlexBasis,
  flexGrowOf,
  inferSizing,
  isLayoutAffecting,
  layoutFromDecls,
  mapDecls,
  negativeMarginNote,
  relativeMinMax,
  resolveVars,
  type MapContext,
  type TokenResolver,
} from './map.ts';
import {
  defaultMeasure,
  layoutOnly,
  measureBoxes,
  snap,
  type Box,
  type MeasureFn,
  type MeasureNode,
} from './measure.ts';
import {
  editableNodes,
  printNodes,
  DEFAULT_IMAGE_URL,
  type EditableMarkupOptions,
} from './serialize.ts';
import {
  boxOf,
  childrenOf,
  deepEqual,
  descendants,
  domIsReversed,
  isRowFlex,
  layoutOf,
  pageObjects,
  rootIdOf,
  ancestors,
  type Objects,
  type Rec,
  type ShapeRec,
} from './shapes.ts';
import {
  applyTypography,
  buildNewTextContent,
  editTextContent,
  isInlineOnly,
  looksLikeText,
  droppedRunStyles,
  readTextParagraphs,
  removeTypography,
  textsEqual,
  verticalAlignOf,
  type TextMapContext,
  type TextParaM,
} from './text.ts';
import {
  affinePatch,
  aroundPoint,
  boxMap,
  cssLinearTransform,
  deltaPatch,
  invertLinear,
  isIdentityLinear,
  isZeroDelta,
  linearOf,
  mapVector,
  matrixPatch,
  rotationOf,
  sameLinear,
  translatePositionData,
  translationMap,
  type Delta,
} from './geometry.ts';
import { BOOL_TYPES, multiply, rotationFlipMatrix, type Matrix } from '@penpot-tools/penpot-geom';
import { mergeKept, orderOps, type StructOp } from './structure.ts';
import { baseShape, newId, svgShapes } from './build.ts';
import { checkPathSvg, planPathEdit, viewBoxOf } from './path-edit.ts';
import { tokenCssValue } from './import.ts';
import {
  extractInstances,
  INSTANCE_ATTR,
  planInstanceSlots,
  type CopySwitch,
  type InstanceReport,
  type InstanceSpec,
} from './instances.ts';

export type TextMeasurer = (inputs: MeasureTextInput[]) => Promise<MeasuredText[]>;

export interface MarkupPatchInput {
  file: ReplicaFile;
  pageId: Uuid;
  /** Shape id whose subtree the markup describes, or `'page'`. */
  target: Uuid | 'page';
  markup: string;
  /** Delete layers of the target that are missing from the markup. Default false. */
  prune?: boolean;
  /** Token values by CSS name (`--x` without dashes) or token name; beats the file's tokens. */
  tokens?: Record<string, string> | Map<string, string>;
  /**
   * Penpot instance used by the default text measurer (penpot-text), for the
   * renderer the user's editor runs (`writeRenderer`; default `wasm`).
   */
  penpot?: { baseUrl: string; token?: string; renderer?: 'wasm' | 'svg' };
  /** Text measurer override (tests). Without it nor `penpot`, texts are not re-measured. */
  measureText?: TextMeasurer;
  /**
   * CSS `line-height: normal` resolver override (tests): Penpot content
   * paragraphs → their normal line height. Default with `penpot`:
   * penpot-text `measureNormalLineHeights`; without either, `normal` stays
   * Penpot's default 1.2 (warned when written explicitly).
   */
  measureNormalLineHeights?: (paragraphs: Rec[]) => Promise<NormalLineHeight[]>;
  /** Layout measurer override (tests). Default: html-to-penpot's sandboxed Chromium. */
  measure?: MeasureFn;
  /** Must match the options `get_html` used to serialize. */
  serialize?: EditableMarkupOptions;
  fontCatalog?: FontCatalog;
  /** Linked libraries: new `data-component` elements and variant switches of library copies. */
  libraries?: readonly ReplicaFile[];
  /**
   * The file's latest revision, when `file` is an older read (the snapshot
   * the markup's header `rev=` names, possibly advanced by one's own writes).
   * Markup read before it is stale: refusals then say so first.
   */
  currentRevn?: number;
}

/** The markup cannot be applied; `issues` says why (all of them). */
export class MarkupError extends Error {
  constructor(readonly issues: string[]) {
    super(`markup cannot be applied:\n- ${issues.join('\n- ')}`);
    this.name = 'MarkupError';
  }
}

// ---------------------------------------------------------------------------
// Markup tree
// ---------------------------------------------------------------------------

interface TNode {
  el: MElement;
  key: Uuid;
  existing: boolean;
  type: string;
  parent: TNode | null;
  children: TNode[];
  style: DeclMap;
  label: string;
  /** Content is opaque (svg, svg-raw, image): no layer children in markup. */
  opaque: boolean;
}

const ALLOWED_NEW_TYPES = new Set(['frame', 'rect', 'circle', 'text', 'group', 'image', 'svg']);

/** Penpot's name for a text layer: its text, one line, at most 280 characters. */
export function textLayerName(text: string | undefined): string | undefined {
  const one = (text ?? '').replace(/\s+/g, ' ').trim();
  return one ? one.slice(0, 280) : undefined;
}

function shortId(id: string): string {
  return id.length > 12 ? id.slice(0, 8) : id;
}

function labelOf(el: MElement, type: string, id?: string): string {
  const name = el.attrs.get(ATTR.name);
  return `${name ? `"${name}"` : `<${el.tag}>`} (${type}${id ? ` ${shortId(id)}` : ', new'})`;
}

const BOX_PROPS = /^(background|border|box-shadow|padding|display|gap|outline)/;

/** A new element that paints a box (background, border, padding, layout…). */
function hasBoxStyle(el: MElement): boolean {
  return [...parseStyle(el.attrs.get('style')).keys()].some((p) => BOX_PROPS.test(p));
}

/** `top`: on the page, where an element is a board even when empty (as the import's). */
function inferNewType(el: MElement, top: boolean): string {
  const tag = el.tag.toLowerCase();
  // a new <svg> is built as import builds it; its data-type (path / bool /
  // group, as the read-back prints a path) picks the bare drawing
  if (tag === 'svg') return 'svg';
  const dt = el.attrs.get(ATTR.type);
  if (dt) return dt;
  if (tag === 'img') return 'image';
  // a layout container is a board, even before it has children
  if (/^(inline-)?(flex|grid)$/.test(parseStyle(el.attrs.get('style')).get('display') ?? ''))
    return 'frame';
  if (looksLikeText(el) && !hasBoxStyle(el)) return 'text';
  if (top || el.children.some((c) => c.type === 'element')) return 'frame';
  return 'rect';
}

/**
 * `<button style="background:…;padding:…">Go</button>`: a Penpot text has no
 * box, so a new element holding only text but painting a box becomes a
 * board (flex, like the block flow of a single line) with a text inside.
 */
function splitBoxedText(nodes: MNode[], warnings: string[]): void {
  for (const n of nodes) {
    if (n.type !== 'element') continue;
    if (
      !n.attrs.has(ATTR.id) &&
      !n.attrs.has(ATTR.type) &&
      n.tag !== 'svg' &&
      n.tag !== 'img' &&
      looksLikeText(n) &&
      isInlineOnly(n) &&
      hasBoxStyle(n)
    ) {
      const style = parseStyle(n.attrs.get('style'));
      const textStyle = new Map<string, string>();
      for (const [k, v] of [...style]) {
        if (INHERITED_TEXT_PROPS.has(k) || k === 'text-decoration' || k === 'white-space') {
          textStyle.set(k, v);
          style.delete(k);
        }
      }
      if (!style.has('display')) style.set('display', 'flex');
      const child: MElement = {
        type: 'element',
        tag: 'p',
        attrs: new Map([
          [ATTR.name, `${n.attrs.get(ATTR.name) ?? n.tag} text`],
          ...(textStyle.size
            ? ([['style', [...textStyle].map(([k, v]) => `${k}:${v}`).join(';')]] as Array<
                [string, string]
              >)
            : []),
        ]),
        children: n.children,
      };
      n.children = [child];
      n.attrs.set('style', [...style].map(([k, v]) => `${k}:${v}`).join(';'));
      warnings.push(
        `<${n.tag}> "${n.attrs.get(ATTR.name) ?? ''}" holds text and paints a box: created as a board with a text inside`,
      );
      continue;
    }
    // runs of a text stay runs (a span's background is warned as dropped)
    const text =
      n.attrs.get(ATTR.type) === 'text' ||
      (!n.attrs.has(ATTR.type) && looksLikeText(n) && !hasBoxStyle(n));
    if (!text) splitBoxedText(n.children, warnings);
  }
}

const NUMBER_RE = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;

/**
 * The content of an `<svg>` / `<img>` is the same as stored, up to number
 * formatting and a translation. An `<svg>` is written in page coordinates
 * (its `viewBox` origin and every path point), so markup read before the
 * layer moved (a write of one's own that re-laid it out, a reflow) repeats
 * the old coordinates: the drawing is unchanged, only shifted with its
 * `viewBox`, and where it sits comes from the layout / CSS anyway.
 */
function sameOpaqueContent(a: MElement, b: MElement): boolean {
  if ((a.attrs.get('src') ?? '') !== (b.attrs.get('src') ?? '')) return false;
  const vb = (el: MElement) =>
    (el.attrs.get('viewBox') ?? '')
      .trim()
      .split(/[\s,]+/)
      .map(Number);
  const va = vb(a);
  const vbb = vb(b);
  let dx = 0;
  let dy = 0;
  if (va.length === 4 && vbb.length === 4 && [...va, ...vbb].every(Number.isFinite)) {
    if (Math.abs(va[2]! - vbb[2]!) > 1e-3 || Math.abs(va[3]! - vbb[3]!) > 1e-3) return false;
    dx = va[0]! - vbb[0]!;
    dy = va[1]! - vbb[1]!;
  } else if ((a.attrs.get('viewBox') ?? '') !== (b.attrs.get('viewBox') ?? '')) return false;
  const norm = (el: MElement) => serializeNodes(el.children).replace(/\s+/g, ' ').trim();
  const sa = norm(a);
  const sb = norm(b);
  if (sa.replace(NUMBER_RE, '#') !== sb.replace(NUMBER_RE, '#')) return false;
  const na = sa.match(NUMBER_RE) ?? [];
  const nb = sb.match(NUMBER_RE) ?? [];
  if (na.length !== nb.length) return false;
  const eps = 1e-3;
  return na.every((x, i) => {
    const d = Number(x) - Number(nb[i]);
    return Math.abs(d) < eps || Math.abs(d - dx) < eps || Math.abs(d - dy) < eps;
  });
}

/** `d="…"` (elided on read) inside an opaque element = the base's path data, by position. */
function fillElided(el: MElement, base: MElement): void {
  const paths = (root: MElement) => {
    const out: MElement[] = [];
    walkElements(root.children, (c) => void (c.tag.toLowerCase() === 'path' && out.push(c)));
    return out;
  };
  const from = paths(base);
  paths(el).forEach((p, i) => {
    const d = from[i]?.attrs.get('d');
    if (p.attrs.get('d') === ELIDED && d !== undefined) p.attrs.set('d', d);
  });
}

function buildTree(
  nodes: readonly MNode[],
  objects: Objects,
  errors: string[],
  parent: TNode | null = null,
): TNode[] {
  const out: TNode[] = [];
  for (const n of nodes) {
    if (n.type === 'text') {
      if (n.text.trim() && parent) {
        errors.push(
          `${parent.label}: loose text "${n.text.trim().slice(0, 40)}" inside a ${parent.type}; wrap it in its own element`,
        );
      } else if (n.text.trim())
        errors.push(`loose text "${n.text.trim().slice(0, 40)}" at the top level`);
      continue;
    }
    const tag = n.tag.toLowerCase();
    if (tag === 'style' || tag === 'script' || tag === 'link' || tag === 'meta') {
      errors.push(`<${tag}> is not supported in markup (inline styles only)`);
      continue;
    }
    const id = n.attrs.get(ATTR.id) as Uuid | undefined;
    const existing = !!id && !!objects[id];
    const type = existing ? objects[id!]!.type : inferNewType(n, !parent);
    if (id && !existing) {
      errors.push(
        `data-id="${id}" is not a layer of this page; remove data-id to create a new layer`,
      );
    }
    if (!existing && !ALLOWED_NEW_TYPES.has(type)) {
      errors.push(`${labelOf(n, type)}: new ${type} layers cannot be created from markup`);
    }
    const t: TNode = {
      el: n,
      key: existing ? id! : ((n.attrs.get(INSTANCE_ATTR) as Uuid | undefined) ?? newId()),
      existing,
      type,
      parent,
      children: [],
      style: parseStyle(n.attrs.get('style')),
      label: labelOf(n, type, existing ? id : undefined),
      opaque: false,
    };
    const opaque =
      type === 'text' ||
      type === 'path' ||
      type === 'bool' ||
      type === 'svg-raw' ||
      type === 'image' ||
      type === 'svg' ||
      tag === 'svg' ||
      tag === 'img';
    t.opaque = opaque;
    if (!opaque) t.children = buildTree(n.children, objects, errors, t);
    out.push(t);
  }
  return out;
}

function index(
  tree: readonly TNode[],
  into = new Map<Uuid, TNode>(),
  dupes?: Set<Uuid>,
): Map<Uuid, TNode> {
  for (const t of tree) {
    if (into.has(t.key)) dupes?.add(t.key);
    into.set(t.key, t);
    index(t.children, into, dupes);
  }
  return into;
}

const PAGE_POSITION = ['position', 'top', 'left', 'right', 'bottom', 'inset'] as const;
const LEADING_TRANSLATE = /^\s*translate\([^)]*\)\s*/;

/**
 * Page mode: a top-level layer is placed on the page by `position:absolute`
 * + `transform:translate(x, y)` (as the page's editable markup writes it).
 * An existing one sent without that (e.g. a board's own markup, read with
 * it as target, pasted as the page) would land at 0,0: it keeps its place
 * instead, its rotation / flip (the rest of `transform`) as the markup says.
 */
function keepPagePositions(
  tops: readonly TNode[],
  baseById: ReadonlyMap<Uuid, TNode>,
  warnings: string[],
): void {
  for (const t of tops) {
    const b = t.existing ? baseById.get(t.key) : undefined;
    if (!b) continue;
    const pos = t.style.get('position');
    if (pos === 'absolute' || pos === 'fixed') continue;
    for (const k of PAGE_POSITION) {
      const v = b.style.get(k);
      if (v === undefined) t.style.delete(k);
      else t.style.set(k, v);
    }
    const move = LEADING_TRANSLATE.exec(b.style.get('transform') ?? '')?.[0].trim();
    const own = (t.style.get('transform') ?? '').replace(LEADING_TRANSLATE, '').trim();
    const transform = [move, own && own !== 'none' ? own : ''].filter(Boolean).join(' ');
    if (transform) t.style.set('transform', transform);
    else t.style.delete('transform');
    warnings.push(
      `${t.label}: top-level layer without its page position (position:absolute + transform:translate, as page markup has it): kept where it is`,
    );
  }
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/** The patch's tokens: CSS `var()` values, and the SVG paint rules shared with import. */
export interface PatchTokens extends TokenResolver {
  /** Token name of a CSS name, in any set. */
  known(cssName: string): string | undefined;
  /**
   * Value an SVG `var()` paint draws (import's rule): the active value, else
   * the value of the inactive set that holds it. No warning: the link site
   * reports an inactive token (`inactiveSvgPaintNote`).
   */
  paint(cssName: string): string | undefined;
  /** The value of a token only inactive sets hold (undefined when active or unknown). */
  inactiveValue(cssName: string): string | undefined;
}

/**
 * `var(--x, fallback)` in a patch: the token's value in the ACTIVE sets and
 * themes, resolved by penpot-edit exactly as the tokens tool applies it. A
 * token that exists only in inactive sets (or does not resolve there) has no
 * value now: the author's fallback is used, with a warning. The reference
 * itself is applied by name either way.
 */
export function tokenResolver(
  file: ReplicaFile,
  extra: MarkupPatchInput['tokens'],
  warnings: string[],
): PatchTokens {
  const active = new Map<string, ResolvedToken>();
  const anyScope = new Map<string, string>();
  const allValues = new Map<string, ResolvedToken>();
  try {
    for (const t of resolveTokens(file, { scope: 'all' }).values()) {
      anyScope.set(tokenToCssVarName(t.name), t.name);
      allValues.set(tokenToCssVarName(t.name), t);
    }
    for (const t of resolveTokens(file).values()) active.set(tokenToCssVarName(t.name), t);
  } catch (err) {
    warnings.push(`tokens could not be resolved (${(err as Error).message}): fallbacks used`);
  }
  const extraMap = extra instanceof Map ? extra : new Map(Object.entries(extra ?? {}));
  const warned = new Set<string>();
  const warnOnce = (key: string, msg: string) => {
    if (warned.has(key)) return;
    warned.add(key);
    warnings.push(msg);
  };
  const inactiveValue = (css: string): string | undefined => {
    if (active.has(css)) return undefined;
    const t = allValues.get(css);
    const v = t && t.errors.length === 0 ? tokenCssValue(t) : null;
    return v ?? undefined;
  };
  return {
    value(css) {
      const e = extraMap.get(css) ?? extraMap.get(anyScope.get(css) ?? '\0');
      if (e !== undefined) return e;
      const t = active.get(css);
      const v = t && t.errors.length === 0 ? tokenCssValue(t) : null;
      if (v !== null) return v;
      if (t)
        warnOnce(
          css,
          `token "${t.name}" does not resolve in the active sets (${t.errors[0] ?? 'no CSS value'}): the fallback in var(--${css}, …) was used`,
        );
      else if (anyScope.has(css))
        warnOnce(
          css,
          `token "${anyScope.get(css)}" is not in an active set or theme: the fallback in var(--${css}, …) was used (it is applied by name and resolves once its set is active)`,
        );
      return undefined;
    },
    known: (css) => anyScope.get(css),
    paint(css) {
      const e = extraMap.get(css) ?? extraMap.get(anyScope.get(css) ?? '\0');
      if (e !== undefined) return e;
      const t = active.get(css);
      const v = t && t.errors.length === 0 ? tokenCssValue(t) : null;
      return v ?? inactiveValue(css);
    },
    inactiveValue,
    tokenName(css) {
      const t = anyScope.get(css);
      if (t) return t;
      warnOnce(
        `name:${css}`,
        `token --${css} is not defined in this file; applied by name "${css}" (create it with the tokens tool)`,
      );
      return css;
    },
  };
}

// ---------------------------------------------------------------------------
// Planner
// ---------------------------------------------------------------------------

interface ShapeEdit {
  attrs: Rec;
  tokens: Record<string, string | null>;
}

const HEADER_REV_RE = /<!--\s*penpot\b[^>]*?\brev=(\d+)/;

/** The revision the markup's `<!-- penpot … rev=N -->` header says it was read at. */
export function markupReadRev(markup: string): number | undefined {
  const m = HEADER_REV_RE.exec(markup);
  return m ? Number(m[1]) : undefined;
}

/** A patch plan; `instances` reports the component copies it made or switched. */
export type MarkupPatchPlan = WritePlan & { instances?: InstanceReport };

export async function planMarkupPatch(input: MarkupPatchInput): Promise<MarkupPatchPlan> {
  try {
    return await planPatch(input);
  } catch (err) {
    const read = markupReadRev(input.markup);
    const now = Math.max(input.currentRevn ?? -1, input.file.revn ?? -1);
    if (err instanceof MarkupError && read !== undefined && read < now) {
      throw new MarkupError([
        `markup is stale: it was read at rev ${read} and the file is at rev ${now} (its own earlier writes count). Re-read with get_html({editable:true}) and redo the edits on the fresh markup; the refusals below may only come from the old values`,
        ...err.issues,
      ]);
    }
    throw err;
  }
}

async function planPatch(input: MarkupPatchInput): Promise<MarkupPatchPlan> {
  const { file, pageId } = input;
  const objects = pageObjects(file, pageId);
  const rootId = rootIdOf(objects);
  const targetId = input.target === 'page' ? rootId : input.target;
  const target = objects[targetId];
  if (!target) throw new MarkupError([`target ${targetId} is not a layer of page ${pageId}`]);
  const pageMode = targetId === rootId;
  const errors: string[] = [];
  const warnings: string[] = [];
  // the base keeps every path's data: a `d="…"` in the markup reads as it
  // (fillElided), whatever elision the read used
  // gradients are stored and read for the renderer the user's editor runs
  const renderer = input.serialize?.renderer ?? input.penpot?.renderer;
  const sopts: EditableMarkupOptions = {
    ...input.serialize,
    ...(renderer ? { renderer } : {}),
    legend: false,
    maxPathLength: Infinity,
  };
  const resolveImageUrl = sopts.resolveImageUrl ?? DEFAULT_IMAGE_URL;

  // 1. baseline + new tree ----------------------------------------------------
  const baseNodes = await editableNodes({ objects, file }, pageMode ? [] : [targetId], sopts);
  const baseAst = parseHtml(printNodes(baseNodes, -1)).nodes;
  const parsed = parseHtml(input.markup);
  for (const e of parsed.errors) errors.push(`HTML: ${e}`);
  // only the changed layers sent: the rest of the target as it was read
  const fragments = fillFragments(parsed.nodes, baseAst, { pageMode, prune: !!input.prune });
  const nodes = fragments.nodes;
  for (const { el, base } of fragments.putBack) {
    const own = await editableNodes({ objects, file }, [el.attrs.get(ATTR.id)!], sopts);
    const [alone] = parseHtml(printNodes(own, -1)).nodes;
    if (alone?.type === 'element') keepPlaceInParent(el, alone, base);
  }
  for (const id of fragments.inPlace)
    warnings.push(
      `"${String(objects[id]?.['name'])}" ${id}: its parent is not in the markup, so it was patched where it is, not moved (to move it: edit reparent)`,
    );
  const baseTree = buildTree(baseAst, objects, []);
  // new `data-component` elements → slots (instances.ts)
  const specs: InstanceSpec[] = /data-(component|variant)/i.test(input.markup)
    ? extractInstances(
        nodes,
        {
          file,
          ...(input.libraries ? { libraries: input.libraries } : {}),
          topLayout: pageMode
            ? { layout: null, row: true }
            : {
                layout: layoutOf(objects[target.parentId as Uuid]),
                row: isRowFlex(objects[target.parentId as Uuid]),
              },
          mode: 'patch',
        },
        warnings,
      )
    : [];
  const switches: CopySwitch[] = [];
  splitBoxedText(nodes, warnings);
  const newTree = buildTree(nodes, objects, errors);
  const baseById = index(baseTree);
  const dupes = new Set<Uuid>();
  const newById = index(newTree, new Map(), dupes);
  for (const d of dupes)
    errors.push(
      `data-id="${d}" appears twice; to duplicate a layer, remove data-id (and its children's) from the copy`,
    );

  if (pageMode) keepPagePositions(newTree, baseById, warnings);
  if (!pageMode) {
    const tops = newTree.filter((t) => t);
    if (tops.length !== 1 || tops[0]!.key !== targetId) {
      errors.push(
        `the markup must have exactly one top-level element, the target (data-id="${targetId}"), or only layers inside it, each whole with its data-id; found ${tops.length}. A new element goes inside its parent`,
      );
    }
  }
  for (const t of newById.values()) {
    if (t.existing && !baseById.has(t.key)) {
      errors.push(
        `${t.label}: this layer is outside the target; edit it with a target that contains it`,
      );
    }
    const dt = t.el.attrs.get(ATTR.type);
    if (t.existing && dt && dt !== t.type)
      errors.push(`${t.label}: data-type cannot change (${t.type} → ${dt})`);
  }
  if (errors.length) throw new MarkupError(errors);
  for (const t of newById.values()) {
    const b = t.existing && t.opaque ? baseById.get(t.key) : undefined;
    if (b) fillElided(t.el, b.el);
  }

  const parentKeyOf = (t: TNode): Uuid =>
    t.parent ? t.parent.key : pageMode ? rootId : (objects[targetId]!.parentId as Uuid);
  const finalLayout = (t: TNode | undefined, fallbackId?: Uuid): 'flex' | 'grid' | null => {
    if (!t) return fallbackId ? layoutOf(objects[fallbackId]) : null;
    return t.type === 'frame' ? layoutFromDecls(t.style) : null;
  };
  const rowOf = (t: TNode | undefined, id?: Uuid): boolean => {
    if (!t) return isRowFlex(id ? objects[id] : undefined);
    const d = t.style.get('flex-direction');
    return d === undefined || d.startsWith('row');
  };
  /** `t`'s parent's CSS `align-items` (absent in markup = CSS `stretch`). */
  const alignItemsOf = (t: TNode): string => {
    if (t.parent) return t.parent.style.get('align-items') ?? 'stretch';
    const a = objects[parentKeyOf(t)]?.['layoutAlignItems'];
    return a === 'stretch' ? 'stretch' : 'flex-start';
  };
  /** A grid parent's `justify-items`, as `alignItemsOf`. */
  const justifyItemsOf = (t: TNode): string => {
    if (t.parent) return t.parent.style.get('justify-items') ?? 'stretch';
    const j = objects[parentKeyOf(t)]?.['layoutJustifyItems'];
    return j === 'stretch' || j === undefined ? 'stretch' : 'start';
  };
  /** A new layer's sizing on `axis` from its CSS (`inferSizing`) in its parent `pl`. */
  const infer = (t: TNode, axis: 'h' | 'v', pl: 'flex' | 'grid' | null) =>
    inferSizing(t.style, axis, pl, rowOf(t.parent ?? undefined, parentKeyOf(t)), alignItemsOf(t), {
      type: t.type,
      parentJustifyItems: justifyItemsOf(t),
    });
  const tokens = tokenResolver(file, input.tokens, warnings);
  /** Tokens only inactive sets hold that an SVG paint linked (reported once). */
  const notedInactive = new Set<string>();
  /** Paragraphs whose line height is CSS `normal`, measured before the texts. */
  const normalLineHeights: NonNullable<TextMapContext['normalLineHeights']> = [];
  const textCtx = (label: string): TextMapContext => ({
    tokens,
    label,
    errors,
    warnings,
    normalLineHeights,
    ...(input.fontCatalog ? { catalog: input.fontCatalog } : {}),
  });

  // 2. CSS-space diff of existing layers -------------------------------------
  const edits = new Map<Uuid, ShapeEdit>();
  // slots data-tokens links anew: their values are written after the edits
  const dataTokenSlots = new Map<string, Set<string>>();
  const dataTokenSlot = (id: string, slot: string) => {
    const set = dataTokenSlots.get(id) ?? new Set<string>();
    set.add(slot);
    dataTokenSlots.set(id, set);
  };
  // what a data-tokens entry cannot link, as import says it (null: it links)
  let catalog: ReturnType<typeof resolveTokens> | undefined;
  const dataTokenIssue = (
    slot: string,
    name: string,
    s: { type?: unknown; layout?: unknown },
    parentHasLayout: boolean,
  ): string | null => {
    if (!isTokenAttr(slot))
      return `data-tokens "${slot}" is not a token attribute (fill, strokeColor, r1…r4, p1…p4, m1…m4, rowGap, columnGap, width, height, opacity, strokeWidth, typography, fontSize…); "${name}" not linked`;
    catalog ??= resolveTokens(file, { scope: 'all' });
    const token = catalog.get(name);
    if (!token) {
      const near = didYouMeanNames(name, [...catalog.keys()]);
      return `data-tokens: "${name}" is not a token in this file${near}; not linked`;
    }
    const info = TOKEN_TYPE_INFO[token.type as keyof typeof TOKEN_TYPE_INFO];
    if (!info || !(info.all as readonly string[]).includes(slot))
      return `data-tokens: "${name}" is a ${token.type} token and cannot go on ${slot}; not linked`;
    if (!appliableAttrs([slot], s as { type?: string; layout?: unknown }, parentHasLayout).length)
      return `data-tokens: a ${String(s.type)} layer takes no ${slot} token ("${name}" not linked)`;
    return null;
  };
  const edit = (id: Uuid): ShapeEdit => {
    let e = edits.get(id);
    if (!e) edits.set(id, (e = { attrs: {}, tokens: {} }));
    return e;
  };
  let layoutDirty = false;
  /** Layers whose own change can move or resize others (their ancestors re-hug). */
  const touched = new Map<Uuid, Set<'h' | 'v'>>();
  /** `id` may change size on `axes`: its hugging ancestors re-hug on them. */
  const touchAxes = (id: Uuid, axes: ReadonlyArray<'h' | 'v'> = ['h', 'v']) => {
    let s = touched.get(id);
    if (!s) touched.set(id, (s = new Set()));
    for (const a of axes) s.add(a);
  };
  /**
   * Layers whose own CSS transform (rotation / flips, relative to their
   * parent's frame) changed: old and new linear part, as written in markup.
   */
  const turns = new Map<Uuid, { from: Matrix; to: Matrix }>();
  const textJobs: Array<{
    id: Uuid;
    content: Rec;
    growType: string;
    width: number;
    height: number;
    isNew: boolean;
  }> = [];

  /** Path layers whose own <svg> changed: written after the geometry pass. */
  const pathEdits: Array<{ t: TNode; b: TNode }> = [];
  /** Layers whose data-strokes changed: their strokes after the first, set last. */
  const extraStrokes = new Map<Uuid, Rec[]>();
  /** Existing children of grid boards whose grid-row / grid-column / grid-area changed. */
  const gridMoves: TNode[] = [];
  for (const t of newById.values()) {
    if (!t.existing) continue;
    const dirtyBefore: boolean = layoutDirty;
    layoutDirty = false;
    const b = baseById.get(t.key)!;
    const shape = objects[t.key]!;
    const parentT = t.parent ?? undefined;
    const pLayout = finalLayout(parentT, parentKeyOf(t));
    const changed = new Set<string>();
    for (const p of new Set([...t.style.keys(), ...b.style.keys()])) {
      if (!valuesEqual(p, t.style.get(p), b.style.get(p))) changed.add(p);
    }
    if (b.parent?.key !== t.parent?.key) layoutDirty = true;
    const ctx: MapContext = {
      shape,
      type: t.type,
      parentLayout: pLayout,
      keepsPlace: !t.parent || b.style.get('position') === 'relative',
      parentRow: rowOf(parentT, parentKeyOf(t)),
      ownLayout: finalLayout(t),
      size: { ...boxOf(shape), ...(renderer ? { renderer } : {}) },
      label: t.label,
      tokens,
      resolveImageUrl,
      imageMeta: (url: string) => findImageMeta(objects, file, url, resolveImageUrl),
      errors,
      warnings,
    };
    // text-only props on the text element itself belong to the content
    const textElemProps = new Set([
      'display',
      'flex-direction',
      'justify-content',
      'white-space',
      ...INHERITED_TEXT_PROPS,
    ]);
    const mapped = new Set(
      [...changed].filter((p) => !(t.type === 'text' && textElemProps.has(p))),
    );
    if (mapped.size) {
      const r = mapDecls(mapped, t.style, ctx);
      if (r.gridCell) gridMoves.push(t);
      Object.assign(edit(t.key).attrs, r.attrs);
      Object.assign(edit(t.key).tokens, r.tokens);
      // A skipped declaration stays out of the measurement: as before the edit.
      for (const p of r.skipped ?? []) {
        mapped.delete(p);
        const old = b.style.get(p);
        if (old === undefined) t.style.delete(p);
        else t.style.set(p, old);
      }
      if ([...mapped].some(isLayoutAffecting)) layoutDirty = true;
    }
    if (changed.has('transform')) {
      const from = cssLinearTransform(b.style.get('transform'));
      const to = cssLinearTransform(t.style.get('transform'));
      if ('error' in to) errors.push(`${t.label}: ${to.error}`);
      else if ('m' in from && !sameLinear(from.m, to.m))
        turns.set(t.key, { from: from.m, to: to.m });
      layoutDirty = true;
    }
    // data-* attributes
    {
      const was = parseTokenList(b.el.attrs.get(ATTR.tokens));
      const now = parseTokenList(t.el.attrs.get(ATTR.tokens), (w) =>
        warnings.push(`${t.label}: ${w}`),
      );
      for (const k of new Set([...Object.keys(now), ...Object.keys(was)])) {
        const v = now[k];
        if (v === was[k]) continue;
        if (v === undefined) {
          edit(t.key).tokens[k] = null;
          continue;
        }
        const issue = dataTokenIssue(k, v, shape, pLayout !== null);
        if (issue) {
          warnings.push(`${t.label}: ${issue}`);
          continue;
        }
        edit(t.key).tokens[k] = v;
        dataTokenSlot(t.key, k);
      }
    }
    {
      const was = b.el.attrs.get(ATTR.strokes);
      const now = t.el.attrs.get(ATTR.strokes);
      if ((was ?? '').replace(/\s+/g, '') !== (now ?? '').replace(/\s+/g, '')) {
        const stored = ((shape['strokes'] as Rec[] | undefined) ?? []).slice(1);
        const extras = reconcileStrokes(now, was, stored, ctx);
        if (extras) extraStrokes.set(t.key, extras);
      }
    }
    diffDataAttrs(
      t,
      b,
      shape,
      ctx,
      edit,
      errors,
      warnings,
      pLayout,
      rowOf(parentT, parentKeyOf(t)),
      () => (layoutDirty = true),
      changed,
      alignItemsOf(t),
      (id) => objects[id],
    );
    // a copy whose component / variant changed: switched after the edits
    if (isCopyHead(shape)) {
      const sw = copySwitch(t, b, shape, errors);
      if (sw) switches.push(sw);
    }
    // opaque content; a path's own <svg> is edited in place (path-edit.ts)
    if (t.opaque && t.type !== 'text' && !sameOpaqueContent(t.el, b.el)) {
      const norm = (el: MElement) => serializeNodes(el.children).replace(/\s+/g, ' ').trim();
      if (t.type === 'path' && t.el.tag === 'svg' && b.el.tag === 'svg') {
        const problems = checkPathSvg(t.el);
        if (!viewBoxOf(t.el)) problems.push('its <svg> needs a viewBox');
        for (const pr of problems) errors.push(`${t.label}: ${pr}`);
        if (!problems.length) pathEdits.push({ t, b });
      } else if (norm(t.el) !== norm(b.el)) {
        errors.push(
          `${t.label}: editing the inside of an <${t.el.tag}> is not supported in patch mode; delete it and add a new one (without data-id)`,
        );
      }
      for (const a of t.type === 'path' ? ['src'] : ['src', 'viewBox']) {
        if ((t.el.attrs.get(a) ?? '') !== (b.el.attrs.get(a) ?? ''))
          errors.push(`${t.label}: ${a} cannot be edited in patch mode`);
      }
    }
    // texts
    if (t.type === 'text') {
      const job = planTextEdit(t, b, shape, changed, textCtx(t.label), edit, file);
      // a sizing or grow type change: the grow type agrees with the sizing (as import)
      const e = edits.get(t.key)?.attrs;
      if (
        pLayout &&
        e &&
        ['layoutItemHSizing', 'layoutItemVSizing', 'growType'].some((k) => k in e)
      ) {
        const before = String(e['growType'] ?? shape['growType'] ?? 'fixed');
        const item: Rec = {
          layoutItemHSizing: e['layoutItemHSizing'] ?? shape['layoutItemHSizing'] ?? 'fix',
          layoutItemVSizing: e['layoutItemVSizing'] ?? shape['layoutItemVSizing'] ?? 'fix',
        };
        const after = textGrowForSizing(before as 'auto-width', item, {
          fixedHeight: changed.has('height') && parsePx(t.style.get('height')) !== null,
          explicitV:
            t.el.attrs.get(ATTR.sizing) !== b.el.attrs.get(ATTR.sizing) &&
            t.el.attrs.has(ATTR.sizing),
        });
        if (after !== before && t.el.attrs.get(ATTR.grow) !== b.el.attrs.get(ATTR.grow))
          warnings.push(
            `${t.label}: data-grow="${before}" cannot size a fill axis; written as ${after}`,
          );
        for (const [k, v] of [
          ['growType', after],
          ['layoutItemHSizing', item['layoutItemHSizing']],
          ['layoutItemVSizing', item['layoutItemVSizing']],
        ] as const) {
          if (v === (e[k] ?? shape[k] ?? (k === 'growType' ? 'fixed' : 'fix'))) continue;
          if (v === shape[k]) delete e[k];
          else e[k] = v;
        }
        if (job) job.growType = after;
      }
      if (job) {
        textJobs.push({ ...job, id: t.key, isNew: false });
      }
    }
    if (layoutDirty) touchAxes(t.key);
    if (b.parent && b.parent.key !== t.parent?.key) {
      touchAxes(b.parent.key);
      if (t.parent) touchAxes(t.parent.key);
    }
    layoutDirty = layoutDirty || dirtyBefore;
  }

  // A grid whose track count changed: its cells follow, as Penpot's
  // add / remove track (children of cut cells re-placed, warned). A child
  // this patch deletes (prune) or moves out of the grid is not re-placed.
  for (const [id, e] of edits) {
    const cols = e.attrs['layoutGridColumns'] as Rec[] | undefined;
    const rows = e.attrs['layoutGridRows'] as Rec[] | undefined;
    const shape = objects[id];
    if ((!cols && !rows) || shape?.['layout'] !== 'grid') continue;
    const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
    if (
      (!cols || cols.length === len(shape['layoutGridColumns'])) &&
      (!rows || rows.length === len(shape['layoutGridRows']))
    )
      continue;
    const leaves = (c: Uuid) => {
      const t = newById.get(c);
      return t ? t.parent?.key !== id : !!input.prune && baseById.has(c);
    };
    const r = resizeGridTracks(
      { ...shape, shapes: childrenOf(objects, id).filter((c) => !leaves(c)) } as never,
      objects as never,
      { ...(cols ? { columns: cols } : {}), ...(rows ? { rows } : {}) },
      newId,
    );
    e.attrs['layoutGridColumns'] = r.layoutGridColumns;
    e.attrs['layoutGridRows'] = r.layoutGridRows;
    e.attrs['layoutGridCells'] = r.layoutGridCells;
    const label = newById.get(id)?.label ?? `"${String(shape['name'])}"`;
    for (const w of r.warnings) warnings.push(`${label}: ${w}`);
  }

  // 3. structure: deletions, kept, final order ---------------------------------
  const deleted: Uuid[] = [];
  const kept = new Set<Uuid>();
  for (const [id, b] of baseById) {
    if (newById.has(id)) continue;
    if (id === targetId) {
      errors.push('the target layer itself is missing from the markup');
      continue;
    }
    const parentGone = !!b.parent && !newById.has(b.parent.key);
    if (input.prune) deleted.push(id);
    else {
      kept.add(id);
      if (!parentGone)
        warnings.push(`not in markup, kept: ${b.label} (pass prune: true to delete it)`);
    }
  }
  if (input.prune) {
    // Only the topmost deleted layers get a del-obj.
    const del = new Set(deleted);
    deleted.splice(
      0,
      deleted.length,
      ...[...del].filter((id) => !ancestors(objects, id).some((a) => del.has(a))),
    );
  }

  // final Penpot-order children per container
  const finalKids = new Map<Uuid, Uuid[]>();
  const containers: Array<{ id: Uuid; t: TNode | undefined }> = [];
  const visitContainer = (id: Uuid, t: TNode | undefined, kids: TNode[]) => {
    if (t?.opaque) return;
    const reversed = t
      ? finalLayout(t) === 'flex' &&
        !/reverse/.test(String((objects[id]?.['layoutFlexDir'] as string) ?? ''))
      : domIsReversed(objects[id]);
    const dom = kids.map((k) => k.key);
    const wanted = reversed ? [...dom].reverse() : dom;
    const current = t?.existing || !t ? childrenOf(objects, id) : [];
    const keptHere = new Set(current.filter((c) => kept.has(c) || !baseById.has(c)));
    finalKids.set(id, mergeKept(wanted, current, keptHere));
    containers.push({ id, t });
    for (const k of kids)
      if (k.type === 'frame' || k.type === 'group' || (!k.existing && k.children.length))
        visitContainer(k.key, k, k.children);
  };
  if (pageMode) visitContainer(rootId, undefined, newTree);
  else if (newTree[0]) visitContainer(targetId, newTree[0], newTree[0].children);

  const inCopy = (id: Uuid | undefined): boolean => {
    const s = id ? objects[id] : undefined;
    return (
      !!s && (!!s['shapeRef'] || (!!s['componentId'] && !!s['componentRoot'] && !s['mainInstance']))
    );
  };
  for (const t of newById.values()) {
    if (!t.existing && t.parent?.existing && inCopy(t.parent.key)) {
      errors.push(
        `${t.label}: layers cannot be added inside a component copy; edit the main component or detach the copy`,
      );
    }
  }
  for (const id of deleted) {
    const p = objects[id]?.parentId as Uuid | undefined;
    if (inCopy(p) || objects[id]?.['shapeRef']) {
      errors.push(
        `${baseById.get(id)?.label ?? id}: layers of a component copy cannot be deleted (hide them with data-hidden instead)`,
      );
    }
  }
  for (const t of newById.values()) {
    if (t.children.length && !t.opaque && t.type !== 'frame' && t.type !== 'group') {
      errors.push(`${t.label}: a ${t.type} cannot contain layers; use a board (div with children)`);
    }
    if (t.existing && t.parent && t.parent.existing) {
      const was = baseById.get(t.key)!.parent?.key;
      if (was !== t.parent.key) {
        const inCopy = (id: Uuid | undefined) => !!id && !!objects[id]?.['shapeRef'];
        if (inCopy(was) || inCopy(t.parent.key))
          errors.push(`${t.label}: layers cannot be moved into or out of a component copy`);
      }
    }
  }
  // structural changes need a layout pass
  for (const { id } of containers) {
    const cur = childrenOf(objects, id).filter((c) => !deleted.includes(c));
    if (
      !deepEqual(
        cur,
        (finalKids.get(id) ?? []).filter((c) => objects[c]),
      )
    ) {
      layoutDirty = true;
      touchAxes(id);
    }
  }
  if (deleted.length || [...newById.values()].some((t) => !t.existing)) layoutDirty = true;
  for (const id of deleted) {
    const p = objects[id]?.parentId as Uuid | undefined;
    if (p) touchAxes(p);
  }
  for (const t of newById.values())
    if (!t.existing) touchAxes(t.parent ? t.parent.key : parentKeyOf(t));
  const componentChanges = renameComponents(
    file,
    pageId,
    objects,
    edits,
    deleted,
    errors,
    warnings,
    (id) => newById.get(id)?.label ?? id,
  );
  if (errors.length) throw new MarkupError(errors);

  // `position:fixed` would resolve against the measuring viewport: Penpot has
  // no viewport, so in a board without layout it is placed as absolute (as import).
  for (const t of newById.values()) {
    if (t.existing || t.style.get('position') !== 'fixed') continue;
    if (t.parent ? finalLayout(t.parent) : layoutOf(objects[parentKeyOf(t)])) continue;
    t.style.set('position', 'absolute');
    warnings.push(
      `${t.label}: position:fixed in a board without layout: placed as position:absolute in the board (Penpot has no viewport to fix it to)`,
    );
  }

  // 4. new layers: texts first (their size feeds the layout) ------------------
  const newTexts = new Map<Uuid, { content: Rec; growType: string; fillToken?: string }>();
  /** Layout sizing of new texts, as their grow type left it (import's `textGrowForSizing`). */
  const newTextSizing = new Map<Uuid, [Sizing, Sizing]>();
  for (const t of newById.values()) {
    if (t.existing || t.type !== 'text') continue;
    const inherited = inheritedTextDecls(t);
    const paras = readTextParagraphs(t.el, inherited);
    for (const w of droppedRunStyles(t.el)) warnings.push(`${t.label}: ${w}`);
    const authoredGrow = t.el.attrs.get(ATTR.grow) as string | undefined;
    let growType = authoredGrow ?? inferGrow(t.style);
    const pl = t.parent ? finalLayout(t.parent) : layoutOf(objects[parentKeyOf(t)]);
    if (pl && t.style.get('position') !== 'absolute') {
      const explicit = parseSizing(t.el.attrs.get(ATTR.sizing));
      const row = rowOf(t.parent ?? undefined, parentKeyOf(t));
      const item: Rec = {
        layoutItemHSizing: explicit?.[0] ?? infer(t, 'h', pl),
        layoutItemVSizing: explicit?.[1] ?? infer(t, 'v', pl),
      };
      const after = textGrowForSizing(growType as 'auto-width', item, {
        fixedHeight: parsePx(t.style.get('height')) !== null,
        explicitV: !!explicit,
      });
      if (after !== growType && authoredGrow)
        warnings.push(
          `${t.label}: data-grow="${growType}" cannot size a fill axis; written as ${after}`,
        );
      growType = after;
      newTextSizing.set(t.key, [
        item['layoutItemHSizing'] as Sizing,
        item['layoutItemVSizing'] as Sizing,
      ]);
      const ws = t.style.get('white-space');
      if ((ws === 'nowrap' || ws === 'pre') && !authoredGrow && growType !== 'auto-width')
        warnings.push(
          `${t.label}: white-space:${ws} on a ${item['layoutItemHSizing'] === 'fill' ? 'fill' : 'fixed'}-width text: imported as ${growType}, so it wraps if its line outgrows the box`,
        );
    }
    const built = buildNewTextContent(
      paras,
      { growType: growType as 'auto-width', verticalAlign: verticalAlignOf(t.style) },
      textCtx(t.label),
    );
    newTexts.set(t.key, {
      content: built.content,
      growType,
      ...(built.fillToken ? { fillToken: built.fillToken } : {}),
    });
    textJobs.push({
      id: t.key,
      content: built.content,
      growType,
      width: parsePx(t.style.get('width')) ?? 0,
      height: parsePx(t.style.get('height')) ?? 0,
      isNew: true,
    });
  }
  if (errors.length) throw new MarkupError(errors);

  // `line-height: normal` → the line box Chromium gives the paragraph's
  // fonts (the importer's rule), before the texts are measured with it.
  if (normalLineHeights.length) {
    const resolveNormal =
      input.measureNormalLineHeights ??
      (input.penpot
        ? (paras: Rec[]) =>
            measureNormalLineHeights(paras, {
              baseUrl: input.penpot!.baseUrl,
              ...(input.penpot!.token ? { token: input.penpot!.token } : {}),
              ...(input.fontCatalog ? { catalog: input.fontCatalog } : {}),
            })
        : null);
    if (resolveNormal) {
      const res = await resolveNormal(normalLineHeights.map((n) => n.para));
      normalLineHeights.forEach(({ para }, i) => {
        const r = res[i];
        if (!r) return;
        para['lineHeight'] = String(r.lineHeight);
        for (const leaf of (para['children'] as Rec[] | undefined) ?? [])
          if ('lineHeight' in leaf) leaf['lineHeight'] = String(r.lineHeight);
        for (const w of r.warnings) if (!warnings.includes(w)) warnings.push(w);
      });
      // an edit that measured back to the stored content is no edit
      for (const j of textJobs) {
        const e = j.isNew ? undefined : edits.get(j.id);
        if (e?.attrs['content'] && deepEqual(e.attrs['content'], objects[j.id]!['content']))
          delete e.attrs['content'];
      }
    } else if (normalLineHeights.some((n) => n.explicit)) {
      warnings.push(
        'line-height: normal stored as Penpot’s default 1.2: no Penpot instance to measure the font’s normal line height',
      );
    }
  }

  const textMeasurer: TextMeasurer | null =
    input.measureText ??
    (input.penpot
      ? (inputs) =>
          measureTexts(inputs, {
            baseUrl: input.penpot!.baseUrl,
            token: input.penpot!.token,
            ...(input.penpot!.renderer ? { renderer: input.penpot!.renderer } : {}),
            ...(input.fontCatalog ? { catalog: input.fontCatalog } : {}),
          })
      : null);
  const textResults = new Map<Uuid, MeasuredText>();
  /**
   * Texts whose width the layout decides (fill, or hug, in a flex/grid board)
   * and whose height follows the width: measured at their natural (one line
   * per paragraph) width first; the layout pass gives the final width.
   */
  const flexibleText = new Set<Uuid>();
  for (const j of textJobs) {
    const t = newById.get(j.id);
    if (!t || j.growType === 'auto-width') continue;
    const pl = t.parent ? finalLayout(t.parent) : layoutOf(objects[parentKeyOf(t)]);
    const row = rowOf(t.parent ?? undefined, parentKeyOf(t));
    const s =
      newTextSizing.get(t.key) ??
      parseSizing(t.el.attrs.get(ATTR.sizing)) ??
      (t.existing ? null : ([infer(t, 'h', pl), infer(t, 'v', pl)] as const));
    const absolute = t.style.get('position') === 'absolute';
    if (pl && !absolute && s && s[0] !== 'fix') flexibleText.add(j.id);
  }
  if (textJobs.length) {
    if (textMeasurer) {
      const res = await textMeasurer(
        textJobs.map((j) => ({
          content: j.content as never,
          growType: (flexibleText.has(j.id) ? 'auto-width' : j.growType) as 'fixed',
          width: flexibleText.has(j.id) ? undefined : j.width || undefined,
          height: flexibleText.has(j.id) ? undefined : j.height || undefined,
          x: 0,
          y: 0,
        })),
      );
      textJobs.forEach((j, i) => {
        const m = res[i];
        if (!m) return;
        textResults.set(j.id, m);
        for (const w of m.warnings) warnings.push(`text ${shortId(j.id)}: ${w}`);
      });
    } else {
      warnings.push(
        'texts were not re-measured (no Penpot instance given): sizes kept, position-data removed so Penpot lays the text out again',
      );
    }
  }
  /** Size a text takes after the edit (auto grow types). */
  const textSize = (id: Uuid): { width?: number; height?: number } => {
    const m = textResults.get(id);
    const job = textJobs.find((j) => j.id === id);
    if (!m || !job) return {};
    if (flexibleText.has(id)) {
      const fixedH = job.height || (objects[id] ? boxOf(objects[id]!).height : m.height);
      return { width: m.width, height: job.growType === 'fixed' ? fixedH : m.height };
    }
    if (job.growType === 'auto-width') return { width: m.width, height: m.height };
    if (job.growType === 'auto-height') return { height: m.height };
    return {};
  };

  // A text whose box changes moves its neighbours (and re-hugs its boards).
  for (const j of textJobs) {
    if (j.isNew) continue;
    const sz = textSize(j.id);
    const b = boxOf(objects[j.id]!);
    if (flexibleText.has(j.id)) {
      // its width comes from the layout: measure; it only pushes a hugging
      // board when it no longer fits on its lines
      layoutDirty = true;
      if (sz.width !== undefined && sz.width > b.width + 0.5) touchAxes(j.id, ['h']);
      continue;
    }
    const axes: Array<'h' | 'v'> = [];
    if (sz.width !== undefined && Math.abs(sz.width - b.width) > 0.01) axes.push('h');
    if (sz.height !== undefined && Math.abs(sz.height - b.height) > 0.01) axes.push('v');
    if (axes.length) {
      layoutDirty = true;
      touchAxes(j.id, axes);
    }
  }

  // 5. differential measurement -------------------------------------------------
  const deltas = new Map<Uuid, Delta>();
  const newBoxes = new Map<Uuid, Box>();
  const oldBoxes = new Map<Uuid, Box>();
  if (layoutDirty) {
    const measure = input.measure ?? defaultMeasure;
    // Containers that may re-hug, per axis: the touched layers and their
    // ancestors (a size change on one axis only grows hugs on that axis; a
    // wrapping board turns a width change into a height change too).
    const dirty = new Map<Uuid, Set<'h' | 'v'>>();
    const markDirty = () => {
      for (const [k, axes0] of touched) {
        const axes = new Set(axes0);
        const mark = (id: Uuid) => {
          const s = objects[id] ?? undefined;
          const tn = newById.get(id);
          const wraps =
            (tn ? tn.style.get('flex-wrap') === 'wrap' : false) || s?.['layoutWrapType'] === 'wrap';
          if (wraps && axes.has('h')) axes.add('v');
          let d = dirty.get(id);
          if (!d) dirty.set(id, (d = new Set()));
          for (const a of axes) d.add(a);
        };
        for (let t = newById.get(k); t; t = t.parent ?? undefined) mark(t.key);
        if (objects[k]) for (const a of [k, ...ancestors(objects, k)]) mark(a);
      }
    };
    markDirty();
    const sizingOf = (t: TNode): [Sizing, Sizing] => {
      const textSizing = newTextSizing.get(t.key);
      if (textSizing) return textSizing;
      // auto-width texts take their content size on both axes
      if (t.type === 'text' && t.el.attrs.get(ATTR.grow) === 'auto-width') return ['auto', 'auto'];
      const pFlex =
        (t.parent ? finalLayout(t.parent) : layoutOf(objects[parentKeyOf(t)])) === 'flex';
      const s = patchedSizing(
        t,
        baseById.get(t.key),
        pFlex ? (rowOf(t.parent ?? undefined, parentKeyOf(t)) ? 0 : 1) : undefined,
      );
      if (s) return s;
      if (t.existing) return ['fix', 'fix'];
      const pl = t.parent ? finalLayout(t.parent) : layoutOf(objects[parentKeyOf(t)]);
      return [infer(t, 'h', pl), infer(t, 'v', pl)];
    };
    /** New layout boards with no children yet that hug on some axis. */
    const emptyHugs = new Set<Uuid>();
    /** Content size of edited / new texts in the new document. */
    const textOverride = new Map<Uuid, { width: number; height: number }>();
    for (const j of textJobs) {
      const sz = textSize(j.id);
      const b = objects[j.id] ? boxOf(objects[j.id]!) : undefined;
      const w = sz.width ?? b?.width;
      const h = sz.height ?? b?.height;
      if (w !== undefined && h !== undefined) textOverride.set(j.id, { width: w, height: h });
    }
    /** Size a leaf layer has (its "content"), per document. */
    const leafSize = (t: TNode, side: 'old' | 'new'): { width: number; height: number } | null => {
      if (side === 'new' && textOverride.has(t.key)) return textOverride.get(t.key)!;
      if (t.existing) {
        const b = boxOf(objects[t.key]!);
        return { width: b.width, height: b.height };
      }
      return null;
    };
    const toMeasure = (
      t: TNode,
      side: 'old' | 'new',
      kidsOf: (t: TNode) => TNode[],
    ): MeasureNode => {
      const style = layoutOnly(t.style);
      if (t.el.attrs.has(ATTR.hidden)) style.set('display', 'none');
      const [h, v] = sizingOf(t);
      const own = t.type === 'frame' ? layoutFromDecls(t.style) : null;
      const stored = t.existing ? boxOf(objects[t.key]!) : null;
      if (own) {
        // A hugging board re-hugs only where something inside changed; elsewhere
        // (and always in the old document) it keeps the size Penpot stored, so
        // the old document reproduces the stored layout.
        const rehug = (axis: 'h' | 'v') =>
          side === 'new' && (!t.existing || !!dirty.get(t.key)?.has(axis));
        if (h === 'auto')
          style.set('width', rehug('h') || !stored ? 'max-content' : fmtPx(stored.width));
        if (v === 'auto')
          style.set('height', rehug('v') || !stored ? 'max-content' : fmtPx(stored.height));
        if (!t.existing && kidsOf(t).length === 0) {
          // Nothing to hug yet (Penpot keeps an empty layout board's size):
          // at least 1px on a hugging axis, so it is created and measurable.
          if (h === 'auto' && !style.has('min-width')) style.set('min-width', '1px');
          if (v === 'auto' && !style.has('min-height')) style.set('min-height', '1px');
          if ((h === 'auto' || v === 'auto') && side === 'new') emptyHugs.add(t.key);
        }
      }
      const parentFlex = t.parent ? finalLayout(t.parent) === 'flex' : false;
      if (parentFlex && t.parent) {
        // Penpot never shrinks fixed or hugging children: only `fill` ones share space.
        const row = rowOf(t.parent);
        const main = row ? h : v;
        if (main !== 'fill') style.set('flex-shrink', '0');
        const cross = row ? v : h;
        if (cross === 'fill') {
          style.delete(row ? 'height' : 'width');
          if (!style.has('align-self')) style.set('align-self', 'stretch');
        }
      }
      let html: string | undefined;
      if (
        t.type === 'text' ||
        t.opaque ||
        (!own && t.children.length === 0 && t.type !== 'group')
      ) {
        const leaf = leafSize(t, side);
        if (leaf) {
          // An authored px length is the size (the converter writes the stored
          // one, so an edit shows here); lengths the layout decides (hug,
          // fit-content, grow types) take the content size.
          // Only a length the patch changed is an edit: the converter's box for
          // some leaves (a zero-width line's svg, …) is not the stored size, and
          // re-sending it unchanged must not resize the layer.
          const authored = (dim: 'width' | 'height') => {
            const d = style.get(dim);
            if (d === undefined) return null;
            const before = t.existing ? baseById.get(t.key)?.style.get(dim) : undefined;
            if (before !== undefined && valuesEqual(dim, d, before)) return null;
            return parsePx(d);
          };
          // A text's grow type makes its content decide some axes.
          const grow = t.type === 'text' ? t.el.attrs.get(ATTR.grow) : undefined;
          const fromContent = (axis: 'h' | 'v') =>
            grow === 'auto-width' || (grow === 'auto-height' && axis === 'v');
          const size = {
            width: (!fromContent('h') && side === 'new' && authored('width')) || leaf.width,
            height: (!fromContent('v') && side === 'new' && authored('height')) || leaf.height,
          };
          // The leaf's content size (text runs are not mounted): what hugging
          // parents and indefinite % sizes resolve against.
          html = `<div style="width:${fmtPx(size.width)};height:${fmtPx(size.height)};flex:none"></div>`;
          if (h !== 'fill') style.set('width', fmtPx(size.width));
          if (v !== 'fill') style.set('height', fmtPx(size.height));
          // the placeholder is no min-content: a `fill` layer shrinks as its
          // CSS says (a flex:1 rect with no content goes down to 0, or its min)
          if (h === 'fill' && !style.has('min-width')) style.set('min-width', '0');
          if (v === 'fill' && !style.has('min-height')) style.set('min-height', '0');
          if (t.type === 'text') {
            style.set('min-width', '0');
            style.set('min-height', '0');
          }
        } else if (side === 'new' && t.type === 'text' && !t.existing) {
          // no text measurer: Chromium sizes the new text from its runs (approximate)
          html = serializeNodes(t.el.children);
          for (const [k, val] of parseStyle(t.el.attrs.get('style')))
            if (INHERITED_TEXT_PROPS.has(k) || k === 'white-space') style.set(k, val);
          for (const [k, val] of inheritedTextDecls(t)) if (!style.has(k)) style.set(k, val);
          // Laid out with the line height it is stored with.
          const firstPara = (
            newTexts.get(t.key)?.content as { children?: { children?: Rec[] }[] } | undefined
          )?.children?.[0]?.children?.[0];
          if (
            firstPara?.['lineHeight'] !== undefined &&
            (style.get('line-height') ?? 'normal') === 'normal'
          )
            style.set('line-height', String(firstPara['lineHeight']));
        }
      }
      if (!t.existing && t.type === 'image') {
        if (!style.has('width')) style.set('width', `${t.el.attrs.get('width') ?? 100}px`);
        if (!style.has('height')) style.set('height', `${t.el.attrs.get('height') ?? 100}px`);
      }
      if (!t.existing && t.type === 'svg') {
        if (!style.has('width') && t.el.attrs.get('width'))
          style.set('width', `${parseFloat(t.el.attrs.get('width')!)}px`);
        if (!style.has('height') && t.el.attrs.get('height'))
          style.set('height', `${parseFloat(t.el.attrs.get('height')!)}px`);
      }
      return {
        key: t.key,
        style,
        children: kidsOf(t).map((k) => toMeasure(k, side, kidsOf)),
        ...(html ? { html } : {}),
      };
    };
    const oldDoc = baseTree.map((t) => toMeasure(t, 'old', (x) => x.children));
    // New document: final order (DOM order), kept layers spliced in from the baseline.
    const newKids = (t: TNode): TNode[] => {
      const list = finalKids.get(t.key);
      if (!list) return t.children;
      const reversed =
        finalLayout(t) === 'flex' &&
        !/reverse/.test(String(objects[t.key]?.['layoutFlexDir'] ?? ''));
      const dom = reversed ? [...list].reverse() : list;
      return dom.map((id) => newById.get(id) ?? baseById.get(id)).filter((x): x is TNode => !!x);
    };
    const topNew = pageMode
      ? (() => {
          const list = finalKids.get(rootId) ?? [];
          return list
            .map((id) => newById.get(id) ?? baseById.get(id))
            .filter((x): x is TNode => !!x);
        })()
      : newTree;
    const newDocOf = () =>
      topNew.map((t) =>
        toMeasure(t, 'new', (x) => (newById.get(x.key) === x ? newKids(x) : x.children)),
      );
    const [o, first] = await Promise.all([
      measureBoxes(oldDoc, measure),
      measureBoxes(newDocOf(), measure),
    ]);
    let n = first;
    // Texts whose width the layout decided: lay them out at that width (their
    // height may change, e.g. a line wraps) and measure again if it did.
    if (flexibleText.size && textMeasurer) {
      const jobs = textJobs.filter((j) => flexibleText.has(j.id) && n.boxes.has(j.id));
      const widths = jobs.map((j) => {
        const nb = n.boxes.get(j.id)!;
        const ob = o.boxes.get(j.id);
        const st = objects[j.id] ? boxOf(objects[j.id]!) : undefined;
        return ob && st ? st.width + (nb.width - ob.width) : nb.width;
      });
      const res = await textMeasurer(
        jobs.map((j, i) => ({
          content: j.content as never,
          growType: j.growType as 'fixed',
          width: widths[i],
          height: j.growType === 'fixed' ? textOverride.get(j.id)?.height : undefined,
          x: 0,
          y: 0,
        })),
      );
      let again = false;
      jobs.forEach((j, i) => {
        const m = res[i];
        if (!m) return;
        textResults.set(j.id, m);
        const prev = textOverride.get(j.id);
        const height = j.growType === 'auto-height' ? m.height : (prev?.height ?? m.height);
        if (!prev || Math.abs(prev.height - height) > 0.5) again = true;
        const st = objects[j.id] ? boxOf(objects[j.id]!) : undefined;
        if (st && Math.abs(st.height - height) > 0.5 && !touched.get(j.id)?.has('v')) {
          touchAxes(j.id, ['v']);
          again = true;
        }
        textOverride.set(j.id, { width: n.boxes.get(j.id)!.width, height });
      });
      if (again) {
        markDirty();
        n = await measureBoxes(newDocOf(), measure);
      }
    }
    for (const w of n.warnings) warnings.push(`measure: ${w}`);
    for (const [k, b] of o.boxes) oldBoxes.set(k as Uuid, b);
    for (const [k, b] of n.boxes) newBoxes.set(k as Uuid, b);
    for (const k of emptyHugs) {
      const b = newBoxes.get(k);
      if (b)
        warnings.push(
          `${newById.get(k)!.label}: empty layout board, nothing to hug yet: created ${snap(b.width)}×${snap(b.height)}; it grows with the children you add (give it a width/height to reserve space)`,
        );
    }
    for (const [k, nb] of newBoxes) {
      const ob = oldBoxes.get(k);
      if (!ob) continue;
      deltas.set(k, {
        dx: snap(nb.x - ob.x),
        dy: snap(nb.y - ob.y),
        dw: snap(nb.width - ob.width),
        dh: snap(nb.height - ob.height),
      });
    }
  }

  // 6. geometry of existing layers ------------------------------------------------
  const geomEdits = new Map<Uuid, Rec>();
  const pageBoxNew = new Map<Uuid, Box>();
  const svgRendered = (id: Uuid) => baseById.get(id)?.el.tag === 'svg';
  const deletedSet = new Set<Uuid>();
  for (const d of deleted) {
    deletedSet.add(d);
    // descendants still in the markup were moved out before the delete
    for (const x of descendants(objects, d)) if (!newById.has(x)) deletedSet.add(x);
  }
  const scope = pageMode
    ? descendants(objects, rootId)
    : [targetId, ...descendants(objects, targetId)];
  // Deltas are measured without transforms. Inside a rotated / flipped board
  // (children are written in its unrotated frame) a layer moves in that
  // board's frame: its corner follows the board's corner plus the board's
  // transform applied to its move relative to the board, and it grows along
  // the board's axes. A transformed layer outside such a board grows along
  // its own axes from its corner, as Penpot resizes it.
  const inScope = new Set(scope);
  const corners = new Map<Uuid, { x: number; y: number }>();
  const measured = new Map(deltas);
  const docMove = (id: Uuid) => measured.get(id) ?? { dx: 0, dy: 0, dw: 0, dh: 0 };
  const frameOf = (id: Uuid): Matrix | null => {
    const pid = objects[id]?.parentId as Uuid | undefined;
    if (!pid || pid === rootId || !inScope.has(pid) || !objects[pid]) return null;
    const F = linearOf(objects[pid]!['transform']);
    return isIdentityLinear(F, 1e-9) ? null : F;
  };
  const cornerShift = (id: Uuid): { x: number; y: number } => {
    const memo = corners.get(id);
    if (memo) return memo;
    const d = docMove(id);
    const F = frameOf(id);
    let out = { x: d.dx, y: d.dy };
    if (F) {
      const pid = objects[id]!.parentId as Uuid;
      const pd = docMove(pid);
      const pc = cornerShift(pid);
      const rel = mapVector(F, d.dx - pd.dx, d.dy - pd.dy);
      out = { x: pc.x + rel.x, y: pc.y + rel.y };
    }
    corners.set(id, out);
    return out;
  };
  for (const [id, d] of measured) {
    if (!objects[id]) continue;
    const F = frameOf(id);
    const own = linearOf(objects[id]!['transform']);
    if (!F && isIdentityLinear(own, 1e-9)) continue;
    const corner = cornerShift(id);
    const grow = mapVector(F ?? own, d.dw / 2, d.dh / 2);
    // deltaPatch moves the centre by (dx + dw/2, dy + dh/2)
    deltas.set(id, {
      ...d,
      dx: corner.x + grow.x - d.dw / 2,
      dy: corner.y + grow.y - d.dh / 2,
    });
  }
  // parents first (scope is depth-first from the root)
  const inherited = new Map<Uuid, ReturnType<typeof translationMap> | null>();
  for (const id of scope) {
    if (deletedSet.has(id)) continue;
    const shape = objects[id]!;
    const d = deltas.get(id);
    const cur = boxOf(shape);
    if (d) {
      pageBoxNew.set(id, {
        x: cur.x + d.dx,
        y: cur.y + d.dy,
        width: cur.width + d.dw,
        height: cur.height + d.dh,
      });
      const groupLike = shape.type === 'group' || shape.type === 'bool';
      if (!groupLike) {
        const p = deltaPatch(shape, d);
        if (p) geomEdits.set(id, p);
      }
      const passOn = isZeroDelta(d)
        ? null
        : groupLike && svgRendered(id)
          ? boxMap(cur, pageBoxNew.get(id)!)
          : groupLike
            ? null
            : translationMap(d.dx, d.dy);
      inherited.set(id, passOn);
      continue;
    }
    pageBoxNew.set(id, cur);
    // unmeasured: follow the nearest changed ancestor
    let m: ReturnType<typeof translationMap> | null = null;
    for (const a of ancestors(objects, id)) {
      if (inherited.has(a)) {
        m = inherited.get(a) ?? null;
        break;
      }
    }
    inherited.set(id, m);
    if (m && shape.type !== 'group' && shape.type !== 'bool') {
      const p = matrixPatch(shape, m);
      if (p) geomEdits.set(id, p);
    }
  }
  if (!pageMode) {
    // the target's own parent never moves
  }

  // paths edited in place: the svg's viewBox lands on the layer's box as it
  // moved / resized; the new drawing replaces the geometry pass's.
  for (const { t, b } of pathEdits) {
    const id = t.key;
    if (deletedSet.has(id)) continue;
    const turned = (a: Uuid) =>
      a !== rootId && !isIdentityLinear(linearOf(objects[a]?.['transform']), 1e-9);
    const underTurn = ancestors(objects, id).some(turned);
    const vb = viewBoxOf(b.el)!;
    const d = measured.get(id) ?? { dx: 0, dy: 0, dw: 0, dh: 0 };
    const r = planPathEdit({
      shape: objects[id]!,
      el: t.el,
      base: b.el,
      target: { x: vb.x + d.dx, y: vb.y + d.dy, width: vb.width + d.dw, height: vb.height + d.dh },
      label: t.label,
      resolveVar: (n) => tokens.paint(n),
    });
    if (r.error) {
      errors.push(r.error);
      continue;
    }
    // Under a rotated / flipped ancestor the markup's drawing is not in the
    // stored frame: colour, opacity and width edits are written; a new
    // drawing (or a gradient, placed by it) is refused.
    const gradientOf = (list: unknown, k: string) =>
      ((list as Rec[] | undefined)?.[0] as Rec | undefined)?.[k];
    const newGradient = (attr: 'fills' | 'strokes', k: string) =>
      attr in r.attrs &&
      gradientOf(r.attrs[attr], k) !== undefined &&
      !deepEqual(gradientOf(r.attrs[attr], k), gradientOf(objects[id]![attr], k));
    if (
      underTurn &&
      (r.geometry ||
        !isZeroDelta(d) ||
        newGradient('fills', 'fillColorGradient') ||
        newGradient('strokes', 'strokeColorGradient'))
    ) {
      errors.push(
        `${t.label}: editing a path's geometry or gradient inside a rotated or flipped layer is not supported (its solid fill and stroke can be edited); delete it and add a new <svg> (without data-id)`,
      );
      continue;
    }
    warnings.push(...r.warnings);
    if (r.geometry) {
      geomEdits.delete(id);
      const sr = r.attrs['selrect'] as Box;
      pageBoxNew.set(id, { x: sr.x, y: sr.y, width: sr.width, height: sr.height });
    }
    Object.assign(edit(id).attrs, r.attrs);
    const applied = (objects[id]!['appliedTokens'] as Record<string, string> | undefined) ?? {};
    for (const slot of r.unbind) {
      // a token the markup itself rebinds (data-tokens) wins
      if (!applied[slot] || edit(id).tokens[slot] !== undefined) continue;
      edit(id).tokens[slot] = null;
      warnings.push(`${t.label}: ${slot} changed, token "${applied[slot]}" unbound`);
    }
    for (const [slot, css] of Object.entries(r.bind)) {
      const name = tokens.known(css);
      if (!name || applied[slot] === name || edit(id).tokens[slot] !== undefined) continue;
      edit(id).tokens[slot] = name;
      const inactive = tokens.inactiveValue(css);
      if (inactive !== undefined && !notedInactive.has(name)) {
        notedInactive.add(name);
        warnings.push(`${t.label}: ${inactiveSvgPaintNote(name, inactive)}`);
      }
    }
  }

  // data-strokes: the strokes after the first, after the CSS / path edits of the first
  for (const [id, extras] of extraStrokes) {
    const stored = (objects[id]!['strokes'] as Rec[] | undefined) ?? [];
    const current = (edit(id).attrs['strokes'] as Rec[] | undefined) ?? stored;
    const head = current.slice(0, Math.max(0, current.length - Math.max(0, stored.length - 1)));
    edit(id).attrs['strokes'] = [...head, ...extras];
  }

  // turns: a new rotation / flip of a layer turns it and its whole subtree
  // around its centre (Penpot stores world transforms: children carry it).
  for (const id of scope) {
    const turn = turns.get(id);
    if (!turn || deletedSet.has(id) || !objects[id]) continue;
    const current = (x: Uuid): Rec => ({ ...objects[x]!, ...geomEdits.get(x) });
    const self = current(id);
    const pid = self['parentId'] as Uuid | undefined;
    // the frame the markup's transform is relative to: the parent's (new) world transform
    const F =
      pid && pid !== rootId && objects[pid] ? linearOf(current(pid)['transform']) : linearOf(null);
    // new world = F · (the markup's matrix, snapped to its rotation and flips)
    const to = rotationFlipMatrix(
      rotationOf(turn.to).rotation,
      rotationOf(turn.to).flipX,
      rotationOf(turn.to).flipY,
    );
    const D = multiply(F, to, invertLinear(linearOf(self['transform'])));
    const sr = self['selrect'] as Box | undefined;
    const b = sr ?? boxOf(self as ShapeRec);
    const m = aroundPoint(D, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    for (const x of [id, ...descendants(objects, id)]) {
      if (deletedSet.has(x) || !objects[x]) continue;
      const p = affinePatch(objects[x]!, geomEdits.get(x), m);
      if (p) geomEdits.set(x, p);
      else geomEdits.delete(x);
      const nb = (p?.['selrect'] as Box | undefined) ?? undefined;
      if (nb) pageBoxNew.set(x, { x: nb.x, y: nb.y, width: nb.width, height: nb.height });
    }
  }

  // texts: content edits / position-data
  // A text the layout resized (stretched, wider board) re-flows: lay it out
  // again at its new box (its stored size stays what the layout gave it).
  const reflowed = new Map<Uuid, MeasuredText>();
  if (textMeasurer) {
    const ids = scope.filter((id) => {
      const s = objects[id]!;
      const g = geomEdits.get(id);
      return (
        s.type === 'text' &&
        !deletedSet.has(id) &&
        !textResults.has(id) &&
        !edits.get(id)?.attrs['content'] &&
        !!s['content'] &&
        !!g &&
        (g['width'] !== undefined || g['height'] !== undefined)
      );
    });
    if (ids.length) {
      const res = await textMeasurer(
        ids.map((id) => {
          const g = geomEdits.get(id)!;
          const b = boxOf(objects[id]!);
          return {
            content: objects[id]!['content'] as never,
            growType: 'fixed' as const,
            width: (g['width'] as number | undefined) ?? b.width,
            height: (g['height'] as number | undefined) ?? b.height,
            x: 0,
            y: 0,
          };
        }),
      );
      ids.forEach((id, i) => res[i] && reflowed.set(id, res[i]!));
    }
  }
  for (const id of scope) {
    const shape = objects[id]!;
    if (shape.type !== 'text' || deletedSet.has(id)) continue;
    const g = geomEdits.get(id);
    const e = edits.get(id);
    const content = e?.attrs['content'];
    const m = textResults.get(id);
    const finalX = (g?.['x'] as number | undefined) ?? boxOf(shape).x;
    const finalY = (g?.['y'] as number | undefined) ?? boxOf(shape).y;
    if (content !== undefined) {
      if (m) edit(id).attrs['positionData'] = translatePositionData(m.positionData, finalX, finalY);
      else if (shape['positionData']) edit(id).attrs['positionData'] = null;
    } else if (reflowed.has(id)) {
      edit(id).attrs['positionData'] = translatePositionData(
        reflowed.get(id)!.positionData,
        finalX,
        finalY,
      );
    } else if (g && shape['positionData']) {
      const b = boxOf(shape);
      edit(id).attrs['positionData'] = translatePositionData(
        shape['positionData'],
        finalX - b.x,
        finalY - b.y,
      );
    }
  }

  // 7. new layers: shape objects ----------------------------------------------
  const newShapes = new Map<Uuid, Rec[]>(); // key → [root shape, ...extra (svg children)]
  const pageBoxOf = (key: Uuid): Box | undefined => pageBoxNew.get(key);
  const orderNew = [...newById.values()].filter((t) => !t.existing);
  /** New children of existing grid boards, in document order, and their cell. */
  const gridAdds: Array<{ gridId: Uuid; key: Uuid; at: GridCellPlace | undefined }> = [];
  /** A grid child's placement as CSS reads it (invalid lines dropped): a new one's before its style loses it. */
  const gridLines = new Map<Uuid, GridCellPlace | undefined>();
  const placeOf = (t: TNode, grid: Rec) =>
    gridLines.has(t.key)
      ? gridLines.get(t.key)
      : gridPlaceOf(t.style, grid, () => {}, t.el.attrs.get('style'));
  for (const t of orderNew) {
    const pk = parentKeyOf(t);
    const parentBox =
      pageBoxOf(pk) ?? (objects[pk] ? boxOf(objects[pk]!) : { x: 0, y: 0, width: 0, height: 0 });
    const nb = newBoxes.get(t.key);
    const npb = t.parent
      ? newBoxes.get(t.parent.key)
      : pageMode
        ? { x: 0, y: 0, width: 0, height: 0 }
        : newBoxes.get(pk);
    if (!nb || !npb) {
      errors.push(
        `${t.label}: could not be measured (zero size, or inside a hidden layer?) — give it a width and height`,
      );
      continue;
    }
    const origin = pageMode && !t.parent ? { x: 0, y: 0 } : parentBox;
    const box: Box = {
      x: snap(origin.x + nb.x - npb.x),
      y: snap(origin.y + nb.y - npb.y),
      width: snap(nb.width),
      height: snap(nb.height),
    };
    pageBoxNew.set(t.key, box);
    const parentT = t.parent ?? undefined;
    const pLayout = finalLayout(parentT, pk);
    if (pLayout === 'grid') {
      if (!objects[pk] || objects[pk]!['layout'] !== 'grid') {
        errors.push(
          `${t.label}: adding layers to a grid board the same patch creates or turns into a grid is not supported; create the grid with write_markup import`,
        );
        continue;
      }
      // the next free cell, or the one its grid-row / grid-column / grid-area name
      const at = gridPlaceOf(
        t.style,
        objects[pk],
        (m) => warnings.push(`${t.label}: ${m}`),
        t.el.attrs.get('style'),
      );
      gridAdds.push({ gridId: pk, key: t.key, at });
      gridLines.set(t.key, at);
      for (const k of [...t.style.keys()]) if (/^grid-(row|column|area)/.test(k)) t.style.delete(k);
    }
    // A board without layout has no flow in Penpot: a static element is
    // placed where the CSS flow put it (measured in the new document, as
    // import does), and stays there.
    if (!pLayout) {
      const pos = t.style.get('position');
      // its margins are in that place already
      if (pos !== 'absolute' && pos !== 'fixed')
        for (const k of [...t.style.keys()]) if (/^margin/.test(k)) t.style.delete(k);
    }
    const frameId = frameIdOf(pk, objects, newById);
    const own = cssLinearTransform(t.style.get('transform'));
    if ('error' in own) {
      errors.push(`${t.label}: ${own.error}`);
      continue;
    }
    if (
      (objects[pk] && pk !== rootId && !isIdentityLinear(linearOf(objects[pk]!['transform']))) ||
      turns.has(pk)
    ) {
      errors.push(
        `${t.label}: adding a layer inside a rotated or flipped board is not supported in patch mode yet; add it before rotating the board, or with import`,
      );
      continue;
    }
    const { rotation } = rotationOf(own.m);
    // Same rules as import: data-name, text content (Penpot: up to 280
    // characters), id, aria-label, first class; else Penpot's default name.
    const textName =
      t.type === 'text'
        ? readTextParagraphs(t.el)
            .map((p) => p.leaves.map((l) => l.text).join(''))
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 280) || undefined
        : undefined;
    const name =
      t.el.attrs.get(ATTR.name) ??
      textName ??
      (t.el.attrs.get('id')?.trim() || undefined) ??
      (t.el.attrs.get('aria-label')?.trim() || undefined) ??
      (t.el.attrs.get('class')?.trim().split(/\s+/)[0] || undefined);
    if (t.type === 'svg') {
      const shapes = svgShapes({
        el: t.el,
        box,
        matrix: isIdentityLinear(own.m)
          ? null
          : aroundPoint(own.m, { x: box.x + box.width / 2, y: box.y + box.height / 2 }),
        id: t.key,
        name,
        parentId: pk,
        frameId,
        style: t.style,
        warnings,
        tokens,
        noted: notedInactive,
        ...(renderer ? { renderer } : {}),
      });
      if (pLayout === 'flex' && shapes[0])
        Object.assign(
          shapes[0],
          layoutItemAttrs(t, pLayout, rowOf(parentT, pk), alignItemsOf(t), justifyItemsOf(t)),
        );
      // a bare path in a layout takes the svg's box, as on import
      if (pLayout && shapes[0] && shapes[0]['type'] !== 'frame')
        keepSvgBox(shapes[0] as Parameters<typeof keepSvgBox>[0], box, (w) =>
          warnings.push(`svg "${name ?? 'svg'}": ${w}`),
        );
      newShapes.set(t.key, shapes);
      continue;
    }
    const shape = baseShape(t.type, t.key, name, box, rotation);
    shape['parentId'] = pk;
    shape['frameId'] = frameId;
    const ctx: MapContext = {
      shape: undefined,
      type: t.type,
      parentLayout: pLayout,
      parentRow: rowOf(parentT, pk),
      ownLayout: finalLayout(t),
      size: { ...box, ...(renderer ? { renderer } : {}) },
      label: t.label,
      tokens,
      resolveImageUrl,
      imageMeta: (url: string) => findImageMeta(objects, file, url, resolveImageUrl),
      errors,
      warnings,
    };
    const textElemProps = new Set([
      'display',
      'flex-direction',
      'justify-content',
      'white-space',
      ...INHERITED_TEXT_PROPS,
      'text-decoration',
    ]);
    const props = new Set(
      [...t.style.keys()].filter((p) => !(t.type === 'text' && textElemProps.has(p))),
    );
    // `position:absolute` only means "placed by left/top" outside a layout.
    const r = mapDecls(props, t.style, ctx);
    for (const p of r.skipped ?? []) t.style.delete(p);
    Object.assign(shape, r.attrs);
    const applied: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.tokens)) if (v) applied[k] = v;
    for (const [k, v] of Object.entries(
      parseTokenList(t.el.attrs.get(ATTR.tokens), (w) => warnings.push(`${t.label}: ${w}`)),
    )) {
      const issue = dataTokenIssue(k, v, shape, pLayout !== null);
      if (issue) {
        warnings.push(`${t.label}: ${issue}`);
        continue;
      }
      applied[k] = v;
      dataTokenSlot(t.key, k);
    }
    if (t.type === 'frame' && finalLayout(t) === 'flex' && !shape['layoutFlexDir'])
      shape['layoutFlexDir'] = 'row';
    if (t.el.attrs.has(ATTR.strokes)) {
      const extras = reconcileStrokes(t.el.attrs.get(ATTR.strokes), undefined, [], ctx);
      if (extras)
        shape['strokes'] = [...((shape['strokes'] as Rec[] | undefined) ?? []), ...extras];
    }
    if (t.el.attrs.has(ATTR.hidden)) shape['hidden'] = true;
    if (t.el.attrs.has(ATTR.locked)) shape['blocked'] = true;
    if (pLayout) {
      Object.assign(
        shape,
        layoutItemAttrs(
          t,
          pLayout,
          rowOf(parentT, pk),
          alignItemsOf(t),
          justifyItemsOf(t),
          newTextSizing.get(t.key),
        ),
      );
      if (t.type !== 'text' && !parseSizing(t.el.attrs.get(ATTR.sizing)))
        relativeMinMax(shape, t.style, {
          grid: pLayout === 'grid',
          row: rowOf(parentT, pk),
          parentContent: contentBoxOf(npb, parentT, objects[pk], (v) => resolveVars(v, ctx)),
          label: t.label,
          warnings,
          resolve: (v) => resolveVars(v, ctx),
        });
    }
    for (const a of READ_ONLY_ATTRS) {
      if (t.el.attrs.has(a))
        errors.push(
          a === ATTR.main || a === ATTR.variants
            ? `${t.label}: ${a} on a new element: patch does not declare components; send it with write_markup mode "import" (target = the board to add it to; a variant set's id adds variants to that set), or use the components tool`
            : `${t.label}: ${a} on a new element needs data-component (the component to copy)`,
        );
    }
    if (t.type === 'text') {
      const nt = newTexts.get(t.key)!;
      const m = textResults.get(t.key);
      shape['growType'] = nt.growType;
      shape['content'] = nt.content;
      if (nt.fillToken) applied['fill'] = nt.fillToken;
      if (m) shape['positionData'] = translatePositionData(m.positionData, box.x, box.y);
      const typo = t.el.attrs.get(ATTR.typography);
      if (typo) {
        const found = findTypography(file, typo);
        if (!found) errors.push(`${t.label}: ${typographyNotFound(file, typo)}`);
        else shape['content'] = applyTypography(shape['content'] as Rec, found, file.id);
      }
    }
    if (t.type === 'image') {
      const src = t.el.attrs.get('src') ?? '';
      const meta = findImageMeta(objects, file, src, resolveImageUrl);
      if (!meta) {
        errors.push(
          `${t.label}: image "${src.slice(0, 80)}" is not in this file; upload it first (upload_media) and use the returned URL`,
        );
        continue;
      }
      shape['metadata'] = meta;
    }
    if (Object.keys(applied).length) shape['appliedTokens'] = applied;
    newShapes.set(t.key, [shape]);
  }
  // existing children to the cells they now name, as edit reorder {cell}:
  // the moves of one patch apply together (a swap, a layer taking the cell
  // another one leaves), so every moved child's cell is freed first, then
  // each is placed (a cell it cannot take: the next free one, warned)
  const moving = gridMoves.filter(
    (t) =>
      objects[parentKeyOf(t)]?.['layout'] === 'grid' &&
      objects[t.key]?.['layoutItemAbsolute'] !== true,
  );
  for (const gridId of new Set(moving.map((t) => parentKeyOf(t)))) {
    const keys = new Set<string>(moving.filter((t) => parentKeyOf(t) === gridId).map((t) => t.key));
    const e = edit(gridId);
    const cells = (e.attrs['layoutGridCells'] ??
      objects[gridId]!['layoutGridCells'] ??
      {}) as Record<string, Rec>;
    e.attrs['layoutGridCells'] = Object.fromEntries(
      Object.entries(cells).map(([k, c]) => [
        k,
        { ...c, shapes: ((c['shapes'] as string[] | undefined) ?? []).filter((s) => !keys.has(s)) },
      ]),
    );
  }
  // the cells each move names, the most precise first (an area or a row and
  // a column, then a row or a column, then a span alone), so a vaguer move
  // does not take the cell a precise one names
  const placements = moving.map((t) => {
    const gridId = parentKeyOf(t);
    const grid = { ...objects[gridId]!, ...edit(gridId).attrs } as Rec;
    const at = gridPlaceOf(
      t.style,
      grid,
      (m) => warnings.push(`${t.label}: ${m}`),
      t.el.attrs.get('style'),
    );
    const rank = !at
      ? 3
      : at.area !== undefined || (at.row !== undefined && at.column !== undefined)
        ? 0
        : at.row !== undefined || at.column !== undefined
          ? 1
          : 2;
    return { t, gridId, at, rank };
  });
  placements.sort((a, b) => a.rank - b.rank);
  // rows a placement adds (Penpot adds a track for a layer with no free
  // cell): said as the import says it, with the layers that need them
  const rowsAdded = new Map<Uuid, { before: number; after: number; by: string[] }>();
  const noteRows = (gridId: Uuid, grid: Rec, attrs: Rec, label: string) => {
    const n = (v: unknown) => ((v as unknown[] | undefined) ?? []).length;
    const now = n(grid['layoutGridRows']);
    const next = attrs['layoutGridRows'] === undefined ? now : n(attrs['layoutGridRows']);
    if (next <= now) return;
    const r = rowsAdded.get(gridId) ?? { before: now, after: now, by: [] };
    r.after = next;
    r.by.push(label);
    rowsAdded.set(gridId, r);
  };
  for (const { t, gridId, at } of placements) {
    const e = edit(gridId);
    const grid = { ...objects[gridId]!, ...e.attrs } as Rec;
    try {
      const r = placeInGrid(grid as never, t.key, newId, at);
      noteRows(gridId, grid, r.attrs, t.label);
      Object.assign(e.attrs, r.attrs);
      if (r.note) warnings.push(`${t.label}: ${r.note}`);
    } catch (err) {
      errors.push(`${t.label}: ${(err as Error).message}`);
    }
  }
  // CSS auto-placement of the new children without a full cell (no lines,
  // a span, a row or a column alone): where the browser puts them in the
  // patched markup (sparse, in the grid's flow), computed per grid on the
  // cells as they stand after the moves
  const autoCells = new Map<Uuid, GridCellPlace>();
  for (const gridId of new Set(gridAdds.map((g) => g.gridId))) {
    const sibs = newById.get(gridAdds.find((g) => g.gridId === gridId)!.key)!.parent?.children;
    if (!sibs) continue;
    const grid = { ...objects[gridId]!, ...edit(gridId).attrs } as Rec;
    for (const [key, at] of cssAutoPlaced(grid, sibs, (t) => placeOf(t, grid)))
      if (gridAdds.some((g) => g.key === key && !fullCell(g.at))) autoCells.set(key, at);
  }
  for (const g of gridAdds) {
    if (!newShapes.has(g.key) || newShapes.get(g.key)![0]!['layoutItemAbsolute'] === true) continue;
    const e = edit(g.gridId);
    const grid = { ...objects[g.gridId]!, ...e.attrs } as Rec;
    const t = newById.get(g.key)!;
    // without a cell: where CSS auto-placement puts it, else the free cell
    // its place in the markup gives (after the cell of the sibling before it)
    const at = autoCells.get(g.key) ?? g.at;
    const prefer = at ? undefined : domOrderCell(grid, t);
    try {
      const r = placeInGrid(grid as never, g.key, newId, at, prefer);
      noteRows(g.gridId, grid, r.attrs, t.label);
      Object.assign(e.attrs, r.attrs);
      if (r.note) warnings.push(`${t.label}: ${r.note}`);
    } catch (err) {
      errors.push(`${t.label}: ${(err as Error).message}`);
    }
  }
  for (const [gridId, r] of rowsAdded) {
    const rows = (k: number) => `${k} row${k === 1 ? '' : 's'}`;
    const by =
      r.by.length > 5
        ? `${r.by.slice(0, 5).join(', ')} and ${r.by.length - 5} more`
        : r.by.join(', ');
    const label = newById.get(gridId)?.label ?? `"${String(objects[gridId]?.['name'])}"`;
    warnings.push(
      `${label}: grid-template-rows has ${rows(r.before)}, the items need ${r.after}: ${rows(r.after - r.before)} (auto) added after them (${by})`,
    );
  }
  if (errors.length) throw new MarkupError(errors);

  // a negative cross margin on a layer the patch leaves `fill`, new or edited
  const stretchAligned = new Set<Uuid>();
  for (const t of newById.values()) {
    const pk = parentKeyOf(t);
    if (finalLayout(t.parent ?? undefined, pk) !== 'flex') continue;
    const e = edits.get(t.key)?.attrs;
    const layer = t.existing
      ? e && ['layoutItemMargin', 'layoutItemHSizing', 'layoutItemVSizing'].some((k) => k in e)
        ? { ...objects[t.key], ...e }
        : null
      : newShapes.get(t.key)?.[0];
    const note = layer && negativeMarginNote(layer, rowOf(t.parent ?? undefined, pk));
    if (note) warnings.push(`${t.label}: ${note}`);
    // Penpot's CLJS layout ignores a cross-start margin and hugs a fill item's
    // cross size as 0.01 under `stretch`: `start` draws the same without that
    // (html-to-penpot layout/stretch-align.ts; new boards got it when built)
    const board = objects[pk] ? ({ ...objects[pk], ...edits.get(pk)?.attrs } as Rec) : null;
    if (
      layer &&
      board &&
      (board['layoutAlignItems'] ?? 'stretch') === 'stretch' &&
      stretchAlignQuirk(board, layer as Rec) &&
      !stretchAligned.has(pk)
    ) {
      stretchAligned.add(pk);
      edit(pk).attrs['layoutAlignItems'] = 'start';
      warnings.push(
        `"${String(board['name'])}": align-items stored as flex-start (draws the same): under stretch Penpot's SVG-renderer layout drops ${t.label}'s cross-start margin or its size in the hug`,
      );
    }
  }

  // flex:1 siblings held by a min / max (the import's rule, html-to-penpot
  // layout/fill-shares.ts): Penpot shares `fill` items from their min size,
  // CSS from their flex-basis. On every flex board this patch changes the
  // layout of, the browser's sizes (the new document) are compared with
  // Penpot's sharing of the patched attributes: the items it held at their
  // min / max are stored fixed at that size, what still differs is warned.
  if (newBoxes.size) {
    const sizingAttr = { h: 'layoutItemHSizing', v: 'layoutItemVSizing' } as const;
    const layerRec = (t: TNode): Rec | undefined =>
      t.existing
        ? ({ ...objects[t.key], ...edits.get(t.key)?.attrs } as Rec)
        : newShapes.get(t.key)?.[0];
    for (const bt of newById.values()) {
      if (finalLayout(bt) !== 'flex') continue;
      const kids = bt.children;
      if (
        bt.existing &&
        !touched.has(bt.key) &&
        !kids.some((k) => !k.existing || touched.has(k.key))
      )
        continue;
      const board = layerRec(bt);
      const bb = newBoxes.get(bt.key);
      if (!board || !bb) continue;
      const items: Array<{ t: TNode; rec: Rec; before: Rec }> = [];
      for (const k of kids) {
        const rec = layerRec(k);
        const kb = newBoxes.get(k.key);
        if (!rec || !kb) continue;
        items.push({
          t: k,
          before: rec,
          rec: { ...rec, x: kb.x, y: kb.y, width: kb.width, height: kb.height },
        });
      }
      const pad = (board['layoutPadding'] as Partial<Record<string, number>> | undefined) ?? {};
      resolveBoardFillShares(
        { ...board, width: bb.width, height: bb.height },
        items.map((i) => i.rec),
        {
          contentSize: (_b, axis) =>
            axis === 'h'
              ? bb.width - (pad['p2'] ?? 0) - (pad['p4'] ?? 0)
              : bb.height - (pad['p1'] ?? 0) - (pad['p3'] ?? 0),
          // a data-sizing the patch writes is the author's
          explicit: (r) => {
            const t = items.find((i) => i.rec === r)?.t;
            const own = t?.el.attrs.get(ATTR.sizing);
            if (!t || own === undefined) return false;
            return !t.existing || baseById.get(t.key)?.el.attrs.get(ATTR.sizing) !== own;
          },
          warn: (_b, m) => warnings.push(`${bt.label}: ${m}`),
        },
      );
      for (const { t, rec, before } of items)
        for (const [axis, key] of Object.entries(sizingAttr) as Array<['h' | 'v', string]>) {
          if (rec[key] === before[key]) continue;
          if (!t.existing) {
            before[key] = rec[key];
            continue;
          }
          edit(t.key).attrs[key] = rec[key];
          // fixed at the browser's size, also where the stored layout differed
          const shape = objects[t.key]!;
          if (shape.type === 'group' || shape.type === 'bool') continue;
          const d = deltas.get(t.key) ?? { dx: 0, dy: 0, dw: 0, dh: 0 };
          const cur = boxOf(shape);
          const miss =
            axis === 'h'
              ? (rec['width'] as number) - (cur.width + d.dw)
              : (rec['height'] as number) - (cur.height + d.dh);
          if (Math.abs(miss) <= 0.01) continue;
          const nd = axis === 'h' ? { ...d, dw: d.dw + miss } : { ...d, dh: d.dh + miss };
          deltas.set(t.key, nd);
          const p = deltaPatch(shape, nd);
          if (p) geomEdits.set(t.key, { ...geomEdits.get(t.key), ...p });
        }
    }
  }

  // 8. assemble ----------------------------------------------------------------
  const changes: Change[] = [];
  const touchedAttrs = new Map<Uuid, Set<string>>();
  const touch = (id: Uuid, ...attrs: string[]) => {
    let s = touchedAttrs.get(id);
    if (!s) touchedAttrs.set(id, (s = new Set()));
    for (const a of attrs) s.add(a);
  };
  const lists = new Map<Uuid, Uuid[]>();
  const listOf = (id: Uuid): Uuid[] => {
    let l = lists.get(id);
    if (!l) lists.set(id, (l = objects[id] ? childrenOf(objects, id) : []));
    return l;
  };
  const isNewKey = (id: Uuid) => !objects[id];
  const currentParent = new Map<Uuid, Uuid>();
  for (const { id } of containers) {
    const target = finalKids.get(id) ?? [];
    const { ops, list } = orderOps(id, listOf(id), target, isNewKey, (moved) => {
      const from = currentParent.get(moved) ?? (objects[moved]?.parentId as Uuid);
      lists.set(
        from,
        listOf(from).filter((x) => x !== moved),
      );
    });
    lists.set(id, list);
    for (const op of ops) emitStruct(op);
  }
  function emitStruct(op: StructOp): void {
    if (op.kind === 'add') {
      const shapes = newShapes.get(op.id);
      if (!shapes) return;
      const [root, ...rest] = shapes;
      changes.push(addObj(root!, pageId, op.parentId, op.index));
      for (const s of rest) changes.push(addObj(s, pageId, s['parentId'] as Uuid, undefined));
      touch(op.parentId, 'shapes');
      return;
    }
    changes.push({
      type: 'mov-objects',
      pageId,
      parentId: op.parentId,
      shapes: op.ids,
      index: op.index,
    } as Change);
    touch(op.parentId, 'shapes');
    for (const id of op.ids) {
      touch(id, 'parentId', 'frameId');
      const from = objects[id]?.parentId as Uuid | undefined;
      if (from) touch(from, 'shapes');
      currentParent.set(id, op.parentId);
    }
  }

  // mod-obj per existing shape
  const ids = new Set<Uuid>([...edits.keys(), ...geomEdits.keys()]);
  for (const id of scope) {
    if (!ids.has(id) || deletedSet.has(id)) continue;
    const shape = objects[id]!;
    const attrs: Rec = { ...geomEdits.get(id), ...edits.get(id)?.attrs };
    const tok = edits.get(id)?.tokens ?? {};
    const curTokens = (shape['appliedTokens'] as Record<string, string> | undefined) ?? {};
    const nextTokens: Record<string, string> = { ...curTokens };
    for (const [k, v] of Object.entries(tok)) {
      if (v === null) delete nextTokens[k];
      else nextTokens[k] = v;
    }
    if (!deepEqual(nextTokens, curTokens)) attrs['appliedTokens'] = nextTokens;
    const ops: Array<{ type: 'set'; attr: string; val: unknown }> = [];
    for (const [attr, val] of Object.entries(attrs)) {
      if (deepEqual(val, shape[attr])) continue;
      ops.push({ type: 'set', attr, val });
      touch(id, attr);
    }
    if (ops.length) changes.push({ type: 'mod-obj', pageId, id, operations: ops } as Change);
  }
  changes.push(...componentChanges);

  // data-tokens is Penpot's apply-token: the linked token's value is written
  // too (not only the link), so the layer shows what it says it uses
  if (dataTokenSlots.size) {
    const pb = new PlanBuilder(file);
    pb.emit(...changes);
    const n = pb.changes.length;
    propagateInto(pb, {
      pageIds: [pageId],
      shapeIds: new Set(dataTokenSlots.keys()),
      attrs: dataTokenSlots,
      ...(input.fontCatalog ? { catalog: input.fontCatalog } : {}),
    });
    for (const c of pb.changes.slice(n)) {
      changes.push(c);
      const cc = c as unknown as { id?: Uuid; operations?: Array<{ attr?: string }> };
      if (cc.id && objects[cc.id])
        for (const o of cc.operations ?? []) if (o.attr) touch(cc.id, o.attr);
    }
    warnings.push(...pb.warnings);
  }

  // what a delete takes with it, as `edit delete` (Penpot `generate-delete-shapes`):
  // interactions leading to a deleted board, flows starting at one, its guides
  const pagePreconditionAttrs: string[] = [];
  if (deletedSet.size) {
    const cleanup = deleteCleanupOf(file.data.pagesIndex[pageId], deletedSet);
    for (const x of cleanup.interactions) {
      changes.push({
        type: 'mod-obj',
        pageId,
        id: x.id,
        operations: [{ type: 'set', attr: 'interactions', val: x.interactions }],
      } as Change);
      touch(x.id, 'interactions');
    }
    const page = deleteCleanupPageChanges(
      pageId,
      cleanup,
      (id) => `"${String(objects[id]?.name ?? id)}" ${shortId(id)}`,
    );
    changes.push(...page.changes);
    warnings.push(...page.warnings);
    if (cleanup.flows.length) pagePreconditionAttrs.push('flows');
    if (cleanup.guides.length) pagePreconditionAttrs.push('guides');
  }
  for (const id of deleted) {
    changes.push({ type: 'del-obj', pageId, id } as Change);
    touch(id, '*');
    const p = objects[id]?.parentId as Uuid | undefined;
    if (p) touch(p, 'shapes');
  }

  // groups / bools whose children changed recompute their box
  const regs = new Set<Uuid>();
  const markUp = (id: Uuid) => {
    for (const a of [id, ...ancestors(objects, id)]) {
      const s = objects[a];
      if (s && (s.type === 'group' || s.type === 'bool') && !deletedSet.has(a)) regs.add(a);
    }
  };
  for (const c of changes) {
    const cc = c as unknown as Rec;
    if (c.type === 'del-obj') markUp(cc['id'] as Uuid);
    if (c.type === 'mod-obj') {
      const geom = (cc['operations'] as Array<{ attr?: string }>).some((o) =>
        ['x', 'y', 'width', 'height', 'selrect', 'points', 'transform', 'hidden'].includes(
          String(o.attr),
        ),
      );
      if (geom) markUp(cc['id'] as Uuid);
      // a bool's operation, a group's mask: their own geometry follows
      if (
        (cc['operations'] as Array<{ attr?: string }>).some((o) =>
          ['boolType', 'maskedGroup'].includes(String(o.attr)),
        )
      )
        markUp(cc['id'] as Uuid);
    }
    if (c.type === 'add-obj' || c.type === 'mov-objects') markUp(cc['parentId'] as Uuid);
    if (c.type === 'mov-objects')
      for (const id of cc['shapes'] as Uuid[]) markUp((objects[id]?.parentId as Uuid) ?? id);
  }
  for (const t of newById.values()) if (!t.existing && t.type === 'group') regs.add(t.key);
  for (const shapes of newShapes.values())
    for (const s of shapes) if (s['type'] === 'group') regs.add(s['id'] as Uuid);
  if (regs.size && changes.length)
    changes.push({ type: 'reg-objects', pageId, shapes: [...regs] } as Change);

  // 9. preconditions, inverse, diff ------------------------------------------
  const preconditions: Precondition[] = [];
  for (const [id, attrs] of touchedAttrs) {
    if (!objects[id]) continue;
    preconditions.push(...capturePreconditions(file, pageId, [id], [...attrs]));
  }
  if (pagePreconditionAttrs.length)
    preconditions.push(
      captureEntityPrecondition(file, 'page', pageId, pageId, pagePreconditionAttrs),
    );
  for (const c of componentChanges)
    preconditions.push(
      captureEntityPrecondition(file, 'component', '' as Uuid, (c as unknown as Rec)['id'] as Uuid),
    );
  const sim = simulate(file, changes);
  for (const h of sim.hazards) warnings.push(`hazard: ${h}`);
  for (const s of sim.structure) warnings.push(`structure: ${s}`);
  const rootIds = [
    ...new Set([
      pageMode ? rootId : targetId,
      ...orderNew.filter((t) => !t.parent).map((t) => t.key),
    ]),
  ];
  const plan: WritePlan = {
    changes,
    inverse: sim.inverse,
    preconditions,
    diff: diffOf(file, sim.post, changes),
    warnings,
    rootIds: rootIds.filter((id) => id !== rootId || pageMode) as Uuid[],
    atomic: true,
  };
  if (!specs.length && !switches.length) return plan;
  const withCopies = await planInstanceSlots({
    file,
    pageId,
    ...(input.libraries ? { libraries: input.libraries } : {}),
    base: plan,
    slots: new Map(specs.map((s) => [s.key, s])),
    switches,
    tokens,
    ...(input.fontCatalog ? { catalog: input.fontCatalog } : {}),
    serialize: sopts,
  });
  if (withCopies.errors.length) throw new MarkupError(withCopies.errors);
  const { errors: _e, ...out } = withCopies;
  void _e;
  return out;
}

function addObj(shape: Rec, pageId: Uuid, parentId: Uuid, index: number | undefined): Change {
  const obj = { ...shape, parentId };
  return {
    type: 'add-obj',
    id: shape['id'] as Uuid,
    pageId,
    parentId,
    frameId: shape['frameId'] as Uuid,
    obj,
    ...(index !== undefined ? { index } : {}),
  } as unknown as Change;
}

function frameIdOf(parentKey: Uuid, objects: Objects, newById: Map<Uuid, TNode>): Uuid {
  const p = objects[parentKey];
  if (p) return p.type === 'frame' ? p.id : ((p.frameId as Uuid | undefined) ?? parentKey);
  const t = newById.get(parentKey);
  if (t?.type === 'frame') return parentKey;
  if (t?.parent) return frameIdOf(t.parent.key, objects, newById);
  return parentKey;
}

function inferGrow(style: DeclMap): 'auto-width' | 'auto-height' | 'fixed' {
  const w = parsePx(style.get('width'));
  const h = parsePx(style.get('height'));
  if (style.get('white-space') === 'nowrap' || w === null) return 'auto-width';
  if (h === null) return 'auto-height';
  return 'fixed';
}

function inheritedTextDecls(t: TNode): DeclMap {
  const chain: TNode[] = [];
  for (let p = t.parent; p; p = p.parent) chain.unshift(p);
  const out: DeclMap = new Map();
  for (const p of chain)
    for (const [k, v] of p.style) if (INHERITED_TEXT_PROPS.has(k)) out.set(k, v);
  return out;
}

/**
 * `data-sizing` as the patch means it. A hugging axis (`auto`) left as read
 * whose px `width` / `height` the patch changed is `fix`: the editor turns a
 * hugging board it resizes to fixed (on a copy too, a touched override), and
 * the length written is the size asked for. Texts keep their grow types.
 */
function patchedSizing(
  t: TNode,
  b: TNode | undefined,
  /** The parent's flex main axis (0 = width, 1 = height), in a flex parent. */
  main?: 0 | 1,
): [Sizing, Sizing] | null {
  const s = parseSizing(t.el.attrs.get(ATTR.sizing));
  if (!s || !b || b === t || t.type === 'text') return s;
  if (t.el.attrs.get(ATTR.sizing) !== b.el.attrs.get(ATTR.sizing)) return s;
  const out: [Sizing, Sizing] = [s[0], s[1]];
  (['width', 'height'] as const).forEach((dim, i) => {
    const d = t.style.get(dim);
    if (out[i] !== 'auto' || d === undefined || parsePx(d) === null) return;
    const before = b.style.get(dim);
    if (before === undefined || !valuesEqual(dim, d, before)) out[i] = 'fix';
  });
  // a px flex-basis given on the main axis sizes it, as a width does (not when it grows)
  if (main !== undefined && out[main] === 'auto' && flexGrowOf(t.style) <= 0) {
    const basis = fixedFlexBasis(t.style);
    if (basis !== undefined && basis !== fixedFlexBasis(b.style)) out[main] = 'fix';
  }
  return out;
}

function layoutItemAttrs(
  t: TNode,
  pLayout: 'flex' | 'grid',
  parentRow: boolean,
  parentAlign: string,
  parentJustifyItems: string,
  /** The sizing already decided (a new text's, after its grow type). */
  decided?: readonly [Sizing, Sizing],
): Rec {
  const item = { type: t.type, parentJustifyItems };
  const s = decided ??
    parseSizing(t.el.attrs.get(ATTR.sizing)) ?? [
      inferSizing(t.style, 'h', pLayout, parentRow, parentAlign, item),
      inferSizing(t.style, 'v', pLayout, parentRow, parentAlign, item),
    ];
  return { layoutItemHSizing: s[0], layoutItemVSizing: s[1] };
}

function findTypography(file: ReplicaFile, name: string): Rec | undefined {
  const all = Object.values(file.data.typographies ?? {});
  return findTypographyIn(all, name) as unknown as Rec | undefined;
}

/** `typography "X" not found in this file; did you mean "Heading / H1"?` */
function typographyNotFound(file: ReplicaFile, name: string): string {
  const names = Object.values(file.data.typographies ?? {}).map((t) => {
    const r = t as unknown as { name: string; path?: string | null };
    return [r.path, r.name].filter(Boolean).join(' / ');
  });
  return `typography "${name}" not found in this file${didYouMeanNames(name, names)}`;
}

function findImageMeta(
  objects: Objects,
  file: ReplicaFile,
  src: string,
  url: (id: string) => string,
): Rec | undefined {
  for (const s of Object.values(objects)) {
    const meta = s['metadata'] as Rec | undefined;
    if (s.type === 'image' && meta && url(String(meta['id'])) === src) return structuredClone(meta);
  }
  for (const m of Object.values(file.data.media ?? {}) as unknown as Rec[]) {
    if (url(String(m['id'])) === src)
      return { id: m['id'], width: m['width'], height: m['height'], mtype: m['mtype'] };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// data-* attributes and texts of existing layers
// ---------------------------------------------------------------------------

/** Copy root, top or nested (what the markup prints `data-component` on, besides mains). */
function isCopyHead(shape: ShapeRec | undefined): boolean {
  return !!shape?.['componentId'] && !shape['mainInstance'];
}

/**
 * `data-component` / `data-variant` changed on a copy: a swap or a variant
 * switch, which replaces the copy's layers, so nothing inside it may change
 * in the same patch.
 */
function copySwitch(t: TNode, b: TNode, shape: ShapeRec, errors: string[]): CopySwitch | null {
  const comp = t.el.attrs.get(ATTR.component);
  const variant = t.el.attrs.get(ATTR.variant);
  const oldComp = b.el.attrs.get(ATTR.component);
  const oldVariant = b.el.attrs.get(ATTR.variant);
  const compChanged = comp !== oldComp;
  if (!compChanged && variant === oldVariant) return null;
  if (comp === undefined) {
    errors.push(
      `${t.label}: data-component removed; detach the copy with the components tool (detach)`,
    );
    return null;
  }
  if (!compChanged && variant === undefined) {
    errors.push(`${t.label}: data-variant removed; write the variant to switch to`);
    return null;
  }
  // whitespace between tags is indentation (the read is indented, the baseline not always)
  const norm = (el: MElement) =>
    serializeNodes(el.children).replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim();
  if (norm(t.el) !== norm(b.el)) {
    errors.push(
      `${t.label}: its ${compChanged ? 'component' : 'variant'} changes and so do layers inside it; switching replaces them: change data-${compChanged ? 'component' : 'variant'} alone, then re-read and edit`,
    );
    return null;
  }
  void shape;
  return {
    id: t.key,
    label: t.el.attrs.get(ATTR.name) ?? t.key,
    ...(compChanged ? { component: comp } : {}),
    ...(variant !== undefined ? { variant } : {}),
    ...(oldVariant !== undefined ? { oldVariant } : {}),
  };
}

function hasTextInside(shape: ShapeRec, lookup: (id: Uuid) => ShapeRec | undefined): boolean {
  return ((shape['shapes'] as Uuid[] | undefined) ?? []).some((k) => {
    const kid = lookup(k);
    return !!kid && (kid.type === 'text' || hasTextInside(kid, lookup));
  });
}

/**
 * A changed `data-name` renames as the editor does (`layerRename`): a main's
 * component follows (Penpot refuses a main named otherwise), a variant
 * set's name goes to its mains and components, a variant main alone is
 * refused. Sets first: a variant main given the set's new name is that
 * rename, not its own. Returns the `mod-component` changes; layer names
 * land in `edits`.
 */
function renameComponents(
  file: ReplicaFile,
  pageId: Uuid,
  objects: Record<string, ShapeRec>,
  edits: Map<Uuid, ShapeEdit>,
  deleted: readonly Uuid[],
  errors: string[],
  warnings: string[],
  label: (id: Uuid) => string,
): Change[] {
  const renamed = [...edits]
    .filter(
      ([id, e]) => typeof e.attrs['name'] === 'string' && objects[id] && !deleted.includes(id),
    )
    .map(([id, e]) => ({ id, name: e.attrs['name'] as string }))
    .sort(
      (a, b) =>
        Number(!!objects[b.id]!['isVariantContainer']) -
        Number(!!objects[a.id]!['isVariantContainer']),
    );
  const bySet = new Map<Uuid, string>();
  const out: Change[] = [];
  for (const { id, name } of renamed) {
    const set = bySet.get(id);
    if (set !== undefined) {
      if (normalizePathName(name) !== set)
        errors.push(`${label(id)}: a variant takes its set's name "${set}"`);
      continue;
    }
    try {
      const r = layerRename(file, pageId, id, name);
      // a variant keeping its name (another spelling of it): nothing to write
      if (!r.names.length) delete edits.get(id)!.attrs['name'];
      for (const n of r.names) {
        if (n.id !== id) bySet.set(n.id, n.name);
        const e = edits.get(n.id) ?? { attrs: {}, tokens: {} };
        e.attrs['name'] = n.name;
        edits.set(n.id, e);
      }
      out.push(...(r.components as unknown as Change[]));
      for (const note of r.notes) warnings.push(`${label(id)}: ${note}`);
    } catch (err) {
      if (!(err instanceof ComponentError)) throw err;
      errors.push(`${label(id)}: ${err.message}`);
    }
  }
  return out;
}

function diffDataAttrs(
  t: TNode,
  b: TNode,
  shape: ShapeRec,
  ctx: MapContext,
  edit: (id: Uuid) => ShapeEdit,
  errors: string[],
  warnings: string[],
  pLayout: 'flex' | 'grid' | null,
  parentRow: boolean,
  dirty: () => void,
  changedProps: Set<string>,
  parentAlign: string,
  lookup: (id: Uuid) => ShapeRec | undefined,
): void {
  const get = (n: TNode, a: string) => n.el.attrs.get(a);
  const name = get(t, ATTR.name);
  if (name !== get(b, ATTR.name)) {
    if (name === undefined)
      warnings.push(`${t.label}: data-name removed; the layer keeps its name`);
    else edit(t.key).attrs['name'] = name;
  }
  if (t.el.attrs.has(ATTR.hidden) !== b.el.attrs.has(ATTR.hidden)) {
    edit(t.key).attrs['hidden'] = t.el.attrs.has(ATTR.hidden);
    dirty();
  }
  if (t.el.attrs.has(ATTR.locked) !== b.el.attrs.has(ATTR.locked)) {
    edit(t.key).attrs['blocked'] = t.el.attrs.has(ATTR.locked);
  }
  // a boolean's operation (its content follows through reg-objects)
  const boolType = get(t, ATTR.bool);
  if (boolType !== get(b, ATTR.bool)) {
    if (shape.type !== 'bool')
      errors.push(
        `${t.label}: data-bool is a boolean's operation; make a boolean with edit {op:"boolean"}`,
      );
    else if (!BOOL_TYPES.includes(boolType as never))
      errors.push(`${t.label}: data-bool must be one of ${BOOL_TYPES.join(', ')}`);
    else {
      edit(t.key).attrs['boolType'] = boolType;
      if (hasTextInside(shape, lookup))
        warnings.push(
          `${t.label}: holds a text: the stored path is computed from the text's box (the WASM editor still draws its letters)`,
        );
    }
  }
  // mask / unmask a group (its box: the mask's, or all its children again)
  if (t.el.attrs.has(ATTR.mask) !== b.el.attrs.has(ATTR.mask)) {
    const kids = (shape['shapes'] as Uuid[] | undefined) ?? [];
    const mask = kids[0] ? lookup(kids[0]) : undefined;
    if (shape.type !== 'group')
      errors.push(`${t.label}: data-mask is for groups (edit {op:"mask"} groups shapes first)`);
    else if (!t.el.attrs.has(ATTR.mask)) edit(t.key).attrs['maskedGroup'] = null;
    else if (!mask) errors.push(`${t.label}: an empty group has no mask`);
    else {
      // as the editor's mask-group: the mask's geometry, children scale
      Object.assign(edit(t.key).attrs, {
        maskedGroup: true,
        selrect: structuredClone(mask['selrect']),
        points: structuredClone(mask['points']),
        transform: structuredClone(mask['transform']),
        transformInverse: structuredClone(mask['transformInverse']),
      });
      for (const k of kids) {
        const kid = lookup(k);
        if (kid && kid['constraintsH'] !== 'scale') edit(k).attrs['constraintsH'] = 'scale';
        if (kid && kid['constraintsV'] !== 'scale') edit(k).attrs['constraintsV'] = 'scale';
      }
    }
    dirty();
  }
  const copyHead = isCopyHead(shape);
  for (const a of READ_ONLY_ATTRS) {
    // a copy's component / variant: swap / switch (planned with the copies)
    if (copyHead && (a === ATTR.component || a === ATTR.variant)) continue;
    if (get(t, a) !== get(b, a)) {
      errors.push(
        `${t.label}: ${a} is read-only here (only a copy's data-component / data-variant can change; rename mains, sets and variant values with the components tool)`,
      );
    }
  }
  // sizing
  const ns = get(t, ATTR.sizing);
  const os = get(b, ATTR.sizing);
  if (ns !== os) {
    const s = parseSizing(ns ?? 'fix fix');
    if (!s) errors.push(`${t.label}: data-sizing "${ns}" must be "<h> <v>" with fix|fill|auto`);
    else {
      if (s.includes('fill') && !pLayout)
        errors.push(`${t.label}: fill sizing needs a flex/grid parent`);
      if (s.includes('auto') && !(pLayout || layoutFromDecls(t.style)) && t.type !== 'text') {
        errors.push(`${t.label}: auto sizing (hug) needs a flex/grid board`);
      }
      const cur = [shape['layoutItemHSizing'] ?? 'fix', shape['layoutItemVSizing'] ?? 'fix'];
      if (s[0] !== cur[0]) edit(t.key).attrs['layoutItemHSizing'] = s[0];
      if (s[1] !== cur[1]) edit(t.key).attrs['layoutItemVSizing'] = s[1];
      dirty();
    }
  } else {
    // a hugging board given a px width / height: fixed at it (as resizing it in the editor)
    const want = patchedSizing(t, b, pLayout === 'flex' ? (parentRow ? 0 : 1) : undefined);
    (['layoutItemHSizing', 'layoutItemVSizing'] as const).forEach((attr, i) => {
      if (want?.[i] !== 'fix' || shape[attr] !== 'auto') return;
      edit(t.key).attrs[attr] = 'fix';
      dirty();
    });
  }
  if (
    ns === os &&
    pLayout === 'flex' &&
    ['flex', 'flex-grow', 'width', 'height'].some((p) => changedProps.has(p))
  ) {
    const cur: [string, string] = [
      String(shape['layoutItemHSizing'] ?? 'fix'),
      String(shape['layoutItemVSizing'] ?? 'fix'),
    ];
    (['h', 'v'] as const).forEach((axis, i) => {
      const inferred = inferSizing(t.style, axis, pLayout, parentRow, parentAlign);
      const attr = axis === 'h' ? 'layoutItemHSizing' : 'layoutItemVSizing';
      const dimChanged = changedProps.has(axis === 'h' ? 'width' : 'height');
      if (inferred === 'fill' && cur[i] !== 'fill') edit(t.key).attrs[attr] = 'fill';
      else if (inferred === 'fix' && cur[i] === 'auto' && dimChanged && t.type !== 'text')
        edit(t.key).attrs[attr] = 'fix';
      else if (inferred !== 'fill' && cur[i] === 'fill' && inferred === 'fix') {
        const dim = axis === 'h' ? 'width' : 'height';
        if (changedProps.has(dim) || changedProps.has('flex') || changedProps.has('flex-grow'))
          edit(t.key).attrs[attr] = 'fix';
      }
    });
  }
  // applied tokens shown in data-tokens: linked key by key by the caller
  void ctx;
}

function planTextEdit(
  t: TNode,
  b: TNode,
  shape: ShapeRec,
  changed: Set<string>,
  ctx: TextMapContext,
  edit: (id: Uuid) => ShapeEdit,
  file: ReplicaFile,
): { content: Rec; growType: string; width: number; height: number } | null {
  const newPars: TextParaM[] = readTextParagraphs(t.el);
  const basePars: TextParaM[] = readTextParagraphs(b.el);
  let content = shape['content'] as Rec | undefined;
  let contentChanged = false;
  // A paragraph queued for `line-height: normal` holds a placeholder until
  // it is measured: keep the edit (dropped later if it measures as stored).
  const queuedBefore = ctx.normalLineHeights?.length ?? 0;
  // what the read-back never prints: only an edit can bring it
  const before = new Set(droppedRunStyles(b.el));
  for (const w of droppedRunStyles(t.el))
    if (!before.has(w)) ctx.warnings.push(`${ctx.label}: ${w}`);
  if (!textsEqual(newPars, basePars)) {
    const r = editTextContent(content ?? {}, basePars, newPars, ctx);
    content = r.content;
    contentChanged = true;
    if (r.fillToken !== undefined) edit(t.key).tokens['fill'] = r.fillToken;
  }
  // vertical align (display:flex; justify-content on the text element)
  if (['display', 'justify-content', 'flex-direction'].some((p) => changed.has(p))) {
    const va = verticalAlignOf(t.style);
    if (content && (content['verticalAlign'] ?? 'top') !== va) {
      content = { ...content, verticalAlign: va };
      contentChanged = true;
    }
  }
  // typography
  const nt = t.el.attrs.get(ATTR.typography);
  if (nt !== b.el.attrs.get(ATTR.typography) && content) {
    if (nt === undefined) content = removeTypography(content);
    else {
      const typo = findTypography(file, nt);
      if (!typo) ctx.errors.push(`${t.label}: ${typographyNotFound(file, nt)}`);
      else content = applyTypography(content, typo, file.id);
    }
    contentChanged = true;
  }
  // grow type
  let growType = String(shape['growType'] ?? 'fixed');
  const ng = t.el.attrs.get(ATTR.grow);
  const og = b.el.attrs.get(ATTR.grow);
  let growChanged = false;
  if (ng !== og) {
    const g = ng ?? 'fixed';
    if (!['auto-width', 'auto-height', 'fixed'].includes(g))
      ctx.errors.push(`${t.label}: data-grow "${g}" must be auto-width, auto-height or fixed`);
    else {
      growType = g;
      growChanged = true;
    }
  } else if (changed.has('white-space')) {
    const nowrap = t.style.get('white-space') === 'nowrap';
    if (nowrap && growType !== 'auto-width') {
      growType = 'auto-width';
      growChanged = true;
    } else if (!nowrap && growType === 'auto-width') {
      growType = 'auto-height';
      growChanged = true;
    }
  }
  if (growChanged) edit(t.key).attrs['growType'] = growType;
  const queued = (ctx.normalLineHeights?.length ?? 0) > queuedBefore;
  if (contentChanged && content && (queued || !deepEqual(content, shape['content']))) {
    edit(t.key).attrs['content'] = content;
    // Penpot renames a text after its content while the name was the
    // generated one (`generate-shape-name`); an explicit rename wins.
    const oldName = textLayerName(contentToText(shape['content'] as never));
    if (
      oldName !== undefined &&
      shape.name === oldName &&
      t.el.attrs.get(ATTR.name) === b.el.attrs.get(ATTR.name)
    ) {
      const next = textLayerName(contentToText(content as never));
      if (next && next !== shape.name) edit(t.key).attrs['name'] = next;
    }
  } else if (!growChanged && !changed.has('width') && !changed.has('height')) return null;
  const box = boxOf(shape);
  const w = changed.has('width') ? (parsePx(t.style.get('width')) ?? box.width) : box.width;
  const h = changed.has('height') ? (parsePx(t.style.get('height')) ?? box.height) : box.height;
  if (!edit(t.key).attrs['content'] && !growChanged) {
    // only an explicit size change: re-flow the text into the new box
    return { content: (shape['content'] as Rec) ?? {}, growType: 'fixed', width: w, height: h };
  }
  return {
    content: (edit(t.key).attrs['content'] as Rec | undefined) ?? (shape['content'] as Rec),
    growType,
    width: w,
    height: h,
  };
}

export { ELIDED, splitTopLevel, cloneNode };

/** A cell named by area, or by both a row and a column. */
const fullCell = (at: GridCellPlace | undefined) =>
  !!at && (at.area !== undefined || (at.row !== undefined && at.column !== undefined));

/**
 * Where CSS grid auto-placement puts the children of `grid` (Penpot board)
 * laid out as `sibs` (the patched markup's children of it, in order): the
 * explicit grid is the board's tracks, its named areas give the lines
 * (`hero-start` / `hero-end`), the flow is its direction (sparse: Penpot has
 * no dense packing). Absolute and `display:none` children take no cell.
 * Undefined for a placement before the explicit grid (negative lines past
 * its start), which Penpot cannot hold: the caller falls back.
 */
function cssAutoPlaced(
  grid: Rec,
  sibs: readonly TNode[],
  placeOf: (t: TNode) => GridCellPlace | undefined,
): Map<Uuid, GridCellPlace> {
  const out = new Map<Uuid, GridCellPlace>();
  const flow = sibs.filter((t) => {
    const pos = t.style.get('position');
    return pos !== 'absolute' && pos !== 'fixed' && t.style.get('display') !== 'none';
  });
  const names: Record<'row' | 'column', Map<string, number[]>> = {
    row: new Map(),
    column: new Map(),
  };
  const addName = (axis: 'row' | 'column', name: string, line: number) => {
    const l = names[axis].get(name) ?? [];
    if (!l.includes(line)) l.push(line);
    names[axis].set(
      name,
      l.sort((a, b) => a - b),
    );
  };
  for (const c of Object.values((grid['layoutGridCells'] ?? {}) as Record<string, Rec>)) {
    const name = c['areaName'];
    if (typeof name !== 'string' || !name) continue;
    const row = Number(c['row'] ?? 1);
    const column = Number(c['column'] ?? 1);
    addName('row', `${name}-start`, row);
    addName('row', `${name}-end`, row + Number(c['rowSpan'] ?? 1));
    addName('column', `${name}-start`, column);
    addName('column', `${name}-end`, column + Number(c['columnSpan'] ?? 1));
  }
  const templates: Record<'row' | 'column', AxisTemplate> = {
    row: {
      count: ((grid['layoutGridRows'] as unknown[] | undefined) ?? []).length,
      names: names.row,
    },
    column: {
      count: ((grid['layoutGridColumns'] as unknown[] | undefined) ?? []).length || 1,
      names: names.column,
    },
  };
  const axis = (grid['layoutGridDir'] ?? 'row') === 'column' ? 'column' : 'row';
  const cells = Object.values((grid['layoutGridCells'] ?? {}) as Record<string, Rec>);
  /** The lines of a cell (`span` for a missing start: auto placed). */
  const linesOf = (t: TNode): PlacementItemInput => {
    let at = placeOf(t);
    if (at?.area !== undefined) {
      const c = cells.find((x) => x['areaName'] === at!.area);
      at = c
        ? {
            row: Number(c['row']),
            column: Number(c['column']),
            rowSpan: Number(c['rowSpan'] ?? 1),
            columnSpan: Number(c['columnSpan'] ?? 1),
          }
        : undefined;
    }
    return {
      rowStart: at?.row !== undefined ? String(at.row) : 'auto',
      rowEnd: `span ${at?.rowSpan ?? 1}`,
      columnStart: at?.column !== undefined ? String(at.column) : 'auto',
      columnEnd: `span ${at?.columnSpan ?? 1}`,
    };
  };
  const placed = placeGridItems(flow.map(linesOf), templates, { axis, dense: false });
  if (placed.leading.row > 0 || placed.leading.column > 0) return out;
  flow.forEach((t, i) => {
    const a = placed.areas[i]!;
    out.set(t.key, { row: a.row, column: a.column, rowSpan: a.rowSpan, columnSpan: a.columnSpan });
  });
  return out;
}

/**
 * The cell a new grid child's place in the markup gives it: the first free
 * auto cell after the cell of the nearest sibling before it that sits in
 * the grid (in the grid's flow order), else the last free one before the
 * nearest sibling after it. Undefined: no such cell (the first free one).
 */
function domOrderCell(grid: Rec, t: TNode): string | undefined {
  const sibs = t.parent?.children;
  if (!sibs) return undefined;
  type Cell = { id: string; row: number; column: number; position?: string; shapes?: string[] };
  const cells = Object.values((grid['layoutGridCells'] ?? {}) as Record<string, Cell>);
  const byRow = (grid['layoutGridDir'] ?? 'row') === 'row';
  const rank = (c: Cell) => (byRow ? c.row * 1e4 + c.column : c.column * 1e4 + c.row);
  const cellOf = (key: string) => cells.find((c) => (c.shapes ?? []).includes(key));
  const free = cells
    .filter((c) => !(c.shapes ?? []).length && (c.position ?? 'auto') === 'auto')
    .sort((a, b) => rank(a) - rank(b));
  const at = sibs.indexOf(t);
  for (let i = at - 1; i >= 0; i--) {
    const c = cellOf(sibs[i]!.key);
    if (c) return free.find((f) => rank(f) > rank(c))?.id;
  }
  for (let i = at + 1; i < sibs.length; i++) {
    const c = cellOf(sibs[i]!.key);
    if (c) return free.filter((f) => rank(f) < rank(c)).pop()?.id;
  }
  return undefined;
}

/**
 * The cell a grid child's `grid-row` / `grid-column` / `grid-area` names:
 * positive and negative lines (`-1` is the last line, counted on the grid's
 * tracks), `a / b` (a pair given end first swapped, as CSS does), `a / span
 * n`, a span alone (auto placed where it fits); an area name, and a line
 * named after an area (`hero`, `hero-start`, `hero-end`: what a rule's
 * `grid-area: hero` computes to). A declaration that is not a valid
 * placement is dropped with a warning, as CSS drops it, and the others
 * apply. `raw` (the style attribute) wins per property over `style`, which
 * fills the rest (an element's computed placement: its rules).
 */
export function gridPlaceOf(
  style: DeclMap,
  grid: Rec | undefined,
  warn: (msg: string) => void,
  /** The element's style attribute: every grid declaration in it, repeats too. */
  raw?: string,
): GridCellPlace | undefined {
  const tracks = {
    row: ((grid?.['layoutGridRows'] as unknown[] | undefined) ?? []).length,
    column: ((grid?.['layoutGridColumns'] as unknown[] | undefined) ?? []).length || 1,
  };
  const given = (x: string | undefined) => !!x && x !== 'auto';
  // the grid's named areas, by name: their lines (`hero` / `hero-start` /
  // `hero-end`, as CSS names them)
  type AreaLines = Record<'row' | 'column', [number, number]>;
  const areas = new Map<string, AreaLines>();
  for (const c of Object.values((grid?.['layoutGridCells'] ?? {}) as Record<string, Rec>)) {
    const name = c['areaName'];
    if (typeof name !== 'string' || !name) continue;
    const row = Number(c['row'] ?? 1);
    const column = Number(c['column'] ?? 1);
    areas.set(name, {
      row: [row, row + Number(c['rowSpan'] ?? 1)],
      column: [column, column + Number(c['columnSpan'] ?? 1)],
    });
  }
  // a CSS identifier (not a number: `-2` is a line)
  const IDENT = /^(?!-?\d)[a-z_-][\w-]*$/i;
  /** A named line → its number: `hero` is the area's start line as a start, its end as an end. */
  const namedLine = (axis: 'row' | 'column', s: string, end: boolean): number | undefined => {
    const m = /^(.*?)(?:-(start|end))?$/.exec(s)!;
    const area = areas.get(s) ?? areas.get(m[1]!);
    if (!area) return undefined;
    const which = areas.has(s) ? (end ? 1 : 0) : m[2] === 'end' ? 1 : 0;
    return area[axis][which];
  };
  /** Why a line of `axis` is not one, or undefined. */
  const badLine = (axis: 'row' | 'column', part: string): string | undefined => {
    if (!given(part)) return undefined;
    if (IDENT.test(part) && !/^span$/i.test(part) && namedLine(axis, part, false) !== undefined)
      return undefined;
    const n = /^-?\d+$/.test(part) ? Number(part) : /^span\s+(\d+)$/.exec(part)?.[1];
    if (n === undefined || Number(n) === 0)
      return `is not a grid line (an integer line ≠ 0, negative counts from the end: -1 is after the last track; span N ≥ 1; or a grid area's name${areas.size ? `: ${[...areas.keys()].join(', ')}` : ', and this grid has none'})`;
    if (typeof n === 'number' && n < 0 && tracks[axis] + 2 + n < 1)
      return `is before the first line of a grid of ${tracks[axis]} ${axis}(s) (line -${tracks[axis] + 1} is the first)`;
    return undefined;
  };
  /** The declaration when valid (its parts on `axes`), else undefined, warned. */
  const valid = (name: string, v: string, axes: Array<'row' | 'column'>): string | undefined => {
    const parts = v.split('/').map((p) => p.trim());
    const why =
      parts.length > axes.length
        ? 'has too many lines'
        : parts.map((p, i) => badLine(axes[i]!, p)).find(Boolean);
    if (!why) return v;
    warn(`${name}: ${v} ${why}; dropped, as CSS drops it`);
    return undefined;
  };
  // every grid declaration in order: a repeated one too, so an invalid later
  // value is dropped alone and the earlier valid one stays, as in CSS
  const GRID_DECL = /^grid-(area|row|column)(-start|-end)?$/;
  const fromRaw: Array<[string, string]> = [];
  for (const part of raw ? splitTopLevel(raw, ';') : []) {
    const colon = part.indexOf(':');
    const name = part.slice(0, colon).trim().toLowerCase();
    const value = part
      .slice(colon + 1)
      .trim()
      .replace(/\s*!important\s*$/i, '');
    if (colon > 0 && value && GRID_DECL.test(name)) fromRaw.push([name, value]);
  }
  // the style attribute wins per property; `style` fills the rest (a
  // longhand there is covered by its shorthand in the attribute)
  const inRaw = new Set(fromRaw.map(([name]) => name));
  const covered = (name: string) => {
    const m = GRID_DECL.exec(name)!;
    return inRaw.has(name) || inRaw.has('grid-area') || (!!m[2] && inRaw.has(`grid-${m[1]}`));
  };
  const decls = [
    ...[...style].filter(([name]) => GRID_DECL.test(name) && !covered(name)),
    ...fromRaw,
  ];
  // `grid-area: hero` as computed from a rule: its four lines named alike
  const one = decls[0]?.[1].trim() ?? '';
  if (
    decls.length === 4 &&
    IDENT.test(one) &&
    one !== 'auto' &&
    ['row-start', 'row-end', 'column-start', 'column-end'].every((k) =>
      decls.some(([n, v]) => n === `grid-${k}` && v.trim() === one),
    )
  )
    return { area: one };
  // each axis' start / end line, the declarations applied in their order (the
  // later wins, as in CSS); an invalid one is skipped
  const lines: Record<'row' | 'column', Array<string | undefined>> = { row: [], column: [] };
  let areaName: string | undefined;
  for (const [name, value] of decls) {
    const m = GRID_DECL.exec(name)!;
    const v = value.trim();
    if (m[1] === 'area' && IDENT.test(v) && v !== 'auto') {
      // the area, or its lines once a later declaration changes one
      areaName = v;
      lines.row = [v, v];
      lines.column = [v, v];
      continue;
    }
    areaName = undefined;
    if (m[1] === 'area') {
      const ok = valid(name, v, ['row', 'column', 'row', 'column']);
      if (ok === undefined) continue;
      const p = ok.split('/').map((x) => x.trim());
      lines.row = [p[0], p[2]];
      lines.column = [p[1], p[3]];
      continue;
    }
    const ax = m[1] as 'row' | 'column';
    const ok = valid(name, v, m[2] ? [ax] : [ax, ax]);
    if (ok === undefined) continue;
    const p = ok.split('/').map((x) => x.trim());
    if (m[2] === '-start') lines[ax][0] = p[0];
    else if (m[2] === '-end') lines[ax][1] = p[0];
    else lines[ax] = [p[0], p[1]];
  }
  // `grid-area: hero` (or its four lines, as computed from a rule): the area
  const same = [...lines.row, ...lines.column];
  if (!areaName && same.every((x) => x === same[0]) && areas.has(same[0] ?? '')) areaName = same[0];
  if (areaName) return { area: areaName };
  const axis = (name: 'row' | 'column', [a, b]: Array<string | undefined>) => {
    if (!given(a) && !given(b)) return {};
    // the pair as written (a longhand alone is shown whole)
    const label = b !== undefined ? `${a || 'auto'} / ${b}` : a!;
    // line n → the track it starts; -1 is the line after the last track
    const line = (s: string | undefined, end = false) => {
      if (s && IDENT.test(s)) return namedLine(name, s, end);
      if (!/^-?\d+$/.test(s ?? '')) return undefined;
      const n = Number(s);
      return n > 0 ? n : n < 0 ? tracks[name] + 2 + n : undefined;
    };
    const spanOf = (s: string | undefined) => {
      const m = /^span\s+(\d+)$/.exec(s ?? '')?.[1];
      return m ? Number(m) : undefined;
    };
    let start = line(a);
    let endN = line(b, true);
    let span = spanOf(b) ?? (start === undefined ? spanOf(a) : undefined);
    if (start === undefined && endN !== undefined) {
      // only the end line: the span (default 1) ends there
      start = endN - (spanOf(a) ?? 1);
      if (start < 1) {
        warn(`grid-${name}: ${label} starts before the first line of the grid; dropped`);
        return {};
      }
      span = endN - start;
      endN = undefined;
    }
    if (start !== undefined && endN !== undefined) {
      // CSS swaps a pair given end first; equal lines span one track
      if (endN < start) [start, endN] = [endN, start];
      span = endN > start ? endN - start : undefined;
    }
    return {
      ...(start !== undefined && start > 0 ? { start } : {}),
      ...(span && span > 1 ? { span } : {}),
    };
  };
  const row = axis('row', lines.row);
  const col = axis('column', lines.column);
  if (row.start === undefined && col.start === undefined && !row.span && !col.span)
    return undefined;
  return {
    ...(row.start !== undefined ? { row: row.start } : {}),
    ...(col.start !== undefined ? { column: col.start } : {}),
    ...(row.span ? { rowSpan: row.span } : {}),
    ...(col.span ? { columnSpan: col.span } : {}),
  };
}

/**
 * The content box size of a layer's parent: its measured box less its
 * padding (the markup's, else the stored one), what a `%` min / max
 * resolves against.
 */
function contentBoxOf(
  box: Box,
  parentT: TNode | undefined,
  stored: Rec | undefined,
  resolve: (v: string) => string,
): { width: number; height: number } {
  let pad = [0, 0, 0, 0];
  if (parentT) {
    const all = parentT.style.get('padding');
    const sides = all !== undefined ? expandBox(all) : null;
    if (sides) pad = sides.map((v) => parsePx(resolve(v)) ?? 0);
    (['padding-top', 'padding-right', 'padding-bottom', 'padding-left'] as const).forEach(
      (p, i) => {
        const v = parentT.style.get(p);
        if (v !== undefined) pad[i] = parsePx(resolve(v)) ?? 0;
      },
    );
  } else if (stored?.['layoutPadding']) {
    const lp = stored['layoutPadding'] as Record<string, number | undefined>;
    pad = [lp['p1'] ?? 0, lp['p2'] ?? 0, lp['p3'] ?? 0, lp['p4'] ?? 0];
  }
  return {
    width: Math.max(0, box.width - pad[1]! - pad[3]!),
    height: Math.max(0, box.height - pad[0]! - pad[2]!),
  };
}
