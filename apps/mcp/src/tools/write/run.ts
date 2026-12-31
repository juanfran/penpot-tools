/**
 * The one path every write tool takes: (complete texts) → `executeWrite`
 * (queue, lockfile, preconditions, validation, Transit wire, journal) →
 * compact response (writeId, diff, ALL warnings, failed preconditions, revn)
 * → optional screenshot.
 */
import {
  executeWrite,
  foldSubtrees,
  measureTextChanges,
  otherDiffOf,
  simulate,
  touchedIds,
  writeRenderer,
  type DiffEntry,
  type OtherDiffEntry,
  type ReplicaFile,
  type TextToMeasure,
  type Uuid,
  type WritePlan,
  type WriteResult,
  ROOT_ID,
} from '@penpot-tools/penpot-edit';
import {
  advanceMarkupSnapshot,
  getJournal,
  layoutPassOptions,
  lockOptions,
  noteOwnWrite,
  readBase,
  rememberWrite,
  teamTextOptions,
  type EngineContext,
} from '../../runtime.ts';
import { callTarget, takeCallNotices } from '../../call-notices.ts';
import { changedSince, noteAgentWrite } from '../../session.ts';
import { shotContent, takeShot } from '../../shots.ts';
import type { McpContentBlock } from '../../screenshot.ts';
import { firstOf, type ToolResult } from '../result.ts';

export interface WriteCall {
  /** Tool label, e.g. `edit` or `write_markup patch`. */
  tool: string;
  ctx: EngineContext;
  fileId: string;
  pageId: string;
  /** File the plan was computed from (for text measurement and previews). */
  base: ReplicaFile;
  plan: WritePlan;
  dryRun?: boolean;
  screenshot?: boolean;
  /** Where the target came from, echoed back (the selection is read once per call). */
  targetLine: string;
  /** A write the agent did not target itself (a library's consumers synced): not the session's file. */
  fanOut?: boolean;
  /**
   * Where calls without fileId / pageId go on after this write (default: the
   * file and page written). A copy / move to another page or file keeps the
   * session where the agent works, as Penpot's editor stays on its page.
   */
  session?: { fileId: string; pageId: string };
  /**
   * Extra lines after the diff (per-op results, ids…). A function gets the
   * file as written (after the layout pass; the preview on a dry run), or
   * undefined when nothing was written; and the write's status.
   */
  extra?:
    | string[]
    | ((written: ReplicaFile | undefined, status: NonNullable<WriteResult['status']>) => string[]);
  /** Extra warnings found before planning. */
  warnings?: string[];
  /** executeWrite's `beforeSend`: last-moment work once every check passed (image uploads). */
  beforeSend?: () => Promise<Readonly<Record<string, string>> | undefined>;
  /**
   * A `write_markup` patch: the markup it came from (header revision and
   * target). Only this advances that markup's read snapshot.
   */
  markup?: { rev: number; read: string };
  /**
   * Pages whose layers are summarised by `extra` instead of listed in the
   * diff (a duplicated page: one line, not one per layer).
   */
  summarisedPages?: ReadonlySet<string>;
  /** Rewrites the diff before it is listed (a move to another page: one `moved` line, not a delete and a create). */
  diffFold?: (diff: readonly DiffEntry[]) => DiffEntry[];
  /**
   * The revision the agent's decision is based on (the tool's `basedOn`).
   * Default: per layer, its last read of that layer (`readBase`); a markup patch has its
   * own (the header's read snapshot) and takes only an explicit one.
   */
  basedOn?: number;
  /**
   * `false`: write the parts nobody else changed meanwhile and skip the rest
   * (`edit({atomic:false})`). Default: all or nothing.
   */
  atomic?: boolean;
  /** Called with the engine's result before the response is built (multi-file ops). */
  onResult?: (res: WriteResult) => void | Promise<void>;
}

const MAX_DIFF_LINES = 40;

/** Planner notes about text position data that `completeTexts` re-measured. */
const CLEARED_PD = /position[- ]?data (is )?cleared|lays the text out again/i;

