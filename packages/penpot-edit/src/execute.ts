/**
 * `executeWrite`: the one path every write takes.
 *
 *   queue (per file, in process) → lockfile (per file, across processes)
 *   → refresh replica → check preconditions (and, with `basedOn`, what
 *   others changed since the caller's read) → drop the failing parts
 *   → simulate (inverse, hazards, structure) → validate → send
 *   → handle `rejected` → install the result locally → journal.
 *
 * With `dryRun` the plan is applied to a copy only and the resulting file is
 * returned in `preview`; nothing is locked, sent or journaled.
 */
import { shareFile } from './clone-file.ts';
import { randomUUID } from 'node:crypto';
import * as model from '@penpot-tools/penpot-model';
import type { Change } from '@penpot-tools/penpot-model';
import {
  ownSyncDiff,
  syncDiff,
  touchComponents,
  withComponentSync,
  type ComponentSyncResult,
} from './components/sync.ts';
import { preconditionsFor } from './components/builder.ts';
import { applyChanges } from './apply/index.ts';
import { deepEqual, type ShapeRecord } from './apply/util.ts';
import { diffOf, mergeDiff, withDiffNotes } from './diff.ts';
import {
  effectiveBoards,
  layoutDiff,
  pruneNoopChanges,
  reflowBoards,
  withLayout,
  type LayoutPassOptions,
  type ReflowedBoard,
} from './layout/index.ts';
import { Journal } from './journal.ts';
import { parseRendererOverride, type EditorRenderer } from './client/editor-renderer.ts';
import { layoutFitWarnings } from './lint/fit.ts';
import { ignoredBoundWarnings } from './lint/hug-bounds.ts';
import { fillShareWarnings } from './lint/fill-shares.ts';
import { acquireFileLock, type FileLock, type LockOptions } from './lock.ts';
import { entityKey, partitionChanges } from './partition.ts';
import {
  ALL_ATTRS,
  baseConflicts,
  captureEntityPrecondition,
  capturePostconditions,
  checkPreconditions,
  checkedSinceRead,
  describeTarget,
  removedBy,
  indexFor,
  lookupEntity,
  type PreconditionFailure,
} from './preconditions.ts';
import { defaultWriteQueue, type KeyedQueue } from './queue.ts';
import { stampsServerDates, touchedIds, type ReplicaStore } from './replica.ts';
import { rememberTokenSource } from './tokens/source.ts';

import { simulate } from './simulate.ts';
import type {
  PenpotWriteClient,
  Precondition,
  PreconditionKind,
  ReplicaFile,
  Uuid,
  WritePlan,
  WriteResult,
} from './types.ts';

export type ChangeValidator = (
  changes: readonly Change[],
  file: ReplicaFile,
) => string[] | Promise<string[]>;

/** The revision the caller read an entity at (`undefined`: not checked). */
export type BaseOf = (target: {
  kind: PreconditionKind;
  pageId: Uuid;
  shapeId: Uuid;
}) => number | undefined;

export interface ExecuteWriteArgs {
  client: PenpotWriteClient;
  store: ReplicaStore;
  fileId: Uuid;
  plan: WritePlan;
  dryRun?: boolean;
  /**
   * The revision the caller read before deciding this write. What other
   * sessions changed since then (the replica's foreign change log) is checked
   * against the plan's preconditions, attribute by attribute: a part that
   * relies on an attribute someone else changed since is a failed
   * precondition (old → new), like a change made after planning. Without
   * it, only changes made after planning are caught. A revision this store
   * cannot account for (never read here, older than its log, a restored
   * version, a write of ours whose outcome was lost) refuses the write.
   *
   * A function gives each entity its own base (what the caller last read of
   * that layer, page or asset); `undefined` leaves the entity unchecked.
   */
  basedOn?: number | BaseOf;
  /** Where to record the write for undo. `null` = do not journal. Default: a `Journal` in the default dir. */
  journal?: Journal | null;
  /** In-process queue. Default: the process-wide one. */
  queue?: KeyedQueue;
  /** Cross-process lock options, or `false` to skip the lockfile. */
  lock?: LockOptions | false;
  /** Penpot session id for the update (default: random per write). */
  sessionId?: string;
  /** Free-form label stored in the journal. */
  label?: string;
  /** When this write undoes another one (journal bookkeeping). */
  undoOf?: string;
  /**
   * Replace the change validator. Default: `validateChanges` from
   * `@penpot-tools/penpot-model` when that package exports it.
   */
  validate?: ChangeValidator | null;
  /**
   * Sync the copies (in this file) of every component main the plan edits,
   * as the Penpot editor does after an edit (default true). Without it the
   * copies stay stale: opening the file does not sync them.
   */
  componentSync?: boolean;
  /**
   * Re-lay out the flex / grid boards the plan affects, as the Penpot editor
   * does after an edit (default on; `false` turns it off). Pass a text
   * measurer so texts the layout resizes get their height and position-data
   * (without one they are cleared and Penpot lays them out on open).
   * `executeUndo` turns it off for an exact undo (its inverse restores the
   * previous geometry) and keeps it for a partial or out-of-order one.
   */
  layout?: LayoutPassOptions | false;
  /**
   * Warn about layout problems the write leaves (children sticking out of
   * their layout / clipping board, fill children in a hugging parent), on
   * the subtrees it touched or re-laid out (default: on when `layout` is).
   */
  layoutCheck?: boolean;
  /**
   * Called once every check has passed, right before the changes are sent
   * (never on a dry run, a refusal or a rejection). It may return string
   * substitutions (placeholder → real value, e.g. made-up media ids → the
   * ids of images uploaded only now): they are applied to every string and
   * key of the changes, the journal entry and the result's plan, and the
   * local replica is refetched on the next read. Throwing aborts the write
   * (nothing sent).
   */
  beforeSend?: () => Promise<Readonly<Record<string, string>> | undefined>;
}

