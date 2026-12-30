#!/usr/bin/env node
// Runs every live conformance suite (tests against a real Penpot) one after
// the other and prints a summary. Configuration is shared by all suites
// (packages/penpot-edit/src/testing/conformance-env.ts):
//
//   PENPOT_BASE_URL         instance root (default http://localhost:3450, the devenv)
//   PENPOT_TOKEN            access token (default: token of ~/.config/penpot-tools/state.json)
//   PENPOT_TEST_PROJECT_ID  project for throwaway files (default: devenv Drafts)
//
// Usage: pnpm test:conformance [--only a,b] [--skip a,b] [--bail] [--list]
//        [--json <summary.json>] [--require-oracle]
// PENPOT_CONFORMANCE=1 is set for the children.
//
// `oracle` suites compare against Penpot's own editor and skip on a release
// frontend build; `--require-oracle` (CI) makes that a failure instead
// (`pnpm penpot:docker dev-frontend` lays a development build over Docker).
// Their accepted differences per Penpot version (strict: a listed one that
// no longer shows fails) live in packages/penpot-edit/src/testing/known-diffs.ts
// and are listed in the summary. PENPOT_ORACLE_RENDERER=wasm|svg|profile picks
// how the oracle's editor lays out (default wasm).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readConformanceEnv,
  frontendInfo,
} from '../packages/penpot-edit/src/testing/conformance-env.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Every live suite. `file` is relative to `dir`; `node` suites are plain scripts. */
export const SUITES = [
  { name: 'client', dir: 'packages/penpot-edit', file: 'src/client/conformance.test.ts' },
  { name: 'wire', dir: 'packages/penpot-edit', file: 'src/client/wire.conformance.test.ts' },
  {
    name: 'applier',
    dir: 'packages/penpot-edit',
    file: 'src/conformance/applier.conformance.test.ts',
  },
  { name: 'ops', dir: 'packages/penpot-edit', file: 'src/ops/conformance.test.ts' },
  {
    name: 'concurrency',
    dir: 'packages/penpot-edit',
    file: 'src/conformance/concurrency.conformance.test.ts',
  },
  { name: 'tokens', dir: 'packages/penpot-edit', file: 'src/tokens/conformance.test.ts' },
  {
    name: 'tokens-source',
    dir: 'packages/penpot-edit',
    file: 'src/tokens/source.conformance.test.ts',
  },
  {
    name: 'legacy-attrs',
    dir: 'packages/penpot-edit',
    file: 'src/conformance/legacy-attrs.conformance.test.ts',
  },
  {
    name: 'components',
    dir: 'packages/penpot-edit',
    file: 'src/components/conformance/components.conformance.test.ts',
    oracle: true,
  },
  {
    name: 'components-sync',
    dir: 'packages/penpot-edit',
    file: 'src/components/conformance/components-sync.conformance.test.ts',
    oracle: true,
  },
  {
    name: 'layout',
    dir: 'packages/penpot-edit',
    file: 'src/layout/conformance.test.ts',
    oracle: true,
  },
  { name: 'text', dir: 'packages/penpot-text', file: 'src/conformance.test.ts' },
  { name: 'html-to-penpot', dir: 'packages/html-to-penpot', file: 'src/conformance.test.ts' },
  { name: 'markup', dir: 'packages/markup', file: 'src/conformance.test.ts' },
  { name: 'render', dir: 'apps/mcp', file: 'src/render/penpot-render.integration.test.ts' },
  { name: 'geom', dir: 'packages/penpot-geom', file: 'scripts/conformance.mts', node: true },
];

function parseArgs(argv) {
  const out = {
    only: null,
    skip: new Set(),
    bail: false,
    list: false,
    json: null,
    requireOracle: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--only') out.only = new Set(argv[++i].split(','));
    else if (a === '--skip') for (const s of argv[++i].split(',')) out.skip.add(s);
    else if (a === '--bail') out.bail = true;
    else if (a === '--list') out.list = true;
    else if (a === '--json') out.json = argv[++i];
    else if (a === '--require-oracle') out.requireOracle = true;
    else if (a === '--') continue;
    else throw new Error(`unknown argument ${a}`);
  }
  return out;
}

