/**
 * Keep shapes in step with their tokens after a write that changed the token
 * library outside `planTokens` — an undo of a token update, typically. The
 * undo puts the token value back, but the shapes whose own undo was refused
 * (changed after the write) would keep the newer value: the file would say
 * one thing in the token and show another on the canvas. `withTokenResync`
 * appends the same re-resolution `update-token` does (`propagateInto`: every
 * shape that applies a token gets the token's value in the active themes,
 * only where it differs).
 */
import type { Change } from '@penpot-tools/penpot-model';
import { diffOf } from '../diff.ts';
import { simulate } from '../simulate.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { propagateInto } from './apply.ts';
import { tokensSourceId } from './source.ts';
import { PlanBuilder, shapeGuards } from './plan.ts';

/** Change types that edit the token library or which sets / themes are active. */
const TOKEN_LIBRARY_CHANGES = new Set<string>([
  'set-token',
  'set-token-set',
  'set-token-theme',
  'set-tokens-status',
  'set-own-tokens-status',
  'move-token-set',
  'rename-token-set-group',
  'set-tokens-source',
]);

/** The fields of a `mod-component` that only stamps a component as modified. */
const COMPONENT_TOUCH = new Set([
  'type',
  'id',
  'modifiedAt',
  'annotation',
  'variantId',
  'variantProperties',
]);

export function isTokenLibraryChange(change: Change): boolean {
  return TOKEN_LIBRARY_CHANGES.has(change.type);
}

export function changesTokenLibrary(changes: readonly Change[]): boolean {
  return changes.some(isTokenLibraryChange);
}

/**
 * A write that is token-library changes plus what follows from them: the
 * values propagated to the layers that apply the tokens and the layout
 * reflow (no structure, no `appliedTokens` edit, nothing else). Its shape
 * edits can be re-derived from the library, so it can be undone at the token
 * level.
 */
export function isDerivedTokenWrite(changes: readonly Change[]): boolean {
  if (!changesTokenLibrary(changes)) return false;
  return changes.every((c) => {
    if (isTokenLibraryChange(c) || c.type === 'reorder-children') return true;
    // a component whose main the propagation changed is stamped (sync.ts): bookkeeping
    if (c.type === 'mod-component') return Object.keys(c).every((k) => COMPONENT_TOUCH.has(k));
    if (c.type !== 'mod-obj') return false;
    return c.operations.every(
      (o) =>
        (o.type === 'set' && o.attr !== 'appliedTokens') ||
        (o.type === 'assign' && !('appliedTokens' in o.value)),
    );
  });
}

/**
 * `plan` plus the value writes that bring every token-bound shape in line
 * with the token library as the plan leaves it. Unchanged when the plan does
 * not touch the library, or nothing is out of step. Never throws: a re-sync
 * that cannot be planned is reported as a warning.
 */
export function withTokenResync<P extends WritePlan>(file: ReplicaFile, plan: P): P {
  if (!changesTokenLibrary(plan.changes)) return plan;
  let extra: Change[];
  let notes: string[];
  let texts: number;
  try {
    const b = new PlanBuilder(file);
    b.emit(...plan.changes);
    const n = b.changes.length;
    propagateInto(b);
    extra = b.changes.slice(n);
    notes = b.warnings;
    texts = b.textsToMeasure.size;
  } catch (err) {
    return {
      ...plan,
      warnings: [
        ...plan.warnings,
        `token re-sync not planned (${(err as Error).message}); run tokens apply on the layers that show stale values`,
      ],
    };
  }
  if (extra.length === 0) {
    // nothing to re-apply, but what could not be (a token the plan removed
    // that layers still link) is said
    const said = notes.filter((w) => !plan.warnings.includes(w));
    return said.length ? { ...plan, warnings: [...plan.warnings, ...said] } : plan;
  }
  const changes = [...plan.changes, ...extra];
  const sim = simulate(file, changes);
  const ids = new Set(extra.map((c) => (c as { id?: string }).id));
  return {
    ...plan,
    changes,
    inverse: sim.inverse,
    preconditions: [...plan.preconditions, ...shapeGuards(file, extra)],
    diff: diffOf(file, sim.post, changes),
    warnings: [
      ...plan.warnings,
      ...notes,
      `token values re-applied to ${ids.size} layer(s) so they match the token library`,
      ...(texts
        ? [
            `${texts} text(s) re-styled by a token: Penpot lays them out again when the file is opened`,
          ]
        : []),
    ],
  };
}

/**
 * `plan` plus this file's token values on the copies it creates or swaps in
 * (`rootIds` and everything under them, as the plan leaves them). A copy of
 * a library component carries the values its main has there (the library's
 * active themes); Penpot's editor re-resolves the tokens of the new copy
 * against the current file right after instantiating or swapping it
 * (`propagate-workspace-tokens` with `:root-ids`). Only those layers change;
 * a token this file does not have keeps the copy's value, with a warning.
 * Never throws (a re-sync that cannot be planned is a warning).
 */