/** Every string (and object key) equal to a key of `map` → its value, deep. */
export function substituteStrings<T>(value: T, map: Readonly<Record<string, string>>): T {
  const sub = (v: unknown): unknown => {
    if (typeof v === 'string') return Object.hasOwn(map, v) ? map[v] : v;
    if (Array.isArray(v)) return v.map(sub);
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[Object.hasOwn(map, k) ? map[k]! : k] = sub(x);
      return out;
    }
    return v;
  };
  return sub(value) as T;
}

/**
 * The editor whose layout a write follows: `PENPOT_EDITOR_RENDERER`
 * (`wasm` / `svg`) when set, else what the client says the editor runs for
 * this user in the file's team (`client/editor-renderer.ts`), else `wasm`.
 */
export async function writeRenderer(
  client: PenpotWriteClient,
  teamId: Uuid | undefined,
): Promise<EditorRenderer> {
  const forced = parseRendererOverride(process.env['PENPOT_EDITOR_RENDERER']);
  if (forced) return forced;
  if (!client.editorRenderer) return 'wasm';
  try {
    return (await client.editorRenderer(teamId)).renderer;
  } catch {
    return 'wasm';
  }
}

/** Default validator: penpot-model's `validateChanges`, if present (guarded so this compiles without it). */
export const defaultValidator: ChangeValidator = (changes, file) => {
  const fn = (model as unknown as Record<string, unknown>)['validateChanges'];
  if (typeof fn !== 'function') return [];
  // copies keep the undeclared attributes their stored source carries
  model.noteStoredShapeAttrs(file.data);
  const objectsFor = (id: string) => {
    for (const pid of file.data.pages) {
      const s = (
        file.data.pagesIndex[pid]?.objects as
          | Record<string, { type?: string; name?: string }>
          | undefined
      )?.[id];
      if (s) return s;
    }
    return undefined;
  };
  const res = (fn as (c: readonly unknown[], o?: unknown) => unknown)(changes, {
    shapeType: (id: string) => objectsFor(id)?.type,
    shapeName: (id: string) => objectsFor(id)?.name,
  });
  if (res && typeof res === 'object' && 'ok' in res) {
    const r = res as { ok: boolean; errors?: string[] };
    return r.ok ? [] : (r.errors ?? ['invalid changes']);
  }
  if (Array.isArray(res)) return res.map(String);
  return [];
};

export async function executeWrite(args: ExecuteWriteArgs): Promise<WriteResult> {
  const queue = args.queue ?? defaultWriteQueue;
  return queue.run(args.fileId, () => executeLocked(args));
}

function result(
  args: ExecuteWriteArgs,
  writeId: string,
  revn: number,
  plan: WritePlan,
  extra: Partial<WriteResult> & Pick<WriteResult, 'status'>,
): WriteResult {
  return {
    writeId,
    fileId: args.fileId,
    revn,
    plan,
    dryRun: !!args.dryRun,
    failedPreconditions: [],
    ...extra,
  };
}

async function executeLocked(args: ExecuteWriteArgs): Promise<WriteResult> {
  const meta: { since?: WriteResult['since'] } = {};
  const res = await executeLockedBody(args, meta);
  return meta.since && !res.since ? { ...res, since: meta.since } : res;
}

