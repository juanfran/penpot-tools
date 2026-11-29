/**
 * Design trial r6 (Opus #1): `<div data-component="Icon / Bell"
 * style="width:18px;height:18px">` made an 18 px copy whose 24 px svg board
 * stayed 24 px (left / top constraints), silently. An svg icon main now
 * scales its layers (`planCreateComponent` artwork rule), so the copy draws
 * the whole bell at 18 px.
 */
import { expect, it } from 'vitest';
import { simulate, type ReplicaFile, type Uuid } from '@penpot-tools/penpot-edit';
import { makeFile } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { pageObjects, type Objects } from '../shapes.ts';

type Rec = Record<string, any>;

it('an 18 px copy of a 24 px svg icon scales its drawing', async () => {
  const file: ReplicaFile = makeFile();
  const pageId = (file as ReplicaFile & { pageId: Uuid }).pageId;
  const plan = await planMarkupImport({
    file,
    pageId,
    position: { x: 0, y: 0 },
    markup: `<div data-name="S" style="display:flex;gap:12px;padding:10px;width:200px">
<div data-main="Icon / Bell" style="width:24px;height:24px;flex:none"><svg data-name="Bell" width="24" height="24" viewBox="0 0 24 24"><path d="M6 9a6 6 0 1 1 12 0c0 6.5 2.5 8.5 2.5 8.5h-17S6 15.5 6 9z" stroke="#111" stroke-width="1.75" fill="none"/></svg></div>
<div data-name="Btn" style="display:flex;padding:8px"><div data-name="Icon" data-component="Icon / Bell" style="width:18px;height:18px"></div></div>
</div>`,
    build: { autoLoadFonts: false },
  });
  const o = pageObjects(simulate(file, plan.changes).post, pageId) as Objects;
  const copy = Object.values(o).find((s) => s['name'] === 'Icon') as Rec;
  const svg = o[(copy['shapes'] as string[])[0]!] as Rec;
  expect(copy['selrect']).toMatchObject({ width: 18, height: 18 });
  expect(svg['selrect'].width).toBeCloseTo(18, 1);
  expect(svg['selrect'].height).toBeCloseTo(18, 1);
  expect(plan.warnings.join('\n')).not.toMatch(/no longer fits/);
});
