/**
 * `data-typography="<name>"`: a library typography of the target file
 * (`path / name`, the name alone, or `id:<uuid>`; case and spaces around `/`
 * ignored), on a text or on an element whose texts inherit it.
 *
 * Import: the HTML is laid out with the typography's values forced on the
 * element and everything inside it (`typographyCss`), so Chromium's boxes are
 * the typography's; the built text then gets its exact font ids and
 * `typographyRefId` / `typographyRefFile` on every paragraph and leaf
 * (`applyTypographyToContent`, what the markup patch engine writes too).
 * Inline styles it overrides are reported (`typographyConflicts`).
 */
import type { Typography } from '@penpot-tools/converter/types';
import type { FontCatalog } from '@penpot-tools/penpot-text';

/** The target file's library typographies (markup import passes `file.data.typographies`). */
export interface TypographyCatalog {
  /** `typographyRefFile` of the linked texts (the file being written). */
  fileId: string;
  typographies: readonly Typography[];
}

type Rec = Record<string, unknown>;

const norm = (s: string) =>
  s
    .replace(/\s*\/\s*/g, '/')
    .trim()
    .toLowerCase();

/** A typography by `id:<uuid>`, `path / name` or name (Penpot's asset naming). */
export function findTypography<T extends { id: unknown; name: unknown; path?: unknown }>(
  list: readonly T[],
  ref: string,
): T | undefined {
  if (ref.startsWith('id:')) return list.find((t) => t.id === ref.slice(3));
  const want = norm(ref);
  return (
    list.find(
      (t) => norm(t.path ? `${String(t.path)}/${String(t.name)}` : String(t.name)) === want,
    ) ?? list.find((t) => norm(String(t.name)) === want)
  );
}

/** Text attributes a typography sets (Penpot `typography-fields`). */
export const TYPOGRAPHY_FIELDS = [
  'fontId',
  'fontFamily',
  'fontVariantId',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'lineHeight',
  'letterSpacing',
  'textTransform',
] as const;

/**
 * Every paragraph and leaf gets the typography's attributes and its ref
 * (Penpot `apply-typography`). A leaf gets `lineHeight` only when it already
 * has one (paragraphs carry it).
 */
export function applyTypographyToContent(content: Rec, typo: Rec, fileId: string): Rec {
  const root = structuredClone(content);
  for (const set of (root['children'] as Rec[] | undefined) ?? []) {
    for (const para of (set['children'] as Rec[] | undefined) ?? []) {
      for (const node of [para, ...((para['children'] as Rec[] | undefined) ?? [])]) {
        for (const f of TYPOGRAPHY_FIELDS)
          if (
            typo[f] !== undefined &&
            (f !== 'lineHeight' || node === para || 'lineHeight' in node)
          )
            node[f] = typo[f];
        node['typographyRefId'] = typo['id'];
        node['typographyRefFile'] = fileId;
      }
    }
  }
  return root;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  nbsp: ' ',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Distinct values of attribute `name` in the HTML (entities decoded, as the DOM reads them). */
export function attrValuesInHtml(html: string, name: string): string[] {
  const out = new Set<string>();
  const re = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'gi');
  for (const m of html.matchAll(re)) out.add(decodeEntities(m[1] ?? m[2] ?? m[3] ?? ''));
  return [...out].filter((v) => v.trim() !== '');
}

/** Distinct `data-typography` values of the HTML (entities decoded, as the DOM reads them). */
export function typographyRefsInHtml(html: string): string[] {
  return attrValuesInHtml(html, 'data-typography');
}

export const cssString = (s: string) =>
  `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ')}"`;

const finite = (v: unknown): number | null => {
  const n = parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
};

/** The CSS family Penpot registers the typography's font under. */
export function typographyFamily(t: Typography, fonts?: FontCatalog): string {
  return fonts?.byId.get(t.fontId)?.family ?? t.fontFamily;
}

function declarations(t: Typography, fonts?: FontCatalog): string[] {
  const d: string[] = [`font-family: ${cssString(typographyFamily(t, fonts))}`];
  const size = finite(t.fontSize);
  if (size !== null) d.push(`font-size: ${size}px`);
  const weight = finite(t.fontWeight);
  if (weight !== null) d.push(`font-weight: ${weight}`);
  d.push(`font-style: ${t.fontStyle === 'italic' ? 'italic' : 'normal'}`);
  const lh = finite(t.lineHeight);
  if (lh !== null) d.push(`line-height: ${lh}`);
  const ls = finite(t.letterSpacing);
  if (ls !== null) d.push(`letter-spacing: ${ls}px`);
  if (t.textTransform) d.push(`text-transform: ${t.textTransform}`);
  return d;
}

const INHERITED = [
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-transform',
];

export interface TypographyResolution {
  /** Attribute value → typography, for the values that name one. */
  resolved: Map<string, Typography>;
  /** Values that name no typography of the file. */
  unknown: string[];
  /** Rules forcing each resolved typography on its element and what it contains ('' when none). */
  css: string;
}