export function withCopyTokens<P extends WritePlan>(
  file: ReplicaFile,
  plan: P,
  rootIds: readonly Uuid[],
): P {
  if (!rootIds.length) return plan;
  // cheap first: a copy is created by add-obj; none with tokens, nothing to do
  const bound = plan.changes.some(
    (c) =>
      c.type === 'add-obj' &&
      !!(c.obj as unknown as { appliedTokens?: Record<string, unknown> }).appliedTokens &&
      Object.keys((c.obj as unknown as { appliedTokens: Record<string, unknown> }).appliedTokens)
        .length > 0,
  );
  if (!bound) return plan;
  return resolveRootTokens(file, plan, rootIds, {
    cause: "not in this file's tokens: the copy keeps the value its component gave it",
    failed: (m) =>
      `the copy's tokens were not re-resolved against this file (${m}): tokens apply on its layers does it`,
    label: (name, id) => `copy "${name}" ${id}`,
    done: (layers, who) =>
      `${layers} layer(s) of ${who} take this file's token values (Penpot re-resolves a new copy's tokens against the file it lands in)`,
  });
}

/**
 * `plan` plus the library's token values on the main update-main writes
 * (`mainIds` and their layers): the copy showed its own file's token values
 * (another active theme, say); a token-bound attribute of the main follows
 * the library's tokens, not the copy. Penpot writes the copy's values as they
 * are (docs/penpot-deviations.md). Never throws.
 */
export function withMainTokens<P extends WritePlan>(
  library: ReplicaFile,
  plan: P,
  mainIds: readonly Uuid[],
): P {
  if (!mainIds.length || !plan.changes.length) return plan;
  return resolveRootTokens(library, plan, mainIds, {
    cause: "not in the library's tokens: the main keeps the copy's value",
    failed: (m) =>
      `the main's tokens were not re-resolved against the library (${m}): tokens apply on its layers there does it`,
    label: (name, id) => `main "${name}" ${id}`,
    done: (layers, who) =>
      `${layers} layer(s) of ${who} take the library's token values (the copy showed its own file's; a token-bound attribute follows the library's tokens)`,
  });
}

interface RootTokenWords {
  cause: string;
  failed: (message: string) => string;
  label: (name: string, id: string) => string;
  done: (layers: number, who: string) => string;
}

function resolveRootTokens<P extends WritePlan>(
  file: ReplicaFile,
  plan: P,
  rootIds: readonly Uuid[],
  words: RootTokenWords,
): P {
  let extra: Change[];
  let notes: string[];
  let layers: number;
  try {
    const b = new PlanBuilder(file);
    b.emit(...plan.changes);
    const n = b.changes.length;
    const pageIds = new Set<Uuid>();
    const shapeIds = new Set<string>();
    for (const root of rootIds)
      for (const pid of b.work.data.pages) {
        const objects = b.objects(pid);
        if (!objects[root]) continue;
        pageIds.add(pid);
        const stack: string[] = [root];
        while (stack.length) {
          const id = stack.pop()!;
          if (shapeIds.has(id)) continue;
          shapeIds.add(id);
          for (const c of (objects[id as Uuid]?.['shapes'] as string[] | undefined) ?? [])
            stack.push(c);
        }
      }
    const pages = [...pageIds];
    b.missingCause = words.cause;
    b.missingRemedy = tokensSourceId(b.work)
      ? `add it to the tokens source (tokens with fileId:"${tokensSourceId(b.work)}")`
      : 'create it in this file';
    propagateInto(b, { pageIds: pages, shapeIds });
    extra = b.changes.slice(n);
    notes = b.warnings;
    layers = new Set(extra.map((c) => (c as { id?: string }).id)).size;
  } catch (err) {
    return {
      ...plan,
      warnings: [...plan.warnings, words.failed((err as Error).message)],
    };
  }
  const said = notes.filter((w) => !plan.warnings.includes(w));
  if (extra.length === 0)
    return said.length ? { ...plan, warnings: [...plan.warnings, ...said] } : plan;
  const changes = [...plan.changes, ...extra];
  const sim = simulate(file, changes);
  // the copy by name and id: several copies in one call each get their line
  const copyLabel = rootIds
    .map((id) => {
      for (const pid of sim.post.data.pages) {
        const s = (
          sim.post.data.pagesIndex[pid]?.objects as Record<string, { name?: string }> | undefined
        )?.[id];
        if (s) return words.label(String(s.name), id);
      }
      return words.label('?', id);
    })
    .join(', ');
  return {
    ...plan,
    changes,
    inverse: sim.inverse,
    preconditions: [...plan.preconditions, ...shapeGuards(file, extra)],
    diff: diffOf(file, sim.post, changes),
    warnings: [...plan.warnings, ...said, words.done(layers, copyLabel)],
  };
}
