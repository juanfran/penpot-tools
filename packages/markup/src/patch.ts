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
  capturePreconditions,
  diffOf,
  simulate,
  type Change,
  type Precondition,
  type ReplicaFile,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import type { MeasuredText, MeasureTextInput, FontCatalog } from '@penpot-tools/penpot-text';
import { measureTexts } from '@penpot-tools/penpot-text';
import { tokenToCssVarName } from '@penpot-tools/converter/tokens';
import { parseStyle, parsePx, splitTopLevel, valuesEqual, fmtPx, type DeclMap } from './css.ts';
import {
  ATTR,
  INHERITED_TEXT_PROPS,
  READ_ONLY_ATTRS,
  ELIDED,
  parseSizing,
  parseTokenList,
  type Sizing,
} from './dialect.ts';
import { cloneNode, parseHtml, serializeNodes, type MElement, type MNode } from './html.ts';
import {
  inferSizing,
  isLayoutAffecting,
  layoutFromDecls,
  mapDecls,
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
  readTextParagraphs,
  removeTypography,
  textsEqual,
  verticalAlignOf,
  type TextMapContext,
  type TextParaM,
} from './text.ts';
import {
  boxMap,
  deltaPatch,
  isZeroDelta,
  matrixPatch,
  translatePositionData,
  translationMap,
  type Delta,
} from './geometry.ts';
import { mergeKept, orderOps, type StructOp } from './structure.ts';
import { baseShape, newId, svgShapes } from './build.ts';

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
  /** Penpot instance used by the default text measurer (penpot-text). */
  penpot?: { baseUrl: string; token?: string };
  /** Text measurer override (tests). Without it nor `penpot`, texts are not re-measured. */
  measureText?: TextMeasurer;
  /** Layout measurer override (tests). Default: html-to-penpot's sandboxed Chromium. */
  measure?: MeasureFn;
  /** Must match the options `get_html` used to serialize. */
  serialize?: EditableMarkupOptions;
  fontCatalog?: FontCatalog;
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

function inferNewType(el: MElement): string {
  const dt = el.attrs.get(ATTR.type);
  if (dt) return dt;
  const tag = el.tag.toLowerCase();
  if (tag === 'img') return 'image';
  if (tag === 'svg') return 'svg';
  if (looksLikeText(el) && !hasBoxStyle(el)) return 'text';
  if (el.children.some((c) => c.type === 'element')) return 'frame';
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
    if (!n.attrs.has(ATTR.id) || n.attrs.get(ATTR.type) !== 'text')
      splitBoxedText(n.children, warnings);
  }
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
    const type = existing ? objects[id!]!.type : inferNewType(n);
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
      key: existing ? id! : newId(),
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

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