async function preflight(cfg) {
  const res = await fetch(`${cfg.baseUrl}/api/rpc/command/get-profile`, {
    method: 'POST',
    headers: {
      Authorization: `Token ${cfg.token()}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-client': 'penpot-tools/conformance',
    },
    body: '{}',
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.email) {
    throw new Error(
      `the token is not accepted by ${cfg.baseUrl} (get-profile → HTTP ${res.status})`,
    );
  }
  const proj = await fetch(`${cfg.baseUrl}/api/rpc/command/get-project`, {
    method: 'POST',
    headers: {
      Authorization: `Token ${cfg.token()}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-client': 'penpot-tools/conformance',
    },
    body: JSON.stringify({ id: cfg.projectId }),
  });
  if (!proj.ok) {
    throw new Error(
      `project ${cfg.projectId} is not reachable with this token (HTTP ${proj.status})`,
    );
  }
  return { email: body.email };
}

function runSuite(suite, tmp) {
  const cwd = path.join(REPO, suite.dir);
  // Known differences the suite accepted (packages/penpot-edit/src/testing/known-diffs.ts).
  const knownOut = path.join(tmp, `${suite.name}.known.jsonl`);
  const env = { ...process.env, PENPOT_CONFORMANCE: '1', PENPOT_KNOWN_DIFFS_OUT: knownOut };
  const started = Date.now();
  if (suite.node) {
    const r = spawnSync(process.execPath, [suite.file], { cwd, env, stdio: 'inherit' });
    return { status: r.status === 0 ? 'pass' : 'fail', ms: Date.now() - started, counts: null };
  }
  const report = path.join(tmp, `${suite.name}.json`);
  const r = spawnSync(
    'pnpm',
    [
      'exec',
      'vitest',
      'run',
      suite.file,
      '--reporter=default',
      '--reporter=json',
      `--outputFile.json=${report}`,
    ],
    { cwd, env, stdio: 'inherit' },
  );
  let counts = null;
  try {
    const j = JSON.parse(fs.readFileSync(report, 'utf8'));
    counts = {
      passed: j.numPassedTests,
      failed: j.numFailedTests,
      skipped: (j.numPendingTests ?? 0) + (j.numTodoTests ?? 0),
      // A suite whose file failed to load (or whose beforeAll threw) has no failed test.
      suitesFailed: j.numFailedTestSuites,
    };
  } catch {
    /* no report: vitest crashed */
  }
  const ok = r.status === 0;
  const allSkipped = ok && counts && counts.passed === 0 && counts.failed === 0;
  return {
    status: ok ? (allSkipped ? 'skip' : 'pass') : 'fail',
    ms: Date.now() - started,
    counts,
    known: readKnown(knownOut),
  };
}

/** Known diffs a suite hit, one per case/check (a case may hit from several comparisons). */
function readKnown(file) {
  if (!fs.existsSync(file)) return [];
  const byKey = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
    const h = JSON.parse(line);
    const key = `${h.check ?? ''}\0${h.case}`;
    const prev = byKey.get(key);
    byKey.set(key, prev ? { ...prev, lines: [...prev.lines, ...h.lines] } : h);
  }
  return [...byKey.values()];
}

const args = parseArgs(process.argv.slice(2));
const selected = SUITES.filter(
  (s) => (!args.only || args.only.has(s.name)) && !args.skip.has(s.name),
);
if (args.list) {
  for (const s of SUITES) console.log(`${s.name.padEnd(16)} ${s.dir}/${s.file}`);
  process.exit(0);
}
if (args.only) {
  const unknown = [...args.only].filter((n) => !SUITES.some((s) => s.name === n));
  if (unknown.length) throw new Error(`unknown suite(s): ${unknown.join(', ')}`);
}

