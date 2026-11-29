/**
 * `link-matching`: bind the hand-set values that already equal a token (or a
 * library colour / typography) to it, in one plan. The values are the ones
 * lint's `untokenized-value` reports and the matching is lint's own
 * (`lint/untokenized.ts`: same value sites, same token indexes, same theme
 * rule), so whatever lint offers as a single `fix` is what gets linked.
 *
 * A value is linked only when the link changes nothing visible:
 *   - exactly one token holds it under every theme the user can switch to
 *     (several → `ambiguous`, listed; another value in some theme →
 *     `theme-specific`, listed);
 *   - it is the whole attribute (one text colour, one typography, one radius
 *     value…; else `mixed`);
 *   - a typography token also has the text's style, line height, letter
 *     spacing, case and decoration (else `differs`).
 * A translucent paint whose opaque colour is a token is listed
 * (`translucent`), not linked: Penpot's colour token sets the opacity too.
 * Without a token: a library colour of exactly that colour / opacity, or a
 * library typography every run of the text already has (family, size,
 * weight, style, line height, letter spacing, case), is linked instead.
 * Shapes inside component copies, hidden layers and values already bound
 * (token, library ref) are never touched.
 */
import type { LibraryColor, Typography } from '@penpot-tools/converter/types';
import type { FontCatalog } from '@penpot-tools/penpot-text';
import type { Selector } from '../find/index.ts';
import { linkTypographyInto, runLibraryOp } from '../library/ops.ts';
import { LintContext, type Rec } from '../lint/context.ts';
import {
  buildTokenIndexes,
  colorKey,
  familyKey,
  matchToken,
  numKey,
  translucentMatch,
  valueSites,
  visibleLeaves,
  weightKey,
  type Kind,
  type ValueSite,
} from '../lint/untokenized.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import { applyTokenInto, resolveTargets } from './apply.ts';
import { TYPOGRAPHY_KEYS } from './attributes.ts';
import { PlanBuilder, type TokenWritePlan } from './plan.ts';
import {
  parseFontWeightToken,
  resolveTokens,
  type ResolvedToken,
  type ResolvedTypography,
} from './resolve.ts';

/** What `link-matching` may link (`kinds`). `typography` covers typography tokens and library typographies. */
export type LinkKind = 'color' | 'radius' | 'spacing' | 'stroke-width' | 'typography' | 'font-size';

export const LINK_KINDS: readonly LinkKind[] = [
  'color',
  'radius',
  'spacing',
  'stroke-width',
  'typography',
  'font-size',
];

const KIND: Record<Kind, LinkKind | null> = {
  color: 'color',
  radius: 'radius',
  spacing: 'spacing',
  strokeWidth: 'stroke-width',
  typography: 'typography',
  fontSize: 'font-size',
  fontFamily: null,
  fontWeight: null,
};

export interface LinkMatchingOp {
  /** Page to work on (default: the page of the first id, else the first page). */
  pageId?: Uuid;
  /** Subtrees to link (default: the whole page). */
  shapeIds?: Uuid[];
  /** Or the subtrees of the shapes a selector matches. */
  selector?: Selector;
  /** Default: every kind. */
  kinds?: LinkKind[];
  /** Also link library colours / typographies when no token holds the value. Default true. */
  library?: boolean;
}

export interface LinkedValue {
  shapeId: Uuid;
  name: string;
  /** `fill #3366ff`, `typography 16px Inter 400`… */
  what: string;
  /** `{color.action}`, `typography "Brand / H1"`, `colour "Brand / Ink"`. */
  to: string;
  /** What kind of value it is (`spacing`, `color`, …). */
  kind?: LinkKind;
  /**
   * Linked to a token that holds the value in every theme, while theme
   * aliases (`color.accent`) hold it in the active theme only: the link will
   * not follow a theme switch or an edit of those aliases.
   */
  alsoThemed?: { value: string; tokens: string[] };
}

export interface UnlinkedValue {
  shapeId: Uuid;
  name: string;
  what: string;
  /**
   * `ambiguous`: several tokens / assets hold the value · `theme-specific`:
   * tokens hold it in the active theme only · `mixed`: the layer has
   * several values there · `differs`: a typography token with the same font
   * and size but another line height, spacing, case or style ·
   * `translucent`: a paint with opacity whose opaque colour is a token (a
   * colour token would set the opacity to its own).
   */
  reason: 'ambiguous' | 'theme-specific' | 'mixed' | 'differs' | 'translucent';
  /** The tokens (`{name}`) or assets (`"path / name"`) involved. */
  candidates: string[];
}

export interface LinkReport {
  linked: LinkedValue[];
  skipped: UnlinkedValue[];
  /** One line: `linked 23 values: {color.action} ×12, …; 3 ambiguous: …`. */
  summary: string;
}

