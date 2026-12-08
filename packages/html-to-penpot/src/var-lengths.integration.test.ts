/**
 * Sizes written through custom properties: the layer takes what Chromium
 * resolves the `var()` to (a px width fixes it, a 100% one stretches it),
 * whatever the property is named.
 */
import { expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { htmlToChanges } from './index';

const PAGE_ID = '00000000-0000-0000-0000-0000000000ce' as Uuid;
type Obj = Record<string, unknown>;

it('a width through var() sizes the layer as its resolved value does', async () => {
  const b = await htmlToChanges(
    `<style>
:root { --w-2: 100%; --card: 120px; }
.full { width: var(--w-2); }
.card { width: var(--card); }
.fallback { width: var(--missing, 80px); }
</style>
<div data-name="Col" style="display:flex;flex-direction:column;align-items:flex-start;width:300px">
<div class="full" data-name="Full" style="height:10px;background:#f00"></div>
<div class="card" data-name="Card" style="height:10px;background:#0f0"></div>
<div class="fallback" data-name="Fallback" style="height:10px;background:#00f"></div>
</div>`,
    { pageId: PAGE_ID, autoLoadFonts: false },
  );
  const byName = (n: string) => (b.shapes as unknown as Obj[]).find((s) => s['name'] === n)!;
  // --w-2 is 100%: the item stretches across the column, as in the browser
  expect(byName('Full')).toMatchObject({ width: 300, layoutItemHSizing: 'fill' });
  // --card is 120px (no digit in its name): a fixed width
  expect(byName('Card')).toMatchObject({ width: 120, layoutItemHSizing: 'fix' });
  expect(byName('Fallback')).toMatchObject({ width: 80, layoutItemHSizing: 'fix' });
}, 20_000);
