/**
 * Library sync: what the Penpot editor writes in a file when its "library
 * updated" notice is accepted (or a library is synced from the libraries
 * dialog): every shape of the file that uses a component, colour or
 * typography of that library takes the library's current version.
 *
 * Spec (read only): `generate-sync-file-changes` → `generate-sync-file` /
 * `generate-sync-container` / `generate-sync-shape` in
 * `common/logic/libraries.cljc`, `sync-colors` in `common/types/library.cljc`
 * (`process-shape-colors` in `types/shape.cljc`), and the `sync-file` event
 * in `frontend/…/workspace/libraries.cljs`. In order, over every page:
 *
 * 1. components: every shape that is a copy of a component of the library
 *    (`componentFile` = library), deepest first, that is a direct copy of it,
 *    gets Penpot's normal sync (`generate-sync-shape-direct`, reset false:
 *    touched groups kept, children added / removed / reordered, swapped
 *    copies kept, applied tokens per untouched group). A component deleted
 *    in the library is synced against the shapes its record stores, as
 *    Penpot does; one gone from the library leaves its copies alone.
 * 2. colours: every fill, stroke, shadow, grid and text node colour that
 *    references a library colour takes its colour / opacity / gradient /
 *    image; a reference to a colour the library no longer has is detached.
 *    Written without `ignoreTouched`, as the editor (the backend marks a
 *    copy's group touched when the value changes).
 * 3. typographies: text nodes that reference a library typography take its
 *    record (but its id and name: Penpot's merge) and the text loses its
 *    position data; a reference to a typography the library no longer has
 *    is detached.
 *
 * Deliberate differences (docs/penpot-deviations.md): each pass reads the
 * file as the previous one left it (Penpot computes the colour and
 * typography passes on the file before the component pass, so a copy whose
 * main switched colours gets the old one back, touched); the typography
 * pass does not mark copies touched (Penpot's, on that stale content plus
 * the merged `modifiedAt`, touches every copy text in the typography); a
 * text node referencing another file's typography is left alone (Penpot's
 * pass detaches it); shapes kept inside deleted components of the file are
 * not synced (warned).
 *
 * The cascade the editor runs after the sync commit (copies nested in the
 * file's own mains changed → their copies synced, flex boards laid out, the
 * changed mains touched) is `executeWrite`'s, as after any write.
 */
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { deepEqual } from '../apply/util.ts';
import { pruneNoopChanges } from '../layout/engine.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { PlanBuilder } from './builder.ts';
import {
  ComponentError,
  componentsOf,
  findContentRef,
  getChildrenIds,
  componentFullName,
  getComponent,
  getParentIds,
  inCopy,
  libraryMap,
  type Libraries,
  type Objects,
  type Rec,
  type ShapeRecord,
} from './model.ts';
import { attrsOf, syncShapeDirect, type SyncedCopy } from './sync.ts';
import type { FontCatalog } from '@penpot-tools/penpot-text';
import { propagateInto } from '../tokens/apply.ts';
import { PlanBuilder as TokenPlanBuilder } from '../tokens/plan.ts';
import { effectiveTokensLib } from '../tokens/source.ts';

export type LibraryAssetKind = 'components' | 'colors' | 'typographies';

export interface LibrarySyncOptions {
  /**
   * The libraries to sync from, in order (default: every file in
   * `libraries` other than `file`).
   */
  libraryIds?: readonly Uuid[];
  /** Asset kinds to sync (default all three, as the editor's notice). */
  assets?: readonly LibraryAssetKind[];
  /**
   * Only the copies of these components (Penpot `sync-file` with an
   * `asset-id`: what `update-component` runs after a library main changed).
   */
  componentIds?: readonly Uuid[];
  /**
   * Re-resolve the applied tokens of the layers the sync changed with this
   * file's own tokens (default true: the editor's notice runs
   * `propagate-workspace-tokens` after its sync, so copies show the file's
   * token values, not the library's).
   */
  propagateTokens?: boolean;
  /** Fonts for typography tokens (default: Penpot's builtin + Google fonts). */
  catalog?: FontCatalog;
}