/**
 * Texts the plan leaves without `positionData` (edited text, resized text,
 * text overrides…) are measured with penpot-text so the file is complete
 * without opening the editor. On failure the plan is kept and a warning says
 * Penpot will lay them out on open.
 */
export async function completeTexts(
  ctx: EngineContext,
  file: ReplicaFile,
  plan: WritePlan,
): Promise<{ plan: WritePlan; warnings: string[] }> {
  if (plan.changes.length === 0) return { plan, warnings: [] };
  let post: ReplicaFile;
  try {
    post = simulate(file, plan.changes, { intents: plan.intents }).post;
  } catch {
    return { plan, warnings: [] };
  }
  const ids = touchedIds(plan.changes);
  const texts: TextToMeasure[] = [];
  for (const pid of post.data.pages) {
    const objects = (post.data.pagesIndex[pid]?.objects ?? {}) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    for (const id of ids) {
      const s = objects[id];
      if (!s || s['type'] !== 'text') continue;
      const pd = s['positionData'];
      if (!Array.isArray(pd) || pd.length === 0) texts.push({ pageId: pid, id: id as Uuid });
    }
  }
  if (texts.length === 0) return { plan, warnings: [] };
  // the team's fonts too: a text in a team font is measured with it
  const opts = await teamTextOptions(ctx, file.teamId);
  if (!opts) {
    return {
      plan,
      warnings: [
        `${texts.length} text(s) left without position data (measurement off): Penpot lays them out when the file is opened`,
      ],
    };
  }
  try {
    // measured for the renderer the user's editor runs, as the layout pass does
    const renderer = await writeRenderer(ctx.client, file.teamId);
    const measured = await measureTextChanges(
      file,
      { ...plan, textsToMeasure: texts },
      { ...opts, renderer },
    );
    // Keep what the measured plan does not carry (intents, per-op results…).
    const out: WritePlan = {
      ...plan,
      ...measured,
      // The texts now have position data: drop the planners' "cleared" notes.
      warnings: measured.warnings.filter((w) => !CLEARED_PD.test(w)),
    };
    return { plan: out, warnings: [] };
  } catch (err) {
    return {
      plan,
      warnings: [
        `could not measure ${texts.length} edited text(s) (${(err as Error).message}); Penpot lays them out when the file is opened`,
      ],
    };
  }
}

function kindCounts(diff: readonly DiffEntry[]): string {
  const c = { created: 0, modified: 0, deleted: 0, moved: 0 };
  for (const d of diff) c[d.kind]++;
  return `${c.created} created · ${c.modified} modified · ${c.deleted} deleted · ${c.moved} moved`;
}

const SIGIL: Record<DiffEntry['kind'], string> = {
  created: '+',
  modified: '~',
  deleted: '-',
  moved: '↕',
};

/** Attributes a re-layout changes (a path's `content` moves with it). */
const LAYOUT_ATTRS = new Set([
  'x',
  'y',
  'width',
  'height',
  'selrect',
  'points',
  'transform',
  'transformInverse',
  'rotation',
  'flipX',
  'flipY',
  'positionData',
]);

type FoldObjects = Record<string, { parentId?: string; type?: string; name?: string }>;

/**
 * Layers a write only moved/resized (geometry and text layout, nothing the
 * caller edited) are folded into the nearest ancestor that is not itself just
 * moved: one `[reflowed N layers]` line per board instead of one per layer,
 * like the layout engine's own report. Counts above stay per layer.
 */
