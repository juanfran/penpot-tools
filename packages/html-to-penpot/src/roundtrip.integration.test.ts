/**
 * HTML → Penpot → HTML round trip: the real Chromium pipeline
 * (`htmlToChanges`) read back by the real converter (`convertShape`), as an
 * agent sees through the MCP what it imported. The width / height case guards
 * `mergeStyles` (`packages/converter/src/converter/utils/style.ts`).
 */
import { describe, expect, it } from 'vitest';
import type { Shape, Uuid } from '@penpot-tools/converter/types';
import { convertShape } from '@penpot-tools/converter';
import { htmlToChanges, measureHtml } from './index';

const PAGE_ID = '00000000-0000-0000-0000-000000000001' as Uuid;

interface AddObjChange {
  type: 'add-obj';
  obj: Shape;
}

function objectsFromChanges(changes: unknown[]): Record<string, Shape> {
  const out: Record<string, Shape> = {};
  for (const c of changes) {
    const change = c as { type?: string };
    if (change.type !== 'add-obj') continue;
    const obj = (c as AddObjChange).obj;
    out[obj.id] = obj;
  }
  return out;
}

function countDeclaration(style: string, prop: string): number {
  const re = new RegExp(`(?:^|;)\\s*${prop}\\s*:`, 'gi');
  return (style.match(re) ?? []).length;
}

function styleAttrsOf(html: string): string[] {
  const out: string[] = [];
  const re = /style="([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) out.push(m[1]!);
  return out;
}

async function roundtrip(html: string): Promise<{
  shapes: Shape[];
  rootShape: Shape;
  rendered: string;
  warnings: string[];
}> {
  // `autoLoadFonts: false` keeps the suite offline (font-loader.test.ts covers it).
  const bundle = await htmlToChanges(html, { pageId: PAGE_ID, autoLoadFonts: false });
  const objects = objectsFromChanges(bundle.changes);
  const rootShape = objects[bundle.rootShapeId];
  if (!rootShape) throw new Error('root shape missing from changes');

  const { html: rendered } = await convertShape(rootShape, objects, {
    format: false,
    resolveImageUrl: (id) => `image:${id}`,
  });
  return {
    shapes: Object.values(objects),
    rootShape,
    rendered,
    warnings: bundle.warnings,
  };
}

describe('round-trip: declarations are not duplicated', () => {
  it('a positioned text element produces one width/height pair, not two', async () => {
    const html = `<div data-name="Card" style="position:relative; width:520px; height:160px; background:#FFF;">
      <div data-name="Title" style="position:absolute; left:24px; top:24px; font-size:48px; font-weight:600; color:#1B1B1A;">Hello</div>
    </div>`;

    const { rendered, warnings } = await roundtrip(html);
    expect(warnings).toEqual([]);

    for (const styleAttr of styleAttrsOf(rendered)) {
      expect(countDeclaration(styleAttr, 'width')).toBeLessThanOrEqual(1);
      expect(countDeclaration(styleAttr, 'height')).toBeLessThanOrEqual(1);
    }
    // Sanity: the title was actually rendered with explicit dimensions.
    expect(rendered).toMatch(/data-name="Title"[^>]*width:\s*\d+px/);
  }, 30_000);
});

describe('round-trip: line-height is not inflated by the preflight cascade', () => {
  // Penpot text shapes nest the typography styles on inner <p>/<span> elements
  // (one paragraph per line). Pluck the text shape's whole subtree by data-id
  // so we can assert on the leaf style rather than the wrapping div's box.
  function textSubtreeFor(rendered: string, dataName: string): string {
    const m = rendered.match(
      new RegExp(`<div[^>]*data-name="${dataName}"[^>]*data-type="text"[^>]*>([\\s\\S]*?)</div>`),
    );
    if (!m) throw new Error(`no text shape with data-name="${dataName}" in:\n${rendered}`);
    return m[1]!;
  }

  it('text without an authored line-height keeps the line box Chromium used (normal)', async () => {
    // Not the preflight's inherited 1.5 × 32px = 48px.
    const html = `<div data-name="Card" style="position:relative; width:400px; height:200px; background:#FFF;">
      <div data-name="Headline" style="position:absolute; left:16px; top:16px; font-size:32px; font-weight:500;">Drift-free</div>
    </div>`;

    const { nodes } = await measureHtml({ html });
    const headline = nodes.find((n) => n.dataAttrs['data-name'] === 'Headline')!;
    expect(headline.computedStyle.lineHeight).toBe('normal');
    const used = headline.textLineHeights![0]!;
    expect(headline.rect.height).toBe(used);

    const { rendered } = await roundtrip(html);
    const subtree = textSubtreeFor(rendered, 'Headline');
    expect(subtree).toContain(`line-height: ${Math.round((used / 32) * 1000) / 1000};`);
    expect(subtree).not.toContain('line-height: 48px');
  }, 30_000);

  it('text with an authored line-height keeps the authored value', async () => {
    const html = `<div data-name="Card" style="position:relative; width:400px; height:200px; background:#FFF;">
      <div data-name="Headline" style="position:absolute; left:16px; top:16px; font-size:32px; line-height:1.4;">Honored</div>
    </div>`;

    const { rendered } = await roundtrip(html);
    // Browser normalises 1.4 to px (32 × 1.4 = 44.8px). Either form is
    // acceptable — what we care about is that the value is NOT 1.2 (default).
    const subtree = textSubtreeFor(rendered, 'Headline');
    expect(subtree).toMatch(/line-height:\s*(?:1\.4|44\.8px|44px|45px)/);
    expect(subtree).not.toContain('line-height: 1.2');
  }, 30_000);
});