async function executeLockedBody(
  args: ExecuteWriteArgs,
  meta: { since?: WriteResult['since'] },
): Promise<WriteResult> {
  const { client, store, fileId, dryRun } = args;
  const writeId = randomUUID();
  let lock: FileLock | null = null;
  if (!dryRun && args.lock !== false) lock = await acquireFileLock(fileId, args.lock || {});
  try {
    // Under the lock: the revision the plan is checked against is the backend's now.
    const replica = await store.get(fileId, { revalidate: true });
    const warnings: string[] = [];

    // 1. preconditions ----------------------------------------------------
    let failed: PreconditionFailure[] = checkPreconditions(replica, args.plan.preconditions);
    if (args.basedOn !== undefined) {
      // what the plan deletes: its children lists count (others' layers in it go too)
      const removed = removedBy(replica, args.plan.changes);
      // Preconditions grouped by the revision their entity was read at.
      const groups = new Map<number, Precondition[]>();
      const fixed = typeof args.basedOn === 'number' ? args.basedOn : undefined;
      if (fixed !== undefined) groups.set(fixed, []);
      for (const p of args.plan.preconditions) {
        if (!checkedSinceRead(p, removed)) continue;
        const b =
          fixed ??
          (args.basedOn as BaseOf)({
            kind: p.kind ?? 'shape',
            pageId: p.pageId,
            shapeId: p.shapeId,
          });
        if (b === undefined) continue;
        const g = groups.get(b);
        if (g) g.push(p);
        else groups.set(b, [p]);
      }
      const base: PreconditionFailure[] = [];
      let others: [number, number] | undefined;
      for (const [revn, ps] of [...groups].sort((a, b) => a[0] - b[0])) {
        const log = store.changesSince(fileId, revn);
        if (!log.ok) {
          const index = indexFor(replica, ps);
          const unchecked = ps.map((p) => {
            const kind = p.kind ?? 'shape';
            const e = lookupEntity(replica, kind, p.pageId, p.shapeId, index);
            return { kind, pageId: p.pageId, id: p.shapeId, what: describeTarget(p, replica, e) };
          });
          const names = [...new Set(unchecked.map((u) => u.what))];
          const listed = `${names.slice(0, 5).join(', ')}${names.length > 5 ? `, +${names.length - 5} more` : ''}`;
          warnings.push(
            `cannot check what others changed since revn ${revn}${names.length ? ` (${listed})` : ''}: ${log.reason}. Nothing was written: read ${names.length ? (names.length === 1 ? 'it' : 'them') : 'the file'} again and plan from that.`,
          );
          return result(args, writeId, replica.revn, args.plan, {
            status: 'refused',
            warnings,
            since: { revn, unknown: log.reason, ...(unchecked.length ? { unchecked } : {}) },
          });
        }
        base.push(
          ...baseConflicts(replica, ps, log.touches, revn, removed, store.placedByUs(fileId)),
        );
        if (log.revns)
          others = others
            ? [Math.min(others[0], log.revns[0]), Math.max(others[1], log.revns[1])]
            : log.revns;
      }
      // A change since the read explains a change since planning: one line per entity.
      const keys = new Set(base.map(entityKey));
      failed = [...base, ...failed.filter((f) => !keys.has(entityKey(f)))];
      const oldest = Math.min(...groups.keys());
      if (groups.size) meta.since = { revn: oldest, ...(others ? { others } : {}) };
    }
    let changes = args.plan.changes;
    if (failed.length) {
      for (const f of failed) warnings.push(`precondition failed: ${f.reason}`);
      if (args.plan.atomic) {
        warnings.push('plan is atomic: nothing was written');
        return refused(args, writeId, replica, warnings, failed);
      }
      const part = partitionChanges(replica, changes, new Set(failed.map(entityKey)));
      for (const d of part.dropped)
        warnings.push(`skipped change #${d.index} (${d.change.type}): ${d.reason}`);
      changes = part.kept;
    }
    const remeasure = args.plan.remeasure?.length ? args.plan.remeasure : null;
    if (changes.length === 0 && !remeasure) {
      return result(
        args,
        writeId,
        replica.revn,
        { ...args.plan, changes: [], inverse: [] },
        {
          status: failed.length ? 'refused' : 'noop',
          failedPreconditions: failed,
          warnings,
        },
      );
    }

    // Set operations that write the value already there (e.g. `show` on a
    // visible layer) are not changes.
    changes = dropNoopSets(replica, changes);
    if (changes.length === 0 && !remeasure) {
      return result(
        args,
        writeId,
        replica.revn,
        { ...args.plan, changes: [], inverse: [], diff: [] },
        { status: 'noop', failedPreconditions: failed, warnings },
      );
    }

    // 2. layout + component sync: what the editor does after an edit -------
    // Layout on the edited shapes, then copies follow the mains (which the
    // reflow may have changed), then layout on what the sync changed, until
    // nothing new comes out.
    const planned = changes;
    let sync: ComponentSyncResult | null = null;
    const layoutOn = args.layout !== false;
    const layoutOpts: LayoutPassOptions =
      args.layout && typeof args.layout === 'object' ? { ...args.layout } : {};
    if (layoutOn && !layoutOpts.renderer)
      layoutOpts.renderer = await writeRenderer(args.client, replica.teamId);
    const reflowed: ReflowedBoard[] = [];
    const engineAdded: Change[] = [];
    const engineWarnings: string[] = [];
    // `remeasure`: fresh text measurements and a full re-layout of the
    // subtrees asked for, before the usual pass (which syncs their copies).
    const remeasured = new Set<string>();
    if (remeasure) {
      const r = await remeasureSubtrees(replica, changes, remeasure, layoutOpts, layoutOn);
      for (const w of r.warnings) if (!engineWarnings.includes(w)) engineWarnings.push(w);
      changes = [...changes, ...r.added];
      engineAdded.push(...r.added);
      reflowed.push(...r.boards);
      for (const id of r.texts) remeasured.add(id);
    }
    let seed: readonly Change[] = changes;
    for (let round = 0; ; round++) {
      if (round >= 4) {
        engineWarnings.push(
          'layout and component sync kept changing each other after 4 rounds; the result may differ from what the editor saves',
        );
        break;
      }
      // Later rounds sync only the mains the latest reflow changed, from the
      // state before it: a full re-sync would undo the reflow of the copies.
      let syncBase: ReplicaFile = replica;
      let syncInput: readonly Change[] = changes;
      if (layoutOn) {
        const lay = await withLayout(replica, changes, layoutOpts, seed);
        for (const w of lay.warnings) if (!engineWarnings.includes(w)) engineWarnings.push(w);
        if (lay.added.length) {
          if (round > 0) {
            syncBase = shareFile(replica);
            applyChanges(syncBase, changes);
            syncInput = lay.added;
          }
          changes = lay.changes;
          engineAdded.push(...lay.added);
          reflowed.push(...lay.boards);
          if (round === 0) syncInput = changes;
        }
        if (round > 0 && !lay.added.length) break;
      }
      if (args.componentSync === false) break;
      const s0 = withComponentSync(syncBase, syncInput);
      const s: ComponentSyncResult =
        syncBase === replica ? s0 : { ...s0, changes: [...changes, ...s0.added] };
      for (const w of s.warnings) if (!engineWarnings.includes(w)) engineWarnings.push(w);
      if (!s.added.length) break;
      changes = s.changes;
      engineAdded.push(...s.added);
      sync = sync
        ? {
            ...s,
            copies: [
              ...sync.copies.filter((c) => !s.copies.some((x) => x.copyId === c.copyId)),
              ...s.copies,
            ],
            components: [
              ...sync.components,
              ...s.components.filter((c) => !sync!.components.some((x) => x.id === c.id)),
            ],
          }
        : s;
      seed = s.added;
      if (!layoutOn) break;
    }

    if (args.plan.layoutStarts)
      engineWarnings.push(...movedByLayout(replica, planned, changes, args.plan.layoutStarts));

    // Net no-ops of the engine (a copy synced to its main's size and hugged
    // back) are neither written nor reported.
    let reflowedFinal = reflowed;
    if (engineAdded.length) {
      const pruned = pruneNoopChanges(replica, changes, new Set(engineAdded), applyChanges);
      changes = pruned.changes;
      engineAdded.splice(0, engineAdded.length, ...pruned.engine);
      reflowedFinal = effectiveBoards(replica, pruned.post, reflowed);
      if (sync) {
        const objectsAt = (pageId: Uuid) =>
          (pruned.post.data.pagesIndex[pageId]?.objects ?? {}) as unknown as Record<
            string,
            Record<string, unknown>
          >;
        const touchedAttrs = new Map<string, Set<string>>();
        for (const c of pruned.engine as unknown as Array<Record<string, unknown>>) {
          if (c['type'] !== 'mod-obj') continue;
          const set = touchedAttrs.get(String(c['id'])) ?? new Set<string>();
          for (const o of c['operations'] as Array<Record<string, unknown>>) {
            if (typeof o['attr'] === 'string') set.add(o['attr']);
            else if (o['value']) for (const k of Object.keys(o['value'] as object)) set.add(k);
          }
          touchedAttrs.set(String(c['id']), set);
        }
        const subtree = (
          objects: Record<string, Record<string, unknown>>,
          id: string,
        ): string[] => [
          id,
          ...((objects[id]?.['shapes'] as string[] | undefined) ?? []).flatMap((k) =>
            subtree(objects, k),
          ),
        ];
        const copies = sync.copies
          .map((c) => {
            const attrs = new Set<string>();
            for (const sid of subtree(objectsAt(c.pageId), c.copyId))
              for (const a of touchedAttrs.get(sid) ?? []) attrs.add(a);
            return { ...c, attrs: c.attrs.filter((a) => attrs.has(a)) };
          })
          .filter((c) => c.attrs.length > 0);
        sync = copies.length ? { ...sync, copies } : null;
      }
    }

    // The editor's `touch-component` after a main changes: the new
    // `modifiedAt` the library-update notice of consumer files reads.
    if (args.componentSync !== false && changes.length) {
      const touches = touchComponents(replica, changes);
      if (touches.length) {
        changes = [...touches, ...changes];
        engineAdded.push(...touches);
      }
    }

    if (changes.length === 0) {
      // only a `remeasure` whose texts and layout were already up to date
      return result(
        args,
        writeId,
        replica.revn,
        {
          ...args.plan,
          changes: [],
          inverse: [],
          diff: [],
          warnings: [...args.plan.warnings, ...engineWarnings],
        },
        { status: 'noop', failedPreconditions: failed, warnings },
      );
    }

    // 3. simulate: inverse, hazards, structure ----------------------------
    const sim = simulate(replica, changes, { intents: args.plan.intents });
    if (sim.hazards.length) {
      warnings.push(...sim.hazards.map((h) => `refused, would lose data: ${h}`));
      return refused(args, writeId, replica, warnings, failed);
    }
    if (sim.structure.length) {
      warnings.push(
        failed.length
          ? 'refused the whole plan: applying only the parts whose preconditions hold would break the layer tree'
          : 'refused: the plan would break the layer tree',
        ...sim.structure.slice(0, 20),
      );
      return refused(args, writeId, replica, warnings, failed);
    }

    // 4. validate -----------------------------------------------------------
    const validator = args.validate === undefined ? defaultValidator : args.validate;
    if (validator) {
      const errors = await validator(changes, replica);
      if (errors.length) {
        warnings.push(...errors.map((e) => `invalid: ${e}`));
        return refused(args, writeId, replica, warnings, failed);
      }
    }
    for (const s of sim.report.skipped)
      warnings.push(`change #${s.index} (${s.type}) has no effect: ${s.reason}`);
    for (const a of sim.report.approximate) warnings.push(`local preview is approximate: ${a}`);
    for (const n of sim.inexact) warnings.push(n);
    if (layoutOn && args.layoutCheck !== false) {
      try {
        warnings.push(...layoutFitWarnings(replica, sim.post, changes));
        warnings.push(...ignoredBoundWarnings(sim.post, changes));
        warnings.push(
          ...fillShareWarnings(replica, sim.post, changes, layoutOpts.renderer, [
            ...args.plan.warnings,
            ...warnings,
          ]),
        );
      } catch {
        // A sanity check: never fails the write.
      }
    }

    const plan: WritePlan = {
      ...args.plan,
      changes,
      inverse: sim.inverse,
      // Synced copies are reported once per copy, reflowed boards once per
      // board, not shape by shape.
      diff: withDiffNotes(
        ownSyncDiff(
          replica,
          sim.post,
          args.plan.copySync,
          engineAdded.length
            ? mergeDiff([
                ...diffOf(replica, sim.post, [
                  ...planned,
                  ...changes.filter(
                    (c) => c.type === 'mod-obj' && remeasured.has((c as { id: string }).id),
                  ),
                ]),
                ...(sync ? syncDiff(sim.post, sync) : []),
                // layers the engine's sync / layout created or deleted (a copy
                // child put back): counted as such, not folded into the copy
                ...diffOf(replica, sim.post, engineAdded).filter(
                  (d) =>
                    (d.kind === 'created' || d.kind === 'deleted') &&
                    !planned.some((c) => (c as { id?: string }).id === d.id),
                ),
                ...layoutDiff(sim.post, reflowedFinal),
              ])
            : diffOf(replica, sim.post, changes),
        ),
        args.plan.diffNotes,
      ),
      warnings: [
        ...args.plan.warnings,
        ...engineWarnings.filter((w) => !args.plan.warnings.includes(w)),
      ],
      ...(engineAdded.length
        ? { preconditions: [...args.plan.preconditions, ...preconditionsFor(replica, engineAdded)] }
        : {}),
      ...(sync || args.plan.copySync?.copies.length
        ? {
            componentSync: {
              copies: (args.plan.copySync?.copies.length ?? 0) + (sync?.copies.length ?? 0),
              components: [
                ...new Set([
                  ...(args.plan.copySync?.components ?? []).map((c) => c.name),
                  ...(sync?.components ?? []).map((c) => c.name),
                ]),
              ],
            },
          }
        : {}),
      ...(reflowedFinal.length
        ? {
            layout: {
              boards: new Set(reflowedFinal.map((r) => r.boardId)).size,
              layers: new Set(reflowedFinal.flatMap((r) => r.items)).size,
              ...(layoutOpts.renderer === 'svg' ? { renderer: 'svg' as const } : {}),
            },
          }
        : {}),
    };

    if (dryRun) {
      return result(args, writeId, replica.revn, plan, {
        status: 'dry-run',
        failedPreconditions: failed,
        warnings,
        preview: sim.post,
      });
    }

    // 5. send ---------------------------------------------------------------
    const sessionId = args.sessionId ?? randomUUID();
    let postconditions = capturePostconditions(replica, sim.post, changes);
    // last-moment values (images uploaded only once the write is sure to go)
    const swap = await args.beforeSend?.();
    const swapped = !!swap && Object.keys(swap).length > 0;
    if (swapped) {
      changes = substituteStrings(changes, swap);
      // hashed values: captured again on the state with the real values
      postconditions = capturePostconditions(replica, substituteStrings(sim.post, swap), changes);
      sim.inverse = substituteStrings(sim.inverse, swap);
      Object.assign(plan, { changes, inverse: sim.inverse });
    }
    const baseRevn = replica.revn;
    let response;
    try {
      response = await client.updateFile({
        fileId,
        revn: baseRevn,
        vern: replica.vern,
        features: replica.features,
        changes,
        sessionId,
      });
    } catch (err) {
      // We cannot know whether it landed: never trust the replica again.
      store.invalidate(fileId, { ownOutcomeUnknown: true });
      throw err;
    }
    if (response.rejected) {
      store.invalidate(fileId);
      warnings.push('the backend rejected the changes; nothing was saved');
      return result(args, writeId, baseRevn, plan, {
        status: 'rejected',
        failedPreconditions: failed,
        rejected: response.rejected,
        warnings,
      });
    }

    // 6. install locally ------------------------------------------------------
    const ingest = store.commitWrite({
      fileId,
      baseRevn,
      sessionId,
      changes,
      post: sim.post,
      response,
      // the backend stamps library assets' `modifiedAt` (what the sync of
      // other files merges into their texts, and what Penpot's notice
      // compares): the next read refetches instead of trusting our copy
      // (and a write whose values were swapped at send time: the local copy holds the placeholders)
      approximate:
        sim.report.approximate.length > 0 ||
        stampsServerDates(changes) ||
        swapped ||
        !!response.relinked,
    });
    let finalConditions: Precondition[] = postconditions;
    if (ingest.foreignTouched.size) {
      const ours = touchedIds(changes);
      const both = [...ingest.foreignTouched].filter((id) => ours.has(id));
      if (both.length) {
        warnings.push(
          `another session edited ${both.length} of the same item(s) while this write was in flight: ${both.slice(0, 10).join(', ')}`,
        );
      }
      const now = ingest.needsRefetch ? undefined : store.peek(fileId);
      if (now) {
        const index = indexFor(now, postconditions);
        finalConditions = postconditions.map((p) =>
          captureEntityPrecondition(now, p.kind ?? 'shape', p.pageId, p.shapeId, p.attrs, index),
        );
      }
    }

    if (response.unlisted) {
      const [first, last] = response.unlisted;
      warnings.push(
        `another session saved revision ${first === last ? first : `${first}-${last}`} while this write was in flight, ` +
          'and Penpot does not say what it changed: read the layers written here again before relying on them',
      );
    }

    // 7. journal --------------------------------------------------------------
    const journal = args.journal === undefined ? new Journal() : args.journal;
    // An approximate local result (a boolean whose operands' curves run
    // along each other, path content only Penpot parses): Penpot stored its
    // own values, so the undo baseline is the file re-read from the server.
    // The same when others saved something we cannot see.
    if (journal && (sim.report.approximate.length || response.unlisted)) {
      finalConditions = await serverPostconditions(
        store,
        fileId,
        ingest.revn,
        finalConditions,
        sim.post,
      );
    }
    if (journal) {
      try {
        await journal.append({
          writeId,
          fileId,
          timestamp: new Date().toISOString(),
          baseRevn,
          revn: ingest.revn,
          sessionId,
          changes,
          inverse: sim.inverse,
          postconditions: finalConditions,
          ...(sim.inexact.length ? { inexact: sim.inexact } : {}),
          ...(args.undoOf ? { undoOf: args.undoOf } : {}),
          ...(args.label ? { label: args.label } : {}),
        });
      } catch (err) {
        warnings.push(
          `written, but could not be journaled (undo unavailable): ${(err as Error).message}`,
        );
      }
    }

    return result(args, writeId, ingest.revn, plan, {
      status: 'written',
      failedPreconditions: failed,
      warnings,
    });
  } finally {
    await lock?.release();
  }
}

