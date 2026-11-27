/**
 * Compact view of a file's token library, colours and typographies: what
 * the write tools can reference by name.
 */
import { effectiveStatus, resolveTokens, type ReplicaFile } from '@penpot-tools/penpot-edit';

const MAX_TOKENS = 300;

function short(v: unknown): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 80 ? `${s.slice(0, 77)}…` : s;
}

export function librarySummary(file: ReplicaFile): string {
  const lines: string[] = [];
  const lib = file.tokens;
  if (lib && (lib.sets.length || lib.themes.length)) {
    const status = effectiveStatus(file);
    const activeSets = new Set(status.activeSetIds);
    const activeThemes = new Set(status.activeThemeIds);
    let resolved: Map<string, { resolved?: unknown; errors?: unknown[] }> = new Map();
    try {
      resolved = resolveTokens(file, { scope: 'all' }) as never;
    } catch {
      /* values shown unresolved */
    }
    const themes = lib.themes.filter((t) => t.name !== '__PENPOT__HIDDEN__TOKEN__THEME__');
    if (themes.length) {
      lines.push(
        `themes: ${themes.map((t) => `${t.group ? `${t.group}/` : ''}${t.name}${activeThemes.has(t.id) ? ' (active)' : ''} [${t.sets.join(', ')}]`).join('; ')}`,
      );
    }
    let n = 0;
    for (const set of lib.sets) {
      lines.push(
        `set "${set.name}"${activeSets.has(set.id) ? ' (active)' : ''}: ${set.tokens.length} token(s)`,
      );
      for (const t of set.tokens) {
        if (n++ >= MAX_TOKENS) break;
        const r = resolved.get(t.name);
        const value = short(t.value);
        const res =
          r && r.resolved !== undefined && short(r.resolved) !== value
            ? ` = ${short(r.resolved)}`
            : '';
        const err = r?.errors?.length ? ` (error: ${short(r.errors[0])})` : '';
        lines.push(`  ${t.name} ${t.type} ${value}${res}${err}`);
      }
    }
    if (n > MAX_TOKENS) lines.push(`  … ${n - MAX_TOKENS} more tokens`);
  } else {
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
            `${c['path'] ? `${c['path']} / ` : ''}${c['name']} ${c['color'] ?? (c['gradient'] ? 'gradient' : '')}${c['opacity'] !== undefined && c['opacity'] !== 1 ? `@${c['opacity']}` : ''}`,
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
