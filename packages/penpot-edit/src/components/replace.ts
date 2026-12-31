/**
 * Plain layers (a button drawn by hand) replaced by copies of a component,
 * where they are. Penpot has no such command: it swaps copies only. What it
 * writes is what its swap writes (swap.ts): the drawing deleted, a copy in
 * its place in the parent, with its id, layout-item placement, constraints
 * and interactions. The letters of the drawing go to the texts of the copy
 * that correspond; what has no place in the component is named.
 */
import { withCopyTokens } from '../tokens/resync.ts';
import { shapeText } from '../find/find.ts';
import { colorMatcher } from '../find/selector.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { PlanBuilder } from './builder.ts';
import { resizeWithConstraints, selrectXY } from './geometry.ts';
import { cloneComponent, LAYOUT_CHILD_ATTRS } from './instantiate.ts';
import {
  childIds,
  ComponentError,
  componentContainer,
  getComponent,
  hasCopyParent,
  hasLayout,
  inAnyComponent,
  inCopy,
  isInstanceHead,
  isMainInstance,
  libraryMap,
  nestingLoop,
  parentsOf,
  penpotChildrenIds,
  ROOT_ID,
  subtreePreorder,
  type Libraries,
  type Objects,
  type Rec,
  type ShapeRecord,
} from './model.ts';
import { replaceTextKeepingStyle } from './overrides.ts';
import { CONSTRAINT_ATTRS } from './swap-position.ts';

export interface ReplaceWithCopyOptions {
  pageId: Uuid;
  /** The layers to replace, each with its whole content. */
  ids: readonly Uuid[];
  componentId: Uuid;
  /** File of the component. Default: this one. */
  libraryFileId?: Uuid;
  /** The copy takes the size of the drawing instead of its component's. */
  keepSize?: boolean;
  /** Pass over what cannot be replaced, warned (a selector's matches), instead of refusing. */
  skip?: boolean;
}

