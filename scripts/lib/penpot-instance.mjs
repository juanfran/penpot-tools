// Shared helpers for disposable Penpot instances started with Docker Compose:
// wait until a fresh instance answers, seed a bot user with an access token,
// create a project. Used by scripts/penpot-docker.mjs (CI, conformance) and
// by the verify-penpot-design skill (`ppv up`). Talks to Penpot over HTTP
// only. Never prints a token.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** The compose file of the verify-penpot-design skill (frontend, backend, exporter, Postgres, Valkey). */
export const COMPOSE_FILE = path.join(
  REPO,
  '.claude/skills/verify-penpot-design/scripts/compose.yaml',
);
export const DEFAULT_BOT = {
  fullname: 'Verify Bot',
  email: 'verify@example.com',
  password: 'Verify-penpot-123!',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `docker compose -p <project> -f <file> ...args` with the port and image tag in the env. */
export function compose({ project, port, version, file = COMPOSE_FILE }, args, opts = {}) {
  return spawnSync('docker', ['compose', '-p', project, '-f', file, ...args], {
    encoding: 'utf8',
    ...opts,
    env: { ...process.env, PPV_PORT: String(port), PPV_PENPOT_VERSION: version, ...opts.env },
  });
}

/** POST a JSON RPC command (`/api/main/methods/<method>`). */
export async function rpc(base, method, params = {}, { token, cookie, raw } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'x-client': 'penpot-tools/instance',
  };
  if (token) headers.Authorization = `Token ${token}`;
  if (cookie) headers.Cookie = `auth-token=${cookie}`;
  const res = await fetch(`${base}/api/main/methods/${method}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  if (raw) return res;
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} → HTTP ${res.status}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : null;
}

/**
 * Wait until the backend answers `get-profile` and the frontend serves `/`.
 * Returns false after `tries` attempts `intervalMs` apart.
 */
export async function waitForPenpot(base, { tries = 100, intervalMs = 3000, onTick } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await rpc(base, 'get-profile', {}, { raw: true });
      const front = await fetch(`${base}/`);
      if (res.status === 200 && front.ok) return true;
    } catch {
      /* not up yet */
    }
    onTick?.();
    await sleep(intervalMs);
  }
  return false;
}

export async function login(base, bot = DEFAULT_BOT) {
  const res = await rpc(
    base,
    'login-with-password',
    { email: bot.email, password: bot.password },
    { raw: true },
  );
  if (!res.ok) throw new Error(`login failed: HTTP ${res.status} ${await res.text()}`);
  const cookies = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''];
  const hit = cookies.map((c) => /auth-token=([^;]+)/.exec(c)).find(Boolean);
  if (!hit) throw new Error('login returned no auth-token cookie');
  return hit[1];
}

/** True when `token` signs in as `bot` on `base`. */
export async function tokenIsBot(base, token, bot = DEFAULT_BOT) {
  try {
    const res = await rpc(base, 'get-profile', {}, { token, raw: true });
    return res.ok && (await res.json()).email === bot.email;
  } catch {
    return false;
  }
}

/**
 * Register `bot` (unless it exists), sign in and create an access token.
 * Needs `disable-email-verification`, `enable-registration` and
 * `enable-access-tokens` (all set by the compose file).
 */
export async function seedBot(base, bot = DEFAULT_BOT) {
  const prep = await rpc(base, 'prepare-register-profile', bot, { raw: true });
  const prepBody = await prep.json();
  if (prep.ok) {
    await rpc(base, 'register-profile', { token: prepBody.token });
  } else if (prepBody.code !== 'email-already-exists') {
    throw new Error(`register failed: ${JSON.stringify(prepBody)}`);
  }
  const cookie = await login(base, bot);
  const { token } = await rpc(
    base,
    'create-access-token',
    { name: `seed-${Date.now()}` },
    { cookie },
  );
  const profile = await rpc(base, 'get-profile', {}, { token });
  return { token, profileId: profile.id, teamId: profile.defaultTeamId, email: profile.email };
}

/** The project called `name` in `teamId`, created when missing. */
export async function ensureProject(base, token, teamId, name) {
  const projects = await rpc(base, 'get-projects', { teamId }, { token });
  const hit = projects.find((p) => p.name === name && !p.deletedAt);
  if (hit) return hit.id;
  return (await rpc(base, 'create-project', { teamId, name }, { token })).id;
}

/** Build tag the frontend announces in `index.html` (`2.19.5-…`; `develop` on the devenv). */
export async function frontendVersion(base) {
  const html = await fetch(`${base}/`).then(
    (r) => r.text(),
    () => '',
  );
  return /config\.js\?version=([^"'&]+)/.exec(html)?.[1];
}
