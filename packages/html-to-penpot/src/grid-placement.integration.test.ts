/**
 * Grid item placement against Chromium: every item's cell (row, column,
 * spans) must be where the browser laid it out, and the grid must have the
 * browser's track count (no extra rows or columns). Tracks are fixed 50px
 * with 10px gaps and every item stretches, so each item's box gives its
 * lines exactly. Random grids (seeded) cover spans, explicit / negative /
 * named lines, areas, `order`, dense and column flow, implicit tracks
 * before and after the explicit grid; the designer report's grids are
 * checked by name.
 */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { buildShapesFromHtml } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;
const T = 50;
const G = 10;

type Rec = Record<string, any>;

/** Each named grid's items: Chromium's place vs the import's cell, and the track counts. */
async function compare(html: string) {
  const built = await buildShapesFromHtml(
    `<div style="display:flex;flex-direction:column;align-items:start;gap:20px">${html}</div>`,
    { pageId: PAGE_ID, autoLoadFonts: false, wrap: 'never', rootPosition: { x: 0, y: 0 } },
  );
  const byId = new Map(built.shapes.map((s) => [s.id, s as unknown as Rec]));
  const diffs: string[] = [];
  for (const g of built.measured.filter((n) => /grid/.test(n.computedStyle.display))) {
    const shape = byId.get(built.nodeToShape.get(g.index)!)!;
    const name = g.dataAttrs['data-name'];
    const cells = Object.values(shape['layoutGridCells'] as Record<string, Rec>);
    const rows = Math.round((g.rect.height + G) / (T + G));
    const cols = Math.round((g.rect.width + G) / (T + G));
    const ours = `${shape['layoutGridRows'].length}x${shape['layoutGridColumns'].length}`;
    if (ours !== `${rows}x${cols}`)
      diffs.push(`${name}: tracks chromium ${rows}x${cols}, ours ${ours}`);
    for (const ci of g.childIndices) {
      const k = built.measured[ci]!;
      const id = built.nodeToShape.get(ci)!;
      const kName = k.dataAttrs['data-name'];
      // overlapping explicit items share a cell (warned): Penpot cells cannot overlap
      if (built.warnings.some((w) => w.includes(`"${kName}" was put in the existing cell`)))
        continue;
      const r = Math.round((k.rect.y - g.rect.y) / (T + G)) + 1;
      const c = Math.round((k.rect.x - g.rect.x) / (T + G)) + 1;
      const rs = Math.round((k.rect.height + G) / (T + G));
      const cs = Math.round((k.rect.width + G) / (T + G));
      const cell = cells.find((x) => (x['shapes'] as string[]).includes(id));
      const got = cell
        ? `${cell['row']}+${cell['rowSpan']},${cell['column']}+${cell['columnSpan']}`
        : 'none';
      if (got !== `${r}+${rs},${c}+${cs}`)
        diffs.push(`${kName}: chromium ${r}+${rs},${c}+${cs}, ours ${got}`);
    }
  }
  return { diffs, warnings: built.warnings };
}

const gridStyle = (extra: string) =>
  `display:grid;grid-auto-rows:${T}px;grid-auto-columns:${T}px;gap:${G}px;width:fit-content;justify-content:start;align-content:start;${extra}`;