export interface LinkMatchingPlan extends TokenWritePlan {
  link: LinkReport;
}

export interface LinkMatchingOptions {
  catalog?: FontCatalog;
}

export function planLinkMatching(
  file: ReplicaFile,
  op: LinkMatchingOp = {},
  opts: LinkMatchingOptions = {},
): LinkMatchingPlan {
  const b = new PlanBuilder(file);
  const link = linkMatchingInto(b, op, opts);
  return { ...b.finish(), link };
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.001;
const numOr = (v: unknown, d: number) => {
  const n = parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : d;
};
const str = (v: unknown, d: string) => (v === undefined || v === null || v === '' ? d : String(v));
const assetName = (a: { name: string; path?: string | null }) =>
  `"${a.path ? `${a.path} / ${a.name}` : a.name}"`;

type Leaves = ReturnType<typeof visibleLeaves>;

/** A typography token also matches what the lint key does not compare. */
function typographyTokenFits(t: ResolvedToken | undefined, leaves: Leaves): boolean {
  const v = t?.resolved as ResolvedTypography | undefined;
  if (!v || typeof v !== 'object') return false;
  const w = v.fontWeight !== undefined ? parseFontWeightToken(v.fontWeight) : null;
  const deco = v.textDecoration === 'strike-through' ? 'line-through' : v.textDecoration;
  return leaves.every((l) => {
    const st = l.style;
    if (w && (w.style ?? 'normal') !== str(st['fontStyle'], 'normal')) return false;
    if (v.lineHeight !== undefined && !near(v.lineHeight, numOr(st['lineHeight'], 1.2)))
      return false;
    if (v.letterSpacing !== undefined && !near(v.letterSpacing, numOr(st['letterSpacing'], 0)))
      return false;
    if (v.textCase !== undefined && v.textCase !== str(st['textTransform'], 'none')) return false;
    if (deco !== undefined && deco !== str(st['textDecoration'], 'none')) return false;
    return true;
  });
}

/** Every run of the text has the library typography's values. */
function typographyFits(t: Typography, leaves: Leaves): boolean {
  return leaves.every((l) => {
    const st = l.style;
    const font =
      st['fontId'] && t.fontId
        ? st['fontId'] === t.fontId
        : familyKey(str(st['fontFamily'], 'sourcesanspro')) === familyKey(t.fontFamily);
    return (
      font &&
      near(l.fontSize, numOr(t.fontSize, 14)) &&
      weightKey(l.fontWeight) === weightKey(t.fontWeight ?? '400') &&
      str(st['fontStyle'], 'normal') === str(t.fontStyle, 'normal') &&
      near(numOr(st['lineHeight'], 1.2), numOr(t.lineHeight, 1.2)) &&
      near(numOr(st['letterSpacing'], 0), numOr(t.letterSpacing, 0)) &&
      str(st['textTransform'], 'none') === str(t.textTransform, 'none')
    );
  });
}

export function linkMatchingInto(
  b: PlanBuilder,
  op: LinkMatchingOp,
  opts: LinkMatchingOptions = {},
): LinkReport {
  const linked: LinkedValue[] = [];
  const skipped: UnlinkedValue[] = [];
  const done = (): LinkReport => ({ linked, skipped, summary: summarize(linked, skipped) });
  const unknown = (op.kinds ?? []).filter((k) => !LINK_KINDS.includes(k));
  if (unknown.length)
    b.fail(`unknown kind(s) ${unknown.join(', ')} (kinds: ${LINK_KINDS.join(', ')})`);
  const kinds = new Set<LinkKind>(op.kinds?.length ? op.kinds : LINK_KINDS);
  const library = op.library !== false;

  const pages = b.work.data.pages;
  const pageId =
    op.pageId ?? pages.find((p) => op.shapeIds?.length && b.shape(p, op.shapeIds[0]!)) ?? pages[0];
  if (!pageId) b.fail('the file has no page');
  let rootIds: Uuid[] | undefined;
  if (op.shapeIds?.length || op.selector) {
    rootIds = resolveTargets(b, {
      pageId,
      ...(op.shapeIds ? { shapeIds: op.shapeIds } : {}),
      ...(op.selector ? { selector: op.selector } : {}),
      expandGroups: false,
    }).map((t) => t.id);
    if (!rootIds.length) {
      b.warn('link-matching: no shapes matched; nothing linked');
      return done();
    }
  }

  const ctx = new LintContext(b.work, pageId, rootIds);
  const idx = buildTokenIndexes(ctx);
  // Read everything first: the links below edit the working copy.
  const sites = valueSites(ctx, idx);
  // As the lint indexes: the active sets, else every set.
  const active = resolveTokens(b.work);
  const resolved = active.size ? active : resolveTokens(b.work, { scope: 'all' });
  const colors = library
    ? (Object.values(b.work.data.colors ?? {}) as LibraryColor[]).filter(
        (c) => typeof c.color === 'string' && !c.gradient && !c.image,
      )
    : [];
  const typographies = library
    ? (Object.values(b.work.data.typographies ?? {}) as Typography[])
    : [];
  const catalog = opts.catalog ? { catalog: opts.catalog } : {};

  const id = (s: Rec) => String(s['id']) as Uuid;
  const name = (s: Rec) => String(s['name'] ?? '');
  const linkedTypo = new Set<string>();
  const skip = (site: ValueSite, reason: UnlinkedValue['reason'], candidates: string[]) =>
    skipped.push({
      shapeId: id(site.shape),
      name: name(site.shape),
      what: site.what,
      reason,
      candidates,
    });
  const linkToken = (site: ValueSite, token: string, themed: readonly string[]) => {
    applyTokenInto(
      b,
      { pageId, shapeIds: [id(site.shape)], token, attributes: site.keys, expandGroups: false },
      catalog,
    );
    const value = idx.current.byName[site.kind].get(token)?.show;
    linked.push({
      shapeId: id(site.shape),
      name: name(site.shape),
      what: site.what,
      to: `{${token}}`,
      ...(KIND[site.kind] ? { kind: KIND[site.kind]! } : {}),
      ...(themed.length && value ? { alsoThemed: { value, tokens: [...themed] } } : {}),
    });
  };

  /** Library typography of a text: `linked`, `ambiguous` (listed) or `none`. */
  const libraryTypography = (site: ValueSite): 'linked' | 'listed' | 'none' => {
    const s = site.shape;
    if (!library || !kinds.has('typography') || !typographies.length) return 'none';
    if (linkedTypo.has(id(s))) return 'listed';
    const applied = (s['appliedTokens'] as Rec | undefined) ?? {};
    if ((TYPOGRAPHY_KEYS as readonly string[]).some((k) => applied[k])) return 'none';
    const leaves = visibleLeaves(s);
    if (!leaves.length || leaves.some((l) => l.typographyRefId)) return 'none';
    const fits = typographies.filter((t) => typographyFits(t, leaves));
    if (fits.length === 1) {
      linkTypographyInto(b, pageId, id(s), fits[0]!);
      linkedTypo.add(id(s));
      linked.push({
        shapeId: id(s),
        name: name(s),
        what: site.what,
        to: `typography ${assetName(fits[0]!)}`,
        kind: 'typography',
      });
      return 'linked';
    }
    if (fits.length > 1) {
      linkedTypo.add(id(s));
      skip(site, 'ambiguous', fits.map(assetName));
      return 'listed';
    }
    return 'none';
  };

  for (const site of sites) {
    const kind = KIND[site.kind];
    const typoSite = site.attr === 'typography' || site.attr === 'fontSize';
    if (typoSite && linkedTypo.has(id(site.shape))) continue;
    // A library typography binds more than a font-size token: try it first.
    if (site.attr === 'fontSize' && libraryTypography(site) !== 'none') continue;
    if (!kind || !kinds.has(kind)) continue;
    const m = matchToken(idx, site.kind, site.key);
    if (m.stable.length && !site.whole) {
      skip(
        site,
        'mixed',
        m.stable.map((n) => `{${n}}`),
      );
      continue;
    }
    let stable = m.stable;
    if (site.attr === 'typography' && stable.length) {
      const leaves = visibleLeaves(site.shape);
      const fit = stable.filter((n) => typographyTokenFits(resolved.get(n), leaves));
      if (!fit.length) {
        if (libraryTypography(site) === 'none')
          skip(
            site,
            'differs',
            stable.map((n) => `{${n}}`),
          );
        continue;
      }
      stable = fit;
    }
    // An alias chain (`color.action = {color.blue.500}`) is not ambiguous:
    // link the alias. A typography fit filter may have narrowed `stable`.
    const pick =
      stable.length === 1 ? stable[0] : m.pick && stable.includes(m.pick) ? m.pick : undefined;
    if (pick) {
      linkToken(site, pick, m.themed);
      if (typoSite) linkedTypo.add(id(site.shape));
      continue;
    }
    if (stable.length > 1) {
      skip(
        site,
        'ambiguous',
        stable.map((n) => `{${n}}`),
      );
      continue;
    }
    if (m.matches.length) {
      skip(
        site,
        'theme-specific',
        m.matches.map((n) => `{${n}}`),
      );
      continue;
    }
    if (site.attr === 'typography') {
      libraryTypography(site);
      continue;
    }
    // No token: a library colour of exactly that value.
    const opaque = translucentMatch(idx, site);
    if (site.kind === 'color' && site.color && site.whole) {
      const key = colorKey(site.color.hex, site.color.opacity);
      const fits = colors.filter((c) => colorKey(String(c.color), c.opacity ?? 1) === key);
      if (!fits.length && opaque) skip(site, 'translucent', [`{${opaque}}`]);
      else if (fits.length === 1) {
        runLibraryOp(
          b,
          {
            op: 'apply-color',
            color: fits[0]!.id,
            to: site.attr === 'strokeColor' ? 'stroke' : 'fill',
            index: 0,
            pageId,
            shapeIds: [id(site.shape)],
            expandGroups: false,
          },
          opts.catalog,
        );
        linked.push({
          shapeId: id(site.shape),
          name: name(site.shape),
          what: site.what,
          to: `colour ${assetName(fits[0]!)}`,
          kind: 'color',
        });
      } else if (fits.length > 1) skip(site, 'ambiguous', fits.map(assetName));
    }
  }
  // Texts without any typography site (no font tokens in the file) can still match a library typography.
  if (library && kinds.has('typography') && typographies.length) {
    const withSite = new Set(
      sites.filter((s) => s.attr === 'typography' || s.attr === 'fontSize').map((s) => id(s.shape)),
    );
    for (const s of ctx.scope) {
      if (s['type'] !== 'text' || ctx.inCopy(s) || ctx.invisible(s) || withSite.has(id(s)))
        continue;
      const leaves = visibleLeaves(s);
      if (!leaves.length) continue;
      const l = leaves[0]!;
      libraryTypography({
        shape: s,
        attr: 'typography',
        what: `typography ${numKey(l.fontSize)}px ${l.fontFamily ?? 'sourcesanspro'} ${l.fontWeight}`,
        kind: 'typography',
        key: undefined,
        keys: [],
        whole: true,
      });
    }
  }
  return done();
}

const LIST_MAX = 8;

/** `linked 23 values: {color.action} ×12, …; 3 ambiguous: "Card" fill #ffffff ({a}, {b}); …`. */
export function summarize(
  linked: readonly LinkedValue[],
  skipped: readonly UnlinkedValue[],
): string {
  const parts: string[] = [];
  if (linked.length) {
    const by = new Map<string, number>();
    for (const l of linked) by.set(l.to, (by.get(l.to) ?? 0) + 1);
    const top = [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    parts.push(
      `linked ${linked.length} value${linked.length === 1 ? '' : 's'}: ${top
        .slice(0, LIST_MAX)
        .map(([to, n]) => `${to} ×${n}`)
        .join(', ')}${top.length > LIST_MAX ? `, +${top.length - LIST_MAX} more` : ''}`,
    );
  } else parts.push('linked nothing');
  const themed = new Map<string, { tokens: string[]; layers: Set<Uuid> }>();
  for (const l of linked) {
    if (!l.alsoThemed) continue;
    const e = themed.get(l.alsoThemed.value) ?? { tokens: l.alsoThemed.tokens, layers: new Set() };
    e.layers.add(l.shapeId);
    themed.set(l.alsoThemed.value, e);
  }
  if (themed.size) {
    const list = [...themed]
      .sort((a, b) => b[1].layers.size - a[1].layers.size)
      .slice(0, LIST_MAX)
      .map(
        ([v, e]) =>
          `${v}=${e.tokens
            .slice(0, 3)
            .map((t) => `{${t}}`)
            .join('/')} (${e.layers.size} layer${e.layers.size === 1 ? '' : 's'})`,
      );
    parts.push(
      `also equal theme aliases: ${list.join(', ')}${
        themed.size > LIST_MAX ? `, +${themed.size - LIST_MAX} more` : ''
      }: relink with tokens apply if they should follow the theme`,
    );
  }
  const LABEL: Record<UnlinkedValue['reason'], string> = {
    ambiguous: 'ambiguous (several match: apply one)',
    'theme-specific': 'theme-specific (match in the active theme only)',
    mixed: 'mixed (several values in the layer)',
    differs: 'typography token differs (line height, spacing, case or style)',
    translucent:
      "translucent, not linked (a colour token would set the paint's opacity to 100%; a token with that alpha links)",
  };
  for (const reason of [
    'ambiguous',
    'theme-specific',
    'mixed',
    'differs',
    'translucent',
  ] as const) {
    const list = skipped.filter((s) => s.reason === reason);
    if (!list.length) continue;
    parts.push(
      `${list.length} ${LABEL[reason]}: ${list
        .slice(0, LIST_MAX)
        .map((s) => `"${s.name}" ${s.what} (${s.candidates.slice(0, 4).join(', ')})`)
        .join('; ')}${list.length > LIST_MAX ? `; +${list.length - LIST_MAX} more` : ''}`,
    );
  }
  return parts.join('; ');
}
