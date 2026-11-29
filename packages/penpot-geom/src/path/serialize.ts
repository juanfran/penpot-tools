import type { PathSegment } from './types.ts';

export interface SerializeOptions {
  /** Max decimals. Omit to keep full precision (shortest round-trip form). */
  precision?: number;
}

export function formatNumber(v: number, precision?: number): string {
  let n = precision === undefined ? v : Number(v.toFixed(precision));
  if (Object.is(n, -0) || Math.abs(n) < 1e-12) n = 0;
  return String(n);
}

/**
 * Segments → SVG path data in the same shape Penpot emits when it serialises
 * `content` to JSON (`to-string` in `common/src/app/common/types/path/impl.cljc`):
 * absolute commands only, `M x,y`, `L x,y`, `C c1x,c1y,c2x,c2y,x,y`, `Z`,
 * no separators between commands. Valid SVG `d` and valid `content` input.
 */
export function serializePathData(
  segments: readonly PathSegment[],
  opts: SerializeOptions = {},
): string {
  const f = (v: number) => formatNumber(v, opts.precision);
  let out = '';
  for (const s of segments) {
    switch (s.command) {
      case 'move-to':
        out += `M${f(s.params.x)},${f(s.params.y)}`;
        break;
      case 'line-to':
        out += `L${f(s.params.x)},${f(s.params.y)}`;
        break;
      case 'curve-to': {
        const p = s.params;
        out += `C${f(p.c1x)},${f(p.c1y)},${f(p.c2x)},${f(p.c2y)},${f(p.x)},${f(p.y)}`;
        break;
      }
      case 'close-path':
        out += 'Z';
        break;
    }
  }
  return out;
}
