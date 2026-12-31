/**
 * CSS names in `set` props (`padding`, `gap`, `border-radius`,
 * `background`, `justify-content`…): an LLM reaches for them first. The ones
 * that map onto one Penpot attribute without guessing are translated (and
 * said so); the ones that are another op or need a choice are refused with
 * the way to do it; anything else gets a did-you-mean.
 */
import { randomUUID } from 'node:crypto';
import { suggestNames } from '@penpot-tools/penpot-model';
import { parseCssColor } from '@penpot-tools/penpot-geom';
import { isBullet, listMarker } from './bullets.ts';

type Rec = Record<string, unknown>;

/** `border-radius` → `borderRadius`. */
const camel = (k: string) => k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

/** `8`, `"8px"`, `"8"` → 8; anything else undefined. */
export function px(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v !== 'string') return undefined;
  const m = /^\s*(-?\d+(?:\.\d+)?)(px)?\s*$/.exec(v);
  return m ? Number(m[1]) : undefined;
}

/** CSS 1–4 value list (`"8px 16px"`, `[8, 16]`, `8`) → [top, right, bottom, left]. */
function fourSides(v: unknown): [number, number, number, number] | undefined {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.trim().split(/\s+/) : [v];
  const n = list.map(px);
  if (!n.length || n.length > 4 || n.some((x) => x === undefined)) return undefined;
  const [a, b = a, c = a, d = b] = n as number[];
  return [a!, b!, c!, d!];
}

/** CSS `border-radius` 1–4 values → [top-left, top-right, bottom-right, bottom-left]. */
function fourCorners(v: unknown): number[] | undefined {
  const s = fourSides(v);
  return s?.some((x) => x < 0) ? undefined : s;
}

const FLEX_ALIGN: Record<string, string> = {
  start: 'start',
  'flex-start': 'start',
  end: 'end',
  'flex-end': 'end',
  center: 'center',
  stretch: 'stretch',
};
const FLEX_JUSTIFY: Record<string, string> = {
  ...FLEX_ALIGN,
  'space-between': 'space-between',
  'space-around': 'space-around',
  'space-evenly': 'space-evenly',
};

type Alias = (v: unknown) => Rec | string;

