/**
 * Working state of a planner: a scratch copy of the replica that every
 * emitted change is applied to right away, so each op (and each step inside
 * an op) sees the result of the previous ones. `finalizePlan` then turns the
 * collected changes into a {@link WritePlan} against the untouched original.
 */
import { liveObjects, shareFile } from '../clone-file.ts';
import { randomUUID } from 'node:crypto';
import {
  noteStoredShapeAttrs,
  validateChanges,
  type Change,
  type ShapeType,
} from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import {
  getChildrenIds,
  getParentIds,
  ROOT_ID,
  sameValue,
  type Objects,
  type ShapeRecord,
} from '../apply/util.ts';
import { diffOf } from '../diff.ts';
import { entityKey } from '../partition.ts';
import {
  ALL_ATTRS,
  captureEntityPrecondition,
  GUIDE_ATTRS,
  lookupEntity,
  pluginDataEntity,
} from '../preconditions.ts';
import { isPenpot221File } from '../client/save-command.ts';
import { simulate } from '../simulate.ts';
import type { Precondition, PreconditionKind, ReplicaFile, Uuid, WritePlan } from '../types.ts';
import type { Guide } from './geometry.ts';

export class PlanError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(errors.length === 1 ? errors[0]! : `Cannot plan the edit:\n  - ${errors.join('\n  - ')}`);
    this.name = 'PlanError';
    this.errors = errors;
  }
}

/**
 * Run op `label` (`op #2 (create-theme)`) so that whatever it throws comes
 * out as a {@link PlanError} naming it: refusals keep their text (prefixed
 * when not already), a runtime error from input of the wrong shape
 * (`x.map is not a function`) never reaches the caller raw.
 */
export function runLabelled<T>(label: string, run: () => T, prefixRefusals = true): T {
  try {
    return run();
  } catch (err) {
    throw labelError(err, label, prefixRefusals);
  }
}

/** See {@link runLabelled}; `prefixRefusals: false` leaves a {@link PlanError} as it is. */
export function labelError(err: unknown, label: string, prefixRefusals = true): unknown {
  if (!label || !(err instanceof Error)) return err;
  if (err instanceof PlanError && !prefixRefusals) return err;
  const own = (err as { errors?: unknown }).errors;
  const msgs =
    Array.isArray(own) && own.length && own.every((m) => typeof m === 'string')
      ? (own as string[])
      : [err.message];
  const runtime =
    err instanceof TypeError || err instanceof RangeError || err instanceof ReferenceError;
  const lines = msgs.map((m) => {
    if (runtime) return `${label}: unexpected input (${err.name}: ${m}); check the op's fields`;
    return m.startsWith(label) ? m : `${label}: ${m}`;
  });
  if (err instanceof PlanError && lines.every((l, i) => l === msgs[i])) return err;
  const out = new PlanError(lines);
  (out as { cause?: unknown }).cause = err;
  return out;
}

export class PlanContext {
  readonly work: ReplicaFile;
  readonly changes: Change[] = [];
  readonly warnings: string[] = [];
  readonly rootIds: Uuid[] = [];
  /** Label prefixed to messages of the op being planned (`op #2 (move)`). */
  label = '';
  /** Index of the op being planned. */
  opIndex = -1;
  /**
   * Layers a later op of this write moves (reorder / reparent) or deletes,
   * by the index of their last such op: a grid cell one of them holds is
   * not "taken" for an earlier move (the moves of one write apply together:
   * a swap of two cells is two reorders).
   */
  readonly laterMoves = new Map<Uuid, number>();
  /** Boards that had no layout and got one ({@link WritePlan.layoutStarts}). */
  readonly layoutStarts = new Set<Uuid>();
  readonly newId: () => Uuid;

  constructor(
    readonly original: ReplicaFile,
    readonly pageId: Uuid,
    opts: { newId?: () => Uuid } = {},
  ) {
    this.work = shareFile(original);
    this.newId = opts.newId ?? (() => randomUUID() as Uuid);
    if (pageId && !original.data.pagesIndex[pageId]) {
      throw new PlanError([`page ${pageId} not found in file "${original.name}"`]);
    }
  }

