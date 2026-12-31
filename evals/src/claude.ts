/**
 * Runs the real Claude Code (`claude -p`) with the login of this machine, so
 * a run costs subscription usage, inside `sandbox.ts`. The user's own settings,
 * hooks, skills and MCP servers stay out.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeBin, claudeToken, sandboxed } from './sandbox.ts';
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
  /** What it can read under the home. */
  read?: string[];
}

/** Every agent running now: `stopAgents` ends them when the user stops the evals. */
const running = new Set<ChildProcess>();
export function stopAgents(): void {
  for (const p of running) p.kill('SIGKILL');
}

export async function runClaude(o: ClaudeOptions): Promise<Transcript> {
  mkdirSync(o.out, { recursive: true });
  const env: Record<string, string> = { CLAUDE_CODE_OAUTH_TOKEN: claudeToken() };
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
  let timedOut = false;
  await new Promise<void>((resolve) => {
    const file = createWriteStream(log);
    const box = sandboxed([claudeBin(), ...args], {
      cwd: o.cwd,
      write: [o.out],
      ...(o.read ? { read: o.read } : {}),
      env,
    });
    const p = spawn(box.command, box.args, { env: box.env, stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(p);
    const timer = setTimeout(() => {
      timedOut = true;
      p.kill('SIGKILL');
    }, o.timeoutMs);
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
      running.delete(p);
      file.end(resolve);
    });
  });
  const t = parseTranscript(readFileSync(log, 'utf8'));
  // an agent that never ends has failed; a run stopped by the user says nothing
  if (timedOut) t.aborted = `timeout after ${Math.round(o.timeoutMs / 60_000)} min`;
  if (!t.seconds) t.seconds = (Date.now() - start) / 1000;
  return t;
}

/** A check that could not be made for a reason outside the run (a usage limit). */
export class NotCounted extends Error {}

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
  if (t.aborted) throw new NotCounted(`judge: ${t.aborted}`);
  const m = /\{[^{}]*"pass"[^{}]*\}/.exec(t.answer);
  if (!m) return { pass: false, why: `the judge did not answer: ${t.answer.slice(0, 120)}` };
  return JSON.parse(m[0]) as { pass: boolean; why: string };
}
