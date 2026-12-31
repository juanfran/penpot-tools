/**
 * `planPages(file, ops)`: page-level edits as one {@link WritePlan}, plus thin
 * file helpers over the client. Spec (read, re-implemented):
 * `create-page`, `duplicate-page`, `delete-page`, `rename-page` in Penpot's
 * `frontend/src/app/main/data/workspace/pages.cljs`, `generate-unique-name`
 * in `common/files/helpers.cljc`.
 */
import { cloneFile } from '../clone-file.ts';
import { randomUUID } from 'node:crypto';
import type { Change } from '@penpot-tools/penpot-model';
import {
  getChildrenIds,
  indexToLandAt,
  ROOT_ID,
  type Objects,
  type ShapeRecord,
} from '../apply/util.ts';
import type { PenpotClient } from '../client/client.ts';
import { captureEntityPrecondition } from '../preconditions.ts';
import { applyChanges } from '../apply/index.ts';
import { checkPluginData, pluginDataEdits } from '../plugin-data.ts';
import { finalizePlan, PlanError, runLabelled } from '../ops/context.ts';
import type { Precondition, ReplicaFile, Uuid, WritePlan } from '../types.ts';

type Rec = Record<string, unknown>;

export type PageOp =
  | { op: 'create'; name?: string; index?: number; id?: Uuid }
  | { op: 'rename'; pageId: Uuid; name: string }
  | { op: 'duplicate'; pageId: Uuid; name?: string; index?: number }
  | { op: 'delete'; pageId: Uuid; force?: boolean }
  | { op: 'move'; pageId: Uuid; index: number }
  | { op: 'set-background'; pageId: Uuid; color: string | null }
  | {
      op: 'add-guide';
      pageId: Uuid;
      axis: 'x' | 'y';
      /** Page coordinate; with `board`, relative to the board's left (x) / top (y) edge. */
      position: number;
      /** A board the guide belongs to (it moves with it, goes with it): id, name or path ("Screen / Card"). */
      board?: string;
      color?: string | null;
      id?: Uuid;
    }
  | {
      op: 'update-guide';
      pageId: Uuid;
      id: Uuid;
      position?: number;
      board?: string | null;
      color?: string | null;
    }
  | { op: 'remove-guide'; pageId: Uuid; id?: Uuid; board?: string; all?: boolean }
  | {
      op: 'set-plugin-data';
      /**
       * `page` (default: `pageId`), the whole `file`, or a local library
       * `color` / `typography` / `component` (`id`).
       */
      scope?: 'page' | 'file' | 'color' | 'typography' | 'component';
      pageId?: Uuid;
      /** The library entry (scope color / typography / component). */
      id?: Uuid;
      /** Namespace → key → value: a plain namespace is the shared one plugins read (`plugin-data.ts`). */
      pluginData: Record<string, Record<string, string | null>>;
    };

export interface PagesPlan extends WritePlan {
  /** Per op: the page it acted on (the new page for create/duplicate). */
  pages: Uuid[];
  /** Per op: one line saying what it did, with the names after the op. */
  summaries: string[];
}

export interface PlanPagesOptions {
  newId?: () => Uuid;
}

const HEX = /^#(?:[0-9a-fA-F]{3}){1,2}$/;

/** Penpot `generate-unique-name`: `base`, or `base` + suffix(n) with the first free n. */
export function uniqueName(
  base: string,
  used: Set<string>,
  suffix: (n: number) => string,
  immediate = false,
): string {
  if (!immediate && !used.has(base)) return base;
  for (let n = 1; ; n++) {
    const cand = base + suffix(n);
    if (!used.has(cand)) return cand;
  }
}

