import type { CurveTo, PathContentInput, PathSegment } from './types.ts';

/**
 * SVG path data (`d`) → Penpot segments.
 *
 * Handles every SVG 1.1 command, absolute and relative, implicit command
 * repetition (extra pairs after `M` are line-tos), compact numbers
 * (`1.5.5`, `1e-3`), compact arc flags (`a1 1 0 00 1 1`).
 *
 * Reduction follows what Penpot does when it receives a `d` string
 * (`common/src/app/common/svg/path/parser.js`, the spec):
 *   H/V → line-to; S → curve-to with the reflected control point (only after
 *   C/S, otherwise the current point); Q/T → cubic curve-to (control points at
 *   2/3); A → one cubic per ≤90° of sweep; Z → close-path, current point back
 *   to the subpath start.
 *
 * Arcs with a zero radius become a line-to (SVG spec F.6.2; Penpot's JS parser
 * fails on that case). Arcs whose end equals the current point are dropped
 * (SVG spec). Parsing is tolerant: on malformed data it keeps what was parsed
 * so far and pushes a message to `warnings` (SVG "render up to the error").
 */

const ARG_COUNT: Record<string, number> = {
  M: 2,
  L: 2,
  H: 1,
  V: 1,
  C: 6,
  S: 4,
  Q: 4,
  T: 2,
  A: 7,
  Z: 0,
};

const NUMBER_RE = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

class Scanner {
  i = 0;
  readonly s: string;
  constructor(s: string) {
    this.s = s;
  }

  skipSeparators(): void {
    const s = this.s;
    while (this.i < s.length) {
      const ch = s.charCodeAt(this.i);
      // space, tab, LF, CR, FF, comma
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12 || ch === 44) this.i++;
      else break;
    }
  }

  done(): boolean {
    this.skipSeparators();
    return this.i >= this.s.length;
  }

  peekIsNumber(): boolean {
    this.skipSeparators();
    const ch = this.s[this.i];
    return ch !== undefined && /[0-9+\-.]/.test(ch);
  }

  readNumber(): number | null {
    this.skipSeparators();
    NUMBER_RE.lastIndex = this.i;
    const m = NUMBER_RE.exec(this.s);
    if (!m) return null;
    this.i = NUMBER_RE.lastIndex;
    return Number(m[0]);
  }

  readFlag(): number | null {
    this.skipSeparators();
    const ch = this.s[this.i];
    if (ch === '0' || ch === '1') {
      this.i++;
      return ch === '1' ? 1 : 0;
    }
    return null;
  }

  readCommand(): string | null {
    this.skipSeparators();
    const ch = this.s[this.i];
    if (ch && /[MmLlHhVvCcSsQqTtAaZz]/.test(ch)) {
      this.i++;
      return ch;
    }
    return null;
  }
}

