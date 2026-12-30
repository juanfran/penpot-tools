/**
 * Plan builder shared by the token and library planners: a scratch copy of
 * the replica every emitted change is applied to right away (so ops in one
 * call compose), and the final {@link WritePlan} (validation, inverse via
 * `simulate`, diff, preconditions) computed against the untouched original.
 */
import { liveObjects, shareFile } from '../clone-file.ts';
import { randomUUID } from 'node:crypto';
import { validateChanges, type Change, type ShapeType } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { getTokensStatus } from '../apply/tokens.ts';
import { deepEqual, ROOT_ID, type Objects, type ShapeRecord } from '../apply/util.ts';
import { diffOf } from '../diff.ts';
import { PlanContext, PlanError, runLabelled } from '../ops/context.ts';
import { GeometryEdit } from '../ops/geometry.ts';
import { captureEntityPrecondition, tokenIndex, type TokenIndex } from '../preconditions.ts';
import { simulate } from '../simulate.ts';
import type { NoopOp } from '../noop.ts';
import type { Precondition, PreconditionKind, ReplicaFile, Uuid, WritePlan } from '../types.ts';

export { PlanError };

type Rec = Record<string, unknown>;

/** A text shape whose content changed in a way that moves glyphs (see `measureTextChanges`). */
export interface TextToMeasure {
  pageId: Uuid;
  id: Uuid;
}

/** {@link WritePlan} plus the texts whose `positionData` was dropped and should be re-measured. */
export interface TokenWritePlan extends WritePlan {
  textsToMeasure: TextToMeasure[];
  /** Ops of the batch that changed nothing (see {@link PlanBuilder.track}). */
  noopOps?: NoopOp[];
}

/** Change types that only edit the token library. */
const LIB_CHANGES = new Set([
  'set-token',
  'set-token-set',
  'set-token-theme',
  'set-tokens-status',
  'move-token-set',
  'set-tokens-source',
  'set-own-tokens-status',
]);

export class PlanBuilder {
  readonly work: ReplicaFile;
  readonly changes: Change[] = [];
  readonly warnings: string[] = [];
  readonly rootIds: Uuid[] = [];
  readonly textsToMeasure = new Map<string, TextToMeasure>();
  private readonly guards = new Map<string, Precondition>();
  private tokenIdx: TokenIndex | undefined;
  /** Prefix for warnings (`op #2 (apply)`). */
  label = '';
  /** Why a token layers link may be missing from the library now (the propagation's warning). */
  missingCause: string | undefined;
  /** What to do about it, with `missingCause` (default: create the token again). */
  missingRemedy: string | undefined;
  readonly noopOps: NoopOp[] = [];

  /**
   * Run op `index` of the caller's batch; record it as a no-op when it emits
   * nothing, or only library changes that leave the library (sets, tokens,
   * themes and the active themes / sets) as it was. Those changes are
   * dropped: an unchanged `update-token` writes no revision. Returns whether
   * the op was a no-op.
   */
  track(index: number, label: string, run: () => void): boolean {
    const from = this.changes.length;
    const before = libraryState(this.work);
    runLabelled(this.label || `op #${index} ${label}`, run, !!this.label);
    const added = this.changes.slice(from);
    const noop =
      added.length === 0 ||
      (added.every((c) => LIB_CHANGES.has(c.type)) && same(before, libraryState(this.work)));
    if (!noop) return false;
    // they left the working copy as it was: nothing to undo there
    this.changes.length = from;
    this.noopOps.push({ index, label });
    return true;
  }
  readonly newId: () => Uuid;

  constructor(
    readonly original: ReplicaFile,
    opts: { newId?: () => Uuid } = {},
  ) {
    this.work = shareFile(original);
    this.newId = opts.newId ?? (() => randomUUID() as Uuid);
  }

  /** New tokens in sets that were inactive when created, checked once more at `finish`. */
  private readonly inactive = new Map<Uuid, { name: string; what: string[]; label: string }>();

