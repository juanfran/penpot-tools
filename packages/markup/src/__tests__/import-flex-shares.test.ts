/**
 * `flex: 1` siblings held by a min / max size (designer report, verifier
 * finding F3): CSS grows them from their flex-basis (0) and freezes the ones
 * a min / max clamps; Penpot grows every `fill` layer by equal shares from
 * its min size. The import stores the ones held at their min fixed at the
 * browser's size (warned: they no longer stretch), so both of Penpot's
 * layouts keep the browser's split; one held at its max stays fill (a fixed
 * max starved its fill siblings to 0.01 on a later resize: verifier B5 F1);
 * what still cannot match is warned with both sizes.
 */
import { describe, expect, it } from 'vitest';
import { planEdit, simulate, withLayout, type ReplicaFile } from '@penpot-tools/penpot-edit';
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
    const { planned, after, pageId, warnings } = await importLaidOut(
      CASES['min-width (sidebar + main)']!.markup,
      'svg',
    );
    expect(named(planned, pageId, 'Main')['width']).toBe(200);
    expect(named(after, pageId, 'Main')['width']).toBe(200);
    expect(named(after, pageId, 'Side')['width']).toBe(300);
    expect(named(after, pageId, 'Side')['layoutItemHSizing']).toBe('fix');
    expect(named(after, pageId, 'Main')['layoutItemHSizing']).toBe('fill');
    expect(named(after, pageId, 'Side')['layoutItemMinW']).toBe(300);
    expect(warnings.join('\n')).toContain(
      '"Side" is stored at a fixed width of 300px (its min-width, where the browser held it; as fill Penpot would draw it 400px: it adds an equal share to each fill layer\'s min size). It no longer stretches when "Shell" grows',
    );
    expect(warnings.join('\n')).toContain('make it fill (edit set layoutItemHSizing: "fill"');
  });

  // verifier B5 F1: M4 (flex:1, 50-90) held at its max was stored fixed at
  // 90; narrowing the row then left M2 at 0.01 (Chromium: 22 / 50)
  const MROW = (w: number) =>
    `<div data-name="MRow" style="display:flex;gap:8px;padding:8px;width:${w}px;height:76px;box-sizing:border-box"><div data-name="M1" style="margin:4px 40px;min-width:80px;max-width:160px;flex:1;height:40px;background:#6366f1"></div><div data-name="M2" style="flex:1;height:60px;background:#22c55e"></div><div data-name="M3" style="width:100px;height:40px;margin-top:20px;background:#f59e0b"></div><div data-name="M4" style="flex:1;margin:10px;min-width:50px;max-width:90px;height:30px;background:#111111"></div></div>`;

  it.each(['svg', 'wasm'] as const)(
    'a flex:1 item held at its max that Penpot holds too stays fill and shrinks later (%s layout)',
    async (renderer) => {
      const { file } = cardFile();
      const plan = await planMarkupImport({
        file,
        pageId: file.pageId,
        markup: MROW(552),
        position: { x: 0, y: 800 },
        build: { autoLoadFonts: false },
      });
      const opts = { measureText: sameSizeText as never, renderer };
      const imported = simulate(file, (await withLayout(file, plan.changes, opts)).changes).post;
      const m4 = named(imported, file.pageId, 'M4');
      expect([
        m4['layoutItemHSizing'],
        m4['width'],
        m4['layoutItemMinW'],
        m4['layoutItemMaxW'],
      ]).toEqual(['fill', 90, 50, 90]);
      // the edit resize the verifier made: 552 → 392 (Layout 600 → 440)
      const row = named(imported, file.pageId, 'MRow');
      const ed = planEdit(imported, {
        pageId: file.pageId,
        ops: [{ op: 'resize', ids: row['id'] as never, width: 392 }],
      });
      const after = simulate(imported, (await withLayout(imported, ed.changes, opts)).changes).post;
      const w = (n: string) =>
        Math.round((named(after, file.pageId, n)['width'] as number) * 100) / 100;
      // Chromium at 392: 80 / 22 / 100 / 50; Penpot shares 152px from the
      // min sizes (80, 0.01, 50 + 7.33 each). M4 fixed at 90 left M2 0.01.
      expect([w('M1'), w('M2'), w('M3'), w('M4')]).toEqual([87.33, 7.34, 100, 57.33]);
    },
  );

  it('a max held next to an inactive min stays fill, warned with both sizes', async () => {
    const { after, pageId, warnings } = await importLaidOut(
      `<div data-name="Shell" style="display:flex;width:600px;height:60px"><div data-name="XA" style="flex:1;min-width:150px;background:#2563eb"></div><div data-name="XB" style="flex:1;max-width:180px;background:#f59e0b"></div><div data-name="XC" style="flex:1;background:#111"></div></div>`,
      'svg',
    );
    expect(['XA', 'XB', 'XC'].map((n) => named(after, pageId, n)['layoutItemHSizing'])).toEqual([
      'fill',
      'fill',
      'fill',
    ]);
    const w = warnings.join('\n');
    expect(w).toContain('"XB" 180px in the browser, 150px in Penpot');
    expect(w).not.toContain('no longer stretch');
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
