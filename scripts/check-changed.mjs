#!/usr/bin/env node
// Checks what changed against the merge base with main, uncommitted and
// untracked files included: format, lint, types of the touched packages and
// of those that use them, and the unit tests of the touched packages. A
// change to only *.md runs only the format check.
//
// Usage: pnpm check:changed [--fix]   (--fix formats the changed files first)
//
// One line per check. A failing one names what failed, with its first error
// and its full log (outside the repo): no need to run it again to see more.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '..');
const MAX_FAILURES = 20;

const fix = process.argv[2] === '--fix';
if (process.argv.length > (fix ? 3 : 2)) {
  console.error('Usage: pnpm check:changed [--fix]');
  process.exit(2);
}

function git(...args) {
  const r = spawnSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0 && r.stderr) throw new Error(`git ${args[0]}: ${r.stderr}`);
  return r.stdout;
}
const lines = (text, sep = '\n') => text.split(sep).filter(Boolean);

// Whichever main is ahead: the local one is often behind. On main itself, only what is not pushed.
const mains = lines(
  git('for-each-ref', '--format=%(refname)', 'refs/heads/main', 'refs/remotes/origin/main'),
).filter((ref) => ref !== git('rev-parse', '--symbolic-full-name', 'HEAD').trim());
const base = mains.length ? git('merge-base', 'HEAD', ...mains).trim() : '';
if (!base) {
  console.error('no merge base with main: run `git fetch origin main`');
  process.exit(2);
}
const changed = [
  ...lines(git('diff', '--name-only', '--no-renames', '-z', base), '\0'),
  ...lines(git('ls-files', '--others', '--exclude-standard', '-z'), '\0'),
];
if (!changed.length) {
  console.log(`nothing changed since ${base.slice(0, 7)}`);
  process.exit(0);
}
const LOGS = fs.mkdtempSync(path.join(os.tmpdir(), 'check-changed-'));
const files = changed.filter((f) => fs.existsSync(path.join(REPO, f)));
const code = changed.filter((f) => !f.endsWith('.md'));
// these change what the formatter says of every file
const formatAll = ['.oxfmtrc.json', '.gitignore', 'pnpm-lock.yaml'].some((f) =>
  changed.includes(f),
);

const packages = ['apps', 'packages']
  .flatMap((group) => fs.readdirSync(path.join(REPO, group)).map((d) => `${group}/${d}`))
  .concat('evals')
  .filter((dir) => dir !== 'apps/landing' && fs.existsSync(path.join(REPO, dir, 'package.json')))
  .map((dir) => ({
    dir,
    ...JSON.parse(fs.readFileSync(path.join(REPO, dir, 'package.json'), 'utf8')),
  }));
const touched = code.includes('pnpm-lock.yaml')
  ? packages
  : packages.filter((p) => code.some((f) => f.startsWith(`${p.dir}/`)));

/** Adds the packages that name one of these: in an import, a manifest or a tsconfig path. */
function withDependents(of) {
  const all = new Set(of);
  for (const p of all) {
    const names = [`${p.dir}/`, ...(p.name.startsWith('@') ? [p.name] : [])];
    const users = lines(
      git(
        'grep',
        '--untracked',
        '-lF',
        ...names.flatMap((n) => ['-e', n]),
        '--',
        '*.ts',
        '*.tsx',
        '*.mts',
        '*.json',
      ),
    );
    for (const q of packages) if (users.some((f) => f.startsWith(`${q.dir}/`))) all.add(q);
  }
  return packages.filter((p) => all.has(p));
}

const bin = (name) => path.join(REPO, 'node_modules/.bin', name);

/** Runs a command into `log`; resolves to its exit code (null: killed). */
function run(log, cmd, args, cwd = REPO) {
  const out = fs.openSync(log, 'a');
  const env = { ...process.env, PENPOT_CONFORMANCE: '0', NO_COLOR: '1', FORCE_COLOR: undefined };
  return new Promise((resolve, reject) => {
    spawn(cmd, args, { cwd, env, stdio: ['ignore', out, out] })
      .on('error', reject)
      .on('close', (status) => {
        fs.closeSync(out);
        resolve(status);
      });
  });
}

let failed = false;

/** `commands` run at the same time; `failures` reads what failed from their output. */
async function check(name, commands, failures) {
  const started = Date.now();
  const log = path.join(LOGS, `${name.replace(/\W+/g, '-').slice(0, 40)}.log`);
  const statuses = await Promise.all(commands.map((c) => run(log, ...c)));
  const text = fs.readFileSync(log, 'utf8');
  const tests = /^ +Tests +(.*)$/m.exec(text)?.[1];
  const ok = statuses.every((s) => s === 0);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}  ${seconds}s${tests ? `  ${tests}` : ''}`);
  if (ok) return;
  failed = true;
  const found = failures(text);
  const shown = found.length ? found.slice(0, MAX_FAILURES) : lines(text).slice(-15);
  if (found.length > MAX_FAILURES) shown.push(`and ${found.length - MAX_FAILURES} more`);
  console.log([...shown, `log: ${log}`].join('\n').replace(/^/gm, '      '));
}

/** The first error of each file, from `file(line,col): …` or `file:line:col: …` lines. */
const firstPerFile = (text) =>
  [
    ...new Map(
      [...text.matchAll(/^(\S.*?)(?:\(\d+,\d+\)|:\d+:\d+): .*$/gm)]
        .reverse()
        .map((m) => [m[1], m[0]]),
    ).values(),
  ].reverse();

/** Each failing test or file, with its message up to the diff or the stack. */
const failedTests = (text) =>
  [...text.matchAll(/^ FAIL {2}.*\n(?:(?! FAIL |\s*$| ❯ ).*\n){0,6}/gm)].map((m) => m[0].trim());

const oxfmt = (mode) => [
  bin('oxfmt'),
  [mode, '--no-error-on-unmatched-pattern', ...(formatAll ? [] : files)],
];

if (fix && (formatAll || files.length)) await run(path.join(LOGS, 'fix.log'), ...oxfmt('--write'));

const light = [];
if (formatAll || files.length)
  light.push(
    check(`format ${formatAll ? 'all' : files.length} files`, [oxfmt('--list-different')], lines),
  );
if (code.length)
  light.push(check('lint', [[bin('oxlint'), ['--quiet', '-f', 'unix', '.']]], firstPerFile));
const typed = withDependents(touched).filter((p) => p.scripts?.typecheck);
if (typed.length)
  light.push(
    check(
      `typecheck ${typed.map((p) => path.basename(p.dir)).join(', ')}`,
      typed.map((p) => [bin('tsc'), ['--noEmit', '-p', p.dir]]),
      firstPerFile,
    ),
  );
await Promise.all(light);
// they also look at the packages (every live test is in the runner), and take 0.2 s
await check(
  'test scripts',
  [[bin('vitest'), ['run', '--dir', 'scripts', '--reporter=default']]],
  failedTests,
);
const untested = touched.filter((p) => !p.scripts?.test);
if (untested.length) console.log(`none  test ${untested.map((p) => p.dir).join(', ')}`);
for (const p of touched.filter((t) => t.scripts?.test))
  await check(
    `test ${p.dir}`,
    [['pnpm', ['test', '--run', '--reporter=default'], path.join(REPO, p.dir)]],
    failedTests,
  );
process.exit(failed ? 1 : 0);
