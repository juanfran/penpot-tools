/**
 * Plan assembly for the component planners. Every change is applied to a
 * scratch copy of the file as soon as it is emitted (the way Penpot's
 * changes builder applies changes locally while it builds), so later steps
 * of one operation see the state the earlier ones leave. `finish()` turns
 * the result into a {@link WritePlan}: inverse, preconditions, diff.
 */
import { liveObjects, shareFile } from '../clone-file.ts';
import type { Change, ObjOperation } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { isPenpot221File } from '../client/save-command.ts';
import { diffOf, withDiffNotes } from '../diff.ts';
import { invertChangesWithReport } from '../inverse.ts';
import { ALL_ATTRS, captureEntityPrecondition } from '../preconditions.ts';
import type { DiffNote, PlanIntent, Precondition, ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { clone, type Objects, type Rec, type ShapeRecord } from './model.ts';

const asChange = (c: unknown) => c as Change;

export class PlanBuilder {
  readonly scratch: ReplicaFile;
  /** The file's override format (README "Two override formats"). */
  readonly v221: boolean;
  readonly changes: Change[] = [];
  readonly warnings: string[] = [];
  readonly rootIds: Uuid[] = [];
  readonly intents: PlanIntent[] = [];
  readonly notes: DiffNote[] = [];

  constructor(readonly file: ReplicaFile) {
    this.scratch = shareFile(file);
    this.v221 = isPenpot221File(file);
  }

  objects(pageId: Uuid): Objects {
    return liveObjects((this.scratch.data.pagesIndex[pageId]?.objects ?? {}) as Objects);
  }

  shape(pageId: Uuid, id: Uuid): ShapeRecord | undefined {
    return this.objects(pageId)[id];
  }

  /** Declare a removal the plan makes on purpose (see `PlanIntent`). */
  intend(intent: PlanIntent): void {
    this.intents.push(intent);
  }

  /** Label the diff entry of a layer (see `DiffNote`). */
  note(pageId: Uuid | undefined, id: Uuid, note: string): void {
    if (this.notes.some((n) => n.id === id && n.note === note)) return;
    this.notes.push({ id, ...(pageId ? { pageId } : {}), note });
  }

  warn(msg: string): void {
    if (!this.warnings.includes(msg)) this.warnings.push(msg);
  }

  /** Called with each change and the state before it, just before it is applied. */
  beforeEmit?: (change: Change, before: ReplicaFile) => void;

  emit(...cs: unknown[]): void {
    for (const c of cs) {
      const ch = asChange(c);
      this.beforeEmit?.(ch, this.scratch);
      applyChanges(this.scratch, [ch]);
      this.changes.push(ch);
    }
  }

  /** `mod-obj` with `set` operations for the attrs of `attrs` that differ from the scratch state. */
  setAttrs(
    pageId: Uuid,
    id: Uuid,
    attrs: Rec,
    opts: { ignoreTouched?: boolean; ignoreGeometry?: boolean; force?: boolean } = {},
  ): boolean {
    const shape = this.shape(pageId, id);
    if (!shape) return false;
    const ops: ObjOperation[] = [];
    for (const [attr, val] of Object.entries(attrs)) {
      if (!opts.force && sameValue(shape[attr], val)) continue;
      const op: ObjOperation = { type: 'set', attr, val: val === undefined ? null : clone(val) };
      if (opts.ignoreTouched) op.ignoreTouched = true;
      if (opts.ignoreGeometry) op.ignoreGeometry = true;
      ops.push(op);
    }
    if (ops.length === 0) return false;
    this.emit({ type: 'mod-obj', pageId, id, operations: ops });
    return true;
  }

  ops(pageId: Uuid, id: Uuid, operations: ObjOperation[]): void {
    if (operations.length) this.emit({ type: 'mod-obj', pageId, id, operations });
  }

  /**
   * Build the plan. Preconditions: every pre-existing shape the plan
   * modifies, moves or deletes must still have the values the plan was
   * computed from; new ids must still be free; touched components must be
   * unchanged. Component plans are atomic: half of a component operation is
   * a broken component.
   */
  finish(extraPreconditions: Precondition[] = []): WritePlan {
    const { inverse, inexact } = invertChangesWithReport(this.file, this.changes);
    // Checked on the final state only (composePlans drops the steps' own).
    const warnings = [
      ...this.warnings,
      ...inexact,
      ...variantSetWarnings(this.scratch, this.changes),
    ];
    return {
      changes: this.changes,
      inverse,
      preconditions: [...preconditionsFor(this.file, this.changes), ...extraPreconditions],
      diff: withDiffNotes(diffOf(this.file, this.scratch, this.changes), this.notes),
      warnings,
      rootIds: [...new Set(this.rootIds)],
      atomic: true,
      ...(this.intents.length ? { intents: [...this.intents] } : {}),
      ...(this.notes.length ? { diffNotes: [...this.notes] } : {}),
    };
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Preconditions for the entities `changes` touch, read from `file` (before the changes). */
export function preconditionsFor(file: ReplicaFile, changes: readonly Change[]): Precondition[] {
  const shapeAttrs = new Map<string, { pageId: Uuid; id: Uuid; attrs: Set<string> }>();
  const components = new Set<Uuid>();
  const add = (pageId: Uuid | undefined, id: Uuid, attrs: string[]) => {
    if (!pageId) return;
    const key = `${pageId}/${id}`;
    const e = shapeAttrs.get(key) ?? { pageId, id, attrs: new Set<string>() };
    for (const a of attrs) e.attrs.add(a);
    shapeAttrs.set(key, e);
  };
  for (const c of changes as unknown as Rec[]) {
    const pageId = c['pageId'] as Uuid | undefined;
    switch (c['type']) {
      case 'mod-obj': {
        const attrs: string[] = [];
        for (const op of c['operations'] as Rec[]) {
          if (op['type'] === 'set') attrs.push(String(op['attr']));
          else if (op['type'] === 'assign') attrs.push(...Object.keys(op['value'] as Rec));
          else if (op['type'] === 'set-touched') attrs.push('touched');
          else if (op['type'] === 'set-remote-synced') attrs.push('remoteSynced');
        }
        add(pageId, c['id'] as Uuid, attrs);
        break;
      }
      case 'del-obj':
        add(pageId, c['id'] as Uuid, [ALL_ATTRS]);
        break;
      case 'add-obj':
        add(pageId, c['id'] as Uuid, []);
        // The parent must exist; its child list matters only for an explicit index.
        if (c['parentId'])
          add(pageId, c['parentId'] as Uuid, typeof c['index'] === 'number' ? ['shapes'] : []);
        break;
      case 'mov-objects':
        add(pageId, c['parentId'] as Uuid, typeof c['index'] === 'number' ? ['shapes'] : []);
        for (const id of c['shapes'] as Uuid[]) add(pageId, id, ['parentId']);
        break;
      case 'add-component':
      case 'mod-component':
      case 'del-component':
      case 'restore-component':
        components.add(c['id'] as Uuid);
        break;
    }
  }
  const out: Precondition[] = [];
  for (const { pageId, id, attrs } of shapeAttrs.values()) {
    const exists = !!file.data.pagesIndex[pageId]?.objects?.[id];
    // New shapes: "must not exist yet" (hash null); existing: the attrs we read.
    out.push(captureEntityPrecondition(file, 'shape', pageId, id, exists ? [...attrs] : []));
  }
  for (const id of components)
    out.push(captureEntityPrecondition(file, 'component', '' as Uuid, id));
  return out;
}

/**
 * Chain planners: each step plans against the file as the previous steps
 * leave it; the result is one atomic plan (changes concatenated, inverse and
 * preconditions computed against the original file).
 */
export function composePlans(
  file: ReplicaFile,
  steps: ReadonlyArray<(current: ReplicaFile) => WritePlan>,
): WritePlan {
  const b = new PlanBuilder(file);
  const warnings: string[] = [];
  for (const step of steps) {
    const plan = step(b.scratch);
    b.emit(...plan.changes);
    for (const i of plan.intents ?? []) b.intend(i);
    for (const n of plan.diffNotes ?? []) b.note(n.pageId, n.id, n.note);
    warnings.push(
      ...plan.warnings.filter((w) => !warnings.includes(w) && !w.startsWith(VARIANT_SET_WARNING)),
    );
    b.rootIds.push(...plan.rootIds);
  }
  for (const w of warnings) b.warn(w);
  return b.finish();
}

/** Prefix of the end-of-plan variant set checks (see `variantSetWarnings`). */
export const VARIANT_SET_WARNING = 'variant set "';

/**
 * Problems Penpot flags on the variant sets `changes` touched, read on the
 * final state: two variants with the same property values.
 */
export function variantSetWarnings(post: ReplicaFile, changes: readonly Change[]): string[] {
  const comps = ((post.data as unknown as Rec)['components'] ?? {}) as Record<string, Rec>;
  const sets = new Set<string>();
  for (const c of changes as unknown as Rec[]) {
    if (c['type'] === 'add-component' || c['type'] === 'mod-component') {
      const v = comps[c['id'] as string]?.['variantId'];
      if (v) sets.add(String(v));
    }
  }
  const out: string[] = [];
  for (const vid of sets) {
    const members = Object.values(comps).filter((c) => c['variantId'] === vid && !c['deleted']);
    const seen = new Map<string, Rec>();
    for (const m of members) {
      const props = (m['variantProperties'] ?? []) as Array<{ name: string; value: string }>;
      const key = JSON.stringify(props.map((p) => p.value));
      const other = seen.get(key);
      if (other) {
        const formula = props
          .filter((p) => p.value.trim() !== '')
          .map((p) => `${p.name}=${p.value}`)
          .join(', ');
        const name = m['path'] ? `${String(m['path'])} / ${String(m['name'])}` : String(m['name']);
        out.push(
          `${VARIANT_SET_WARNING}${name}" has two variants with ${formula || 'the same values'} (${String(other['id'])}, ${String(m['id'])}); Penpot flags the set as invalid until one changes`,
        );
      } else seen.set(key, m);
    }
  }
  return out;
}
