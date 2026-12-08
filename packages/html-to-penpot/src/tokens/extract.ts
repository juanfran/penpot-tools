/**
 * `var(--name)` references in an inline style → token claims on Penpot token
 * attributes (the keys of a shape's `appliedTokens`).
 *
 * Every declaration becomes one or more {@link TokenClaim}s, in source order:
 * a claim with a `ref` asks for a token, one without (a literal value) clears
 * whatever an earlier declaration claimed on the same attributes
 * (`padding: var(--s); padding-left: 4px` keeps the token on p1..p3 only).
 * Shorthands fan out the way CSS expands them (`padding`, `margin`,
 * `border-radius`, `border-width`, `gap`; `border` / `outline` split into a
 * colour and per-side widths). Which token, and whether its type fits the
 * attribute, is decided later by the linker (`tokens/link.ts`), which knows
 * the file's tokens.
 *
 * Attribute names are Penpot's (`types/token.cljc`; penpot-edit's
 * `tokens/attributes.ts`): `fill`, `strokeColor`, `strokeWidthTop/Right/
 * Bottom/Left`, `r1..r4` (TL, TR, BR, BL), `p1..p4` / `m1..m4` (top, right,
 * bottom, left), `rowGap`, `columnGap`, `width`, `height`, `layoutItemMin/MaxW/H`,
 * `opacity`, `rotation`, `shadow`, and the text ones (`fontSize`, …).
 */

export const STROKE_WIDTH_ATTRS = [
  'strokeWidthTop',
  'strokeWidthRight',
  'strokeWidthBottom',
  'strokeWidthLeft',
] as const;
const RADIUS = ['r1', 'r2', 'r3', 'r4'] as const;
const PADDING = ['p1', 'p2', 'p3', 'p4'] as const;
const MARGIN = ['m1', 'm2', 'm3', 'm4'] as const;
const SIDES = ['top', 'right', 'bottom', 'left'] as const;

/** Token attributes that live in a text's content (inherited CSS properties). */
export const TEXT_TOKEN_ATTRS = [
  'fill',
  'fontSize',
  'fontFamily',
  'fontWeight',
  'lineHeight',
  'letterSpacing',
  'textCase',
  'textDecoration',
] as const;

export interface TokenRef {
  /** Custom property name without the leading `--`, as written (escapes kept). */
  css: string;
  fallback?: string;
}

export interface TokenClaim {
  /** The CSS property it came from (for messages). */
  prop: string;
  /** Attributes the token goes on. Empty with a `ref`: the reference cannot be linked (`reason`). */
  attrs: readonly string[];
  /**
   * Alternative attributes when the token's type does not fit `attrs` (a
   * `border` component that is a colour or a width depending on the token).
   */
  alt?: readonly string[];
  /** Absent: a literal value (clears earlier claims on `attrs`). */
  ref?: TokenRef;
  /** Why a reference cannot be linked (with `attrs: []`). */
  reason?: string;
  /** Attributes an unlinkable value still sets (literally): earlier tokens on them are cleared. */
  clears?: readonly string[];
  /** Only valid when the element has no border (outline / ring shadow → stroke 0). */
  needsNoBorder?: boolean;
}

export interface StyleClaims {
  /** Claims on the element's own shape. */
  box: TokenClaim[];
  /** Claims of inherited text properties (go on the texts at and below the element). */
  text: TokenClaim[];
}