/**
 * Resolve the HTML's `data-typography` values and build the CSS that lays the
 * page out with them. Inside an element with a typography every element
 * inherits it (`!important`, as Penpot overwrites every run); a nested
 * `data-typography` wins for its own subtree (its rule comes later).
 */
export function resolveTypographies(
  html: string,
  catalog: TypographyCatalog | undefined,
  fonts?: FontCatalog,
): TypographyResolution {
  const resolved = new Map<string, Typography>();
  const unknown: string[] = [];
  for (const ref of typographyRefsInHtml(html)) {
    const t = catalog ? findTypography(catalog.typographies, ref) : undefined;
    if (t) resolved.set(ref, t);
    else unknown.push(ref);
  }
  if (!resolved.size) return { resolved, unknown, css: '' };
  const sel = (ref: string) => `[data-typography=${cssString(ref)}]`;
  const inherit = INHERITED.map((p) => `${p}: inherit !important`).join('; ');
  const rules = [
    [...resolved.keys()].map((ref) => `${sel(ref)} *`).join(',\n') + ` { ${inherit}; }`,
    ...[...resolved].map(
      ([ref, t]) =>
        `${sel(ref)} { ${declarations(t, fonts)
          .map((d) => `${d} !important`)
          .join('; ')}; }`,
    ),
  ];
  return { resolved, unknown, css: rules.join('\n') };
}

const WEIGHTS: Record<string, number> = { normal: 400, bold: 700, lighter: 300, bolder: 700 };

/** The authored value of a declaration as a number in `unit` (null when it cannot be compared). */
function lengthPx(v: string): number | null {
  const m = /^(-?[\d.]+)(px|rem|em)?$/.exec(v);
  if (!m) return null;
  const n = parseFloat(m[1]!);
  return m[2] === 'rem' || m[2] === 'em' ? n * 16 : n;
}

/** `var(--x, 12px)` → `12px` (the fallback is what the author meant to show). */
function fallbackOf(v: string): string {
  const m = /^var\(\s*--[^,)]+,\s*(.+)\)$/.exec(v);
  return m ? fallbackOf(m[1]!.trim()) : v;
}

/**
 * Inline declarations (`style` attributes of the text and of its runs) that
 * the typography overrides with another value: `font-size:20px (typography 32px)`.
 */
export function typographyConflicts(
  styles: readonly (string | undefined)[],
  t: Typography,
  fonts?: FontCatalog,
): string[] {
  const out: string[] = [];
  const size = finite(t.fontSize) ?? 14;
  const family = typographyFamily(t, fonts).toLowerCase();
  const want: Record<string, { show: string; same: (v: string) => boolean }> = {
    'font-family': {
      show: typographyFamily(t, fonts),
      same: (v) => {
        const first = v
          .split(',')[0]!
          .trim()
          .replace(/^['"]|['"]$/g, '')
          .toLowerCase();
        return first === family || first === t.fontFamily.toLowerCase() || first === t.fontId;
      },
    },
    'font-size': { show: `${size}px`, same: (v) => lengthPx(v) === size },
    'font-weight': {
      show: String(t.fontWeight),
      same: (v) => (WEIGHTS[v] ?? parseFloat(v)) === finite(t.fontWeight),
    },
    'font-style': {
      show: t.fontStyle || 'normal',
      same: (v) => (v === 'oblique' ? 'italic' : v) === (t.fontStyle || 'normal'),
    },
    'line-height': {
      show: String(t.lineHeight),
      same: (v) => {
        const lh = finite(t.lineHeight);
        if (lh === null) return false;
        if (/^[\d.]+$/.test(v)) return Math.abs(parseFloat(v) - lh) < 0.001;
        if (v.endsWith('%')) return Math.abs(parseFloat(v) / 100 - lh) < 0.001;
        const px = lengthPx(v);
        return px !== null && Math.abs(px / size - lh) < 0.001;
      },
    },
    'letter-spacing': {
      show: `${finite(t.letterSpacing) ?? 0}px`,
      same: (v) => (v === 'normal' ? 0 : lengthPx(v)) === (finite(t.letterSpacing) ?? 0),
    },
    'text-transform': {
      show: t.textTransform || 'none',
      same: (v) => v === (t.textTransform || 'none'),
    },
  };
  for (const style of styles) {
    if (!style) continue;
    for (const decl of style.split(';')) {
      const i = decl.indexOf(':');
      if (i < 0) continue;
      const prop = decl.slice(0, i).trim().toLowerCase();
      const raw = decl
        .slice(i + 1)
        .replace(/!important/i, '')
        .trim();
      const value = fallbackOf(raw).toLowerCase();
      if (prop === 'font') {
        const msg = `font:${raw}`;
        if (!out.includes(msg)) out.push(msg);
        continue;
      }
      const w = want[prop];
      if (!w || w.same(value)) continue;
      const msg = `${prop}:${raw} (typography ${w.show})`;
      if (!out.includes(msg)) out.push(msg);
    }
  }
  return out;
}
