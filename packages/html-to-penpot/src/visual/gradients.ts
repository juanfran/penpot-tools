import type { Fill, Gradient, GradientStop, HexColor } from '@penpot-tools/converter/types';
import { linearToBoxUnits } from '@penpot-tools/converter';
import { parseColor } from '../build/css';

/**
 * Browsers serialize `getComputedStyle(...).backgroundImage` as a canonical
 * form: `linear-gradient(<angle>, <stops>)` (with `<angle>` normalized when
 * the author used `to <side>`), `radial-gradient(<shape> at <pos>, <stops>)`,
 * or `none`.
 *
 * We translate that back into a Penpot `Gradient` with `startX/Y / endX/Y` in
 * 0..1 unit space, mirroring the inverse trig used by the converter:
 *   `atan2(dx, -dy) === radians(cssAngle)`
 *   ⇒ dx = sin(angle), dy = -cos(angle)
 * and we project that direction across the unit box centred at (0.5, 0.5).
 */

const TWO_PI = Math.PI * 2;

const KEYWORD_DEG: Record<string, number> = {
  top: 0,
  bottom: 180,
  left: 270,
  right: 90,
  'top right': 45,
  'right top': 45,
  'bottom right': 135,
  'right bottom': 135,
  'bottom left': 225,
  'left bottom': 225,
  'top left': 315,
  'left top': 315,
};

function angleToRadians(angleStr: string): number {
  const m = angleStr.match(/^(-?\d+(?:\.\d+)?)(deg|rad|turn)?$/);
  if (!m) return 0;
  const value = Number(m[1]);
  const unit = m[2] ?? 'deg';
  if (unit === 'rad') return value;
  if (unit === 'turn') return value * TWO_PI;
  return (value * Math.PI) / 180;
}

/** Split top-level commas (respect parens). */
function splitTopLevel(input: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of input) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

export interface GradientBox {
  width: number;
  height: number;
  /**
   * The renderer the stored points are meant for (default `wasm`, pixel
   * space). `svg`: Penpot's SVG renderer reads them in the unit box, so an
   * angled gradient is re-expressed there to keep the CSS angle
   * (converter `gradient-space.ts`).
   */
  renderer?: 'wasm' | 'svg';
}

const SQUARE: GradientBox = { width: 1, height: 1 };

function parseStop(part: string, fallbackOffset: number, lengthPx: number): GradientStop | null {
  const trimmed = part.trim();
  // Try "<color> <position>" — find the boundary by pulling the trailing token.
  const m = trimmed.match(/^(.+?)\s+(-?\d+(?:\.\d+)?(?:%|px))(?:\s+-?\d+(?:\.\d+)?(?:%|px))?$/);
  let colorStr: string;
  let posStr: string | undefined;
  if (m && m[2]) {
    colorStr = m[1]!;
    posStr = m[2];
  } else {
    colorStr = trimmed;
  }
  const color = parseColor(colorStr.trim());
  if (!color) return null;
  let offset = fallbackOffset;
  if (posStr?.endsWith('%')) offset = Number(posStr.slice(0, -1)) / 100;
  else if (posStr?.endsWith('px') && lengthPx > 0) offset = Number(posStr.slice(0, -2)) / lengthPx;
  return { color: color.hex, opacity: color.opacity, offset: Math.min(1, Math.max(0, offset)) };
}

function parseStops(parts: string[], lengthPx = 0): GradientStop[] {
  const stops: GradientStop[] = [];
  for (let i = 0; i < parts.length; i++) {
    const fallback = parts.length === 1 ? 0 : i / (parts.length - 1);
    const stop = parseStop(parts[i]!, fallback, lengthPx);
    if (stop) stops.push(stop);
  }
  // CSS clamps a stop that comes before the previous one up to it.
  for (let i = 1; i < stops.length; i++) {
    if (stops[i]!.offset < stops[i - 1]!.offset) stops[i]!.offset = stops[i - 1]!.offset;
  }
  return withTransparentColors(stops);
}

const isTransparentKeyword = (s: GradientStop) => s.opacity === 0 && s.color === '#000000';

