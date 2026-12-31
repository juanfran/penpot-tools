/**
 * Append-only write journal: one JSON line per accepted write in
 * `<dir>/<fileId>.jsonl` (files 0600, dir 0700). Each entry keeps the
 * changes, their inverse and the post-write hash of everything they touched,
 * so `planUndo` can undo a write as long as nobody changed those things
 * afterwards — and say exactly what blocks the parts it refuses.
 */
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { noteStoredChanges, type Change } from '@penpot-tools/penpot-model';
import { entityKey, partitionChanges } from './partition.ts';
import { checkPreconditions, type PreconditionFailure } from './preconditions.ts';
import { ROOT_ID } from './apply/util.ts';
import { simulate } from './simulate.ts';
import { diffOf } from './diff.ts';
import { isTokenLibraryChange } from './tokens/plan.ts';
import { isDerivedTokenWrite, withTokenResync } from './tokens/resync.ts';
import type { Precondition, ReplicaFile, Uuid, WritePlan } from './types.ts';
import { isDerivedOnly, relaxDerived } from './undo-derived.ts';

export interface JournalEntry {
  writeId: string;
  fileId: Uuid;
  /** ISO timestamp of the write. */
  timestamp: string;
  /** revn the write was based on, and the revn after it. */
  baseRevn: number;
  revn: number;
  sessionId?: string;
  changes: Change[];
  inverse: Change[];
  /** Post-write state of every touched shape / entity (hash per attrs). */
  postconditions: Precondition[];
  /** What the inverse cannot restore exactly. */
  inexact?: string[];
  /** Set when this write was the undo of another one. */
  undoOf?: string;
  /** Free-form caller label (tool name, summary…). */
  label?: string;
}

export interface JournalOptions {
  /** Default `~/.config/penpot-tools/journal`. */
  dir?: string;
}

export function defaultJournalDir(): string {
  return join(homedir(), '.config', 'penpot-tools', 'journal');
}

export class UndoNotFoundError extends Error {
  constructor(writeId: string, fileId: string) {
    super(`no journal entry ${writeId} for file ${fileId}`);
    this.name = 'UndoNotFoundError';
  }
}

export class Journal {
  readonly dir: string;

  constructor(opts: JournalOptions = {}) {
    this.dir = opts.dir ?? defaultJournalDir();
  }

  private pathFor(fileId: string): string {
    return join(this.dir, `${fileId.replace(/[^A-Za-z0-9._-]/g, '_')}.jsonl`);
  }

  async append(entry: JournalEntry): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const path = this.pathFor(entry.fileId);
    await fs.appendFile(path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    await fs.chmod(path, 0o600);
  }

