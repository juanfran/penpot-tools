/**
 * Put `appliedTokens` on the built shapes: each element's own claims go on
 * its own shape, inherited text claims (`color`, `font-*`, `line-height`, …)
 * on every text at or below the element that declared them, as CSS
 * inheritance does. A synthesized chip text (`build/chip-split.ts`) takes the
 * chip's text properties; its board keeps the box ones.
 */
import type { Uuid } from '@penpot-tools/converter/types';
import { parseCssColor } from '@penpot-tools/penpot-geom';
import type { MeasuredNode, TextRun, TokenStyleSource } from '../types';
import {
  tokenClaimsOfCascade,
  TEXT_TOKEN_ATTRS,
  type StyleClaims,
  type TokenClaim,
} from './extract';
import { COLOR_SLOTS, DATA_TOKENS_ATTR, dataTokenClaims } from './data-tokens';
import { TokenLinker, type TokenCatalog } from './link';

/** Atomic text token keys a typography token replaces. */
const TYPOGRAPHY_ATOMIC = TEXT_TOKEN_ATTRS.filter((k) => k !== 'fill');

/** Every leaf of a text content painted with `paint`. */
function withTextFill(content: unknown, paint: Rec): unknown {
  const visit = (n: unknown): unknown => {
    if (!n || typeof n !== 'object') return n;
    const o = { ...(n as Rec) };
    if (typeof o['text'] === 'string') o['fills'] = [{ ...paint }];
    if (Array.isArray(o['children'])) o['children'] = (o['children'] as unknown[]).map(visit);
    return o;
  };
  return visit(content);
}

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
  if (!real.some((r) => r.inlineStyles?.length || r.tokenSources?.length)) return base;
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
    const sources: readonly TokenStyleSource[] =
      r.tokenSources ?? (r.inlineStyles ?? []).map((inline) => ({ inline }));
    for (const src of sources) {
      const c = tokenClaimsOfCascade(src.rules, src.inline);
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
  const shapeOf = (n: MeasuredNode) => {
    const id = nodeToShape.get(n.index);
    return id ? byId.get(id) : undefined;
  };
  const own = new Map<number, StyleClaims>();
  /** `data-tokens` claims: after the CSS ones (they win), a text's own ones after its runs'. */
  const dataOwn = new Map<number, StyleClaims>();
  const ownOf = (n: MeasuredNode): StyleClaims => {
    let c = own.get(n.index);
    if (!c) {
      c = n._chipSplitChild
        ? { box: [], text: [] }
        : tokenClaimsOfCascade(n.ruleStyles, n.inlineStyle ?? '');
      const dt = n._chipSplitChild ? undefined : n.dataAttrs[DATA_TOKENS_ATTR];
      if (dt) {
        const d = dataTokenClaims(dt, shapeOf(n)?.type === 'text', input.warnFor(n));
        dataOwn.set(n.index, d);
        c = { box: [...c.box, ...d.box], text: c.text };
      }
      own.set(n.index, c);
    }
    return c;
  };
  const dataTextOf = (n: MeasuredNode) => (ownOf(n), dataOwn.get(n.index)?.text ?? []);
  const inherited = new Map<number, TokenClaim[]>();
  const textOf = (n: MeasuredNode): TokenClaim[] => {
    let c = inherited.get(n.index);
    if (!c) {
      const parent = n.parentIndex !== null ? nodes[n.parentIndex] : undefined;
      const isText = shapeOf(n)?.type === 'text';
      c = [...(parent ? textOf(parent) : []), ...ownOf(n).text, ...(isText ? [] : dataTextOf(n))];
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
      // its own data-tokens apply to every run (Penpot's apply-token)
      claims = [...claims, ...textClaims, ...dataTextOf(node)];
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
    // data-tokens colours: written on the shape now that its kind is known
    for (const c of claims) {
      if (c.prop !== 'data-tokens' || !c.ref || !COLOR_SLOTS.has(c.attrs[0] ?? '')) continue;
      const attr = c.attrs[0]!;
      const token = linker.find(c.ref.css);
      if (!token || applied[attr] !== token.name) continue;
      const color = token.value ? parseCssColor(token.value) : null;
      if (!color) {
        warn(
          `data-tokens "${attr}:${token.name}": linked, but its value ${token.value ?? '(none)'} is not a colour import can write`,
        );
        continue;
      }
      const paint = { fillColor: color.hex.toLowerCase(), fillOpacity: color.alpha };
      if (attr === 'fill') {
        if (isText) shape['content'] = withTextFill(shape['content'], paint);
        else shape['fills'] = [paint];
      } else {
        const strokes = shape['strokes'] as Rec[] | undefined;
        if (!strokes?.length) {
          delete applied[attr];
          warn(
            `data-tokens "strokeColor:${token.name}" not linked: the layer has no stroke (give it a border)`,
          );
        } else
          shape['strokes'] = strokes.map((st, i) =>
            i === 0
              ? { ...st, strokeColor: paint.fillColor, strokeOpacity: paint.fillOpacity }
              : st,
          );
      }
    }
    if (Object.keys(applied).length) {
      const next: Rec = { ...(shape['appliedTokens'] as Rec | undefined), ...applied };
      // a typography token excludes the atomic text ones (Penpot's apply-token)
      if (applied['typography']) for (const k of TYPOGRAPHY_ATOMIC) delete next[k];
      shape['appliedTokens'] = next;
    }
  }
  return [...linker.referenced];
}
