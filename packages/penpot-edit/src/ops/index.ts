export { planEdit, type EditPlan } from './plan.ts';
export {
  PlanError,
  PlanContext,
  finalizePlan,
  labelError,
  runLabelled,
  type FinalizeOptions,
} from './context.ts';
export { SET_KEYS, replaceText } from './props.ts';
/** Placement shared with `planMarkupImport`: same index/above/below semantics as `edit`. */
export { assignGridCell, fixFlexSizing, hugAxesToFix, placementIndex } from './tree.ts';
export type {
  Anchor,
  BooleanOp,
  DeleteOp,
  DuplicateOp,
  EditOp,
  EditOpKind,
  FlagOp,
  FlattenOp,
  GroupOp,
  MaskOp,
  MoveOp,
  OpResult,
  Placement,
  PlanEditInput,
  PlanEditOptions,
  ReorderOp,
  ReparentOp,
  RenameOp,
  ResizeOp,
  RotateOp,
  SetOp,
  SetProps,
  Target,
  UngroupOp,
  UnmaskOp,
  WrapInBoardOp,
} from './types.ts';
