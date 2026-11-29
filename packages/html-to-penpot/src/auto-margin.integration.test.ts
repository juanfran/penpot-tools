/** Auto margins of flex items → what Penpot can express (`build/auto-margin.ts`). */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { htmlToChanges } from './index';

const PAGE_ID = '00000000-0000-0000-0000-0000000000cc' as Uuid;
type Obj = Record<string, unknown>;

async function build(html: string) {
  const b = await htmlToChanges(html, { pageId: PAGE_ID, autoLoadFonts: false });
  const shapes = b.shapes as unknown as Obj[];
  return { byName: (n: string) => shapes.find((s) => s['name'] === n)!, warnings: b.warnings };
}

const ROW = (
  count: string,
) => `<div data-name="Nav" style="width:200px; display:flex; align-items:center; gap:10px; padding:8px">
  <div data-name="Icon" style="width:16px; height:16px; background:#000"></div>
  <div data-name="Label" style="width:40px; height:17px; background:#ccc"></div>
  <div data-name="Count" style="${count}; width:30px; height:16px; background:#7c5cff"></div>
</div>`;

describe('auto margins', () => {
  it('turns margin-left:auto into an End group that fills the rest of the row', async () => {
    const { byName, warnings } = await build(ROW('margin-left:auto'));
    // The invented wrapper is announced.
    expect(warnings).toEqual([
      '"End group": added to keep margin-left:auto of "Count" (Penpot has no auto margins): it fills the rest of the line and packs them at its end; its align-items follows the line\'s, change both to realign.',
    ]);
    const group = byName('End group');
    expect(group).toMatchObject({
      type: 'frame',
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutJustifyContent: 'end',
      layoutAlignItems: 'center',
      layoutItemHSizing: 'fill',
      parentId: byName('Nav')['id'],
      x: 8 + 16 + 10 + 40 + 10,
      width: 200 - 8 - 84,
      layoutItemMinW: 30,
      fills: [],
    });
    const count = byName('Count');
    expect(count['parentId']).toBe(group['id']);
    expect(count['x']).toBe(200 - 8 - 30); // where Chromium put it
    expect(count['layoutItemMargin']).toBeUndefined();
  }, 20_000);

  it('maps a cross-axis auto margin to align-self', async () => {
    const { byName } = await build(ROW('margin-top:auto'));
    expect(byName('Count')).toMatchObject({ layoutItemAlignSelf: 'end' });
    expect(byName('Count')['layoutItemMargin']).toBeUndefined();
  }, 20_000);

  it('keeps the px and warns where Penpot has no equivalent', async () => {
    const { byName, warnings } = await build(ROW('margin-left:auto; margin-right:auto'));
    expect(byName('End group')).toBeUndefined();
    expect(warnings.join('\n')).toMatch(
      /"Count": margin-left:auto has no Penpot equivalent here \(several auto margins\); kept as a fixed \d+px margin/,
    );
  }, 20_000);
});
