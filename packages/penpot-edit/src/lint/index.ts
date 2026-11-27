/**
 * Design lint (plan P2.22). Contract fixed here so the MCP can wire it;
 * the implementation lives in this folder.
 */
import type { ReplicaFile, Uuid } from '../types.ts';

export type LintCheck =
  | 'untokenized-value'
  | 'text-overflow'
  | 'unintended-overlap'
  | 'contrast'
  | 'unnamed-layer';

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

export function lintDesign(_file: ReplicaFile, _opts: LintOptions): LintResult {
  return { issues: [], checked: 0 };
}
