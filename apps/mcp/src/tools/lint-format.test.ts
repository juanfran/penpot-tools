import { describe, expect, it } from 'vitest';
import type { LintIssue } from '@penpot-tools/penpot-edit';
import { fitLintText, formatLintIssues, linkFixLine } from './engine-read.ts';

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
    // identical errors: one line naming every layer
    expect(out.filter((l) => l.startsWith('error contrast'))).toEqual([
      expect.stringMatching(
        /^error contrast 2 layers: contrast 2:1 — A \/ Price \(id-\w+\); B \/ Price \(id-\w+\)$/,
      ),
    ]);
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

  it('a large group of identical errors keeps every layer id', () => {
    const many = Array.from({ length: 6 }, (_, i) =>
      issue({
        check: 'text-overflow',
        severity: 'error',
        message: 'text cut by board "Number"',
        shapeId: `t${i}` as never,
        path: `Card / N${i}`,
      }),
    );
    const out = formatLintIssues([
      ...many,
      issue({ check: 'text-overflow', severity: 'error', message: 'other', path: 'X' }),
    ]);
    expect(out[0]).toBe(
      'error text-overflow 6 layers: text cut by board "Number" — Card / N0 (t0); Card / N1 (t1); Card / N2 (t2); +3 more: t3, t4, t5',
    );
    expect(out[1]).toMatch(/^error text-overflow X \(id-\w+\): other$/);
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

describe('linkFixLine', () => {
  it('names the exact link-matching call with the reported layers prefilled', () => {
    const issues: LintIssue[] = [
      issue({ severity: 'warning', message: 'm', shapeId: 'a' as never, link: ['color'] }),
      issue({
        severity: 'warning',
        message: 'm',
        shapeId: 'b' as never,
        link: ['color', 'stroke-width'],
      }),
      issue({ severity: 'info', message: 'no token', shapeId: 'c' as never }),
    ];
    expect(linkFixLine(issues)).toBe(
      'fix: tokens({"ops":[{"op":"link-matching","kinds":["color","stroke-width"],"ids":["a","b"]}]}) links the 2 value(s) marked "link-matching links"',
    );
    expect(linkFixLine([issues[2]!])).toBeUndefined();
  });

  it('falls back to the linted subtrees, else the page, past the id cap', () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      issue({ severity: 'warning', message: 'm', shapeId: `s${i}` as never, link: ['radius'] }),
    );
    expect(linkFixLine(many, ['root'])).toBe(
      'fix: tokens({"ops":[{"op":"link-matching","kinds":["radius"],"ids":["root"]}]}) (the linted subtrees) links the 20 value(s) marked "link-matching links"',
    );
    expect(linkFixLine(many)).toBe(
      'fix: tokens({"ops":[{"op":"link-matching","kinds":["radius"]}]}) (the whole page) links the 20 value(s) marked "link-matching links"',
    );
  });
});

describe('fitLintText', () => {
  const many = Array.from({ length: 200 }, (_, i) =>
    issue({ severity: 'warning', message: `gap ${i}px not tokenized`, path: `Row ${i}` }),
  );
  const errs = [issue({ check: 'contrast', severity: 'error', message: 'contrast 2:1' })];
  const all = [...errs, ...many];
  const lines = formatLintIssues(all, { maxPerCheck: 500 });

  it('returns everything under the cap (and with maxChars 0)', () => {
    const text = fitLintText(['lint: head'], lines, all, 0, ['fix: x']);
    expect(text.split('\n')).toHaveLength(lines.length + 2);
    expect(fitLintText(['h'], lines.slice(0, 2), all, 8000)).not.toContain('summary');
  });

  it('over the cap: a summary per check, the lines that fit, the rest counted, the fix kept', () => {
    const text = fitLintText(['lint: head'], lines, all, 2000, ['fix: tokens(…)']);
    expect(text.length).toBeLessThanOrEqual(2000);
    expect(text).toMatch(
      /^summary \(answer over maxChars 2000.*\): error contrast ×1 · warning untokenized-value ×200$/m,
    );
    expect(text).toMatch(/^… \d+ more line\(s\) not shown \(maxChars\)$/m);
    expect(text.split('\n').at(-1)).toBe('fix: tokens(…)');
    expect(text).toContain('error contrast');
  });

  it('a cap under the header and summary drops the fix line first, then says so', () => {
    const fix = `fix: ${'x'.repeat(300)}`;
    const text = fitLintText(['lint: head'], lines, all, 300, [fix]);
    expect(text.length).toBeLessThanOrEqual(300);
    expect(text).toContain('fix: (left out: over maxChars)');
    const tiny = fitLintText(['lint: head'], lines, all, 50, [fix]);
    expect(tiny).toMatch(/maxChars 50 is under the header and summary \(\d+ chars\)/);
  });
});
