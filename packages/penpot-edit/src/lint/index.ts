/**
 * Design lint (plan P2.22): values not bound to tokens, text that does not
 * fit its box or is clipped, unintended overlaps, low contrast, default
 * layer names, layers outside / clipped by their board. Read-only; see README.md for every rule.
 *
 * `lintDesign` is synchronous and uses only what the file stores.
 * `lintDesignAsync` also measures texts that have no `positionData` with
 * penpot-text (Chromium), so their overflow can be checked too.
 */
import type {
  MeasuredText,
  MeasureTextInput,
  TextMeasurerOptions,
} from '@penpot-tools/penpot-text';
import type { ReplicaFile } from '../types.ts';
import { LintContext } from './context.ts';
import { checkOutsideParent } from './bounds.ts';
import { checkStaleTokens } from './stale.ts';
import { checkContrast } from './contrast.ts';
import { checkOverlap, checkTextCollisions } from './overlap.ts';
import { checkCollapsed } from './collapsed.ts';
import { checkTextOverflow, type MeasuredSize } from './overflow.ts';
import { glyphBox } from './text.ts';
import { checkUnnamed } from './unnamed.ts';
import { checkUntokenized } from './untokenized.ts';
import { checkIntegrity, INTEGRITY_NOT_CHECKED } from './integrity.ts';
import {
  LINT_CHECKS,
  LINT_CHECK_ALIASES,
  LINT_DEFAULT_CHECKS,
  type LintCheck,
  type LintIssue,
  type LintOptions,
  type LintResult,
} from './types.ts';

export {
  LINT_DEFAULT_CHECKS,
  LINT_CHECKS,
  LINT_CHECK_ALIASES,
  type LintCheck,
  type LintIssue,
  type LintOptions,
  type LintResult,
} from './types.ts';
export { isDefaultName } from './unnamed.ts';
export { contrastRatio } from './color.ts';

const SEVERITY_ORDER: Record<LintIssue['severity'], number> = { error: 0, warning: 1, info: 2 };

function run(
  file: ReplicaFile,
  opts: LintOptions,
  measured: Map<string, MeasuredSize>,
): LintResult {
  const ctx = new LintContext(file, opts.pageId, opts.rootIds);
  const checks = new Set<LintCheck>(
    opts.checks?.length ? opts.checks.map((c) => LINT_CHECK_ALIASES[c] ?? c) : LINT_DEFAULT_CHECKS,
  );
  for (const c of checks)
    if (!LINT_CHECKS.includes(c))
      throw new Error(`lint: unknown check "${c}" (checks: ${LINT_CHECKS.join(', ')})`);
  if (checks.has('untokenized-value')) checkUntokenized(ctx);
  if (checks.has('text-overflow')) checkTextOverflow(ctx, measured);
  if (checks.has('unintended-overlap')) {
    checkOverlap(ctx);
    checkTextCollisions(ctx);
  }
  if (checks.has('collapsed-layer')) checkCollapsed(ctx);
  if (checks.has('contrast')) checkContrast(ctx);
  if (checks.has('unnamed-layer')) checkUnnamed(ctx);
  if (checks.has('outside-parent')) checkOutsideParent(ctx);
  if (checks.has('stale-token-value')) checkStaleTokens(ctx);
  if (checks.has('integrity')) checkIntegrity(ctx);
  // Stable order: severity, then layer order on the page.
  const order = new Map(ctx.scope.map((s, i) => [String(s['id']), i]));
  const issues = ctx.issues
    .map((issue, i) => ({ issue, i }))
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.issue.severity] - SEVERITY_ORDER[b.issue.severity] ||
        (order.get(a.issue.shapeId) ?? 0) - (order.get(b.issue.shapeId) ?? 0) ||
        a.i - b.i,
    )
    .map((x) => x.issue);
  return {
    issues,
    checked: ctx.scope.length,
    ...(checks.has('integrity') ? { notes: [`integrity: ${INTEGRITY_NOT_CHECKED}`] } : {}),
  };
}

export function lintDesign(file: ReplicaFile, opts: LintOptions): LintResult {
  return run(file, opts, new Map());
}

export type TextMeasureFn = (inputs: MeasureTextInput[]) => Promise<MeasuredText[]>;

export interface LintAsyncOptions extends LintOptions {
  /**
   * How to measure texts without stored `positionData`: penpot-text options
   * (`{ baseUrl, token? }`, Chromium with the instance's fonts) or a function
   * (tests). Without it this is `lintDesign`.
   */
  measure?: TextMeasurerOptions | TextMeasureFn;
}

export async function lintDesignAsync(
  file: ReplicaFile,
  opts: LintAsyncOptions,
): Promise<LintResult & { measured: number }> {
  const measured = new Map<string, MeasuredSize>();
  const wantsOverflow = !opts.checks?.length || opts.checks.includes('text-overflow');
  if (opts.measure && wantsOverflow) {
    const ctx = new LintContext(file, opts.pageId, opts.rootIds);
    const todo = ctx.scope.filter(
      (s) => s['type'] === 'text' && s['content'] && !glyphBox(s) && !ctx.hidden(s),
    );
    if (todo.length) {
      const inputs: MeasureTextInput[] = todo.map((s) => ({
        content: s['content'] as MeasureTextInput['content'],
        growType: (s['growType'] as MeasureTextInput['growType']) ?? 'fixed',
        width: Number(s['width'] ?? 0),
        height: Number(s['height'] ?? 0),
        x: Number(s['x'] ?? 0),
        y: Number(s['y'] ?? 0),
      }));
      const fn: TextMeasureFn =
        typeof opts.measure === 'function'
          ? opts.measure
          : async (i) => {
              const { measureTexts } = await import('@penpot-tools/penpot-text');
              return measureTexts(i, opts.measure as TextMeasurerOptions);
            };
      const out = await fn(inputs);
      todo.forEach((s, i) => {
        const m = out[i];
        if (m) measured.set(String(s['id']), { width: m.contentWidth, height: m.contentHeight });
      });
    }
  }
  const { measure: _m, ...rest } = opts;
  return { ...run(file, rest, measured), measured: measured.size };
}
