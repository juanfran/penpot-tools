/**
 * CSS `line-height: normal` in patch mode means what it means in import mode
 * (html-to-penpot): the line box Chromium gives the paragraph's fonts, stored
 * as a ratio. Unchanged markup never asks for it.
 */
import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-edit';
import type { NormalLineHeight } from '@penpot-tools/penpot-text';
import { planMarkupPatch, type MarkupPatchInput } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import type { Rec } from '../shapes.ts';
import { cardFile, charWidthText, sameSizeText } from './helpers.ts';

/** Inter-like `normal`: 17px at 14px, 24px at 20px. */
function fakeNormal() {
  const calls: Rec[][] = [];
  const fn = async (paras: Rec[]): Promise<NormalLineHeight[]> => {
    calls.push(paras);
    return paras.map((p) => {
      const size = Math.max(
        ...((p['children'] as Rec[]) ?? []).map((l) => Number(l['fontSize'] ?? 14)),
      );
      const px = size === 14 ? 17 : Math.round(size * 1.21);
      return { px, lineHeight: Math.round((px / size) * 1000) / 1000, warnings: [] };
    });
  };
  return { fn, calls };
}

async function setup(extra: Partial<MarkupPatchInput> = {}) {
  const { file, ids } = cardFile();
  const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
  const normal = fakeNormal();
  const plan = (m: string, more: Partial<MarkupPatchInput> = {}) =>
    planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: m,
      measureText: sameSizeText,
      measureNormalLineHeights: normal.fn,
      ...extra,
      ...more,
    });
  return { file, ids, markup, plan, normal };
}

const paragraphsOf = (content: unknown) =>
  (content as { children: Array<{ children: Rec[] }> }).children[0]!.children;

function contentOp(changes: readonly Change[]): unknown {
  for (const c of changes) {
    if (c.type === 'add-obj') {
      const obj = (c as unknown as { obj: Rec }).obj;
      if (obj['type'] === 'text') return obj['content'];
    }
    if (c.type === 'mod-obj') {
      const op = (c as { operations: Array<{ attr: string; val: unknown }> }).operations.find(
        (o) => o.attr === 'content',
      );
      if (op) return op.val;
    }
  }
  throw new Error('no content in the plan');
}

/** The `<p …>` opening tag inside the element with `id`. */
function paragraphTag(markup: string, id: string): string {
  const i = markup.indexOf(`data-id="${id}"`);
  const m = /<p [^>]*>/.exec(markup.slice(i));
  if (!m) throw new Error(`no paragraph in ${id}`);
  return m[0];
}

describe('line-height: normal in patch mode', () => {
  it('unchanged markup writes nothing and measures nothing', async () => {
    const { markup, plan, normal } = await setup();
    expect((await plan(markup)).changes).toEqual([]);
    expect(normal.calls).toEqual([]);
  });

  it('a new text without a line height gets the measured normal one', async () => {
    const { markup, plan, normal } = await setup();
    const p = await plan(
      markup.replace(
        /(\n<\/div>\s*)$/,
        `\n<p data-name="Note" style="position:absolute;left:0;top:0;font-family:Inter;font-size:14px">Hi</p>$1`,
      ),
      { measureText: charWidthText },
    );
    expect(paragraphsOf(contentOp(p.changes)).map((x) => x['lineHeight'])).toEqual(['1.214']);
    expect(normal.calls).toHaveLength(1);
  });

  it('an explicit line height on a new text is kept (no measurement)', async () => {
    const { markup, plan, normal } = await setup();
    const p = await plan(
      markup.replace(
        /(\n<\/div>\s*)$/,
        `\n<p data-name="Note" style="position:absolute;left:0;top:0;font-family:Inter;font-size:14px;line-height:20px">Hi</p>$1`,
      ),
      { measureText: charWidthText },
    );
    expect(paragraphsOf(contentOp(p.changes)).map((x) => x['lineHeight'])).toEqual(['1.429']);
    expect(normal.calls).toEqual([]);
  });

  it('line-height: normal on an existing text is measured', async () => {
    const { ids, markup, plan } = await setup();
    const tag = paragraphTag(markup, ids.title);
    expect(tag).toMatch(/line-height:1\.2\b/);
    // the card title is 20px; normal measures 24px = its stored 1.2: no edit
    const p = await plan(
      markup.replace(tag, tag.replace(/line-height:[^;"]+/, 'line-height:normal')),
    );
    expect(p.changes).toEqual([]);
    const q = await plan(
      markup.replace(tag, tag.replace(/line-height:[^;"]+/, 'line-height:normal')),
      {
        measureNormalLineHeights: async (paras) =>
          paras.map(() => ({ px: 25, lineHeight: 1.25, warnings: [] })),
      },
    );
    expect(paragraphsOf(contentOp(q.changes)).map((x) => x['lineHeight'])).toEqual(['1.25']);
  });

  it('removing the declaration reverts to normal, as in a browser', async () => {
    const { ids, markup, plan } = await setup();
    const tag = paragraphTag(markup, ids.title);
    const p = await plan(markup.replace(tag, tag.replace(/;?line-height:[^;"]+/, '')), {
      measureNormalLineHeights: async (paras) =>
        paras.map(() => ({ px: 25, lineHeight: 1.25, warnings: [] })),
    });
    expect(paragraphsOf(contentOp(p.changes)).map((x) => x['lineHeight'])).toEqual(['1.25']);
  });

  it('without a Penpot instance an explicit normal stays 1.2, with a warning', async () => {
    const { file, ids, markup } = await setup();
    const tag = paragraphTag(markup, ids.title);
    const p = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: markup.replace(tag, tag.replace(/line-height:[^;"]+/, 'line-height:normal')),
      measureText: sameSizeText,
    });
    expect(
      p.warnings.some((w) => /line-height: normal stored as Penpot’s default 1\.2/.test(w)),
    ).toBe(true);
  });
});
