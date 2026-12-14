import { describe, expect, it } from 'vitest';
import type { PickedComputedStyle } from '../types';
import { fillsFromComputed } from './fills';

const ID = '11111111-2222-3333-4444-555555555555';
const style = (s: Partial<PickedComputedStyle>) => s as PickedComputedStyle;

describe('fillsFromComputed: url() backgrounds', () => {
  it('url(penpot-media:<id>) of a file image is an image fill above the colour', () => {
    const warnings: string[] = [];
    const fills = fillsFromComputed(
      style({
        backgroundImage: `url("penpot-media:${ID}")`,
        backgroundSize: 'cover',
        backgroundColor: 'rgb(255, 0, 0)',
      }),
      undefined,
      warnings,
      { [ID]: { width: 800, height: 600, mtype: 'image/jpeg' } },
    );
    expect(fills[0]).toEqual({
      fillOpacity: 1,
      fillImage: { id: ID, width: 800, height: 600, mtype: 'image/jpeg', keepAspectRatio: true },
    });
    expect(fills[1]).toMatchObject({ fillOpacity: 1 });
    expect(warnings).toEqual([]);
  });

  it('any other url() is dropped with a warning naming penpot-media', () => {
    const warnings: string[] = [];
    expect(
      fillsFromComputed(
        style({ backgroundImage: 'url("https://x.test/a.png")' }),
        undefined,
        warnings,
      ),
    ).toEqual([]);
    expect(warnings[0]).toBe(
      'background-image url("https://x.test/a.png") is not an image of this file: dropped; use url(penpot-media:<id>) (write_markup uploads data:, file and http(s) images itself; upload_media uploads files)',
    );
  });
});

describe('fillsFromComputed: unsupported layers', () => {
  it('a conic gradient is quoted whole (never cut inside its parentheses) and the next layer kept', () => {
    const warnings: string[] = [];
    const conic = 'conic-gradient(rgb(255, 0, 0), rgb(255, 255, 0), rgb(0, 0, 255))';
    const fills = fillsFromComputed(
      style({
        backgroundImage: `${conic}, linear-gradient(rgb(0, 0, 0), rgb(255, 255, 255))`,
        backgroundColor: 'rgba(0, 0, 0, 0)',
      }),
      undefined,
      warnings,
    );
    expect(fills).toHaveLength(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`"${conic}"`);
  });

  it('a very long unsupported layer is named by its function', () => {
    const warnings: string[] = [];
    const stops = Array.from({ length: 12 }, (_, i) => `rgb(${i * 20}, 0, 0) ${i * 8}%`).join(', ');
    fillsFromComputed(
      style({ backgroundImage: `conic-gradient(from 90deg, ${stops})` }),
      undefined,
      warnings,
    );
    expect(warnings[0]).toMatch(
      /^background layer "conic-gradient\(from 90deg, .*, …\)" is not supported/,
    );
    expect((warnings[0]!.match(/\(/g) ?? []).length).toBe((warnings[0]!.match(/\)/g) ?? []).length);
  });
});
