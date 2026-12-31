/**
 * Where an agent under test runs: it has every permission, so it gets its own
 * processes and an empty home. It cannot see the user's keys, logins or
 * projects, stop their processes, or write outside its working directory.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const HOME = homedir();
const BWRAP = '/usr/bin/bwrap';

/** What passes from the user's environment: anything else may be a secret. */
const ENV = ['LANG', 'LC_ALL', 'TERM', 'TZ', 'USER', 'LOGNAME'];

const which = (bin: string) => execFileSync('which', [bin], { encoding: 'utf8' }).trim();

export const claudeBin = () => realpathSync(which('claude'));

/**
 * The user's Claude Code login, as a token that cannot be renewed: an agent
 * that renewed it from a copy would sign the user out.
 */
export function claudeToken(): string {
  const file = join(HOME, '.claude/.credentials.json');
  const login = (
    JSON.parse(readFileSync(file, 'utf8')) as {
      claudeAiOauth: { accessToken: string; expiresAt: number };
    }
  ).claudeAiOauth;
  if (login.expiresAt - Date.now() > 5 * 60_000) return login.accessToken;
  execFileSync(claudeBin(), ['-p', 'ok', '--model', 'haiku', '--tools', ''], { stdio: 'ignore' });
  return (JSON.parse(readFileSync(file, 'utf8')) as { claudeAiOauth: { accessToken: string } })
    .claudeAiOauth.accessToken;
}

export interface SandboxOptions {
  cwd: string;
  /** What it can write besides `cwd`. */
  write?: string[];
  /** What it can read under the home: the MCP's tree, git objects. */
  read?: string[];
  env?: Record<string, string>;
}

export function sandboxed(
  argv: string[],
  o: SandboxOptions,
): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  if (!existsSync(BWRAP))
    throw new Error('the evals need bubblewrap (`bwrap`, Linux): agents run with every permission');
  const node = dirname(dirname(process.execPath));
  const readable = [
    node,
    claudeBin(),
    join(HOME, '.cache/node/corepack'),
    join(HOME, '.cache/ms-playwright'),
    join(HOME, '.local/share/pnpm/store'),
    ...(o.read ?? []),
  ].filter((p) => existsSync(p));
  return {
    command: BWRAP,
    args: [
      ...['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc'],
      // /run: the sockets of the ssh agent, the keyring and docker
      ...['--tmpfs', '/tmp', '--tmpfs', '/run', '--tmpfs', HOME],
      ...readable.flatMap((p) => ['--ro-bind', p, p]),
      ...[o.cwd, ...(o.write ?? [])].flatMap((p) => ['--bind', p, p]),
      ...['--unshare-pid', '--unshare-ipc', '--die-with-parent', '--new-session', '--chdir', o.cwd],
      ...['--', ...argv],
    ],
    env: {
      HOME,
      PATH: `${join(node, 'bin')}:/usr/local/bin:/usr/bin:/bin`,
      // the shell the project's agents really get
      SHELL: existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash',
      ...Object.fromEntries(ENV.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))),
      ...o.env,
    },
  };
}
