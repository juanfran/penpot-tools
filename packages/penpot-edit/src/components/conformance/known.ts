/**
 * Known differences (testing/known-diffs.ts) for the component oracle suites:
 * one tracker per suite for the instance under test, keyed by the running test's name.
 */
import { afterAll, afterEach, expect } from 'vitest';
import { conformanceEnv, frontendInfo } from '../../testing/conformance-env.ts';
import {
  knownDiffs,
  suiteLeftTestsOut,
  type KnownDiff,
  type KnownDiffTracker,
} from '../../testing/known-diffs.ts';
import { oracleRenderer } from './oracle.ts';

const CONF = conformanceEnv();
const FRONT = CONF.enabled ? await frontendInfo(CONF.baseUrl) : null;

type Suite = Extract<KnownDiff['suite'], `components${string}`>;

const trackers = new Map<Suite, KnownDiffTracker>();

/** The one tracker of `suite` in this test file, shared by the modules it imports. */
function trackerOf(suite: Suite): KnownDiffTracker {
  const old = trackers.get(suite);
  if (old) return old;
  const known = knownDiffs({
    suite,
    version: FRONT?.version,
    renderer: oracleRenderer(),
    out: process.env['PENPOT_KNOWN_DIFFS_OUT'],
  });
  trackers.set(suite, known);
  // After the file: an entry whose test never ran its comparison (renamed?)
  // fails, unless tests were left out.
  // (vitest hands the suite as the 2nd argument; the 1st must be destructured)
  // oxlint-disable-next-line no-empty-pattern
  afterAll(({}, tests) => {
    if (suiteLeftTestsOut(tests)) return;
    const unchecked = known.unchecked();
    if (unchecked.length) throw new Error(unchecked.join('\n'));
  });
  return known;
}

const currentTest = () => expect.getState().currentTestName?.split(' > ').pop() ?? '';

/** Call at the top of the module (it registers an `afterAll`). */
export function componentKnownDiffs(suite: Suite) {
  const known = trackerOf(suite);
  return {
    /** Diff lines of the running test that no known diff covers. */
    unknownDiffs: (lines: string[]): string[] => known.take(currentTest(), lines),
    /**
     * Call inside a describe: a test that passed although one of its known diffs
     * covered nothing fails, so a fixed difference is removed from the list.
     */
    failGoneKnownDiffs(): void {
      afterEach((ctx) => {
        if (ctx.task.result?.state === 'fail') return;
        const gone = known.gone(ctx.task.name);
        if (gone.length) throw new Error(gone.join('\n'));
      });
    },
  };
}
