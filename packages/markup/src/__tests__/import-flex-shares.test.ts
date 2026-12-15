/**
 * `flex: 1` siblings held by a min / max size (designer report, verifier
 * finding F3): CSS grows them from their flex-basis (0) and freezes the ones
 * a min / max clamps; Penpot grows every `fill` layer by equal shares from
 * its min size. The import stores the clamped ones fixed at the browser's
 * size, so both of Penpot's layouts keep the browser's split; what still
 * cannot match is warned with both sizes.
 */
import { describe, expect, it } from 'vitest';
import { simulate, withLayout, type ReplicaFile } from '@penpot-tools/penpot-edit';
import { planMarkupImport } from '../import.ts';
import { pageObjects, type Rec } from '../shapes.ts';
import { cardFile, sameSizeText } from './helpers.ts';

const CASES: Record<string, { markup: string; names: string[] }> = {
  'min-width (sidebar + main)': {
    markup: `<div data-name="Shell" style="display:flex;width:500px;height:60px"><div data-name="Main" style="flex:1;background:#2563eb"></div><div data-name="Side" style="flex:1;min-width:300px;background:#f59e0b"></div></div>`,
    names: ['Main', 'Side'],
  },
  'max-width': {
    markup: `<div data-name="Shell" style="display:flex;width:500px;height:60px"><div data-name="Main" style="flex:1;background:#2563eb"></div><div data-name="Side" style="flex:1;max-width:120px;background:#f59e0b"></div></div>`,
    names: ['Main', 'Side'],
  },
  'min and max with margins, gap, padding and a fixed item': {
    markup: `<div data-name="Row" style="display:flex;gap:8px;padding:12px;width:560px;height:80px;box-sizing:border-box">
      <div data-name="Grow max" style="flex:1;max-width:160px;margin:10px;background:#2563eb"></div>
      <div data-name="Grow min" style="flex:1;min-width:200px;margin-left:20px;background:#0ea5e9"></div>
      <div data-name="Plain" style="flex:1;background:#111827"></div>
      <div data-name="Fixed" style="width:60px;background:#22c55e"></div>
    </div>`,
    names: ['Grow max', 'Grow min', 'Plain', 'Fixed'],
  },
  // verifier B4 F2: a wrapping row shares per line, as both Penpot layouts do
  'wrapping row, one line, margins (fs-wrapm)': {
    markup: `<div data-name="WRow" style="display:flex;flex-wrap:wrap;gap:8px;width:660px">
      <div data-name="WA" style="flex:1;height:40px;margin:10px 20px;min-width:240px;max-width:300px;background:#d97706"></div>
      <div data-name="WB" style="flex:1;height:40px;margin:6px;min-width:150px;max-width:260px;background:#b45309"></div>
      <div data-name="WC" style="flex:1;height:40px;margin:6px;min-width:150px;max-width:260px;background:#92400e"></div>
    </div>`,
    names: ['WA', 'WB', 'WC'],
  },
  'wrapping row, one line, no margins (fs-wrapnom)': {
    markup: `<div data-name="WRow" style="display:flex;flex-wrap:wrap;gap:8px;width:660px">
      <div data-name="WA" style="flex:1;height:40px;min-width:240px;max-width:300px;background:#d97706"></div>
      <div data-name="WB" style="flex:1;height:40px;min-width:150px;max-width:260px;background:#b45309"></div>
      <div data-name="WC" style="flex:1;height:40px;min-width:150px;max-width:260px;background:#92400e"></div>
    </div>`,
    names: ['WA', 'WB', 'WC'],
  },
  'wrapping row, two lines': {
    markup: `<div data-name="WRow" style="display:flex;flex-wrap:wrap;gap:10px;width:500px">
      <div data-name="WA" style="flex:1;height:40px;min-width:260px;background:#d97706"></div>
      <div data-name="WB" style="flex:1;height:40px;min-width:150px;background:#b45309"></div>
      <div data-name="WC" style="flex:1;height:40px;min-width:150px;background:#92400e"></div>
    </div>`,
    names: ['WA', 'WB', 'WC'],
  },
  'column with min-height': {
    markup: `<div data-name="Col" style="display:flex;flex-direction:column;width:100px;height:400px"><div data-name="Top" style="flex:1;min-height:250px;background:#2563eb"></div><div data-name="Bottom" style="flex:1;background:#f59e0b"></div></div>`,
    names: ['Top', 'Bottom'],
  },
};