export function foldLayoutOnly(diff: readonly DiffEntry[], objects: FoldObjects): DiffEntry[] {
  const parentOf = (id: string) => {
    const p = objects[id]?.parentId;
    return p && p !== ROOT_ID && objects[p] ? p : undefined;
  };
  const isPath = (id: string) => ['path', 'bool'].includes(String(objects[id]?.type));
  const layoutOnly = new Set(
    diff
      .filter(
        (d) =>
          d.kind === 'modified' &&
          !!d.attrs?.length &&
          d.attrs.every((a) => LAYOUT_ATTRS.has(a) || (a === 'content' && isPath(d.id))),
      )
      .map((d) => d.id as string),
  );
  const counts = new Map<string, number>();
  const folded = new Set<string>();
  for (const id of layoutOnly) {
    let at = parentOf(id);
    if (!at) continue;
    while (layoutOnly.has(at) && parentOf(at)) at = parentOf(at)!;
    folded.add(id);
    counts.set(at, (counts.get(at) ?? 0) + 1);
  }
  // a target that is itself folded into a higher one passes its count up
  for (const t of [...counts.keys()]) if (folded.has(t)) folded.delete(t);
  if (folded.size < 2) return [...diff];
  const note = (n: number) => `reflowed ${n} layer${n === 1 ? '' : 's'}`;
  const out: DiffEntry[] = [];
  for (const d of diff) {
    if (folded.has(d.id)) continue;
    const n = counts.get(d.id);
    if (n === undefined) out.push(d);
    else {
      counts.delete(d.id);
      // the layout engine may have reported this board already: one note, the larger count
      const own = (d.attrs ?? []).filter((a) => !/^reflowed \d+ layers?$/.test(a));
      const prev = Math.max(
        0,
        ...(d.attrs ?? []).map((a) => Number(/^reflowed (\d+) layers?$/.exec(a)?.[1] ?? 0)),
      );
      const total = Math.max(n, prev);
      out.push({ ...d, attrs: layoutOnly.has(d.id) ? [note(total)] : [...own, note(total)] });
    }
  }
  for (const [id, n] of counts) {
    const names: string[] = [];
    for (let at: string | undefined = id; at; at = parentOf(at))
      names.unshift(String(objects[at]?.name ?? at));
    out.push({
      kind: 'modified',
      id: id as DiffEntry['id'],
      name: String(objects[id]?.name ?? id),
      path: names.join(' / '),
      attrs: [note(n)],
    });
  }
  return out;
}

type PosObjects = Record<
  string,
  {
    x?: number;
    y?: number;
    parentId?: string;
    layout?: string;
    layoutItemAbsolute?: boolean;
  }
>;
export type Pos = { x: number; y: number };

/** x/y of every layer of a page, before a write changes the replica. */
export function positionsOf(objects: PosObjects | undefined): Map<string, Pos> {
  const out = new Map<string, Pos>();
  for (const [id, o] of Object.entries(objects ?? {}))
    if (typeof o.x === 'number' && typeof o.y === 'number') out.set(id, { x: o.x, y: o.y });
  return out;
}

const GEOMETRY = new Set(['x', 'y', 'selrect', 'points']);

/**
 * Layers a write put somewhere else on the page (`moved 0,120 → 0,0`): the
 * ones that moved on their own, not with their parent nor by their flex /
 * grid board's layout. Folded diff entries of those layers lose their
 * x/y/selrect/points attributes for the label.
 */
export function positionMoves(
  before: ReadonlyMap<string, Pos>,
  after: PosObjects | undefined,
  diff: readonly DiffEntry[],
): Map<string, string> {
  const out = new Map<string, string>();
  if (!after) return out;
  const delta = (id: string) => {
    const a = before.get(id);
    const b = after[id];
    if (!a || typeof b?.x !== 'number' || typeof b.y !== 'number') return undefined;
    return { dx: b.x - a.x, dy: b.y - a.y, a, b: { x: b.x, y: b.y } };
  };
  const n = (v: number) => String(Math.round(v * 100) / 100);
  for (const d of diff) {
    if (d.kind !== 'modified' || !d.attrs?.some((a) => a === 'x' || a === 'y')) continue;
    const m = delta(d.id);
    if (!m || (Math.abs(m.dx) < 0.5 && Math.abs(m.dy) < 0.5)) continue;
    const pid = after[d.id]?.parentId;
    const parent = pid && pid !== ROOT_ID ? after[pid] : undefined;
    if (parent) {
      const laidOut =
        (parent.layout === 'flex' || parent.layout === 'grid') && !after[d.id]?.layoutItemAbsolute;
      const p = delta(pid!);
      if (laidOut || (p && Math.abs(p.dx - m.dx) < 0.5 && Math.abs(p.dy - m.dy) < 0.5)) continue;
    }
    out.set(d.id, `moved ${n(m.a.x)},${n(m.a.y)} → ${n(m.b.x)},${n(m.b.y)}`);
  }
  return out;
}