function refused(
  args: ExecuteWriteArgs,
  writeId: string,
  replica: ReplicaFile,
  warnings: string[],
  failed: PreconditionFailure[],
): WriteResult {
  return result(
    args,
    writeId,
    replica.revn,
    { ...args.plan },
    { status: 'refused', failedPreconditions: failed, warnings },
  );
}

/** One line per board of `starts` whose first layout moved children from where they were. */
function movedByLayout(
  file: ReplicaFile,
  planned: readonly Change[],
  all: readonly Change[],
  { pageId, ids }: NonNullable<WritePlan['layoutStarts']>,
): string[] {
  const after = (changes: readonly Change[]) => {
    const f = shareFile(file);
    applyChanges(f, changes);
    return f.data.pagesIndex[pageId]!.objects as Record<string, ShapeRecord | undefined>;
  };
  const was = after(planned);
  const now = after(all);
  const at = (s: ShapeRecord, board: ShapeRecord) => {
    const [a, b] = [s, board].map((x) => x.selrect as unknown as { x: number; y: number });
    return { x: Math.round(a!.x - b!.x), y: Math.round(a!.y - b!.y) };
  };
  return ids.flatMap((id) => {
    const [b0, b1] = [was[id], now[id]];
    if (!b0 || !b1) return [];
    const moved = ((b0['shapes'] as string[] | undefined) ?? []).flatMap((k) => {
      const [k0, k1] = [was[k], now[k]];
      if (!k0 || !k1) return [];
      const [p, q] = [at(k0, b0), at(k1, b1)];
      if (Math.abs(p.x - q.x) <= 1 && Math.abs(p.y - q.y) <= 1) return [];
      return [`"${String(k0.name)}" ${p.x},${p.y} → ${q.x},${q.y}`];
    });
    if (!moved.length) return [];
    const more = moved.length > 4 ? `, +${moved.length - 4} more` : '';
    return [
      `"${String(b1.name)}" ${id}: its new layout moved ${moved.slice(0, 4).join(', ')}${more} (in the board); layoutFlexDir, padding, gap, alignItems and justifyContent place them`,
    ];
  });
}

