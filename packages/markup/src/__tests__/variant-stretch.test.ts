/**
 * The variants of a `data-variants` set are built at the size each has on
 * its own (verifier C, ff30c4f): the set lays them out with `align-items`'
 * default stretch, which made a small variant as tall as the tallest one and
 * its text a fixed box at the top. The ground truth is the same variant
 * imported alone into the set (it hugs); a larger variant does not change,
 * and a fill the variant's own CSS asks for stays.
 */
import { describe, expect, it } from 'vitest';
import { simulate, withLayout, type ReplicaFile, type Uuid } from '@penpot-tools/penpot-edit';
import { makeFile } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { pageObjects, type Rec } from '../shapes.ts';

const pageOf = (f: ReplicaFile) => (f as ReplicaFile & { pageId: Uuid }).pageId;

/** Plan and write as executeWrite does (the layout pass, then the result). */
async function importInto(file: ReplicaFile, markup: string, parentId?: Uuid) {
  const plan = await planMarkupImport({
    file,
    pageId: pageOf(file),
    markup,
    ...(parentId ? { parentId } : { position: { x: 0, y: 0 } }),
    build: { autoLoadFonts: false },
  });
  const opts = plan.intents ? { intents: plan.intents as never } : {};
  const lay = await withLayout(file, plan.changes as never, opts as never);
  return { plan, file: simulate(file, lay.changes, opts).post };
}

const objectsOf = (f: ReplicaFile) => Object.values(pageObjects(f, pageOf(f)));
const set = (f: ReplicaFile) => objectsOf(f).find((o) => o['isVariantContainer'])!;
/** The variant main with this variant name, and its subtree by layer name. */
function variant(f: ReplicaFile, variantName: string) {
  const o = pageObjects(f, pageOf(f));
  const main = Object.values(o).find((s) => s['mainInstance'] && s['variantName'] === variantName)!;
  const sub = (name: string): Rec => {
    const walk = (id: string): Rec | undefined => {
      const s = o[id]!;
      if (s['name'] === name && id !== main['id']) return s;
      for (const k of (s['shapes'] as string[] | undefined) ?? []) {
        const hit = walk(k);
        if (hit) return hit;
      }
      return undefined;
    };
    return walk(main['id'] as string)!;
  };
  return { main, sub };
}
const size = (s: Rec) => [Number(s['width']), Number(s['height'])];

const chip = (values: string, pad: string, font: number, extra = '') =>
  `<div data-main data-variant="${values}" style="display:flex;padding:${pad};background:#3355ff${extra}"><span data-name="Text" style="color:#fff;font-family:sans-serif;font-size:${font}px">Chip</span></div>`;
const S = (extra = '') => chip('Size=S', '4px 8px', 12, extra);
const M = chip('Size=M', '8px 12px', 14);
const L = `<div data-main data-variant="Size=L" style="display:flex;flex-direction:column;padding:12px;gap:4px;background:#3355ff"><div data-name="Inner" style="display:flex;padding:2px;background:#ffffff"><span data-name="Text" style="font-family:sans-serif;font-size:16px">Chip</span></div><span data-name="Note" style="font-family:sans-serif;font-size:10px">note</span></div>`;

/** The variant as it is on its own: imported alone into a set holding another one. */
async function alone(variantMarkup: string, name: string, dir = 'row') {
  const seed = await importInto(
    makeFile(),
    `<div data-variants="Chip" style="display:flex;flex-direction:${dir};gap:16px;padding:16px">${chip('Size=X', '1px', 8)}</div>`,
  );
  const r = await importInto(seed.file, variantMarkup, set(seed.file)['id'] as Uuid);
  return variant(r.file, name);
}

describe('data-variants import: each variant at its own size', () => {
  for (const dir of ['row', 'column'] as const) {
    it(`a ${dir} set: the smaller variants hug, their texts and boards at their natural size`, async () => {
      const { file } = await importInto(
        makeFile(),
        `<div data-variants="Chip" style="display:flex;flex-direction:${dir};gap:16px;padding:16px">${S()}${M}${L}</div>`,
      );
      for (const [markup, name, kids] of [
        [S(), 'S', ['Text']],
        [M, 'M', ['Text']],
        [L, 'L', ['Inner', 'Text', 'Note']],
      ] as const) {
        const own = await alone(markup, name, dir);
        const v = variant(file, name);
        expect(size(v.main), `${dir} ${name}`).toEqual(size(own.main));
        expect(v.main['layoutItemHSizing'], `${dir} ${name}`).toBe('auto');
        expect(v.main['layoutItemVSizing'], `${dir} ${name}`).toBe('auto');
        for (const k of kids) {
          expect(size(v.sub(k)), `${dir} ${name} ${k}`).toEqual(size(own.sub(k)));
          expect(v.sub(k)['growType'], `${dir} ${name} ${k}`).toBe(own.sub(k)['growType']);
          expect(v.sub(k)['layoutItemVSizing'], `${dir} ${name} ${k}`).toBe(
            own.sub(k)['layoutItemVSizing'],
          );
          expect(v.sub(k)['layoutItemHSizing'], `${dir} ${name} ${k}`).toBe(
            own.sub(k)['layoutItemHSizing'],
          );
        }
      }
      // the S chip's text is not a fixed box taller than its line
      expect(variant(file, 'S').sub('Text')['growType']).not.toBe('fixed');
      const [sw, sh] = size(variant(file, 'S').main);
      const [mw, mh] = size(variant(file, 'M').main);
      expect(sh).toBeLessThan(mh);
      if (dir === 'column') expect(sw).toBeLessThan(mw);
    });
  }

  it('a fill or a size the variant’s own CSS asks for stays', async () => {
    const { file } = await importInto(
      makeFile(),
      `<style>.tall{align-self:stretch}</style><div data-variants="Chip" style="display:flex;gap:16px;padding:16px;width:600px;box-sizing:border-box">${S(';align-self:stretch')}${M}${chip('Size=L', '4px', 12, ';height:60px')}${chip('Size=G', '4px', 12, ';flex:1')}<div data-main data-variant="Size=C" class="tall" style="display:flex;padding:4px;background:#000"><span data-name="Text">C</span></div></div>`,
    );
    const s = variant(file, 'S').main;
    expect(s['layoutItemVSizing']).toBe('fill');
    expect(Number(s['height'])).toBe(size(variant(file, 'L').main)[1]);
    const l = variant(file, 'L').main;
    expect(size(l)[1]).toBeGreaterThanOrEqual(60);
    expect(l['layoutItemVSizing']).toBe('fix');
    const g = variant(file, 'G').main;
    expect(g['layoutItemHSizing']).toBe('fill');
    const c = variant(file, 'C').main;
    expect(c['layoutItemVSizing']).toBe('fill');
    expect(Number(c['height'])).toBe(size(l)[1]);
    expect(Number(set(file)['width'])).toBe(600);
  });

  it('copies of each variant take their main’s size', async () => {
    const { file } = await importInto(
      makeFile(),
      `<div data-variants="Chip" style="display:flex;gap:16px;padding:16px">${S()}${M}</div><div data-name="Row" style="display:flex;gap:8px"><div data-name="Copy S" data-component="Chip" data-variant="Size=S"></div><div data-name="Copy M" data-component="Chip" data-variant="Size=M"></div></div>`,
    );
    const copy = (n: string) => objectsOf(file).find((o) => o['name'] === n)!;
    expect(size(copy('Copy S'))).toEqual(size(variant(file, 'S').main));
    expect(size(copy('Copy M'))).toEqual(size(variant(file, 'M').main));
  });
});
