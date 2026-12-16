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
import {
  VARIANT_GAP,
  VARIANT_PADDING,
  VARIANT_RADIUS,
  VARIANT_STROKE,
} from '../components/variant-chrome.ts';
import { hasLayout, type LintContext, type Rec } from './context.ts';
import { fillCanRender, strokeDrawn, strokeSideWidths } from './paint.ts';
import { textLeaves } from './text.ts';
import { effectiveTokensLib } from '../tokens/source.ts';

type Index = Map<string, string[]>;

export type Kind =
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
  /** Token name → names its value references directly. */
  refs: Map<string, string[]>;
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
  return !!effectiveTokensLib(ctx.file)?.sets.some((s) => s.tokens.length > 0);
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
  const refs = new Map<string, string[]>();
  for (const t of resolved.values()) if (t.references.length) refs.set(t.name, t.references);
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
  return { label, byKey, byName, refs };
}

/**
 * Token indexes for the active themes / sets, and for every theme the user
 * can switch to (Penpot `activate-theme`: one theme per group).
 */
export function buildTokenIndexes(ctx: LintContext): TokenIndexes {
  const file = ctx.file;
  const lib = effectiveTokensLib(file);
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
 * A value set by hand that a token could bind (one lint issue). Shared by the
 * lint check and the `link-matching` planner (`tokens/link-matching.ts`).
 */
export interface ValueSite {
  shape: Rec;
  /** Lint `attr`: `fill`, `strokeColor`, `strokeWidth`, `radius`, `layoutGap`, `layoutPadding`, `typography`, `fontSize`. */
  attr: string;
  /** `fill #3366ff`, `radius 8px`… */
  what: string;
  kind: Kind;
  /** Value key in the token index (undefined: mixed values, nothing can match). */
  key: string | undefined;
  /** `appliedTokens` keys a link sets (`r1 r2` for the corners that have the radius…). */
  keys: string[];
  /**
   * The value is all the attribute holds, so linking it changes nothing
   * visible. False for one of several text colours / typographies, a stroke
   * whose sides differ, a text partly bound to a library typography.
   */
  whole: boolean;
  /** The colour, for colour sites. */
  color?: { hex: string; opacity: number };
}

/** Tokens holding a site's value. */
export interface TokenMatch {
  /** In the active themes / sets. */
  matches: string[];
  /** Of `matches`, the ones with the same value under every theme the user can switch to. */
  stable: string[];
  /**
   * Of `matches`, the ones that hold another value in some theme (theme
   * aliases such as `color.accent`): a link to `pick` will not follow them.
   */
  themed: string[];
  /** Tokens with this value in another theme only. */
  elsewhere: Array<{ label: string; names: string[] }>;
  /**
   * The one `stable` token to use, if any: the only one, or the only one no
   * other candidate refers to (`color.action = {color.blue.500}` → the
   * alias, the name a design system means you to use).
   */
  pick?: string;
}

export function matchToken(idx: TokenIndexes, kind: Kind, key: string | undefined): TokenMatch {
  const matches = key === undefined ? [] : (idx.current.byKey[kind].get(key) ?? []);
  const stable = matches.filter((n) => idx.others.every((o) => o.byName[kind].get(n)?.key === key));
  const elsewhere =
    key === undefined
      ? []
      : idx.others
          .map((o) => ({ label: o.label, names: o.byKey[kind].get(key) ?? [] }))
          .filter((o) => o.names.length);
  const themed = matches.filter((n) => !stable.includes(n));
  return { matches, stable, themed, elsewhere, ...pickOf(idx.current.refs, stable) };
}

function pickOf(refs: Map<string, string[]>, stable: string[]): { pick?: string } {
  if (stable.length === 1) return { pick: stable[0]! };
  if (stable.length < 2) return {};
  // Everything a candidate reaches through its alias chain.
  const reached = new Set<string>();
  for (const n of stable) {
    const seen = new Set<string>();
    const walk = (name: string) => {
      for (const r of refs.get(name) ?? []) {
        if (seen.has(r)) continue;
        seen.add(r);
        reached.add(r);
        walk(r);
      }
    };
    walk(n);
  }
  const top = stable.filter((n) => !reached.has(n));
  return top.length === 1 ? { pick: top[0]! } : {};
}

/**
 * A translucent colour no token holds, whose opaque colour one theme-safe
 * token does: Penpot's colour token sets the paint's opacity to the token's
 * own (`update-fill` / `update-stroke-color` → `value->color`), so linking
 * it would make the paint opaque. Returns that token, to name it.
 */
export function translucentMatch(idx: TokenIndexes, site: ValueSite): string | undefined {
  const c = site.color;
  if (site.kind !== 'color' || !c || !(c.opacity < 1)) return undefined;
  if (matchToken(idx, 'color', site.key).matches.length) return undefined;
  const m = matchToken(idx, 'color', colorKey(c.hex, 1));
  return m.pick ?? m.stable[0];
}

/** Why a translucent paint is not linked (lint and link-matching say the same). */
export const TRANSLUCENT_NOTE =
  "a colour token sets the paint's opacity too (100%), so link-matching leaves it; a token with that alpha would link";

/** The file has tokens of this kind (a file with only colour tokens is not asked to tokenize its radii). */
export function hasKind(idx: TokenIndexes, kind: Kind): boolean {
  return idx.current.byKey[kind].size > 0;
}

/**
 * `; also equals theme alias {color.accent} (…)`: the value also matches
 * tokens that change with the theme, which a link to the stable token will
 * not follow. Empty when there are none.
 */
export function themedHint(themed: readonly string[]): string {
  if (!themed.length) return '';
  const names = themed
    .slice(0, 3)
    .map((n) => `{${n}}`)
    .join(', ');
  return `; also equals theme alias${themed.length > 1 ? 'es' : ''} ${names} (to follow theme switches: tokens op apply it)`;
}

/** `link-matching` `kinds` value for a lint kind (null: it does not link that kind). */
export const LINK_KIND: Record<Kind, string | null> = {
  color: 'color',
  radius: 'radius',
  spacing: 'spacing',
  strokeWidth: 'stroke-width',
  typography: 'typography',
  fontSize: 'font-size',
  fontFamily: null,
  fontWeight: null,
};

/** Report one value. */
function report(ctx: LintContext, idx: TokenIndexes, site: ValueSite): void {
  const { shape: s, attr, what, kind, key } = site;
  if (!hasKind(idx, kind)) return;
  const { matches, stable, themed, elsewhere, pick } = matchToken(idx, kind, key);
  if (stable.length) {
    const first = pick ?? stable[0]!;
    const rest = stable.filter((n) => n !== first);
    const more = rest.length ? ` (or ${rest.slice(0, 3).join(', ')})` : '';
    const how = !site.whole
      ? ''
      : pick
        ? '; tokens op link-matching links it'
        : '; several match: link one with tokens op apply';
    ctx.report(
      'untokenized-value',
      'warning',
      s,
      `${what} not tokenized: use {${first}}${more}${how}${themedHint(themed)}`,
      {
        attr,
        fix: first,
        ...(site.whole && pick && LINK_KIND[kind] ? { link: [LINK_KIND[kind]!] } : {}),
      },
    );
    return;
  }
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
      } (theme-specific: no fix)`,
      { attr },
    );
    return;
  }
  const opaque = translucentMatch(idx, site);
  ctx.report(
    'untokenized-value',
    'info',
    s,
    opaque
      ? `${what} not tokenized: {${opaque}} has its colour at 100%; ${TRANSLUCENT_NOTE}`
      : elsewhereText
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

export { colorKey, showColor, familyKey, weightKey, num as numKey };

export function checkUntokenized(ctx: LintContext): void {
  if (!hasTokens(ctx)) return;
  const idx = buildTokenIndexes(ctx);
  // Colours and stroke widths inside one artwork (icon, illustration, SVG
  // import) are one line on the artwork, not one per path.
  const art = new Map<string, { artwork: Rec; sites: ValueSite[] }>();
  for (const site of valueSites(ctx, idx)) {
    const grouped = site.kind === 'color' || site.kind === 'strokeWidth';
    const artwork = grouped ? ctx.artworkOf(site.shape) : undefined;
    if (!artwork || !hasKind(idx, site.kind)) {
      report(ctx, idx, site);
      continue;
    }
    const id = String(artwork['id']);
    const entry = art.get(id) ?? { artwork, sites: [] };
    entry.sites.push(site);
    art.set(id, entry);
  }
  for (const { artwork, sites } of art.values()) {
    if (sites.length === 1) report(ctx, idx, sites[0]!);
    else reportArtwork(ctx, idx, artwork, sites);
  }
}

const LIST = 4;

interface ArtValues {
  /** `#a4dfcd ×9, #86c6b2` */
  shown: string;
  count: number;
  fixes: string[];
  themeOnly: boolean;
  /** `#f6e5a7 @ 44% ~ {palette.sun-200}`: translucent, the opaque colour is a token. */
  translucent: string[];
}