/**
 * `transparent` stops. Browsers interpolate gradients in premultiplied
 * colour, so a fully transparent stop's colour never shows: `red →
 * transparent` fades red out. Penpot interpolates colour and opacity apart,
 * so the `transparent` keyword (computed `rgba(0, 0, 0, 0)`) would fade
 * through grey. Such a stop takes its neighbour's colour (at opacity 0); with
 * two neighbours of different colours it becomes two stops at its offset, one
 * of each colour, which is what the browser draws. A transparent stop with
 * any other colour (`rgba(105, 17, 212, 0)`) keeps it: the author chose it.
 */
function withTransparentColors(stops: GradientStop[]): GradientStop[] {
  if (!stops.some(isTransparentKeyword)) return stops;
  const solid = (from: number, step: number): GradientStop | undefined => {
    for (let j = from; j >= 0 && j < stops.length; j += step)
      if (!isTransparentKeyword(stops[j]!)) return stops[j];
    return undefined;
  };
  const out: GradientStop[] = [];
  stops.forEach((s, i) => {
    if (!isTransparentKeyword(s)) {
      out.push(s);
      return;
    }
    const before = solid(i - 1, -1);
    const after = solid(i + 1, 1);
    const at = (c: GradientStop) => ({ color: c.color, opacity: 0, offset: s.offset });
    if (before && after && before.color !== after.color) out.push(at(before), at(after));
    else if (before ?? after) out.push(at((before ?? after)!));
    else out.push(s);
  });
  return out;
}

/**
 * Endpoints of a CSS gradient line in the shape's unit box. The line goes
 * through the centre at `angle` (0 = to top, clockwise) and is
 * `|w·sin θ| + |h·cos θ|` px long, so its ends touch the box corners exactly
 * as in CSS, whatever the aspect ratio.
 */
function angleToEndpoints(
  angleRad: number,
  box: GradientBox,
): { startX: number; startY: number; endX: number; endY: number; lengthPx: number } {
  const w = Math.max(box.width, 1e-6);
  const h = Math.max(box.height, 1e-6);
  const sin = Math.sin(angleRad);
  const cos = Math.cos(angleRad);
  const len = Math.abs(w * sin) + Math.abs(h * cos);
  const dx = (sin * len) / 2 / w;
  const dy = (-cos * len) / 2 / h;
  return {
    startX: 0.5 - dx,
    startY: 0.5 - dy,
    endX: 0.5 + dx,
    endY: 0.5 + dy,
    lengthPx: len,
  };
}

function parseLinearGradient(args: string, box: GradientBox): Gradient | null {
  const parts = splitTopLevel(args);
  if (parts.length === 0) return null;

  let angleRad = Math.PI; // default `to bottom` (CSS default)
  let stopParts = parts;
  const first = parts[0]!.trim();

  if (first.startsWith('to ')) {
    const dir = first.slice(3).trim();
    const words = new Set(dir.split(/\s+/));
    if (words.size === 2) {
      // Corner keywords: the 50% line joins the two other corners, so the
      // angle depends on the aspect ratio.
      const a = Math.atan2(box.height, box.width);
      const up = words.has('top');
      const right = words.has('right');
      angleRad = up ? (right ? a : -a) : right ? Math.PI - a : Math.PI + a;
    } else {
      const deg = KEYWORD_DEG[dir];
      if (deg !== undefined) angleRad = (deg * Math.PI) / 180;
    }
    stopParts = parts.slice(1);
  } else if (/^-?\d/.test(first) && /(deg|rad|turn|grad)$/.test(first)) {
    angleRad = first.endsWith('grad')
      ? (Number(first.slice(0, -4)) * 0.9 * Math.PI) / 180
      : angleToRadians(first);
    stopParts = parts.slice(1);
  }

  const { startX, startY, endX, endY, lengthPx } = angleToEndpoints(angleRad, box);
  const stops = parseStops(stopParts, lengthPx);
  if (stops.length === 0) return null;
  const g: Gradient = {
    type: 'linear',
    startX,
    startY,
    endX,
    endY,
    width: 1,
    stops: stops as [GradientStop, ...GradientStop[]],
  };
  return box.renderer === 'svg' ? linearToBoxUnits(g, box.width, box.height) : g;
}

function lengthOrPct(token: string, base: number): number | null {
  const px = token.match(/^(-?\d+(?:\.\d+)?)px$/);
  if (px) return Number(px[1]);
  const pct = token.match(/^(-?\d+(?:\.\d+)?)%$/);
  if (pct) return (Number(pct[1]) / 100) * base;
  return null;
}

