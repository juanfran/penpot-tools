/**
 * Which command saves a file. Penpot 2.21 retired `update-file` (it always
 * answers `update-file-v2-required`, before anything is saved) for
 * `update-file-v2`: another envelope (`commits`) and another answer
 * (`written` / `rejected` / `repair`, no `lagged`). Penpot's
 * `backend/src/app/rpc/commands/files_update.clj`, `schema:update-file-v2`
 * and `schema:update-file-v2-result`.
 */
import type { Change } from '@penpot-tools/penpot-model';
import type { Uuid } from '@penpot-tools/converter/types';
import type { ReplicaFile } from '../types.ts';
import { PenpotApiError } from './errors.ts';

export type SaveCommand = 'update-file' | 'update-file-v2';

/**
 * The migration that rewrites component overrides (0045, Penpot 2.21): a file
 * whose `migrations` name it comes from a server that has `update-file-v2`.
 */
export const OVERRIDES_MIGRATION = '0045-convert-component-overrides';

/**
 * The file is in the 2.21 format, so its Penpot is ≥ 2.21 (or was, before it
 * was rolled back): component overrides are groups (`swap-group`, one per
 * text style, `flip-group`; `components/README.md`).
 */
export function isPenpot221File(file: Pick<ReplicaFile, 'migrations'>): boolean {
  return !!file.migrations?.includes(OVERRIDES_MIGRATION);
}

/** The command to resend a refused save with, when the refusal is about the command itself. */
export function commandAfter(refused: SaveCommand, e: unknown): SaveCommand | undefined {
  if (!(e instanceof PenpotApiError)) return undefined;
  if (refused === 'update-file')
    return e.code === 'update-file-v2-required' ? 'update-file-v2' : undefined;
  // Unknown command: 404 with no code (a missing file is `object-not-found`).
  return e.status === 404 && !e.code ? 'update-file' : undefined;
}

/** The parameters of `update-file-v2` around the changes (`schema:update-file-v2`). */
const ENVELOPE = new Set([
  'session-id',
  'revn',
  'vern',
  'features',
  'commits',
  'commit-id',
  'base-revn',
  'undo-group',
  'tags',
]);

/**
 * Penpot does not take what we send with `command`, whatever the changes: the
 * command itself, or its envelope. `update-file-v2` says what is wrong only by
 * the last name of its path in the hint (`invalid params for update-file-v2
 * (tags)`, none for an unknown parameter): any other name is in a change.
 */
export function isContractRefusal(command: SaveCommand, e: unknown): boolean {
  if (commandAfter(command, e)) return true;
  if (!(e instanceof PenpotApiError) || !e.code) return false;
  if (/^update-file-.*required$/.test(e.code)) return true;
  if (command !== 'update-file-v2' || e.code !== 'params-validation') return false;
  const wrong = /\(([^()]+)\)$/.exec(e.hint ?? '')?.[1];
  return !wrong || ENVELOPE.has(wrong);
}

/** The instance does not take our saves: it is newer than this penpot-tools knows. */
export class PenpotTooNewError extends Error {
  constructor(baseUrl: string, cause: unknown) {
    super(
      `nothing was saved: the Penpot at ${baseUrl} does not accept the saves of this version of ` +
        'penpot-tools, most likely because it is newer. penpot-tools needs an update (tell the user); ' +
        `sending the same again will not help. (${(cause as Error).message})`,
      { cause },
    );
    this.name = 'PenpotTooNewError';
  }
}

/** The instance was upgraded to 2.21 between our read of the file and the save. */
export class PenpotUpgradedError extends Error {
  constructor(fileId: string) {
    super(
      `nothing was saved: Penpot was upgraded after file ${fileId} was read, and stores ` +
        'component overrides differently now. Send the same write again: the file is read again first.',
    );
    this.name = 'PenpotUpgradedError';
  }
}

/** `update-file-v2`'s answer. `revn` is the revision before the save. */
export interface SaveV2Result {
  revn: number;
  vern: number;
  written: Array<{ id: Uuid; revn: number; kind: string }>;
  /** Penpot also gave images of the shapes new media ids: it does not say which. */
  mediaRelinked?: boolean;
  repair?: { id: Uuid; revn: number; position: string; changes: Change[] };
  rejected?: {
    commitIds: Uuid[];
    preexistingDamage?: boolean;
    error: { type: string; code?: string | null; hint?: string | null; details?: unknown[] };
  };
}
