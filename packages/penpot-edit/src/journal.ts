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
import type { Change } from '@penpot-tools/penpot-model';
import { entityKey, partitionChanges } from './partition.ts';
import { checkPreconditions } from './preconditions.ts';
import { simulate } from './simulate.ts';
import { diffOf } from './diff.ts';
import { withTokenResync } from './tokens/resync.ts';
import type { Precondition, ReplicaFile, Uuid, WritePlan } from './types.ts';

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
   * Plan undoing `writeId` on the current `file`. The plan carries the
   * inverse changes and, as preconditions, the post-write state of every
   * touched entity. Parts whose entities changed after the write are left
   * out and explained in `warnings`; `refused` lists them.
   */
  async planUndo(file: ReplicaFile, writeId: string): Promise<WritePlan & { refused: string[] }> {
    const entries = await this.list(file.id);
    const entry = entries.find((e) => e.writeId === writeId);
    if (!entry) throw new UndoNotFoundError(writeId, file.id);
    const warnings: string[] = [];
    const refused: string[] = [];
    if (entries.some((e) => e.undoOf === writeId))
      warnings.push(`write ${writeId} was already undone once`);
    for (const note of entry.inexact ?? []) warnings.push(note);

    const failures = checkPreconditions(file, entry.postconditions);
    for (const f of failures) refused.push(`changed after write ${writeId}: ${f.reason}`);
    const failedKeys = new Set(failures.map((f) => entityKey(f)));
    const { kept, dropped } = partitionChanges(file, entry.inverse, failedKeys);
    for (const d of dropped) refused.push(`not undoing ${d.change.type} (${d.reason})`);
    warnings.push(...refused);

    const failedSet = new Set(failures.map((f) => entityKey(f)));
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
