/**
 * What the agent under test gets: the MCP, AGENTS.md, skills and system
 * prompt. `current` is this working tree; `ref:<git ref>` the tree at that
 * commit; `<name>` a folder of `variants/` laid over one of them
 * (variants/example/README.md).
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export const EVALS = join(import.meta.dirname, '..');
export const ROOT = join(EVALS, '..');
export const CACHE = join(EVALS, '.cache');

export interface Variant {
  name: string;
  /** A checkout with its dependencies: the MCP it starts, the code and docs of repo cases. */
  tree: string;
  /** Laid over the working directory of repo cases. */
  overlay?: string;
  /** Added to Claude Code's system prompt. */
  systemPrompt?: string;
  /** CLAUDE.md of the folder a user designs from (MCP cases). */
  userClaudeMd?: string;
  /** Environment for the MCP. */
  mcpEnv: Record<string, string>;
}

const git = (args: string[], cwd = ROOT) => execFileSync('git', args, { cwd, encoding: 'utf8' });

function treeAt(ref: string): string {
  const sha = git(['rev-parse', '--verify', `${ref}^{commit}`]).trim();
  const dir = join(CACHE, 'trees', sha.slice(0, 12));
  if (existsSync(join(dir, '.ready'))) return dir;
  rmSync(dir, { recursive: true, force: true });
  git(['worktree', 'add', '--detach', '--force', dir, sha]);
  execFileSync('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], {
    cwd: dir,
    stdio: 'ignore',
  });
  execFileSync('touch', [join(dir, '.ready')]);
  return dir;
}

const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').trim() : undefined);

export function resolveVariant(name: string): Variant {
  if (name === 'current') return { name, tree: ROOT, mcpEnv: {} };
  if (name.startsWith('ref:')) return { name, tree: treeAt(name.slice(4)), mcpEnv: {} };
  const dir = join(EVALS, 'variants', name);
  if (!existsSync(dir))
    throw new Error(`no variant ${name}: current, ref:<git ref> or a folder of evals/variants`);
  const base = read(join(dir, 'base'));
  const env = read(join(dir, 'mcp-env.json'));
  const repo = join(dir, 'repo');
  const systemPrompt = read(join(dir, 'system-prompt.md'));
  const userClaudeMd = read(join(dir, 'user-CLAUDE.md'));
  return {
    name,
    tree: base && base !== 'current' ? treeAt(base.replace(/^ref:/, '')) : ROOT,
    ...(existsSync(repo) ? { overlay: repo } : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(userClaudeMd ? { userClaudeMd } : {}),
    mcpEnv: env ? (JSON.parse(env) as Record<string, string>) : {},
  };
}

/** Where the clones of `cloneRepo` read their objects from. */
export const gitObjects = () =>
  join(git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim(), 'objects');

/**
 * A clone of the variant's tree for a repo case, uncommitted changes
 * included: the agent can commit and break things in it. Without the cases:
 * they tell what is being looked at.
 */
export function cloneRepo(v: Variant, dir: string): void {
  git(['clone', '--quiet', '--shared', '--no-tags', v.tree, dir]);
  git(['remote', 'remove', 'origin'], dir);
  if (v.tree === ROOT) {
    const changed = [
      ...git(['diff', '--name-only', '--no-renames', '-z', 'HEAD']).split('\0'),
      ...git(['ls-files', '-z', '--others', '--exclude-standard']).split('\0'),
    ].filter(Boolean);
    for (const f of changed)
      if (existsSync(join(ROOT, f))) cpSync(join(ROOT, f), join(dir, f), { recursive: true });
      else rmSync(join(dir, f), { force: true });
  }
  if (v.overlay) cpSync(v.overlay, dir, { recursive: true, force: true });
  rmSync(join(dir, 'evals/cases'), { recursive: true, force: true });
}

export function commitAll(dir: string, message: string): void {
  git(['add', '-A'], dir);
  git(
    [
      '-c',
      'user.name=eval',
      '-c',
      'user.email=eval@localhost',
      'commit',
      '-qm',
      message,
      '--allow-empty',
    ],
    dir,
  );
}
