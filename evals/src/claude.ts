/**
 * Runs the real Claude Code (`claude -p`) with the login of this machine, so
 * a run costs subscription usage. The user's own settings, hooks, skills and
 * MCP servers stay out (`--setting-sources project`, `--strict-mcp-config`).
 */
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseTranscript } from './transcript.ts';
import type { Transcript } from './types.ts';

export interface ClaudeOptions {
  prompt: string;
  cwd: string;
  /** Where the transcript and the config go. */
  out: string;
  model: string;
  effort: string;
  tools: string[];
  mcp?: { bin: string; env: Record<string, string>; token: string };
  systemPrompt?: string;
  timeoutMs: number;
  /** Lets a subagent-free run use the project's skills. */
  skills?: boolean;
}

/** The environment without what ties a child to the session that starts it, or gives it access it must not have. */
function cleanEnv(out: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env))
    if (/^(CLAUDE|ANTHROPIC|T3_|PENPOT_|GH_|GITHUB_)/.test(k)) delete env[k];
  // no `gh` login: an agent under test cannot reach GitHub as the user
  env['GH_CONFIG_DIR'] = join(out, 'gh');
  // the shell the project's agents really get
  if (existsSync('/bin/zsh')) env['SHELL'] = '/bin/zsh';
  return env;
}

export async function runClaude(o: ClaudeOptions): Promise<Transcript> {
  mkdirSync(o.out, { recursive: true });
  const env = cleanEnv(o.out);
  const args = [
    ...['-p', o.prompt, '--model', o.model, '--effort', o.effort],
    ...['--output-format', 'stream-json', '--verbose', '--no-session-persistence'],
    ...['--setting-sources', 'project', '--strict-mcp-config'],
    ...['--permission-mode', 'bypassPermissions', '--tools', o.tools.join(',')],
  ];
  if (o.mcp) {
    const file = join(o.out, 'mcp.json');
    // the token goes through the environment: the file stays with the evidence
    env['EVAL_PENPOT_TOKEN'] = o.mcp.token;
    writeFileSync(
      file,
      JSON.stringify({
        mcpServers: {
          'penpot-viewer': {
            command: 'node',
            args: [o.mcp.bin],
            env: { ...o.mcp.env, PENPOT_TOKEN: '${EVAL_PENPOT_TOKEN}' },
          },
        },
      }),
    );
    args.push('--mcp-config', file);
  }
  if (o.systemPrompt) args.push('--append-system-prompt', o.systemPrompt);
  const log = join(o.out, 'transcript.jsonl');
  const start = Date.now();
  await new Promise<void>((resolve) => {
    const file = createWriteStream(log);
    const p = spawn('claude', args, {
      cwd: o.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const timer = setTimeout(() => process.kill(-p.pid!, 'SIGTERM'), o.timeoutMs);
    let rest = '';
    p.stdout.on('data', (d: Buffer) => {
      rest += d.toString();
      const lines = rest.split('\n');
      rest = lines.pop()!;
      for (const l of lines) {
        if (!l.startsWith('{')) continue;
        file.write(`{"at":${Date.now() - start},${l.slice(1)}\n`);
      }
    });
    p.stderr.pipe(createWriteStream(join(o.out, 'stderr.log')));
    p.on('close', () => {
      clearTimeout(timer);
      file.end(resolve);
    });
  });
  const t = parseTranscript(readFileSync(log, 'utf8'));
  if (!t.seconds) t.seconds = (Date.now() - start) / 1000;
  return t;
}

/** A yes/no question to a model that did not take part. */
export async function ask(
  question: string,
  images: string[],
  out: string,
): Promise<{ pass: boolean; why: string }> {
  const look = images.length
    ? `Look at these images first (Read tool):\n${images.join('\n')}\n\n`
    : '';
  const t = await runClaude({
    prompt: `${look}${question}\n\nAnswer with one line of JSON and nothing else: {"pass": true|false, "why": "one sentence"}`,
    cwd: out,
    out: join(out, `judge-${Date.now()}`),
    model: 'claude-opus-5-6',
    effort: 'low',
    tools: images.length ? ['Read'] : [],
    timeoutMs: 120_000,
  });
  const m = /\{[^{}]*"pass"[^{}]*\}/.exec(t.answer);
  if (!m) return { pass: false, why: `the judge did not answer: ${t.answer.slice(0, 120)}` };
  return JSON.parse(m[0]) as { pass: boolean; why: string };
}
