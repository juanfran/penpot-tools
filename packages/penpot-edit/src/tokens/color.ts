/**
 * Colour token values. Penpot validates and converts them with tinycolor2
 * (`app.main.data.tinycolor`): any CSS colour it understands (hex with `#`,
 * `rgb[a]()`, `hsl[a]()`, `hsv[a]()`, named colours, `transparent`), plus
 * Tokens Studio's `rgba(#hex, alpha)` form (the `ts/color/css/hexrgba`
 * transform). A hex without `#` is rejected, as Penpot does.
 *
 * Result: Penpot's stored form, lowercase `#rrggbb` + opacity 0..1.
 */
import { parseCssColor } from '@penpot-tools/penpot-geom';

export interface TokenColor {
  /** `#rrggbb`, lowercase. */
  hex: string;
  /** 0..1. */
  opacity: number;
}

const hex2 = (v: number) =>
  Math.round(Math.min(255, Math.max(0, v)))
    .toString(16)
    .padStart(2, '0');

function hsvToHex(h: number, s: number, v: number): string {
  h = (((h % 360) + 360) % 360) / 60;
  const i = Math.floor(h);
  const f = h - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  const [r, g, b] = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][i % 6]!;
  return `#${hex2(r! * 255)}${hex2(g! * 255)}${hex2(b! * 255)}`;
}

const pct = (s: string) => (s.trim().endsWith('%') ? parseFloat(s) / 100 : parseFloat(s));

/** Parse a colour token value. Null when Penpot would reject it. */
export function parseTokenColor(input: string): TokenColor | null {
  const s = input.trim();
  if (!s) return null;
  // rgba(#hex, alpha) → that hex with that alpha.
  const hexA = /^rgba\(\s*(#[0-9a-f]+)\s*,\s*([\d.]+%?)\s*\)$/i.exec(s);
  if (hexA) {
    const base = parseCssColor(hexA[1]!);
    if (!base) return null;
    const a = pct(hexA[2]!);
    return Number.isFinite(a) ? { hex: base.hex, opacity: clamp01(a) } : null;
  }
  const hsv = /^hsva?\(([^)]*)\)$/i.exec(s);
  if (hsv) {
    const parts = hsv[1]!.split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const h = parseFloat(parts[0]!);
    const sat = pct(parts[1]!.endsWith('%') ? parts[1]! : `${parts[1]}`);
    const v = pct(parts[2]!.endsWith('%') ? parts[2]! : `${parts[2]}`);
    const sN = sat > 1 ? sat / 100 : sat;
    const vN = v > 1 ? v / 100 : v;
    if (![h, sN, vN].every(Number.isFinite)) return null;
    const a = parts[3] !== undefined ? pct(parts[3]) : 1;
    return { hex: hsvToHex(h, sN, vN), opacity: clamp01(Number.isFinite(a) ? a : 1) };
  }
  if (/^[0-9a-f]{3,8}$/i.test(s)) return null; // tinycolor accepts it, Penpot does not
  const c = parseCssColor(s);
  if (!c) return null;
  return { hex: c.hex.toLowerCase(), opacity: clamp01(round(c.alpha)) };
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function round(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}

/**
 * `#rrggbb`, or `rgba(r, g, b, a)` when not opaque (a hex8 would round the
 * alpha to 1/255: 0.5 → 0.502).
 */
export function colorToString(c: TokenColor): string {
  if (c.opacity >= 1) return c.hex;
  const n = parseInt(c.hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${round(c.opacity)})`;
}