  /**
   * `what` lands in a set that is not active now. Reported once per set by
   * `finish`, and only if the set is still inactive at the end of the plan
   * (a later op of the same plan may activate it, e.g. through a theme).
   */
  noteInactiveSet(setId: Uuid, setName: string, what: string): void {
    const e = this.inactive.get(setId) ?? { name: setName, what: [], label: this.label };
    e.name = setName;
    if (!e.what.includes(what)) e.what.push(what);
    this.inactive.set(setId, e);
  }

  /** The caller already said why `setId` stays inactive: no generic warning for it. */
  forgetInactiveSet(setId: Uuid): void {
    this.inactive.delete(setId);
  }

  private inactiveWarnings(): string[] {
    const active = new Set(getTokensStatus(this.work)?.activeSetIds ?? []);
    const out: string[] = [];
    for (const [id, e] of this.inactive) {
      if (active.has(id) || !this.work.tokens?.sets.some((x) => x.id === id)) continue;
      // a set of an inactive theme (mode/dark next to an active mode/light) is
      // expected: say when it resolves, not that something is wrong
      const theme = this.work.tokens.themes.find((t) => t.sets.includes(e.name));
      if (theme) {
        const msg = `set "${e.name}" belongs to theme "${theme.group ? `${theme.group}/` : ''}${theme.name}", not active now: its tokens resolve when that theme is activated`;
        out.push(e.label ? `${e.label}: ${msg}` : msg);
        continue;
      }
      const msg =
        e.what.length === 1
          ? `${e.what[0]} is in set "${e.name}", which is not active: it will not resolve until the set (or a theme with it) is active`
          : `set "${e.name}" is not active: its ${e.what.length} new token(s) will not resolve until the set (or a theme with it) is active`;
      out.push(e.label ? `${e.label}: ${msg}` : msg);
    }
    return out;
  }

  warn(msg: string): void {
    const m = this.label ? `${this.label}: ${msg}` : msg;
    if (!this.warnings.includes(m)) this.warnings.push(m);
  }

  fail(msg: string): never {
    throw new PlanError([this.label ? `${this.label}: ${msg}` : msg]);
  }

  /** Append changes and apply them to the working copy. */
  emit(...changes: Change[]): void {
    if (changes.length === 0) return;
    const report = applyChanges(this.work, changes);
    for (const s of report.skipped)
      this.fail(`internal: ${s.type} would have no effect (${s.reason})`);
    this.changes.push(...changes);
  }

  objects(pageId: Uuid): Objects {
    return liveObjects((this.work.data.pagesIndex[pageId]?.objects ?? {}) as Objects);
  }

  /**
   * The page's layers to look through (every layer, for the few that use a
   * token). Read what you need before the next `emit`: a layer held across it
   * keeps its old values (see `liveObjects`).
   */
  scan(pageId: Uuid): Readonly<Objects> {
    return (this.work.data.pagesIndex[pageId]?.objects ?? {}) as Objects;
  }

  shape(pageId: Uuid, id: Uuid): ShapeRecord | undefined {
    return this.objects(pageId)[id];
  }

  /** One `mod-obj` with the attributes that actually change. Returns the changed names. */
  mod(pageId: Uuid, id: Uuid, attrs: Rec, opts: { ignoreTouched?: boolean } = {}): string[] {
    const s = this.shape(pageId, id);
    if (!s) this.fail(`shape ${id} not found`);
    const ops = Object.entries(attrs)
      .filter(([k, v]) => !same(s![k], v))
      .map(([attr, val]) => ({
        type: 'set' as const,
        attr,
        val: val === undefined ? null : val,
        ...(opts.ignoreTouched ? { ignoreTouched: true } : {}),
      }));
    if (ops.length === 0) return [];
    this.emit({ type: 'mod-obj', pageId, id, operations: ops } as Change);
    return ops.map((o) => o.attr);
  }

