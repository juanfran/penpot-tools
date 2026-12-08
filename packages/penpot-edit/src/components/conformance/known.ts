/**
 * Known differences (testing/known-diffs.ts) for the component oracle suites:
 * one tracker for the instance under test, keyed by the running test's name.
 */
import { afterAll, afterEach, expect } from 'vitest';
import { conformanceEnv, frontendInfo } from '../../testing/conformance-env.ts';
import { knownDiffs, suiteLeftTestsOut } from '../../testing/known-diffs.ts';
import { oracleRenderer } from './oracle.ts';

const CONF = conformanceEnv();
const FRONT = CONF.enabled ? await frontendInfo(CONF.baseUrl) : null;

const known = knownDiffs({
  suite: 'components',
  version: FRONT?.version,
  renderer: oracleRenderer(),
  out: process.env['PENPOT_KNOWN_DIFFS_OUT'],
});

// After the file: an entry whose test never ran its comparison (renamed?)
// fails, unless tests were left out.
// (vitest hands the suite as the 2nd argument; the 1st must be destructured)
// oxlint-disable-next-line no-empty-pattern
afterAll(({}, suite) => {
  if (suiteLeftTestsOut(suite)) return;
  const unchecked = known.unchecked();
  if (unchecked.length) throw new Error(unchecked.join('\n'));
});

const currentTest = () => expect.getState().currentTestName?.split(' > ').pop() ?? '';

/** Diff lines of the running test that no known diff covers. */
export function unknownDiffs(lines: string[]): string[] {
  return known.take(currentTest(), lines);
}

/**
 * Call inside a describe: a test that passed although one of its known diffs
 * covered nothing fails, so a fixed difference is removed from the list.
 */
export function failGoneKnownDiffs(): void {
  afterEach((ctx) => {
    if (ctx.task.result?.state === 'fail') return;
    const gone = known.gone(ctx.task.name);
    if (gone.length) throw new Error(gone.join('\n'));
  });
}
