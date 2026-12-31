/** A full document styled by a `<head>` stylesheet imports like its inline twin. */
import { describe, expect, it } from 'vitest';
import type { Uuid } from '@penpot-tools/converter/types';
import { htmlToChanges } from './index';

const PAGE_ID = '00000000-0000-0000-0000-0000000000cd' as Uuid;
type Obj = Record<string, unknown>;

const CSS = `.card { width: 320px; height: 120px; background: #1e3a8a; display: flex; gap: 12px; padding: 16px; }
.dot { width: 24px; height: 24px; background: #f59e0b; }`;
const BODY = `<div class="card" data-name="Card"><div class="dot" data-name="A"></div><div class="dot" data-name="B"></div></div>`;

async function build(html: string) {
  const b = await htmlToChanges(html, { pageId: PAGE_ID, autoLoadFonts: false });
  const shapes = b.shapes as unknown as Obj[];
  const byName = (n: string) => shapes.find((s) => s['name'] === n);
  return { byName, shapes, warnings: b.warnings, rootIds: b.rootIds };
}

describe('<head> stylesheets', () => {
  it('applies <style> rules from <head>', async () => {
    const { byName, warnings, rootIds } = await build(
      `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>${BODY}</body></html>`,
    );
    expect(byName('Card')).toMatchObject({
      type: 'frame',
      width: 320,
      height: 120,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutGap: { rowGap: 12, columnGap: 12 },
      fills: [{ fillColor: '#1e3a8a', fillOpacity: 1 }],
    });
    expect(byName('B')).toMatchObject({ width: 24, height: 24 });
    expect(warnings).toEqual([]);
    // The moved <style> is not a layer: Card is the one root.
    expect(rootIds).toEqual([byName('Card')!['id']]);
  }, 20_000);

  it('makes no layer of a `display:none` element or a `<style>` inside a text', async () => {
    const { byName, shapes, warnings } = await build(
      `<div data-name="Box" style="width:200px;background:#fff"><div data-name="Copy"><style>.x{color:red}</style>Hello</div><p data-name="Gone" style="display:none">Secret</p></div>`,
    );
    expect(shapes.map((s) => s['name']).sort()).toEqual(['Box', 'Copy']);
    expect(byName('Copy')).toMatchObject({ type: 'text' });
    expect(JSON.stringify(byName('Copy')!['content'])).not.toContain('color:red');
    expect(warnings).toEqual([]);
  }, 20_000);

  it('warns about an external stylesheet it cannot load', async () => {
    const { byName, warnings } = await build(
      `<html><head><style>${CSS}</style><link rel="stylesheet" href="https://example.test/site.css"></head>${BODY}</html>`,
    );
    expect(byName('Card')).toMatchObject({ width: 320, height: 120 });
    expect(warnings.join('\n')).toMatch(
      /Ignored 1 external stylesheet.*https:\/\/example\.test\/site\.css/,
    );
  }, 20_000);
});
