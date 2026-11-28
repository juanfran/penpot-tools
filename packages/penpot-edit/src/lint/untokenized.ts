/**
 * `untokenized-value`: only when the file has tokens. Flags fills, strokes,
 * radius, layout gap / padding and text typography / colour that are set by
 * value instead of through an applied token. When a token of the right type
 * resolves to exactly that value, it is the `fix` and the issue is a
 * `warning`; otherwise it is an `info` (no token to use yet).
 *
 * Not flagged: zero radius / gaps, fully transparent fills, values bound to
 * a library colour or typography, shapes inside component copies (their
 * values come from the main), hidden layers.
 *
 * Themes: a token that matches under the active theme may hold another
 * value under the other themes of its group (`color.surface` is the dark
 * ink in Dark and white in Light). The `fix` is only a token that matches
 * under every theme switch; a match in the active theme only is reported
 * without `fix`, naming the themes where it differs.
 */
import { parseTokenColor } from '../tokens/color.ts';
import {
  baseFontSizeOf,
  resolveTokenList,
  type InputToken,
  type ResolvedToken,
  type ResolvedTypography,
} from '../tokens/resolve.ts';
import { activateTheme, activeSets, effectiveStatus } from '../tokens/status.ts';
import { isHiddenTheme } from '../apply/tokens.ts';
import type { TokenSetModel } from '../types.ts';
import { hasLayout, type LintContext, type Rec } from './context.ts';
import { textLeaves } from './text.ts';

type Index = Map<string, string[]>;

type Kind =
  | 'color'
  | 'radius'
  | 'spacing'
  | 'strokeWidth'
  | 'fontSize'
  | 'fontFamily'
  | 'fontWeight'
  | 'typography';

/** value key → token names, per kind. */
type TokenIndex = Record<Kind, Index>;
/** token name → { key, shown value }, per kind. */
type NameIndex = Record<Kind, Map<string, { key: string; show: string }>>;

interface ThemeIndex {
  /** `Mode/Light`, or the active themes / sets for the current one. */
  label: string;
  byKey: TokenIndex;
  byName: NameIndex;
}

/** The active resolution first, then one per theme the user could switch to. */
export interface TokenIndexes {
  current: ThemeIndex;
  others: ThemeIndex[];
}

const num = (n: number) => String(Math.round(n * 1000) / 1000);
const colorKey = (hex: string, opacity: number) =>
  `${hex.toLowerCase()}|${Math.round(opacity * 1000) / 1000}`;
