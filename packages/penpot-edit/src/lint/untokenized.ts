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
 */
import { parseTokenColor } from '../tokens/color.ts';
import { resolveTokens, type ResolvedToken, type ResolvedTypography } from '../tokens/resolve.ts';
import { hasLayout, type LintContext, type Rec } from './context.ts';
import { textLeaves } from './text.ts';

type Index = Map<string, string[]>;

interface TokenIndex {
  color: Index;
  radius: Index;
  spacing: Index;
  strokeWidth: Index;
  fontSize: Index;
  fontFamily: Index;
  fontWeight: Index;
  typography: Index;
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

export function buildTokenIndex(ctx: LintContext): TokenIndex {
  let resolved = resolveTokens(ctx.file);
  if (resolved.size === 0) resolved = resolveTokens(ctx.file, { scope: 'all' });
  const idx: TokenIndex = {
    color: new Map(),
    radius: new Map(),
    spacing: new Map(),
    strokeWidth: new Map(),
    fontSize: new Map(),
    fontFamily: new Map(),
    fontWeight: new Map(),
    typography: new Map(),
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
        if (c) put(idx.color, colorKey(c.hex, c.opacity), t.name);
        break;
      }
      case 'border-radius':
        if (typeof v === 'number') put(idx.radius, num(v), t.name);
        break;
      case 'spacing':
        if (typeof v === 'number') put(idx.spacing, num(v), t.name);
        break;
      case 'stroke-width':
        if (typeof v === 'number') put(idx.strokeWidth, num(v), t.name);
        break;
      case 'dimensions':
        if (typeof v === 'number') {
          put(idx.spacing, num(v), t.name);
          put(idx.radius, num(v), t.name);
          put(idx.strokeWidth, num(v), t.name);
        }
        break;
      case 'font-size':
        if (typeof v === 'number') put(idx.fontSize, num(v), t.name);
        break;
      case 'font-family': {
        const first = Array.isArray(v) ? v[0] : typeof v === 'string' ? v.split(',')[0] : undefined;
        if (typeof first !== 'string') break;
        put(idx.fontFamily, familyKey(first), t.name);
        break;
      }
      case 'font-weight':
        if (typeof v === 'string' || typeof v === 'number')
          put(idx.fontWeight, weightKey(v), t.name);
        break;
      case 'typography': {
        const ty = v as ResolvedTypography;
        if (ty.fontSize !== undefined && ty.fontFamily?.[0] && ty.fontWeight)
          put(idx.typography, typoKey(ty.fontSize, ty.fontFamily[0], ty.fontWeight), t.name);
        break;
      }
    }
  }
  return idx;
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
  s: Rec,
  attr: string,
  what: string,
  kind: Index,
  key: string | undefined,
): void {
  if (kind.size === 0) return;
  const matches = key === undefined ? undefined : kind.get(key);
  if (matches?.length) {
    const more = matches.length > 1 ? ` (or ${matches.slice(1, 4).join(', ')})` : '';
    ctx.report(
      'untokenized-value',
      'warning',
      s,
      `${what} not tokenized: use {${matches[0]}}${more}`,
      {
        attr,
        fix: matches[0]!,
      },
    );
  } else {
    ctx.report('untokenized-value', 'info', s, `${what} not tokenized (no token has this value)`, {
      attr,
    });
  }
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
  const idx = buildTokenIndex(ctx);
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
          s,
          'fill',
          `fill ${showColor(fill)}`,
          idx.color,
          colorKey(fill.hex, fill.opacity),
        );
    }

    const stroke = ((s['strokes'] as Rec[] | undefined) ?? [])[0];
    if (stroke) {
      const sc = solid(stroke, 'strokeColor', 'strokeOpacity');
      if (sc && !stroke['strokeColorRefId'] && !tokenOf(s, 'strokeColor'))
        report(
          ctx,
          s,
          'strokeColor',
          `stroke ${showColor(sc)}`,
          idx.color,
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
        report(ctx, s, 'strokeWidth', `stroke width ${num(w)}px`, idx.strokeWidth, num(w));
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
          s,
          'radius',
          `radius ${values.map((v) => `${v}px`).join('/')}`,
          idx.radius,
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
          s,
          'layoutGap',
          `gap ${values.map((v) => `${v}px`).join('/')}`,
          idx.spacing,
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
          s,
          'layoutPadding',
          `padding ${values.map((v) => `${v}px`).join('/')}`,
          idx.spacing,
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

function checkText(ctx: LintContext, idx: TokenIndex, s: Rec): void {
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
      if (idx.typography.size) {
        report(ctx, s, 'typography', what, idx.typography, key);
      } else if (unbound.includes('fontSize')) {
        report(ctx, s, 'fontSize', `font size ${num(l.fontSize)}px`, idx.fontSize, num(l.fontSize));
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
      report(ctx, s, 'fill', `text colour ${showColor(c)}`, idx.color, key);
    }
  }
}