/** What one library's sync changes in the file. */
export interface LibrarySyncReport {
  libraryId: Uuid;
  libraryName: string;
  /** Copy heads whose sync changed something. */
  copies: SyncedCopy[];
  /** Components (names) whose copies changed. */
  components: string[];
  /** Layers whose colour references were rewritten. */
  colors: number;
  /** Texts whose typography references were rewritten. */
  typographies: number;
  /** References to colours / typographies the library no longer has, detached. */
  detached: number;
  /** Copies of components the library no longer has (left as they are). */
  missing: number;
  /** Components deleted in the library whose copies were synced against their stored shapes. */
  deleted: string[];
}

export interface LibrarySyncPlan extends WritePlan {
  librarySync: LibrarySyncReport[];
}

const ALL: readonly LibraryAssetKind[] = ['components', 'colors', 'typographies'];

/**
 * Plan the sync of `file` from its libraries (pure). `libraries` holds the
 * replicas of every library the file links (`get-file-libraries`, indirect
 * ones included: nested copies may come from them).
 */
export function planLibrarySync(
  file: ReplicaFile,
  libraries: Libraries,
  opts: LibrarySyncOptions = {},
): LibrarySyncPlan {
  const b = new PlanBuilder(file);
  const libs = libraryMap(b.scratch, libraries);
  const ids = opts.libraryIds ?? [...libs.keys()].filter((id) => id !== file.id);
  const kinds = new Set(opts.assets ?? ALL);
  const reports: LibrarySyncReport[] = [];
  const tracked = new Map<LibrarySyncReport, Tracked>();
  for (const libId of ids) {
    if (libId === file.id)
      throw new ComponentError(
        'a file is not synced from itself (its own copies follow their mains on every write)',
      );
    const lib = libs.get(libId);
    if (!lib) throw new ComponentError(`library ${libId} was not loaded`);
    const r: LibrarySyncReport = {
      libraryId: libId,
      libraryName: lib.name ?? libId,
      copies: [],
      components: [],
      colors: 0,
      typographies: 0,
      detached: 0,
      missing: 0,
      deleted: [],
    };
    const t: Tracked = { colors: new Set(), typographies: new Set(), copies: new Map() };
    tracked.set(r, t);
    if (kinds.has('components'))
      syncComponents(
        b,
        libs,
        lib,
        r,
        t,
        opts.componentIds ? new Set(opts.componentIds) : undefined,
      );
    if (kinds.has('colors')) syncColors(b, lib, r, t);
    if (kinds.has('typographies')) syncTypographies(b, lib, r, t);
    warnDeletedContainers(b, libId, r);
    reports.push(r);
  }
  if (opts.propagateTokens !== false) propagateSyncedTokens(b, opts.catalog);
  const plan = withoutNetNoops(file, b, reports, tracked);
  const names = new Map<Uuid, string>();
  for (const r of reports)
    for (const c of r.copies) {
      const comp = getComponent(libs.get(r.libraryId), c.componentId, true);
      if (comp) names.set(c.componentId, componentFullName(comp));
    }
  const copies = reports.flatMap((r) => r.copies);
  return {
    ...plan,
    ...(copies.length
      ? {
          copySync: {
            copies,
            components: [...names].map(([id, name]) => ({ id, name })),
          },
        }
      : {}),
    librarySync: reports,
  };
}

/** What each pass touched, to recount after net no-ops are dropped. */
interface Tracked {
  colors: Set<string>;
  typographies: Set<string>;
  /** Copy head → its component's name, and whether the library deleted it. */
  copies: Map<string, { name: string; deleted: boolean }>;
}

/**
 * The plan without the attribute sets whose net effect is nothing, and the
 * reports recounted on what is left. The passes can undo each other: the
 * component pass gives a copy text its main's nodes, which lack the
 * server's `modifiedAt` stamp of the typography, and the typography pass
 * puts it back; a file already in sync must plan nothing.
 */
