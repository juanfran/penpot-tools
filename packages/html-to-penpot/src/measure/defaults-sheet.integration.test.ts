/**
 * A caller's defaults sheet (`DEFAULTS_ATTR`): laid out like any CSS, read as
 * authored values below every author rule and inline style.
 */
import { describe, expect, it } from 'vitest';
import { measureHtml } from './headless';
import { DEFAULTS_ATTR } from './walk';

const html = `<style ${DEFAULTS_ATTR}>:where([data-name]){width:fit-content;height:fit-content}</style>
<style>.wide{width:120px}</style>
<div style="display:flex;height:80px">
  <div data-name="Plain" style="display:flex;padding:4px;background:#000"><span>A</span></div>
  <div data-name="Class" class="wide" style="display:flex;padding:4px;background:#000"><span>B</span></div>
  <div data-name="Inline" style="display:flex;padding:4px;height:50px;background:#000"><span>C</span></div>
</div>`;

describe('defaults sheet', () => {
  it('lays out and reads as authored, below any author rule or inline style', async () => {
    const { nodes } = await measureHtml({ html, autoLoadFonts: false });
    const at = (n: string) => nodes.find((x) => x.dataAttrs['data-name'] === n)!;
    // not stretched to the 80px row
    expect(at('Plain').rect.height).toBeLessThan(40);
    expect(at('Plain').authored).toMatchObject({ width: 'fit-content', height: 'fit-content' });
    expect(at('Class').authored).toMatchObject({ width: '120px', height: 'fit-content' });
    expect(at('Class').rect.width).toBe(120);
    expect(at('Inline').authored).toMatchObject({ width: 'fit-content', height: '50px' });
    expect(at('Inline').rect.height).toBe(50);
  });
});