function artValues(idx: TokenIndexes, kind: Kind, sites: readonly ValueSite[]): ArtValues {
  const byKey = new Map<string, { show: string; layers: Set<unknown>; opaque?: string }>();
  for (const site of sites) {
    const k = site.key ?? site.what;
    const opaque = translucentMatch(idx, site);
    const e = byKey.get(k) ?? {
      show: site.color ? showColor(site.color) : kind === 'strokeWidth' ? `${k}px` : site.what,
      layers: new Set(),
      ...(opaque ? { opaque } : {}),
    };
    e.layers.add(site.shape['id']);
    byKey.set(k, e);
  }
  const list = [...byKey.values()].sort((a, b) => b.layers.size - a.layers.size);
  const shown =
    list
      .slice(0, LIST)
      .map((e) => (e.layers.size > 1 ? `${e.show} ×${e.layers.size}` : e.show))
      .join(', ') + (list.length > LIST ? `, +${list.length - LIST} more` : '');
  const fixes: string[] = [];
  const translucent: string[] = [];
  let themeOnly = false;
  for (const [k, e] of byKey) {
    const m = matchToken(idx, kind, k);
    if (m.stable.length) fixes.push(`${e.show} = {${m.pick ?? m.stable[0]!}}`);
    else if (m.matches.length) themeOnly = true;
    else if (e.opaque) translucent.push(`${e.show} ~ {${e.opaque}}`);
  }
  return { shown, count: byKey.size, fixes, themeOnly, translucent };
}

