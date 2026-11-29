import { describe, expect, it } from 'vitest';
import {
  decodePathData,
  encodePathData,
  javaDoubleToString,
  pathDataToString,
  type PathSegment,
} from './path-data.ts';
import { decode, JSON_COMPAT } from './transit.ts';

const segments: PathSegment[] = [
  { command: 'move-to', params: { x: 0, y: 0 } },
  { command: 'line-to', params: { x: 10.5, y: 0 } },
  { command: 'line-to', params: { x: 10.5, y: 20 } },
  { command: 'curve-to', params: { c1x: 0.0001, c1y: 2, c2x: 3, c2y: 4, x: 5, y: 6 } },
  { command: 'line-to', params: { x: 12345678, y: 0.3 } },
  { command: 'close-path', params: {} },
];

/** What a real Penpot (devenv, Nov 2026) answered over JSON for this content. */
const SERVER_JSON =
  'M0.0,0.0L10.5,0.0L10.5,20.0C9.999999747378752E-5,2.0,3.0,4.0,5.0,6.0L1.2345678E7,0.30000001192092896Z';

describe('path data', () => {
  it('encodes 28-byte little-endian segments and decodes them back', () => {
    const bytes = encodePathData(segments);
    expect(bytes.byteLength).toBe(28 * segments.length);
    expect(new DataView(bytes.buffer).getInt16(28 * 3, true)).toBe(3);
    const back = decodePathData(bytes);
    expect(back.map((s) => s.command)).toEqual(segments.map((s) => s.command));
    expect(back[1]).toEqual({ command: 'line-to', params: { x: 10.5, y: 0 } });
  });

  it('prints exactly what the JSON API prints', () => {
    expect(pathDataToString(encodePathData(segments))).toBe(SERVER_JSON);
  });

  it('JSON_COMPAT turns ~#penpot/path-data into that string', () => {
    const b64 = Buffer.from(encodePathData(segments)).toString('base64');
    expect(decode({ '~:content': { '~#penpot/path-data': '~b' + b64 } }, JSON_COMPAT)).toEqual({
      content: SERVER_JSON,
    });
  });

  it('formats doubles like Java', () => {
    expect([0, -0, 1, 100, 0.5, 1e7, 1.5e-4, 1e-3, 123456.789, -2].map(javaDoubleToString)).toEqual(
      ['0.0', '-0.0', '1.0', '100.0', '0.5', '1.0E7', '1.5E-4', '0.001', '123456.789', '-2.0'],
    );
  });
});