/** Top-level parts of a CSS value (`repeat(2, 1fr 80px)` stays one). */
function parts(v: string, sep = /\s/): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of v.trim()) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (sep.test(ch) && depth === 0) {
      if (cur) out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** Tracks a `repeat()` (nested or not) may expand to. */
const MAX_TRACKS = 1000;

/**
 * CSS `grid-template-columns` / `-rows` (`"1fr 200px auto 25%"`,
 * `repeat(3, 1fr)`) → Penpot grid tracks; a list of tracks passes as given.
 */
function tracks(target: string): Alias {
  return (v) => {
    if (Array.isArray(v) && v.every((t) => t && typeof t === 'object')) return { [target]: v };
    if (typeof v !== 'string' && typeof v !== 'number')
      return 'expected CSS tracks ("1fr 200px auto 25%", repeat(3, 1fr)) or [{type, value}]';
    const out: Rec[] = [];
    const read = (src: string): string | undefined => {
      for (const tk of parts(src)) {
        const rep = /^repeat\(\s*(\d+)\s*,\s*(.+)\)$/.exec(tk);
        if (rep) {
          for (let i = 0; i < Number(rep[1]); i++) {
            const err = read(rep[2]!);
            if (err) return err;
            if (out.length > MAX_TRACKS) return `more than ${MAX_TRACKS} tracks`;
          }
          continue;
        }
        const n = Number.parseFloat(tk);
        if (tk === 'auto') out.push({ type: 'auto' });
        else if (/^\d+(\.\d+)?fr$/.test(tk)) out.push({ type: 'flex', value: n });
        else if (/^\d+(\.\d+)?%$/.test(tk)) out.push({ type: 'percent', value: n });
        else if (/^\d+(\.\d+)?(px)?$/.test(tk)) out.push({ type: 'fixed', value: n });
        else
          return `track "${tk}" has no Penpot equivalent (px, %, fr, auto, repeat(n, …); no minmax / named lines)`;
      }
      return undefined;
    };
    const err = read(String(v));
    if (err) return err;
    return out.length ? { [target]: out } : 'expected at least one track';
  };
}

const bullets: Alias = (v) => {
  const marker = typeof v === 'string' ? listMarker(v) : undefined;
  if (marker === 'none') return { listStyleType: 'none' };
  if (marker && isBullet(marker)) return { listStyleType: 'disc' };
  return 'expected disc | none (Penpot has no numbered lists: put the numbers in the text)';
};

function keyword(target: string, map: Record<string, string>): Alias {
  return (v) => {
    const w = typeof v === 'string' ? v.trim().toLowerCase() : '';
    const k = map[w];
    if (k) return { [target]: k };
    if (w === 'left' || w === 'right')
      return 'give start or end (in a *-reverse board start is the right / bottom edge, so left / right depend on the direction)';
    return `expected ${[...new Set(Object.keys(map))].join(' | ')}`;
  };
}

function length(target: string): Alias {
  return (v) => {
    const n = px(v);
    return n === undefined || n < 0 ? 'expected a length in px' : { [target]: n };
  };
}

const alphaOf = (alpha: number) => Math.round(alpha * 1000) / 1000;

export function fill(v: unknown): Rec | string {
  if (v === null || v === 'none' || v === 'transparent') return { fills: [] };
  const c = typeof v === 'string' ? parseCssColor(v) : null;
  if (!c)
    return 'expected a colour (#hex, rgb(), hsl(), a name); a gradient or image goes in fills';
  return { fills: [{ fillColor: c.hex, fillOpacity: alphaOf(c.alpha) }] };
}

/** `list` with each entry read by `one`; an entry it does not know stays for the prop's own check. */
function entries(target: string, one: (v: unknown) => Rec | undefined): Alias {
  return (v) => ({
    [target]: Array.isArray(v) ? v.map((x) => one(x) ?? x) : v,
  });
}

/** A fill as an agent writes it: `"#1f7a4d"`, `{color, opacity?}`. */
function shortFill(v: unknown): Rec | undefined {
  if (typeof v === 'string') {
    const c = parseCssColor(v);
    return c ? { fillColor: c.hex, fillOpacity: alphaOf(c.alpha) } : undefined;
  }
  if (!v || typeof v !== 'object') return undefined;
  const { color, opacity, ...rest } = v as Rec;
  const c = typeof color === 'string' ? parseCssColor(color) : null;
  if (!c || Object.keys(rest).length) return undefined;
  return { fillColor: c.hex, fillOpacity: opacity ?? alphaOf(c.alpha) };
}

const STROKE_STYLES = ['solid', 'dashed', 'dotted'];

/** A stroke as an agent writes it: `"1px solid #ddd"` (inside the box, as a CSS border), `{color, width?, …}`. */
function shortStroke(v: unknown): Rec | undefined {
  const made = (color: unknown, width: unknown, rest: Rec) => {
    const c = typeof color === 'string' ? parseCssColor(color) : null;
    const w = px(width);
    if (!c || w === undefined || w < 0) return undefined;
    return {
      strokeColor: c.hex,
      strokeOpacity: rest['opacity'] ?? alphaOf(c.alpha),
      strokeWidth: w,
      strokeAlignment: rest['alignment'] ?? 'inner',
      strokeStyle: rest['style'] ?? 'solid',
    };
  };
  if (typeof v === 'string') {
    const m = /^\s*(\S+)\s+([a-z]+)\s+(.+)$/.exec(v);
    return m && STROKE_STYLES.includes(m[2]!) ? made(m[3], m[1], { style: m[2] }) : undefined;
  }
  if (!v || typeof v !== 'object') return undefined;
  const { color, width, ...rest } = v as Rec;
  if (Object.keys(rest).some((k) => !['opacity', 'alignment', 'style'].includes(k)))
    return undefined;
  return made(color, width ?? 1, rest);
}

/**
 * `stroke` of `set`: a colour alone recolours the strokes a layer has (one of
 * 1px inside when it has none); anything else is a whole `border`.
 */
export function stroke(v: unknown): { color: Rec } | { strokes: Rec[] } | string {
  const c = typeof v === 'string' && v !== 'none' ? parseCssColor(v) : null;
  if (c) return { color: { strokeColor: c.hex, strokeOpacity: alphaOf(c.alpha) } };
  const whole = border(v);
  return typeof whole === 'string'
    ? 'expected a colour ("#ddd": recolours the strokes it has, else 1px inside), "1px solid #ddd" or none'
    : (whole as { strokes: Rec[] });
}

/** The strokes of a layer with none that `stroke` gives a colour. */
export const DEFAULT_STROKE = { strokeWidth: 1, strokeAlignment: 'inner', strokeStyle: 'solid' };

function border(v: unknown): Rec | string {
  if (v === null || v === 'none' || v === 0) return { strokes: [] };
  const s = shortStroke(v);
  return s ? { strokes: [s] } : 'expected "1px solid #ddd" (px, solid | dashed | dotted, a colour)';
}

/** `8`, `"8px"`, `"blur(8px)"` → the blur; 0 / none removes it. */
function blur(target: 'blur' | 'backgroundBlur'): Alias {
  const type = target === 'blur' ? 'layer-blur' : 'background-blur';
  return (v) => {
    const made = (rest: Rec) => ({ id: randomUUID(), type, hidden: false, ...rest });
    if (v && typeof v === 'object') return { [target]: made(v as Rec) };
    const n =
      v === null || v === 'none'
        ? 0
        : px(typeof v === 'string' ? v.replace(/^\s*blur\((.*)\)\s*$/, '$1') : v);
    if (n === undefined || n < 0)
      return 'expected 8 or "blur(8px)" (a drop-shadow() goes in shadow; Penpot has no other filter)';
    return { [target]: n ? made({ value: n }) : null };
  };
}

/** A Penpot shadow with what it leaves out filled in (`id`, drop shadow, 0 offsets), its colour as CSS too. */
function shadowEntry(v: unknown): unknown {
  if (!v || typeof v !== 'object') return v;
  const { color, ...rest } = v as Rec;
  const c = typeof color === 'string' ? parseCssColor(color) : null;
  return {
    id: randomUUID(),
    style: 'drop-shadow',
    offsetX: 0,
    offsetY: 0,
    blur: 0,
    spread: 0,
    hidden: false,
    ...rest,
    color: c ? { color: c.hex, opacity: alphaOf(c.alpha) } : (color ?? { color: '#000000' }),
  };
}

/** A CSS `box-shadow` list (`"0 4px 12px rgba(0,0,0,.1), inset 0 1px #fff"`), or Penpot's list or one of its shadows. */
function shadow(v: unknown): Rec | string {
  if (Array.isArray(v)) return { shadow: v.map(shadowEntry) };
  if (typeof v !== 'string') return { shadow: v ? [shadowEntry(v)] : v };
  if (v.trim() === 'none') return { shadow: [] };
  const out: Rec[] = [];
  for (const entry of parts(v, /,/)) {
    const words = parts(entry);
    const lengths = words.map(px).filter((n) => n !== undefined);
    const inset = words.includes('inset');
    const rest = words.filter((w) => w !== 'inset' && px(w) === undefined);
    const c = parseCssColor(rest[0] ?? '#000');
    const [offsetX, offsetY, soft = 0, spread = 0] = lengths;
    if (!c || rest.length > 1 || offsetY === undefined || lengths.length > 4 || soft < 0)
      return `cannot read "${entry.trim()}"; expected "0 4px 12px rgba(0,0,0,.1)" (px, comma-separated)`;
    out.push({
      id: randomUUID(),
      style: inset ? 'inner-shadow' : 'drop-shadow',
      offsetX,
      offsetY,
      blur: soft,
      spread,
      hidden: false,
      color: { color: c.hex, opacity: alphaOf(c.alpha) },
    });
  }
  return { shadow: out };
}

/** CSS name (camel-cased) → the Penpot props it sets, or why the value does not fit. */
const ALIASES: Record<string, Alias> = {
  padding: (v) => {
    const s = fourSides(v);
    if (!s || s.some((x) => x < 0)) return 'expected 1–4 lengths in px (CSS order)';
    return {
      layoutPadding: { p1: s[0], p2: s[1], p3: s[2], p4: s[3] },
      layoutPaddingType: s[0] === s[2] && s[1] === s[3] ? 'simple' : 'multiple',
    };
  },
  margin: (v) => {
    const s = fourSides(v);
    if (!s) return 'expected 1–4 lengths in px (CSS order)';
    return {
      layoutItemMargin: { m1: s[0], m2: s[1], m3: s[2], m4: s[3] },
      layoutItemMarginType: s[0] === s[2] && s[1] === s[3] ? 'simple' : 'multiple',
    };
  },
  gap: (v) => {
    const list = Array.isArray(v) ? v : typeof v === 'string' ? v.trim().split(/\s+/) : [v];
    const n = list.map(px);
    if (!n.length || n.length > 2 || n.some((x) => x === undefined || x < 0))
      return 'expected one or two lengths in px (row column)';
    return { layoutGap: { rowGap: n[0], columnGap: n[1] ?? n[0] } };
  },
  borderRadius: (v) => {
    const r = fourCorners(v);
    return r ? { radius: r } : 'expected 1–4 lengths in px';
  },
  borderTopLeftRadius: length('r1'),
  borderTopRightRadius: length('r2'),
  borderBottomRightRadius: length('r3'),
  borderBottomLeftRadius: length('r4'),
  fill,
  fills: (v) => (typeof v === 'string' ? fill(v) : entries('fills', shortFill)(v)),
  strokes: entries('strokes', shortStroke),
  border,
  background: fill,
  backgroundColor: fill,
  shadow,
  shadows: shadow,
  boxShadow: shadow,
  rowGap: length('rowGap'),
  columnGap: length('columnGap'),
  blur: blur('blur'),
  filter: blur('blur'),
  backgroundBlur: blur('backgroundBlur'),
  backdropFilter: blur('backgroundBlur'),
  overflow: (v) =>
    v === 'visible'
      ? { showContent: true }
      : v === 'hidden' || v === 'clip'
        ? { showContent: false }
        : 'expected hidden | visible (Penpot clips or shows; it has no scroll bars)',
  clipContent: (v) =>
    typeof v === 'boolean' ? { showContent: !v } : 'expected true (clip) or false (show)',
  display: (v) =>
    v === 'flex' || v === 'grid'
      ? { layout: v }
      : v === 'none'
        ? { hidden: true }
        : 'expected flex | grid | none (layout: null removes a layout)',
  visibility: (v) =>
    v === 'hidden' || v === 'visible' ? { hidden: v === 'hidden' } : 'expected hidden | visible',
  flexDirection: keyword('layoutFlexDir', {
    row: 'row',
    'row-reverse': 'row-reverse',
    column: 'column',
    'column-reverse': 'column-reverse',
  }),
  flexWrap: keyword('layoutWrapType', { wrap: 'wrap', nowrap: 'nowrap' }),
  justifyContent: keyword('layoutJustifyContent', FLEX_JUSTIFY),
  alignContent: keyword('layoutAlignContent', FLEX_JUSTIFY),
  alignItems: keyword('layoutAlignItems', FLEX_ALIGN),
  justifyItems: keyword('layoutJustifyItems', FLEX_ALIGN),
  alignSelf: keyword('layoutItemAlignSelf', FLEX_ALIGN),
  zIndex: (v) =>
    typeof v === 'number' && Number.isInteger(v) ? { layoutItemZIndex: v } : 'expected an integer',
  minWidth: length('layoutItemMinW'),
  maxWidth: length('layoutItemMaxW'),
  minHeight: length('layoutItemMinH'),
  maxHeight: length('layoutItemMaxH'),
  mixBlendMode: (v) => ({ blendMode: v }),
  gridTemplateColumns: tracks('layoutGridColumns'),
  gridTemplateRows: tracks('layoutGridRows'),
  gridColumns: tracks('layoutGridColumns'),
  gridRows: tracks('layoutGridRows'),
  gridAutoFlow: keyword('layoutGridDir', { row: 'row', column: 'column' }),
  gridGap: (v) => ALIASES['gap']!(v),
  fontSize: (v) => {
    const n = px(v);
    return n === undefined ? 'expected a size in px' : { fontSize: n };
  },
  letterSpacing: (v) => {
    const n = px(v);
    return n === undefined ? 'expected px' : { letterSpacing: n };
  },
  textAlign: keyword('textAlign', {
    left: 'left',
    center: 'center',
    right: 'right',
    justify: 'justify',
    start: 'left',
    end: 'right',
  }),
  direction: (v) => ({ textDirection: v }),
  listStyleType: bullets,
  listStyle: bullets,
  verticalAlign: keyword('verticalAlign', {
    top: 'top',
    center: 'center',
    bottom: 'bottom',
    middle: 'center',
  }),
  textDecoration: keyword('textDecoration', {
    none: 'none',
    underline: 'underline',
    'line-through': 'line-through',
    'strike-through': 'line-through',
  }),
  lineHeight: (v) =>
    typeof v === 'string' && /px\s*$/.test(v)
      ? 'a ratio of the font size (24px at 16px = 1.5)'
      : { lineHeight: v },
};

/** CSS names that are not a `set` prop: what to use instead. */
const ELSEWHERE: Record<string, string> = {
  x: "the move op ({op:'move', x, y})",
  y: "the move op ({op:'move', x, y})",
  left: "the move op ({op:'move', x, y})",
  top: "the move op ({op:'move', x, y})",
  rotation: "the rotate op ({op:'rotate', to})",
  rotate: "the rotate op ({op:'rotate', to})",
  transform:
    "the move / rotate / resize ops; a mirror (scaleX(-1)): flipX / flipY, or the flip op ({op:'flip', axis:'horizontal'})",
  flip: "flipX / flipY (true / false), or the flip op ({op:'flip', axis:'horizontal' | 'vertical'})",
  flipH: "flipX: true, or the flip op ({op:'flip', axis:'horizontal'})",
  flipV: "flipY: true, or the flip op ({op:'flip', axis:'vertical'})",
  borderColor: "stroke:'#ddd' (recolours the strokes it has), or border:'1px solid #ddd'",
  borderWidth: "border:'1px solid #ddd', or strokes",
  outline: "strokes (strokeAlignment:'outer')",
  flex: 'layoutItemHSizing / layoutItemVSizing: fill',
  flexGrow: 'layoutItemHSizing / layoutItemVSizing: fill',
  position: 'layoutItemAbsolute: true (in a flex/grid board)',
  gridColumn: "write_markup patch (a grid child's grid-column / grid-row place it in a cell)",
  gridRow: "write_markup patch (a grid child's grid-column / grid-row place it in a cell)",
  gridArea: "write_markup patch (a grid child's grid-column / grid-row place it in a cell)",
  gridColumnStart: "write_markup patch (a grid child's grid-column / grid-row place it in a cell)",
  gridRowStart: "write_markup patch (a grid child's grid-column / grid-row place it in a cell)",
  gridTemplateAreas: 'write_markup patch (grid-area on the children)',
  gridTemplate: 'gridTemplateColumns and gridTemplateRows (each a track list)',
  typography: "library apply-typography ({op:'apply-typography', typography, ids})",
  font: 'fontFamily, fontSize, fontWeight, fontStyle, lineHeight (one key each)',
};

/** The short forms the guides teach: nothing to say when one is used. */
const TAUGHT = new Set(['fill', 'border']);

export interface ExpandedProps {
  props: Rec;
  /** `padding → layoutPadding`, one per alias used. */
  read: string[];
  errors: string[];
  /** Penpot key → the CSS name it came from (`fills` → `background`). */
  aliased: Map<string, string>;
}

/** Set by an alias only when the props do not give them (`padding` picks a padding type). */
const SOFT = new Set(['layoutPaddingType', 'layoutItemMarginType']);

/**
 * Translate CSS names in `props` to `set` keys (`accepted`); refuse the
 * rest. A key in `accepted` passes as given (`fontSize: "16px"` → 16).
 */
export function expandSetAliases(props: Rec, accepted: readonly string[]): ExpandedProps {
  const out: Rec = {};
  const read: string[] = [];
  const errors: string[] = [];
  const from = new Map<string, string>();
  const put = (k: string, v: unknown, src: string) => {
    if (k in out) {
      errors.push(`props: ${src} and ${from.get(k) ?? k} both set ${k}; give one`);
      return;
    }
    out[k] = v;
    from.set(k, src);
  };
  const entries = Object.entries(props);
  // exact keys first, so an alias's soft defaults never clash with them
  for (const [key, value] of entries)
    if (accepted.includes(key) && !ALIASES[key]) put(key, value, key);
  for (const [key, value] of entries) {
    if (accepted.includes(key) && !ALIASES[key]) continue;
    const c = camel(key);
    const alias = ALIASES[c];
    if (alias) {
      const r = alias(value);
      if (typeof r === 'string') {
        errors.push(`props.${key}: ${r}`);
        continue;
      }
      for (const [k, v] of Object.entries(r))
        if (SOFT.has(k) && k in props && v === 'multiple' && props[k] === 'simple')
          errors.push(
            `props.${key}: its sides are uneven, which ${k} simple cannot hold (simple = top and bottom alike, left and right alike); drop ${k} or give multiple`,
          );
      const set = Object.entries(r).filter(([k]) => !(SOFT.has(k) && k in props));
      for (const [k, v] of set) put(k, v, key);
      if (!TAUGHT.has(key) && set.some(([k]) => k !== key))
        read.push(`${key} → ${set.map(([k]) => k).join(' + ')}`);
      continue;
    }
    if (accepted.includes(c)) {
      put(c, value, key);
      read.push(`${key} → ${c}`);
      continue;
    }
    if (ELSEWHERE[c]) {
      errors.push(`props.${key} is not a set prop: use ${ELSEWHERE[c]}`);
      continue;
    }
    const near = suggestNames(key, [...accepted, ...Object.keys(ALIASES)]);
    errors.push(
      near.length
        ? `props: unknown key ${key}; did you mean ${near.join(', ')}?`
        : `props: unknown key ${key} (accepted: ${accepted.join(', ')}; CSS names: ${Object.keys(ALIASES).join(', ')})`,
    );
  }
  const aliased = new Map([...from].filter(([k, src]) => k !== src));
  return { props: out, read, errors, aliased };
}