/**
 * `5 colours in artwork "Wave" not tokenized (12 layers): #a4dfcd ×9, …`,
 * with its stroke widths (`; stroke widths 1px ×9, 1.1px`). Matching colour
 * tokens make it a warning; widths alone do not (artwork strokes are drawn
 * on purpose), they are named as a hint.
 */
function reportArtwork(
  ctx: LintContext,
  idx: TokenIndexes,
  artwork: Rec,
  sites: readonly ValueSite[],
): void {
  const colours = artValues(
    idx,
    'color',
    sites.filter((x) => x.kind === 'color'),
  );
  const widths = artValues(
    idx,
    'strokeWidth',
    sites.filter((x) => x.kind === 'strokeWidth'),
  );
  const layers = new Set(sites.map((x) => x.shape['id'])).size;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const what = [
    colours.count ? plural(colours.count, 'colour', 'colours') : '',
    widths.count ? plural(widths.count, 'stroke width', 'stroke widths') : '',
  ]
    .filter(Boolean)
    .join(' and ');
  const values = [
    colours.count ? colours.shown : '',
    widths.count ? `${colours.count ? 'stroke widths ' : ''}${widths.shown}` : '',
  ]
    .filter(Boolean)
    .join('; ');
  const fixes = [...colours.fixes, ...widths.fixes];
  const list = (xs: string[]) =>
    `${xs.slice(0, 3).join(', ')}${xs.length > 3 ? ` +${xs.length - 3}` : ''}`;
  const tail =
    (fixes.length
      ? `; ${list(fixes)}: tokens op link-matching links them`
      : colours.themeOnly || widths.themeOnly
        ? '; some match theme tokens in the active theme only'
        : '') +
    (colours.translucent.length
      ? `; translucent ${list(colours.translucent)}: ${TRANSLUCENT_NOTE}`
      : '');
  ctx.report(
    'untokenized-value',
    colours.fixes.length || colours.themeOnly ? 'warning' : 'info',
    artwork,
    `${what} in artwork "${String(artwork['name'] ?? '')}" not tokenized (${layers} layers): ${values}${tail}`,
    fixes.length
      ? {
          link: [
            ...(colours.fixes.length ? ['color'] : []),
            ...(widths.fixes.length ? ['stroke-width'] : []),
          ],
        }
      : {},
  );
}

const STROKE_SIDES = ['strokeWidthTop', 'strokeWidthRight', 'strokeWidthBottom', 'strokeWidthLeft'];
const SIDE_NAME: Record<string, string> = {
  strokeWidthTop: 'top',
  strokeWidthRight: 'right',
  strokeWidthBottom: 'bottom',
  strokeWidthLeft: 'left',
};
const PAD_NAME: Record<string, string> = { p1: 'top', p2: 'right', p3: 'bottom', p4: 'left' };
const GAP_NAME: Record<string, string> = { rowGap: 'rows', columnGap: 'columns' };
const CORNER_NAME: Record<string, string> = {
  r1: 'top-left',
  r2: 'top-right',
  r3: 'bottom-right',
  r4: 'bottom-left',
};

