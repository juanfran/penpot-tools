/**
 * Put `appliedTokens` on the built shapes: each element's own claims go on
 * its own shape, inherited text claims (`color`, `font-*`, `line-height`, …)
 * on every text at or below the element that declared them, as CSS
 * inheritance does. A synthesized chip text (`build/chip-split.ts`) takes the
 * chip's text properties; its board keeps the box ones.
 */
import type { Uuid } from '@penpot-tools/converter/types';
import type { MeasuredNode, TextRun } from '../types';
import {
  tokenClaimsInInlineStyle,
  TEXT_TOKEN_ATTRS,
  type StyleClaims,
  type TokenClaim,
} from './extract';
import { TokenLinker, type TokenCatalog } from './link';

type Rec = Record<string, unknown>;

/** Box attributes a text shape can carry (its fills/strokes come from the text, not a box). */
const TEXT_BOX_ATTRS = new Set([
  'width',
  'height',
  'layoutItemMinW',
  'layoutItemMaxW',
  'layoutItemMinH',
  'layoutItemMaxH',
  'm1',
  'm2',
  'm3',
  'm4',
  'opacity',
  'rotation',
]);

/** Content key each text attribute is stored under (to check it is the same on every run). */
const CONTENT_KEY: Record<string, string> = {
  fill: 'fills',
  fontSize: 'fontSize',
  fontFamily: 'fontFamily',
  fontWeight: 'fontWeight',
  lineHeight: 'lineHeight',
  letterSpacing: 'letterSpacing',
  textCase: 'textTransform',
  textDecoration: 'textDecoration',
};

function contentValues(content: unknown, key: string): Set<string> {
  const out = new Set<string>();
  const visit = (n: unknown, para: Rec | null) => {
    if (!n || typeof n !== 'object') return;
    const o = n as Rec;
    const isPara = o['type'] === 'paragraph';
    if (typeof o['text'] === 'string') {
      if ((o['text'] as string).length === 0) return;
      const v = o[key] ?? (isPara ? undefined : para?.[key]);
      out.add(JSON.stringify(v ?? null));
      return;
    }
    for (const c of (o['children'] as unknown[]) ?? []) visit(c, isPara ? o : para);
  };
  visit(content, null);
  return out;
}

function hasBorder(node: MeasuredNode): boolean {
  const cs = node.computedStyle as unknown as Record<string, string | undefined>;
  return ['Top', 'Right', 'Bottom', 'Left'].some((s) => {
    const w = parseFloat(cs[`border${s}Width`] ?? '0') || 0;
    const style = cs[`border${s}Style`] ?? cs['borderTopStyle'];
    return w > 0 && style !== 'none' && style !== 'hidden';
  });
}

/**
 * Text claims of a text whose runs carry inline styles of their own (merged
 * `<p>`s, inline `<span>`s): Penpot holds one token per text attribute, so a
 * token is linked only when every run ends up with it; one that only part of
 * the runs have is reported (never dropped silently).
 */
function runClaims(
  base: TokenClaim[],
  runs: readonly TextRun[] | undefined,
  warn: (w: string) => void,
): TokenClaim[] {
  const real = (runs ?? []).filter((r) => r.text && r.text !== '\n');
  if (!real.some((r) => r.inlineStyles?.length)) return base;
  const out: TokenClaim[] = base.filter((c) => c.ref && !c.attrs.length);
  const reported = new Set<string>();
  const report = (c: TokenClaim, why: string) => {
    const k = `${c.ref!.css}|${c.prop}`;
    if (reported.has(k)) return;
    reported.add(k);
    warn(
      `--${c.ref!.css} (${c.prop}) on part of the text is not linked: ${why}; the value was used`,
    );
  };
  const perRun = real.map((r) => {
    const list = [...base];
    for (const st of r.inlineStyles ?? []) {
      const c = tokenClaimsInInlineStyle(st);
      for (const b of c.box) if (b.ref) report(b, 'a run of a text cannot carry a box token');
      list.push(...c.text);
    }
    return list;
  });
  for (const list of perRun)
    for (const c of list)
      if (c.ref && !c.attrs.length && !out.includes(c)) {
        out.push(c);
      }
  for (const attr of TEXT_TOKEN_ATTRS) {
    const finals = perRun.map((list) =>
      [...list].reverse().find((c) => c.attrs.includes(attr) || c.clears?.includes(attr)),
    );
    const key = (c: TokenClaim | undefined) =>
      !c ? 'none' : c.ref && c.attrs.length ? `ref:${c.ref.css}` : 'literal';
    const keys = new Set(finals.map(key));
    const first = finals[0];
    if (keys.size === 1) {
      if (first?.ref && first.attrs.length) out.push({ ...first, attrs: [attr] });
      continue;
    }
    for (const f of finals)
      if (f?.ref && f.attrs.length)
        report(f, 'Penpot links a text token to every run and the other runs have another value');
  }
  return out;
}

export interface LinkTreeTokensInput {
  nodes: readonly MeasuredNode[];
  nodeToShape: ReadonlyMap<number, Uuid>;
  byId: ReadonlyMap<Uuid, Rec & { id: Uuid; type: string }>;
  catalog?: TokenCatalog;
  warnFor: (n: MeasuredNode) => (w: string) => void;
}

