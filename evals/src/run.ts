/**
 * `pnpm evals --cases a,b --variant current --n 3 --jobs 8 --label x`
 * (README.md). Each run: seed → Claude Code → checks → `.runs/<label>/…`.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { freemem, homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { ask, NotCounted, runClaude, stopAgents } from './claude.ts';
import type { EvalCase, EvalFile, Mcp, RunContext } from './types.ts';
import { printReport, type RunResult } from './report.ts';
import { rescore } from './rescore.ts';
import { sandboxed } from './sandbox.ts';
import {
  cloneRepo,
  commitAll,
  EVALS,
  gitObjects,
  resolveVariant,
  type Variant,
} from './variant.ts';

const { values: o } = parseArgs({
  options: {
    cases: { type: 'string' },
    domain: { type: 'string' },
    variant: { type: 'string', default: 'current' },
    label: { type: 'string' },
    n: { type: 'string', default: '3' },
    jobs: { type: 'string', default: '4' },
    model: { type: 'string' },
    effort: { type: 'string', default: 'medium' },
    keep: { type: 'boolean', default: false },
    list: { type: 'boolean', default: false },
    report: { type: 'string' },
    rescore: { type: 'string' },
  },
});

const availableGb = () =>
  process.platform === 'linux'
    ? Number(/MemAvailable:\s+(\d+)/.exec(readFileSync('/proc/meminfo', 'utf8'))![1]) / 2 ** 20
    : freemem() / 2 ** 30;

const MCP_TOOLS = [
  'Read',
  'Write',
  'Edit',
  'Glob',
  'Grep',
  'ToolSearch',
  'ListMcpResourcesTool',
  'ReadMcpResourceTool',
];
// what the project's agents have: no Grep nor Glob, so they search in the shell
const REPO_TOOLS = ['Bash', 'Read', 'Write', 'Edit', 'Skill'];
/** The models the failures were seen with. */
const MODELS = { mcp: 'claude-sonnet-5-6', repo: 'claude-opus-5-6' };

if (o.report) {
  const [a, b] = o.report.split(',');
  printReport(a!, b);
  process.exit(0);
}

async function loadCases(): Promise<EvalCase[]> {
  const out: EvalCase[] = [];
  for (const d of ['mcp', 'repo'])
    for (const f of readdirSync(join(EVALS, 'cases', d)).sort())
      if (f.endsWith('.ts'))
        out.push(
          ((await import(pathToFileURL(join(EVALS, 'cases', d, f)).href)) as { default: EvalCase })
            .default,
        );
  const want = o.cases?.split(',');
  for (const id of want ?? [])
    if (!out.some((c) => c.id === id))
      throw new Error(`no case ${id}: ${out.map((c) => c.id).join(', ')}`);
  return out.filter((c) => (!want || want.includes(c.id)) && (!o.domain || c.domain === o.domain));
}

const label =
  o.label ??
  `${o.variant.replace(/[^\w.-]/g, '-')}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`;
const RUNS = join(EVALS, '.runs', label);