/** What a layer that only moved with its parent changes (a text's glyphs are placed in page coordinates). */
const CARRIED = new Set([...GEOMETRY, 'positionData']);

/**
 * The moved layers get their `moved …` label; layers inside one that changed
 * nothing but their place (carried along) are folded into it
 * (`moved 0,0 → 40,0 with 2 inside`).
 */
export function withMoves(
  diff: readonly DiffEntry[],
  moves: ReadonlyMap<string, string>,
  after?: PosObjects,
): DiffEntry[] {
  if (!moves.size) return [...diff];
  const carried = new Map<string, number>();
  const movedAncestor = (id: string): string | undefined => {
    const seen = new Set<string>();
    for (
      let p = after?.[id]?.parentId;
      p && p !== ROOT_ID && !seen.has(p);
      p = after?.[p]?.parentId
    ) {
      if (moves.has(p)) return p;
      seen.add(p);
    }
    return undefined;
  };
  const kept = diff.filter((d) => {
    if (d.kind !== 'modified' || moves.has(d.id) || !d.attrs?.length) return true;
    if (!d.attrs.every((a) => CARRIED.has(a))) return true;
    const root = movedAncestor(d.id);
    if (!root) return true;
    carried.set(root, (carried.get(root) ?? 0) + 1);
    return false;
  });
  return kept.map((d) => {
    const label = moves.get(d.id);
    if (!label || d.kind !== 'modified') return d;
    const n = carried.get(d.id);
    return {
      ...d,
      attrs: [
        n ? `${label} with ${n} inside` : label,
        ...(d.attrs ?? []).filter((a) => !GEOMETRY.has(a)),
      ],
    };
  });
}

export function formatDiff(diff: readonly DiffEntry[]): string[] {
  const lines: string[] = [];
  const order: DiffEntry['kind'][] = ['created', 'deleted', 'moved', 'modified'];
  // created / deleted subtrees: one line each (`+N inside`)
  const sorted = foldSubtrees(order.flatMap((k) => diff.filter((d) => d.kind === k)));
  // two layers with the same path (a board and its copy) are told apart by id
  const pathOf = (d: DiffEntry) => d.path || d.name || d.id;
  const ids = new Map<string, Set<string>>();
  for (const d of sorted) ids.set(pathOf(d), (ids.get(pathOf(d)) ?? new Set()).add(d.id));
  for (const d of sorted.slice(0, MAX_DIFF_LINES)) {
    const path = pathOf(d);
    const attrs = d.attrs?.length ? ` [${d.attrs.join(', ')}]` : '';
    const id = d.kind === 'created' || (ids.get(path)?.size ?? 0) > 1 ? ` ${d.id}` : '';
    const inside = 'inside' in d && d.inside ? ` (+${d.inside} inside)` : '';
    lines.push(`${SIGIL[d.kind]} ${path}${attrs}${id}${inside}`);
  }
  if (sorted.length > MAX_DIFF_LINES) {
    const rest = sorted.slice(MAX_DIFF_LINES);
    const by = new Map<string, number>();
    for (const d of rest) by.set(d.kind, (by.get(d.kind) ?? 0) + 1);
    lines.push(
      `… and ${rest.length} more (${[...by].map(([k, n]) => `${n} ${k}`).join(', ')}) — use find/get_page_overview for details`,
    );
  }
  return lines;
}

/**
 * The diff of a write as lines: the created / deleted / moved / modified
 * counts, then the entries, folded — created/deleted subtrees into their
 * root, and layers that only moved or re-flowed into their board (per page,
 * with `objectsOf(pageId)`).
 */