/** Sets `appliedTokens` on the shapes; returns the distinct token names linked. */
export function linkTreeTokens(input: LinkTreeTokensInput): string[] {
  const { nodes, nodeToShape, byId } = input;
  const linker = new TokenLinker(input.catalog);
  const own = new Map<number, StyleClaims>();
  const ownOf = (n: MeasuredNode): StyleClaims => {
    let c = own.get(n.index);
    if (!c) {
      c = n._chipSplitChild ? { box: [], text: [] } : tokenClaimsInInlineStyle(n.inlineStyle ?? '');
      own.set(n.index, c);
    }
    return c;
  };
  const inherited = new Map<number, TokenClaim[]>();
  const textOf = (n: MeasuredNode): TokenClaim[] => {
    let c = inherited.get(n.index);
    if (!c) {
      const parent = n.parentIndex !== null ? nodes[n.parentIndex] : undefined;
      c = [...(parent ? textOf(parent) : []), ...ownOf(n).text];
      inherited.set(n.index, c);
    }
    return c;
  };

  for (const node of nodes) {
    const id = nodeToShape.get(node.index);
    const shape = id ? byId.get(id) : undefined;
    if (!shape) continue;
    const warn = input.warnFor(node);
    const isText = shape.type === 'text';
    const isImage = Array.isArray(shape['fills'])
      ? (shape['fills'] as Rec[]).some((f) => f && f['fillImage'])
      : false;
    let claims = ownOf(node).box;
    if (isText) {
      claims = claims.filter((c) => c.attrs.every((a) => TEXT_BOX_ATTRS.has(a)));
      const textClaims = runClaims(textOf(node), node.textRuns, warn).filter((c) => {
        if (!c.ref || !c.attrs.length) return true;
        const attr = c.attrs[0]!;
        if (!(TEXT_TOKEN_ATTRS as readonly string[]).includes(attr)) return true;
        if (contentValues(shape['content'], CONTENT_KEY[attr]!).size <= 1) return true;
        warn(
          `--${c.ref.css} (${c.prop}) is not linked: Penpot applies a text token to every run and this text has runs with other values; the value was used`,
        );
        return false;
      });
      claims = [...claims, ...textClaims];
    } else if (isImage) {
      claims = claims.filter((c) => !c.attrs.includes('fill'));
    }
    if (!claims.length) continue;
    const parent = byId.get(shape['parentId'] as Uuid);
    const linked = linker.link(
      claims,
      {
        type: shape.type,
        layout: shape['layout'],
        parentHasLayout: !!parent?.['layout'],
        hasBorder: hasBorder(node),
      },
      warn,
    );
    const applied: Record<string, string> = {};
    for (const [attr, name] of linked) if (name) applied[attr] = name;
    if (Object.keys(applied).length) shape['appliedTokens'] = applied;
    tokenPaddingInsideBorder(node, shape, applied, claims, warn);
  }
  return [...linker.referenced];
}

const PADDING_SIDES = [
  ['p1', 'Top'],
  ['p2', 'Right'],
  ['p3', 'Bottom'],
  ['p4', 'Left'],
] as const;

/**
 * `layoutPadding` is CSS padding + border (Penpot's strokes take no room).
 * A side linked to a spacing token stores the token's value instead: Penpot
 * (and penpot-edit's token propagation) re-applies that value on any token
 * change, and the markup patch / read-back treat a token padding the same
 * way. The content then sits a border width closer to the edge than in
 * Chromium: warned.
 */
function tokenPaddingInsideBorder(
  node: MeasuredNode,
  shape: Rec,
  applied: Record<string, string>,
  claims: readonly TokenClaim[],
  warn: (w: string) => void,
): void {
  const pad = shape['layoutPadding'] as Record<string, number> | undefined;
  if (!pad) return;
  const cs = node.computedStyle as unknown as Record<string, string | undefined>;
  const byToken = new Map<string, { value: number; border: number }>();
  for (const [key, side] of PADDING_SIDES) {
    if (!applied[key]) continue;
    const style = cs[`border${side}Style`] ?? cs['borderTopStyle'];
    const border =
      style === 'none' || style === 'hidden' ? 0 : parseFloat(cs[`border${side}Width`] ?? '0') || 0;
    if (!(border > 0)) continue;
    const value = Math.max(0, Math.round(((pad[key] ?? 0) - border) * 100) / 100);
    pad[key] = value;
    const css = claims.find((c) => c.ref && c.attrs.includes(key))?.ref?.css ?? applied[key]!;
    const prev = byToken.get(css);
    byToken.set(css, { value, border: Math.max(border, prev?.border ?? 0) });
  }
  if (!byToken.size) return;
  const vals = PADDING_SIDES.map(([k]) => pad[k]);
  shape['layoutPaddingType'] = vals.every((v) => v === vals[0]) ? 'simple' : 'multiple';
  for (const [css, { value, border }] of byToken)
    warn(
      `padding --${css} is linked to the token's ${value}px; Penpot's border takes no room, so the content sits ${border}px closer to the edge than in the browser`,
    );
}
