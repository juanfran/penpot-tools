/**
 * One configuration for every live conformance suite (tests that talk to a
 * real Penpot). Dependency-free on purpose: packages that do not depend on
 * `@penpot-tools/penpot-edit` (penpot-text, penpot-geom, html-to-penpot,
 * apps/mcp) import this file by relative path, and the plain-node scripts
 * load it with Node's type stripping (no enums, no parameter properties).
 *
 * Environment:
 *
 *   PENPOT_CONFORMANCE=1      run the live suites (otherwise they skip)
 *   PENPOT_BASE_URL           instance root (default http://localhost:3450,
 *                             the devenv; never taken from the state file)
 *   PENPOT_TOKEN              access token (default: `token` of the state
 *                             file, only when it belongs to PENPOT_BASE_URL)
 *   PENPOT_TEST_PROJECT_ID    project for throwaway files (default: the
 *                             devenv test Drafts, only on localhost:3450)
 *   PENPOT_TEST_TEAM_ID       optional; otherwise read from the project
 *   PENPOT_STATE_FILE         state file (default
 *                             ~/.config/penpot-tools/state.json;
 *                             PENPOT_RANDOM_STATE_FILE is also honoured)
 *
 * Older per-suite names for the project (PENPOT_TEST_PROJECT,
 * PENPOT_PROJECT_ID, PENPOT_CONFORMANCE_PROJECT) still work.
 *
 * The token is never logged or put in an error message.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEVENV_BASE_URL = 'http://localhost:3450';
/** penpot-tools test team on the devenv. */
export const DEVENV_TEST_TEAM_ID = '08e7d139-a774-812a-8009-01b8a3df1943';
/** Drafts project of that team: throwaway files only. */
export const DEVENV_DRAFTS_PROJECT_ID = '08e7d139-a774-812a-8009-01b8a3e029e3';

const PROJECT_VARS = [
  'PENPOT_TEST_PROJECT_ID',
  'PENPOT_TEST_PROJECT',
  'PENPOT_PROJECT_ID',
  'PENPOT_CONFORMANCE_PROJECT',
] as const;

export interface ConformanceEnv {
  /** `PENPOT_CONFORMANCE=1`. When false nothing below is checked. */
  enabled: boolean;
  /** Instance root without a trailing slash. */
  baseUrl: string;
  /** True when `baseUrl` is the local devenv (localhost:3450). */
  isDevenv: boolean;
  /** Project for throwaway files. Empty string only when disabled and unknown. */
  projectId: string;
  /** `PENPOT_TEST_TEAM_ID` or the devenv test team; else undefined (see {@link resolveTeamId}). */
  teamId: string | undefined;
  /** Access token. Throws a readable error when none is configured. */
  token(): string;
  /** Where each value came from (no secrets), for suite headers and failures. */
  describe(): string;
}

type Env = Record<string, string | undefined>;

interface StateFile {
  token?: string;
  baseUrl?: string;
}

function normalizeBase(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function sameInstance(a: string, b: string): boolean {
  const canon = (u: string) => {
    try {
      const p = new URL(u);
      const host = p.hostname === '127.0.0.1' ? 'localhost' : p.hostname;
      return `${p.protocol}//${host}:${p.port || (p.protocol === 'https:' ? '443' : '80')}`;
    } catch {
      return normalizeBase(u);
    }
  };
  return canon(a) === canon(b);
}

function isDevenvUrl(url: string): boolean {
  return sameInstance(url, DEVENV_BASE_URL);
}

function stateFilePath(env: Env): string {
  return (
    env['PENPOT_STATE_FILE'] ||
    env['PENPOT_RANDOM_STATE_FILE'] ||
    join(homedir(), '.config/penpot-tools/state.json')
  );
}

function readState(file: string): StateFile {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return v && typeof v === 'object' ? (v as StateFile) : {};
  } catch {
    return {};
  }
}

