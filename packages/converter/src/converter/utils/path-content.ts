import type { PathContent } from '../../penpot.types';

/**
 * A path / bool `content` as SVG path data. Penpot's read API sends a string
 * (`M10.0,10.0L…Z`); content built or held locally (an engine replica, a
 * change's `obj`) is a segment array (`{command, params}`). Both draw the
 * same path; segments serialise like penpot-geom's `serializePathData`.
 */
export function pathContentToD(content: PathContent | null | undefined): string {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const n = (v: unknown) => {
    const x = typeof v === 'number' && Number.isFinite(v) ? v : 0;
    return String(Object.is(x, -0) ? 0 : x);
  };
  let out = '';
  for (const s of content) {
    const p = (s?.params ?? {}) as Record<string, unknown>;
    switch (s?.command) {
      case 'move-to':
        out += `M${n(p['x'])},${n(p['y'])}`;
        break;
      case 'line-to':
        out += `L${n(p['x'])},${n(p['y'])}`;
        break;
      case 'curve-to':
        out += `C${n(p['c1x'])},${n(p['c1y'])},${n(p['c2x'])},${n(p['c2y'])},${n(p['x'])},${n(p['y'])}`;
        break;
      case 'close-path':
        out += 'Z';
        break;
    }
  }
  return out;
}

/**
 * A number for compact SVG output: at most 2 decimals (≤ 0.005px off, far
 * below a device pixel), no trailing zeros, no `-0`.
 */
export function svgNum(v: number): string {
  const r = Math.round(v * 100) / 100;
  return String(r === 0 ? 0 : r);
}

/** Parameters each SVG path command takes per segment. */
const PARAM_COUNT: Record<string, number> = {
  m: 2,
  l: 2,
  h: 1,
  v: 1,
  c: 6,
  s: 4,
  q: 4,
  t: 2,
  z: 0,
};

const PATH_TOKEN_RE =
  /([MmLlHhVvCcSsQqTtZz])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)|([\s,]+)/y;

/**
 * Path data moved by `(-ox, -oy)` and rounded with `svgNum`, for an `<svg>`
 * whose viewBox starts at the shape's own box (`0 0 w h`) instead of its page
 * position: `M2575.0,-8164.0L2579.0,-8160.0` at origin (2575, -8164) becomes
 * `M0 0L4 4`. Absolute commands are shifted, relative ones only rounded (a
 * path's first `m` is absolute, as in SVG). Returns null for data it does not
 * parse (arcs, stray tokens) so the caller keeps the original.
 */
export function compactPathD(
  content: PathContent | null | undefined,
  ox: number,
  oy: number,
): string | null {
  const d = pathContentToD(content);
  const tokens: (string | number)[] = [];
  PATH_TOKEN_RE.lastIndex = 0;
  while (PATH_TOKEN_RE.lastIndex < d.length) {
    const m = PATH_TOKEN_RE.exec(d);
    if (!m) return null;
    if (m[1]) tokens.push(m[1]);
    else if (m[2]) tokens.push(Number(m[2]));
  }
  let out = '';
  let i = 0;
  let first = true;
  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (typeof cmd !== 'string') return null;
    const lower = cmd.toLowerCase();
    const n = PARAM_COUNT[lower];
    if (n === undefined) return null;
    if (n === 0) {
      out += 'Z';
      continue;
    }
    let segCmd = cmd;
    do {
      const nums = tokens.slice(i, i + n);
      if (nums.length < n || nums.some((t) => typeof t !== 'number')) return null;
      i += n;
      // the very first moveto is absolute even when written `m`
      const outCmd = first && lower === 'm' ? 'M' : segCmd;
      const abs = outCmd === outCmd.toUpperCase();
      const shifted = (nums as number[]).map((v, k) => {
        if (!abs) return v;
        if (lower === 'h') return v - ox;
        if (lower === 'v') return v - oy;
        return k % 2 === 0 ? v - ox : v - oy;
      });
      out += outCmd + shifted.map(svgNum).join(' ');
      first = false;
      // further coordinate pairs after a moveto are linetos (SVG spec)
      if (lower === 'm') segCmd = cmd === 'M' ? 'L' : 'l';
    } while (i < tokens.length && typeof tokens[i] === 'number');
  }
  return out;
}
