/**
 * Imported hugging columns keep behaving like CSS after edits: a stretched
 * text in a column that hugs its width is imported at its content size, so a
 * sibling's edit cannot squeeze (and wrap) it once Penpot — or our layout
 * pass, which reproduces it — lays the column out again.
 */
import { describe, expect, it } from 'vitest';
import { simulate, withLayout, type ReplicaFile } from '@penpot-tools/penpot-edit';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects, type Rec } from '../shapes.ts';
import { cardFile, charWidthText } from './helpers.ts';

/** 10px per character, the height the text already has (no font-metrics noise). */
const widthOnly: typeof charWidthText = async (inputs) =>
  (await charWidthText(inputs)).map((m, i) => ({
    ...m,
    height: inputs[i]!.height ?? m.height,
    contentHeight: inputs[i]!.height ?? m.contentHeight,
  }));

// The Fernly header (apps/mcp/scripts/e2e-live.mts).
const HEADER = `<div data-name="Screen" style="width:390px;display:flex;flex-direction:column;gap:20px;padding:24px 20px;font-family:Inter">
  <div data-name="Header" style="display:flex;justify-content:space-between;align-items:center">
    <div data-name="Greeting" style="display:flex;flex-direction:column;gap:2px">
      <p data-name="Hello" style="font-size:13px;color:#6b6f66">Good morning</p>
      <p data-name="User name" style="font-size:20px;font-weight:700;color:#1f2a1f">Maya Okafor</p>
    </div>
    <div data-name="Avatar" style="width:44px;height:44px;border-radius:22px;background:#c9d8b6"></div>
  </div>
  <div data-name="Balance card" style="height:120px;border-radius:20px;background:#2f5d3a"></div>
</div>`;

const CENTRED = `<div data-name="Badge column" style="display:inline-flex;flex-direction:column;gap:4px;font-family:Inter">
  <p data-name="Caption" style="font-size:12px;text-align:center">Level</p>
  <p data-name="Value" style="font-size:28px;font-weight:700">Explorer</p>
</div>`;

async function imported(html: string): Promise<{ file: ReplicaFile; root: string }> {
  const { file } = cardFile();
  const plan = await planMarkupImport({
    file,
    pageId: file.pageId,
    markup: html,
    position: { x: 0, y: 800 },
    build: { autoLoadFonts: false },
  });
  return { file: simulate(file, plan.changes).post, root: plan.rootIds[0]! };
}

const named = (f: ReplicaFile, name: string): Rec =>
  Object.values(pageObjects(f, (f as unknown as { pageId: string }).pageId as never)).find(
    (o) => o['name'] === name,
  )!;

/** Patch a text, then run the layout pass as executeWrite does. */
async function edit(f: ReplicaFile, root: string, from: string, to: string) {
  const pageId = (f as unknown as { pageId: string }).pageId as never;
  const markup = await toEditableMarkup(f, [root as never], { pageId });
  const plan = await planMarkupPatch({
    file: f,
    pageId,
    target: root as never,
    markup: markup.replace(`>${from}<`, `>${to}<`),
    measureText: widthOnly,
  });
  const lay = await withLayout(f, plan.changes, { measureText: widthOnly as never });
  return simulate(f, lay.changes).post;
}

const BOX = ['x', 'y', 'width', 'height'] as const;
function moved(before: ReplicaFile, after: ReplicaFile): Map<string, string[]> {
  const pageId = (before as unknown as { pageId: string }).pageId as never;
  const a = pageObjects(before, pageId);
  const b = pageObjects(after, pageId);
  const out = new Map<string, string[]>();
  for (const [id, o] of Object.entries(a)) {
    const n = b[id];
    if (!n) continue;
    const attrs = BOX.filter((k) => Math.abs(Number(o[k] ?? 0) - Number(n[k] ?? 0)) > 0.01);
    if (attrs.length) out.set(String(o['name']), attrs);
  }
  return out;
}

describe('import: hugging columns after edits', () => {
  it('imports the stretched text of a hugging column at its content size', async () => {
    const { file } = await imported(HEADER);
    expect(named(file, 'Hello')).toMatchObject({
      growType: 'auto-width',
      layoutItemHSizing: 'auto',
    });
    expect(named(file, 'Greeting')).toMatchObject({ layoutItemHSizing: 'auto' });
  });

  it('a shorter or longer name only changes the name and its hugging ancestors’ widths', async () => {
    const { file, root } = await imported(HEADER);
    for (const to of ['Maya O.', 'Maya Okafor-Lindqvist']) {
      const after = await edit(file, root, 'Maya Okafor', to);
      const changes = moved(file, after);
      for (const [name, attrs] of changes) {
        expect(['User name', 'Greeting'], `${name} changed ${attrs.join(',')}`).toContain(name);
        expect(attrs, `${name} must not change height or y`).not.toContain('height');
        expect(attrs).not.toContain('y');
      }
      expect(changes.get('User name')).toContain('width');
      expect(named(after, 'Hello')['height']).toBe(named(file, 'Hello')['height']);
    }
  });

  it('keeps a centred text of a hugging column centred, at its content size', async () => {
    const { file } = await imported(CENTRED);
    const caption = named(file, 'Caption');
    const value = named(file, 'Value');
    expect(caption).toMatchObject({
      growType: 'auto-width',
      layoutItemHSizing: 'auto',
      layoutItemAlignSelf: 'center',
    });
    const mid = (o: Rec) => Number(o['x']) + Number(o['width']) / 2;
    expect(Math.abs(mid(caption) - mid(value))).toBeLessThan(1);
  });

  it('round-trips the imported structure with no changes', async () => {
    for (const html of [HEADER, CENTRED]) {
      const { file, root } = await imported(html);
      const pageId = (file as unknown as { pageId: string }).pageId as never;
      const markup = await toEditableMarkup(file, [root as never], { pageId });
      const plan = await planMarkupPatch({
        file,
        pageId,
        target: root as never,
        markup,
        measureText: charWidthText,
      });
      expect(plan.changes).toEqual([]);
    }
  });
});
