/**
 * Layers to another page of the file (`move-to-page`, `copy-to-page`) or to
 * another file (`copy-to-file`).
 *
 * Penpot has no "move to page": the editor's way is cut + paste, and between
 * files copy + paste. Spec (read, re-implemented): `copy-selected` /
 * `paste-transit-shapes` / `paste-shapes` (frontend
 * data/workspace/clipboard.cljs), `generate-duplicate-changes` /
 * `generate-duplicate-shape-change` / `generate-duplicate-component-change`
 * (common/logic/libraries.cljc), `remap-interactions`
 * (common/types/shape/interactions.cljc), `clone-file-media-object`
 * (backend rpc/commands/media.clj).
 *
 * - copy (`copy-to-page`, `copy-to-file`) is paste: new ids, a main whose
 *   component the target knows (this file, or a library linked to it) lands
 *   as a copy of it, a main of a component it does not know becomes a new
 *   local component (`regenerate-component`), a variant set becomes a new
 *   set. Interactions to boards copied with them follow them; the others are
 *   kept only when the target page has that board, else dropped (warned).
 *   Boards that start a flow start a new one at the copy; their guides come
 *   along. Across files (`CrossFile`): images are cloned into the target
 *   (`clone-file-media-object`, by the caller once the write is sure to go:
 *   the plan carries placeholder ids, `TransferResult.media`); colour and
 *   typography references to files the target does not link are dropped,
 *   values kept (Penpot drops the typography ones, keeps the colour ones);
 *   copies of components of files the target does not link keep their
 *   reference (as Penpot); custom fonts of another team become the target
 *   team's font of that family, else Penpot's default (as Penpot ≥ 2.20).
 * - move (`move-to-page`) keeps the layer ids, and a moved main stays the
 *   main of its component (`mainInstancePage` follows), so copies keep
 *   syncing. Penpot's cut + paste gives new ids and, for a main, deletes the
 *   component and pastes a new one: a deliberate deviation
 *   (docs/penpot-deviations.md). Interactions of the page's other layers
 *   that led to a moved board are removed (prototypes link boards of one
 *   page), flows starting at a moved board move with it, as do its guides.
 */
import type { Change } from '@penpot-tools/penpot-model';
import { moveShape, type StoredGeometry } from '@penpot-tools/penpot-geom';
import { resolveFont, type FontCatalog } from '@penpot-tools/penpot-text';
import { inComponentCopy, ROOT_ID, type ShapeRecord } from '../apply/util.ts';
import { hasSwapGroup, normalTouched } from '../components/model.ts';
import { uniqueName } from '../pages/pages.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import type { PlanContext } from './context.ts';
import { deleteCleanupOf } from './prototype.ts';
import { refuseVariant, reparent } from './structure.ts';
import {
  cleanLoops,
  emptyGroupsAfter,
  fixFlexSizing,
  freeGridCells,
  inCopyNotHead,
  hasCopyAncestor,
  layoutItemCleanup,
  placementIndex,
  regObjects,
  sortByZ,
} from './tree.ts';
import type { Placement } from './types.ts';
import { effectiveTokensLib } from '../tokens/source.ts';

type Rec = Record<string, unknown>;

/** Where the layers land on the target page. */
export interface TransferPlace extends Placement {
  /** A board or group of the target page (default: the page root, on top). */
  parent?: Uuid;
  /** Position relative to `parent` (the page at the root); default: same page coordinates. */
  x?: number;
  y?: number;
}

/** A copy into another file: what the target file can reach. */
export interface CrossFile {
  /** The file the layers come from (`src.original`). */
  source: ReplicaFile;
  /** The target file and the libraries linked to it: their components, colours and typographies resolve there. */
  libraries: ReadonlySet<string>;
  /** Fonts of the target's team (builtin + Google + its uploads); without it custom fonts are only warned about. */
  fontCatalog?: FontCatalog;
}

export interface TransferResult {
  /** The top-level layers on the target page (new ids for a copy). */
  roots: Uuid[];
  /** Placeholder media id → source media id, for a copy into another file (clone them before sending). */
  media: Record<string, string>;
}

const isMain = (s: ShapeRecord | undefined) => s?.mainInstance === true && !!s?.componentId;

