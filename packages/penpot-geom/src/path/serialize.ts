import type { PathSegment } from './types.ts';

/** Shortest round-trip form; no `-0`. */
const f = (v: number) => String(Math.abs(v) < 1e-12 ? 0 : v);

/**
 * Segments → SVG path data in the same shape Penpot emits when it serialises
 * `content` to JSON (`to-string` in `common/src/app/common/types/path/impl.cljc`):
 * absolute commands only, `M x,y`, `L x,y`, `C c1x,c1y,c2x,c2y,x,y`, `Z`,
 * no separators between commands. Valid SVG `d` and valid `content` input.
 */
export function serializePathData(segments: readonly PathSegment[]): string {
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