export function formatDiffBlock(
  diff: readonly DiffEntry[],
  opts: {
    label?: string;
    objectsOf?: (pageId: string) => (FoldObjects & PosObjects) | undefined;
    /** Where each page's layers were before the write: moved layers get `moved a → b`. */
    before?: (pageId: string) => ReadonlyMap<string, Pos> | undefined;
    /** What changed outside the layers (free guides, page / file / library plugin data). */
    other?: readonly OtherDiffEntry[];
  } = {},
): string[] {
  if (!diff.length) return otherDiffLines(opts.other ?? [], opts.label ?? 'diff');
  let entries: DiffEntry[] = [...diff];
  let repositioned = 0;
  if (opts.objectsOf) {
    const byPage = new Map<string, DiffEntry[]>();
    for (const d of diff) {
      const k = d.pageId ?? '';
      byPage.set(k, [...(byPage.get(k) ?? []), d]);
    }
    entries = [...byPage].flatMap(([pid, list]) => {
      const objects = pid ? opts.objectsOf!(pid) : undefined;
      const was = pid ? opts.before?.(pid) : undefined;
      const moves = was ? positionMoves(was, objects, list) : new Map<string, string>();
      repositioned += moves.size;
      const labelled = withMoves(list, moves, objects);
      return objects ? foldLayoutOnly(labelled, objects) : labelled;
    });
  }
  return [
    `${opts.label ?? 'diff'}: ${kindCounts(diff)}` +
      (repositioned ? ` (${repositioned} repositioned)` : ''),
    ...formatDiff(entries),
    ...otherDiffLines(opts.other ?? []),
  ];
}

/**
 * `~ page "Home" [guide added, pluginData my-plugin]` lines; with `label`
 * (no layer changed) they get a header of their own.
 */
export function otherDiffLines(other: readonly OtherDiffEntry[], label?: string): string[] {
  if (!other.length) return [];
  return [
    ...(label ? [`${label}: no layers; ${other.length} other change(s)`] : []),
    ...other.map((o) => `~ ${o.what} [${o.attrs.join(', ')}]`),
  ];
}

function changeSummary(plan: WritePlan): string {
  const by = new Map<string, number>();
  for (const c of plan.changes) by.set(c.type, (by.get(c.type) ?? 0) + 1);
  return [...by].map(([t, n]) => `${n} ${t}`).join(', ');
}

/**
 * What the `basedOn` check found, for the agent: that others wrote and none
 * of it mattered (a rebase), or how to go on after a conflict.
 */
export function sinceLines(res: WriteResult, explicit: boolean): string[] {
  const since = res.since;
  if (!since) return [];
  const read = explicit
    ? `basedOn ${since.revn}`
    : `your last read of those layers (revn ${since.revn})`;
  if (since.unknown) {
    const u = since.unchecked ?? [];
    if (!u.length)
      return [
        `next: re-read what this write changes (get_html or get_screenshot of those layers or of the page; get_page_tokens for tokens) and send it again; ${read} cannot be checked.`,
      ];
    const list = (xs: typeof u) =>
      firstOf(
        xs.map((x) => x.what),
        5,
      );
    const shapes = u.filter((x) => x.kind === 'shape');
    const pages = u.filter((x) => x.kind === 'page');
    const assets = u.filter((x) => x.kind !== 'shape' && x.kind !== 'page');
    const reads = [
      ...(shapes.length
        ? [`get_html (or get_screenshot) of ${list(shapes)}, or of a layer above or their page`]
        : []),
      ...(pages.length ? [`get_html of ${list(pages)}`] : []),
      ...(assets.length ? [`get_page_tokens for ${list(assets)}`] : []),
    ];
    return [
      `next: what others changed since ${read} cannot be checked for what this write relies on. Read it again (${reads.join('; ')}) and send the write again.`,
    ];
  }
  const conflicts = res.failedPreconditions.filter((f) => f.since !== undefined).length;
  if (conflicts)
    return [
      `next: someone else changed what this write relies on since ${read}. Re-read those layers, decide again and resend; to write over their change as is, resend with basedOn: ${res.revn}.`,
    ];
  if (since.others && res.status !== 'refused' && res.status !== 'rejected') {
    const [a, b] = since.others;
    return [
      `others saved revn ${a === b ? a : `${a}–${b}`} since ${read}; none of it touches what this write changes.`,
    ];
  }
  return [];
}

