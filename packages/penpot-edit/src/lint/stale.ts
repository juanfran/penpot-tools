/**
 * `stale-token-value`: a layer whose stored value is not what its applied
 * token resolves to in the active themes / sets — e.g. a token update or an
 * undo that could not re-sync every layer, or a value edited by hand without
 * unapplying the token. The expected value is computed exactly as the token
 * planners write it (`writeTokenValue`), on a scratch copy, and only the
 * visible values are compared (fills, strokes, radius, spacing, size, text
 * style…), not what is derived from them (position data, selrect).
 *
 * `warning`, `fix` = `re-apply token <name>` (MCP `tokens` op `apply`).
 * Hidden layers and tokens that do not resolve are skipped.
 */
import { isTokenAttr, type TokenAttr } from '../tokens/attributes.ts';
import { PlanBuilder } from '../tokens/plan.ts';
import { resolveTokens } from '../tokens/resolve.ts';
import { writeTokenValue } from '../tokens/write.ts';
import type { Uuid } from '../types.ts';
import type { LintContext, Rec } from './context.ts';
import { effectiveTokensLib } from '../tokens/source.ts';
import { STROKE_WIDTH_KEYS } from '../tokens/attributes.ts';

const SHAPE_KEYS = [
  'fills',
  'strokes',
  'r1',
  'r2',
  'r3',
  'r4',
  'opacity',
  'shadow',
  'layoutGap',
  'layoutPadding',
  'layoutItemMargin',
  'layoutItemMinW',
  'layoutItemMaxW',
  'layoutItemMinH',
  'layoutItemMaxH',
  'width',
  'height',
  'x',
  'y',
  'rotation',
];

/** Leaf / paragraph keys a token writes into text content. */
const TEXT_KEYS = [
  'fills',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'letterSpacing',
  'lineHeight',
  'textTransform',
  'textDecoration',
];

function close(a: unknown, b: unknown): boolean {
  if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
  if (typeof a === 'number' || typeof b === 'number') {
    const x = Number(a);
    const y = Number(b);
    return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) < 0.01;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    if (/^#[0-9a-f]{3,8}$/i.test(a)) return a.toLowerCase() === b.toLowerCase();
    if (a !== '' && b !== '' && Number.isFinite(Number(a)) && Number.isFinite(Number(b)))
      return Math.abs(Number(a) - Number(b)) < 0.01;
    return a === b;
  }
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => close(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((k) => close((a as Rec)[k], (b as Rec)[k]));
  }
  return a === b;
}

function show(v: unknown): string {
  if (Array.isArray(v)) {
    const first = v[0] as Rec | undefined;
    if (first && typeof first === 'object') {
      const c = first['fillColor'] ?? first['strokeColor'] ?? first['color'];
      if (typeof c === 'string') return c.toLowerCase();
    }
  }
  if (v && typeof v === 'object') {
    const s = noFloatNoise(JSON.stringify(v));
    return s.length > 40 ? `${s.slice(0, 37)}…` : s;
  }
  return noFloatNoise(String(v));
}

/** `0.20000000298023224` → `0.2`: float32 values widened to doubles, as stored. */
function noFloatNoise(s: string): string {
  return s.replace(/-?\d*\.\d{5,}/g, (m) => String(Math.round(Number(m) * 1e4) / 1e4));
}

/** Text style of every leaf (and paragraph) of a text content, in order. */
function textStyles(content: unknown): Rec[] {
  const out: Rec[] = [];
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return;
    const r = n as Rec;
    if (r['type'] === 'paragraph' || typeof r['text'] === 'string') {
      out.push(Object.fromEntries(TEXT_KEYS.map((k) => [k, r[k]])));
    }
    for (const c of (r['children'] as unknown[] | undefined) ?? []) walk(c);
  };
  walk(content);
  return out;
}

const SIDE_NAMES = ['top', 'right', 'bottom', 'left'];

/** A stroke with every side width explicit (a missing side draws `strokeWidth`). */
function normStroke(st: Rec): Rec {
  const base = Number(st['strokeWidth'] ?? 0);
  const out: Rec = { ...st };
  for (const k of STROKE_WIDTH_KEYS) out[k] = typeof st[k] === 'number' ? st[k] : base;
  out['strokeWidth'] = out['strokeWidthTop'];
  return out;
}

const normStrokes = (v: unknown): Rec[] =>
  Array.isArray(v) ? (v as Rec[]).map((st) => normStroke(st ?? {})) : [];