  /** The file is in the 2.21 format (`isPenpot221File`). */
  get v221(): boolean {
    return isPenpot221File(this.work);
  }

  /** The layers a later op moves or deletes (their grid cells may be taken now). */
  movedLater(): Set<Uuid> {
    const out = new Set<Uuid>();
    for (const [id, i] of this.laterMoves) if (i > this.opIndex) out.add(id);
    return out;
  }

  /**
   * This context on another page of the same file: same working copy,
   * changes, warnings and ids (an op that writes two pages, as
   * `move-to-page`). Its helpers read and emit on `pageId`.
   */
  forPage(pageId: Uuid): PlanContext {
    if (pageId === this.pageId) return this;
    if (!this.work.data.pagesIndex[pageId])
      this.fail(`page ${pageId} not found in file "${this.original.name}"`);
    const view = Object.create(this) as PlanContext;
    Object.defineProperty(view, 'pageId', { value: pageId, enumerable: true });
    return view;
  }

  objects(): Objects {
    return liveObjects((this.work.data.pagesIndex[this.pageId]?.objects ?? {}) as Objects);
  }

  shape(id: Uuid): ShapeRecord | undefined {
    return this.objects()[id];
  }

  /** The shape or a PlanError naming it. */
  need(id: Uuid): ShapeRecord {
    const s = this.shape(id);
    if (!s || id === ROOT_ID) this.fail(`shape ${id} not found on page "${this.pageName()}"`);
    return s!;
  }

  /** Like {@link need}, but the page root frame is allowed. */
  need0(id: Uuid): ShapeRecord {
    const s = this.shape(id);
    if (!s) this.fail(`shape ${id} not found on page "${this.pageName()}"`);
    return s!;
  }

  /** The page's ruler guides in the working copy (board guides follow their board). */
  pageGuides(): Record<string, Guide> | undefined {
    return (this.work.data.pagesIndex[this.pageId] as unknown as { guides?: Record<string, Guide> })
      ?.guides;
  }

  pageName(): string {
    return String(this.work.data.pagesIndex[this.pageId]?.name ?? this.pageId);
  }

  /** `"Name" (id…)` for messages. */
  describe(id: Uuid): string {
    const s =
      this.shape(id) ??
      (this.original.data.pagesIndex[this.pageId]?.objects as Objects | undefined)?.[id];
    return s ? `"${String(s.name)}"` : id;
  }

  warn(msg: string): void {
    this.warnings.push(this.label ? `${this.label}: ${msg}` : msg);
  }

  fail(msg: string): never {
    throw new PlanError([this.label ? `${this.label}: ${msg}` : msg]);
  }

  /** Append changes and apply them to the working copy. */
  emit(...changes: Change[]): void {
    if (changes.length === 0) return;
    const report = applyChanges(this.work, changes);
    for (const s of report.skipped) {
      // A change our own planner built that Penpot would ignore is a planner bug.
      this.fail(`internal: ${s.type} would have no effect (${s.reason})`);
    }
    this.changes.push(...changes);
  }

  mod(id: Uuid, attrs: Record<string, unknown>, opts: { ignoreTouched?: boolean } = {}): void {
    const s = this.need(id);
    const ops = Object.entries(attrs)
      // `hidden` / `blocked` false on a shape without the flag shows nothing new
      .filter(([k, v]) => !sameValue(s[k], v) && !(v === false && FLAGS.has(k) && !s[k]))
      .map(([attr, val]) => ({
        type: 'set' as const,
        attr,
        val: val === undefined ? null : val,
        ...(opts.ignoreTouched ? { ignoreTouched: true } : {}),
      }));
    if (ops.length === 0) return;
    this.emit({ type: 'mod-obj', pageId: this.pageId, id, operations: ops } as Change);
  }

  parentOf(id: Uuid): ShapeRecord | undefined {
    const pid = this.shape(id)?.parentId as Uuid | undefined;
    return pid ? this.shape(pid) : undefined;
  }