const familyKey = (f: string) =>
  f
    .replace(/^['"]|['"]$/g, '')
    .trim()
    .toLowerCase();
const weightKey = (w: unknown) => String(parseInt(String(w), 10));
const typoKey = (size: number, family: string, weight: unknown) =>
  `${num(size)}|${familyKey(family)}|${weightKey(weight)}`;

function put(idx: Index, key: string, name: string): void {
  const list = idx.get(key) ?? [];
  if (!list.includes(name)) list.push(name);
  idx.set(key, list);
}

export function hasTokens(ctx: LintContext): boolean {
  return !!ctx.file.tokens?.sets.some((s) => s.tokens.length > 0);
}

const KINDS: readonly Kind[] = [
  'color',
  'radius',
  'spacing',
  'strokeWidth',
  'fontSize',
  'fontFamily',
  'fontWeight',
  'typography',
];

function emptyIndex<T>(make: () => T): Record<Kind, T> {
  return Object.fromEntries(KINDS.map((k) => [k, make()])) as Record<Kind, T>;
}

function inputTokens(sets: readonly TokenSetModel[]): InputToken[] {
  return sets.flatMap((s) =>
    s.tokens.map((t) => ({
      name: t.name,
      type: t.type,
      value: t.value,
      id: t.id,
      setId: s.id,
      setName: s.name,
    })),
  );
}

function indexOf(resolved: Map<string, ResolvedToken>, label: string): ThemeIndex {
  const byKey: TokenIndex = emptyIndex(() => new Map());
  const byName: NameIndex = emptyIndex(() => new Map());
  const add = (kind: Kind, key: string, name: string, show: string) => {
    put(byKey[kind], key, name);
    if (!byName[kind].has(name)) byName[kind].set(name, { key, show });
  };
  const sorted = [...resolved.values()]
    .filter((t): t is ResolvedToken & { resolved: NonNullable<ResolvedToken['resolved']> } => {
      return t.resolved !== undefined && t.errors.length === 0;
    })
    // Literal tokens before aliases, then the shortest name.
    .sort(
      (a, b) =>
        Number(a.references.length > 0) - Number(b.references.length > 0) ||
        a.name.length - b.name.length ||
        a.name.localeCompare(b.name),
    );
  for (const t of sorted) {
    const v = t.resolved;
    switch (t.type) {
      case 'color': {
        const c = typeof v === 'string' ? parseTokenColor(v) : null;
        if (c) add('color', colorKey(c.hex, c.opacity), t.name, showColor(c));
        break;
      }
      case 'border-radius':
        if (typeof v === 'number') add('radius', num(v), t.name, `${num(v)}px`);
        break;
      case 'spacing':
        if (typeof v === 'number') add('spacing', num(v), t.name, `${num(v)}px`);
        break;
      case 'stroke-width':
        if (typeof v === 'number') add('strokeWidth', num(v), t.name, `${num(v)}px`);
        break;
      case 'dimensions':
        if (typeof v === 'number') {
          for (const k of ['spacing', 'radius', 'strokeWidth'] as const)
            add(k, num(v), t.name, `${num(v)}px`);
        }
        break;
      case 'font-size':
        if (typeof v === 'number') add('fontSize', num(v), t.name, `${num(v)}px`);
        break;
      case 'font-family': {
        const first = Array.isArray(v) ? v[0] : typeof v === 'string' ? v.split(',')[0] : undefined;
        if (typeof first !== 'string') break;
        add('fontFamily', familyKey(first), t.name, first);
        break;
      }
      case 'font-weight':
        if (typeof v === 'string' || typeof v === 'number')
          add('fontWeight', weightKey(v), t.name, String(v));
        break;
      case 'typography': {
        const ty = v as ResolvedTypography;
        if (ty.fontSize !== undefined && ty.fontFamily?.[0] && ty.fontWeight)
          add(
            'typography',
            typoKey(ty.fontSize, ty.fontFamily[0], ty.fontWeight),
            t.name,
            `${num(ty.fontSize)}px ${ty.fontFamily[0]} ${ty.fontWeight}`,
          );
        break;
      }
    }
  }
  return { label, byKey, byName };
}

/**
 * Token indexes for the active themes / sets, and for every theme the user
 * can switch to (Penpot `activate-theme`: one theme per group).
 */
export function buildTokenIndexes(ctx: LintContext): TokenIndexes {
  const file = ctx.file;
  const lib = file.tokens;
  const base = { baseFontSize: baseFontSizeOf(file) };
  if (!lib) {
    return { current: indexOf(new Map(), 'active sets'), others: [] };
  }
  const status = effectiveStatus(file);
  const themes = lib.themes.filter((t) => !isHiddenTheme(t));
  const themeLabel = (t: { group?: string; name: string }) =>
    t.group ? `${t.group}/${t.name}` : t.name;
  let sets = activeSets(lib, status);
  let resolved = resolveTokenList(inputTokens(sets), base);
  if (resolved.size === 0) {
    sets = [...lib.sets];
    resolved = resolveTokenList(inputTokens(sets), base);
  }
  const activeNames = themes.filter((t) => status.activeThemeIds.includes(t.id)).map(themeLabel);
  const current = indexOf(
    resolved,
    activeNames.length ? activeNames.join(' + ') : `sets ${sets.map((s) => s.name).join(', ')}`,
  );
  const others: ThemeIndex[] = [];
  const seen = new Set([sets.map((s) => s.id).join('|')]);
  for (const t of themes) {
    if (status.activeThemeIds.includes(t.id)) continue;
    const st = activateTheme(status, lib, t.id);
    const tsets = activeSets(lib, st);
    const key = tsets.map((s) => s.id).join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    others.push(indexOf(resolveTokenList(inputTokens(tsets), base), themeLabel(t)));
  }
  return { current, others };
}

function tokenOf(s: Rec, key: string): string | undefined {
  const at = s['appliedTokens'] as Record<string, unknown> | undefined;
  const v = at?.[key];
  return typeof v === 'string' && v ? v : undefined;
}

/**
 * Report one value. `kind` is the index of the token type that would bind
 * it; a file without any token of that type gets no issue (a file with only
 * colour tokens is not asked to tokenize its radii).
 */
function report(
  ctx: LintContext,
  idx: TokenIndexes,
  s: Rec,
  attr: string,
  what: string,
  kind: Kind,
  key: string | undefined,
): void {
  if (idx.current.byKey[kind].size === 0) return;
  const matches = key === undefined ? [] : (idx.current.byKey[kind].get(key) ?? []);
  // Same value under every theme the user can switch to.
  const stable = matches.filter((n) => idx.others.every((o) => o.byName[kind].get(n)?.key === key));
  if (stable.length) {
    const more = stable.length > 1 ? ` (or ${stable.slice(1, 4).join(', ')})` : '';
    ctx.report(
      'untokenized-value',
      'warning',
      s,
      `${what} not tokenized: use {${stable[0]}}${more}`,
      { attr, fix: stable[0]! },
    );
    return;
  }
  // Tokens with this value in another theme only.
  const elsewhere =
    key === undefined
      ? []
      : idx.others
          .map((o) => ({ label: o.label, names: o.byKey[kind].get(key) ?? [] }))
          .filter((o) => o.names.length);
  const elsewhereText = elsewhere
    .map((o) => `{${o.names.slice(0, 3).join('}, {')}} in ${o.label}`)
    .join('; ');
  if (matches.length) {
    const differs = (n: string) =>
      idx.others
        .filter((o) => o.byName[kind].get(n)?.key !== key)
        .map((o) => `${o.label}: ${o.byName[kind].get(n)?.show ?? 'not defined'}`)
        .join(', ');
    const theme = matches
      .slice(0, 3)
      .map((n) => `{${n}} (${differs(n)})`)
      .join(', ');
    ctx.report(
      'untokenized-value',
      'warning',
      s,
      `${what} not tokenized: ${theme} match${matches.length > 1 ? '' : 'es'} in ${idx.current.label} only${
        elsewhereText ? `; same value as ${elsewhereText}` : ''
      }. Theme-specific: pick the token meant for every theme`,
      { attr },
    );
    return;
  }
  ctx.report(
    'untokenized-value',
    'info',
    s,
    elsewhereText
      ? `${what} not tokenized (no token has this value in ${idx.current.label}; ${elsewhereText})`
      : `${what} not tokenized (no token has this value)`,
    { attr },
  );
}

function solid(paint: Rec | undefined, colorKeyName: string, opacityKey: string) {
  if (!paint) return null;
  const hex = paint[colorKeyName];
  if (typeof hex !== 'string') return null;
  const opacity = Number(paint[opacityKey] ?? 1);
  if (!(opacity > 0)) return null;
  return { hex: hex.toLowerCase(), opacity };
}

const showColor = (c: { hex: string; opacity: number }) =>
  c.opacity >= 1 ? c.hex : `${c.hex} @ ${Math.round(c.opacity * 100)}%`;

export function checkUntokenized(ctx: LintContext): void {
  if (!hasTokens(ctx)) return;
  const idx = buildTokenIndexes(ctx);
  for (const s of ctx.scope) {
    if (ctx.inCopy(s) || ctx.hidden(s)) continue;
    const type = s['type'];
    if (type === 'group' || type === 'svg-raw') continue;

    if (type === 'text') {
      checkText(ctx, idx, s);
    } else {
      const fills = (s['fills'] as Rec[] | null | undefined) ?? [];
      const top = fills[fills.length - 1];
      const fill = solid(top, 'fillColor', 'fillOpacity');
      if (fill && !top?.['fillColorRefId'] && !tokenOf(s, 'fill') && fills.length === 1)
        report(
          ctx,
          idx,
          s,
          'fill',
          `fill ${showColor(fill)}`,
          'color',
          colorKey(fill.hex, fill.opacity),
        );
    }

    const stroke = ((s['strokes'] as Rec[] | undefined) ?? [])[0];
    if (stroke) {
      const sc = solid(stroke, 'strokeColor', 'strokeOpacity');
      if (sc && !stroke['strokeColorRefId'] && !tokenOf(s, 'strokeColor'))
        report(
          ctx,
          idx,
          s,
          'strokeColor',
          `stroke ${showColor(sc)}`,
          'color',
          colorKey(sc.hex, sc.opacity),
        );
      const w = Number(stroke['strokeWidth'] ?? 0);
      const widthToken = [
        'strokeWidth',
        'strokeWidthTop',
        'strokeWidthRight',
        'strokeWidthBottom',
        'strokeWidthLeft',
      ].some((k) => tokenOf(s, k));
      if (w > 0 && !widthToken)
        report(ctx, idx, s, 'strokeWidth', `stroke width ${num(w)}px`, 'strokeWidth', num(w));
    }

    if (type === 'rect' || type === 'frame' || type === 'image') {
      const rs = (['r1', 'r2', 'r3', 'r4'] as const)
        .map((k) => ({ k, v: Number(s[k] ?? 0) }))
        .filter((r) => r.v > 0 && !tokenOf(s, r.k));
      if (rs.length) {
        const values = [...new Set(rs.map((r) => num(r.v)))];
        const key = values.length === 1 ? values[0] : undefined;
        report(
          ctx,
          idx,
          s,
          'radius',
          `radius ${values.map((v) => `${v}px`).join('/')}`,
          'radius',
          key,
        );
      }
    }

    if (hasLayout(s)) {
      const gap = (s['layoutGap'] as Record<string, number> | undefined) ?? {};
      const gaps = (['rowGap', 'columnGap'] as const).filter(
        (k) => Number(gap[k] ?? 0) > 0 && !tokenOf(s, k) && relevantGap(s, k),
      );
      if (gaps.length) {
        const values = [...new Set(gaps.map((k) => num(Number(gap[k]))))];
        report(
          ctx,
          idx,
          s,
          'layoutGap',
          `gap ${values.map((v) => `${v}px`).join('/')}`,
          'spacing',
          values.length === 1 ? values[0] : undefined,
        );
      }
      const pad = (s['layoutPadding'] as Record<string, number> | undefined) ?? {};
      const pads = (['p1', 'p2', 'p3', 'p4'] as const).filter(
        (k) => Number(pad[k] ?? 0) > 0 && !tokenOf(s, k),
      );
      if (pads.length) {
        const values = [...new Set(pads.map((k) => num(Number(pad[k]))))];
        report(
          ctx,
          idx,
          s,
          'layoutPadding',
          `padding ${values.map((v) => `${v}px`).join('/')}`,
          'spacing',
          values.length === 1 ? values[0] : undefined,
        );
      }
    }
  }
}

/** A flex row only uses columnGap (rowGap only when wrapping), a column the opposite. */
function relevantGap(s: Rec, k: 'rowGap' | 'columnGap'): boolean {
  if (s['layout'] !== 'flex') return true;
  const dir = String(s['layoutFlexDir'] ?? 'row');
  const row = dir.startsWith('row');
  const wraps = s['layoutWrapType'] === 'wrap';
  return row ? k === 'columnGap' || wraps : k === 'rowGap' || wraps;
}

function checkText(ctx: LintContext, idx: TokenIndexes, s: Rec): void {
  const leaves = textLeaves(s).filter((l) => l.text.replace(/[\s ​]/g, ''));
  if (!leaves.length) return;
  const typoBound = !!tokenOf(s, 'typography');
  if (!typoBound) {
    const free = leaves.filter((l) => !l.typographyRefId);
    const seen = new Set<string>();
    for (const l of free) {
      const family = l.fontFamily ?? 'sourcesanspro';
      const key = typoKey(l.fontSize, family, l.fontWeight);
      if (seen.has(key)) continue;
      seen.add(key);
      const unbound = [
        !tokenOf(s, 'fontSize') ? 'fontSize' : null,
        !tokenOf(s, 'fontFamily') ? 'fontFamily' : null,
        !tokenOf(s, 'fontWeight') ? 'fontWeight' : null,
      ].filter((x): x is string => !!x);
      if (!unbound.length) continue;
      const what = `typography ${num(l.fontSize)}px ${family} ${l.fontWeight}`;
      if (idx.current.byKey.typography.size) {
        report(ctx, idx, s, 'typography', what, 'typography', key);
      } else if (unbound.includes('fontSize')) {
        report(
          ctx,
          idx,
          s,
          'fontSize',
          `font size ${num(l.fontSize)}px`,
          'fontSize',
          num(l.fontSize),
        );
      }
    }
  }
  if (!tokenOf(s, 'fill')) {
    const seen = new Set<string>();
    for (const l of leaves) {
      const top = l.fills?.[l.fills.length - 1];
      const c = solid(top, 'fillColor', 'fillOpacity');
      if (!c || top?.['fillColorRefId']) continue;
      const key = colorKey(c.hex, c.opacity);
      if (seen.has(key)) continue;
      seen.add(key);
      report(ctx, idx, s, 'fill', `text colour ${showColor(c)}`, 'color', key);
    }
  }
}