export function planPages(
  file: ReplicaFile,
  ops: PageOp[],
  opts: PlanPagesOptions = {},
): PagesPlan {
  if (!Array.isArray(ops) || ops.length === 0)
    throw new PlanError(['ops: expected a non-empty array of page ops']);
  const newId = opts.newId ?? (() => randomUUID() as Uuid);
  const work = cloneFile(file);
  const changes: Change[] = [];
  const warnings: string[] = [];
  const pages: Uuid[] = [];
  const summaries: string[] = [];
  const extra: Precondition[] = [];
  const emit = (...cs: Change[]) => {
    const report = applyChanges(work, cs);
    if (report.skipped.length) {
      throw new PlanError(
        report.skipped.map((s) => `internal: ${s.type} would have no effect (${s.reason})`),
      );
    }
    changes.push(...cs);
  };

  ops.forEach((input, i) => {
    const label = `op #${i} (${String((input as { op?: unknown })?.op)})`;
    runLabelled(label, () => planPage(input, i, label));
  });
  function planPage(input: PageOp, i: number, label: string): void {
    let op = input;
    const fail = (m: string): never => {
      throw new PlanError([`${label}: ${m}`]);
    };
    // `$N`: the page op #N acted on (the new page of a create / duplicate).
    const ref = (input as { pageId?: unknown })?.pageId;
    if (typeof ref === 'string' && ref.startsWith('$')) {
      const n = /^\$(\d+)$/.exec(ref) ? Number(ref.slice(1)) : NaN;
      if (!Number.isInteger(n) || n >= i)
        fail(
          `pageId ${ref}: $N refers to the page of an earlier op of this call (op #0…#${i - 1})`,
        );
      op = { ...input, pageId: pages[n]! } as PageOp;
    }
    const nameOf = (id: Uuid) => `"${String(work.data.pagesIndex[id]?.name ?? id)}"`;
    const say = (line: string) => summaries.push(`op #${i} ${line}`);
    const page = (id: Uuid) => {
      const p = work.data.pagesIndex[id] as unknown as Rec | undefined;
      if (!p)
        fail(
          `page ${id} not found (pages: ${work.data.pages.map((x) => `${nameOf(x)} ${x}`).join(', ')})`,
        );
      if (file.data.pagesIndex[id]) extra.push(captureEntityPrecondition(file, 'page', id, id, []));
      return p!;
    };
    const usedNames = () =>
      new Set(work.data.pages.map((p) => String(work.data.pagesIndex[p]?.name)));
    const landAt = (id: Uuid, target: number) => {
      const list = work.data.pages;
      const cur = list.indexOf(id);
      const t = Math.max(0, Math.min(list.length - 1, target < 0 ? list.length + target : target));
      if (cur === t) return;
      emit({ type: 'mov-page', id, index: indexToLandAt(cur, t) } as Change);
    };
    switch (op?.op) {
      case 'create': {
        const id = op.id ?? newId();
        const name = op.name?.trim() || uniqueName('Page', usedNames(), (n) => ` ${n}`, true);
        emit({ type: 'add-page', id, name } as Change);
        if (op.index !== undefined) landAt(id, op.index);
        pages.push(id);
        say(`created page ${nameOf(id)} ${id}`);
        break;
      }
      case 'rename': {
        page(op.pageId);
        if (typeof op.name !== 'string' || !op.name.trim())
          fail('name: expected a non-empty string');
        const old = nameOf(op.pageId);
        emit({ type: 'mod-page', id: op.pageId, name: op.name } as Change);
        pages.push(op.pageId);
        say(`renamed page ${old} to ${nameOf(op.pageId)} ${op.pageId}`);
        break;
      }
      case 'set-background': {
        page(op.pageId);
        if (op.color !== null && (typeof op.color !== 'string' || !HEX.test(op.color))) {
          fail('color: expected a hex color like #F0F0F0, or null to reset');
        }
        emit({ type: 'mod-page', id: op.pageId, background: op.color } as Change);
        pages.push(op.pageId);
        say(`set background of page ${nameOf(op.pageId)} to ${op.color ?? 'default'}`);
        break;
      }
      case 'move': {
        page(op.pageId);
        if (!Number.isInteger(op.index))
          fail('index: expected an integer (0 = first page, -1 = last)');
        landAt(op.pageId, op.index);
        pages.push(op.pageId);
        say(
          `moved page ${nameOf(op.pageId)} to position ${work.data.pages.indexOf(op.pageId)} (0 = first)`,
        );
        break;
      }
      case 'delete': {
        const p = page(op.pageId);
        if (work.data.pages.length <= 1) fail('cannot delete the only page of the file');
        const objects = p['objects'] as Objects;
        const mains = Object.values(objects).filter(
          (s) => s.mainInstance === true && s.componentId,
        );
        if (mains.length && !op.force) {
          fail(
            `page "${String(p['name'])}" holds ${mains.length} main component(s) (${mains
              .slice(0, 5)
              .map((m) => `"${String(m.name)}"`)
              .join(
                ', ',
              )}${mains.length > 5 ? ', …' : ''}): deleting it deletes those components. Pass force: true to do it (they can be restored)`,
          );
        }
        if (file.data.pagesIndex[op.pageId])
          extra.push(captureEntityPrecondition(file, 'page', op.pageId, op.pageId));
        for (const m of mains) {
          warnings.push(
            `${label}: component of main "${String(m.name)}" soft-deleted (restorable)`,
          );
          emit({ type: 'del-component', id: m.componentId as Uuid } as Change);
        }
        const layers = Object.keys(objects).filter((k) => k !== ROOT_ID).length;
        const deletedName = nameOf(op.pageId);
        emit({ type: 'del-page', id: op.pageId } as Change);
        pages.push(op.pageId);
        say(`deleted page ${deletedName} ${op.pageId} (${layers} layer(s))`);
        break;
      }
      case 'duplicate': {
        const src = page(op.pageId);
        const id = newId();
        const name =
          op.name?.trim() ||
          uniqueName(String(src['name']), usedNames(), (n) => ` (copy)${n > 1 ? ` ${n}` : ''}`);
        const built = duplicatePageObjects(work, op.pageId, newId);
        warnings.push(...built.warnings.map((w) => `${label}: ${w}`));
        emit({ type: 'add-page', id, name } as Change);
        if (src['background'])
          emit({ type: 'mod-page', id, background: src['background'] } as Change);
        // parents first so every add-obj finds its parent
        for (const s of built.ordered) {
          emit({
            type: 'add-obj',
            pageId: id,
            id: s.id,
            obj: s,
            parentId: s.parentId,
            frameId: s.frameId,
          } as unknown as Change);
        }
        for (const c of built.components) emit({ ...c, mainInstancePage: id } as unknown as Change);
        // flows, guides and default grids come along (Penpot adds the whole page)
        const r = built.remap;
        for (const f of Object.values((src['flows'] ?? {}) as Record<string, Rec>))
          emit({
            type: 'set-flow',
            pageId: id,
            id: f['id'],
            params: { ...f, startingFrame: r(f['startingFrame']) },
          } as unknown as Change);
        for (const g of Object.values((src['guides'] ?? {}) as Record<string, Rec>))
          emit({
            type: 'set-guide',
            pageId: id,
            id: g['id'],
            params: { ...g, ...(g['frameId'] ? { frameId: r(g['frameId']) } : {}) },
          } as unknown as Change);
        for (const [gridType, params] of Object.entries(
          (src['defaultGrids'] ?? {}) as Record<string, unknown>,
        ))
          emit({
            type: 'set-default-grid',
            pageId: id,
            gridType,
            params: structuredClone(params),
          } as unknown as Change);
        const srcIndex = work.data.pages.indexOf(op.pageId);
        landAt(id, op.index ?? srcIndex + 1);
        pages.push(id);
        const layers = built.ordered.filter((x) => x.id !== ROOT_ID).length;
        say(
          `duplicated page ${nameOf(op.pageId)} as ${nameOf(id)} ${id} (${layers} layer(s); layer ids are kept, as in Penpot: pass pageId with them)`,
        );
        break;
      }
      case 'add-guide':
      case 'update-guide': {
        const p = page(op.pageId);
        const guides = (p['guides'] ?? {}) as Record<string, Rec>;
        const cur = op.op === 'update-guide' ? guides[op.id] : undefined;
        if (op.op === 'update-guide' && !cur)
          fail(
            `guide ${op.id} not found on page ${nameOf(op.pageId)} (guides: ${Object.keys(guides).join(', ') || 'none'})`,
          );
        const axis = op.op === 'add-guide' ? op.axis : (cur!['axis'] as 'x' | 'y');
        if (axis !== 'x' && axis !== 'y')
          fail("axis: expected 'x' (a vertical line at x = position) or 'y' (a horizontal line)");
        const boardId =
          op.board === undefined
            ? ((cur?.['frameId'] as Uuid | null | undefined) ?? null)
            : op.board === null
              ? null
              : boardRef(p['objects'] as Objects, op.board, nameOf(op.pageId), fail);
        let origin = 0;
        if (boardId)
          origin = ((p['objects'] as Objects)[boardId]!.selrect as unknown as Rec)[axis] as number;
        const given = op.position;
        if (op.op === 'add-guide' && given === undefined) fail('position: required');
        if (given !== undefined && (typeof given !== 'number' || !Number.isFinite(given)))
          fail('position: expected a number');
        // a board change keeps the line where it is on the page unless a position is given
        const position = given !== undefined ? origin + given : (cur!['position'] as number);
        const color = op.color === undefined ? cur?.['color'] : op.color;
        if (
          color !== undefined &&
          color !== null &&
          (typeof color !== 'string' || !HEX.test(color))
        )
          fail('color: expected a hex color like #FF00AA, or null for the default');
        const id = op.op === 'add-guide' ? (op.id ?? newId()) : op.id;
        if (op.op === 'add-guide' && guides[id]) fail(`guide ${id} already exists`);
        const params: Rec = {
          id,
          axis,
          position,
          ...(boardId ? { frameId: boardId } : {}),
          ...(color ? { color } : {}),
        };
        emit({ type: 'set-guide', pageId: op.pageId, id, params } as unknown as Change);
        pages.push(op.pageId);
        const where = boardId
          ? ` of board "${String((p['objects'] as Objects)[boardId]?.name)}" at ${position - origin} from its ${axis === 'x' ? 'left' : 'top'} edge (page ${axis} = ${position})`
          : ` at page ${axis} = ${position}`;
        say(
          `${op.op === 'add-guide' ? 'added' : 'updated'} ${axis === 'x' ? 'vertical' : 'horizontal'} guide ${id}${where} on page ${nameOf(op.pageId)}`,
        );
        break;
      }
      case 'remove-guide': {
        const p = page(op.pageId);
        const guides = Object.values((p['guides'] ?? {}) as Record<string, Rec>);
        const n = [op.id !== undefined, op.board !== undefined, op.all === true].filter(Boolean);
        if (n.length !== 1) fail('give exactly one of id, board (its guides) or all: true');
        const board = op.board
          ? boardRef(p['objects'] as Objects, op.board, nameOf(op.pageId), fail)
          : undefined;
        const gone = op.id
          ? guides.filter((g) => g['id'] === op.id)
          : board
            ? guides.filter((g) => g['frameId'] === board)
            : guides;
        if (op.id && !gone.length) fail(`guide ${op.id} not found on page ${nameOf(op.pageId)}`);
        for (const g of gone)
          emit({
            type: 'set-guide',
            pageId: op.pageId,
            id: g['id'],
            params: null,
          } as unknown as Change);
        pages.push(op.pageId);
        say(`removed ${gone.length} guide(s) from page ${nameOf(op.pageId)}`);
        break;
      }
      case 'set-plugin-data': {
        const scope = op.scope ?? 'page';
        const LIB = {
          color: 'colors',
          typography: 'typographies',
          component: 'components',
        } as const;
        if (scope !== 'page' && scope !== 'file' && !(scope in LIB))
          fail("scope: expected 'page', 'file', 'color', 'typography' or 'component'");
        checkPluginData({ fail }, op.pluginData, 'pluginData');
        let cur: unknown;
        let where: string;
        let objId: Uuid | undefined;
        if (scope === 'page') {
          if (!op.pageId) fail('pageId: required for scope page');
          cur = page(op.pageId!)['pluginData'];
          where = `page ${nameOf(op.pageId!)}`;
        } else if (scope === 'file') {
          cur = (work.data as unknown as Rec)['pluginData'];
          where = 'the file';
        } else {
          const kind = scope as keyof typeof LIB;
          const entries = Object.values(
            ((work.data as unknown as Rec)[LIB[kind]] ?? {}) as Record<string, Rec>,
          ).filter((e) => !e['deleted']);
          const lists =
            kind === 'component' ? 'list_assets kind components' : 'get_page_tokens (library)';
          if (!op.id)
            fail(
              `id: required for scope ${kind} (the ${kind}'s id, name or "path / name"; ${lists} lists them)`,
            );
          const full = (e: Rec) => {
            const path = String(e['path'] ?? '').trim();
            return path ? `${path} / ${String(e['name'])}` : String(e['name']);
          };
          const ref = String(op.id).trim();
          const byId = entries.find((e) => e['id'] === ref);
          const named = byId ? [byId] : entries.filter((e) => full(e) === ref || e['name'] === ref);
          if (named.length > 1)
            fail(
              `id: ${named.length} local ${kind}s are named ${JSON.stringify(ref)} (${named.map((e) => `"${full(e)}" ${String(e['id'])}`).join(', ')}): pass the id or "path / name"`,
            );
          const entry = named[0];
          if (!entry)
            fail(
              `id: no local ${kind} ${JSON.stringify(ref)} in this file (plugin data goes on the file's own library entries; ${lists} lists them)`,
            );
          objId = entry!['id'] as Uuid;
          cur = entry!['pluginData'];
          where = `${kind} ${JSON.stringify(String(entry!['name'] ?? op.id))}`;
        }
        const edits = pluginDataEdits(cur, op.pluginData);
        for (const e of edits)
          emit({
            type: 'set-plugin-data',
            objectType: scope,
            ...(scope === 'page'
              ? { objectId: op.pageId }
              : scope === 'file'
                ? {}
                : { objectId: objId }),
            ...e,
          } as unknown as Change);
        if (scope === 'page') pages.push(op.pageId!);
        say(`${edits.length} plugin data key(s) set on ${where!}`);
        break;
      }
      default:
        fail(
          'unknown page op; expected create, rename, duplicate, delete, move, set-background, add-guide, update-guide, remove-guide or set-plugin-data',
        );
    }
  }
  const plan = finalizePlan(file, changes, warnings, [], {
    atomic: true,
    extraPreconditions: extra,
  });
  return { ...plan, pages, summaries };
}

