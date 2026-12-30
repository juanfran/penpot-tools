export type * from './types.ts';

// Local change processor (Penpot `process-changes` re-implemented).
export {
  applyChanges,
  UnsupportedChangeError,
  EXTRA_CHANGE_TYPES,
  type ApplyReport,
} from './apply/index.ts';
export {
  SYNC_ATTRS,
  resolveSyncGroup,
  setShapeAttr,
  tokenGroups,
  textContentDiffType,
} from './apply/touched.ts';
export {
  getTokensStatus,
  emptyTokensLib,
  isHiddenTheme,
  HIDDEN_THEME_ID,
  HIDDEN_THEME_NAME,
  normalizeSetName,
  type MoveTokenSetChange,
} from './apply/tokens.ts';
export { insertAtIndex, indexToLandAt, ROOT_ID } from './apply/util.ts';

// Undo lists, preconditions, simulation.
export {
  invertChanges,
  invertChangesWithReport,
  fullSetAttrs,
  restoreComponentRecord,
  type InverseReport,
} from './inverse.ts';
export {
  ALL_ATTRS,
  hashShape,
  canonical,
  shortForm,
  capturePreconditions,
  captureEntityPrecondition,
  capturePostconditions,
  checkPreconditions,
  lookupEntity,
  type PreconditionFailure,
} from './preconditions.ts';
export { MAX_FOREIGN_ENTRIES } from './changelog.ts';
export { simulate, hazardsOf, validateTree, type Simulation } from './simulate.ts';
export { partitionChanges, changeDeps, entityKey, type PartitionResult } from './partition.ts';
export {
  diffOf,
  otherDiffOf,
  foldSubtrees,
  layerPath,
  withDiffNotes,
  type OtherDiffEntry,
} from './diff.ts';
export {
  storedNamespace,
  displayNamespace,
  pluginNamespaces,
  checkPluginData,
  type PluginDataInput,
} from './plugin-data.ts';
export {
  noopOpsWarning,
  targetsLabel,
  isNoopWarning,
  ALL_NOOP,
  NOOP_PREFIX,
  type NoopOp,
} from './noop.ts';

// Replica cache, concurrency, journal, execution.
export {
  ReplicaStore,
  touchedIds,
  type ReplicaStoreOptions,
  type IngestResult,
} from './replica.ts';
export { KeyedQueue, defaultWriteQueue } from './queue.ts';
export {
  acquireFileLock,
  withFileLock,
  defaultLockDir,
  LockTimeoutError,
  type FileLock,
  type LockInfo,
  type LockOptions,
} from './lock.ts';
export {
  Journal,
  defaultJournalDir,
  UndoNotFoundError,
  type JournalEntry,
  type JournalOptions,
  type UndoPlan,
} from './journal.ts';
export {
  executeWrite,
  executeUndo,
  writeRenderer,
  defaultValidator,
  type ExecuteWriteArgs,
  type BaseOf,
  type ChangeValidator,
} from './execute.ts';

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
export { cloneFile, shareFile } from './clone-file.ts';
