/**
 * Attribute-by-attribute comparison of two replicas (local applier result vs
 * what the backend stored), with the normalisations that are not semantic
 * differences: JSON null ≡ absent, float noise, set-valued attrs, server
 * timestamps, and theme `externalId`s Penpot generates itself.
 */
import type { ReplicaFile, TokensLibModel } from '../types.ts';

type Rec = Record<string, unknown>;

const SET_VALUED = new Set(['touched']);
const IGNORED = new Set(['modifiedAt']);

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
}

const FALSE_IS_ABSENT = new Set(['flipX', 'flipY']);

export function deepDiff(a: unknown, b: unknown, path: string, out: string[], key = ''): void {
  if (a === undefined) a = null;
  if (b === undefined) b = null;
  if (FALSE_IS_ABSENT.has(key)) {
    if (a === false) a = null;
    if (b === false) b = null;
  }
  if (a === b) return;
  if (typeof a === 'number' && typeof b === 'number') {
    if (!close(a, b)) out.push(`${path}: ${a} ≠ ${b}`);
    return;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    out.push(`${path}: ${short(a)} ≠ ${short(b)}`);
    return;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      out.push(`${path}: ${short(a)} ≠ ${short(b)}`);
      return;
    }
    if (SET_VALUED.has(key)) {
      const sa = [...a].map(String).sort();
      const sb = [...b].map(String).sort();
      if (sa.join('|') !== sb.join('|')) out.push(`${path}: ${short(sa)} ≠ ${short(sb)}`);
      return;
    }
    if (a.length !== b.length) {
      out.push(`${path}: length ${a.length} ≠ ${b.length} (${short(a)} vs ${short(b)})`);
      return;
    }
    a.forEach((x, i) => deepDiff(x, b[i], `${path}[${i}]`, out));
    return;
  }
  const ao = a as Rec;
  const bo = b as Rec;
  for (const k of new Set([...Object.keys(ao), ...Object.keys(bo)])) {
    if (IGNORED.has(k)) continue;
    deepDiff(ao[k], bo[k], `${path}.${k}`, out, k);
  }
}

function short(v: unknown): string {
  const s = JSON.stringify(v);
  return s && s.length > 120 ? `${s.slice(0, 119)}…` : String(s);
}

function normTokens(lib: TokensLibModel | null, ref: TokensLibModel | null): unknown {
  if (!lib) return null;
  return {
    sets: lib.sets.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description ?? '',
      tokens: s.tokens.map((t) => ({ ...t, description: t.description ?? '' })),
    })),
    themes: lib.themes.map((t) => {
      const other = ref?.themes.find((x) => x.id === t.id);
      const out: Rec = {
        id: t.id,
        name: t.name,
        group: t.group ?? '',
        description: t.description ?? '',
        isSource: t.isSource ?? false,
        sets: [...t.sets].sort(),
      };
      // Penpot invents an external id when none is given; compare only when both have one.
      if (t.externalId !== undefined && other?.externalId !== undefined)
        out['externalId'] = t.externalId;
      return out;
    }),
    activeThemes: [...lib.activeThemes].sort(),
  };
}

/** Differences between `local` and `server`, as readable lines. Empty = conformant. */
export function compareReplicas(local: ReplicaFile, server: ReplicaFile): string[] {
  const out: string[] = [];
  deepDiff(local.data.pages, server.data.pages, 'pages', out);
  const pageIds = new Set([
    ...Object.keys(local.data.pagesIndex),
    ...Object.keys(server.data.pagesIndex),
  ]);
  for (const pid of pageIds) {
    const lp = local.data.pagesIndex[pid] as unknown as Rec | undefined;
    const sp = server.data.pagesIndex[pid] as unknown as Rec | undefined;
    if (!lp || !sp) {
      out.push(`page ${pid}: ${lp ? 'only local' : 'only on server'}`);
      continue;
    }
    for (const k of new Set([...Object.keys(lp), ...Object.keys(sp)])) {
      if (k === 'objects') continue;
      deepDiff(lp[k], sp[k], `page ${pid}.${k}`, out, k);
    }
    const lo = lp['objects'] as Rec;
    const so = sp['objects'] as Rec;
    for (const id of new Set([...Object.keys(lo), ...Object.keys(so)])) {
      const name = String(
        (lo[id] as Rec | undefined)?.['name'] ?? (so[id] as Rec | undefined)?.['name'] ?? '',
      );
      if (!lo[id] || !so[id]) {
        out.push(`shape ${id} (${name}): ${lo[id] ? 'only local' : 'only on server'}`);
        continue;
      }
      deepDiff(lo[id], so[id], `shape ${name || id}`, out);
    }
  }
  for (const key of ['colors', 'typographies', 'components', 'media'] as const) {
    deepDiff(
      (local.data as unknown as Rec)[key] ?? {},
      (server.data as unknown as Rec)[key] ?? {},
      key,
      out,
    );
  }
  deepDiff(
    normTokens(local.tokens, server.tokens),
    normTokens(server.tokens, local.tokens),
    'tokens',
    out,
  );
  const ls = (local.data as unknown as Rec)['tokensStatus'] as Rec | undefined;
  const ss = (server.data as unknown as Rec)['tokensStatus'] as Rec | undefined;
  const st = (s: Rec | undefined) =>
    s && {
      activeThemeIds: [...((s['activeThemeIds'] as string[]) ?? [])].sort(),
      activeSetIds: [...((s['activeSetIds'] as string[]) ?? [])].sort(),
    };
  deepDiff(st(ls), st(ss), 'tokensStatus', out);
  return out;
}
