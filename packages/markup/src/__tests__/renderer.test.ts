/**
 * `penpot.renderer` reaches the text measurement of import (html-to-penpot's
 * `textRenderer`) and patch (penpot-text `measureTexts`).
 */
import { describe, expect, it, vi } from 'vitest';
import { simulate } from '@penpot-tools/penpot-edit';
import { makeFile } from '@penpot-tools/penpot-edit/testing';

const seen = vi.hoisted(() => ({ build: [] as unknown[], measure: [] as unknown[] }));

vi.mock('@penpot-tools/html-to-penpot', async (orig) => {
  const mod = await orig<typeof import('@penpot-tools/html-to-penpot')>();
  return {
    ...mod,
    buildShapesFromHtml: (markup: string, ctx: Record<string, unknown>) => {
      if (!ctx['penpotBaseUrl']) return mod.buildShapesFromHtml(markup, ctx as never);
      seen.build.push(ctx['textRenderer']);
      throw new Error('captured');
    },
  };
});

vi.mock('@penpot-tools/penpot-text', async (orig) => {
  const mod = await orig<typeof import('@penpot-tools/penpot-text')>();
  return {
    ...mod,
    measureTexts: (_inputs: unknown, opts: Record<string, unknown>) => {
      seen.measure.push(opts['renderer']);
      throw new Error('captured');
    },
  };
});

const { planMarkupImport } = await import('../import.ts');
const { planMarkupPatch } = await import('../patch.ts');
const { toEditableMarkup } = await import('../serialize.ts');

const penpot = (renderer?: 'wasm' | 'svg') => ({
  baseUrl: 'http://penpot.invalid',
  token: 't',
  ...(renderer ? { renderer } : {}),
});

describe('penpot.renderer', () => {
  it('import hands it to html-to-penpot as textRenderer (unset: its default)', async () => {
    const file = makeFile();
    for (const r of ['svg', 'wasm', undefined] as const) {
      await expect(
        planMarkupImport({
          file,
          pageId: file.pageId,
          markup: '<p style="font-size:14px">Hi</p>',
          penpot: penpot(r),
        }),
      ).rejects.toThrow('captured');
    }
    expect(seen.build).toEqual(['svg', 'wasm', undefined]);
  });

  it('patch measures the edited text for it', async () => {
    const file = makeFile();
    const plan = await planMarkupImport({
      file,
      pageId: file.pageId,
      position: { x: 0, y: 0 },
      markup:
        '<div data-name="Card" style="display:flex;padding:8px"><span style="font-size:14px;line-height:20px">Hi</span></div>',
      build: { autoLoadFonts: false },
    });
    const post = simulate(file, plan.changes).post;
    const markup = (
      await toEditableMarkup(post, plan.rootIds, { pageId: file.pageId, legend: false })
    ).replace('>Hi<', '>Hello there<');
    for (const r of ['svg', 'wasm'] as const) {
      await planMarkupPatch({
        file: post,
        pageId: file.pageId,
        target: plan.rootIds[0]!,
        markup,
        penpot: penpot(r),
      }).catch(() => undefined);
    }
    expect(seen.measure).toEqual(['svg', 'wasm']);
  });
});