/**
 * Copy or move `ids` (on `src`'s page) onto `dst`'s page. `src` and `dst`
 * are the same context on two pages (`PlanContext.forPage`) within a file,
 * or contexts on two files for `copy-to-file` (`cross` given; copy only).
 */
export function transfer(
  src: PlanContext,
  dst: PlanContext,
  ids: Uuid[],
  mode: 'copy' | 'move',
  place: TransferPlace,
  cross?: CrossFile,
): TransferResult {
  const media: Record<string, string> = {};
  if (mode === 'move' && cross) src.fail('internal: a move between files is two writes');
  const samePage = !cross && src.pageId === dst.pageId;
  ids = sortByZ(src, cleanLoops(src, ids));
  if (mode === 'move' && samePage) {
    src.warn(
      `already on page "${src.pageName()}": nothing moved (reparent / reorder move layers within a page)`,
    );
    return { roots: [], media };
  }
  const where = cross
    ? `page "${dst.pageName()}" of file "${dst.original.name}"`
    : `page "${dst.pageName()}"`;

  // --- checks ------------------------------------------------------------
  for (const id of ids) {
    const s = src.need(id);
    if (mode === 'move') {
      if (inCopyNotHead(s) || hasCopyAncestor(src, id))
        src.fail(
          `${src.describe(id)} is inside a component copy: moving it out would change the copy's structure (move the whole copy, copy-to-page it, or detach the copy first)`,
        );
      refuseVariant(src, id, 'moving it to another page', { allowContainer: true });
    }
  }

  // --- what each layer becomes -------------------------------------------
  const all: Uuid[] = [];
  for (const id of ids) all.push(id, ...src.descendants(id));
  const inSet = new Set(all);
  const idsMap = new Map<Uuid, Uuid>(all.map((x) => [x, mode === 'move' ? x : dst.newId()]));
  const map = (id: unknown) =>
    typeof id === 'string' ? (idsMap.get(id as Uuid) ?? (id as Uuid)) : id;
  const sourceFile = src.original;
  const targetId = dst.original.id;
  const libs = cross?.libraries ?? new Set([targetId]);
  const compFileOf = (s: ShapeRecord) => String(s.componentFile ?? sourceFile.id);
  const components = (src.work.data.components ?? {}) as unknown as Record<string, Rec>;

  // copy: mains become copies (known component) or new components
  const asCopy = new Map<Uuid, Uuid>(); // node → root of its main tree, turned into a copy
  const regen = new Map<string, Uuid>(); // old component id → new one
  const regenMains: Uuid[] = [];
  if (mode === 'copy') {
    for (const x of all) {
      const s = src.shape(x)!;
      if (!isMain(s) || asCopy.has(x)) continue;
      const variant = !!s['variantId'];
      const withSet = variant && inSet.has(s['variantId'] as Uuid);
      const known = libs.has(compFileOf(s)) && !!components[String(s.componentId)];
      if (withSet || (!known && cross)) {
        regen.set(String(s.componentId), dst.newId());
        regenMains.push(x);
      } else {
        for (const d of [x, ...src.descendants(x)]) if (!asCopy.has(d)) asCopy.set(d, x);
      }
    }
  }
  // copy of a part of a copy: Penpot detaches it (`detach-shape`), nested heads stay copies
  const detached = new Set<Uuid>();
  if (mode === 'copy') {
    const walk = (x: Uuid, detach: boolean) => {
      const s = src.shape(x)!;
      const d = detach && !s.componentId;
      if (d) detached.add(x);
      for (const k of src.children(x)) walk(k, d);
    };
    for (const id of ids) walk(id, inCopyNotHead(src.shape(id)));
  }

  // interactions: boards copied along, or boards the target page has
  const dstObjects = dst.objects();
  const keepDest = (dest: string) =>
    inSet.has(dest as Uuid) ||
    (!samePage ? dstObjects[dest]?.type === 'frame' : !!src.shape(dest as Uuid));
  let droppedInteractions = 0;
  const unlinkedCopies = new Set<string>();
  const droppedRefs = { colors: 0, typographies: 0 };
  /** Custom font of another team → the family the copy uses ('' = unresolved) and where it is from. */
  const fonts = new Map<string, { family: string; kind: string }>();
  const tokenNames = new Set<string>();

  const records: ShapeRecord[] = [];
  for (const x of all) {
    const s = src.shape(x)!;
    const n = structuredClone(s) as ShapeRecord;
    const root = ids.includes(x);
    n.id = map(x) as ShapeRecord['id'];
    n.parentId = (root ? ROOT_ID : map(s.parentId)) as ShapeRecord['parentId'];
    n.frameId = (inSet.has(s.frameId as Uuid) ? map(s.frameId) : ROOT_ID) as ShapeRecord['frameId'];
    if (Array.isArray(s['shapes'])) n['shapes'] = [];
    if (mode === 'copy') delete n['useForThumbnail'];
    if (n['layoutGridCells']) {
      const cells = n['layoutGridCells'] as Record<string, Rec>;
      n['layoutGridCells'] = Object.fromEntries(
        Object.entries(cells).map(([k, c]) => [
          k,
          { ...c, shapes: ((c['shapes'] as Uuid[]) ?? []).map((sid) => map(sid)) },
        ]),
      );
    }
    if (Array.isArray(n['interactions'])) {
      const list = n['interactions'] as unknown as Rec[];
      const kept = list.filter(
        (i) => typeof i['destination'] !== 'string' || keepDest(i['destination'] as string),
      );
      droppedInteractions += list.length - kept.length;
      (n as Rec)['interactions'] = kept.map((i) =>
        typeof i['destination'] === 'string' ? { ...i, destination: map(i['destination']) } : i,
      );
    }
    if (mode === 'copy') copyComponentAttrs(n, s, x, root);
    if (root) {
      // what depended on the old parent (Penpot `generate-relocate` to the root)
      for (const [k, v] of Object.entries(layoutItemCleanup(s)))
        if (v === null) delete n[k];
        else n[k] = v;
      delete n['constraintsH'];
      delete n['constraintsV'];
      if (n.componentId && !isMain(n)) n.componentRoot = true;
    }
    if (cross) crossFileAttrs(n);
    if (n['appliedTokens'] && typeof n['appliedTokens'] === 'object')
      for (const t of Object.values(n['appliedTokens'] as Record<string, unknown>))
        if (typeof t === 'string') tokenNames.add(t);
    records.push(n);
  }

  function copyComponentAttrs(n: ShapeRecord, s: ShapeRecord, x: Uuid, root: boolean) {
    const mainRoot = asCopy.get(x);
    if (mainRoot) {
      // instantiate instead of a second main (`generate-duplicate-component-change`)
      n.shapeRef = x as ShapeRecord['shapeRef'];
      delete n.mainInstance;
      delete n.touched;
      delete n['variantId'];
      delete n['variantName'];
      if (mainRoot === x) {
        n.componentRoot = true;
        n.componentFile = compFileOf(s) as ShapeRecord['componentFile'];
      } else delete n.componentRoot;
      return;
    }
    if (regenMains.includes(x)) {
      n.componentId = regen.get(String(s.componentId)) as ShapeRecord['componentId'];
      n.componentFile = targetId as ShapeRecord['componentFile'];
      if (s['variantId'] && inSet.has(s['variantId'] as Uuid))
        (n as Rec)['variantId'] = map(s['variantId']);
      else {
        delete n['variantId'];
        delete n['variantName'];
      }
      return;
    }
    if (detached.has(x)) {
      delete n.shapeRef;
      delete n.touched;
      delete n.componentRoot;
      return;
    }
    // a copy of a component regenerated in this copy follows the new one
    const comp = n.componentId ? regen.get(String(n.componentId)) : undefined;
    if (comp) {
      n.componentId = comp as ShapeRecord['componentId'];
      n.componentFile = targetId as ShapeRecord['componentFile'];
    }
    if (n.shapeRef && inSet.has(n.shapeRef as Uuid) && copyOfRegen(x))
      n.shapeRef = map(n.shapeRef) as ShapeRecord['shapeRef'];
    if (n.componentId && !isMain(n) && !libs.has(compFileOf(n))) unlinkedCopies.add(compFileOf(n));
    if (!root && n.componentId && !isMain(n) && inSetComponent(x)) delete n.componentRoot;
    if (root && hasSwapGroup(n)) {
      // out of the copy it is swapped in, it copies its own component's main
      const main = compFileOf(s) === sourceFile.id && components[String(s.componentId)];
      if (!main)
        src.fail(
          `${src.describe(x)} is a swapped copy of a library's component inside another copy: copy the outer copy, or place the component there with components instantiate`,
        );
      n.shapeRef = main['mainInstanceId'] as ShapeRecord['shapeRef'];
      const touched = normalTouched(n);
      if (touched.length) n.touched = touched;
      else delete n.touched;
    }
  }

  /** `x` is part of a copy (its head at or above it) of a component regenerated here. */
  function copyOfRegen(x: Uuid): boolean {
    for (const a of [x, ...src.ancestors(x)]) {
      const s = src.shape(a);
      if (s?.componentId && !isMain(s)) return regen.has(String(s.componentId));
    }
    return false;
  }

  /** Some ancestor of `x` within the set is a component (main or copy). */
  function inSetComponent(x: Uuid): boolean {
    return src
      .ancestors(x)
      .some((a) => inSet.has(a) && (!!src.shape(a)?.componentId || inComponentCopy(src.shape(a))));
  }

  function crossFileAttrs(n: ShapeRecord) {
    // images: cloned into the target before sending (placeholder ids now)
    const placeholder = (id: string) => {
      for (const [k, v] of Object.entries(media)) if (v === id) return k;
      const p = dst.newId();
      media[p] = id;
      return p;
    };
    const walk = (v: unknown, key?: string): void => {
      if (Array.isArray(v)) {
        for (const x of v) walk(x);
        return;
      }
      if (!v || typeof v !== 'object') return;
      const o = v as Rec;
      if ((key === 'fillImage' || key === 'strokeImage') && typeof o['id'] === 'string')
        o['id'] = placeholder(o['id']);
      for (const k of Object.keys(o)) {
        if (/RefFile$|^refFile$/.test(k) && typeof o[k] === 'string' && !libs.has(o[k])) {
          const idKey = k === 'refFile' ? 'refId' : k.replace(/RefFile$/, 'RefId');
          if (k.startsWith('typography')) droppedRefs.typographies++;
          else droppedRefs.colors++;
          delete o[k];
          delete o[idKey];
          continue;
        }
        walk(o[k], k);
      }
    };
    walk(n);
    if (n.type === 'image') {
      const meta = n['metadata'] as unknown as Rec | undefined;
      if (meta && typeof meta['id'] === 'string') meta['id'] = placeholder(meta['id']);
    }
    // custom fonts are a team's: another team's become the target's of that family
    if (n.type === 'text' && cross?.source.teamId !== dst.original.teamId) {
      let changed = false;
      const fix = (v: unknown): void => {
        if (Array.isArray(v)) return v.forEach(fix);
        if (!v || typeof v !== 'object') return;
        const o = v as Rec;
        const fontId = o['fontId'];
        if (
          typeof fontId === 'string' &&
          fontId.startsWith('custom-') &&
          !cross?.fontCatalog?.byId.has(fontId)
        ) {
          if (cross?.fontCatalog) {
            const r = resolveFont(
              {
                family: String(o['fontFamily'] ?? ''),
                weight: o['fontWeight'] as string,
                style: o['fontStyle'] as string,
              },
              cross.fontCatalog,
            );
            fonts.set(String(o['fontFamily']), {
              family: r.fontFamily,
              kind: r.fontId.startsWith('custom-')
                ? "this team's own"
                : r.fontId.startsWith('gfont-')
                  ? 'a Google font'
                  : 'a Penpot font',
            });
            Object.assign(o, {
              fontId: r.fontId,
              fontFamily: r.fontFamily,
              fontVariantId: r.fontVariantId,
              fontWeight: r.fontWeight,
              fontStyle: r.fontStyle,
            });
            delete o['typographyRefId'];
            delete o['typographyRefFile'];
            changed = true;
          } else fonts.set(String(o['fontFamily']), { family: '', kind: '' });
        }
        for (const k of Object.keys(o)) if (k !== 'positionData') fix(o[k]);
      };
      fix(n['content']);
      // measured again in the target's fonts
      if (changed) delete n['positionData'];
    }
  }

  // --- position ---------------------------------------------------------------
  if (place.parent === undefined && (place.x !== undefined || place.y !== undefined)) {
    const roots = records.filter((r) => r.parentId === ROOT_ID);
    const x0 = Math.min(...roots.map((r) => (r.selrect as unknown as { x: number }).x));
    const y0 = Math.min(...roots.map((r) => (r.selrect as unknown as { y: number }).y));
    const dx = place.x !== undefined ? place.x - x0 : 0;
    const dy = place.y !== undefined ? place.y - y0 : 0;
    if (dx || dy)
      for (const n of records) {
        Object.assign(n, moveShape(n as unknown as StoredGeometry, dx, dy));
        if (n.type === 'text' && Array.isArray(n['positionData']))
          (n as Rec)['positionData'] = (n['positionData'] as unknown as Rec[]).map((e) => ({
            ...e,
            x: (e['x'] as number) + dx,
            y: (e['y'] as number) + dy,
          }));
      }
  }

  // what the source page had, before a move takes it away
  const srcPage = structuredClone({
    flows: (src.work.data.pagesIndex[src.pageId] as unknown as Rec)['flows'] ?? {},
    guides: (src.work.data.pagesIndex[src.pageId] as unknown as Rec)['guides'] ?? {},
  }) as Rec;
  const movedMains = mode === 'move' ? all.filter((x) => isMain(src.shape(x))) : [];
  const boxBefore = new Map<Uuid, Rec>();
  for (const x of all)
    if (src.shape(x)?.type === 'frame')
      boxBefore.set(x, structuredClone(src.shape(x)!.selrect) as unknown as Rec);

  // --- source cleanup (move): before the target sees the ids ---------------
  if (mode === 'move') removeFromSource(src, dst, ids, inSet);

  // --- add to the target -----------------------------------------------------
  const roots = ids.map((id) => idsMap.get(id)!);
  const atRoot = place.parent === undefined;
  let index = atRoot ? placementIndex(dst, ROOT_ID, place, []) : null;
  for (const n of records) {
    const root = n.parentId === ROOT_ID;
    dst.emit({
      type: 'add-obj',
      pageId: dst.pageId,
      id: n.id,
      obj: n,
      parentId: n.parentId,
      frameId: n.frameId,
      index: root && index !== null ? index++ : null,
    } as unknown as Change);
  }
  // new components (`generate-add-component-changes`)
  for (const x of regenMains) {
    const s = src.shape(x)!;
    const comp = components[String(s.componentId)] ?? {};
    const n = records.find((r) => r.id === map(x))!;
    const add: Rec = {
      type: 'add-component',
      id: n.componentId,
      name: comp['name'] ?? s.name,
      path: comp['path'] ?? '',
      mainInstanceId: n.id,
      mainInstancePage: dst.pageId,
    };
    if (n['variantId']) {
      add['variantId'] = n['variantId'];
      if (comp['variantProperties'])
        add['variantProperties'] = structuredClone(comp['variantProperties']);
    }
    dst.emit(add as unknown as Change);
  }
  if (!atRoot) {
    reparent(dst, roots, place.parent!, place, { x: place.x, y: place.y });
  }

  // --- flows and guides --------------------------------------------------------
  const dstPage = () => dst.work.data.pagesIndex[dst.pageId] as unknown as Rec;
  const sameSpot = !samePage && mode === 'move';
  for (const f of Object.values((srcPage['flows'] ?? {}) as Record<string, Rec>)) {
    if (!inSet.has(f['startingFrame'] as Uuid)) continue;
    const used = new Set(
      Object.values((dstPage()['flows'] ?? {}) as Record<string, Rec>).map((x) =>
        String(x['name']),
      ),
    );
    // a copy starts "Flow N" (`generate-duplicate-flows`); a moved flow keeps its name
    const name = sameSpot
      ? uniqueName(String(f['name']), used, (k) => ` ${k}`)
      : uniqueName('Flow', used, (k) => ` ${k}`, true);
    const id =
      sameSpot && !(dstPage()['flows'] as Rec | undefined)?.[f['id'] as string]
        ? (f['id'] as Uuid)
        : dst.newId();
    dst.emit({
      type: 'set-flow',
      pageId: dst.pageId,
      id,
      params: { id, name, startingFrame: map(f['startingFrame']) },
    } as Change);
    dst.warn(
      sameSpot
        ? `flow "${String(f['name'])}" moved with ${src.describe(f['startingFrame'] as Uuid)}${name !== f['name'] ? ` (renamed "${name}": the name was taken on ${where})` : ''}`
        : `flow "${name}" starts at the copy of ${src.describe(f['startingFrame'] as Uuid)} (as Penpot)`,
    );
  }
  for (const g of Object.values((srcPage['guides'] ?? {}) as Record<string, Rec>)) {
    if (!inSet.has(g['frameId'] as Uuid)) continue;
    const taken = !!(dstPage()['guides'] as Rec | undefined)?.[g['id'] as string];
    const id = sameSpot && !taken ? (g['id'] as Uuid) : dst.newId();
    // the guide follows its board (moved by x / y, or by its new parent's layout later)
    const before = boxBefore.get(g['frameId'] as Uuid);
    const after = dst.shape(map(g['frameId']) as Uuid)?.selrect as unknown as Rec | undefined;
    const k = g['axis'] === 'x' ? 'x' : 'y';
    const d = before && after ? (after[k] as number) - (before[k] as number) : 0;
    dst.emit({
      type: 'set-guide',
      pageId: dst.pageId,
      id,
      params: {
        ...g,
        id,
        axis: g['axis'],
        position: (g['position'] as number) + d,
        frameId: map(g['frameId']),
      },
    } as Change);
  }

  // --- moved mains: their components point at the new page -----------------
  if (mode === 'move') {
    for (const x of movedMains) {
      const s = records.find((r) => r.id === x)!;
      const comp = components[String(s.componentId)];
      if (!comp || comp['mainInstanceId'] !== x || comp['mainInstancePage'] !== src.pageId)
        continue;
      const mod: Rec = {
        type: 'mod-component',
        id: comp['id'] ?? s.componentId,
        name: comp['name'],
        path: comp['path'] ?? '',
        mainInstanceId: x,
        mainInstancePage: dst.pageId,
      };
      if (comp['annotation'] != null) mod['annotation'] = comp['annotation'];
      if (comp['variantId']) mod['variantId'] = comp['variantId'];
      if (comp['variantProperties'] != null)
        mod['variantProperties'] = structuredClone(comp['variantProperties']);
      dst.emit(mod as unknown as Change);
    }
  }

  // --- warnings --------------------------------------------------------------
  const asCopyRoots = [...new Set(asCopy.values())];
  if (asCopyRoots.length)
    dst.warn(
      `${asCopyRoots.map((m) => src.describe(m)).join(', ')} ${asCopyRoots.length > 1 ? 'are main components' : 'is a main component'}: ${cross ? 'the file links its library, so ' : ''}the copy is a copy of ${asCopyRoots.length > 1 ? 'them' : 'it'}, not a second main (as Penpot's paste)`,
    );
  if (regenMains.length) {
    const sets = regenMains.some((m) => src.shape(m)?.['variantId']);
    dst.warn(
      `${regenMains.length} main component(s) (${regenMains
        .slice(0, 4)
        .map((m) => src.describe(m))
        .join(
          ', ',
        )}) became new ${cross ? 'local ' : ''}components of ${cross ? `file "${dst.original.name}"` : 'this file'}${sets ? ' (variant sets become new sets)' : ''}${cross ? `: ${sourceFile.name === dst.original.name ? 'the source' : `"${sourceFile.name}"`} is not a library this file links, so its components are unknown here (as Penpot's paste)` : ''}`,
    );
  }
  if (detached.size)
    dst.warn(
      `${detached.size} layer(s) copied from inside a component copy are plain layers in the copy (as Penpot's paste)`,
    );
  if (droppedInteractions)
    dst.warn(
      `${droppedInteractions} interaction(s) led to boards that stay behind (not on ${where}): dropped, as Penpot's paste (add-interaction recreates them)`,
    );
  if (cross) {
    if (unlinkedCopies.size)
      dst.warn(
        `component copies of ${[...unlinkedCopies].map((f) => (f === sourceFile.id ? `"${sourceFile.name}" ${f}` : f)).join(', ')} keep their link to that file, which "${dst.original.name}" does not link: they look the same but do not follow their main (as Penpot's paste). To keep them in sync, publish that file as a library and link it (library publish / link); to make them plain layers, components detach`,
      );
    if (droppedRefs.colors || droppedRefs.typographies)
      dst.warn(
        `${[droppedRefs.colors ? `${droppedRefs.colors} colour` : '', droppedRefs.typographies ? `${droppedRefs.typographies} typography` : ''].filter(Boolean).join(' and ')} reference(s) to libraries "${dst.original.name}" does not link were dropped; the values are kept (to keep them, link the library to that file first with the library tool, op link)`,
      );
    const missing = [...tokenNames].filter((t) => !hasToken(dst.original, t));
    if (missing.length)
      dst.warn(
        `${missing.length} applied token(s) are not in "${dst.original.name}" (${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ', …' : ''}): the layers keep the names and their current values; create them (tokens create-token / import-dtcg) for the values to follow`,
      );
    for (const [from, to] of fonts)
      dst.warn(
        to.family
          ? `font "${from}" is a custom font of another team: ${from === to.family ? `the copy uses "${to.family}", ${to.kind}` : `replaced by "${to.family}", ${to.kind} (upload it to this team, upload_media, and set fontFamily back)`}`
          : `font "${from}" is a custom font of another team; this team may not have it (upload it with upload_media)`,
      );
    const n = Object.keys(media).length;
    if (n)
      dst.warn(
        `${n} image(s) copied into "${dst.original.name}" (its own media, cloned as the write is sent)`,
      );
  }
  return { roots, media };
}

function hasToken(file: ReplicaFile, name: string): boolean {
  return !!effectiveTokensLib(file)?.sets.some((s) => s.tokens.some((t) => t.name === name));
}

/** The moved layers leave `src`'s page as a delete would (`generate-delete-shapes`), minus the component deletion. */
function removeFromSource(src: PlanContext, dst: PlanContext, ids: Uuid[], gone: Set<Uuid>): void {
  // interactions of the page's other layers that led to a moved board
  const c = deleteCleanupOf(src.work.data.pagesIndex[src.pageId], gone);
  for (const x of c.interactions) {
    src.mod(x.id, { interactions: x.interactions });
    src.warn(
      `removed ${x.removed} interaction(s) of ${src.describe(x.id)} that led to a board moved to page "${dst.pageName()}" (interactions link boards of one page)`,
    );
  }
  for (const f of c.flows)
    src.emit({ type: 'set-flow', pageId: src.pageId, id: f['id'] as Uuid, params: null } as Change);
  for (const g of c.guides)
    src.emit({
      type: 'set-guide',
      pageId: src.pageId,
      id: g['id'] as Uuid,
      params: null,
    } as Change);
  const parents = [...new Set(ids.map((id) => src.need(id).parentId as Uuid))];
  for (const id of ids) {
    const p = src.parentOf(id);
    if (
      p &&
      p['maskedGroup'] === true &&
      src.children(p.id as Uuid)[0] === id &&
      !gone.has(p.id as Uuid)
    ) {
      src.mod(p.id as Uuid, { maskedGroup: false });
      src.warn(
        `${src.describe(p.id as Uuid)} lost its mask (${src.describe(id)}) and is now a plain group`,
      );
    }
  }
  const empty = emptyGroupsAfter(src, ids, null);
  for (const p of parents) freeGridCells(src, p, ids);
  for (const id of ids) src.emit({ type: 'del-obj', pageId: src.pageId, id } as Change);
  for (const e of empty) {
    if (!src.shape(e)) continue;
    src.warn(`group ${src.describe(e)} was left empty and was deleted (Penpot does the same)`);
    src.emit({ type: 'del-obj', pageId: src.pageId, id: e } as Change);
  }
  const live = parents.filter((p) => src.shape(p));
  for (const p of live) fixFlexSizing(src, p);
  regObjects(src, live);
}