async function importLaidOut(markup: string, renderer: 'svg' | 'wasm') {
  const { file } = cardFile();
  const plan = await planMarkupImport({
    file,
    pageId: file.pageId,
    markup,
    position: { x: 0, y: 800 },
    build: { autoLoadFonts: false },
  });
  const planned = simulate(file, plan.changes).post;
  const lay = await withLayout(file, plan.changes, {
    measureText: sameSizeText as never,
    renderer,
  });
  const after = simulate(file, lay.changes).post;
  return { planned, after, pageId: file.pageId, warnings: plan.warnings };
}

const named = (f: ReplicaFile, pageId: string, name: string): Rec =>
  Object.values(pageObjects(f, pageId as never)).find((o) => o['name'] === name)!;
const box = (s: Rec) =>
  [s['x'], s['y'], s['width'], s['height']].map((v) => Math.round((v as number) * 10) / 10);

describe('flex:1 siblings with min / max sizes (import)', () => {
  for (const [title, c] of Object.entries(CASES)) {
    it.each(['svg', 'wasm'] as const)(
      `${title}: Penpot's %s layout keeps the browser's sizes`,
      async (renderer) => {
        const { planned, after, pageId, warnings } = await importLaidOut(c.markup, renderer);
        for (const n of c.names)
          expect([n, ...box(named(after, pageId, n))]).toEqual([
            n,
            ...box(named(planned, pageId, n)),
          ]);
        expect(warnings.join('\n')).not.toMatch(/shares the space/);
      },
    );
  }

  it('the sidebar case: Main 200 / Side 300 as in the browser; Side is fixed, Main still fills', async () => {
    const { planned, after, pageId } = await importLaidOut(
      CASES['min-width (sidebar + main)']!.markup,
      'svg',
    );
    expect(named(planned, pageId, 'Main')['width']).toBe(200);
    expect(named(after, pageId, 'Main')['width']).toBe(200);
    expect(named(after, pageId, 'Side')['width']).toBe(300);
    expect(named(after, pageId, 'Side')['layoutItemHSizing']).toBe('fix');
    expect(named(after, pageId, 'Main')['layoutItemHSizing']).toBe('fill');
  });

  it('what Penpot cannot share like CSS (flex:1 next to flex:2) is warned with both sizes', async () => {
    const { warnings } = await importLaidOut(
      `<div data-name="Shell" style="display:flex;width:300px;height:60px"><div data-name="One" style="flex:1;background:#2563eb"></div><div data-name="Two" style="flex:2;background:#f59e0b"></div></div>`,
      'svg',
    );
    const w = warnings.join('\n');
    expect(w).toMatch(/"Shell".*shares the space/);
    expect(w).toContain('"One" 100px in the browser, 150px in Penpot');
    expect(w).toContain('"Two" 200px in the browser, 150px in Penpot');
  });

  it('wrapping row: browser sizes per line (fs-wrapm: 240 / 170 / 170, A fixed)', async () => {
    const { after, pageId } = await importLaidOut(
      CASES['wrapping row, one line, margins (fs-wrapm)']!.markup,
      'wasm',
    );
    expect(['WA', 'WB', 'WC'].map((n) => named(after, pageId, n)['width'])).toEqual([
      240, 170, 170,
    ]);
    expect(named(after, pageId, 'WA')['layoutItemHSizing']).toBe('fix');
    expect(named(after, pageId, 'WB')['layoutItemHSizing']).toBe('fill');
  });

  it('wrapping row whose lines Penpot breaks elsewhere (a flex-basis) is warned with both', async () => {
    const { warnings } = await importLaidOut(
      `<div data-name="WRow" style="display:flex;flex-wrap:wrap;width:500px"><div data-name="WA" style="flex:1 1 200px;min-width:100px;height:40px;background:#d97706"></div><div data-name="WB" style="flex:1 1 200px;min-width:100px;height:40px;background:#b45309"></div><div data-name="WC" style="flex:1 1 200px;min-width:100px;height:40px;background:#92400e"></div></div>`,
      'svg',
    );
    const w = warnings.join('\n');
    expect(w).toContain('"WA" 250px in the browser, 166.7px in Penpot');
    expect(w).toContain(
      'its lines differ: "WA", "WB" | "WC" in the browser, "WA", "WB", "WC" in Penpot',
    );
  });
});