function withoutNetNoops(
  file: ReplicaFile,
  b: PlanBuilder,
  reports: LibrarySyncReport[],
  tracked: Map<LibrarySyncReport, Tracked>,
): WritePlan {
  const pruned = pruneNoopChanges(file, b.changes, new Set(b.changes), applyChanges);
  const same = (pageId: Uuid, id: Uuid, attr: string) =>
    deepEqual(
      (file.data.pagesIndex[pageId]?.objects as unknown as Objects | undefined)?.[id]?.[attr],
      (pruned.post.data.pagesIndex[pageId]?.objects as unknown as Objects | undefined)?.[id]?.[
        attr
      ],
    );
  // a text whose content ends as it was keeps its laid-out glyphs
  const changes: Change[] = [];
  for (const c of pruned.changes) {
    const r = c as unknown as Rec;
    if (r['type'] !== 'mod-obj') {
      changes.push(c);
      continue;
    }
    const pageId = r['pageId'] as Uuid;
    const id = r['id'] as Uuid;
    const ops = (r['operations'] as Rec[]).filter(
      (op) => !(op['attr'] === 'positionData' && op['val'] === null && same(pageId, id, 'content')),
    );
    if (ops.length) changes.push({ ...r, operations: ops } as unknown as Change);
  }
  const out = new PlanBuilder(file);
  out.emit(...changes);
  for (const w of b.warnings) out.warn(w);
  const plan = out.finish();
  const live = new Set<string>();
  for (const c of changes as unknown as Rec[]) if (c['id']) live.add(String(c['id']));
  for (const r of reports) {
    const t = tracked.get(r)!;
    r.colors = [...t.colors].filter((id) => live.has(id)).length;
    r.typographies = [...t.typographies].filter((id) => live.has(id)).length;
    // each copy reports what is left of its changes (the passes' sum overstates it)
    r.copies = r.copies.flatMap((c) => {
      const ids = new Set<string>();
      for (const f of [pruned.post, file]) {
        const objects = (f.data.pagesIndex[c.pageId]?.objects ?? {}) as unknown as Objects;
        if (objects[c.copyId])
          for (const id of [c.copyId, ...getChildrenIds(objects, c.copyId)]) ids.add(id);
      }
      const own = changes.filter((x) => {
        const rec = x as unknown as Rec;
        const id = rec['type'] === 'mov-objects' ? rec['parentId'] : rec['id'];
        return typeof id === 'string' && ids.has(id);
      });
      return own.length ? [{ ...c, attrs: attrsOf(own) }] : [];
    });
    const kept = r.copies.map((c) => t.copies.get(c.copyId)!).filter(Boolean);
    r.components = [...new Set(kept.map((k) => k.name))];
    r.deleted = [...new Set(kept.filter((k) => k.deleted).map((k) => k.name))];
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

function syncComponents(
  b: PlanBuilder,
  libs: Map<Uuid, ReplicaFile>,
  lib: ReplicaFile,
  r: LibrarySyncReport,
  t: Tracked,
  only?: ReadonlySet<Uuid>,
): void {
  const missing = new Set<Uuid>();
  for (const pageId of b.scratch.data.pages) {
    const objects = b.objects(pageId);
    // Penpot `uses-library-components?`, deepest first.
    const heads = Object.values(objects)
      .filter(
        (s) =>
          !!s.componentId &&
          s.componentFile === lib.id &&
          (!only || only.has(s.componentId as Uuid)),
      )
      .map((s) => ({ id: s.id as Uuid, depth: getParentIds(objects, s.id as Uuid).length }))
      .sort((x, y) => y.depth - x.depth);
    for (const { id } of heads) {
      const cur = b.objects(pageId)[id];
      if (!cur || !inCopy(cur)) continue;
      const comp = getComponent(lib, cur.componentId as Uuid, true);
      if (!comp) {
        missing.add(id);
        continue;
      }
      // Penpot `direct-copy?`: the shape it copies is in that component's
      // main (a nested copy follows its outer copy's sync instead).
      const ref = findContentRef(libs, b.objects(pageId), cur, true);
      if (!ref || ref.container.component.id !== comp.id) continue;
      const start = b.changes.length;
      syncShapeDirect(b, libs, pageId, id, false, true);
      const added = b.changes.slice(start);
      if (!added.length) continue;
      r.copies.push({ pageId, copyId: id, componentId: comp.id, attrs: attrsOf(added) });
      t.copies.set(id, { name: componentFullName(comp), deleted: !!comp.deleted });
    }
  }
  // the components, deleted and counts are recounted by `withoutNetNoops`
  r.missing = missing.size;
}

// ---------------------------------------------------------------------------
// Colours (Penpot `sync-colors` over `process-shape-colors`)
// ---------------------------------------------------------------------------

interface LibColor {
  color?: string;
  opacity?: number;
  gradient?: unknown;
  image?: unknown;
}

const withoutNils = (o: Rec): Rec =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

/** One colour holder (`fill`, `stroke`, a shadow's / grid's `color`) after the sync, or the same object. */
type Sync = (item: Rec) => Rec;

function colorSyncers(lib: ReplicaFile, counter: { detached: number }) {
  const colors = ((lib.data as unknown as Rec)['colors'] ?? {}) as Record<string, LibColor>;
  const fill: Sync = (f) => {
    if (f['fillColorRefFile'] !== lib.id) return f;
    const c = colors[f['fillColorRefId'] as string];
    if (!c) {
      counter.detached++;
      const { fillColorRefId: _i, fillColorRefFile: _f, ...rest } = f;
      return rest;
    }
    return withoutNils({
      ...f,
      fillColor: c.color,
      fillOpacity: c.opacity,
      fillColorGradient: c.gradient,
      fillImage: c.image,
    });
  };
  const stroke: Sync = (s) => {
    if (s['strokeColorRefFile'] !== lib.id) return s;
    const c = colors[s['strokeColorRefId'] as string];
    if (!c) {
      counter.detached++;
      const { strokeColorRefId: _i, strokeColorRefFile: _f, ...rest } = s;
      return rest;
    }
    return withoutNils({
      ...s,
      strokeColor: c.color,
      strokeOpacity: c.opacity,
      strokeColorGradient: c.gradient,
      strokeImage: c.image,
    });
  };
  /** A shadow's colour: `{color, opacity, gradient?, refId, refFile}`. */
  const shadowColor: Sync = (col) => {
    if (col['refFile'] !== lib.id) return col;
    const c = colors[col['refId'] as string];
    if (!c) {
      counter.detached++;
      const { refId: _i, refFile: _f, ...rest } = col;
      return rest;
    }
    return withoutNils({ ...col, color: c.color, opacity: c.opacity, gradient: c.gradient });
  };
  /**
   * A grid's colour: Penpot reads its reference from `id` / `fileId`
   * (`grid->color`) and detaches `refId` / `refFile` (which it never has).
   */
  const gridColor: Sync = (col) => {
    if (col['fileId'] !== lib.id) return col;
    const c = colors[col['id'] as string];
    if (!c) {
      if (!('refId' in col) && !('refFile' in col)) return col;
      counter.detached++;
      const { refId: _i, refFile: _f, ...rest } = col;
      return rest;
    }
    return withoutNils({ ...col, color: c.color, opacity: c.opacity, gradient: c.gradient });
  };
  return { fill, stroke, shadowColor, gridColor };
}

const mapList = (v: unknown, f: Sync): unknown =>
  Array.isArray(v)
    ? (v as unknown[]).map((x) => (x && typeof x === 'object' ? f(x as Rec) : x))
    : v;

/** Penpot `transform-nodes` over every node of a text content (root, paragraph sets, paragraphs, leaves). */
function mapAllNodes(content: unknown, f: (node: Rec) => Rec): unknown {
  const walk = (node: unknown): unknown => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
    const n = node as Rec;
    const out: Rec = Array.isArray(n['children'])
      ? { ...n, children: (n['children'] as unknown[]).map(walk) }
      : { ...n };
    const isNode = typeof n['type'] === 'string' || typeof n['text'] === 'string';
    return isNode ? f(out) : out;
  };
  return walk(content);
}

function syncColors(b: PlanBuilder, lib: ReplicaFile, r: LibrarySyncReport, t: Tracked): void {
  const counter = { detached: 0 };
  const s = colorSyncers(lib, counter);
  const textNode = (n: Rec): Rec => {
    let out = n;
    if (Array.isArray(n['fills'])) out = { ...out, fills: mapList(n['fills'], s.fill) };
    if (Array.isArray(n['strokes'])) out = { ...out, strokes: mapList(n['strokes'], s.stroke) };
    return out;
  };
  for (const pageId of b.scratch.data.pages) {
    for (const shape of Object.values(b.objects(pageId))) {
      if (!JSON.stringify(shape).includes(lib.id)) continue;
      const patch: Rec = {};
      const set = (attr: string, next: unknown) => {
        if (!deepEqual(next ?? null, shape[attr] ?? null)) patch[attr] = next;
      };
      if (Array.isArray(shape['fills'])) set('fills', mapList(shape['fills'], s.fill));
      if (Array.isArray(shape['strokes'])) set('strokes', mapList(shape['strokes'], s.stroke));
      if (Array.isArray(shape['shadow']))
        set(
          'shadow',
          mapList(shape['shadow'], (sh) =>
            sh['color'] && typeof sh['color'] === 'object'
              ? { ...sh, color: s.shadowColor(sh['color'] as Rec) }
              : sh,
          ),
        );
      if (Array.isArray(shape['grids']))
        set(
          'grids',
          mapList(shape['grids'], (g) => {
            const params = g['params'] as Rec | undefined;
            const col = params?.['color'] as Rec | undefined;
            return col ? { ...g, params: { ...params, color: s.gridColor(col) } } : g;
          }),
        );
      if (shape.type === 'text' && shape['content']) {
        set('content', mapAllNodes(shape['content'], textNode));
        // Our renderer reads the glyph runs' fills: they follow (Penpot
        // leaves them for the editor to lay out again).
        if ('content' in patch && Array.isArray(shape['positionData']))
          patch['positionData'] = mapList(shape['positionData'], textNode);
      }
      if (b.setAttrs(pageId, shape.id as Uuid, patch)) t.colors.add(shape.id as string);
    }
  }
  r.detached += counter.detached;
}

// ---------------------------------------------------------------------------
// Typographies
// ---------------------------------------------------------------------------

function syncTypographies(
  b: PlanBuilder,
  lib: ReplicaFile,
  r: LibrarySyncReport,
  t: Tracked,
): void {
  const typos = ((lib.data as unknown as Rec)['typographies'] ?? {}) as Record<string, Rec>;
  for (const pageId of b.scratch.data.pages) {
    for (const shape of Object.values(b.objects(pageId))) {
      if (shape.type !== 'text' || !shape['content']) continue;
      if (!JSON.stringify(shape['content']).includes(lib.id)) continue;
      let detached = 0;
      const next = mapAllNodes(shape['content'], (n) => {
        if (!n['typographyRefId'] || n['typographyRefFile'] !== lib.id) return n;
        const t = typos[n['typographyRefId'] as string];
        if (!t) {
          detached++;
          const { typographyRefId: _i, typographyRefFile: _f, ...rest } = n;
          return rest;
        }
        // Penpot `(merge node (dissoc typography :name :id))`: its `path`
        // and `modifiedAt` land in the node too.
        const { id: _i, name: _n, ...attrs } = t;
        return { ...n, ...structuredClone(attrs) };
      });
      if (deepEqual(next, shape['content'])) continue;
      // `ignoreTouched` (deliberate): the editor writes it as an edit, on
      // the content it read before the component pass, so every copy text
      // in the typography ends with `content-group` touched.
      b.ops(pageId, shape.id as Uuid, [
        { type: 'set', attr: 'content', val: structuredClone(next), ignoreTouched: true },
        { type: 'set', attr: 'positionData', val: null, ignoreTouched: true },
      ]);
      t.typographies.add(shape.id as string);
      r.detached += detached;
    }
  }
}

// ---------------------------------------------------------------------------
// Deleted components of the file
// ---------------------------------------------------------------------------

/**
 * The editor's notice runs `propagate-workspace-tokens` on the whole file
 * after the sync; ours re-resolves only the layers the sync changed (the
 * rest is the tokens tool's business), with `ignoreTouched` as Penpot.
 */
function propagateSyncedTokens(b: PlanBuilder, catalog: FontCatalog | undefined): void {
  if (!effectiveTokensLib(b.scratch)?.sets?.length) return;
  const ids = new Set<string>();
  for (const c of b.changes as unknown as Rec[])
    if (c['type'] === 'mod-obj' || c['type'] === 'add-obj') ids.add(String(c['id']));
  if (!ids.size) return;
  const tb = new TokenPlanBuilder(b.scratch);
  propagateInto(tb, { shapeIds: ids, ...(catalog ? { catalog } : {}) });
  b.emit(...tb.changes);
  for (const w of tb.warnings) b.warn(w);
}

/**
 * Penpot also syncs the shapes the file's deleted components store
 * (`object-containers-seq`); the engine writes pages only. Warned, so a
 * restore that brings them back stale is no surprise.
 */
function warnDeletedContainers(b: PlanBuilder, libId: Uuid, r: LibrarySyncReport): void {
  let n = 0;
  for (const c of Object.values(componentsOf(b.scratch))) {
    if (!c.deleted || !c.objects) continue;
    for (const s of Object.values(c.objects as Objects) as ShapeRecord[])
      if (JSON.stringify(s).includes(libId)) n++;
  }
  if (n)
    b.warn(
      `${n} layer(s) stored in deleted components of this file use library "${r.libraryName}" and were not synced (Penpot syncs them; restoring such a component brings them back as they were)`,
    );
}