  /** Entries for a file, oldest first. */
  async list(fileId: Uuid): Promise<JournalEntry[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.pathFor(fileId), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const out: JournalEntry[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as JournalEntry);
      } catch {
        // a torn last line (crash mid-append) is ignored
      }
    }
    return out;
  }

  async get(fileId: Uuid, writeId: string): Promise<JournalEntry | undefined> {
    return (await this.list(fileId)).find((e) => e.writeId === writeId);
  }

  /**
   * The file a write was made on, from the journal alone (any file of this
   * journal's dir): what undo needs when the caller gives no file, e.g. a
   * copy-to-file write (made on its target file) undone by a later process.
   */
  async fileOf(writeId: string): Promise<Uuid | undefined> {
    let names: string[];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return undefined;
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const raw = await fs.readFile(join(this.dir, name), 'utf8').catch(() => '');
      if (!raw.includes(writeId)) continue;
      for (const line of raw.split('\n')) {
        if (!line.includes(writeId)) continue;
        try {
          const e = JSON.parse(line) as JournalEntry;
          if (e.writeId === writeId) return e.fileId;
        } catch {
          // a torn line
        }
      }
    }
    return undefined;
  }

  /**
   * Plan undoing `writeId` on the current `file`. The plan carries the
   * inverse changes and, as preconditions, the post-write state of every
   * touched entity. Parts whose entities changed after the write are left
   * out and explained in `warnings`; `refused` lists them.
   */
  async planUndo(file: ReplicaFile, writeId: string): Promise<UndoPlan> {
    const entries = await this.list(file.id);
    const entry = entries.find((e) => e.writeId === writeId);
    if (!entry) throw new UndoNotFoundError(writeId, file.id);
    // The inverse puts back what Penpot had stored, old attributes included
    // (a deleted layer from a 2020 file), even when this process never read
    // a file carrying them.
    noteStoredChanges(entry.inverse as unknown as ReadonlyArray<unknown>);
    const warnings: string[] = [];
    const refused: string[] = [];
    if (entries.some((e) => e.undoOf === writeId))
      warnings.push(`write ${writeId} was already undone once`);
    for (const note of entry.inexact ?? []) warnings.push(note);

    const all = [
      ...checkPreconditions(file, entry.postconditions),
      ...pagesWithNewLayers(file, entry),
    ];
    // Layers whose only changes since are recomputed ones (text layout, a
    // layout's positions and sizes) do not block: their inverse skips those
    // and the layout pass recomputes them (undo-derived.ts).
    const derived = all.filter((f) => isDerivedOnly(file, f));
    const failures = all.filter((f) => !derived.includes(f));
    // Token-library changes plus the shape values derived from them, with
    // layers changed since (a later reflow, typically): undo the library and
    // derive the layers again from the current file, instead of refusing
    // every layer that moved.
    if (failures.length && isDerivedTokenWrite(entry.changes)) {
      return tokenLevelUndo(file, entry, failures, warnings);
    }
    for (const f of failures) refused.push(`changed after write ${writeId}: ${f.reason}`);
    const failedKeys = new Set(failures.map((f) => entityKey(f)));
    const parts = partitionChanges(file, relaxDerived(file, entry.inverse, derived), failedKeys);
    const { dropped } = parts;
    // The inverse of a move restores the old parent's order too. With every
    // move and edit refused, that order alone undoes nothing the write did
    // (unless the write itself reordered that parent): refused, not "undone".
    const reordered = new Set(
      (entry.changes as unknown as Array<Record<string, unknown>>)
        .filter((c) => c['type'] === 'reorder-children')
        .map((c) => String(c['parentId'])),
    );
    const onlyOrder =
      (refused.length > 0 || dropped.length > 0) &&
      parts.kept.every((c) => {
        const r = c as unknown as Record<string, unknown>;
        return r['type'] === 'reorder-children' && !reordered.has(String(r['parentId']));
      });
    const reverted = onlyOrder ? [] : parts.kept;
    for (const d of dropped) refused.push(`not undoing ${d.change.type} (${d.reason})`);
    warnings.push(...refused);
    // board guides the undo would leave off their board (changed or added
    // since): they follow it, or go with it, as in Penpot
    const follow = guidesWithTheirBoards(file, reverted);
    const kept = [...reverted, ...follow.changes];
    warnings.push(...follow.notes);

    const failedSet = new Set(all.map((f) => entityKey(f)));
    const preconditions = entry.postconditions.filter((p) => !failedSet.has(entityKey(p)));
    const sim = simulate(file, kept);
    // An undone token value is re-applied to every layer that uses the token,
    // the refused ones included, as update-token does.
    return withTokenResync(file, {
      changes: kept,
      inverse: sim.inverse,
      preconditions,
      diff: diffOf(file, sim.post, kept),
      warnings,
      rootIds: [],
      refused,
      atomic: false,
    });
  }
}

export interface UndoPlan extends WritePlan {
  refused: string[];
  /** Set when the write was undone at the token level: what was done, one line. */
  tokenLevel?: string;
}

const LIBRARY_KINDS = new Set(['token', 'token-set', 'token-theme']);

/**
 * Undo a derived token write by its library changes only: their inverse
 * (minus what someone changed since), then every layer that applies a token
 * re-resolved from the current file (`withTokenResync`), so later layout or
 * other edits of those layers are kept and never block the undo.
 */