const cfg = readConformanceEnv({ ...process.env, PENPOT_CONFORMANCE: '1' });
const who = await preflight(cfg);
const front = await frontendInfo(cfg.baseUrl);
console.log(`conformance: ${cfg.describe()}`);
console.log(
  `conformance: signed in as ${who.email}; frontend ${front.version ?? '?'}${front.devBuild ? ' (development build)' : ''}`,
);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-conformance-'));
const results = [];
for (const suite of selected) {
  console.log(`\n━━━ ${suite.name} (${suite.dir}/${suite.file})`);
  if (suite.oracle && args.requireOracle && !front.devBuild) {
    console.error(
      `${suite.name}: needs a development frontend build (--require-oracle); run \`pnpm penpot:docker dev-frontend\``,
    );
    results.push({
      ...suite,
      status: 'fail',
      ms: 0,
      counts: null,
      note: 'not run: release frontend build',
    });
    if (args.bail) break;
    continue;
  }
  const r = runSuite(suite, tmp);
  if (suite.oracle && args.requireOracle && r.status === 'skip') {
    r.status = 'fail';
    r.note = 'skipped, but --require-oracle';
  }
  results.push({ ...suite, ...r });
  if (args.bail && r.status === 'fail') break;
}
fs.rmSync(tmp, { recursive: true, force: true });

console.log('\n━━━ conformance summary');
console.log(`instance  ${cfg.baseUrl}  frontend ${front.version ?? '?'}`);
for (const r of results) {
  const c = r.counts
    ? `${r.counts.passed} passed, ${r.counts.failed} failed, ${r.counts.skipped} skipped` +
      (r.counts.suitesFailed && !r.counts.failed ? ', suite setup failed' : '')
    : r.node
      ? 'script'
      : 'no report';
  const k = r.known?.length ? `, ${r.known.length} known diff${r.known.length > 1 ? 's' : ''}` : '';
  console.log(
    `${r.status.toUpperCase().padEnd(5)} ${r.name.padEnd(16)} ${(r.ms / 1000).toFixed(1).padStart(6)}s  ${c}${k}${r.note ? ` (${r.note})` : ''}`,
  );
  for (const h of r.known ?? [])
    console.log(`        known diff: ${h.check ? `${h.check} ` : ''}${h.case} — ${h.reason}`);
}
const failed = results.filter((r) => r.status === 'fail');
const notRun = selected.length - results.length;
console.log(
  `${results.length - failed.length}/${results.length} suites ok` +
    (notRun ? `, ${notRun} not run (--bail)` : ''),
);
if (args.json) {
  fs.writeFileSync(
    args.json,
    JSON.stringify(
      {
        baseUrl: cfg.baseUrl,
        frontend: front,
        results: results.map(({ name, status, ms, counts, known }) => ({
          name,
          status,
          ms,
          counts,
          known: known ?? [],
        })),
      },
      null,
      2,
    ),
  );
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = results.map((r) => {
    const c = r.counts;
    return `| ${r.status.toUpperCase()} | ${r.name} | ${c ? c.passed : '-'} | ${c ? c.failed : '-'} | ${c ? c.skipped : '-'} | ${r.known?.length ?? 0} | ${(r.ms / 1000).toFixed(1)}s |`;
  });
  const known = results.flatMap((r) =>
    (r.known ?? []).map(
      (h) => `- **${r.name}** › ${h.check ? `${h.check} ` : ''}${h.case}: ${h.reason}`,
    ),
  );
  fs.appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    [
      `### Conformance: ${cfg.baseUrl} (frontend ${front.version ?? '?'})`,
      '',
      '| | suite | passed | failed | skipped | known diffs | time |',
      '|---|---|---|---|---|---|---|',
      ...rows,
      '',
      ...(known.length
        ? ['Known diffs (accepted for this Penpot version):', '', ...known, '']
        : []),
    ].join('\n') + '\n',
  );
}
process.exit(failed.length || notRun ? 1 : 0);
