export {
  TOKEN_TYPES,
  TOKEN_TYPE_INFO,
  DTCG_TO_TOKEN_TYPE,
  ATTRS_IN_TEXT_CONTENT,
  appliableAttrs,
  normalizeAttrs,
  shapeTypeAttributes,
  isTokenType,
  isTokenAttr,
  type TokenAttr,
  type TokenType,
  type TokenTypeInfo,
} from './attributes.ts';
export {
  resolveTokens,
  resolveTokenList,
  resolveValue,
  tokensInScope,
  baseFontSizeOf,
  findReferences,
  renameReferences,
  normalizeTokenValue,
  parseFontWeightToken,
  splitFontFamily,
  PX_TYPES,
  TokenResolveError,
  type ResolvedToken,
  type ResolvedValue,
  type ResolvedTypography,
  type ResolvedShadow,
  type ResolveOptions,
  type InputToken,
} from './resolve.ts';
export { evaluate, MathError, type Quantity } from './math.ts';
export { parseTokenColor, colorToString, type TokenColor } from './color.ts';
export {
  effectiveStatus,
  activeSets,
  activateTheme,
  deactivateTheme,
  setSetActive,
  syncStatusWithLib,
  statusFromLegacyLib,
  findTheme,
  themePathOf,
} from './status.ts';
export {
  planApplyToken,
  planUnapplyToken,
  planPropagateTokens,
  applyTokenInto,
  unapplyTokenInto,
  propagateInto,
  resolveTargets,
  type ApplyTokenOp,
  type UnapplyTokenOp,
  type TokenTarget,
  type TokenApplyOptions,
} from './apply.ts';
export { withTokenResync, changesTokenLibrary, isDerivedTokenWrite } from './resync.ts';
export { tokenLibraryDiff } from './describe.ts';
export {
  effectiveTokensLib,
  hasOwnTokens,
  isTokensProvider,
  ownsTokens,
  rememberTokenSource,
  sourceLibOf,
  tokenSourceLabel,
  tokenSourceOf,
  tokenSourceProblem,
  tokensSourceId,
} from './source.ts';
export { missingTokenWarning } from './apply.ts';
export {
  planLinkMatching,
  linkMatchingInto,
  LINK_KINDS,
  type LinkKind,
  type LinkMatchingOp,
  type LinkMatchingOptions,
  type LinkMatchingPlan,
  type LinkReport,
  type LinkedValue,
  type UnlinkedValue,
} from './link-matching.ts';
export {
  planTokens,
  MCP_TOKEN_HINTS,
  type TokenOp,
  type TokenInput,
  type PlanTokensOptions,
  type TokenHints,
  type SetRef,
  type ThemeRef,
} from './ops.ts';
export {
  isMultiSet,
  readDtcg,
  type DtcgDocument,
  type DtcgReadOptions,
  type DtcgSet,
  type DtcgTheme,
  type DtcgToken,
} from './dtcg.ts';
export { PlanBuilder, PlanError, type TokenWritePlan, type TextToMeasure } from './plan.ts';
export { writeTokenValue, withStrokeColor, withStrokeWidths, toShadows } from './write.ts';
export { measureTextChanges, type MeasureTextChangesOptions } from './text-layout.ts';