/** `1px`, `1px on bottom`, `1px on top + bottom`, `top 1 / right 2 / bottom 1 / left 2px`. */
function sidesText(st: Rec): string {
  const w = STROKE_WIDTH_KEYS.map((k) => Number(st[k] ?? 0));
  const n = (x: number) => String(Math.round(x * 100) / 100);
  if (w.every((x) => x === w[0])) return `${n(w[0]!)}px${w[0] ? ' on all sides' : ''}`;
  const drawn = w.map((x, i) => [x, i] as const).filter(([x]) => x > 0);
  if (new Set(drawn.map(([x]) => x)).size === 1)
    return `${n(drawn[0]![0])}px on ${drawn.map(([, i]) => SIDE_NAMES[i]).join(' + ')}`;
  return `${w.map((x, i) => `${SIDE_NAMES[i]} ${n(x)}`).join(' / ')}px`;
}

/** What differs between two stroke lists, by stroke and attribute. */
function strokeDiffs(a: Rec[], b: Rec[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const label = a.length > 1 || b.length > 1 ? `stroke ${i + 1}` : 'stroke';
    const x = a[i];
    const y = b[i];
    if (!x || !y) {
      out.push(`${label} ${x ? `${sidesText(x)} → none` : `none → ${sidesText(y!)}`}`);
      continue;
    }
    if (!STROKE_WIDTH_KEYS.every((k) => close(x[k], y[k])))
      out.push(`${label} width ${sidesText(x)} → ${sidesText(y)}`);
    for (const [k, what] of [
      ['strokeColor', 'colour'],
      ['strokeOpacity', 'opacity'],
      ['strokeStyle', 'style'],
      ['strokeAlignment', 'position'],
    ] as const) {
      if (!close(x[k], y[k])) out.push(`${label} ${what} ${show(x[k])} → ${show(y[k])}`);
    }
  }
  return out.length ? out : ['strokes changed'];
}

/** "attr: stored → expected" for each visible value that differs. */
function differences(before: Rec, after: Rec): string[] {
  const out: string[] = [];
  for (const k of SHAPE_KEYS) {
    if (before['type'] === 'text' && k === 'fills') continue; // texts: in the content
    if (k === 'strokes') {
      const a = normStrokes(before[k]);
      const b = normStrokes(after[k]);
      if (!close(a, b)) out.push(...strokeDiffs(a, b));
      continue;
    }
    if (!close(before[k], after[k])) out.push(`${k} ${show(before[k])} → ${show(after[k])}`);
  }
  if (before['type'] === 'text') {
    const a = textStyles(before['content']);
    const b = textStyles(after['content']);
    for (const k of TEXT_KEYS) {
      const i = a.findIndex((s, j) => !close(s[k], b[j]?.[k]));
      if (i >= 0) out.push(`text ${k} ${show(a[i]![k])} → ${show(b[i]?.[k])}`);
    }
  }
  return out;
}

export function checkStaleTokens(ctx: LintContext): void {
  const withTokens = ctx.scope.filter((s) => {
    const at = s['appliedTokens'] as Record<string, unknown> | undefined;
    return !!at && Object.keys(at).length > 0 && !ctx.hidden(s);
  });
  if (!withTokens.length || !effectiveTokensLib(ctx.file)) return;
  const resolved = resolveTokens(ctx.file);
  const b = new PlanBuilder(ctx.file);
  const pageId = ctx.pageId as Uuid;
  for (const s of withTokens) {
    const id = String(s['id']) as Uuid;
    const byToken = new Map<string, TokenAttr[]>();
    for (const [attr, name] of Object.entries(s['appliedTokens'] as Record<string, unknown>)) {
      if (typeof name !== 'string' || !isTokenAttr(attr)) continue;
      byToken.set(name, [...(byToken.get(name) ?? []), attr]);
    }
    for (const [name, attrs] of byToken) {
      const r = resolved.get(name);
      if (!r || r.errors.length || r.resolved === undefined) continue;
      const before = structuredClone(b.shape(pageId, id));
      if (!before) continue;
      let diffs: string[];
      try {
        writeTokenValue(b, pageId, id, r.type, attrs, r.resolved);
        diffs = differences(before, b.shape(pageId, id) ?? before);
      } catch {
        continue;
      }
      if (!diffs.length) continue;
      ctx.report(
        'stale-token-value',
        'warning',
        s,
        `out of step with token {${name}} (${show(r.resolved)} in the active themes): ${diffs.join(', ')}`,
        { attr: attrs.join(','), fix: `re-apply token ${name}` },
      );
    }
  }
}