/** Split on top-level separators (spaces and/or commas), keeping `(...)` groups whole. */
export function splitCss(value: string, sep: 'space' | 'comma' = 'space'): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  let quote: string | null = null;
  for (const ch of value) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    const isSep = sep === 'space' ? /\s/.test(ch) : ch === ',';
    if (isSep && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const VAR_RE = /^var\(\s*--((?:[A-Za-z0-9_\-.]|\\.)+)\s*(?:,\s*([\s\S]*))?\)$/;

/** `var(--name[, fallback])` as a whole value, else null. */
export function parseVarRef(value: string): TokenRef | null {
  const m = VAR_RE.exec(value.trim());
  if (!m) return null;
  const fallback = m[2]?.trim();
  return fallback ? { css: m[1]!, fallback } : { css: m[1]! };
}

function hasVar(value: string): boolean {
  return /var\(\s*--/.test(value);
}

/** First `var(--…)` anywhere in the value (for messages). */
function firstVar(value: string): TokenRef | null {
  const i = value.search(/var\(\s*--/);
  if (i < 0) return null;
  let depth = 0;
  for (let j = i; j < value.length; j++) {
    if (value[j] === '(') depth++;
    else if (value[j] === ')' && --depth === 0) return parseVarRef(value.slice(i, j + 1));
  }
  return null;
}

const BORDER_STYLES = new Set([
  'none',
  'hidden',
  'dotted',
  'dashed',
  'solid',
  'double',
  'groove',
  'ridge',
  'inset',
  'outset',
]);

function isLength(s: string): boolean {
  return (
    /^-?[\d.]+(px|rem|em|pt|%)?$/.test(s) ||
    /^(thin|medium|thick)$/.test(s) ||
    s.startsWith('calc(')
  );
}

/** What a `border`-like component is: a colour, a width or a style. */
function componentKind(s: string): 'color' | 'width' | 'style' {
  if (BORDER_STYLES.has(s.toLowerCase())) return 'style';
  if (isLength(s)) return 'width';
  return 'color';
}

/** CSS 1–4 value expansion to top/right/bottom/left (padding, margin, border-width). */
function expandSides(parts: string[]): string[] | null {
  if (parts.length < 1 || parts.length > 4) return null;
  const [a, b = a, c = a, d = b] = parts as [string, string?, string?, string?];
  return [a, b!, c!, d!];
}

/** CSS `border-radius` expansion to TL, TR, BR, BL (r1..r4). */
function expandCorners(parts: string[]): string[] | null {
  if (parts.length < 1 || parts.length > 4) return null;
  const [a, b = a, c = a, d = b] = parts as [string, string?, string?, string?];
  return [a, b!, c!, d!];
}

/** One claim per value on its slot; a non-`var()` value with a nested var() cannot be linked. */
function perSlot(prop: string, values: string[], slots: readonly string[]): TokenClaim[] {
  return values.map((v, i) => valueClaim(prop, v, [slots[i]!]));
}

function valueClaim(prop: string, value: string, attrs: readonly string[]): TokenClaim {
  const ref = parseVarRef(value);
  if (ref) return { prop, attrs, ref };
  if (hasVar(value)) {
    const inner = firstVar(value);
    if (inner)
      return {
        prop,
        attrs: [],
        clears: attrs,
        ref: inner,
        reason: `a token can only be linked when it is the whole value (${value})`,
      };
  }
  return { prop, attrs };
}

/** `border` / `border-top` / `outline`: colour + width(s). */
function strokeShorthand(
  prop: string,
  value: string,
  widthAttrs: readonly string[],
  needsNoBorder: boolean,
): TokenClaim[] {
  const parts = splitCss(value);
  const extra = needsNoBorder ? { needsNoBorder } : {};
  const literalKinds = new Set(
    parts.filter((p) => !parseVarRef(p)).map((p) => componentKind(p.toLowerCase())),
  );
  // A shorthand resets what it does not name: clear both, then claim the components.
  const claims: TokenClaim[] = [
    { prop, attrs: ['strokeColor'], ...extra },
    { prop, attrs: widthAttrs, ...extra },
  ];
  for (const p of parts) {
    const ref = parseVarRef(p);
    if (!ref) {
      if (hasVar(p)) {
        const inner = firstVar(p);
        if (inner)
          claims.push({
            prop,
            attrs: [],
            ref: inner,
            reason: `a token can only be linked when it is a whole component (${p})`,
          });
        continue;
      }
      continue;
    }
    // Which component is the var? Its fallback says; else what is missing.
    const fk = ref.fallback ? componentKind(ref.fallback.toLowerCase()) : null;
    if (fk === 'color') {
      claims.push({ prop, attrs: ['strokeColor'], ref, ...extra });
    } else if (fk === 'width') {
      claims.push({ prop, attrs: widthAttrs, ref, ...extra });
    } else if (fk === 'style') {
      claims.push({ prop, attrs: [], ref, reason: 'border styles have no token type' });
    } else {
      // No fallback: a colour unless the literals already give one.
      const color = !literalKinds.has('color');
      claims.push({
        prop,
        attrs: color ? ['strokeColor'] : widthAttrs,
        alt: color ? widthAttrs : ['strokeColor'],
        ref,
        ...extra,
      });
    }
  }
  return claims;
}

/** `box-shadow`: one whole `var()` is a shadow token; a ring (`[inset] 0 0 0 N <c>`) is a stroke. */
function boxShadowClaims(value: string): TokenClaim[] {
  const prop = 'box-shadow';
  const whole = parseVarRef(value);
  if (whole) return [{ prop, attrs: ['shadow'], ref: whole }];
  if (!hasVar(value)) return [{ prop, attrs: ['shadow'] }];
  const layers = splitCss(value, 'comma');
  if (layers.length === 1) {
    const parts = splitCss(layers[0]!).filter((p) => p.toLowerCase() !== 'inset');
    const nums = parts.filter((p) => isLength(p) || parseVarRef(p)?.fallback?.match(/^[\d.]/));
    if (parts.length === 5 && nums.length >= 4) {
      const [x, y, blur, spread, color] = parts;
      if ([x, y, blur].every((n) => parseFloat(n!) === 0) && !hasVar(`${x}${y}${blur}`)) {
        const out: TokenClaim[] = [];
        const cref = parseVarRef(color!);
        out.push(
          cref
            ? { prop, attrs: ['strokeColor'], ref: cref, needsNoBorder: true }
            : { prop, attrs: ['strokeColor'], needsNoBorder: true },
        );
        const wref = parseVarRef(spread!);
        if (wref) out.push({ prop, attrs: STROKE_WIDTH_ATTRS, ref: wref, needsNoBorder: true });
        return out;
      }
    }
  }
  const inner = firstVar(value)!;
  return [
    {
      prop,
      attrs: [],
      ref: inner,
      reason: 'only a whole-value shadow token or a 0 0 0 ring colour can be linked',
    },
  ];
}

/** Claims of one declaration. */
function declarationClaims(prop: string, value: string): StyleClaims {
  const box: TokenClaim[] = [];
  const text: TokenClaim[] = [];
  const v = value.replace(/\s*!important\s*$/i, '').trim();
  const side = (p: string) => SIDES.indexOf(p as (typeof SIDES)[number]);
  let m: RegExpExecArray | null;
  switch (prop) {
    case 'background-color':
      box.push(valueClaim(prop, v, ['fill']));
      break;
    case 'background': {
      const ref = parseVarRef(v);
      if (ref) box.push({ prop, attrs: ['fill'], ref });
      else if (hasVar(v)) {
        const parts = splitCss(v);
        const vars = parts.filter((p) => parseVarRef(p));
        const painted = /gradient\(|url\(/i.test(v);
        if (vars.length === 1 && !painted)
          box.push({ prop, attrs: ['fill'], ref: parseVarRef(vars[0]!)! });
        else
          box.push({
            prop,
            attrs: [],
            ref: firstVar(v)!,
            reason: painted
              ? 'a token inside a gradient or image cannot be linked'
              : `a token can only be linked when it is the whole colour (${v})`,
          });
      } else box.push({ prop, attrs: ['fill'] });
      break;
    }
    case 'color':
      text.push(valueClaim(prop, v, ['fill']));
      break;
    case 'border':
      box.push(...strokeShorthand(prop, v, STROKE_WIDTH_ATTRS, false));
      break;
    case 'outline':
      box.push(...strokeShorthand(prop, v, STROKE_WIDTH_ATTRS, true));
      break;
    case 'border-color': {
      const parts = splitCss(v);
      const refs = parts.map(parseVarRef);
      if (parts.length === 1 || (refs[0] && refs.every((r) => r && r.css === refs[0]!.css)))
        box.push(valueClaim(prop, parts[0]!, ['strokeColor']));
      else if (hasVar(v))
        box.push({
          prop,
          attrs: [],
          ref: firstVar(v)!,
          reason: 'Penpot strokes have one colour; per-side colours cannot carry a token',
        });
      else box.push({ prop, attrs: ['strokeColor'] });
      break;
    }
    case 'outline-color':
      box.push({ ...valueClaim(prop, v, ['strokeColor']), needsNoBorder: true });
      break;
    case 'border-width': {
      const sides = expandSides(splitCss(v));
      if (sides) box.push(...perSlot(prop, sides, STROKE_WIDTH_ATTRS));
      break;
    }
    case 'outline-width':
      box.push({ ...valueClaim(prop, v, STROKE_WIDTH_ATTRS), needsNoBorder: true });
      break;
    case 'box-shadow':
      box.push(...boxShadowClaims(v));
      break;
    case 'border-radius': {
      const corners = expandCorners(splitCss(v.split('/')[0]!));
      if (corners) box.push(...perSlot(prop, corners, RADIUS));
      break;
    }
    case 'gap':
    case 'grid-gap': {
      const parts = splitCss(v);
      const [row, col = row] = parts;
      if (row) box.push(valueClaim(prop, row, ['rowGap']), valueClaim(prop, col!, ['columnGap']));
      break;
    }
    case 'row-gap':
    case 'grid-row-gap':
      box.push(valueClaim(prop, v, ['rowGap']));
      break;
    case 'column-gap':
    case 'grid-column-gap':
      box.push(valueClaim(prop, v, ['columnGap']));
      break;
    case 'padding':
    case 'margin': {
      const sides = expandSides(splitCss(v));
      if (sides) box.push(...perSlot(prop, sides, prop === 'padding' ? PADDING : MARGIN));
      break;
    }
    case 'width':
    case 'height':
      box.push(valueClaim(prop, v, [prop]));
      break;
    case 'min-width':
      box.push(valueClaim(prop, v, ['layoutItemMinW']));
      break;
    case 'max-width':
      box.push(valueClaim(prop, v, ['layoutItemMaxW']));
      break;
    case 'min-height':
      box.push(valueClaim(prop, v, ['layoutItemMinH']));
      break;
    case 'max-height':
      box.push(valueClaim(prop, v, ['layoutItemMaxH']));
      break;
    case 'opacity':
      box.push(valueClaim(prop, v, ['opacity']));
      break;
    case 'rotate':
      box.push(valueClaim(prop, v, ['rotation']));
      break;
    case 'transform': {
      const r = /^rotate\(\s*(var\([\s\S]*\))\s*\)$/.exec(v);
      if (r) box.push(valueClaim(prop, r[1]!, ['rotation']));
      else if (hasVar(v))
        box.push({
          prop,
          attrs: [],
          ref: firstVar(v)!,
          reason: 'only transform: rotate(var(--…)) can carry a token',
        });
      break;
    }
    case 'font-size':
      text.push(valueClaim(prop, v, ['fontSize']));
      break;
    case 'font-family':
      text.push(valueClaim(prop, v, ['fontFamily']));
      break;
    case 'font-weight':
      text.push(valueClaim(prop, v, ['fontWeight']));
      break;
    case 'line-height':
      text.push(valueClaim(prop, v, ['lineHeight']));
      break;
    case 'letter-spacing':
      text.push(valueClaim(prop, v, ['letterSpacing']));
      break;
    case 'text-transform':
      text.push(valueClaim(prop, v, ['textCase']));
      break;
    case 'text-decoration':
    case 'text-decoration-line':
      text.push(valueClaim(prop, v, ['textDecoration']));
      break;
    case 'font':
      if (hasVar(v))
        text.push({
          prop,
          attrs: [],
          ref: firstVar(v)!,
          reason: 'the font shorthand cannot carry a token; use font-size, font-family…',
        });
      break;
    default:
      if ((m = /^border-(top|right|bottom|left)$/.exec(prop))) {
        box.push(...strokeShorthand(prop, v, [STROKE_WIDTH_ATTRS[side(m[1]!)]!], false));
      } else if ((m = /^border-(top|right|bottom|left)-color$/.exec(prop))) {
        box.push(valueClaim(prop, v, ['strokeColor']));
      } else if ((m = /^border-(top|right|bottom|left)-width$/.exec(prop))) {
        box.push(valueClaim(prop, v, [STROKE_WIDTH_ATTRS[side(m[1]!)]!]));
      } else if ((m = /^border-(top|bottom)-(left|right)-radius$/.exec(prop))) {
        const idx = { 'top-left': 0, 'top-right': 1, 'bottom-right': 2, 'bottom-left': 3 }[
          `${m[1]}-${m[2]}` as 'top-left'
        ];
        box.push(valueClaim(prop, v, [RADIUS[idx]!]));
      } else if ((m = /^(padding|margin)-(top|right|bottom|left)$/.exec(prop))) {
        const slots = m[1] === 'padding' ? PADDING : MARGIN;
        box.push(valueClaim(prop, v, [slots[side(m[2]!)]!]));
      } else if (hasVar(v) && !prop.startsWith('--')) {
        box.push({
          prop,
          attrs: [],
          ref: firstVar(v)!,
          reason: `${prop} has no Penpot token attribute`,
        });
      }
  }
  return { box, text };
}

/** Split an inline style into declarations (`;` outside parentheses and quotes). */
function declarations(style: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = '';
  const flush = () => {
    const i = cur.indexOf(':');
    if (i > 0) {
      const prop = cur.slice(0, i).trim().toLowerCase();
      const value = cur.slice(i + 1).trim();
      if (prop && value) out.push([prop, value]);
    }
    cur = '';
  };
  for (const ch of style) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) {
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return out;
}

const IMPORTANT = /\s*!\s*important\s*$/i;

/**
 * Token claims of an element's cascade: the declarations of its matched
 * `<style>` rules (`rules`, lowest priority first: specificity, then source
 * order) and its inline style, read in the order CSS lets them win — rule
 * declarations, then inline ones, then `!important` rule declarations, then
 * `!important` inline ones. A later literal clears an earlier token per
 * attribute, so inline wins per property, as in CSS.
 */
export function tokenClaimsOfCascade(
  rules: readonly string[] | undefined,
  inlineStyle: string,
): StyleClaims {
  if (!rules?.length) return tokenClaimsInInlineStyle(inlineStyle);
  const normal: Array<[string, string]> = [];
  const important: Array<[string, string]> = [];
  for (const src of [...rules, inlineStyle])
    for (const [prop, value] of declarations(src))
      (IMPORTANT.test(value) ? important : normal).push([prop, value.replace(IMPORTANT, '')]);
  const box: TokenClaim[] = [];
  const text: TokenClaim[] = [];
  for (const [prop, value] of [...normal, ...important]) {
    const c = declarationClaims(prop, value);
    box.push(...c.box);
    text.push(...c.text);
  }
  return { box, text };
}

/** Token claims of an inline style, in declaration order. */
export function tokenClaimsInInlineStyle(inlineStyle: string): StyleClaims {
  const box: TokenClaim[] = [];
  const text: TokenClaim[] = [];
  if (!inlineStyle) return { box, text };
  for (const [prop, value] of declarations(inlineStyle)) {
    const c = declarationClaims(prop, value);
    box.push(...c.box);
    text.push(...c.text);
  }
  return { box, text };
}
