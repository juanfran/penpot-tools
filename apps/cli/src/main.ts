/**
 * `penpot-tools` command line: the write engine for CI and scripts, with the
 * same safety as the MCP (every write goes through `executeWrite`: per-file
 * queue + lockfile, preconditions, simulation, validation, journal for
 * undo). `main(argv, runtime)` returns the exit code:
 *
 *   0  ok (written, up to date, dry run, lint below `--fail-on`)
 *   1  refused / rejected write, lint failure, any other error
 *   2  bad invocation
 */
import { parseArgs } from 'node:util';
import { iconsSync, ICONS_OPTIONS } from './commands/icons.ts';
import { lint, LINT_OPTIONS } from './commands/lint.ts';
import { markupApply, markupGet, MARKUP_OPTIONS } from './commands/markup.ts';
import { render, RENDER_OPTIONS } from './commands/render.ts';
import { tokensSync, TOKENS_OPTIONS } from './commands/tokens.ts';
import { undo, UNDO_OPTIONS } from './commands/undo.ts';
import {
  CliError,
  Context,
  GLOBAL_OPTIONS,
  UsageError,
  type GlobalOptions,
  type Runtime,
} from './runtime.ts';

type Options = Record<string, { type: 'string' | 'boolean'; short?: string; multiple?: boolean }>;
type Handler = (ctx: Context, positionals: string[], values: never) => Promise<number>;

interface Command {
  path: string[];
  usage: string;
  options: Options;
  run: Handler;
}

const COMMANDS: Command[] = [
  {
    path: ['tokens', 'sync'],
    usage:
      'tokens sync <dtcg.json> --file <fileId> [--set-prefix <p>] [--set-name <n>] [--format auto|single|multi] [--activate | --no-activate] [--prune] [--dry-run]',
    options: TOKENS_OPTIONS,
    run: tokensSync as Handler,
  },
  {
    path: ['icons', 'sync'],
    usage:
      'icons sync <dir-of-svgs> --file <fileId> --page <name> [--path Icons] [--size <px>] [--color <css>] [--columns 10] [--prune] [--dry-run]',
    options: ICONS_OPTIONS,
    run: iconsSync as Handler,
  },
  {
    path: ['markup', 'apply'],
    usage:
      'markup apply <file.html|-> --file <fileId> --page <pageId|name> [--target <shapeId>] [--mode patch|import] [--name <n>] [--prune] [--dry-run]',
    options: MARKUP_OPTIONS,
    run: markupApply as Handler,
  },
  {
    path: ['markup', 'get'],
    usage: 'markup get --file <fileId> --shape <shapeId> [--page <pageId|name>]   (> file.html)',
    options: MARKUP_OPTIONS,
    run: markupGet as Handler,
  },
  {
    path: ['lint'],
    usage:
      'lint --file <fileId> [--page <pageId|name>] [--shape <id>]… [--checks a,b] [--format text|json] [--fail-on error|warning|info|none] [--measure]',
    options: LINT_OPTIONS,
    run: lint as Handler,
  },
  {
    path: ['undo'],
    usage: 'undo <writeId> [--file <fileId>] [--dry-run]',
    options: UNDO_OPTIONS,
    run: undo as Handler,
  },
  {
    path: ['render'],
    usage:
      'render --file <fileId> --page <pageId|name> [--shape <shapeId>] -o <out.png> [--scale 1]',
    options: RENDER_OPTIONS,
    run: render as Handler,
  },
];

export const HELP = `penpot-tools — Penpot write engine for CI and scripts

Usage:
${COMMANDS.map((c) => `  penpot-tools ${c.usage}`).join('\n')}

Global options:
  --base-url <url>      Penpot instance (env PENPOT_BASE_URL, default https://design.penpot.app)
  --token-file <path>   file holding the access token (default: env PENPOT_TOKEN)
  --journal-dir <dir>   undo journal (env PENPOT_TOOLS_JOURNAL_DIR, default ~/.config/penpot-tools/journal)
  --json                machine-readable output
  -h, --help

Exit codes: 0 ok, 1 refused/rejected write or lint failure or error, 2 usage error.
`;

export async function main(argv: string[], rt: Runtime): Promise<number> {
  const words = argv.filter((a) => !a.startsWith('-'));
  const cmd = COMMANDS.find((c) => c.path.every((p, i) => words[i] === p));
  if (!cmd) {
    if (!argv.length || argv.includes('--help') || argv.includes('-h') || argv[0] === 'help') {
      rt.io.out(HELP);
      return argv.length ? 0 : 2;
    }
    rt.io.err(`unknown command: ${words.slice(0, 2).join(' ') || argv.join(' ')}\n\n${HELP}`);
    return 2;
  }
  // Drop the command words (first occurrences) and parse the rest.
  const rest = [...argv];
  for (const p of cmd.path) rest.splice(rest.indexOf(p), 1);
  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      options: { ...GLOBAL_OPTIONS, ...cmd.options } as never,
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    rt.io.err(`${(err as Error).message}\nusage: penpot-tools ${cmd.usage}\n`);
    return 2;
  }
  const values = parsed.values as Record<string, unknown>;
  if (values['help']) {
    rt.io.out(`usage: penpot-tools ${cmd.usage}\n`);
    return 0;
  }
  const ctx = new Context(rt, values as GlobalOptions);
  try {
    return await cmd.run(ctx, parsed.positionals, values as never);
  } catch (err) {
    if (err instanceof UsageError) {
      ctx.err(`${err.message}\nusage: penpot-tools ${cmd.usage}\n`);
      return 2;
    }
    const msg = err instanceof Error ? err.message : String(err);
    const name = err instanceof CliError ? '' : `${(err as Error)?.name ?? 'Error'}: `;
    if (ctx.json)
      ctx.out(
        `${JSON.stringify({ command: cmd.path.join(' '), status: 'error', error: `${name}${msg}` }, null, 2)}\n`,
      );
    else ctx.err(`penpot-tools ${cmd.path.join(' ')}: ${name}${msg}\n`);
    return err instanceof CliError ? err.exitCode : 1;
  }
}
