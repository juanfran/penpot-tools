/**
 * Compact view of a file's token library, colours and typographies: what
 * the write tools can reference by name, and each token's CSS variable.
 */
import { trimFloatNoise } from '@penpot-tools/converter';
import { cssVarIdent } from '@penpot-tools/converter/tokens';
import {
  effectiveStatus,
  effectiveTokensLib,
  resolveTokens,
  tokenSourceLabel,
  tokenSourceProblem,
  tokensSourceId,
  type ReplicaFile,
} from '@penpot-tools/penpot-edit';

const MAX_TOKENS = 300;
const HIDDEN_THEME = '__PENPOT__HIDDEN__TOKEN__THEME__';

type Resolved = Map<
  string,
  { resolved?: unknown; errors?: unknown[]; setId?: string; setName?: string }
>;

function short(v: unknown): string {
  const s = trimFloatNoise(typeof v === 'string' ? v : JSON.stringify(v));
  return s.length > 80 ? `${s.slice(0, 77)}…` : s;
}

/**
 * Tokens applied on a page, one line per token and value:
 * `space.m 16px — p2 ×6, p4 ×6` (attribute × layers using it).
 */
export function tokenUsageLines(
  usages: ReadonlyArray<{ name: string; attribute: string; value: string; usageCount: number }>,
): string[] {
  const by = new Map<string, { name: string; value: string; uses: string[] }>();
  for (const u of usages) {
    const k = `${u.name}\n${u.value}`;
    const e = by.get(k) ?? { name: u.name, value: u.value, uses: [] };
    e.uses.push(`${u.attribute} ×${u.usageCount}`);
    by.set(k, e);
  }
  return [...by.values()].map(
    (e) => `${e.name}${e.value ? ` ${e.value}` : ''} — ${e.uses.join(', ')}`,
  );
}

export function librarySummary(file: ReplicaFile): string {
  const lines: string[] = [];
  const lib = effectiveTokensLib(file);
  const sourceId = tokensSourceId(file);
  if (sourceId) {
    const problem = tokenSourceProblem(file);
    lines.push(
      `tokens source: ${tokenSourceLabel(file)} (its tokens are edited there; this file switches its active themes / sets${problem ? `; ${problem}: tokens unknown` : ''})`,
    );
  }
  if (lib && (lib.sets.length || lib.themes.length)) {
    const status = effectiveStatus(file);
    const activeSets = new Set(status.activeSetIds);
    const activeThemes = new Set(status.activeThemeIds);
    const themes = lib.themes.filter((t) => t.name !== HIDDEN_THEME);
    const themeName = (t: (typeof themes)[number]) => `${t.group ? `${t.group}/` : ''}${t.name}`;
    // Values are resolved the way Penpot applies a token: through the active
    // sets, later sets winning. Say which ones those are first.
    const activeThemeNames = themes.filter((t) => activeThemes.has(t.id)).map(themeName);
    const activeSetNames = lib.sets.filter((s) => activeSets.has(s.id)).map((s) => s.name);
    lines.push(
      `active: theme ${activeThemeNames.length ? activeThemeNames.join(', ') : '(none)'} · sets ${
        activeSetNames.length ? activeSetNames.join(', ') : '(none)'
      }${activeSetNames.length > 1 ? ' (later sets win)' : ''}`,
    );
    if (themes.length) {
      lines.push(
        `themes: ${themes.map((t) => `${themeName(t)}${activeThemes.has(t.id) ? ' (active)' : ''} [${t.sets.join(', ')}]`).join('; ')}`,
      );
    }
    const safeResolve = (opts: Parameters<typeof resolveTokens>[1]): Resolved => {
      try {
        return resolveTokens(file, opts) as Resolved;
      } catch {
        return new Map(); // values shown unresolved
      }
    };
    // What applying a token resolves to now.
    const applied = safeResolve({});
    let n = 0;
    for (const set of lib.sets) {
      const active = activeSets.has(set.id);
      lines.push(
        `set "${set.name}" (${active ? 'active' : 'inactive'}): ${set.tokens.length} token(s)`,
      );
      // This set's own values, with references resolved through the active
      // sets (an inactive set as if it were switched on, winning).
      const own = safeResolve({ forceSetId: set.id, editSetId: set.id });
      for (const t of set.tokens) {
        if (n++ >= MAX_TOKENS) break;
        const r = own.get(t.name);
        const value = short(t.value);
        const res =
          r && r.resolved !== undefined && short(r.resolved).toLowerCase() !== value.toLowerCase()
            ? ` = ${short(r.resolved)}`
            : '';
        const err = r?.errors?.length ? ` (error: ${short(r.errors[0])})` : '';
        const win = applied.get(t.name);
        const note =
          active && win?.setId && win.setId !== set.id
            ? ` (overridden by set "${win.setName}"${win.resolved !== undefined ? ` → ${short(win.resolved)}` : ''})`
            : '';
        // the CSS variable markup uses for it (color.black → var(--color-black))
        const css = `var(--${cssVarIdent(t.name)})`;
        lines.push(`  ${t.name} ${css} ${t.type} ${value}${res}${err}${note}`);
      }
    }
    if (n > MAX_TOKENS) lines.push(`  … ${n - MAX_TOKENS} more tokens`);
  } else if (!sourceId) {
    lines.push('no token sets (create them with the tokens tool)');
  }
  const colors = Object.values(
    (file.data as { colors?: Record<string, Record<string, unknown>> }).colors ?? {},
  );
  if (colors.length) {
    lines.push(
      `library colours (${colors.length}): ${colors
        .slice(0, 100)
        .map(
          (c) =>
            `${c['path'] ? `${c['path']} / ` : ''}${c['name']} ${c['color'] ?? (c['gradient'] ? 'gradient' : '')}${c['opacity'] !== undefined && c['opacity'] !== 1 ? `@${Math.round(Number(c['opacity']) * 1e4) / 1e4}` : ''}`,
        )
        .join('; ')}`,
    );
  }
  const typos = Object.values(
    (file.data as { typographies?: Record<string, Record<string, unknown>> }).typographies ?? {},
  );
  if (typos.length) {
    lines.push(
      `library typographies (${typos.length}): ${typos
        .slice(0, 100)
        .map(
          (t) =>
            `${t['path'] ? `${t['path']} / ` : ''}${t['name']} (${t['fontFamily']} ${t['fontWeight']} ${t['fontSize']}px)`,
        )
        .join('; ')}`,
    );
  }
  return lines.join('\n');
}
