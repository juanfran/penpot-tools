export type * from './types.ts';

// Local change processor (Penpot `process-changes` re-implemented).
export { applyChanges } from './apply/index.ts';
export {
  getTokensStatus,
  HIDDEN_THEME_NAME,
  isHiddenTheme,
  normalizeSetName,
} from './apply/tokens.ts';
export { insertAtIndex, ROOT_ID } from './apply/util.ts';

// Undo lists, preconditions, simulation.
export {
  canonical,
  capturePreconditions,
  captureEntityPrecondition,
  checkPreconditions,
} from './preconditions.ts';
export { compareVersions } from './compare-versions.ts';
export { MAX_FOREIGN_ENTRIES } from './changelog.ts';
export { simulate, validateTree } from './simulate.ts';
export { diffOf, otherDiffOf, foldSubtrees, layerPath, type OtherDiffEntry } from './diff.ts';
export { pluginNamespaces } from './plugin-data.ts';
export { noopOpsWarning, isNoopWarning, type NoopOp } from './noop.ts';

// Replica cache, concurrency, journal, execution.
export { ReplicaStore, touchedIds } from './replica.ts';
export { defaultWriteQueue } from './queue.ts';
export type { LockOptions } from './lock.ts';
export { Journal, UndoNotFoundError, type JournalEntry } from './journal.ts';
export { executeWrite, executeUndo, writeRenderer, type BaseOf } from './execute.ts';

// Penpot HTTP client.
export * from './client/index.ts';

// Planners.
export * from './ops/index.ts';
export * from './find/index.ts';
export * from './pages/index.ts';
export * from './tokens/index.ts';
export * from './library/index.ts';
export * from './components/index.ts';
export * from './lint/index.ts';

// Flex / grid layout (the editor's reflow, run by executeWrite).
export * from './layout/index.ts';
export { shareFile } from './clone-file.ts';
