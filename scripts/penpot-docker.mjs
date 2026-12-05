#!/usr/bin/env node
// A disposable Penpot in Docker for the live conformance suites (local runs
// and CI). Reuses the compose file of the verify-penpot-design skill and the
// seeding helpers it shares with `ppv` (scripts/lib/penpot-instance.mjs).
//
//   node scripts/penpot-docker.mjs up [--dev-frontend]  start + seed + create a test project
//   node scripts/penpot-docker.mjs dev-frontend    lay a development build of the
//                                                  running release's JS over the image
//   node scripts/penpot-docker.mjs env             print the non-secret settings
//   node scripts/penpot-docker.mjs exec -- <cmd>   run <cmd> with PENPOT_* set
//   node scripts/penpot-docker.mjs logs [service]  last 200 lines (default backend)
//   node scripts/penpot-docker.mjs down [--destroy]
//
// Env: PPV_PENPOT_VERSION (image tag, default 2.19.5), PPV_PORT (default
// 9101), PENPOT_DOCKER_PROJECT (compose project, default `penpot-verify`,
// i.e. the same instance `ppv` drives), PPV_DIR (state dir, default
// tmp/verify). The seed (bot user + access token) is stored in
// <PPV_DIR>/.instance.json (mode 0600, shared with `ppv`), or
// .instance-<project>.json for another compose project; the token is never
// printed. Use another project + port for another image tag: Penpot migrates
// its database forward, so volumes do not go back to an older tag. Under GitHub Actions `up` also exports PENPOT_BASE_URL,
// PENPOT_TOKEN (masked) and PENPOT_TEST_PROJECT_ID to $GITHUB_ENV.
//
// `dev-frontend` (or `up --dev-frontend`): the editor oracle of the
// `components` and `layout` suites needs a development frontend build. It
// builds one for the instance's exact frontend version
// (scripts/penpot-dev-frontend.mjs; Clojure CLI needed, cached in
// tmp/penpot-dev-frontend/<version>) and copies it into the frontend
// container's /var/www/app/js. The copy lives in the container: `down` + `up`
// gets the release build back.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { build as buildDevFrontend } from './penpot-dev-frontend.mjs';
import {
  compose,
  DEFAULT_BOT,
  ensureProject,
  frontendVersion,
  REPO,
  seedBot,
  tokenIsBot,
  waitForPenpot,
} from './lib/penpot-instance.mjs';

const PORT = process.env.PPV_PORT ?? '9101';
const VERSION = process.env.PPV_PENPOT_VERSION ?? '2.19.5';
const PROJECT = process.env.PENPOT_DOCKER_PROJECT ?? 'penpot-verify';
const BASE = `http://localhost:${PORT}`;
const DIR = process.env.PPV_DIR ?? path.join(REPO, 'tmp/verify');
// `penpot-verify` shares its seed with `ppv`; any other project gets its own.
const INSTANCE_FILE = path.join(
  DIR,
  PROJECT === 'penpot-verify' ? '.instance.json' : `.instance-${PROJECT}.json`,
);
const TEST_PROJECT_NAME = 'penpot-tools conformance';
const C = { project: PROJECT, port: PORT, version: VERSION };

function die(msg) {
  console.error(`penpot-docker: ${msg}`);
  process.exit(2);
}

function readInstance() {
  if (!fs.existsSync(INSTANCE_FILE)) return null;
  return JSON.parse(fs.readFileSync(INSTANCE_FILE, 'utf8'));
}

