/** `pnpm evals --report <label>[,<label to compare with>]` */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EVALS } from './variant.ts';

export interface RunResult {
  case: string;
  class: string;
  domain: string;
  n: number;
  variant: string;
  model: string;
  /** 0–1: the checks that passed, by weight. */
  score: number;
  /** The real-world failure happened again. */
  reproduced: boolean;
  checks: Array<{ name: string; pass: boolean; weight: number; failure?: boolean; why?: string }>;
  calls: number;
  /** Calls answered with an error. */
  refused: number;
  /** Tokens the context grew by. */
  context: number;
  outputTokens: number;
  seconds: number;
  answer: string;
  aborted?: string;
}

function load(label: string): RunResult[] {
  const dir = join(EVALS, '.runs', label);
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) =>
      readdirSync(join(dir, d.name))
        .map((n) => join(dir, d.name, n, 'result.json'))
        .filter((f) => existsSync(f))
        .map((f) => JSON.parse(readFileSync(f, 'utf8')) as RunResult),
    );
}

const mean = (l: number[]) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : 0);
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** A run cut short by a usage limit, the network or the user says nothing about the tools; one that never ended failed. */
const counted = (r: RunResult[]) => r.filter((x) => !x.aborted || x.aborted.startsWith('timeout'));

function row(r: RunResult[]): string[] {
  const c = counted(r);
  return [
    pct(mean(c.map((x) => x.score))),
    `${c.filter((x) => x.reproduced).length}/${c.length}`,
    mean(c.map((x) => x.refused)).toFixed(1),
    `${(mean(c.map((x) => x.context)) / 1000).toFixed(1)}k`,
    `${Math.round(mean(c.map((x) => x.seconds)))}s`,
  ];
}

export function printReport(a: string, b?: string): void {
  const A = load(a);
  const B = b ? load(b) : [];
  const ids = [...new Set([...A, ...B].map((r) => r.case))].sort(
    (x, y) =>
      mean(A.filter((r) => r.case === x).map((r) => r.score)) -
      mean(A.filter((r) => r.case === y).map((r) => r.score)),
  );
  const head = ['score', 'failure seen', 'errors', 'context', 'time'];
  const cols = b ? [...head.map((h) => `${h} ${a}`), ...head.map((h) => `${h} ${b}`)] : head;
  console.log(`\n| case | ${cols.join(' | ')} |\n|${' --- |'.repeat(cols.length + 1)}`);
  const line = (name: string, f: (r: RunResult) => boolean) =>
    console.log(
      `| ${name} | ${[...row(A.filter(f)), ...(b ? row(B.filter(f)) : [])].join(' | ')} |`,
    );
  for (const id of ids) line(id, (r) => r.case === id);
  for (const d of ['mcp', 'repo'])
    if (A.some((r) => r.domain === d)) line(`**all ${d}**`, (r) => r.domain === d);
  line('**all**', () => true);
  const lost = A.length - counted(A).length;
  if (lost) console.log(`\n${lost} run(s) of ${a} not counted (stopped, usage limit, network).`);
}
