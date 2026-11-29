import { describe, expect, it } from 'vitest';
import { PROP_GROUP } from '../map.ts';
import { IMPORT_CSS, patchCssTable, supportedCssMarkdown } from '../supported-css.ts';

describe('supported CSS table', () => {
  it('lists every property the patch planner maps, plus the text properties', () => {
    const listed = new Set(patchCssTable().flatMap((r) => r.props));
    for (const prop of Object.keys(PROP_GROUP)) expect(listed.has(prop), prop).toBe(true);
    for (const prop of ['font-family', 'font-size', 'color', 'text-transform']) {
      expect(listed.has(prop), prop).toBe(true);
    }
  });

  it('renders both modes', () => {
    const md = supportedCssMarkdown();
    expect(md).toMatch(/## patch/);
    expect(md).toMatch(/## import/);
    expect(md).toContain('layoutItemMargin');
    expect(IMPORT_CSS.length).toBeGreaterThan(5);
  });
});