function tokenLevelUndo(
  file: ReplicaFile,
  entry: JournalEntry,
  failures: ReturnType<typeof checkPreconditions>,
  warnings: string[],
): UndoPlan {
  const refused: string[] = [];
  const libFailures = failures.filter((f) => LIBRARY_KINDS.has(f.kind ?? 'shape'));
  for (const f of libFailures) refused.push(`changed after write ${entry.writeId}: ${f.reason}`);
  const failedKeys = new Set(libFailures.map((f) => entityKey(f)));
  const library = entry.inverse.filter(isTokenLibraryChange);
  const { kept, dropped } = partitionChanges(file, library, failedKeys);
  for (const d of dropped) refused.push(`not undoing ${d.change.type} (${d.reason})`);
  const preconditions = entry.postconditions.filter(
    (p) => LIBRARY_KINDS.has(p.kind ?? 'shape') && !failedKeys.has(entityKey(p)),
  );
  const sim = simulate(file, kept);
  const plan = withTokenResync(file, {
    changes: kept,
    inverse: sim.inverse,
    preconditions,
    diff: diffOf(file, sim.post, kept),
    warnings: [...warnings, ...refused],
    rootIds: [],
    atomic: false,
  });
  const layers = new Set(plan.changes.slice(kept.length).map((c) => (c as { id?: string }).id))
    .size;
  const later = failures.filter((f) => !LIBRARY_KINDS.has(f.kind ?? 'shape'));
  const attrs = [...new Set(later.flatMap((f) => f.changedAttrs ?? []))];
  const shown = attrs.slice(0, 6).join(', ') + (attrs.length > 6 ? ', …' : '');
  return {
    ...plan,
    refused,
    tokenLevel:
      `undone at the token level: ${kept.length} token library change(s) reverted` +
      revertedTokens(file, kept) +
      (dropped.length ? ` (${dropped.length} not: changed since)` : '') +
      `, then ${layers} layer(s) re-resolved from their tokens on the current file` +
      (later.length
        ? `; ${later.length} layer(s) changed since the write${shown ? ` (${shown})` : ''} are not reverted, only their token values re-resolved`
        : ''),
  };
}

/** ` (color.accent → #0d9488 in mode/light, …)`: the tokens an undo puts back. */
function revertedTokens(file: ReplicaFile, changes: readonly Change[]): string {
  const sets = file.tokens?.sets ?? [];
  const items: string[] = [];
  for (const c of changes) {
    if (c.type !== 'set-token') continue;
    const set = sets.find((x) => x.id === c.setId);
    const was = set?.tokens.find((t) => t.id === c.tokenId);
    const name = c.attrs?.name ?? was?.name ?? c.tokenId;
    const where = set ? ` in ${set.name}` : '';
    items.push(
      c.attrs === null
        ? `${name} removed${where}`
        : !was
          ? `${name} restored${where}`
          : `${name} → ${String(c.attrs.value)}${where}`,
    );
  }
  if (!items.length) return '';
  const shown =
    items.slice(0, 4).join(', ') + (items.length > 4 ? `, +${items.length - 4} more` : '');
  return ` (${shown})`;
}

/**
 * Pages the undo would delete (the inverse of a page create / duplicate)
 * that hold layers the write did not leave there: someone added them since,
 * and deleting the page would take them. A failure for the page, so the
 * delete is refused with what it would lose.
 */
function pagesWithNewLayers(file: ReplicaFile, entry: JournalEntry): PreconditionFailure[] {
  const out: PreconditionFailure[] = [];
  for (const c of entry.inverse as unknown as Array<Record<string, unknown>>) {
    if (c['type'] !== 'del-page') continue;
    const pageId = c['id'] as Uuid;
    const page = file.data.pagesIndex[pageId];
    if (!page) continue;
    const known = new Set(
      entry.postconditions
        .filter((p) => (p.kind ?? 'shape') === 'shape' && p.pageId === pageId)
        .map((p) => p.shapeId as string),
    );
    const objects = (page.objects ?? {}) as unknown as Record<string, Record<string, unknown>>;
    const added = Object.keys(objects).filter((id) => id !== ROOT_ID && !known.has(id));
    if (!added.length) continue;
    const names = added
      .slice(0, 5)
      .map((id) => `"${String(objects[id]?.['name'] ?? id)}"`)
      .join(', ');
    out.push({
      kind: 'page',
      pageId,
      shapeId: pageId,
      attrs: [],
      hash: '',
      reason: `page "${String((page as unknown as Record<string, unknown>)['name'] ?? pageId)}" has ${added.length} layer(s) added since (${names}${added.length > 5 ? ', …' : ''}): not deleted, so they are kept`,
    });
  }
  return out;
}