export function parsePathData(d: string, warnings?: string[]): PathSegment[] {
  const out: PathSegment[] = [];
  const sc = new Scanner(d);

  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  // Last control points, for S (cubic) and T (quadratic) reflection.
  let lastCubic: { x: number; y: number } | null = null;
  let lastQuad: { x: number; y: number } | null = null;
  let cmd: string | null = null;
  let first = true;

  const warn = (msg: string) =>
    warnings?.push(`path data: ${msg} (at offset ${sc.i} of "${clip(d)}")`);

  while (!sc.done()) {
    const explicit = sc.readCommand();
    if (explicit) {
      cmd = explicit;
    } else if (cmd === null || !sc.peekIsNumber() || cmd === 'Z' || cmd === 'z') {
      warn('unexpected character');
      break;
    } else if (cmd === 'M') {
      cmd = 'L';
    } else if (cmd === 'm') {
      cmd = 'l';
    }

    const upper = cmd.toUpperCase();
    if (first && upper !== 'M') {
      warn('path data must start with a moveto');
      break;
    }
    first = false;

    if (upper === 'Z') {
      out.push({ command: 'close-path' });
      cx = sx;
      cy = sy;
      lastCubic = null;
      lastQuad = null;
      continue;
    }

    const rel = cmd !== upper;
    const n = ARG_COUNT[upper]!;
    const args: number[] = [];
    for (let k = 0; k < n; k++) {
      const v = upper === 'A' && (k === 3 || k === 4) ? sc.readFlag() : sc.readNumber();
      if (v === null || !Number.isFinite(v)) break;
      args.push(v);
    }
    if (args.length < n) {
      warn(`incomplete arguments for "${cmd}"`);
      break;
    }

    const ox = rel ? cx : 0;
    const oy = rel ? cy : 0;
    let nextCubic: { x: number; y: number } | null = null;
    let nextQuad: { x: number; y: number } | null = null;

    switch (upper) {
      case 'M': {
        cx = args[0]! + ox;
        cy = args[1]! + oy;
        sx = cx;
        sy = cy;
        out.push({ command: 'move-to', params: { x: cx, y: cy } });
        break;
      }
      case 'L':
      case 'H':
      case 'V': {
        if (upper === 'L') {
          cx = args[0]! + ox;
          cy = args[1]! + oy;
        } else if (upper === 'H') {
          cx = args[0]! + ox;
        } else {
          cy = args[0]! + oy;
        }
        out.push({ command: 'line-to', params: { x: cx, y: cy } });
        break;
      }
      case 'C':
      case 'S': {
        let c1x: number;
        let c1y: number;
        let rest: number[];
        if (upper === 'C') {
          c1x = args[0]! + ox;
          c1y = args[1]! + oy;
          rest = args.slice(2);
        } else {
          c1x = lastCubic ? 2 * cx - lastCubic.x : cx;
          c1y = lastCubic ? 2 * cy - lastCubic.y : cy;
          rest = args;
        }
        const c2x = rest[0]! + ox;
        const c2y = rest[1]! + oy;
        const x = rest[2]! + ox;
        const y = rest[3]! + oy;
        out.push({ command: 'curve-to', params: { x, y, c1x, c1y, c2x, c2y } });
        nextCubic = { x: c2x, y: c2y };
        cx = x;
        cy = y;
        break;
      }
      case 'Q':
      case 'T': {
        let qx: number;
        let qy: number;
        let x: number;
        let y: number;
        if (upper === 'Q') {
          qx = args[0]! + ox;
          qy = args[1]! + oy;
          x = args[2]! + ox;
          y = args[3]! + oy;
        } else {
          qx = lastQuad ? 2 * cx - lastQuad.x : cx;
          qy = lastQuad ? 2 * cy - lastQuad.y : cy;
          x = args[0]! + ox;
          y = args[1]! + oy;
        }
        out.push(quadToCubic(cx, cy, qx, qy, x, y));
        nextQuad = { x: qx, y: qy };
        cx = x;
        cy = y;
        break;
      }
      case 'A': {
        const [rx, ry, phi, fa, fs] = args as [number, number, number, number, number];
        const x = args[5]! + ox;
        const y = args[6]! + oy;
        if (x === cx && y === cy) break;
        if (rx === 0 || ry === 0) {
          out.push({ command: 'line-to', params: { x, y } });
        } else {
          out.push(...arcToCurves(cx, cy, rx, ry, phi, fa !== 0, fs !== 0, x, y));
        }
        cx = x;
        cy = y;
        break;
      }
    }
    lastCubic = nextCubic;
    lastQuad = nextQuad;
  }

  return out;
}

function clip(s: string): string {
  return s.length > 60 ? `${s.slice(0, 57)}...` : s;
}

function quadToCubic(
  x0: number,
  y0: number,
  qx: number,
  qy: number,
  x: number,
  y: number,
): CurveTo {
  return {
    command: 'curve-to',
    params: {
      x,
      y,
      c1x: x0 + (2 / 3) * (qx - x0),
      c1y: y0 + (2 / 3) * (qy - y0),
      c2x: x + (2 / 3) * (qx - x),
      c2y: y + (2 / 3) * (qy - y),
    },
  };
}

function vectorAngle(ux: number, uy: number, vx: number, vy: number): number {
  const dot = ux * vx + uy * vy;
  const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  const cos = Math.min(1, Math.max(-1, dot / len));
  const sign = ux * vy - uy * vx < 0 ? -1 : 1;
  return sign * Math.acos(cos);
}

