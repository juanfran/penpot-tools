/**
 * What a write did to the token library, in lines a caller can read: sets,
 * tokens and themes added, removed or changed, and the active themes / sets
 * before → after. Compares two replicas (before and after the write, or the
 * dry run's preview), so it reads the same for a token write and for its
 * undo, whose changes are not layers (the layer diff shows nothing).
 */
import { isHiddenTheme } from '../apply/tokens.ts';
import type { ReplicaFile, TokenModel } from '../types.ts';
import { effectiveStatus, themePathOf } from './status.ts';

/** Items named per line at most. */
const NAMES = 6;

const list = (xs: readonly string[]) =>
  xs
    .slice(0, NAMES)
    .map((x) => `"${x}"`)
    .join(', ') + (xs.length > NAMES ? ` and ${xs.length - NAMES} more` : '');

const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

export function tokenLibraryDiff(pre: ReplicaFile, post: ReplicaFile): string[] {
  const a = pre.tokens ?? { sets: [], themes: [], activeThemes: [] };
  const b = post.tokens ?? { sets: [], themes: [], activeThemes: [] };
  const out: string[] = [];
  const setsA = new Map(a.sets.map((s) => [s.id, s]));
  const setsB = new Map(b.sets.map((s) => [s.id, s]));
  const added = b.sets.filter((s) => !setsA.has(s.id));
  const removed = a.sets.filter((s) => !setsB.has(s.id));
  const n = (xs: readonly { tokens: TokenModel[] }[]) =>
    xs.reduce((k, s) => k + s.tokens.length, 0);
  if (added.length)
    out.push(
      `+ set${added.length > 1 ? 's' : ''} ${list(added.map((s) => s.name))} (${n(added)} token${n(added) === 1 ? '' : 's'})`,
    );
  if (removed.length)
    out.push(
      `- set${removed.length > 1 ? 's' : ''} ${list(removed.map((s) => s.name))} (${n(removed)} token${n(removed) === 1 ? '' : 's'}: ${list(removed.flatMap((s) => s.tokens.map((t) => t.name)))})`,
    );
  for (const s of b.sets) {
    const was = setsA.get(s.id);
    if (!was) continue;
    if (was.name !== s.name) out.push(`~ set "${was.name}" → "${s.name}"`);
    const tokA = new Map(was.tokens.map((t) => [t.id, t]));
    const tokB = new Map(s.tokens.map((t) => [t.id, t]));
    const plus = s.tokens.filter((t) => !tokA.has(t.id)).map((t) => t.name);
    const minus = was.tokens.filter((t) => !tokB.has(t.id)).map((t) => t.name);
    const changed = s.tokens.flatMap((t) => {
      const o = tokA.get(t.id);
      if (!o) return [];
      const parts: string[] = [];
      if (o.name !== t.name) parts.push(`"${o.name}" → "${t.name}"`);
      if (JSON.stringify(o.value) !== JSON.stringify(t.value))
        parts.push(`"${t.name}" ${show(o.value)} → ${show(t.value)}`);
      else if (o.type !== t.type || (o.description ?? '') !== (t.description ?? ''))
        parts.push(`"${t.name}"`);
      return parts;
    });
    if (plus.length) out.push(`+ in set "${s.name}": ${list(plus)}`);
    if (minus.length) out.push(`- in set "${s.name}": ${list(minus)}`);
    if (changed.length)
      out.push(
        `~ in set "${s.name}": ${changed.slice(0, NAMES).join(', ')}${changed.length > NAMES ? ` and ${changed.length - NAMES} more` : ''}`,
      );
  }
  // the hidden theme Penpot keeps for set toggles is bookkeeping
  const themesA = a.themes.filter((t) => !isHiddenTheme(t));
  const themesB = b.themes.filter((t) => !isHiddenTheme(t));
  const thA = new Map(themesA.map((t) => [t.id, t]));
  const thB = new Map(themesB.map((t) => [t.id, t]));
  const thPlus = themesB.filter((t) => !thA.has(t.id)).map(themePathOf);
  const thMinus = themesA.filter((t) => !thB.has(t.id)).map(themePathOf);
  const thChanged = themesB.filter((t) => {
    const o = thA.get(t.id);
    return o && JSON.stringify({ ...o, id: 0 }) !== JSON.stringify({ ...t, id: 0 });
  });
  if (thPlus.length) out.push(`+ theme${thPlus.length > 1 ? 's' : ''} ${list(thPlus)}`);
  if (thMinus.length) out.push(`- theme${thMinus.length > 1 ? 's' : ''} ${list(thMinus)}`);
  for (const t of thChanged) {
    const o = thA.get(t.id)!;
    out.push(
      themePathOf(o) !== themePathOf(t)
        ? `~ theme "${themePathOf(o)}" → "${themePathOf(t)}"`
        : `~ theme "${themePathOf(t)}"`,
    );
  }
  // order of sets (move-set) without other change: one line
  const order = (f: typeof a) => f.sets.map((s) => s.id).join('|');
  if (!added.length && !removed.length && order(a) !== order(b)) out.push('~ set order');
  const sa = effectiveStatus(pre);
  const sb = effectiveStatus(post);
  const themeNames = (ids: readonly string[], lib: typeof a) =>
    ids.map((id) => {
      const t = lib.themes.find((x) => x.id === id);
      return t ? themePathOf(t) : id;
    });
  const setNames = (ids: readonly string[], lib: typeof a) =>
    ids.map((id) => lib.sets.find((x) => x.id === id)?.name ?? id);
  const fmt = (xs: readonly string[]) => (xs.length ? xs.join(', ') : 'none');
  const ta = themeNames(sa.activeThemeIds, a);
  const tb = themeNames(sb.activeThemeIds, b);
  const xa = setNames(sa.activeSetIds, a);
  const xb = setNames(sb.activeSetIds, b);
  if ([...ta].sort().join('|') !== [...tb].sort().join('|'))
    out.push(`~ active themes: ${fmt(ta)} → ${fmt(tb)}`);
  if ([...xa].sort().join('|') !== [...xb].sort().join('|'))
    out.push(`~ active sets: ${fmt(xa)} → ${fmt(xb)}`);
  return out;
}