  children(id: Uuid): Uuid[] {
    // the plain map: the list is copied here, and callers walk whole pages
    const layers = this.work.data.pagesIndex[this.pageId]?.objects as Objects | undefined;
    return [...((layers?.[id]?.['shapes'] as Uuid[] | undefined) ?? [])];
  }

  descendants(id: Uuid): Uuid[] {
    return getChildrenIds(this.objects(), id);
  }

  ancestors(id: Uuid): Uuid[] {
    return getParentIds(this.objects(), id);
  }
}

const FLAGS = new Set(['hidden', 'blocked']);

/** Attribute names a change reads/writes on each existing shape, for preconditions. */
function preconditionTargets(
  original: ReplicaFile,
  changes: readonly Change[],
): Map<string, { pageId: Uuid; id: Uuid; attrs: Set<string> }> {
  const out = new Map<string, { pageId: Uuid; id: Uuid; attrs: Set<string> }>();
  const exists = (pageId: Uuid, id: Uuid) =>
    !!(original.data.pagesIndex[pageId]?.objects as Objects | undefined)?.[id];
  const add = (
    pageId: Uuid | undefined,
    id: Uuid | undefined,
    attrs: string[],
    mustExist = true,
  ) => {
    if (!pageId || !id) return;
    if (mustExist && !exists(pageId, id)) return;
    const key = `${pageId}|${id}`;
    const t = out.get(key) ?? { pageId, id, attrs: new Set<string>() };
    for (const a of attrs) t.attrs.add(a);
    out.set(key, t);
  };
  for (const c of changes as unknown as Array<Record<string, unknown>>) {
    const pageId = c['pageId'] as Uuid | undefined;
    switch (c['type']) {
      case 'add-obj':
        // must not exist yet (hash null) unless the shape is re-added
        if (pageId && !exists(pageId, c['id'] as Uuid)) add(pageId, c['id'] as Uuid, [], false);
        add(pageId, (c['parentId'] ?? c['frameId']) as Uuid, []);
        break;
      case 'mod-obj':
        add(
          pageId,
          c['id'] as Uuid,
          (c['operations'] as Array<Record<string, unknown>>)
            .filter((o) => o['type'] === 'set')
            .map((o) => o['attr'] as string),
        );
        break;
      case 'del-obj': {
        add(pageId, c['id'] as Uuid, [ALL_ATTRS]);
        const objs = (pageId && original.data.pagesIndex[pageId]?.objects) as Objects | undefined;
        if (objs && objs[c['id'] as string]) {
          // what the delete takes with it must still be what we saw
          for (const d of getChildrenIds(objs, c['id'] as Uuid)) add(pageId, d, ['shapes']);
        }
        break;
      }
      case 'mov-objects':
        for (const id of c['shapes'] as Uuid[]) add(pageId, id, ['parentId']);
        add(pageId, c['parentId'] as Uuid, []);
        break;
      case 'reorder-children':
        add(pageId, c['parentId'] as Uuid, ['shapes']);
        break;
    }
  }
  return out;
}

export interface FinalizeOptions {
  atomic?: boolean;
  extraPreconditions?: Precondition[];
}

/** Validate and simulate `changes`; throws {@link PlanError} when they are invalid or would damage the file. */
export function simulateChecked(original: ReplicaFile, changes: Change[]) {
  const lookup = (id: string) => {
    for (const pid of original.data.pages) {
      const s = (original.data.pagesIndex[pid]?.objects as Objects | undefined)?.[id];
      if (s) return s;
    }
    return undefined;
  };
  const v = validateChanges(changes, {
    shapeType: (id) => lookup(id)?.type as ShapeType | undefined,
    shapeName: (id) => lookup(id)?.name as string | undefined,
  });
  if (!v.ok) throw new PlanError(v.errors.map((e) => `invalid change: ${e}`));
  const sim = simulate(original, changes);
  if (sim.hazards.length) throw new PlanError(sim.hazards.map((h) => `would lose data: ${h}`));
  if (sim.structure.length) {
    throw new PlanError([
      'internal: the plan would break the layer tree',
      ...sim.structure.slice(0, 10),
    ]);
  }
  return sim;
}