/** A seeded random grid: tracks, flow, areas, named lines and its items' placements. */
function randomGrids(seed: number, count: number): string {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = <V>(a: V[]) => a[Math.floor(rnd() * a.length)]!;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const cols = 2 + Math.floor(rnd() * 3);
    const rows = pick([0, 0, 1, 2, 3]);
    const flow = pick(['row', 'row', 'row', 'column', 'row dense', 'column dense']);
    const named = rnd() < 0.4;
    const tpl = (n: number) =>
      named
        ? `${Array.from({ length: n }, (_, k) => `${k % 2 ? '[a] ' : ''}${T}px`).join(' ')} [a]`
        : `repeat(${n},${T}px)`;
    const areas =
      named && rows >= 2
        ? `grid-template-areas:${Array.from(
            { length: rows },
            (_, r) =>
              `'${Array.from({ length: cols }, (_, c) => (r < 2 && c < 2 ? 'x' : r === rows - 1 && c === cols - 1 ? 'y' : '.')).join(' ')}'`,
          ).join(' ')};`
        : '';
    const line = (n: number) => {
      const k = Math.floor(rnd() * (n + 2)) + 1;
      return rnd() < 0.25 ? String(-k) : String(k);
    };
    const place = (axis: 'row' | 'column', n: number) => {
      const r = rnd();
      if (named && r < 0.25)
        return `grid-${axis}: ${pick(['a', '2 a', '-1 a', 'a / span a', 'span a / 3', 'x', 'x / span 2', 'zz', '1 / zz', 'y-start / y-end', 'span 2 a / -1'])}`;
      if (named && r < 0.3) return `grid-area: ${pick(['x', 'y'])}`;
      if (r < 0.45) return '';
      if (r < 0.65) return `grid-${axis}: span ${2 + Math.floor(rnd() * 2)}`;
      if (r < 0.75) return `grid-${axis}: ${line(n)}`;
      if (r < 0.85) return `grid-${axis}: ${line(n)} / span ${1 + Math.floor(rnd() * 2)}`;
      if (r < 0.92) return `grid-${axis}: ${line(n)} / ${line(n)}`;
      return `grid-${axis}: span ${1 + Math.floor(rnd() * 2)} / ${line(n)}`;
    };
    const items = Array.from({ length: 3 + Math.floor(rnd() * 6) }, (_, k) => {
      const st = [
        place('column', cols),
        place('row', rows),
        rnd() < 0.1 ? `order:${Math.floor(rnd() * 3) - 1}` : '',
      ]
        .filter(Boolean)
        .join(';');
      return `<div data-name="s${seed}g${i}k${k}" style="background:#ccc;${st}"></div>`;
    });
    out.push(
      `<div data-name="s${seed}g${i}" style="${gridStyle(`${areas}grid-template-columns:${tpl(cols)};${rows ? `grid-template-rows:${tpl(rows)};` : ''}grid-auto-flow:${flow}`)}">${items.join('')}</div>`,
    );
  }
  return out.join('');
}

describe('grid placement matches Chromium', () => {
  it('the designer report grid: 1fr 2fr 120px columns, spans, a row-locked item', async () => {
    // At 5ce31a1 "Wide" went to a new row: the row-locked "Second row" took an
    // implicit 4th column the cursor did not count.
    const { diffs, warnings } = await compare(`
      <div data-name="Spans" style="${gridStyle('grid-template-columns:repeat(3,50px)')}">
        <div data-name="Feature" style="grid-column: span 2"></div>
        <div data-name="Tall" style="grid-row: span 2"></div>
        <div data-name="Second row" style="grid-row: 2"></div>
        <div data-name="Card"></div>
        <div data-name="Wide" style="grid-column: span 2"></div>
        <div data-name="Banner" style="grid-column: 1 / -1; grid-row: 2"></div>
      </div>
      <div data-name="Order" style="${gridStyle('grid-template-columns:repeat(4,50px)')}">
        <div data-name="O1" style="grid-column: span 2"></div>
        <div data-name="O2" style="grid-row: 1 / 3"></div>
        <div data-name="O3" style="grid-row: 1"></div>
        <div data-name="O4" style="grid-row: 2 / span 1"></div>
        <div data-name="O5" style="grid-column: 5 / span 1; grid-row: span 3; order: -1"></div>
        <div data-name="O6" style="grid-row: span 2"></div>
        <div data-name="O7" style="grid-column: span 3"></div>
        <div data-name="O8"></div>
      </div>
      <div data-name="Before" style="${gridStyle('grid-template-columns:repeat(3,50px);grid-template-rows:repeat(2,50px)')}">
        <div data-name="B1" style="grid-row: span 1 / -3"></div>
        <div data-name="B2" style="grid-row: 4 / span 2"></div>
        <div data-name="B3" style="grid-column: 1 / 4"></div>
        <div data-name="B4"></div>
      </div>
      <div data-name="Dense" style="${gridStyle('grid-template-columns:repeat(3,50px);grid-auto-flow:row dense')}">
        <div data-name="D1"></div>
        <div data-name="D2" style="grid-column: span 3"></div>
        <div data-name="D3" style="grid-column: span 2"></div>
        <div data-name="D4"></div>
        <div data-name="D5"></div>
      </div>`);
    expect(diffs).toEqual([]);
    // the tracks the template does not have are said, not added silently
    const all = warnings.join('\n');
    expect(all).toMatch(
      /"Spans": grid: grid-template-columns has 3 columns, the items need 4: 1 column \(grid-auto-columns: 50px\) added after them, as the browser does \("Second row", "Wide"\)/,
    );
    expect(all).toMatch(
      /"Before": grid: "B1" starts before line 1 of the grid .*: 1 row \(grid-auto-rows: 50px\) added in front/,
    );
    expect(all).not.toMatch(/dense is approximated/);
  }, 30_000);

  for (const seed of [1, 7, 23, 31]) {
    it(`random grids, seed ${seed}`, async () => {
      const { diffs } = await compare(randomGrids(seed, 40));
      expect(diffs).toEqual([]);
    }, 60_000);
  }
});
