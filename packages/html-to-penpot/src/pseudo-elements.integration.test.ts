/** `::before` / `::after` are no layers: dropped, but never silently. */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { htmlToChanges } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;

describe('pseudo-elements', () => {
  it('warns once per element whose ::before / ::after draws something, naming the content', async () => {
    const bundle = await htmlToChanges(
      `<style>
        .pseudo::before { content: "★"; color: gold }
        .pseudo::after { content: ""; display: block; width: 10px; height: 10px; background: blue }
        .gone::before { content: "x"; display: none }
        .normal::before { color: red }
      </style>
      <div data-name="Card" style="display:flex;flex-direction:column;gap:8px;width:200px">
        <p class="pseudo" data-name="Rating">Five</p>
        <p class="gone">No pseudo box</p>
        <p class="normal">No content</p>
      </div>`,
      { pageId: PAGE_ID, autoLoadFonts: false },
    );
    const w = bundle.warnings.filter((x) => /::before|::after/.test(x));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('"Rating"');
    expect(w[0]).toContain('::before "★"');
    expect(w[0]).toMatch(/::after \(an empty 10×10 box/);
    expect(w[0]).toMatch(/make it a real element/);
    expect(w[0]).not.toMatch(/No pseudo box|No content|<p\.gone>|<p\.normal>/);
  });

  it('many elements: the first five named, the rest counted', async () => {
    const items = Array.from(
      { length: 8 },
      (_, i) => `<li data-name="Item ${i + 1}">Item</li>`,
    ).join('');
    const bundle = await htmlToChanges(
      `<style>li::before { content: "•" }</style><ul data-name="List" style="display:flex;flex-direction:column;width:200px">${items}</ul>`,
      { pageId: PAGE_ID, autoLoadFonts: false },
    );
    const w = bundle.warnings.filter((x) => /::before|::after/.test(x));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('"Item 5"');
    expect(w[0]).not.toContain('"Item 6"');
    expect(w[0]).toMatch(/\+3 more/);
  });
});