  /**
   * Geometry edits through the engine's {@link GeometryEdit} (subtrees,
   * constraints, text position data). The value writes of tokens are sent
   * with `ignoreTouched`, as Penpot does.
   */
  geometry(pageId: Uuid, fn: (edit: GeometryEdit, ctx: PlanContext) => void): void {
    const ctx = new PlanContext(this.work, pageId, { newId: this.newId });
    const edit = new GeometryEdit(ctx);
    fn(edit, ctx);
    edit.commit();
    for (const w of ctx.warnings) this.warn(w);
    const changes = ctx.changes.map((c) => {
      if (c.type !== 'mod-obj') return c;
      return {
        ...c,
        operations: c.operations.map((o) => (o.type === 'set' ? { ...o, ignoreTouched: true } : o)),
      } as Change;
    });
    this.emit(...changes);
  }

  /** Precondition on a non-shape entity of the original file (token, set, theme, color…). */
  guard(kind: PreconditionKind, container: Uuid, id: Uuid, attrs?: string[]): void {
    const key = `${kind}|${container}|${id}`;
    if (this.guards.has(key)) return;
    // the original never changes: one token index for every guard
    if (kind.startsWith('token')) this.tokenIdx ??= tokenIndex(this.original);
    this.guards.set(
      key,
      captureEntityPrecondition(this.original, kind, container, id, attrs, this.tokenIdx),
    );
  }

  measureLater(pageId: Uuid, id: Uuid): void {
    this.textsToMeasure.set(`${pageId}|${id}`, { pageId, id });
  }

  /** Validate, simulate and diff. Throws {@link PlanError} on invalid or lossy plans. */
  finish(): TokenWritePlan {
    const original = this.original;
    const changes = this.changes;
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
    const preconditions: Precondition[] = [
      ...shapeGuards(original, changes),
      ...this.guards.values(),
    ];
    return {
      changes,
      inverse: sim.inverse,
      preconditions,
      diff: diffOf(original, sim.post, changes),
      warnings: [
        ...this.warnings,
        ...this.inactiveWarnings(),
        ...sim.report.approximate.map((a) => `local preview is approximate: ${a}`),
        ...sim.inexact,
      ],
      rootIds: [...new Set(this.rootIds)],
      textsToMeasure: [...this.textsToMeasure.values()],
      ...(this.noopOps.length ? { noopOps: [...this.noopOps] } : {}),
    };
  }
}

/** What a library change can alter: the token library and the active themes / sets. */
function libraryState(file: ReplicaFile): unknown {
  const data = file.data as unknown as { tokensSource?: string; ownTokensStatus?: unknown };
  return structuredClone({
    tokens: file.tokens,
    status: getTokensStatus(file) ?? null,
    source: data.tokensSource ?? null,
    own: data.ownTokensStatus ?? null,
  });
}

function same(a: unknown, b: unknown): boolean {
  if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
  return deepEqual(a, b);
}

/** One precondition per existing shape a `mod-obj` touches, on the attributes it sets. */
export function shapeGuards(original: ReplicaFile, changes: readonly Change[]): Precondition[] {
  const targets = new Map<string, { pageId: Uuid; id: Uuid; attrs: Set<string> }>();
  for (const c of changes) {
    if (c.type !== 'mod-obj' || !c.pageId) continue;
    const objs = original.data.pagesIndex[c.pageId]?.objects as Objects | undefined;
    if (!objs?.[c.id] || c.id === ROOT_ID) continue;
    const key = `${c.pageId}|${c.id}`;
    const t = targets.get(key) ?? { pageId: c.pageId, id: c.id, attrs: new Set<string>() };
    for (const o of c.operations) if (o.type === 'set') t.attrs.add(o.attr);
    targets.set(key, t);
  }
  return [...targets.values()].map((t) =>
    captureEntityPrecondition(original, 'shape', t.pageId, t.id, [...t.attrs]),
  );
}
