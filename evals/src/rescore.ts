/**
 * `pnpm evals --rescore <label>`: runs the checks that only read the
 * transcript again on saved runs, after a check was corrected.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunResult } from './report.ts';
import { parseTranscript } from './transcript.ts';
import type { EvalCase, RunContext } from './types.ts';

export async function rescore(dir: string, cases: EvalCase[]): Promise<void> {
  for (const c of cases) {
    const runs = join(dir, c.id);
    for (const n of existsSync(runs) ? readdirSync(runs) : []) {
      const file = join(runs, n, 'result.json');
      if (!existsSync(file)) continue;
      const res = JSON.parse(readFileSync(file, 'utf8')) as RunResult;
      const t = parseTranscript(readFileSync(join(runs, n, 'transcript.jsonl'), 'utf8'));
      const gone = () => {
        throw new Error('not in the transcript');
      };
      const ctx = {
        t,
        seed: {},
        dir: '',
        sh: gone,
        file: gone,
        mcp: gone,
        judge: gone,
        shot: gone,
      };
      for (const k of c.checks) {
        const old = res.checks.find((x) => x.name === k.name);
        if (!old) continue;
        old.weight = k.weight ?? 1;
        old.failure = k.failure === true;
        try {
          const r = await k.run(ctx as unknown as RunContext);
          old.pass = r === true;
          old.why = typeof r === 'string' ? r.slice(0, 500) : undefined;
        } catch {
          /* needs the file, the repo or a judge: keep what was found then */
        }
      }
      const total = res.checks.reduce((a, k) => a + k.weight, 0);
      res.score = res.checks.reduce((a, k) => a + (k.pass ? k.weight : 0), 0) / total;
      res.reproduced = res.checks.some((k) => k.failure && !k.pass);
      writeFileSync(file, JSON.stringify(res, null, 2));
    }
  }
}