function writeInstance(inst) {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(INSTANCE_FILE, JSON.stringify(inst, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(INSTANCE_FILE, 0o600);
}

/** Seeded instance for this port, reusing a valid seed (so `ppv` keeps working). */
async function ensureSeed() {
  const old = readInstance();
  if (old && old.baseUrl === BASE && (await tokenIsBot(BASE, old.token, DEFAULT_BOT))) return old;
  const seed = await seedBot(BASE, DEFAULT_BOT);
  const inst = {
    ...(old && old.baseUrl === BASE ? old : {}),
    baseUrl: BASE,
    version: VERSION,
    email: seed.email,
    profileId: seed.profileId,
    teamId: seed.teamId,
    token: seed.token,
    seededAt: new Date().toISOString(),
  };
  writeInstance(inst);
  return inst;
}

function settings(inst) {
  return {
    PENPOT_BASE_URL: inst.baseUrl,
    PENPOT_TEST_PROJECT_ID: inst.conformanceProjectId,
    PENPOT_TEST_TEAM_ID: inst.teamId,
  };
}

async function cmdDevFrontend() {
  const version = await frontendVersion(BASE);
  if (!version) die(`no Penpot frontend at ${BASE}; run \`penpot-docker.mjs up\` first`);
  const devBuild = () =>
    fetch(`${BASE}/js/cljs-runtime/cljs.core.js`, { method: 'HEAD' }).then(
      (r) => r.ok,
      () => false,
    );
  if (await devBuild()) {
    console.log(`DEV FRONTEND already in place (${version})`);
    return;
  }
  const out = buildDevFrontend(version, process.env.PENPOT_DEV_FRONTEND_DIR);
  const cp = compose(C, ['cp', `${path.join(out, 'js')}/.`, 'penpot-frontend:/var/www/app/js/'], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  if (cp.status !== 0) die('could not copy the development build into penpot-frontend');
  if (!(await devBuild())) die('the development build is not served after the copy');
  console.log(`DEV FRONTEND ${version} (${path.relative(REPO, out)})`);
}

async function cmdUp(flag) {
  if (flag && flag !== '--dev-frontend') die(`unknown flag ${flag}`);
  const up = compose(C, ['up', '-d'], { stdio: 'inherit' });
  if (up.status !== 0) die('docker compose up failed');
  process.stderr.write(`waiting for Penpot ${VERSION} at ${BASE} `);
  const ok = await waitForPenpot(BASE, {
    tries: Number(process.env.PENPOT_DOCKER_WAIT_TRIES ?? 100),
    onTick: () => process.stderr.write('.'),
  });
  process.stderr.write('\n');
  if (!ok) die('Penpot did not become ready; see `penpot-docker.mjs logs`');
  const inst = await ensureSeed();
  inst.conformanceProjectId = await ensureProject(BASE, inst.token, inst.teamId, TEST_PROJECT_NAME);
  writeInstance(inst);
  const front = await frontendVersion(BASE);
  if (process.env.GITHUB_ENV) {
    // Mask before anything could print it, then hand it to later steps.
    console.log(`::add-mask::${inst.token}`);
    const lines = Object.entries({ ...settings(inst), PENPOT_TOKEN: inst.token })
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
    fs.appendFileSync(process.env.GITHUB_ENV, lines + '\n');
  }
  console.log(
    `READY ${BASE} (Penpot ${VERSION}, frontend ${front ?? '?'}, team ${inst.teamId}, project ${inst.conformanceProjectId})`,
  );
  if (flag) await cmdDevFrontend();
}

function cmdEnv() {
  const inst = readInstance();
  if (!inst?.conformanceProjectId) die('not set up; run `penpot-docker.mjs up`');
  for (const [k, v] of Object.entries(settings(inst))) console.log(`${k}=${v}`);
  console.log('# PENPOT_TOKEN: in ' + path.relative(REPO, INSTANCE_FILE) + ' (use `exec`)');
}

function cmdExec(...argv) {
  const cmd = argv[0] === '--' ? argv.slice(1) : argv;
  if (!cmd.length) die('usage: penpot-docker.mjs exec -- <command> [args]');
  const inst = readInstance();
  if (!inst?.conformanceProjectId) die('not set up; run `penpot-docker.mjs up`');
  const r = spawnSync(cmd[0], cmd.slice(1), {
    stdio: 'inherit',
    env: { ...process.env, ...settings(inst), PENPOT_TOKEN: inst.token },
  });
  process.exit(r.status ?? 1);
}

function cmdLogs(service = 'penpot-backend') {
  compose(C, ['logs', '--tail', '200', service], { stdio: 'inherit' });
}

function cmdDown(flag) {
  const args = ['down'];
  if (flag === '--destroy') args.push('-v');
  const r = compose(C, args, { stdio: 'inherit' });
  if (r.status !== 0) die('docker compose down failed');
  if (flag === '--destroy') fs.rmSync(INSTANCE_FILE, { force: true });
  console.log(flag === '--destroy' ? `DOWN (${PROJECT}_* volumes removed)` : 'DOWN (volumes kept)');
}

const [cmd, ...rest] = process.argv.slice(2);
const table = {
  up: cmdUp,
  'dev-frontend': cmdDevFrontend,
  env: cmdEnv,
  exec: cmdExec,
  logs: cmdLogs,
  down: cmdDown,
};
if (!table[cmd]) die('usage: penpot-docker.mjs <up|dev-frontend|env|exec|logs|down> ...');
try {
  await table[cmd](...rest);
} catch (e) {
  die(e.stack ?? String(e));
}