/**
 * The board guides a set of undo changes leaves behind: a guide (changed or
 * added since, so not reverted itself) whose board the changes move or delete.
 * As Penpot does, it moves with its board (by the board's offset on its axis,
 * to the board's page) or is removed with it.
 */
function guidesWithTheirBoards(
  file: ReplicaFile,
  kept: readonly Change[],
): { changes: Change[]; notes: string[] } {
  const changes: Change[] = [];
  const notes: string[] = [];
  if (!kept.length) return { changes, notes };
  const touched = new Set(
    (kept as unknown as Array<Record<string, unknown>>)
      .filter((c) => c['type'] === 'set-guide')
      .map((c) => String(c['id'])),
  );
  type Rec = Record<string, unknown>;
  const guided = Object.entries(file.data.pagesIndex).flatMap(([pageId, page]) =>
    Object.values(((page as unknown as Rec)['guides'] ?? {}) as Record<string, Rec>)
      .filter((g) => typeof g['frameId'] === 'string' && !touched.has(String(g['id'])))
      .map((g) => ({ pageId, g })),
  );
  if (!guided.length) return { changes, notes };
  const post = simulate(file, kept).post;
  const objectsOf = (f: ReplicaFile, pageId: string) =>
    f.data.pagesIndex[pageId]?.objects as unknown as Record<string, Rec> | undefined;
  // where the board is after the undo: on its page still, or on a page the
  // undo moves it to (not on that page before: a duplicated page keeps ids)
  const boardIn = (pageId: string, id: string) => {
    const here = objectsOf(post, pageId)?.[id];
    if (here) return { pageId, o: here };
    for (const other of Object.keys(post.data.pagesIndex)) {
      const o = objectsOf(post, other)?.[id];
      if (o && !objectsOf(file, other)?.[id]) return { pageId: other, o };
    }
    return undefined;
  };
  for (const { pageId, g } of guided) {
    if (!post.data.pagesIndex[pageId]) continue; // its page goes: the guide with it
    const fid = g['frameId'] as string;
    const before = (file.data.pagesIndex[pageId]?.objects as unknown as Record<string, Rec>)?.[fid];
    if (!before) continue; // already off its board before the undo
    const label = `guide ${String(g['id'])} on board "${String(before['name'] ?? fid)}"`;
    const after = boardIn(pageId, fid);
    if (!after) {
      changes.push({ type: 'set-guide', pageId, id: g['id'], params: null } as unknown as Change);
      notes.push(`${label} removed with its board (Penpot removes a board's guides with it)`);
      continue;
    }
    const k = g['axis'] === 'x' ? 'x' : 'y';
    const at = (o: Rec) => Number((o['selrect'] as Rec | undefined)?.[k] ?? o[k] ?? 0);
    const d = at(after.o) - at(before);
    const params = { ...g, position: Number(g['position']) + d };
    if (after.pageId === pageId) {
      if (Math.abs(d) < 1e-9) continue;
      changes.push({ type: 'set-guide', pageId, id: g['id'], params } as unknown as Change);
      notes.push(`${label} moved with its board (${d > 0 ? '+' : ''}${d} on ${k})`);
      continue;
    }
    const to = (post.data.pagesIndex[after.pageId] as unknown as Rec | undefined)?.['name'];
    changes.push(
      { type: 'set-guide', pageId, id: g['id'], params: null } as unknown as Change,
      { type: 'set-guide', pageId: after.pageId, id: g['id'], params } as unknown as Change,
    );
    notes.push(`${label} moved with its board to page "${String(to ?? after.pageId)}"`);
  }
  return { changes, notes };
}
