/**
 * Component and variant planners: pure `(file, input) → WritePlan`
 * functions that reproduce what the Penpot editor writes for each
 * operation. Send the plans with `executeWrite`. See README.md.
 */
export {
  ComponentError,
  libraryMap,
  componentsOf,
  getComponent,
  findRefShape,
  findSwapSlot,
  splitGroupName,
  mergePathItem,
  normalizePathName,
  componentFullName,
  type ComponentRecord,
  type Libraries,
} from './model.ts';
export {
  planCreateComponent,
  planRenameComponent,
  planAnnotateComponent,
  planDuplicateComponent,
  ANNOTATION_MAX,
  planDeleteComponent,
  planRestoreComponent,
  layerRename,
  type CreateComponentOptions,
  type LayerRename,
} from './create.ts';
export { planInstantiate, SWAP_KEEP_ATTRS, type InstantiateOptions } from './instantiate.ts';
export {
  planOverride,
  planResetOverrides,
  planDetach,
  replaceTextKeepingStyle,
  type OverrideOptions,
} from './overrides.ts';
export { planSwap, type SwapOptions } from './swap.ts';
export {
  planReplaceWithCopy,
  type ReplaceWithCopyOptions,
  type ReplaceWithCopyPlan,
} from './replace.ts';
export { UPDATABLE_ATTRS } from './sync.ts';
export { planUpdateLibraryMain, planUpdateMain, type UpdateLibraryMainPlan } from './sync.ts';
export {
  planCombineAsVariants,
  planCreateVariantSet,
  planAddVariant,
  planAddVariantProperty,
  planRenameVariantProperty,
  planSetVariantPropertyValue,
  planRemoveVariantProperty,
  planRenameVariantSet,
  planSwitchVariant,
  planDefineVariantSet,
  variantComponents,
  propertiesToName,
  propertiesToFormula,
  formulaToProperties,
  formulaWithBlanks,
  propertiesDistance,
  sanitizePropertiesSet,
  normalizePropertyText,
  propertyIndex,
  describeVariantSet,
  describeCreatedVariant,
  variantSetProperties,
  type CreatedVariant,
  type CombineOptions,
  type CombineResult,
  type SwitchVariantOptions,
  type DefineVariantSetOptions,
  type VariantProperty,
} from './variants.ts';
export {
  resolveComponentRef,
  mapOverrides,
  resolveLayer,
  type ComponentRef,
  type ResolvedComponent,
  type OverrideTargets,
} from './refs.ts';
export { composePlans } from './builder.ts';
export {
  loadLinkedLibraries,
  setFileShared,
  linkLibrary,
  unlinkLibrary,
  fileLibraries,
  libraryFileReferences,
  markLibrarySynced,
  mapLimit,
  type LibraryClient,
  type LinkedLibrary,
} from './libraries.ts';
export {
  planLibrarySync,
  type LibraryAssetKind,
  type LibrarySyncOptions,
  type LibrarySyncPlan,
  type LibrarySyncReport,
} from './library-sync.ts';
