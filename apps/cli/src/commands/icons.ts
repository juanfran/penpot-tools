/**
 * `icons sync <dir> --file <id> --page <name>`: every `*.svg` of a directory
 * becomes a component (`<path> / <file name>`) whose main is a board on that
 * page holding the SVG's shapes (penpot-geom `svgToShapeSpecs`).
 *
 * Re-running compares each icon with its main by name: unchanged icons are
 * not touched; changed ones are updated in place (same component id, same
 * main board id: its children are replaced and the board resized if
 * needed), so every copy keeps pointing at it. `--prune` soft-deletes
 * (restorable) the components of that page and path that have no SVG any
 * more. Everything goes out as one atomic write.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  componentFullName,
  componentsOf,
  composePlans,
  executeWrite,
  planCreateComponent,
  planDeleteComponent,
  planEdit,
  planPages,
  ROOT_ID,
  type Change,
  type ComponentRecord,
  type ReplicaFile,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import {
  computeShapeGeometry,
  parsePathContent,
  svgToShapeSpecs,
  type ShapeSpec,
} from '@penpot-tools/penpot-geom';
import { reportWrite, summarize } from '../report.ts';
import { CliError, requireOpt, UsageError, type Context } from '../runtime.ts';

export const ICONS_OPTIONS = {
  file: { type: 'string' },
  page: { type: 'string' },
  path: { type: 'string' },
  size: { type: 'string' },
  color: { type: 'string' },
  columns: { type: 'string' },
  'dry-run': { type: 'boolean' },
  prune: { type: 'boolean' },
} as const;

export interface IconsValues {
  file?: string;
  page?: string;
  path?: string;
  size?: string;
  color?: string;
  columns?: string;
  'dry-run'?: boolean;
  prune?: boolean;
}

type Rec = Record<string, unknown>;

export interface IconSource {
  /** Component name relative to the path, from the file name. */
  name: string;
  svg: string;
}

export interface IconBuild {
  board: Rec;
  /** Board descendants, parents first. */
  shapes: Rec[];
  warnings: string[];
}

const uuid = () => randomUUID() as Uuid;

/** Board + shapes of one icon at (x, y). */
export function buildIcon(
  src: IconSource,
  at: { x: number; y: number },
  opts: { size?: number; color?: string; boardId?: Uuid } = {},
): IconBuild {
  const target = {
    x: at.x,
    y: at.y,
    ...(opts.size ? { width: opts.size, height: opts.size } : {}),
  };
  const res = svgToShapeSpecs(src.svg, target, {
    currentColor: opts.color ?? '#000000',
    name: src.name,
  });
  const width = opts.size ?? res.viewport.width;
  const height = opts.size ?? res.viewport.height;
  const boardId = opts.boardId ?? uuid();
  const board: Rec = {
    id: boardId,
    type: 'frame',
    name: src.name,
    ...computeShapeGeometry({ x: at.x, y: at.y, width, height }),
    parentId: ROOT_ID,
    frameId: ROOT_ID,
    shapes: [],
    fills: [],
    strokes: [],
    r1: 0,
    r2: 0,
    r3: 0,
    r4: 0,
    proportion: 1,
    proportionLock: true,
    hideFillOnExport: false,
    showContent: false,
  };
  const shapes: Rec[] = [];
  const emit = (spec: ShapeSpec, parentId: Uuid): Uuid => {
    const id = uuid();
    const common: Rec = {
      id,
      name: spec.name,
      parentId,
      frameId: boardId,
      proportionLock: false,
      ...(spec.opacity !== undefined ? { opacity: spec.opacity } : {}),
      ...(spec.hidden ? { hidden: true } : {}),
      ...(spec.blendMode ? { blendMode: spec.blendMode } : {}),
    };
    if (spec.kind === 'group') {
      const g: Rec = {
        ...common,
        type: 'group',
        ...spec.geometry,
        shapes: [],
        fills: [],
        strokes: [],
      };
      shapes.push(g);
      g['shapes'] = spec.children.map((c) => emit(c, id));
      return id;
    }
    const paint = {
      fills: spec.fills,
      strokes: spec.strokes,
      ...('svgAttrs' in spec && spec.svgAttrs ? { svgAttrs: spec.svgAttrs } : {}),
    };
    if (spec.kind === 'path') {
      shapes.push({
        ...common,
        type: 'path',
        ...spec.geometry,
        x: null,
        y: null,
        width: null,
        height: null,
        content: spec.content,
        ...paint,
      });
    } else if (spec.kind === 'rect') {
      const r = spec.radius ?? 0;
      shapes.push({
        ...common,
        type: 'rect',
        ...spec.geometry,
        r1: r,
        r2: r,
        r3: r,
        r4: r,
        ...paint,
      });
    } else {
      shapes.push({ ...common, type: 'circle', ...spec.geometry, ...paint });
    }
    return id;
  };
  // The root group of the SVG is flattened into the board: its children are the board's.
  const root = res.root;
  const top = root.children;
  board['shapes'] = top.map((c) => emit(c, boardId));
  if (root.opacity !== undefined && root.opacity < 1) {
    board['opacity'] = root.opacity;
  }
  return { board, shapes, warnings: res.warnings.map((w) => `icon "${src.name}": ${w}`) };
}