/**
 * Objects of a duplicated page, Penpot style: shape ids are kept (they are
 * per page), main instances that are not variants become copies of their
 * component (same ids, `shapeRef` → the main shape), variant mains get new
 * ids and new components so the variant sets of the copy stay valid.
 */
function duplicatePageObjects(
  file: ReplicaFile,
  pageId: Uuid,
  newId: () => Uuid,
): {
  ordered: ShapeRecord[];
  components: Rec[];
  warnings: string[];
  remap: (id: unknown) => unknown;
} {
  const page = file.data.pagesIndex[pageId] as unknown as Rec;
  const objects = page['objects'] as Objects;
  const warnings: string[] = [];
  const out = new Map<Uuid, ShapeRecord>();
  const mainRoots = Object.values(objects).filter(
    (s) => s.mainInstance === true && s.componentId && !s['variantId'],
  );
  const inMain = new Map<Uuid, Uuid>();
  for (const m of mainRoots)
    for (const d of [m.id as Uuid, ...getChildrenIds(objects, m.id as Uuid)])
      inMain.set(d, m.id as Uuid);
  // variant ids remap: main root, component, container
  const remap = new Map<string, string>();
  const variantMains = Object.values(objects).filter(
    (s) => s['variantId'] && s.mainInstance === true && s.componentId,
  );
  for (const v of variantMains) {
    remap.set(v.id, newId());
    remap.set(v.componentId as string, newId());
    if (!remap.has(v['variantId'] as string)) remap.set(v['variantId'] as string, newId());
  }
  const r = (id: unknown) => (typeof id === 'string' ? (remap.get(id) ?? id) : id);
  const components: Rec[] = [];
  const comps = (file.data.components ?? {}) as unknown as Record<string, Rec>;
  for (const v of variantMains) {
    const comp = comps[v.componentId as string];
    if (!comp) {
      warnings.push(
        `variant "${String(v.name)}" has no component record; duplicated as plain shapes`,
      );
      continue;
    }
    if (comp['annotation'])
      warnings.push(
        `annotation of component "${String(comp['name'])}" not copied to its duplicate`,
      );
    components.push({
      type: 'add-component',
      id: r(v.componentId),
      name: comp['name'],
      path: comp['path'] ?? '',
      mainInstanceId: r(v.id),
      mainInstancePage: '',
      variantId: r(v['variantId']),
      ...(comp['variantProperties']
        ? { variantProperties: structuredClone(comp['variantProperties']) }
        : {}),
    });
  }
  for (const [id, s] of Object.entries(objects)) {
    if (id === ROOT_ID) continue;
    const n = structuredClone(s) as ShapeRecord;
    delete n['useForThumbnail'];
    const mainRoot = inMain.get(id as Uuid);
    if (mainRoot) {
      // make-component-instance with keep-ids
      n.shapeRef = id as ShapeRecord['shapeRef'];
      delete n.mainInstance;
      delete n.touched;
      delete n['variantName'];
      if (mainRoot === id) {
        n.componentRoot = true;
        n.componentFile = (n.componentFile ?? file.id) as ShapeRecord['componentFile'];
      } else delete n.componentRoot;
    }
    n.id = r(n.id) as ShapeRecord['id'];
    n.parentId = r(n.parentId) as ShapeRecord['parentId'];
    n.frameId = r(n.frameId) as ShapeRecord['frameId'];
    if (Array.isArray(n['shapes']))
      n['shapes'] = (n['shapes'] as string[]).map((x) => r(x) as string);
    if (n['variantId']) (n as Rec)['variantId'] = r(n['variantId']);
    if (n['variantId'] && n.componentId && s.mainInstance)
      n.componentId = r(n.componentId) as ShapeRecord['componentId'];
    out.set(n.id as Uuid, n);
  }
  if (mainRoots.length) {
    warnings.push(
      `${mainRoots.length} main component(s) on the page became copies in the duplicate (as Penpot does), e.g. "${String(mainRoots[0]!.name)}"`,
    );
  }
  // preorder from the root keeps parents before children and the layer order
  const ordered: ShapeRecord[] = [];
  const walk = (id: Uuid) => {
    const list =
      id === ROOT_ID
        ? ((objects[ROOT_ID]?.['shapes'] as Uuid[] | undefined) ?? [])
        : ((out.get(id)?.['shapes'] as Uuid[] | undefined) ?? []);
    for (const k0 of list) {
      const k = r(k0) as Uuid;
      const s = out.get(k);
      if (!s) continue;
      ordered.push(s);
      walk(k);
    }
  };
  walk(ROOT_ID);
  if (ordered.length !== out.size)
    warnings.push(
      `${out.size - ordered.length} unreachable shape(s) of the page were not duplicated`,
    );
  // children are added after their parent: send parents with an empty child list
  for (const s of ordered) if (Array.isArray(s['shapes'])) s['shapes'] = [];
  return { ordered, components, warnings, remap: r };
}

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------

