import type { Uuid } from '../types.ts';

export const LINT_CHECKS = [
  'untokenized-value',
  'text-overflow',
  'unintended-overlap',
  'contrast',
  'unnamed-layer',
  'outside-parent',
  'stale-token-value',
  'collapsed-layer',
  'integrity',
] as const;

export type LintCheck = (typeof LINT_CHECKS)[number];

/** What `lintDesign` runs without `checks`: every check but `integrity` (opt-in). */
export const LINT_DEFAULT_CHECKS: readonly LintCheck[] = LINT_CHECKS.filter(
  (c) => c !== 'integrity',
);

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
  /**
   * `untokenized-value` that `tokens` op `link-matching` fixes: its `kinds`
   * (`color`, `radius`, `stroke-width`…) when run on this layer's subtree.
   */
  link?: string[];
}

export interface LintOptions {
  pageId: Uuid;
  /** Limit to these subtrees; default the whole page. */
  rootIds?: Uuid[];
  /** Default: every check but `integrity` (`LINT_DEFAULT_CHECKS`). */
  checks?: LintCheck[];
}

export interface LintResult {
  issues: LintIssue[];
  /** What the checks that ran leave out (`integrity`: what it does not check). */
  notes?: string[];
  /** Shapes inspected. */
  checked: number;
}