const STATUS_TEXT: Record<NonNullable<WriteResult['status']>, string> = {
  written: 'written',
  'dry-run': 'dry run (nothing written)',
  noop: 'nothing to write',
  refused: 'REFUSED (nothing written)',
  rejected: 'REJECTED by Penpot (nothing written)',
};

/** Margin kept around the touched boards when the shot is cropped (shadows, strokes). */
const CROP_MARGIN = 16;

/**
 * What a write's screenshot shows: the top-level boards the write touched,
 * plus the untouched ones drawn over that area (`ids`), cropped to the
 * touched boards (`crop`, page coordinates) when a neighbour reaches past them.
 */
export function shotTarget(
  file: ReplicaFile,
  pageId: string,
  plan: WritePlan,
): { ids: string[]; crop?: { x: number; y: number; width: number; height: number } } {
  const { ids, touched, area } = shotPlan(file, pageId, plan);
  if (!area || ids.every((id) => touched.has(id))) return { ids };
  const objects = file.data.pagesIndex[pageId]?.objects as unknown as Record<
    string,
    { selrect?: { x: number; y: number; width: number; height: number } }
  >;
  // the drawn neighbours' extent: no crop when they stay inside the touched area
  let outside = false;
  for (const id of ids) {
    const b = objects[id]?.selrect;
    if (!b || touched.has(id)) continue;
    if (b.x < area.x1 || b.y < area.y1 || b.x + b.width > area.x2 || b.y + b.height > area.y2)
      outside = true;
  }
  if (!outside) return { ids };
  return {
    ids,
    crop: {
      x: area.x1 - CROP_MARGIN,
      y: area.y1 - CROP_MARGIN,
      width: area.x2 - area.x1 + 2 * CROP_MARGIN,
      height: area.y2 - area.y1 + 2 * CROP_MARGIN,
    },
  };
}

/** Top-level boards that contain the diff's shapes. */
function shotPlan(
  file: ReplicaFile,
  pageId: string,
  plan: WritePlan,
): {
  ids: string[];
  touched: Set<string>;
  area: { x1: number; y1: number; x2: number; y2: number } | undefined;
} {
  const objects = (file.data.pagesIndex[pageId]?.objects ?? {}) as Record<
    string,
    { parentId?: string; id: string }
  >;
  const top = (id: string): string | undefined => {
    let cur = objects[id];
    let guard = 0;
    while (cur && cur.parentId && cur.parentId !== ROOT_ID && guard++ < 200)
      cur = objects[cur.parentId];
    return cur && cur.id !== ROOT_ID ? cur.id : undefined;
  };
  const touched = new Set<string>();
  const seeds = plan.rootIds.length ? plan.rootIds : plan.diff.map((d) => d.id);
  // Copies synced from an edited main (component sync) changed too: show their screens.
  const synced = plan.componentSync?.copies
    ? plan.diff.filter((d) => d.attrs?.[0]?.startsWith('synced from')).map((d) => d.id)
    : [];
  for (const id of [...seeds, ...synced]) {
    const t = top(id);
    if (t) touched.add(t);
    if (touched.size >= 6) break;
  }
  // Untouched top-level layers inside the touched area are drawn too: the
  // composite places objects at page coordinates, so leaving a neighbour out
  // would look like it was deleted.
  type Box = { x: number; y: number; width: number; height: number };
  const boxOf = (id: string): Box | undefined =>
    (objects[id] as unknown as { selrect?: Box } | undefined)?.selrect;
  let area: { x1: number; y1: number; x2: number; y2: number } | undefined;
  for (const id of touched) {
    const b = boxOf(id);
    if (!b) continue;
    area = area
      ? {
          x1: Math.min(area.x1, b.x),
          y1: Math.min(area.y1, b.y),
          x2: Math.max(area.x2, b.x + b.width),
          y2: Math.max(area.y2, b.y + b.height),
        }
      : { x1: b.x, y1: b.y, x2: b.x + b.width, y2: b.y + b.height };
  }
  const rootOrder =
    (objects[ROOT_ID] as unknown as { shapes?: string[] } | undefined)?.shapes ?? [];
  const out: string[] = [];
  for (const id of rootOrder) {
    if (touched.has(id)) {
      out.push(id);
      continue;
    }
    const b = boxOf(id);
    if (
      area &&
      b &&
      out.length < 12 &&
      b.x < area.x2 &&
      b.x + b.width > area.x1 &&
      b.y < area.y2 &&
      b.y + b.height > area.y1
    ) {
      out.push(id);
    }
  }
  // Touched shapes missing from the root list (should not happen) still count.
  for (const id of touched) if (!out.includes(id)) out.push(id);
  return { ids: out, touched, area };
}