/** Create an empty file in a project (one page, the team's features). */
export async function createFileInProject(
  client: Pick<PenpotClient, 'createFile'>,
  projectId: Uuid,
  name: string,
) {
  if (!name?.trim()) throw new PlanError(['name: expected a non-empty file name']);
  return client.createFile(projectId, name.trim());
}

export async function renameFile(
  client: Pick<PenpotClient, 'renameFile'>,
  fileId: Uuid,
  name: string,
) {
  if (!name?.trim()) throw new PlanError(['name: expected a non-empty file name']);
  return client.renameFile(fileId, name.trim());
}

/** `"Screen / Card"`: the names of a layer's ancestors (the root aside) and its own. */
function layerPath(objects: Objects, id: Uuid): string {
  const names: string[] = [];
  let cur = objects[id];
  for (let n = 0; cur && cur.id !== ROOT_ID && n < 1000; n++) {
    names.unshift(String(cur.name));
    cur = objects[cur.parentId as Uuid];
  }
  return names.join(' / ');
}

/**
 * A board of the page by id, exact name or path (`"Screen / Card"`, the
 * tail of its layer path): an ambiguous name is refused with the
 * candidates, a missing one with the page's boards.
 */
function boardRef(objects: Objects, ref: unknown, page: string, fail: (m: string) => never): Uuid {
  if (typeof ref !== 'string' || !ref.trim()) fail('board: expected a board id, name or path');
  const r = (ref as string).trim();
  const byId = objects[r as Uuid];
  if (byId && r !== ROOT_ID) {
    if (byId.type !== 'frame')
      fail(
        `board: "${String(byId.name)}" ${r} is not a board (a ${String(byId.type)}) on page ${page}`,
      );
    return r as Uuid;
  }
  const boards = Object.values(objects).filter((s) => s.type === 'frame' && s.id !== ROOT_ID);
  const want = r
    .split('/')
    .map((x) => x.trim())
    .join(' / ');
  const hits = boards.filter((b) => {
    if (String(b.name) === r) return true;
    const path = layerPath(objects, b.id as Uuid);
    return path === want || path.endsWith(` / ${want}`);
  });
  if (hits.length === 1) return hits[0]!.id as Uuid;
  const show = (list: typeof boards) =>
    list
      .slice(0, 10)
      .map((b) => `"${layerPath(objects, b.id as Uuid)}" ${String(b.id)}`)
      .join(', ') + (list.length > 10 ? `, … (${list.length - 10} more)` : '');
  if (hits.length)
    fail(
      `board "${r}": ${hits.length} boards match on page ${page}; pass its id or path (${show(hits)})`,
    );
  // a layer of that name that is no board (a childless <div> imports as a rect)
  const other = Object.values(objects).find(
    (s) => s.id !== ROOT_ID && s.type !== 'frame' && String(s.name) === r,
  );
  const boardList = boards.length ? `boards: ${show(boards)}` : 'it has no boards';
  if (other)
    fail(
      `board: "${r}" ${String(other.id)} is not a board (a ${String(other.type)}) on page ${page}; a guide belongs to a board (${boardList})`,
    );
  return fail(`board "${r}" not found on page ${page} (${boardList})`);
}
