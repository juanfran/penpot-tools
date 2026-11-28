import { describe, expect, it } from 'vitest';
import type { LintIssue } from '@penpot-tools/penpot-edit';
import { formatLintIssues } from './engine-read.ts';

const issue = (o: Partial<LintIssue> & Pick<LintIssue, 'severity' | 'message'>): LintIssue => ({
  check: 'untokenized-value',
  shapeId: `id-${Math.random().toString(16).slice(2, 8)}` as never,
  name: 'L',
  path: 'Card / L',
  ...o,
});

describe('formatLintIssues', () => {
  it('keeps errors in full, groups repeated warnings and caps each check', () => {
    const issues: LintIssue[] = [
      issue({ check: 'contrast', severity: 'error', message: 'contrast 2:1', path: 'A / Price' }),
      issue({ check: 'contrast', severity: 'error', message: 'contrast 2:1', path: 'B / Price' }),
      ...Array.from({ length: 6 }, (_, i) =>
        issue({
          severity: 'warning',
          message: 'radius 999px not tokenized: use {radius.pill}',
          fix: 'radius.pill',
          path: `Buttons / B${i}`,
        }),
      ),
      ...Array.from({ length: 5 }, (_, i) =>
        issue({ severity: 'warning', message: `gap ${i}px not tokenized`, path: `Row ${i}` }),
      ),
      issue({ severity: 'info', message: 'padding 3px not tokenized' }),
    ];
    const out = formatLintIssues(issues, { maxPerCheck: 3 });
    expect(out.filter((l) => l.startsWith('error contrast'))).toHaveLength(2);
    expect(out).toContainEqual(
      expect.stringMatching(
        /^warning untokenized-value 6 layers: radius 999px not tokenized: use \{radius\.pill\} → radius\.pill — Buttons \/ B0 \(id-\w+\); .*; \+3 more$/,
      ),
    );
    expect(out.filter((l) => l.startsWith('warning untokenized-value'))).toHaveLength(3);
    expect(out).toContain(
      '… 3 more untokenized-value warning(s) in 3 group(s); checks:["untokenized-value"] with maxPerCheck lists them',
    );
    expect(out.at(-1)).toBe('+ 1 info (1 untokenized-value); includeInfo:true lists them');
  });

  it('names every layer of a small group and lists infos only when asked', () => {
    const two = [
      issue({ severity: 'info', message: 'gap 4px not tokenized', path: 'A' }),
      issue({ severity: 'info', message: 'gap 4px not tokenized', path: 'B' }),
    ];
    const out = formatLintIssues(two, { includeInfo: true });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(
      /^info untokenized-value 2 layers: gap 4px not tokenized — A \(id-\w+\); B \(id-\w+\)$/,
    );
  });
});