/**
 * The `remeasure` request of a plan: every text in the subtrees measured
 * again (position-data replaced, auto texts resized) and their boards re-laid
 * out, on the file as `changes` leave it.
 */
async function remeasureSubtrees(
  file: ReplicaFile,
  changes: readonly Change[],
  targets: NonNullable<WritePlan['remeasure']>,
  opts: LayoutPassOptions,
  layoutOn: boolean,
): Promise<{ added: Change[]; boards: ReflowedBoard[]; warnings: string[]; texts: Set<string> }> {
  const out = { added: [] as Change[], boards: [] as ReflowedBoard[], warnings: [] as string[] };
  const texts = new Set<string>();
  if (!layoutOn || !opts.measureText) {
    out.warnings.push(
      'remeasure: text measurement is off for this write, nothing was re-measured (the texts keep their stored layout)',
    );
    return { ...out, texts };
  }
  const post = shareFile(file);
  applyChanges(post, changes);
  for (const t of targets) {
    const r = await reflowBoards(post, t.pageId, t.ids, {
      ...opts,
      measureAllTexts: true,
      forceTexts: true,
    });
    applyChanges(post, r.added);
    out.added.push(...r.added);
    out.boards.push(...r.boards);
    for (const w of r.warnings) if (!out.warnings.includes(w)) out.warnings.push(w);
    const objects = (post.data.pagesIndex[t.pageId]?.objects ?? {}) as unknown as Record<
      string,
      { type?: string }
    >;
    for (const c of r.added as unknown as Array<Record<string, unknown>>)
      if (c['type'] === 'mod-obj' && objects[String(c['id'])]?.type === 'text')
        texts.add(String(c['id']));
  }
  return { ...out, texts };
}