function tokenResolver(
  file: ReplicaFile,
  extra: MarkupPatchInput['tokens'],
  warnings: string[],
): TokenResolver {
  const byCss = new Map<string, { name: string; value: unknown }>();
  for (const set of file.tokens?.sets ?? []) {
    for (const t of set.tokens)
      byCss.set(tokenToCssVarName(t.name), { name: t.name, value: t.value });
  }
  const extraMap = extra instanceof Map ? extra : new Map(Object.entries(extra ?? {}));
  const warned = new Set<string>();
  return {
    value(css) {
      const e = extraMap.get(css) ?? extraMap.get(byCss.get(css)?.name ?? '\0');
      if (e !== undefined) return e;
      const t = byCss.get(css);
      if (!t) return undefined;
      const v = t.value;
      if (typeof v === 'number') return `${v}px`;
      if (typeof v === 'string' && !v.includes('{')) return /^-?[\d.]+$/.test(v) ? `${v}px` : v;
      return undefined;
    },
    tokenName(css) {
      const t = byCss.get(css);
      if (t) return t.name;
      if (!warned.has(css)) {
        warned.add(css);
        warnings.push(
          `token --${css} is not defined in this file; applied by name "${css}" (create it with the tokens tool)`,
        );
      }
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

export async function planMarkupPatch(input: MarkupPatchInput): Promise<WritePlan> {
  const { file, pageId } = input;
  const objects = pageObjects(file, pageId);
  const rootId = rootIdOf(objects);
  const targetId = input.target === 'page' ? rootId : input.target;
  const target = objects[targetId];
  if (!target) throw new MarkupError([`target ${targetId} is not a layer of page ${pageId}`]);
  const pageMode = targetId === rootId;
  const errors: string[] = [];
  const warnings: string[] = [];
  const sopts: EditableMarkupOptions = { ...input.serialize, legend: false };
  const resolveImageUrl = sopts.resolveImageUrl ?? DEFAULT_IMAGE_URL;

  // 1. baseline + new tree ----------------------------------------------------
  const baseNodes = await editableNodes({ objects, file }, pageMode ? [] : [targetId], sopts);
  const baseAst = parseHtml(printNodes(baseNodes, -1)).nodes;
  const parsed = parseHtml(input.markup);
  for (const e of parsed.errors) errors.push(`HTML: ${e}`);
  const baseTree = buildTree(baseAst, objects, []);
  splitBoxedText(parsed.nodes, warnings);
  const newTree = buildTree(parsed.nodes, objects, errors);
  const baseById = index(baseTree);
  const dupes = new Set<Uuid>();
  const newById = index(newTree, new Map(), dupes);
  for (const d of dupes)
    errors.push(
      `data-id="${d}" appears twice; to duplicate a layer, remove data-id (and its children's) from the copy`,
    );

  if (!pageMode) {
    const tops = newTree.filter((t) => t);
    if (tops.length !== 1 || tops[0]!.key !== targetId) {
      errors.push(
        `the markup must have exactly one top-level element, the target (data-id="${targetId}"); found ${tops.length}`,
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
  const tokens = tokenResolver(file, input.tokens, warnings);
  const textCtx = (label: string): TextMapContext => ({
    tokens,
    label,
    errors,
    warnings,
    ...(input.fontCatalog ? { catalog: input.fontCatalog } : {}),
  });

  // 2. CSS-space diff of existing layers -------------------------------------
  const edits = new Map<Uuid, ShapeEdit>();
  const edit = (id: Uuid): ShapeEdit => {
    let e = edits.get(id);
    if (!e) edits.set(id, (e = { attrs: {}, tokens: {} }));
    return e;
  };
  let layoutDirty = false;
  const rotations = new Map<Uuid, number>();
  const textJobs: Array<{
    id: Uuid;
    content: Rec;
    growType: string;
    width: number;
    height: number;
    isNew: boolean;
  }> = [];

  for (const t of newById.values()) {
    if (!t.existing) continue;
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
      parentRow: rowOf(parentT, parentKeyOf(t)),
      ownLayout: finalLayout(t),
      size: boxOf(shape),
      label: t.label,
      tokens,
      resolveImageUrl,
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
      Object.assign(edit(t.key).attrs, r.attrs);
      Object.assign(edit(t.key).tokens, r.tokens);
      if ([...mapped].some(isLayoutAffecting)) layoutDirty = true;
    }
    if (changed.has('transform')) {
      const rot = /rotate\(\s*(-?[\d.]+)deg\s*\)/.exec(t.style.get('transform') ?? '');
      const r = rot ? ((-parseFloat(rot[1]!) % 360) + 360) % 360 : 0;
      rotations.set(t.key, r);
      layoutDirty = true;
    }
    // data-* attributes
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
    );
    // opaque content
    if (t.opaque && t.type !== 'text') {
      const norm = (el: MElement) => serializeNodes(el.children).replace(/\s+/g, ' ').trim();
      if (norm(t.el) !== norm(b.el)) {
        errors.push(
          `${t.label}: editing the inside of an <${t.el.tag}> is not supported in patch mode; delete it and add a new one (without data-id)`,
        );
      }
      for (const a of ['src', 'viewBox']) {
        if ((t.el.attrs.get(a) ?? '') !== (b.el.attrs.get(a) ?? ''))
          errors.push(`${t.label}: ${a} cannot be edited in patch mode`);
      }
    }
    // texts
    if (t.type === 'text') {
      const job = planTextEdit(t, b, shape, changed, textCtx(t.label), edit, file);
      if (job) {
        textJobs.push({ ...job, id: t.key, isNew: false });
      }
    }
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
    )
      layoutDirty = true;
  }
  if (deleted.length || [...newById.values()].some((t) => !t.existing)) layoutDirty = true;
  if (errors.length) throw new MarkupError(errors);

  // 4. new layers: texts first (their size feeds the layout) ------------------
  const newTexts = new Map<Uuid, { content: Rec; growType: string; fillToken?: string }>();
  for (const t of newById.values()) {
    if (t.existing || t.type !== 'text') continue;
    const inherited = inheritedTextDecls(t);
    const paras = readTextParagraphs(t.el, inherited);
    const growType = (t.el.attrs.get(ATTR.grow) as string | undefined) ?? inferGrow(t.style);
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

  const textMeasurer: TextMeasurer | null =
    input.measureText ??
    (input.penpot
      ? (inputs) =>
          measureTexts(inputs, {
            baseUrl: input.penpot!.baseUrl,
            token: input.penpot!.token,
            ...(input.fontCatalog ? { catalog: input.fontCatalog } : {}),
          })
      : null);
  const textResults = new Map<Uuid, MeasuredText>();
  if (textJobs.length) {
    if (textMeasurer) {
      const res = await textMeasurer(
        textJobs.map((j) => ({
          content: j.content as never,
          growType: j.growType as 'fixed',
          width: j.width || undefined,
          height: j.height || undefined,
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
    if (job.growType === 'auto-width') return { width: m.width, height: m.height };
    if (job.growType === 'auto-height') return { height: m.height };
    return {};
  };

  // A text whose box changes moves its neighbours.
  for (const j of textJobs) {
    if (j.isNew) continue;
    const sz = textSize(j.id);
    const b = boxOf(objects[j.id]!);
    if (
      (sz.width !== undefined && Math.abs(sz.width - b.width) > 0.01) ||
      (sz.height !== undefined && Math.abs(sz.height - b.height) > 0.01)
    )
      layoutDirty = true;
  }

  // 5. differential measurement -------------------------------------------------
  const deltas = new Map<Uuid, Delta>();
  const newBoxes = new Map<Uuid, Box>();
  const oldBoxes = new Map<Uuid, Box>();
  if (layoutDirty) {
    const measure = input.measure ?? defaultMeasure;
    const sizingOf = (t: TNode): [Sizing, Sizing] => {
      const s = parseSizing(t.el.attrs.get(ATTR.sizing));
      if (s) return s;
      if (t.existing) return ['fix', 'fix'];
      const pl = t.parent ? finalLayout(t.parent) : layoutOf(objects[parentKeyOf(t)]);
      return [
        inferSizing(t.style, 'h', pl, rowOf(t.parent ?? undefined, parentKeyOf(t))),
        inferSizing(t.style, 'v', pl, rowOf(t.parent ?? undefined, parentKeyOf(t))),
      ];
    };
    /** Size a leaf layer has (its "content"), per document. */
    const leafSize = (t: TNode, side: 'old' | 'new'): { width: number; height: number } | null => {
      if (t.existing) {
        const b = boxOf(objects[t.key]!);
        if (side === 'old' || t.type !== 'text') return { width: b.width, height: b.height };
        const sz = textSize(t.key);
        return { width: sz.width ?? b.width, height: sz.height ?? b.height };
      }
      if (t.type === 'text') {
        const m = textResults.get(t.key);
        return m ? { width: m.width, height: m.height } : null;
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
      if (own) {
        if (h === 'auto') style.set('width', 'max-content');
        if (v === 'auto') style.set('height', 'max-content');
      }
      const parentFlex = t.parent ? finalLayout(t.parent) === 'flex' : false;
      if (parentFlex && t.parent) {
        // Penpot never shrinks fixed or hugging children: only `fill` ones share space.
        const main = rowOf(t.parent) ? h : v;
        if (main !== 'fill') style.set('flex-shrink', '0');
        if (!rowOf(t.parent) && h === 'fill') {
          style.delete('width');
          style.set('align-self', 'stretch');
        }
      }
      let html: string | undefined;
      if (
        t.type === 'text' ||
        t.opaque ||
        (!own && t.children.length === 0 && t.type !== 'group')
      ) {
        const size = leafSize(t, side);
        if (size) {
          // The leaf's content size (text runs are not mounted): what hugging
          // parents and indefinite % sizes resolve against.
          html = `<div style="width:${fmtPx(size.width)};height:${fmtPx(size.height)};flex:none"></div>`;
          for (const [axis, dim] of [
            ['h', 'width'],
            ['v', 'height'],
          ] as const) {
            const decl = style.get(dim);
            const sizing = axis === 'h' ? h : v;
            if (sizing !== 'fill' && (decl === undefined || parsePx(decl) !== null))
              style.set(dim, fmtPx(axis === 'h' ? size.width : size.height));
          }
        } else if (side === 'new' && t.type === 'text' && !t.existing) {
          // no text measurer: Chromium sizes the new text from its runs (approximate)
          html = serializeNodes(t.el.children);
          for (const [k, val] of parseStyle(t.el.attrs.get('style')))
            if (INHERITED_TEXT_PROPS.has(k) || k === 'white-space') style.set(k, val);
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
    const newDoc = topNew.map((t) =>
      toMeasure(t, 'new', (x) => (newById.get(x.key) === x ? newKids(x) : x.children)),
    );
    const [o, n] = await Promise.all([
      measureBoxes(oldDoc, measure),
      measureBoxes(newDoc, measure),
    ]);
    for (const w of n.warnings) warnings.push(`measure: ${w}`);
    for (const [k, b] of o.boxes) oldBoxes.set(k as Uuid, b);
    for (const [k, b] of n.boxes) newBoxes.set(k as Uuid, b);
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
        const p = deltaPatch(shape, d, rotations.get(id));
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

  // texts: content edits / position-data
  for (const id of scope) {
    const shape = objects[id]!;
    if (shape.type !== 'text' || deletedSet.has(id)) continue;
    const g = geomEdits.get(id);
    const e = edits.get(id);
    const content = e?.attrs['content'];
    const m = textResults.get(id);
    const sz = textSize(id);
    const finalX = (g?.['x'] as number | undefined) ?? boxOf(shape).x;
    const finalY = (g?.['y'] as number | undefined) ?? boxOf(shape).y;
    if (content !== undefined) {
      if (m) {
        edit(id).attrs['positionData'] = translatePositionData(m.positionData, finalX, finalY);
        if (
          (sz.width !== undefined || sz.height !== undefined) &&
          !geomEdits.has(id) &&
          !layoutDirty
        ) {
          // size change without a layout pass (cannot happen: text jobs set layoutDirty)
        }
      } else if (shape['positionData']) edit(id).attrs['positionData'] = null;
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
      errors.push(`${t.label}: adding layers to a grid board is not supported in patch mode yet`);
      continue;
    }
    if (!pLayout && t.type !== 'svg') {
      const pos = t.style.get('position');
      if (pos !== 'absolute' && pos !== 'fixed' && !(pageMode && !t.parent)) {
        errors.push(
          `${t.label}: inside a board without display:flex/grid an element needs position:absolute with left/top (Penpot has no document flow)`,
        );
        continue;
      }
    }
    const frameId = frameIdOf(pk, objects, newById);
    const rotM = /rotate\(\s*(-?[\d.]+)deg\s*\)/.exec(t.style.get('transform') ?? '');
    const rotation = rotM ? ((-parseFloat(rotM[1]!) % 360) + 360) % 360 : 0;
    const name =
      t.el.attrs.get(ATTR.name) ??
      (t.type === 'text'
        ? readTextParagraphs(t.el)
            .map((p) => p.leaves.map((l) => l.text).join(''))
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 40) || undefined
        : undefined);
    if (t.type === 'svg') {
      const shapes = svgShapes(t.el, box, name, pk, frameId, warnings);
      if (pLayout === 'flex' && shapes[0])
        Object.assign(shapes[0], layoutItemAttrs(t, pLayout, rowOf(parentT, pk)));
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
      size: box,
      label: t.label,
      tokens,
      resolveImageUrl,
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
    Object.assign(shape, r.attrs);
    const applied: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.tokens)) if (v) applied[k] = v;
    for (const [k, v] of Object.entries(parseTokenList(t.el.attrs.get(ATTR.tokens))))
      applied[k] = v;
    if (t.type === 'frame' && finalLayout(t) === 'flex' && !shape['layoutFlexDir'])
      shape['layoutFlexDir'] = 'row';
    if (t.el.attrs.has(ATTR.hidden)) shape['hidden'] = true;
    if (t.el.attrs.has(ATTR.locked)) shape['blocked'] = true;
    if (pLayout) Object.assign(shape, layoutItemAttrs(t, pLayout, rowOf(parentT, pk)));
    for (const a of READ_ONLY_ATTRS) {
      if (t.el.attrs.has(a))
        errors.push(
          `${t.label}: ${a} on a new element — instantiate components with the components tool`,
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
        if (!found) errors.push(`${t.label}: typography "${typo}" not found in this file`);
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
  if (errors.length) throw new MarkupError(errors);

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
  const sim = simulate(file, changes);
  for (const h of sim.hazards) warnings.push(`hazard: ${h}`);
  for (const s of sim.structure) warnings.push(`structure: ${s}`);
  const rootIds = [
    ...new Set([
      pageMode ? rootId : targetId,
      ...orderNew.filter((t) => !t.parent).map((t) => t.key),
    ]),
  ];
  return {
    changes,
    inverse: sim.inverse,
    preconditions,
    diff: diffOf(file, sim.post, changes),
    warnings,
    rootIds: rootIds.filter((id) => id !== rootId || pageMode) as Uuid[],
    atomic: true,
  };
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

function layoutItemAttrs(t: TNode, pLayout: 'flex' | 'grid', parentRow: boolean): Rec {
  const s = parseSizing(t.el.attrs.get(ATTR.sizing)) ?? [
    inferSizing(t.style, 'h', pLayout, parentRow),
    inferSizing(t.style, 'v', pLayout, parentRow),
  ];
  return { layoutItemHSizing: s[0], layoutItemVSizing: s[1] };
}

function findTypography(file: ReplicaFile, name: string): Rec | undefined {
  const all = Object.values(file.data.typographies ?? {}) as unknown as Rec[];
  if (name.startsWith('id:')) return all.find((t) => t['id'] === name.slice(3));
  const norm = (s: string) =>
    s
      .replace(/\s*\/\s*/g, '/')
      .trim()
      .toLowerCase();
  return all.find(
    (t) =>
      norm(t['path'] ? `${t['path']}/${t['name']}` : String(t['name'])) === norm(name) ||
      norm(String(t['name'])) === norm(name),
  );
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
  for (const a of READ_ONLY_ATTRS) {
    if (get(t, a) !== get(b, a)) {
      errors.push(
        `${t.label}: ${a} is read-only here (swap / detach / variants go through the components tool)`,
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
  } else if (
    pLayout === 'flex' &&
    ['flex', 'flex-grow', 'width', 'height'].some((p) => changedProps.has(p))
  ) {
    const cur: [string, string] = [
      String(shape['layoutItemHSizing'] ?? 'fix'),
      String(shape['layoutItemVSizing'] ?? 'fix'),
    ];
    (['h', 'v'] as const).forEach((axis, i) => {
      const inferred = inferSizing(t.style, axis, pLayout, parentRow);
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
  // applied tokens shown in data-tokens: key by key
  const nt = parseTokenList(get(t, ATTR.tokens));
  const ot = parseTokenList(get(b, ATTR.tokens));
  for (const k of new Set([...Object.keys(nt), ...Object.keys(ot)])) {
    if (nt[k] === ot[k]) continue;
    edit(t.key).tokens[k] = nt[k] ?? null;
  }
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
      if (!typo) ctx.errors.push(`${t.label}: typography "${nt}" not found in this file`);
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
  if (contentChanged && content && !deepEqual(content, shape['content']))
    edit(t.key).attrs['content'] = content;
  else if (!growChanged && !changed.has('width') && !changed.has('height')) return null;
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
