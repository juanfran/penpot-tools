/**
 * Human / JSON report of a write: status, what changed (layers from the
 * plan's diff, tokens / sets / themes / components from the changes) and
 * every warning. Refused and rejected writes exit with 1.
 */
import {
  isHiddenTheme,
  type Change,
  type ReplicaFile,
  type WriteResult,
} from '@penpot-tools/penpot-edit';
import type { Context } from './runtime.ts';

type Rec = Record<string, unknown>;

export interface ChangeLine {
  kind: 'created' | 'modified' | 'deleted' | 'moved';
  what: string;
  name: string;
  detail?: string;
}

/** Library entries (tokens, sets, themes, components, colours…) a change list touches. */
export function libraryLines(file: ReplicaFile, changes: readonly Change[]): ChangeLine[] {
  const out = new Map<string, ChangeLine>();
  const sets = file.tokens?.sets ?? [];
  // Sets created by these changes, for the token lines.
  const setNames = new Map<string, string>(sets.map((s) => [s.id, s.name]));
  for (const c of changes as unknown as Rec[]) {
    const attrs = c['attrs'] as Rec | null | undefined;
    if (c['type'] === 'set-token-set' && attrs?.['name'])
      setNames.set(String(c['id']), String(attrs['name']));
  }
  const tokenById = new Map<string, { name: string; set: string }>();
  for (const s of sets)
    for (const t of s.tokens) tokenById.set(t.id, { name: t.name, set: s.name });
  const components = ((file.data as unknown as Rec)['components'] ?? {}) as Record<string, Rec>;
  const put = (key: string, l: ChangeLine) => {
    const prev = out.get(key);
    if (prev?.kind === 'created' && l.kind !== 'deleted') return;
    out.set(key, l);
  };
  for (const c of changes as unknown as Rec[]) {
    const attrs = c['attrs'] as Rec | null | undefined;
    switch (c['type']) {
      case 'set-token': {
        const old = tokenById.get(String(c['tokenId']));
        const name = String(attrs?.['name'] ?? old?.name ?? c['tokenId']);
        const set = setNames.get(String(c['setId']));
        const kind = attrs === null ? 'deleted' : old ? 'modified' : 'created';
        put(`token:${c['setId']}:${c['tokenId']}`, {
          kind,
          what: 'token',
          name,
          ...(set ? { detail: `set ${set}` } : {}),
        });
        break;
      }
      case 'set-token-set': {
        const old = sets.find((s) => s.id === c['id']);
        const name = String(attrs?.['name'] ?? old?.name ?? c['id']);
        put(`set:${c['id']}`, {
          kind: attrs === null ? 'deleted' : old ? 'modified' : 'created',
          what: 'token set',
          name,
        });
        break;
      }
      case 'set-token-theme': {
        const old = file.tokens?.themes.find((t) => t.id === c['id']);
        if (attrs && isHiddenTheme(attrs as never)) break;
        const group = String(attrs?.['group'] ?? old?.group ?? '');
        const name = String(attrs?.['name'] ?? old?.name ?? c['id']);
        put(`theme:${c['id']}`, {
          kind: attrs === null ? 'deleted' : old ? 'modified' : 'created',
          what: 'theme',
          name: group ? `${group}/${name}` : name,
        });
        break;
      }
      case 'set-tokens-status':
        put('status', { kind: 'modified', what: 'active themes/sets', name: '' });
        break;
      case 'move-token-set':
        put(`move:${String(c['fromPath'])}`, {
          kind: 'moved',
          what: 'token set',
          name: ((c['toPath'] as string[] | undefined) ?? []).join('/'),
        });
        break;
      case 'add-component':
        put(`component:${c['id']}`, {
          kind: 'created',
          what: 'component',
          name: [c['path'], c['name']].filter(Boolean).join(' / '),
        });
        break;
      case 'mod-component': {
        const old = components[String(c['id'])];
        put(`component:${c['id']}`, {
          kind: 'modified',
          what: 'component',
          name: String(c['name'] ?? old?.['name'] ?? c['id']),
        });
        break;
      }
      case 'del-component': {
        const old = components[String(c['id'])];
        put(`component:${c['id']}`, {
          kind: 'deleted',
          what: 'component',
          name: [old?.['path'], old?.['name']].filter(Boolean).join(' / ') || String(c['id']),
        });
        break;
      }
      case 'add-page':
        put(`page:${c['id']}`, {
          kind: 'created',
          what: 'page',
          name: String(c['name'] ?? (c['page'] as Rec)?.['name'] ?? ''),
        });
        break;
      case 'del-page':
        put(`page:${c['id']}`, { kind: 'deleted', what: 'page', name: String(c['id']) });
        break;
    }
  }
  return [...out.values()];
}