/** Attributes Penpot computes itself for bools, paths and the groups around them. */
const SERVER_DERIVED = new Set(['content', 'selrect', 'points', 'x', 'y', 'width', 'height']);
const SERVER_DERIVED_TYPES = new Set(['bool', 'path', 'group']);

/**
 * Postconditions of an approximate write as the server stored it: captured
 * from a re-read of the file at the write's revision. When someone else
 * wrote in between (or the re-read fails), the local ones without the
 * attributes Penpot derives on bools, paths and groups.
 */
async function serverPostconditions(
  store: ReplicaStore,
  fileId: Uuid,
  revn: number,
  conds: Precondition[],
  post: ReplicaFile,
): Promise<Precondition[]> {
  let fresh: ReplicaFile | undefined;
  try {
    fresh = await store.get(fileId);
  } catch {
    fresh = undefined;
  }
  if (fresh?.revn === revn) {
    const file = fresh;
    const index = indexFor(file, conds);
    return conds.map((p) =>
      captureEntityPrecondition(file, p.kind ?? 'shape', p.pageId, p.shapeId, p.attrs, index),
    );
  }
  return conds.map((p) => {
    if ((p.kind ?? 'shape') !== 'shape' || p.hash === null) return p;
    const shape = (
      post.data.pagesIndex[p.pageId]?.objects as unknown as
        | Record<string, Record<string, unknown>>
        | undefined
    )?.[p.shapeId];
    if (!shape || !SERVER_DERIVED_TYPES.has(String(shape['type']))) return p;
    const keys = p.attrs.includes(ALL_ATTRS) ? Object.keys(shape) : p.attrs;
    const attrs = keys.filter((k) => !SERVER_DERIVED.has(k));
    return captureEntityPrecondition(post, 'shape', p.pageId, p.shapeId, attrs);
  });
}

