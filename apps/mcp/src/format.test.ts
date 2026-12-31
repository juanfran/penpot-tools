import { describe, expect, it } from 'vitest';
import { describePageCodeBundle } from './format.ts';
import type { PageCodeBundle } from './convert.ts';

const baseBundle: PageCodeBundle = {
  pageName: 'Demo',
  code: '<div class="r"></div>',
  formatted: true,
  css: '',
  designCss: '',
  format: 'html',
  styling: 'css',
  classByShapeId: {},
  components: [],
  iconDefs: 0,
  sizeByShapeId: {},
  page: { id: 'p', name: 'Demo', objects: {} } as PageCodeBundle['page'],
  revn: 1,
  fontsUsed: [
    { family: 'Inter', weight: 400, italic: false },
    { family: 'Inter', weight: 500, italic: false },
    { family: 'Inter', weight: 700, italic: true },
    { family: 'JetBrains Mono', weight: 400, italic: false },
  ],
  buildFontsCss: async () => '@font-face { font-family: Inter; ... }',
};

describe('describePageCodeBundle', () => {
  it('omits the @font-face CSS by default and shows a compact fontsUsed summary', () => {
    const out = describePageCodeBundle(baseBundle);
    expect(out).toContain('## fontsUsed');
    expect(out).toContain('- Inter — 400, 500, 700i');
    expect(out).toContain('- JetBrains Mono — 400');
    expect(out).not.toContain('## fontsCss');
    expect(out).not.toContain('@font-face');
  });

  it('inlines the @font-face CSS when fontsCss is provided', () => {
    const out = describePageCodeBundle(baseBundle, {
      fontsCss: '@font-face { font-family: Inter; src: url(...); }',
    });
    expect(out).toContain('## fontsCss');
    expect(out).toContain('@font-face { font-family: Inter; src: url(...); }');
  });

  it('skips the fontsUsed section when no fonts are in play', () => {
    const out = describePageCodeBundle({ ...baseBundle, fontsUsed: [] });
    expect(out).not.toContain('## fontsUsed');
  });
});
