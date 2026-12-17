/**
 * `tokens sync <dtcg.json> --file <id>`: make a file's token library match a
 * DTCG / Tokens Studio document from a code repository, as granular
 * changes (`planTokens` `import-dtcg`: sets by name, tokens by name, themes
 * by group/name). Nothing is deleted unless `--prune`, which removes the
 * tokens (of synced sets) and the sets that the document does not have —
 * only sets under `--set-prefix` when one is given.
 */
import { readFileSync } from 'node:fs';
import {
  executeWrite,
  normalizeSetName,
  planTokens,
  readDtcg,
  type TokenHints,
  type TokenOp,
} from '@penpot-tools/penpot-edit';
import { reportWrite, summarize } from '../report.ts';
import { CliError, requireOpt, UsageError, type Context } from '../runtime.ts';

export const TOKENS_OPTIONS = {
  file: { type: 'string' },
  'set-prefix': { type: 'string' },
  'set-name': { type: 'string' },
  format: { type: 'string' },
  'dry-run': { type: 'boolean' },
  prune: { type: 'boolean' },
  activate: { type: 'boolean' },
  'no-activate': { type: 'boolean' },
} as const;

export interface TokensValues {
  file?: string;
  'set-prefix'?: string;
  'set-name'?: string;
  format?: string;
  'dry-run'?: boolean;
  prune?: boolean;
  activate?: boolean;
  'no-activate'?: boolean;
}

/**
 * The remedies `import-dtcg` warnings suggest, in the CLI's terms: it has
 * `--activate`, but no theme command (Penpot's Themes panel or the MCP's
 * `tokens` tool edit themes).
 */
export const CLI_TOKEN_HINTS: TokenHints = {
  activate: '--activate',
  addToTheme:
    "in Penpot's Themes panel, or the MCP tokens tool's update-theme {theme, addSets}; the CLI has no theme command",
  activateTheme: "Penpot's Themes panel, or the MCP tokens tool's activate-theme",
  editSource: (id) =>
    `sync them into that file instead (--file ${id}), or make this file use its own tokens again in Penpot's Libraries dialog (or the MCP tokens tool's set-source {library: null}); the CLI has no source command`,
};

type Rec = Record<string, unknown>;
const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);

export function joinPrefix(prefix: string, name: string): string {
  const p = prefix.replace(/\/+$/, '');
  return p ? `${p}/${name}` : name;
}

/** Same rule as `readDtcg`: multi-set when the document has `$themes` or `$metadata`. */
export function isMultiSet(json: unknown, format: string): boolean {
  if (format === 'multi') return true;
  if (format === 'single') return false;
  return isObj(json) && ('$themes' in json || '$metadata' in json);
}

/** Rename every set of a multi-set document (keys, theme selections, metadata order / active sets). */
export function prefixMultiSet(json: Rec, prefix: string): Rec {
  const out: Rec = {};
  for (const [k, v] of Object.entries(json)) {
    if (k.startsWith('$')) continue;
    out[joinPrefix(prefix, k)] = v;
  }
  if (Array.isArray(json['$themes'])) {
    out['$themes'] = (json['$themes'] as unknown[]).map((t) => {
      if (!isObj(t) || !isObj(t['selectedTokenSets'])) return t;
      const sel: Rec = {};
      for (const [k, v] of Object.entries(t['selectedTokenSets'])) sel[joinPrefix(prefix, k)] = v;
      return { ...t, selectedTokenSets: sel };
    });
  }
  if (isObj(json['$metadata'])) {
    const m: Rec = { ...json['$metadata'] };
    for (const key of ['tokenSetOrder', 'activeSets']) {
      if (Array.isArray(m[key]))
        m[key] = (m[key] as unknown[]).map((n) =>
          typeof n === 'string' ? joinPrefix(prefix, n) : n,
        );
    }
    out['$metadata'] = m;
  }
  for (const [k, v] of Object.entries(json)) if (k.startsWith('$') && !(k in out)) out[k] = v;
  return out;
}

export async function tokensSync(
  ctx: Context,
  positionals: string[],
  v: TokensValues,
): Promise<number> {
  const src = positionals[0];
  if (!src) throw new UsageError('tokens sync: missing <dtcg.json>');
  if (v.activate && v['no-activate'])
    throw new UsageError('tokens sync: --activate and --no-activate cannot be used together');
  const fileId = requireOpt(v.file, '--file <fileId>');
  const format = v.format ?? 'auto';
  if (!['auto', 'single', 'multi'].includes(format))
    throw new UsageError('--format must be auto, single or multi');

  let json: unknown;
  try {
    json = JSON.parse(readFileSync(ctx.path(src), 'utf8'));
  } catch (err) {
    throw new CliError(`cannot read ${src}: ${(err as Error).message}`);
  }
  const prefix = v['set-prefix'];
  let setName = v['set-name'];
  if (prefix) {
    if (isMultiSet(json, format)) json = prefixMultiSet(json as Rec, prefix);
    else setName = joinPrefix(prefix, setName ?? 'Global');
  }
  const readOpts = {
    format: format as 'auto' | 'single' | 'multi',
    ...(setName ? { setName } : {}),
  };
  const doc = readDtcg(json, readOpts);

  const before = await ctx.file(fileId);
  const ops: TokenOp[] = [
    {
      op: 'import-dtcg',
      json,
      ...readOpts,
      ...(v['no-activate'] ? { activate: false } : v.activate ? { activate: true } : {}),
    },
  ];
  const pruned: string[] = [];
  if (v.prune) {
    const scope = prefix ? `${normalizeSetName(prefix)}/` : null;
    for (const set of before.tokens?.sets ?? []) {
      if (scope && !set.name.startsWith(scope)) continue;
      const srcSet = doc.sets.find((s) => normalizeSetName(s.name) === set.name);
      if (!srcSet) {
        ops.push({ op: 'delete-set', set: set.id });
        pruned.push(`set ${set.name}`);
        continue;
      }
      const names = new Set(srcSet.tokens.map((t) => t.name));
      for (const t of set.tokens) {
        if (names.has(t.name)) continue;
        ops.push({ op: 'delete-token', set: set.id, name: t.name });
        pruned.push(`token ${t.name} (set ${set.name})`);
      }
    }
  }

  const plan = planTokens(before, ops, { hints: CLI_TOKEN_HINTS });
  // `import-dtcg` adds a one-line summary; the report already says what changed.
  plan.warnings = plan.warnings.filter((w) => !/^imported \d+ set\(s\)/.test(w));
  const res = await executeWrite({
    client: ctx.client,
    store: ctx.store,
    fileId: before.id,
    plan,
    dryRun: !!v['dry-run'],
    journal: ctx.journal,
    ...(ctx.rt.lock ? { lock: ctx.rt.lock } : {}),
    layout: ctx.layout,
    label: `cli tokens sync ${src}`,
  });
  const summary = summarize('tokens sync', before, res);
  const tokenCount = doc.sets.reduce((n, s) => n + s.tokens.length, 0);
  summary['source'] = { sets: doc.sets.length, tokens: tokenCount, themes: doc.themes.length };
  if (v.prune) summary['pruned'] = pruned;
  return reportWrite(ctx, summary, [
    `source: ${doc.sets.length} set(s), ${tokenCount} token(s), ${doc.themes.length} theme(s)`,
  ]);
}