/** Plan + execute the undo of `writeId` in one call. */
export async function executeUndo(
  args: Omit<ExecuteWriteArgs, 'plan' | 'undoOf'> & { writeId: string; journal?: Journal },
): Promise<WriteResult & { refused: string[]; tokenLevel?: string; partial?: boolean }> {
  const journal = args.journal ?? new Journal();
  const file = await args.store.get(args.fileId);
  // undoing a switch back to the file's own tokens makes a library the
  // source again: its token library must be known to re-resolve the layers
  await rememberUndoTokenSources(
    args.store,
    file,
    (await journal.list(args.fileId)).find((e) => e.writeId === args.writeId)?.inverse ?? [],
  );
  const plan = await journal.planUndo(file, args.writeId);
  // An exact undo (nothing refused, nothing written since) restores the
  // geometry the layout had: no re-layout. A partial or out-of-order one
  // re-lays out the boards its inverse touches, as the editor would.
  const entry = (await journal.list(args.fileId)).find((e) => e.writeId === args.writeId);
  const exact = !!entry && plan.refused.length === 0 && file.revn === entry.revn;
  const res = await executeWrite({
    ...args,
    journal,
    plan,
    undoOf: args.writeId,
    layout: exact ? false : (args.layout ?? {}),
    // an exact undo's inverse already puts the copies back as they were (the
    // write's own sync is in it): syncing again would rebuild what was
    // missing before the write (a copy child someone else removed)
    ...(exact ? { componentSync: false } : {}),
  });
  const status = res.status === 'noop' && plan.refused.length ? 'refused' : res.status;
  return {
    ...res,
    status,
    warnings: [...plan.refused, ...(res.warnings ?? [])],
    refused: plan.refused,
    // written, but parts were refused (listed in `refused`)
    ...(status === 'written' && plan.refused.length ? { partial: true } : {}),
    ...(plan.tokenLevel ? { tokenLevel: plan.tokenLevel } : {}),
  };
}

