import type { Uuid } from '../types.ts';

export type LintCheck =
  | 'untokenized-value'
  | 'text-overflow'
  | 'unintended-overlap'
  | 'contrast'
  | 'unnamed-layer'
  | 'outside-parent'
  | 'stale-token-value';

export const LINT_CHECKS: readonly LintCheck[] = [
  'untokenized-value',
  'text-overflow',
  'unintended-overlap',
  'contrast',
  'unnamed-layer',
  'outside-parent',
  'stale-token-value',
];

export interface LintIssue {
  check: LintCheck;
  severity: 'error' | 'warning' | 'info';
  shapeId: Uuid;
  name: string;
  /** Layer path, e.g. `Landing / Hero / CTA`. */
  path: string;
  message: string;
  /** Optional machine-applicable suggestion (e.g. a token name). */
  fix?: string;
  /** Attribute the issue is about (`fill`, `r1`, `fontSize`…), when there is one. */
  attr?: string;
  /** The other shape involved (overlap: the overlapping sibling; clip: the clipping board). */
  relatedId?: Uuid;
}

export interface LintOptions {
  pageId: Uuid;
  /** Limit to these subtrees; default the whole page. */
  rootIds?: Uuid[];
  /** Default: every check. */
  checks?: LintCheck[];
}

export interface LintResult {
  issues: LintIssue[];
  /** Shapes inspected. */
  checked: number;
}