// --- comparison --------------------------------------------------------------

const TOL = 0.01;

/** Does `stored` have every value of `wanted` (numbers ±0.01, colours case-insensitive)? */
function matches(wanted: unknown, stored: unknown): boolean {
  if (typeof wanted === 'number')
    return typeof stored === 'number' && Math.abs(wanted - stored) <= TOL;
  if (typeof wanted === 'string')
    return typeof stored === 'string' && wanted.toLowerCase() === stored.toLowerCase();
  if (wanted === null || wanted === undefined) return stored === null || stored === undefined;
  if (Array.isArray(wanted))
    return (
      Array.isArray(stored) &&
      wanted.length === stored.length &&
      wanted.every((w, i) => matches(w, stored[i]))
    );
  if (typeof wanted === 'object') {
    if (!stored || typeof stored !== 'object') return false;
    return Object.entries(wanted as Rec).every(([k, w]) => matches(w, (stored as Rec)[k]));
  }
  return wanted === stored;
}

const COMPARED = [
  'type',
  'name',
  'fills',
  'strokes',
  'svgAttrs',
  'opacity',
  'hidden',
  'blendMode',
  'r1',
  'r2',
  'r3',
  'r4',
  'selrect',
];

function shapeMatches(want: Rec, have: Rec): boolean {
  for (const k of COMPARED) {
    if (!(k in want)) continue;
    if (!matches(want[k], have[k])) return false;
  }
  if (want['type'] === 'path') {
    const a = parsePathContent(want['content'] as never);
    const b = parsePathContent(have['content'] as never);
    if (!matches(a, b)) return false;
  }
  return true;
}

/** The stored main board already draws this icon. */
export function iconUnchanged(
  objects: Record<string, Rec>,
  mainId: string,
  built: IconBuild,
): boolean {
  const main = objects[mainId];
  if (!main) return false;
  if (!matches(built.board['selrect'], main['selrect'])) return false;
  const byId = new Map(built.shapes.map((s) => [s['id'] as string, s]));
  const same = (wantIds: string[], haveIds: string[]): boolean => {
    if (wantIds.length !== haveIds.length) return false;
    return wantIds.every((wid, i) => {
      const want = byId.get(wid)!;
      const have = objects[haveIds[i]!];
      if (!have || !shapeMatches(want, have)) return false;
      return same((want['shapes'] as string[]) ?? [], (have['shapes'] as string[]) ?? []);
    });
  };
  return same(built.board['shapes'] as string[], (main['shapes'] as string[]) ?? []);
}

// --- planning ----------------------------------------------------------------

function raw(changes: Change[], rootIds: Uuid[] = []): WritePlan {
  return { changes, inverse: [], preconditions: [], diff: [], warnings: [], rootIds };
}

function addObjs(pageId: Uuid, built: IconBuild, withBoard: boolean): Change[] {
  const out: Change[] = [];
  const shapes = withBoard ? [built.board, ...built.shapes] : built.shapes;
  for (const s of shapes) {
    const obj = { ...s, ...(s['type'] === 'frame' || s['type'] === 'group' ? { shapes: [] } : {}) };
    out.push({
      type: 'add-obj',
      id: s['id'],
      pageId,
      parentId: s['parentId'],
      frameId: s['frameId'],
      obj,
    } as unknown as Change);
  }
  return out;
}

