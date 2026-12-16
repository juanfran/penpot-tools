/**
 * `lint --file <id> [--page <id|name>] [--shape <id>…]`: design lint of one
 * page or all of them. Exit 1 when an issue at or above `--fail-on`
 * (default `error`) is found.
 */
import {
  LINT_CHECKS,
  LINT_CHECK_ALIASES,
  lintDesignAsync,
  type LintCheck,
  type LintIssue,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import { pageOfShape, requireOpt, resolvePage, UsageError, type Context } from '../runtime.ts';

export const LINT_OPTIONS = {
  file: { type: 'string' },
  page: { type: 'string' },
  shape: { type: 'string', multiple: true },
  checks: { type: 'string' },
  format: { type: 'string' },
  'fail-on': { type: 'string' },
  measure: { type: 'boolean' },
} as const;

export interface LintValues {
  file?: string;
  page?: string;
  shape?: string[];
  checks?: string;
  format?: string;
  'fail-on'?: string;
  measure?: boolean;
}

const RANK: Record<LintIssue['severity'], number> = { error: 3, warning: 2, info: 1 };
const FAIL_ON: Record<string, number> = { error: 3, warning: 2, info: 1, none: Infinity };

export async function lint(ctx: Context, _pos: string[], v: LintValues): Promise<number> {
  const fileId = requireOpt(v.file, '--file <fileId>');
  const format = v.format ?? (ctx.json ? 'json' : 'text');
  if (format !== 'text' && format !== 'json') throw new UsageError('--format must be text or json');
  const failOn = v['fail-on'] ?? 'error';
  if (!(failOn in FAIL_ON)) throw new UsageError('--fail-on must be error, warning, info or none');
  const checks = v.checks
    ? (v.checks
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean)
        .map((c) => LINT_CHECK_ALIASES[c] ?? c) as LintCheck[])
    : undefined;
  for (const c of checks ?? [])
    if (!LINT_CHECKS.includes(c))
      throw new UsageError(`unknown check "${c}" (checks: ${LINT_CHECKS.join(', ')})`);

  const file = await ctx.file(fileId);
  let targets: Array<{ pageId: Uuid; rootIds?: Uuid[] }>;
  if (v.shape?.length) {
    const byPage = new Map<Uuid, Uuid[]>();
    for (const id of v.shape) {
      const p = v.page ? resolvePage(file, v.page) : pageOfShape(file, id);
      byPage.set(p, [...(byPage.get(p) ?? []), id as Uuid]);
    }
    targets = [...byPage].map(([pageId, rootIds]) => ({ pageId, rootIds }));
  } else if (v.page) {
    targets = [{ pageId: resolvePage(file, v.page) }];
  } else {
    targets = file.data.pages.map((pageId) => ({ pageId }));
  }

  const measure = v.measure
    ? (ctx.rt.lintMeasure ?? { baseUrl: ctx.baseUrl, token: ctx.getToken() })
    : undefined;
  const pages = [];
  for (const t of targets) {
    const r = await lintDesignAsync(file, {
      pageId: t.pageId,
      ...(t.rootIds ? { rootIds: t.rootIds } : {}),
      ...(checks ? { checks } : {}),
      ...(measure ? { measure } : {}),
    });
    pages.push({
      pageId: t.pageId,
      name: file.data.pagesIndex[t.pageId]?.name ?? t.pageId,
      checked: r.checked,
      measured: r.measured,
      issues: r.issues,
    });
  }
  const all = pages.flatMap((p) => p.issues);
  const counts = {
    error: all.filter((i) => i.severity === 'error').length,
    warning: all.filter((i) => i.severity === 'warning').length,
    info: all.filter((i) => i.severity === 'info').length,
  };
  const failed = all.some((i) => RANK[i.severity] >= FAIL_ON[failOn]!);

  if (format === 'json') {
    ctx.out(
      `${JSON.stringify({ fileId, revn: file.revn, failOn, failed, counts, pages }, null, 2)}\n`,
    );
  } else {
    const lines: string[] = [];
    for (const p of pages) {
      lines.push(`${p.name}: ${p.issues.length} issue(s) in ${p.checked} layer(s)`);
      for (const i of p.issues) {
        lines.push(`  ${i.severity.padEnd(7)} ${i.check.padEnd(18)} ${i.path}`);
        lines.push(`          ${i.message}${i.fix ? `  → ${i.fix}` : ''}`);
      }
    }
    lines.push(
      `${counts.error} error(s), ${counts.warning} warning(s), ${counts.info} info${failed ? ` — failing (--fail-on ${failOn})` : ''}`,
    );
    ctx.out(`${lines.join('\n')}\n`);
  }
  return failed ? 1 : 0;
}
