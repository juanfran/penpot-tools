/**
 * Penpot's binary path content (`~#penpot/path-data`, feature
 * `fdata/path-data`). Layout, read from Penpot's
 * `common/src/app/common/types/path/impl.cljc`: one 28-byte little-endian
 * segment per command —
 *
 *   offset 0  int16   command: 1 move-to, 2 line-to, 3 curve-to, 4 close-path
 *   offset 4  float32 c1x     offset 8  float32 c1y
 *   offset 12 float32 c2x     offset 16 float32 c2y
 *   offset 20 float32 x       offset 24 float32 y
 *
 * The JSON API sends the same content as a string (`M1,2L3.0,4.5…Z`), each
 * float printed with Java's `Double.toString`. `pathDataToString` reproduces
 * that string exactly so a Transit `get-file` matches the JSON one.
 */

export const PATH_SEGMENT_SIZE = 28;

export type PathSegment =
  | { command: 'move-to'; params: { x: number; y: number } }
  | { command: 'line-to'; params: { x: number; y: number } }
  | {
      command: 'curve-to';
      params: { x: number; y: number; c1x: number; c1y: number; c2x: number; c2y: number };
    }
  | { command: 'close-path'; params: Record<string, never> };

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Decode binary path content into segments. Unknown command codes are skipped (as Penpot does). */
export function decodePathData(bytes: Uint8Array): PathSegment[] {
  const dv = view(bytes);
  const out: PathSegment[] = [];
  const n = Math.floor(bytes.byteLength / PATH_SEGMENT_SIZE);
  for (let i = 0; i < n; i++) {
    const o = i * PATH_SEGMENT_SIZE;
    const type = dv.getInt16(o, true);
    const x = dv.getFloat32(o + 20, true);
    const y = dv.getFloat32(o + 24, true);
    if (type === 1) out.push({ command: 'move-to', params: { x, y } });
    else if (type === 2) out.push({ command: 'line-to', params: { x, y } });
    else if (type === 3) {
      out.push({
        command: 'curve-to',
        params: {
          x,
          y,
          c1x: dv.getFloat32(o + 4, true),
          c1y: dv.getFloat32(o + 8, true),
          c2x: dv.getFloat32(o + 12, true),
          c2y: dv.getFloat32(o + 16, true),
        },
      });
    } else if (type === 4) out.push({ command: 'close-path', params: {} });
  }
  return out;
}

/** Encode segments into Penpot's binary path content. */
export function encodePathData(segments: readonly PathSegment[]): Uint8Array {
  const bytes = new Uint8Array(segments.length * PATH_SEGMENT_SIZE);
  const dv = view(bytes);
  segments.forEach((s, i) => {
    const o = i * PATH_SEGMENT_SIZE;
    switch (s.command) {
      case 'move-to':
      case 'line-to':
        dv.setInt16(o, s.command === 'move-to' ? 1 : 2, true);
        dv.setFloat32(o + 20, s.params.x, true);
        dv.setFloat32(o + 24, s.params.y, true);
        break;
      case 'curve-to':
        dv.setInt16(o, 3, true);
        dv.setFloat32(o + 4, s.params.c1x, true);
        dv.setFloat32(o + 8, s.params.c1y, true);
        dv.setFloat32(o + 12, s.params.c2x, true);
        dv.setFloat32(o + 16, s.params.c2y, true);
        dv.setFloat32(o + 20, s.params.x, true);
        dv.setFloat32(o + 24, s.params.y, true);
        break;
      case 'close-path':
        dv.setInt16(o, 4, true);
        break;
    }
  });
  return bytes;
}

/** Java `Double.toString` (JDK 19+ shortest-repr digits): `100.0`, `0.5`, `1.0E7`, `1.0E-4`. */
export function javaDoubleToString(v: number): string {
  if (Number.isNaN(v)) return 'NaN';
  if (v === Infinity) return 'Infinity';
  if (v === -Infinity) return '-Infinity';
  if (v === 0) return Object.is(v, -0) ? '-0.0' : '0.0';
  const a = Math.abs(v);
  if (a >= 1e-3 && a < 1e7) {
    const s = String(v);
    return s.includes('.') ? s : s + '.0';
  }
  const [mant, exp] = v.toExponential().split('e') as [string, string];
  const m = mant.includes('.') ? mant : mant + '.0';
  return `${m}E${exp.startsWith('+') ? exp.slice(1) : exp}`;
}

/** The string Penpot's JSON API sends for this path content. */
export function pathDataToString(bytes: Uint8Array): string {
  const f = javaDoubleToString;
  let out = '';
  for (const s of decodePathData(bytes)) {
    const p = s.params as Record<string, number>;
    if (s.command === 'move-to') out += `M${f(p.x!)},${f(p.y!)}`;
    else if (s.command === 'line-to') out += `L${f(p.x!)},${f(p.y!)}`;
    else if (s.command === 'curve-to') {
      out += `C${f(p.c1x!)},${f(p.c1y!)},${f(p.c2x!)},${f(p.c2y!)},${f(p.x!)},${f(p.y!)}`;
    } else out += 'Z';
  }
  return out;
}