async function runOne(c: EvalCase, n: number, v: Variant): Promise<RunResult> {
  const out = join(RUNS, c.id, String(n));
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // outside the repo: Claude Code would read its CLAUDE.md
  const work = c.domain === 'repo' ? join(homedir(), '.cache/penpot-evals') : tmpdir();
  mkdirSync(work, { recursive: true });
  const dir = mkdtempSync(join(work, `eval-${c.id}-`));
  const model = o.model ?? MODELS[c.domain];
  const files: EvalFile[] = [];
  const penpot = c.domain === 'mcp' ? await import('./penpot.ts') : undefined;
  // open only while the harness needs it: its Chromium takes about 1 GB
  let own: ReturnType<typeof import('./penpot.ts').startMcp> | undefined;
  const mcp: Mcp = async (tool, args) => {
    if (!penpot) throw new Error('repo cases have no MCP');
    return (await (own ??= penpot.startMcp(join(out, 'harness')))).mcp(tool, args);
  };
  const closeOwn = async () => {
    await (await own)?.close();
    own = undefined;
  };
  try {
    if (c.domain === 'repo') {
      cloneRepo(v, dir);
      // what the seed changes is the branch's work
      commitAll(dir, 'main');
      execFileSync('git', ['checkout', '-qB', 'main'], { cwd: dir });
      execFileSync('git', ['checkout', '-qb', 'task'], { cwd: dir });
      execFileSync('pnpm', ['install', '--offline', '--frozen-lockfile'], {
        cwd: dir,
        stdio: 'ignore',
      });
    } else if (v.userClaudeMd) writeFileSync(join(dir, 'CLAUDE.md'), v.userClaudeMd);
    const createFile = async (name = 'file') => {
      const f = await penpot!.createFile(`${c.id}-${label}-${n}-${name}`);
      files.push(f);
      return f;
    };
    const seed =
      (await c.seed?.({
        mcp,
        dir,
        createFile,
        html: async (f, markup, args = {}) => {
          const r = await mcp('write_markup', {
            mode: 'import',
            fileId: f.id,
            pageId: f.pageId,
            markup,
            ...args,
          });
          if (r.error) throw new Error(`seed: ${r.text}`);
          return r.text;
        },
      })) ?? {};
    await closeOwn();
    if (c.domain === 'repo') commitAll(dir, 'start');
    const t = await runClaude({
      prompt: typeof c.prompt === 'string' ? c.prompt : c.prompt(seed),
      cwd: dir,
      out,
      model,
      effort: o.effort,
      tools: c.domain === 'repo' ? REPO_TOOLS : MCP_TOOLS,
      read: c.domain === 'repo' ? [gitObjects()] : [v.tree],
      ...(penpot
        ? {
            mcp: {
              bin: join(v.tree, 'apps/mcp/bin/mcp.mjs'),
              token: penpot.token(),
              env: { ...penpot.mcpEnv(join(out, 'mcp'), c.mode ?? 'read-write'), ...v.mcpEnv },
            },
          }
        : {}),
      ...(v.systemPrompt ? { systemPrompt: v.systemPrompt } : {}),
      timeoutMs: c.timeoutMs ?? 10 * 60_000,
    });
    const ctx: RunContext = {
      seed,
      dir,
      t,
      mcp,
      file: (f) => penpot!.readFile(f),
      shot: async (f, id) => {
        const r = await mcp('get_screenshot', { fileId: f.id, shapeId: id });
        if (!r.images[0]) throw new Error(r.text);
        const png = join(out, `${id}.png`);
        writeFileSync(png, r.images[0]);
        return png;
      },
      sh: (cmd, timeout = 120_000) => {
        const box = sandboxed(['bash', '-c', cmd], { cwd: dir, read: [gitObjects()] });
        const r = spawnSync(box.command, box.args, { env: box.env, encoding: 'utf8', timeout });
        return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
      },
      judge: (q, images = []) => ask(q, images, out),
    };
    const checks: RunResult['checks'] = [];
    for (const k of c.checks) {
      let r: boolean | string;
      try {
        r = await k.run(ctx);
      } catch (e) {
        if (e instanceof NotCounted) t.aborted ??= e.message;
        r = `check failed to run: ${e instanceof Error ? e.message : String(e)}`;
      }
      checks.push({
        name: k.name,
        pass: r === true,
        weight: k.weight ?? 1,
        ...(k.failure ? { failure: true } : {}),
        ...(typeof r === 'string' ? { why: r.slice(0, 500) } : {}),
      });
    }
    const total = checks.reduce((a, k) => a + k.weight, 0);
    const res: RunResult = {
      case: c.id,
      class: c.class,
      domain: c.domain,
      n,
      variant: v.name,
      model,
      score: checks.reduce((a, k) => a + (k.pass ? k.weight : 0), 0) / total,
      reproduced: checks.some((k) => k.failure && !k.pass),
      checks,
      calls: t.calls.length,
      refused: t.calls.filter((x) => x.error).length,
      context: t.contextEnd - t.contextStart,
      outputTokens: t.outputTokens,
      seconds: Math.round(t.seconds),
      answer: t.answer.slice(0, 3000),
      ...(t.aborted ? { aborted: t.aborted } : {}),
    };
    writeFileSync(join(out, 'result.json'), JSON.stringify(res, null, 2));
    if (c.domain === 'repo')
      writeFileSync(join(out, 'diff.patch'), ctx.sh('git add -A && git diff --cached HEAD').out);
    return res;
  } finally {
    await closeOwn();
    if (!o.keep) {
      for (const f of files)
        await penpot!
          .deleteFile(f)
          .catch((e: unknown) => console.error(`left ${f.name}: ${String(e)}`));
      rmSync(dir, { recursive: true, force: true });
    } else console.log(`kept ${dir} ${files.map((f) => f.url).join(' ')}`);
  }
}

const cases = await loadCases();
if (o.rescore) {
  await rescore(join(EVALS, '.runs', o.rescore), cases);
  printReport(o.rescore);
  process.exit(0);
}
if (o.list) {
  for (const c of cases) console.log(`${c.domain.padEnd(5)} ${c.id.padEnd(34)} ${c.class}`);
  process.exit(0);
}
const v = resolveVariant(o.variant);
// built once, before the runs start it at the same time
if (cases.some((c) => c.domain === 'mcp'))
  spawnSync('node', [join(v.tree, 'apps/mcp/bin/mcp.mjs')], { input: '', timeout: 60_000 });
/** A run can take 3 GB (Claude Code, the MCP, Chromium): waits until there is room for it. */
let turn = Promise.resolve();
const roomForOne = () =>
  (turn = turn.then(async () => {
    while (availableGb() < 5 && !stopping) await sleep(5_000);
    await sleep(3_000);
  }));
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    // each run then ends by itself and deletes what it made
    if (stopping) process.exit(1);
    stopping = true;
    console.log('stopping: deleting what the runs made (again to leave at once)');
    stopAgents();
  });
if (cases.some((c) => c.domain === 'mcp')) await (await import('./penpot.ts')).deleteOldFiles();
const queue = cases.flatMap((c) =>
  Array.from({ length: Number(o.n) }, (_, i) => ({ c, n: i + 1 })),
);
const results: RunResult[] = [];
const total = queue.length;
await Promise.all(
  Array.from({ length: Math.min(Number(o.jobs), total) }, async () => {
    for (let job = queue.shift(); job && !stopping; job = queue.shift()) {
      const { c, n } = job;
      await roomForOne();
      if (stopping) break;
      try {
        const r = await runOne(c, n, v);
        results.push(r);
        const failed = r.checks.filter((k) => !k.pass).map((k) => k.name);
        console.log(
          `[${results.length}/${total}] ${c.id}#${n} ${(r.score * 100).toFixed(0)}%${r.aborted ? ` ABORTED ${r.aborted}` : ''} ${r.seconds}s ${r.refused} refused${failed.length ? ` · ${failed.join(' · ')}` : ''}`,
        );
      } catch (e) {
        console.error(`[error] ${c.id}#${n}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }),
);
writeFileSync(join(RUNS, 'summary.json'), JSON.stringify(results, null, 1));
printReport(label);
