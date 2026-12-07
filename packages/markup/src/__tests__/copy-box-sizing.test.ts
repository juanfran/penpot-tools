/**
 * A copy of a main declared in the same markup is laid out with the main's
 * own CSS, box-sizing included: a content-box main 120px wide with padding
 * and a border is 154 wide, and so are its copies (only stand-ins for mains
 * already in the file default to border-box, their size being a border box).
 */
import { expect, it } from 'vitest';
import { simulate, type ReplicaFile, type Uuid } from '@penpot-tools/penpot-edit';
import { makeFile } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { pageObjects, type Objects } from '../shapes.ts';

type Rec = Record<string, any>;

async function widths(markup: string): Promise<Record<string, number[]>> {
  const file: ReplicaFile = makeFile();
  const pageId = (file as ReplicaFile & { pageId: Uuid }).pageId;
  const plan = await planMarkupImport({
    file,
    pageId,
    position: { x: 0, y: 0 },
    markup,
    build: { autoLoadFonts: false },
  });
  const o = pageObjects(simulate(file, plan.changes).post, pageId) as Objects;
  const out: Record<string, number[]> = {};
  for (const s of Object.values(o) as Rec[])
    (out[s['name'] as string] ??= []).push(Math.round(s['selrect'].width));
  return out;
}

const CHIP = 'width:120px;height:20px;padding:0 16px;border:1px solid #000;display:flex';

it('copies of a content-box main take its box: main and copies are 154 wide', async () => {
  const w = await widths(`<div data-name="S" style="display:flex;gap:8px;align-items:flex-start">
<div data-main="Chip" style="${CHIP}"></div>
<div data-name="Copy" data-component="Chip"></div>
<div data-name="Placed" data-component="Chip" style="align-self:center;margin-left:4px"></div>
<div data-name="Sized" data-component="Chip" style="width:120px"></div>
</div>`);
  expect(w['Chip']).toEqual([154]);
  expect(w['Copy']).toEqual([154]);
  expect(w['Placed']).toEqual([154]);
  // a size the copy is given is its Penpot size (a border box)
  expect(w['Sized']).toEqual([120]);
});

it('variant copies match their variant mains', async () => {
  const w =
    await widths(`<div data-name="S" style="display:flex;flex-direction:column;align-items:flex-start;gap:8px">
<div data-variants="Tag" style="display:flex;gap:8px;align-items:flex-start">
<div data-main data-variant="Size=S" style="${CHIP}"></div>
<div data-main data-variant="Size=L" style="${CHIP.replace('120px', '200px')}"></div>
</div>
<div data-name="Small" data-component="Tag" data-variant="Size=S"></div>
<div data-name="Large" data-component="Tag" data-variant="Size=L"></div>
</div>`);
  expect(w['Small']).toEqual([154]);
  expect(w['Large']).toEqual([234]);
  // the two variant mains (the set board is named Tag too)
  expect(w['Tag']?.sort((a, b) => a - b).slice(0, 2)).toEqual([154, 234]);
});