export interface IconsPlanInput {
  file: ReplicaFile;
  /** Page id or name; created when no page has that name. */
  page: string;
  path: string;
  icons: IconSource[];
  size?: number;
  color?: string;
  prune?: boolean;
  columns?: number;
}

export interface IconsPlan {
  plan: WritePlan | null;
  pageId: Uuid;
  created: string[];
  updated: string[];
  unchanged: string[];
  deleted: string[];
  warnings: string[];
}

function fullName(path: string, name: string): string {
  return path ? `${path} / ${name}` : name;
}

export function planIcons(input: IconsPlanInput): IconsPlan {
  const { file } = input;
  const path = input.path
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean)
    .join(' / ');
  const steps: Array<(f: ReplicaFile) => WritePlan> = [];
  let pageId = (file.data.pagesIndex[input.page] ? input.page : undefined) as Uuid | undefined;
  if (!pageId) {
    const named = file.data.pages.filter((id) => file.data.pagesIndex[id]?.name === input.page);
    if (named.length > 1) throw new CliError(`several pages are named "${input.page}"`);
    pageId = named[0];
  }
  if (!pageId) {
    const id = uuid();
    pageId = id;
    steps.push((f) => planPages(f, [{ op: 'create', name: input.page, id }]));
  }
  const pid = pageId;
  const objects = (file.data.pagesIndex[pid]?.objects ?? {}) as unknown as Record<string, Rec>;

  // Components of this page under the path, by full name.
  const existing = new Map<string, ComponentRecord>();
  for (const c of Object.values(componentsOf(file))) {
    if (c.deleted || c.mainInstancePage !== pid || c.variantId) continue;
    const full = componentFullName(c);
    if (path && !full.startsWith(`${path} / `)) continue;
    existing.set(full, c);
  }

  const out: IconsPlan = {
    plan: null,
    pageId: pid,
    created: [],
    updated: [],
    unchanged: [],
    deleted: [],
    warnings: [],
  };
  const seen = new Set<string>();

  // New icons go in a grid below the page's current content.
  let maxY = -Infinity;
  let minX = Infinity;
  for (const id of (objects[ROOT_ID]?.['shapes'] as string[] | undefined) ?? []) {
    const sr = objects[id]?.['selrect'] as { x: number; y2: number } | undefined;
    if (!sr) continue;
    maxY = Math.max(maxY, sr.y2);
    minX = Math.min(minX, sr.x);
  }
  const originX = Number.isFinite(minX) ? minX : 0;
  const originY = Number.isFinite(maxY) ? maxY + 48 : 0;
  const columns = input.columns ?? 10;
  let slot = 0;
  let rowHeight = 0;
  let cursorX = originX;
  let cursorY = originY;
  const gap = 24;

  for (const icon of [...input.icons].sort((a, b) => a.name.localeCompare(b.name))) {
    const name = fullName(path, icon.name);
    if (seen.has(name)) throw new CliError(`two SVGs map to the component "${name}"`);
    seen.add(name);
    const opts = {
      ...(input.size ? { size: input.size } : {}),
      ...(input.color ? { color: input.color } : {}),
    };
    const record = existing.get(name);
    if (record) {
      const main = objects[record.mainInstanceId];
      if (!main) {
        out.warnings.push(`component "${name}" has no main on this page; left as is`);
        continue;
      }
      const sr = main['selrect'] as { x: number; y: number };
      const built = buildIcon(
        icon,
        { x: sr.x, y: sr.y },
        { ...opts, boardId: record.mainInstanceId },
      );
      out.warnings.push(...built.warnings);
      if (iconUnchanged(objects, record.mainInstanceId, built)) {
        out.unchanged.push(name);
        continue;
      }
      out.updated.push(name);
      const kids = ((main['shapes'] as string[] | undefined) ?? []) as Uuid[];
      const w = Number(built.board['width']);
      const h = Number(built.board['height']);
      steps.push((f) => {
        const ops: Parameters<typeof planEdit>[1]['ops'] = [];
        if (kids.length) ops.push({ op: 'delete', ids: kids });
        if (Math.abs(Number(main['width']) - w) > TOL || Math.abs(Number(main['height']) - h) > TOL)
          ops.push({
            op: 'resize',
            ids: record.mainInstanceId,
            width: w,
            height: h,
            keepAspect: false,
          });
        return ops.length ? planEdit(f, { pageId: pid, ops }) : raw([]);
      });
      steps.push(() => raw(addObjs(pid, built, false), [record.mainInstanceId]));
      continue;
    }
    // new icon
    const built0 = buildIcon(icon, { x: 0, y: 0 }, opts);
    const w = Number(built0.board['width']);
    const h = Number(built0.board['height']);
    if (slot > 0 && slot % columns === 0) {
      cursorX = originX;
      cursorY += rowHeight + gap;
      rowHeight = 0;
    }
    const built = buildIcon(icon, { x: cursorX, y: cursorY }, opts);
    out.warnings.push(...built.warnings);
    cursorX += w + gap;
    rowHeight = Math.max(rowHeight, h);
    slot++;
    out.created.push(name);
    const boardId = built.board['id'] as Uuid;
    steps.push(() => raw(addObjs(pid, built, true), [boardId]));
    steps.push((f) => planCreateComponent(f, { pageId: pid, shapeIds: [boardId], name }));
  }

  if (input.prune) {
    for (const [name, c] of existing) {
      if (seen.has(name)) continue;
      out.deleted.push(name);
      steps.push((f) => planDeleteComponent(f, c.id));
    }
  }

  if (steps.length) out.plan = composePlans(file, steps);
  return out;
}