const SIGN = { created: '+', modified: '~', deleted: '-', moved: '>' } as const;

export interface WriteSummary {
  command: string;
  status: WriteResult['status'];
  writeId: string | null;
  fileId: string;
  revn: number;
  dryRun: boolean;
  changes: number;
  library: ChangeLine[];
  layers: WriteResult['plan']['diff'];
  warnings: string[];
  failedPreconditions: Array<{ shapeId: string; reason: string }>;
  rejected?: unknown;
  [extra: string]: unknown;
}

export function summarize(command: string, before: ReplicaFile, res: WriteResult): WriteSummary {
  const warnings = [...new Set([...res.plan.warnings, ...(res.warnings ?? [])])];
  return {
    command,
    status: res.status ?? (res.dryRun ? 'dry-run' : 'written'),
    writeId: res.status === 'written' ? res.writeId : null,
    fileId: res.fileId,
    revn: res.revn,
    dryRun: res.dryRun,
    changes: res.plan.changes.length,
    library: libraryLines(before, res.plan.changes),
    layers: res.plan.diff,
    warnings,
    failedPreconditions: res.failedPreconditions.map((f) => ({
      shapeId: f.shapeId,
      reason: f.reason,
    })),
    ...(res.rejected !== undefined ? { rejected: res.rejected } : {}),
  };
}

type DiffLine = WriteSummary['layers'][number];

/**
 * Created / deleted layers inside a created / deleted parent folded under it
 * (`- layer Board (+56 inside)`), as the MCP prints them; JSON keeps all.
 */
export function foldSubtrees(layers: readonly DiffLine[]): Array<DiffLine & { inside?: number }> {
  const tops: Array<DiffLine & { inside?: number }> = [];
  const out: Array<DiffLine & { inside?: number }> = [];
  const byLen = [...layers]
    .map((d, i) => ({ d, i }))
    .sort((a, b) => a.d.path.length - b.d.path.length);
  const kept = new Map<number, DiffLine & { inside?: number }>();
  for (const { d, i } of byLen) {
    const life = d.kind === 'created' || d.kind === 'deleted';
    const parent = life
      ? tops.find((t) => t.kind === d.kind && t.path && d.path.startsWith(`${t.path} / `))
      : undefined;
    if (parent) {
      parent.inside = (parent.inside ?? 0) + 1;
      continue;
    }
    const e = { ...d };
    if (life) tops.push(e);
    kept.set(i, e);
  }
  for (let i = 0; i < layers.length; i++) if (kept.has(i)) out.push(kept.get(i)!);
  return out;
}

/** Print a write result; returns the exit code (1 for refused / rejected). */
export function reportWrite(
  ctx: Context,
  summary: WriteSummary,
  extraLines: string[] = [],
): number {
  const failed = summary.status === 'refused' || summary.status === 'rejected';
  if (ctx.json) {
    ctx.emitJson(summary);
    return failed ? 1 : 0;
  }
  const head =
    summary.status === 'written'
      ? `${summary.command}: written ${summary.changes} change(s), revn ${summary.revn}, writeId ${summary.writeId}`
      : summary.status === 'dry-run'
        ? `${summary.command}: dry run, ${summary.changes} change(s) would be written (nothing sent)`
        : summary.status === 'noop'
          ? `${summary.command}: up to date, nothing to write`
          : `${summary.command}: ${summary.status?.toUpperCase()} (nothing written)`;
  const lines = [head, ...extraLines.map((l) => `  ${l}`)];
  for (const l of summary.library)
    lines.push(
      `  ${SIGN[l.kind]} ${l.what}${l.name ? ` ${l.name}` : ''}${l.detail ? ` (${l.detail})` : ''}`,
    );
  const layers = foldSubtrees(summary.layers);
  for (const d of layers.slice(0, 50))
    lines.push(
      `  ${SIGN[d.kind]} layer ${d.path || d.name}${d.inside ? ` (+${d.inside} inside)` : ''}${d.attrs?.length ? ` [${d.attrs.join(', ')}]` : ''}`,
    );
  if (layers.length > 50) lines.push(`  … ${layers.length - 50} more layer(s)`);
  for (const f of summary.failedPreconditions) lines.push(`  ! precondition: ${f.reason}`);
  if (summary.rejected !== undefined)
    lines.push(`  ! rejected by Penpot: ${JSON.stringify(summary.rejected)}`);
  if (summary.warnings.length) {
    lines.push('warnings:');
    for (const w of summary.warnings) lines.push(`  - ${w}`);
  }
  ctx.say(lines.join('\n'));
  return failed ? 1 : 0;
}