/** Read, and make `file` know, the libraries `changes` make its tokens source. */
async function rememberUndoTokenSources(
  store: ReplicaStore,
  file: ReplicaFile,
  changes: readonly Change[],
): Promise<void> {
  for (const c of changes) {
    if (c.type !== 'set-tokens-source' || !c.libraryId || c.libraryId === file.id) continue;
    try {
      rememberTokenSource(file, await store.get(c.libraryId, { tokenSource: false }));
    } catch (err) {
      rememberTokenSource(file, {
        fileId: c.libraryId,
        tokens: null,
        error: (err as Error).message,
      });
    }
  }
}

/**
 * Drop `set` operations whose value is already the shape's, for attributes
 * no other change of the plan touches (so the comparison with the file
 * before the plan is exact); `mod-obj`s left empty go too.
 */
const FALSE_FLAGS = new Set(['hidden', 'blocked']);

function dropNoopSets(file: ReplicaFile, changes: readonly Change[]): Change[] {
  const touches = new Map<string, number>();
  const structural = new Set<string>();
  for (const c of changes as unknown as Array<Record<string, unknown>>) {
    if (c['type'] === 'mod-obj') {
      for (const o of c['operations'] as Array<Record<string, unknown>>) {
        const attrs =
          o['type'] === 'set'
            ? [String(o['attr'])]
            : o['type'] === 'assign'
              ? Object.keys(o['value'] as object)
              : ['*'];
        for (const a of attrs) {
          const k = `${String(c['id'])}|${a}`;
          touches.set(k, (touches.get(k) ?? 0) + 1);
        }
      }
    } else if (typeof c['id'] === 'string') structural.add(c['id']);
    for (const id of (c['shapes'] as string[] | undefined) ?? []) structural.add(id);
  }
  const out: Change[] = [];
  for (const c of changes) {
    const r = c as unknown as Record<string, unknown>;
    if (r['type'] !== 'mod-obj' || structural.has(String(r['id']))) {
      out.push(c);
      continue;
    }
    const shape = (
      file.data.pagesIndex[r['pageId'] as Uuid]?.objects as unknown as
        | Record<string, Record<string, unknown>>
        | undefined
    )?.[String(r['id'])];
    if (!shape) {
      out.push(c);
      continue;
    }
    const ops = (r['operations'] as Array<Record<string, unknown>>).filter((o) => {
      if (o['type'] !== 'set') return true;
      const attr = String(o['attr']);
      if (touches.get(`${String(r['id'])}|${attr}`) !== 1) return true;
      if (touches.has(`${String(r['id'])}|*`)) return true;
      // flags whose absence means false (a visible layer may store no `hidden`)
      const norm = (v: unknown) => (v === false && FALSE_FLAGS.has(attr) ? null : (v ?? null));
      return !deepEqual(norm(shape[attr]), norm(o['val']));
    });
    if (ops.length === (r['operations'] as unknown[]).length) out.push(c);
    else if (ops.length) out.push({ ...r, operations: ops } as unknown as Change);
  }
  return out;
}
