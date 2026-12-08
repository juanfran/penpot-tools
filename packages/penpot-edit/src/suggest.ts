/** "Did you mean" helpers (`@penpot-tools/penpot-model`) over a file's names. */
import { didYouMeanNames } from '@penpot-tools/penpot-model';
import type { ReplicaFile } from './types.ts';

export { didYouMeanNames, suggestNames } from '@penpot-tools/penpot-model';

/** `didYouMeanNames` over every token of the file's sets. */
export function tokenHint(file: ReplicaFile, name: string): string {
  return didYouMeanNames(
    name,
    (file.tokens?.sets ?? []).flatMap((s) => s.tokens.map((t) => t.name)),
  );
}