export interface ReplaceWithCopyPlan extends WritePlan {
  copyIds: Uuid[];
  /** Every layer of the drawings replaced. */
  replaced: Uuid[];
  /** One line: how many, and their texts. */
  summary: string;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const quote = (t: string) => JSON.stringify(t.length > 60 ? `${t.slice(0, 59)}…` : t);

/** Lines counted by what they say, with the layers they are about. */
class Tally {
  private readonly lines = new Map<string, string[]>();
  add(line: string, where: string): void {
    this.lines.set(line, [...(this.lines.get(line) ?? []), where]);
  }
  *[Symbol.iterator](): Generator<string> {
    for (const [line, where] of this.lines) {
      const names = [...new Set(where)];
      yield `${line} (${where.length > 1 ? `${where.length} layers: ` : ''}${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''})`;
    }
  }
}

export function planReplaceWithCopy(
  file: ReplicaFile,
  libraries: Libraries,
  opts: ReplaceWithCopyOptions,
): ReplaceWithCopyPlan {
  const { pageId } = opts;
  const b = new PlanBuilder(file);
  const libs = libraryMap(file, libraries);
  const lib = libs.get(opts.libraryFileId ?? file.id);
  if (!lib) throw new ComponentError(`library file ${opts.libraryFileId} not passed`);
  const comp = getComponent(lib, opts.componentId);
  if (!comp) throw new ComponentError(`component ${opts.componentId} not found in file ${lib.id}`);
  const cc = componentContainer(lib, comp);
  const main = cc.root;
  if (!main) throw new ComponentError(`component "${comp.name}" has no main instance shape`);
  const mainShapes = subtreePreorder(cc.objects, comp.mainInstanceId).map((id) => cc.objects[id]!);

  const targets = pickTargets(b, opts, mainShapes);
  const tally = new Tally();
  const sizes = new Tally();
  const copyIds: Uuid[] = [];
  const replaced: Uuid[] = [];
  let texts = 0;
  for (const id of targets) {
    const before = b.objects(pageId);
    const old = structuredClone(before[id]!) as ShapeRecord;
    const name = `"${String(old.name)}"`;
    const drawn = readDrawing(before, id);
    replaced.push(id, ...penpotChildrenIds(before, id));
    const copyId = replaceOne(
      b,
      lib,
      comp,
      pageId,
      old,
      main,
      opts.keepSize === true,
      tally,
      sizes,
      name,
    );
    copyIds.push(copyId);
    b.rootIds.push(copyId);
    b.note(pageId, copyId, `was ${name} (${old.type === 'frame' ? 'board' : old.type})`);

    const after = b.objects(pageId);
    const slots = textsOf(after, copyId);
    const { pairs, lost, left } = pairTexts(drawn.texts, slots);
    for (const [from, to] of pairs) {
      if (from.text === to.text) continue;
      const s = b.shape(pageId, to.id)!;
      b.setAttrs(pageId, to.id, {
        content: replaceTextKeepingStyle(s['content'], from.text),
        ...(s['positionData'] ? { positionData: null } : {}),
      });
      texts++;
    }
    if (lost.length)
      tally.add(
        `no text of the component for ${lost.map((t) => quote(t.text)).join(', ')}: left out`,
        name,
      );
    if (left.length)
      tally.add(
        `the drawing had no text for ${left.map((t) => `${quote(t.name)} (still ${quote(t.text)})`).join(', ')}: set or hide it (override)`,
        name,
      );
    for (const c of drawn.content) tally.add(`${c} not carried over`, name);
    const paint = paintOf(after, copyId);
    if (old.type !== 'text' && drawn.paint && paint && !alike(drawn.paint, paint))
      tally.add(
        `drawn in ${drawn.paint}, the component in ${paint}: another variant, or override fills, if that meant something`,
        name,
      );
  }
  const drawnAt = [...sizes];
  if (drawnAt.length)
    b.warn(
      `the copies have the component's size (${px(sizeOf(main))}), not the drawn one: ${drawnAt.slice(0, 5).join('; ')}${drawnAt.length > 5 ? ` and ${drawnAt.length - 5} more sizes` : ''}. keepSize: true keeps it`,
    );
  for (const line of tally) b.warn(line);
  // the editor re-resolves a new copy's tokens against this file
  const plan = withCopyTokens(file, b.finish(), copyIds);
  return {
    ...plan,
    copyIds,
    replaced,
    summary: `${plural(copyIds.length, 'layer')} replaced by copies${texts ? ` · ${plural(texts, 'text')} carried over` : ''}`,
  };
}

/** The layers of `ids` a copy can take the place of; what cannot is refused, or passed over. */
function pickTargets(
  b: PlanBuilder,
  opts: ReplaceWithCopyOptions,
  mainShapes: ShapeRecord[],
): Uuid[] {
  const objects = b.objects(opts.pageId);
  const all = new Set(opts.ids);
  const refused = new Map<string, string[]>();
  const out: Uuid[] = [];
  for (const id of all) {
    const s = objects[id];
    if (!s || id === ROOT_ID) throw new ComponentError(`shape ${id} not found on this page`);
    const why = refusal(objects, s, all, mainShapes);
    if (why) refused.set(why, [...(refused.get(why) ?? []), `"${String(s.name)}" ${id}`]);
    else out.push(id);
  }
  const lines = [...refused].map(
    ([why, list]) =>
      `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''} ${why}`,
  );
  if (lines.length && (!opts.skip || !out.length)) throw new ComponentError(lines.join('; '));
  for (const l of lines) b.warn(`not replaced: ${l}`);
  return out;
}

function refusal(
  objects: Objects,
  s: ShapeRecord,
  all: ReadonlySet<Uuid>,
  mainShapes: ShapeRecord[],
): string | undefined {
  const id = s.id as Uuid;
  const parents = parentsOf(objects, id);
  if (parents.some((p) => all.has(p.id as Uuid))) return 'is inside another layer being replaced';
  if (hasCopyParent(objects, id))
    return 'is inside a component copy, whose structure cannot change: replace it in the main, or swap it if it is a nested copy';
  if (isMainInstance(s)) return 'is the main of a component';
  if (inCopy(s) && isInstanceHead(s)) return 'is a component copy already: use swap';
  if (penpotChildrenIds(objects, id).some((k) => isMainInstance(objects[k]!)))
    return 'holds the main of a component: move that main out first';
  if (parents[0]?.type === 'bool') return 'is part of a boolean, which takes no copy';
  if (nestingLoop(mainShapes, parents)) return 'is inside this same component';
  return undefined;
}

/** Put a copy of `comp` where `old` is; returns its id. */
function replaceOne(
  b: PlanBuilder,
  lib: ReplicaFile,
  comp: NonNullable<ReturnType<typeof getComponent>>,
  pageId: Uuid,
  old: ShapeRecord,
  main: ShapeRecord,
  keepSize: boolean,
  tally: Tally,
  sizes: Tally,
  name: string,
): Uuid {
  const id = old.id as Uuid;
  const pre = b.objects(pageId);
  const parentId = old.parentId as Uuid;
  const parent = structuredClone(pre[parentId]!) as ShapeRecord;
  const index = childIds(parent).indexOf(id);
  // In a component the copies must lose the drawn layer and get the copy: a
  // layer of the same id and another type would stay as it was in them.
  const sameId = !inAnyComponent(pre, parent);
  const size = sizeOf(old);
  const own = sizeOf(main);
  const at = selrectXY(old);
  // turned: the copy, straight, goes around the same centre
  const turned = Math.abs(Number(old['rotation'] ?? 0)) > 1e-6;
  const to = keepSize ? size : own;
  const x = turned ? at.x + (size.width - to.width) / 2 : at.x;
  const y = turned ? at.y + (size.height - to.height) / 2 : at.y;
  if (turned) tally.add('rotation not carried over', name);

  for (const k of penpotChildrenIds(pre, id).reverse())
    b.emit({ type: 'del-obj', pageId, id: k, ignoreTouched: true });
  b.emit({ type: 'del-obj', pageId, id });
  const { rootId } = cloneComponent(b, lib, comp, {
    pageId,
    parentId,
    x,
    y,
    ...(sameId ? { id } : {}),
    append: true,
    gridCellByCaller: true,
  });
  if (index >= 0 && childIds(b.shape(pageId, parentId)).indexOf(rootId) !== index)
    b.emit({
      type: 'mov-objects',
      pageId,
      parentId,
      shapes: [rootId],
      index,
      ignoreTouched: true,
      allowAlteringCopies: true,
    });
  const cells = parent['layoutGridCells'] as Record<string, Rec> | undefined;
  if (cells && !sameId)
    b.setAttrs(pageId, parentId, {
      layoutGridCells: Object.fromEntries(
        Object.entries(cells).map(([k, c]) => [
          k,
          {
            ...c,
            shapes: ((c['shapes'] as Uuid[] | undefined) ?? []).map((v) => (v === id ? rootId : v)),
          },
        ]),
      ),
    });

  const layout = hasLayout(parent);
  const keep: Rec = {};
  if (layout) {
    for (const k of LAYOUT_CHILD_ATTRS) {
      const v = old[k];
      if (v === undefined || v === null) continue;
      // of the drawing's sizes only "fill the parent" is about its place
      if (/Sizing$|Max|Min/.test(k) && !fills(old, k)) continue;
      keep[k] = v;
    }
  }
  if (old['interactions']) keep['interactions'] = old['interactions'];
  b.setAttrs(pageId, rootId, keep, { ignoreTouched: true });
  // its own state and place in the parent: overrides, or the next sync takes them back
  const state: Rec = {};
  for (const k of ['hidden', 'blocked']) if (old[k] === true) state[k] = true;
  if (!layout && parentId !== ROOT_ID)
    for (const k of CONSTRAINT_ATTRS) if (old[k] !== undefined) state[k] = old[k];
  b.setAttrs(pageId, rootId, state);

  // hugging its content, the size of the component says little: only a much larger drawing counts
  const differs = (a: number, c: number, hug: boolean) =>
    hug ? a > c * 1.5 : Math.abs(a - c) > Math.max(1, c * 0.05);
  const filled = {
    width: keep['layoutItemHSizing'] === 'fill',
    height: keep['layoutItemVSizing'] === 'fill',
  };
  if (keepSize) {
    resizeWithConstraints(b, pageId, rootId, size.width, size.height);
    const sizing: Rec = {};
    const now = b.shape(pageId, rootId)!;
    if (now['layoutItemHSizing'] === 'auto') sizing['layoutItemHSizing'] = 'fix';
    if (now['layoutItemVSizing'] === 'auto') sizing['layoutItemVSizing'] = 'fix';
    b.setAttrs(pageId, rootId, sizing);
  } else if (
    old.type !== 'text' &&
    ((!filled.width && differs(size.width, own.width, main['layoutItemHSizing'] === 'auto')) ||
      (!filled.height && differs(size.height, own.height, main['layoutItemVSizing'] === 'auto')))
  )
    sizes.add(px(size), name);
  const groups = [parent, ...parentsOf(b.objects(pageId), parentId)].filter(
    (p) => p.type === 'group' || p.type === 'bool',
  );
  if (groups.length) b.emit({ type: 'reg-objects', pageId, shapes: groups.map((p) => p.id) });
  return rootId;
}

/** `key` is the sizing of an axis `s` fills, or a limit on that axis. */
function fills(s: ShapeRecord, key: string): boolean {
  const horizontal =
    key === 'layoutItemHSizing' || key === 'layoutItemMaxW' || key === 'layoutItemMinW';
  return s[horizontal ? 'layoutItemHSizing' : 'layoutItemVSizing'] === 'fill';
}

function sizeOf(s: ShapeRecord): { width: number; height: number } {
  const sr = (s.selrect ?? {}) as unknown as Rec;
  return {
    width: Number(sr['width'] ?? s.width ?? 0),
    height: Number(sr['height'] ?? s.height ?? 0),
  };
}

const px = (s: { width: number; height: number }) =>
  `${Math.round(s.width)}×${Math.round(s.height)}`;

// ---------------------------------------------------------------------------
// what a drawing says
// ---------------------------------------------------------------------------

interface TextAt {
  id: Uuid;
  name: string;
  text: string;
  /** Centre, 0–1 of the box of the whole. */
  x: number;
  y: number;
  /** Top and bottom, in px. */
  top: number;
  bottom: number;
  left: number;
  fontSize: number;
}

/** The texts, colour and what else shows in the subtree of `id`. */
function readDrawing(objects: Objects, id: Uuid) {
  const nested = new Map<string, number>();
  let images = 0;
  for (const s of visible(objects, id)) {
    // the content of a nested copy goes with it
    if (inCopy(s) && isInstanceHead(s) && !hasCopyParent(objects, s.id as Uuid))
      nested.set(String(s.name), (nested.get(String(s.name)) ?? 0) + 1);
    const fills = (s['fills'] as Rec[] | undefined) ?? [];
    if (s.type === 'image' || fills.some((f) => f?.['fillImage'])) images++;
  }
  return {
    texts: textsOf(objects, id),
    paint: paintOf(objects, id),
    content: [
      ...[...nested].map(
        ([n, k]) =>
          `copy "${n}"${k > 1 ? ` ×${k}` : ''} (swap the matching layer of the new copy if it has one)`,
      ),
      ...(images ? [plural(images, 'image')] : []),
    ],
  };
}

/** `id` and its descendants that are not hidden, nor inside a hidden one. */
function visible(objects: Objects, id: Uuid): ShapeRecord[] {
  const out: ShapeRecord[] = [];
  const walk = (at: Uuid, root: boolean) => {
    const s = objects[at];
    if (!s || (!root && s['hidden'] === true)) return;
    out.push(s);
    for (const k of childIds(s)) walk(k, false);
  };
  walk(id, true);
  return out;
}

/** The texts of the subtree of `id`, line by line and left to right. */
function textsOf(objects: Objects, id: Uuid): TextAt[] {
  const box = { ...selrectXY(objects[id]), ...sizeOf(objects[id]!) };
  const list = visible(objects, id)
    .filter((s) => s.type === 'text' && shapeText(s).trim())
    .map((s): TextAt => {
      const at = selrectXY(s);
      const size = sizeOf(s);
      return {
        id: s.id as Uuid,
        name: String(s.name),
        text: shapeText(s),
        x: (at.x + size.width / 2 - box.x) / (box.width || 1),
        y: (at.y + size.height / 2 - box.y) / (box.height || 1),
        top: at.y,
        bottom: at.y + size.height,
        left: at.x,
        fontSize: fontSizeOf(s),
      };
    })
    .sort((a, c) => a.top - c.top);
  // a text whose middle is above the end of the line so far is on that line
  const lines: TextAt[][] = [];
  for (const t of list) {
    const line = lines.at(-1);
    if (line && (t.top + t.bottom) / 2 < Math.min(...line.map((l) => l.bottom))) line.push(t);
    else lines.push([t]);
  }
  return lines.flatMap((l) => l.sort((a, c) => a.left - c.left));
}

function fontSizeOf(s: ShapeRecord): number {
  let size = NaN;
  const walk = (n: Rec) => {
    for (const c of (n['children'] as Rec[] | undefined) ?? []) if (Number.isNaN(size)) walk(c);
    if (Number.isNaN(size) && n['fontSize'] !== undefined) size = Number(n['fontSize']);
  };
  walk((s['content'] as Rec | null) ?? {});
  return size > 0 ? size : 14;
}

/** Too close to tell apart as two meanings (RGB distance). */
const alike = (a: string, c: string) => colorMatcher({ color: a, tolerance: 24 })(c);

/** The colour behind it all: its own fill, else that of its largest layer. */
function paintOf(objects: Objects, id: Uuid): string | undefined {
  const box = sizeOf(objects[id]!);
  const solid = (s: ShapeRecord) => {
    const fills = (s['fills'] as Rec[] | undefined) ?? [];
    const f = fills[0];
    return typeof f?.['fillColor'] === 'string' && Number(f['fillOpacity'] ?? 1) > 0
      ? f['fillColor'].toLowerCase()
      : undefined;
  };
  let best: { area: number; hex: string } | undefined;
  for (const s of visible(objects, id)) {
    if (s.type === 'text') continue;
    const hex = solid(s);
    const size = sizeOf(s);
    const area = size.width * size.height;
    // half of it at least: a small dot or icon is not its colour
    if (hex && area >= (box.width * box.height) / 2 && area > (best?.area ?? 0) + 1e-6)
      best = { area, hex };
  }
  return best?.hex;
}

/**
 * Which text of the drawing goes in which of the copy: those of the same
 * layer name first, the rest in reading order. With more on one side, the
 * pairs closest in size of letter and place, order kept.
 */
export function pairTexts<T extends Pick<TextAt, 'name' | 'text' | 'x' | 'y' | 'fontSize'>>(
  drawn: readonly T[],
  slots: readonly T[],
): { pairs: Array<[T, T]>; lost: T[]; left: T[] } {
  const pairs: Array<[T, T]> = [];
  const key = (t: T) => t.name.trim().toLowerCase();
  const once = (list: readonly T[], k: string) => list.filter((t) => key(t) === k).length === 1;
  const from = [...drawn];
  const to = [...slots];
  for (const d of drawn) {
    const slot = to.find((s) => key(s) === key(d));
    if (!slot || !once(drawn, key(d)) || !once(slots, key(d))) continue;
    pairs.push([d, slot]);
    from.splice(from.indexOf(d), 1);
    to.splice(to.indexOf(slot), 1);
  }
  const cost = (a: T, c: T) =>
    2 * Math.abs(Math.log2(a.fontSize / c.fontSize)) +
    Math.abs(a.y - c.y) +
    0.5 * Math.abs(a.x - c.x);
  // fewest left alone first, then the lowest cost: `best[i][j]` for the first i and j
  const ALONE = 1e6;
  const best: number[][] = [];
  for (let i = 0; i <= from.length; i++)
    for (let j = 0; j <= to.length; j++)
      (best[i] ??= [])[j] =
        i === 0 || j === 0
          ? (i + j) * ALONE
          : Math.min(
              best[i - 1]![j - 1]! + cost(from[i - 1]!, to[j - 1]!),
              best[i - 1]![j]! + ALONE,
              best[i]![j - 1]! + ALONE,
            );
  const lost: T[] = [];
  const left: T[] = [];
  let i = from.length;
  let j = to.length;
  while (i || j) {
    if (i && j && best[i]![j] === best[i - 1]![j - 1]! + cost(from[i - 1]!, to[j - 1]!))
      pairs.push([from[--i]!, to[--j]!]);
    else if (i && best[i]![j] === best[i - 1]![j]! + ALONE) lost.unshift(from[--i]!);
    else left.unshift(to[--j]!);
  }
  return { pairs, lost, left };
}