/** The screenshot of a write: the boards it touched, or why there is none. */
export async function writeShot(o: {
  ctx: EngineContext;
  fileId: string;
  pageId: string;
  /** The file as written (dry run: the preview). */
  file: ReplicaFile;
  plan: WritePlan;
  dryRun: boolean;
}): Promise<McpContentBlock[]> {
  const { dryRun, plan, ...where } = o;
  try {
    const shot = await takeShot({
      ...where,
      ...shotTarget(o.file, o.pageId, plan),
      ...(dryRun ? { approximateOnly: 'dry run: nothing saved for Penpot to render' } : {}),
    });
    return shotContent(shot, 'screenshot');
  } catch (err) {
    return [{ type: 'text', text: `screenshot failed: ${(err as Error).message}` }];
  }
}

export async function runWrite(call: WriteCall): Promise<ToolResult> {
  const { ctx, fileId, pageId } = call;
  const measured = await completeTexts(ctx, call.base, call.plan);
  // One call = one decision: all of it or nothing, unless the tool opted out.
  const plan = call.atomic === false ? measured.plan : { ...measured.plan, atomic: true };
  const basedOn = call.basedOn ?? (call.markup ? undefined : readBase(ctx, fileId));
  // where the page's layers were, for the diff's `moved a → b` labels
  const before = positionsOf(
    (ctx.store.peek(fileId as never) ?? call.base).data.pagesIndex[pageId]?.objects as never,
  );
  const res = await executeWrite({
    client: ctx.client,
    store: ctx.store,
    fileId: fileId as never,
    plan,
    ...(basedOn !== undefined ? { basedOn } : {}),
    dryRun: call.dryRun,
    journal: getJournal(),
    lock: lockOptions(),
    label: call.tool,
    ...(call.beforeSend ? { beforeSend: call.beforeSend } : {}),
    // Texts the layout pass resizes are measured like completeTexts does
    // (the team's fonts included).
    layout: await layoutPassOptions(ctx, call.base.teamId),
  });
  await call.onResult?.(res);
  if (res.status === 'written') {
    if (call.markup)
      advanceMarkupSnapshot(fileId, call.markup.rev, call.markup.read, call.base, res.plan.changes);
    rememberWrite(res.writeId, fileId);
    noteOwnWrite(ctx, fileId, res.revn, res.plan.changes);
  }
  const status = res.status;
  const failed = status === 'refused' || status === 'rejected';
  if (status === 'written' && !call.fanOut) {
    // the agent's last write: calls without fileId go on there until the viewer changes
    if (call.session)
      noteAgentWrite(call.session.fileId, call.session.pageId, 'written', callTarget()?.at);
    else {
      const now = ctx.store.peek(fileId as never) ?? call.base;
      // (page ops change the page list, not a page: they name no page to go on with)
      const page =
        call.tool !== 'pages' && now.data.pagesIndex[pageId as never] ? pageId : undefined;
      noteAgentWrite(fileId, page, 'written', callTarget()?.at);
    }
  }
  const lines: string[] = [];
  lines.push(
    `${call.tool}: ${STATUS_TEXT[status]}` +
      (status === 'written' ? ` · writeId ${res.writeId}` : '') +
      ` · revn ${res.revn}`,
  );
  // said once per session, again when the target changes (and on a refusal)
  if (changedSince('target', call.targetLine) || failed) lines.push(call.targetLine);
  if (res.plan.changes.length && status !== 'noop') {
    lines.push(`changes: ${changeSummary(res.plan)}`);
  }
  const shown = (
    status === 'refused' || status === 'rejected' ? call.plan.diff : res.plan.diff
  ).filter((d) => !d.pageId || !call.summarisedPages?.has(d.pageId));
  const diff = call.diffFold ? call.diffFold(shown) : shown;
  if (diff.length) {
    const after = failed
      ? undefined
      : ((res.preview ?? ctx.store.peek(fileId as never) ?? call.base).data.pagesIndex[pageId]
          ?.objects as unknown as (FoldObjects & PosObjects) | undefined);
    const moves = positionMoves(before, after, diff);
    lines.push(
      `${failed ? 'planned (not written)' : 'diff'}: ${kindCounts(diff)}` +
        (moves.size ? ` (${moves.size} repositioned)` : ''),
    );
    // A markup patch re-lays out what an edit moves: fold those layers per board.
    const objects = call.tool.startsWith('write_markup') ? after : undefined;
    const labelled = withMoves(diff, moves, after);
    lines.push(...formatDiff(objects ? foldLayoutOnly(labelled, objects) : labelled));
  }
  // free ruler guides, page / file / library plugin data: not layers
  const other =
    status === 'noop' ? [] : otherDiffOf(call.base, (failed ? call.plan : res.plan).changes);
  lines.push(
    ...otherDiffLines(other, diff.length ? undefined : failed ? 'planned (not written)' : 'diff'),
  );
  const sync = res.plan.componentSync;
  if (sync?.copies && !failed) {
    lines.push(
      `synced ${sync.copies} cop${sync.copies === 1 ? 'y' : 'ies'} of ${sync.components.map((n) => `"${n}"`).join(', ')} (component sync)`,
    );
  }
  const extra =
    typeof call.extra === 'function'
      ? call.extra(
          status === 'dry-run'
            ? res.preview
            : status === 'written'
              ? ctx.store.peek(fileId as never)
              : undefined,
          status,
        )
      : call.extra;
  if (extra?.length) lines.push(...extra);
  if (res.failedPreconditions.length) {
    lines.push(`failed preconditions (${res.failedPreconditions.length}):`);
    for (const f of res.failedPreconditions) lines.push(`- ${f.reason}`);
  }
  lines.push(...sinceLines(res, call.basedOn !== undefined));
  // A failed precondition is listed once, above; the engine also repeats it as a warning.
  const listed = new Set(res.failedPreconditions.map((f) => `precondition failed: ${f.reason}`));
  const warnings = [
    ...new Set([
      ...(call.warnings ?? []),
      ...measured.warnings,
      ...res.plan.warnings,
      ...(res.warnings ?? []),
      // the client's (an unknown team feature, no partial saves): this call's, once
      ...takeCallNotices(),
    ]),
  ].filter((w) => !listed.has(w));
  if (warnings.length) {
    lines.push(`warnings (${warnings.length}):`);
    for (const w of warnings) lines.push(`- ${w}`);
    if (warnings.some((w) => w.startsWith('layout:')))
      lines.push('layout warnings explained: penpot://guide/layout');
  }
  if (res.rejected) lines.push(`penpot: ${JSON.stringify(res.rejected).slice(0, 600)}`);
  if (status === 'dry-run') {
    // New layers get fresh ids on every plan: the dry run's are not the write's.
    const made = diff.some((d) => d.kind === 'created');
    lines.push(
      `dry run: send the same call without dryRun to write it.${made ? ' Ids of created layers are provisional: use the ids the write returns.' : ''}`,
    );
  }

  const content: McpContentBlock[] = [{ type: 'text', text: lines.join('\n') }];
  if (call.screenshot && (status === 'written' || status === 'dry-run' || status === 'noop')) {
    const file =
      status === 'dry-run' ? res.preview! : (ctx.store.peek(fileId as never) ?? call.base);
    const shown = res.plan.diff.length ? res.plan : call.plan;
    content.push(
      ...(await writeShot({
        ctx,
        fileId,
        pageId,
        file,
        plan: shown,
        dryRun: status === 'dry-run',
      })),
    );
  }
  return failed ? { content, isError: true } : { content };
}