export function readIconDir(dir: string): IconSource[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.svg'));
  } catch (err) {
    throw new CliError(`cannot read ${dir}: ${(err as NodeJS.ErrnoException).code ?? err}`);
  }
  if (!names.length) throw new CliError(`no .svg files in ${dir}`);
  return names.map((n) => ({
    name: basename(n, n.slice(n.lastIndexOf('.'))),
    svg: readFileSync(join(dir, n), 'utf8'),
  }));
}

export async function iconsSync(
  ctx: Context,
  positionals: string[],
  v: IconsValues,
): Promise<number> {
  const dir = positionals[0];
  if (!dir) throw new UsageError('icons sync: missing <dir-of-svgs>');
  const fileId = requireOpt(v.file, '--file <fileId>');
  const page = requireOpt(v.page, '--page <name>');
  const size = v.size !== undefined ? Number(v.size) : undefined;
  if (size !== undefined && !(size > 0)) throw new UsageError('--size must be a positive number');
  const columns = v.columns !== undefined ? Number(v.columns) : undefined;
  if (columns !== undefined && !(columns >= 1)) throw new UsageError('--columns must be ≥ 1');
  const icons = readIconDir(ctx.path(dir));
  const before = await ctx.file(fileId);
  const res = planIcons({
    file: before,
    page,
    path: v.path ?? 'Icons',
    icons,
    ...(size ? { size } : {}),
    ...(v.color ? { color: v.color } : {}),
    ...(columns ? { columns } : {}),
    prune: !!v.prune,
  });
  const extra = [
    `icons: ${res.created.length} new, ${res.updated.length} updated, ${res.unchanged.length} unchanged${v.prune ? `, ${res.deleted.length} deleted` : ''}`,
    ...res.updated.map((n) => `updated ${n}`),
  ];
  const counts = {
    created: res.created,
    updated: res.updated,
    unchanged: res.unchanged,
    deleted: res.deleted,
  };
  if (!res.plan) {
    const summary = {
      command: 'icons sync',
      status: 'noop' as const,
      writeId: null,
      fileId: before.id,
      revn: before.revn,
      dryRun: !!v['dry-run'],
      changes: 0,
      library: [],
      layers: [],
      warnings: res.warnings,
      failedPreconditions: [],
      icons: counts,
    };
    return reportWrite(ctx, summary, extra);
  }
  res.plan.warnings.push(...res.warnings.filter((w) => !res.plan!.warnings.includes(w)));
  const result = await executeWrite({
    client: ctx.client,
    store: ctx.store,
    fileId: before.id,
    plan: res.plan,
    dryRun: !!v['dry-run'],
    journal: ctx.journal,
    ...(ctx.rt.lock ? { lock: ctx.rt.lock } : {}),
    layout: ctx.layout,
    label: `cli icons sync ${dir}`,
  });
  const summary = summarize('icons sync', before, result);
  summary['icons'] = counts;
  summary['pageId'] = res.pageId;
  return reportWrite(ctx, summary, extra);
}