/**
 * Every hand-set value of the shapes in scope that a token could bind, in
 * layer order (what `untokenized-value` reports). Shapes inside component
 * copies, invisible layers (hidden, opacity 0), groups and svg-raw are
 * skipped, and so are paints that cannot show (`paint.ts`: a fill on a
 * straight line, a stroke without width) and the chrome Penpot gives a
 * variant container (`variant-chrome.ts`); library colour / typography refs
 * and applied tokens count as bound.
 */
export function valueSites(ctx: LintContext, idx: TokenIndexes): ValueSite[] {
  const out: ValueSite[] = [];
  for (const s of ctx.scope) {
    if (ctx.inCopy(s) || ctx.invisible(s)) continue;
    const type = s['type'];
    if (type === 'group' || type === 'svg-raw') continue;
    const site = (v: Omit<ValueSite, 'shape'>) => out.push({ shape: s, ...v });
    // One site per distinct value, on the sides / corners that hold it: a
    // token is one number, so mixed sides (padding 32/40) link side by side
    // and only equal sides take one token on all of them.
    const perValue = (
      attr: string,
      label: string,
      kind: Kind,
      entries: ReadonlyArray<{ k: string; v: number }>,
      names: Record<string, string>,
    ) => {
      const values = [...new Set(entries.map((e) => num(e.v)))];
      for (const v of values) {
        const keys = entries.filter((e) => num(e.v) === v).map((e) => e.k);
        const on = values.length > 1 ? ` on ${keys.map((k) => names[k] ?? k).join(' + ')}` : '';
        site({ attr, what: `${label} ${v}px${on}`, kind, key: v, keys, whole: true });
      }
    };
    const chrome = !!s['isVariantContainer'];

    if (type === 'text') {
      textSites(idx, s, site);
    } else {
      const fills = (s['fills'] as Rec[] | null | undefined) ?? [];
      const top = fills[fills.length - 1];
      const fill = solid(top, 'fillColor', 'fillOpacity');
      if (
        fill &&
        !top?.['fillColorRefId'] &&
        !tokenOf(s, 'fill') &&
        fills.length === 1 &&
        fillCanRender(s)
      )
        site({
          attr: 'fill',
          what: `fill ${showColor(fill)}`,
          kind: 'color',
          key: colorKey(fill.hex, fill.opacity),
          keys: ['fill'],
          whole: true,
          color: fill,
        });
    }

    const stroke = ((s['strokes'] as Rec[] | undefined) ?? [])[0];
    if (stroke && strokeDrawn(stroke)) {
      const sc = solid(stroke, 'strokeColor', 'strokeOpacity');
      const chromeColor =
        chrome &&
        sc?.hex === VARIANT_STROKE.strokeColor &&
        sc.opacity === VARIANT_STROKE.strokeOpacity;
      if (sc && !chromeColor && !stroke['strokeColorRefId'] && !tokenOf(s, 'strokeColor'))
        site({
          attr: 'strokeColor',
          what: `stroke ${showColor(sc)}`,
          kind: 'color',
          key: colorKey(sc.hex, sc.opacity),
          keys: ['strokeColor'],
          whole: true,
          color: sc,
        });
      // per-side widths (a CSS border-bottom import): only the drawn sides
      // take a token, so linking never adds the borders it does not have
      const sides = strokeSideWidths(stroke);
      const widthOf = (k: string) => sides[k]!;
      const drawn = STROKE_SIDES.filter((k) => widthOf(k) > 0);
      const widthToken = ['strokeWidth', ...STROKE_SIDES].some((k) => tokenOf(s, k));
      const chromeWidth =
        chrome && STROKE_SIDES.every((k) => widthOf(k) === VARIANT_STROKE.strokeWidth);
      if (drawn.length && !widthToken && !chromeWidth) {
        const values = [...new Set(drawn.map((k) => num(widthOf(k))))];
        const all = drawn.length === STROKE_SIDES.length;
        const on = all ? '' : ` on ${drawn.map((k) => SIDE_NAME[k]).join(' + ')}`;
        site({
          attr: 'strokeWidth',
          what: `stroke width ${values.map((v) => `${v}px`).join('/')}${on}`,
          kind: 'strokeWidth',
          key: values.length === 1 ? values[0] : undefined,
          keys: drawn,
          whole: values.length === 1,
        });
      }
    }

    if (type === 'rect' || type === 'frame' || type === 'image') {
      const rs = (['r1', 'r2', 'r3', 'r4'] as const)
        .map((k) => ({ k, v: Number(s[k] ?? 0) }))
        .filter((r) => r.v > 0 && !tokenOf(s, r.k) && !(chrome && r.v === VARIANT_RADIUS));
      perValue('radius', 'radius', 'radius', rs, CORNER_NAME);
    }

    if (hasLayout(s)) {
      const gap = (s['layoutGap'] as Record<string, number> | undefined) ?? {};
      const gaps = (['rowGap', 'columnGap'] as const).filter(
        (k) =>
          Number(gap[k] ?? 0) > 0 &&
          !tokenOf(s, k) &&
          relevantGap(s, k) &&
          !(chrome && Number(gap[k]) === VARIANT_GAP[k]),
      );
      perValue(
        'layoutGap',
        'gap',
        'spacing',
        gaps.map((k) => ({ k, v: Number(gap[k]) })),
        GAP_NAME,
      );
      const pad = (s['layoutPadding'] as Record<string, number> | undefined) ?? {};
      const pads = (['p1', 'p2', 'p3', 'p4'] as const).filter(
        (k) =>
          Number(pad[k] ?? 0) > 0 &&
          !tokenOf(s, k) &&
          !(chrome && Number(pad[k]) === VARIANT_PADDING),
      );
      perValue(
        'layoutPadding',
        'padding',
        'spacing',
        pads.map((k) => ({ k, v: Number(pad[k]) })),
        PAD_NAME,
      );
    }
  }
  return out;
}