/** Build the configuration from an environment (default `process.env`). Pure except for reading the state file. */
export function readConformanceEnv(env: Env = process.env): ConformanceEnv {
  const enabled = env['PENPOT_CONFORMANCE'] === '1';
  const statePath = stateFilePath(env);
  const state = readState(statePath);

  const envBase = env['PENPOT_BASE_URL'] ? normalizeBase(env['PENPOT_BASE_URL']) : undefined;
  const stateBase = state.baseUrl ? normalizeBase(state.baseUrl) : undefined;
  const baseUrl = envBase ?? DEVENV_BASE_URL;
  const baseFrom = envBase ? 'PENPOT_BASE_URL' : 'default';
  const isDevenv = isDevenvUrl(baseUrl);

  const projectVar = PROJECT_VARS.find((v) => env[v]);
  const projectId = projectVar ? env[projectVar]! : isDevenv ? DEVENV_DRAFTS_PROJECT_ID : '';
  const projectFrom = projectVar ?? (projectId ? 'devenv default' : 'unset');
  const teamId = env['PENPOT_TEST_TEAM_ID'] || (isDevenv ? DEVENV_TEST_TEAM_ID : undefined);

  const tokenFrom = env['PENPOT_TOKEN'] ? 'PENPOT_TOKEN' : state.token ? 'state file' : 'unset';

  const token = (): string => {
    if (env['PENPOT_TOKEN']) return env['PENPOT_TOKEN'];
    if (!state.token) {
      throw new Error(
        `No Penpot token for ${baseUrl}: set PENPOT_TOKEN (or sign in with the viewer, which writes ${statePath}).`,
      );
    }
    // A state-file token belongs to the state file's instance.
    if (stateBase ? !sameInstance(stateBase, baseUrl) : !isDevenv) {
      throw new Error(
        `The token in ${statePath} belongs to ${stateBase ?? 'an unknown instance'}, not ${baseUrl}: set PENPOT_TOKEN for ${baseUrl}.`,
      );
    }
    return state.token;
  };

  if (enabled && !projectId) {
    throw new Error(
      `PENPOT_CONFORMANCE=1 against ${baseUrl} needs PENPOT_TEST_PROJECT_ID (a project where throwaway files may be created). ` +
        'Only the devenv (localhost:3450) has a default.',
    );
  }

  return {
    enabled,
    baseUrl,
    isDevenv,
    projectId,
    teamId,
    token,
    describe: () =>
      `Penpot ${baseUrl} (${baseFrom}), project ${projectId || '-'} (${projectFrom}), token from ${tokenFrom}`,
  };
}

let cached: ConformanceEnv | undefined;

/** The process-wide configuration (memoized {@link readConformanceEnv}). */
export function conformanceEnv(): ConformanceEnv {
  cached ??= readConformanceEnv();
  return cached;
}

/** `PENPOT_CONFORMANCE=1`: use as `describe.skipIf(!conformanceEnabled())`. */
export function conformanceEnabled(): boolean {
  return process.env['PENPOT_CONFORMANCE'] === '1';
}

/** Team of the test project: `PENPOT_TEST_TEAM_ID`, the devenv team, or `get-project`. */
export async function resolveTeamId(cfg: ConformanceEnv = conformanceEnv()): Promise<string> {
  if (cfg.teamId) return cfg.teamId;
  const res = await fetch(`${cfg.baseUrl}/api/rpc/command/get-project`, {
    method: 'POST',
    headers: {
      Authorization: `Token ${cfg.token()}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-client': 'penpot-tools/conformance',
    },
    body: JSON.stringify({ id: cfg.projectId }),
  });
  const text = await res.text();
  if (!res.ok)
    throw new Error(`get-project ${cfg.projectId} → ${res.status}: ${text.slice(0, 300)}`);
  const teamId = (JSON.parse(text) as { teamId?: string }).teamId;
  if (!teamId) throw new Error(`get-project ${cfg.projectId} returned no teamId`);
  cfg.teamId = teamId;
  return teamId;
}

export interface FrontendInfo {
  /** Build version the frontend announces (`2.19.5-…`, `develop` on the devenv), if found. */
  version: string | undefined;
  /**
   * shadow-cljs development build: every namespace is on `globalThis`, which
   * the component oracle (driving the real editor) needs. Release images
   * (Docker, design.penpot.app) are not.
   */
  devBuild: boolean;
}

/** What the instance's frontend is: version and whether it is a development build. */
export async function frontendInfo(baseUrl: string): Promise<FrontendInfo> {
  const index = await fetch(`${baseUrl}/`).then(
    (r) => (r.ok ? r.text() : ''),
    () => '',
  );
  const version = /config\.js\?version=([^"'&]+)/.exec(index)?.[1];
  const runtime = await fetch(`${baseUrl}/js/cljs-runtime/cljs.core.js`, { method: 'HEAD' }).then(
    (r) => r.ok,
    () => false,
  );
  return { version, devBuild: runtime };
}
