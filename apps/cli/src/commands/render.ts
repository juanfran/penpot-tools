/**
 * `render --file <id> --page <id|name> [--shape <id>] -o out.png`: PNG drawn
 * by the Penpot instance itself (apps/mcp's `renderWithPenpot`, headless
 * Chromium on Penpot's render page, authenticated with the token).
 *
 * The renderer lives in apps/mcp and is imported by relative path (as
 * packages/markup's conformance test does); it should move to a shared
 * package.
 */
import { writeFileSync } from 'node:fs';
import type { RenderFn } from '../runtime.ts';
import { pageOfShape, requireOpt, resolvePage, UsageError, type Context } from '../runtime.ts';

export const RENDER_OPTIONS = {
  file: { type: 'string' },
  page: { type: 'string' },
  shape: { type: 'string' },
  output: { type: 'string', short: 'o' },
  scale: { type: 'string' },
} as const;

export interface RenderValues {
  file?: string;
  page?: string;
  shape?: string;
  output?: string;
  scale?: string;
}

async function defaultRender(): Promise<{ render: RenderFn; close: () => Promise<void> }> {
  const mod = await import('../../../mcp/src/render/penpot-render.ts');
  return { render: mod.renderWithPenpot as unknown as RenderFn, close: mod.closePenpotRenderer };
}

export async function render(ctx: Context, _pos: string[], v: RenderValues): Promise<number> {
  const fileId = requireOpt(v.file, '--file <fileId>');
  const out = requireOpt(v.output, '-o <out.png>');
  const scale = v.scale !== undefined ? Number(v.scale) : 1;
  if (!(scale > 0 && scale <= 8)) throw new UsageError('--scale must be in (0, 8]');
  const file = await ctx.file(fileId);
  const pageId = v.page
    ? resolvePage(file, v.page)
    : v.shape
      ? pageOfShape(file, v.shape)
      : (() => {
          throw new UsageError('missing --page (or --shape)');
        })();
  const impl = ctx.rt.render
    ? { render: ctx.rt.render, close: async () => {} }
    : await defaultRender();
  try {
    const r = await impl.render({
      baseUrl: ctx.baseUrl,
      token: ctx.getToken(),
      fileId,
      pageId,
      ...(v.shape ? { objectId: v.shape } : {}),
      scale,
    });
    writeFileSync(ctx.path(out), r.png);
    const info = {
      fileId,
      pageId,
      shapeId: v.shape ?? null,
      output: ctx.path(out),
      width: r.width,
      height: r.height,
      renderer: r.renderer,
      warnings: r.warnings,
    };
    if (ctx.json) ctx.emitJson(info);
    else
      ctx.say(
        [
          `render: ${info.output} (${r.width}×${r.height}, ${r.renderer})`,
          ...r.warnings.map((w) => `  - ${w}`),
        ].join('\n'),
      );
    return 0;
  } finally {
    await impl.close();
  }
}
