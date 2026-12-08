/**
 * A copy sized by a class rule takes the size Chromium lays it out at, as
 * a plain element with the same class does: a `var()` resolved (whatever
 * its name), a `calc()` / `%` against the container. Checked after the
 * layout pass, as `executeWrite` writes it.
 */
import { expect, it } from 'vitest';
import { simulate, withLayout, type ReplicaFile, type Uuid } from '@penpot-tools/penpot-edit';
import { makeFile } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { pageObjects, type Objects } from '../shapes.ts';
import { sameSizeText } from './helpers.ts';

type Rec = Record<string, any>;

it('a copy sized by a class rule (var(), calc(), %) is as wide as Chromium draws it', async () => {
  const file: ReplicaFile = makeFile();
  const pageId = (file as ReplicaFile & { pageId: Uuid }).pageId;
  const kinds = ['px-var', 'pct-var', 'calc', 'half'];
  const plan = await planMarkupImport({
    file,
    pageId,
    position: { x: 0, y: 0 },
    markup: `<style>
:root { --w-2: 120px; --full: 100%; }
.chip { width: 60px; height: 20px; background: #f00; flex: none; }
.px-var { width: var(--w-2); }
.pct-var { width: var(--full); }
.calc { width: calc(100% - 8px); }
.half { width: 50%; }
</style>
<div data-name="Page" style="display:flex;flex-direction:column;align-items:flex-start;gap:4px;width:300px">
<div data-main="Chip" class="chip"></div>
${kinds.map((k) => `<div class="${k}" data-name="copy ${k}" data-component="Chip" style="height:20px"></div><div class="${k}" data-name="twin ${k}" style="height:20px;background:#00f"></div>`).join('\n')}
</div>`,
    build: { autoLoadFonts: false },
  });
  const intents = plan.intents ? { intents: plan.intents } : {};
  const lay = await withLayout(file, plan.changes, {
    measureText: sameSizeText as never,
    ...intents,
  });
  const o = pageObjects(simulate(file, lay.changes, intents).post, pageId) as Objects;
  const named = (n: string) => Object.values(o).find((s) => s['name'] === n) as Rec;
  for (const k of kinds) {
    const twin = named(`twin ${k}`)['selrect'].width;
    expect(named(`copy ${k}`)['selrect'].width, k).toBeCloseTo(twin, 1);
  }
  // what Chromium gives them
  expect(named('twin px-var')['selrect'].width).toBeCloseTo(120, 1);
  expect(named('twin pct-var')['selrect'].width).toBeCloseTo(300, 1);
  expect(named('twin calc')['selrect'].width).toBeCloseTo(292, 1);
  expect(named('twin half')['selrect'].width).toBeCloseTo(150, 1);
  // 100% stretches the copy with its board, as the plain twin
  expect(named('copy pct-var')['layoutItemHSizing']).toBe('fill');
});