const POS_KEYWORDS: Record<string, number> = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 };

/**
 * Penpot radial gradient (gradients.cljs): a circle of radius |end − start|
 * in the unit box, its axis along start→end, the perpendicular axis scaled by
 * `width`. We put `end` on the vertical radius and `width` = rx/ry.
 */
function parseRadialGradient(args: string, box: GradientBox): Gradient | null {
  const parts = splitTopLevel(args);
  if (parts.length === 0) return null;
  const w = Math.max(box.width, 1e-6);
  const h = Math.max(box.height, 1e-6);
  let stopStart = 0;
  let cx = 0.5;
  let cy = 0.5;
  let circle = false;
  let size = 'farthest-corner';
  const explicit: number[] = [];
  const head = parts[0]!.trim();
  if (/^(circle|ellipse|closest|farthest|at\s|-?\d)/i.test(head) && !/^(rgb|hsl|#)/i.test(head)) {
    stopStart = 1;
    const [shapePart, posPart] = head.split(/\s+at\s+|^at\s+/i);
    for (const tok of (shapePart ?? '').trim().split(/\s+/).filter(Boolean)) {
      if (tok === 'circle') circle = true;
      else if (tok === 'ellipse') circle = false;
      else if (/^(closest|farthest)-(side|corner)$/.test(tok)) size = tok;
      else {
        const v = lengthOrPct(tok, explicit.length === 0 ? w : h);
        if (v !== null) explicit.push(v);
      }
    }
    if (explicit.length === 1) circle = true;
    if (posPart) {
      const toks = posPart.trim().split(/\s+/);
      const x = toks[0] ?? 'center';
      const y = toks[1] ?? 'center';
      cx = x in POS_KEYWORDS ? POS_KEYWORDS[x]! : (lengthOrPct(x, w) ?? w / 2) / w;
      cy = y in POS_KEYWORDS ? POS_KEYWORDS[y]! : (lengthOrPct(y, h) ?? h / 2) / h;
    }
  }
  // Radii in px.
  const px = cx * w;
  const py = cy * h;
  const sideX = size.startsWith('closest') ? Math.min(px, w - px) : Math.max(px, w - px);
  const sideY = size.startsWith('closest') ? Math.min(py, h - py) : Math.max(py, h - py);
  let rx: number;
  let ry: number;
  if (explicit.length >= 1) {
    rx = explicit[0]!;
    ry = explicit[1] ?? explicit[0]!;
  } else if (circle) {
    const r = size.endsWith('corner')
      ? Math.hypot(sideX, sideY)
      : size.startsWith('closest')
        ? Math.min(sideX, sideY)
        : Math.max(sideX, sideY);
    rx = r;
    ry = r;
  } else if (size.endsWith('corner')) {
    rx = sideX * Math.SQRT2;
    ry = sideY * Math.SQRT2;
  } else {
    rx = sideX;
    ry = sideY;
  }
  const stops = parseStops(parts.slice(stopStart), Math.max(rx, ry));
  if (stops.length === 0) return null;
  const ryU = Math.max(ry, 1e-6) / h;
  const rxU = rx / w;
  return {
    type: 'radial',
    startX: cx,
    startY: cy,
    endX: cx,
    endY: cy + ryU,
    width: rxU / ryU,
    stops: stops as [GradientStop, ...GradientStop[]],
  };
}

/**
 * One CSS `<image>` layer → Penpot gradient fill, or null when it is not a
 * linear/radial gradient. `box` (the element's untransformed size) makes
 * angles and radii exact for non-square boxes; it defaults to a square.
 */
export function gradientFillFromBackgroundImage(
  value: string,
  box: GradientBox = SQUARE,
): Fill | null {
  if (!value || value === 'none') return null;
  const trimmed = value.trim();
  let m = trimmed.match(/^linear-gradient\(([\s\S]+)\)$/);
  if (m) {
    const g = parseLinearGradient(m[1]!, box);
    return g ? { fillColorGradient: g, fillOpacity: 1 } : null;
  }
  m = trimmed.match(/^radial-gradient\(([\s\S]+)\)$/);
  if (m) {
    const g = parseRadialGradient(m[1]!, box);
    return g ? { fillColorGradient: g, fillOpacity: 1 } : null;
  }
  return null;
}

export { splitTopLevel };
export type { HexColor };