/**
 * Validate, simulate (inverse, hazards, structure), diff and capture
 * preconditions. Throws {@link PlanError} with readable messages when the
 * changes are invalid or would damage the file.
 */
export function finalizePlan(
  original: ReplicaFile,
  changes: Change[],
  warnings: string[],
  rootIds: Uuid[],
  opts: FinalizeOptions = {},
): WritePlan {
  // copies keep the undeclared attributes their stored source carries
  noteStoredShapeAttrs(original.data);
  const sim = simulateChecked(original, changes);
  const preconditions: Precondition[] = [];
  for (const t of preconditionTargets(original, changes).values()) {
    const attrs = t.attrs.has(ALL_ATTRS) ? [ALL_ATTRS] : [...t.attrs];
    preconditions.push(captureEntityPrecondition(original, 'shape', t.pageId, t.id, attrs));
  }
  // flows: the page's map as read (another session's flow edit is a conflict);
  // guides one by one (another guide of the page changed is not)
  const pageAttrs = new Map<Uuid, Set<string>>();
  const guides = new Map<string, { pageId: Uuid; id: Uuid }>();
  for (const c of changes as unknown as Array<Record<string, unknown>>) {
    const pid = c['pageId'] as Uuid | undefined;
    if (!pid || !original.data.pagesIndex[pid]) continue;
    if (c['type'] === 'set-guide')
      guides.set(`${pid}|${String(c['id'])}`, { pageId: pid, id: c['id'] as Uuid });
    if (c['type'] === 'set-flow')
      pageAttrs.set(pid, (pageAttrs.get(pid) ?? new Set()).add('flows'));
  }
  for (const [pid, attrs] of pageAttrs)
    preconditions.push(captureEntityPrecondition(original, 'page', pid, pid, [...attrs]));
  for (const g of guides.values())
    preconditions.push(
      captureEntityPrecondition(original, 'guide', g.pageId, g.id, [...GUIDE_ATTRS]),
    );
  // plugin data: each key written, on the entity that holds it (another
  // writer's value for that key is a conflict; their other keys merge)
  const pluginKeys = new Map<
    string,
    { kind: PreconditionKind; container: Uuid; id: Uuid; attrs: Set<string> }
  >();
  for (const c of changes as unknown as Array<Record<string, unknown>>) {
    if (c['type'] !== 'set-plugin-data') continue;
    const ref = pluginDataEntity(c, original);
    if (!ref || !lookupEntity(original, ref.kind, ref.container, ref.id)) continue;
    const key = entityKey({ kind: ref.kind, pageId: ref.container, shapeId: ref.id });
    const t = pluginKeys.get(key) ?? { ...ref, attrs: new Set<string>() };
    t.attrs.add(ref.attr);
    pluginKeys.set(key, t);
  }
  for (const t of pluginKeys.values())
    preconditions.push(
      captureEntityPrecondition(original, t.kind, t.container, t.id, [...t.attrs]),
    );
  // components a rename / delete rewrites: still the record the plan read
  const components = new Set<Uuid>();
  for (const c of changes as unknown as Array<Record<string, unknown>>)
    if (c['type'] === 'mod-component' || c['type'] === 'del-component')
      components.add(c['id'] as Uuid);
  for (const id of components)
    preconditions.push(captureEntityPrecondition(original, 'component', '' as Uuid, id));
  preconditions.push(...(opts.extraPreconditions ?? []));
  const plan: WritePlan = {
    changes,
    inverse: sim.inverse,
    preconditions,
    diff: diffOf(original, sim.post, changes),
    warnings: [
      ...warnings,
      ...sim.report.approximate.map((a) => `local preview is approximate: ${a}`),
      ...sim.inexact,
    ],
    rootIds: [...new Set(rootIds)],
  };
  if (opts.atomic) plan.atomic = true;
  return plan;
}
