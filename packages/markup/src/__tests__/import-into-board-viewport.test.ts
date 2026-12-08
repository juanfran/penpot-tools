/**
 * Import into a board lays the markup out in a screen as wide as that board:
 * a responsive snippet written into a 375px phone board takes its mobile
 * media queries and `vw` resolves against 375, not the 2400px measuring page.
 */
import { describe, expect, it } from 'vitest';
import { simulate, type ReplicaFile, type Uuid } from '@penpot-tools/penpot-edit';
import { importViewportWidth, planMarkupImport } from '../import.ts';
import { pageObjects, type Rec } from '../shapes.ts';
import { cardFile } from './helpers.ts';

const RESPONSIVE = `<style>
  .hero { display:flex; flex-direction:row; gap:24px; background:#0000ff; }
  @media (max-width: 600px) { .hero { flex-direction:column; background:#ff0000; } }
</style>
<div class="hero" data-name="Hero"><div data-name="A" style="width:40px;height:40px;background:#000"></div><div data-name="B" style="width:40px;height:40px;background:#000"></div></div>
<div data-name="Bar" style="width:50vw;height:10px;background:#000"></div>`;

async function phone() {
  const { file } = cardFile();
  const board = await planMarkupImport({
    file,
    pageId: file.pageId,
    markup: `<div data-name="Phone" data-type="frame" style="width:375px;height:812px;background:#fff"></div>`,
    position: { x: 0, y: 2000 },
    build: { autoLoadFonts: false },
  });
  const post = simulate(file, board.changes).post as ReplicaFile;
  const phoneId = board.rootIds[0] as Uuid;
  return { file: post, pageId: file.pageId, phoneId };
}

describe('import into a board: the board is the screen', () => {
  it('media queries and vw resolve against the board width', async () => {
    const { file, pageId, phoneId } = await phone();
    const plan = await planMarkupImport({
      file,
      pageId,
      parentId: phoneId,
      markup: RESPONSIVE,
      build: { autoLoadFonts: false },
    });
    const objects = pageObjects(simulate(file, plan.changes).post, pageId) as Record<string, Rec>;
    const named = (n: string) => Object.values(objects).find((o) => o['name'] === n)!;
    const hero = named('Hero');
    expect(hero['fills']).toEqual([{ fillColor: '#ff0000', fillOpacity: 1 }]);
    expect(hero['layoutFlexDir']).toBe('column');
    expect(Number(named('Bar')['width'])).toBeCloseTo(187.5, 0);
  }, 30_000);

  it("importViewportWidth is the board's width into a board", async () => {
    const { file, pageId, phoneId } = await phone();
    const box = pageObjects(file, pageId)[phoneId]!;
    expect(importViewportWidth(RESPONSIVE, Number(box['width']))).toBe(375);
  }, 30_000);
});