/** A flex row only uses columnGap (rowGap only when wrapping), a column the opposite. */
function relevantGap(s: Rec, k: 'rowGap' | 'columnGap'): boolean {
  if (s['layout'] !== 'flex') return true;
  const dir = String(s['layoutFlexDir'] ?? 'row');
  const row = dir.startsWith('row');
  const wraps = s['layoutWrapType'] === 'wrap';
  return row ? k === 'columnGap' || wraps : k === 'rowGap' || wraps;
}

/** The non-blank leaves of a text, cascaded (what the text checks compare). */
export function visibleLeaves(s: Rec) {
  return textLeaves(s).filter((l) => l.text.replace(/[\s ​]/g, ''));
}

function textSites(idx: TokenIndexes, s: Rec, site: (v: Omit<ValueSite, 'shape'>) => void): void {
  const leaves = visibleLeaves(s);
  if (!leaves.length) return;
  const typoBound = !!tokenOf(s, 'typography');
  if (!typoBound) {
    const free = leaves.filter((l) => !l.typographyRefId);
    const allFree = free.length === leaves.length;
    const unbound = [
      !tokenOf(s, 'fontSize') ? 'fontSize' : null,
      !tokenOf(s, 'fontFamily') ? 'fontFamily' : null,
      !tokenOf(s, 'fontWeight') ? 'fontWeight' : null,
    ].filter((x): x is string => !!x);
    const keyOf = (l: (typeof leaves)[number]) =>
      typoKey(l.fontSize, l.fontFamily ?? 'sourcesanspro', l.fontWeight);
    const keys = new Set(free.map(keyOf));
    const sizes = new Set(leaves.map((l) => num(l.fontSize)));
    const seen = new Set<string>();
    for (const l of free) {
      const family = l.fontFamily ?? 'sourcesanspro';
      const key = keyOf(l);
      if (seen.has(key)) continue;
      seen.add(key);
      if (!unbound.length) continue;
      const what = `typography ${num(l.fontSize)}px ${family} ${l.fontWeight}`;
      if (hasKind(idx, 'typography')) {
        site({
          attr: 'typography',
          what,
          kind: 'typography',
          key,
          keys: ['typography'],
          whole: allFree && keys.size === 1 && unbound.length === 3,
        });
      } else if (unbound.includes('fontSize')) {
        site({
          attr: 'fontSize',
          what: `font size ${num(l.fontSize)}px`,
          kind: 'fontSize',
          key: num(l.fontSize),
          keys: ['fontSize'],
          whole: allFree && sizes.size === 1,
        });
      }
    }
  }
  if (!tokenOf(s, 'fill')) {
    const seen = new Set<string>();
    const colours = leaves.map((l) => {
      const top = l.fills?.[l.fills.length - 1];
      const c = solid(top, 'fillColor', 'fillOpacity');
      return c && !top?.['fillColorRefId'] && l.fills?.length === 1 ? c : null;
    });
    for (const l of leaves) {
      const top = l.fills?.[l.fills.length - 1];
      const c = solid(top, 'fillColor', 'fillOpacity');
      if (!c || top?.['fillColorRefId']) continue;
      const key = colorKey(c.hex, c.opacity);
      if (seen.has(key)) continue;
      seen.add(key);
      site({
        attr: 'fill',
        what: `text colour ${showColor(c)}`,
        kind: 'color',
        key,
        keys: ['fill'],
        whole: colours.every((x) => x && colorKey(x.hex, x.opacity) === key),
        color: c,
      });
    }
  }
}