/**
 * Elliptical arc (endpoint parameterisation, SVG 1.1 appendix F.6.5) →
 * cubic béziers, one per ≤90° of sweep, using the standard
 * k = 4/3·tan(δ/4) tangent length.
 */
export function arcToCurves(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  phiDeg: number,
  largeArc: boolean,
  sweep: boolean,
  x2: number,
  y2: number,
): CurveTo[] {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  const phi = (phiDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  // F.6.5.1: move the origin to the chord midpoint, axis-aligned with the ellipse.
  const hx = (x1 - x2) / 2;
  const hy = (y1 - y2) / 2;
  const x1p = cosPhi * hx + sinPhi * hy;
  const y1p = -sinPhi * hx + cosPhi * hy;

  // F.6.6: scale up radii that are too small to reach the endpoint.
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }

  // F.6.5.2: centre in the primed frame.
  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p;
  const den = rx2 * y1p * y1p + ry2 * x1p * x1p;
  const coef = Math.sqrt(Math.max(0, num / den)) * (largeArc === sweep ? -1 : 1);
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;

  // F.6.5.3: back to user space.
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  // F.6.5.5-6: start angle and sweep.
  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;
  const theta1 = vectorAngle(1, 0, ux, uy);
  let dTheta = vectorAngle(ux, uy, vx, vy);
  if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
  if (sweep && dTheta < 0) dTheta += 2 * Math.PI;

  const count = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI / 2)));
  const delta = dTheta / count;
  const k = (4 / 3) * Math.tan(delta / 4);

  const at = (t: number) => {
    const ct = Math.cos(t);
    const st = Math.sin(t);
    return {
      x: cx + rx * cosPhi * ct - ry * sinPhi * st,
      y: cy + rx * sinPhi * ct + ry * cosPhi * st,
      dx: -rx * cosPhi * st - ry * sinPhi * ct,
      dy: -rx * sinPhi * st + ry * cosPhi * ct,
    };
  };

  const out: CurveTo[] = [];
  let t = theta1;
  let p = at(t);
  for (let i = 0; i < count; i++) {
    const q = at(t + delta);
    const last = i === count - 1;
    out.push({
      command: 'curve-to',
      params: {
        c1x: p.x + k * p.dx,
        c1y: p.y + k * p.dy,
        c2x: q.x - k * q.dx,
        c2y: q.y - k * q.dy,
        x: last ? x2 : q.x,
        y: last ? y2 : q.y,
      },
    });
    t += delta;
    p = q;
  }
  return out;
}

/**
 * Normalise whatever a shape's `content` holds into segments: Penpot's JSON
 * API returns a `d`-like string (`M10.0,10.0L…`), while locally built content
 * is usually already an array.
 */
export function parsePathContent(content: PathContentInput, warnings?: string[]): PathSegment[] {
  if (content == null) return [];
  if (typeof content === 'string')
    return content.trim() === '' ? [] : parsePathData(content, warnings);
  return content.map(cloneSegment);
}

/**
 * Same path, whatever its spelling: the segments of `a` and `b` (strings as
 * Penpot stores them, `M10.0,10.0…`, or segment arrays) match command for
 * command, coordinates within `eps`.
 */
export function samePathContent(a: PathContentInput, b: PathContentInput, eps = 1e-6): boolean {
  const sa = parsePathContent(a);
  const sb = parsePathContent(b);
  if (sa.length !== sb.length) return false;
  return sa.every((x, i) => {
    const y = sb[i]!;
    if (x.command !== y.command) return false;
    if (x.command === 'close-path') return true;
    const px = x.params as unknown as Record<string, number>;
    const py = (y as Exclude<PathSegment, { command: 'close-path' }>).params as unknown as Record<
      string,
      number
    >;
    const keys = new Set([...Object.keys(px), ...Object.keys(py)]);
    for (const k of keys) {
      const u = px[k];
      const v = py[k];
      if (typeof u !== 'number' || typeof v !== 'number' || Math.abs(u - v) > eps) return false;
    }
    return true;
  });
}

export function cloneSegment(s: PathSegment): PathSegment {
  return s.command === 'close-path'
    ? { command: 'close-path' }
    : ({ command: s.command, params: { ...s.params } } as PathSegment);
}