describe('round-trip: data-name survives both directions', () => {
  it('every authored layer name is round-trippable as data-name in the read-back', async () => {
    const html = `<div data-name="Card" style="position:relative; width:300px; height:200px; background:#EEE;">
      <div data-name="price-chip" style="position:absolute; left:24px; top:24px; width:120px; height:40px; background:#1B1B1A;"></div>
      <div data-name="caption" style="position:absolute; left:24px; top:80px; font-size:14px; color:#333;">Hello</div>
    </div>`;

    const { rendered, warnings } = await roundtrip(html);
    expect(warnings).toEqual([]);
    expect(rendered).toContain('data-name="Card"');
    expect(rendered).toContain('data-name="price-chip"');
    expect(rendered).toContain('data-name="caption"');
  }, 30_000);
});

describe('round-trip: <br> between text runs survives as a multi-line text shape', () => {
  // Text and <br> only: one text leaf, one paragraph per line.
  it('keeps both text runs and produces ONE text shape (no stray br rect)', async () => {
    const html = `<div data-name="Card" style="position:relative; width:400px; height:200px; background:#FFF;">
      <div data-name="Title" style="position:absolute; left:16px; top:16px; font-size:30px; line-height:1.05; color:#161616;">Casa<br/>Olivar</div>
    </div>`;

    const { shapes, rendered, warnings } = await roundtrip(html);
    expect(warnings).toEqual([]);

    // Exactly one text shape — no auxiliary "br" rect.
    const textShapes = shapes.filter((s) => s.type === 'text');
    expect(textShapes.length).toBe(1);
    expect(textShapes[0]!.name).toBe('Title');
    expect(shapes.find((s) => s.name === 'br')).toBeUndefined();

    // Both lines reach the read-back HTML.
    expect(rendered).toContain('Casa');
    expect(rendered).toContain('Olivar');
  }, 30_000);
});

describe('round-trip: single text-only wrapper promotes to a text shape (no synthetic frame)', () => {
  it('produces exactly one text shape (no wrapper frame)', async () => {
    const html = `<div data-name="Address" style="font-family:'Inter',sans-serif; font-size:13px; color:#1B1B1B;">Carrer de l'Olivera</div>`;

    const { shapes, warnings } = await roundtrip(html);
    // A block text without a width spans the viewport (auto-height): said so.
    expect(warnings).toEqual([
      '"Address": no width set: it took the 2400px import viewport; set a width (or width:fit-content)',
    ]);
    expect(shapes.length).toBe(1);
    expect(shapes[0]!.type).toBe('text');
    expect(shapes[0]!.name).toBe('Address');
  }, 30_000);
});

describe('round-trip: source whitespace inside text is normalized', () => {
  // Source HTML often pads text with newlines / indentation between the open
  // and close tags. Browsers collapse those visually; the stored Penpot text
  // must match what the user sees, not the raw source.
  it('strips leading/trailing newlines and collapses internal whitespace runs', async () => {
    const html = `<div data-name="Card" style="position:relative; width:600px; height:80px;">
      <div data-name="Body" style="position:absolute; left:16px; top:16px; font-size:14px;">
            Tramuntana stone,
            restored beams.
          </div>
    </div>`;

    const { shapes } = await roundtrip(html);
    const text = shapes.find((s) => s.name === 'Body') as
      | import('@penpot-tools/converter/types').TextShape
      | undefined;
    expect(text).toBeDefined();
    const content = text!.content!;
    const leafText = content.children[0].children[0].children[0]!.text;
    // No leading/trailing whitespace, no double-spaces, no embedded newlines.
    expect(leafText).toBe('Tramuntana stone, restored beams.');
  }, 30_000);
});
