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
