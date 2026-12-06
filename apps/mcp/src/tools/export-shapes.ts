/**
 * `download_asset({shapeIds | selector, format, scale, dir})`: layers saved
 * as files, many at once — the icons and illustrations a developer extracts.
 *
 * Who draws them:
 * - SVG of a vector-only layer (an icon: paths, bools, shapes, boards /
 *   groups of only those): the converter's compact SVG (`viewBox="0 0 w h"`,
 *   box-relative rounded path data), exact unless a path strokes inside or
 *   outside (then Penpot's).
 * - Everything else: Penpot's render page (`render.html`, the page its
 *   exporter drives), loaded once per page of the file and 24 layers, each
 *   layer captured on its own: PNG with the team's renderer (as the
 *   editor), SVG from its SVG renderer — the `<svg>` the exporter serialises,
 *   cleaned (images inlined, unused ids / classes / empty groups dropped,
 *   numbers to 3 decimals; texts stay text). Penpot's exporter service
 *   itself is not used: it authenticates browser sessions only, never
 *   access tokens.
 * - That page unavailable (old instance, no Chromium): PNG from the
 *   converter preview, marked APPROXIMATE; a non-vector SVG is not written.
 *
 * Files are named after the layer (a main: its component's path, name and
 * variant values), kebab-case, deduplicated; PNG at another scale ends in
 * `@<scale>x` (Penpot's suffix).
 */
import { isAbsolute, join } from 'node:path';
import { convertShape } from '@penpot-tools/converter';
import type { Page, Shape } from '@penpot-tools/converter/types';
import {
  componentFullName,
  componentsOf,
  didYouMean,
  findShapes,
  type ReplicaFile,
  type Selector,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import { imageUrlFor } from '../penpot-api.ts';
import { canRenderWithPenpot } from '../render/capabilities.ts';
import {
  isPenpotRenderError,
  renderEachWithPenpot,
  type RenderEachItem,
} from '../render/penpot-render.ts';
import { engine } from '../runtime.ts';
import { saveBytes } from '../screenshot.ts';
import { takeShot } from '../shots.ts';
import { requireToken } from '../state.ts';
import { fail, type ToolResult } from './result.ts';
import { pageName, resolveIds } from './target.ts';

/** Layers per call. */
export const MAX_EXPORT = 200;

export interface ExportArgs {
  fileId?: string;
  pageId?: string;
  shapeIds?: string[];
  selector?: Record<string, unknown>;
  format?: 'png' | 'svg' | 'both';
  scale?: number;
  dir?: string;
  overwrite?: boolean;
}

interface Target {
  id: string;
  pageId: string;
  /** File name without extension. */
  base: string;
  label: string;
}

const ROOT = '00000000-0000-0000-0000-000000000000';

export function slug(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

/** What a layer is called in the file name: a main by its component, else its name. */
function exportLabel(file: ReplicaFile, shape: Record<string, unknown>): string {
  const cid = shape['componentId'] as string | undefined;
  const c = shape['mainInstance'] === true && cid ? componentsOf(file)[cid] : undefined;
  if (!c) return String(shape['name'] ?? '');
  const values = (c.variantProperties ?? []).map((p) => p.value).filter(Boolean);
  return [componentFullName(c), ...values].join(' ');
}

function objectsOf(file: ReplicaFile, pageId: string): Record<string, Record<string, unknown>> {
  return (file.data.pagesIndex[pageId as Uuid]?.objects ?? {}) as unknown as Record<
    string,
    Record<string, unknown>
  >;
}

/** The layers to export, each with its page, in the order asked / found. */
function targetsOf(file: ReplicaFile, args: ExportArgs): Target[] {
  const found: Array<{ id: string; pageId: string }> = [];
  if (args.shapeIds?.length) {
    const missing: string[] = [];
    for (const id of new Set(args.shapeIds)) {
      const pageId = args.pageId
        ? objectsOf(file, args.pageId)[id] && args.pageId
        : file.data.pages.find((p) => objectsOf(file, p)[id]);
      if (!pageId || id === ROOT) missing.push(id);
      else found.push({ id, pageId });
    }
    if (missing.length)
      throw new Error(
        `layer(s) not found ${args.pageId ? `on page ${args.pageId}` : 'in the file'}: ${missing.join(', ')}`,
      );
  } else {
    const res = findShapes(file, {
      ...(args.pageId ? { pageId: args.pageId as Uuid } : {}),
      selector: args.selector as Selector,
      limit: MAX_EXPORT + 1,
    });
    if (!res.total)
      throw new Error(
        `selector matched no layer on ${args.pageId ? `page "${pageName(file, args.pageId)}"` : 'any page'}${res.suggestions ? `. ${didYouMean(res.suggestions)}` : ''}`,
      );
    for (const m of res.matches) found.push({ id: m.id, pageId: m.pageId });
    if (res.total > MAX_EXPORT)
      throw new Error(
        `selector matched ${res.total} layers; at most ${MAX_EXPORT} per call (narrow it, or page with selector.limit and several calls).`,
      );
  }
  if (found.length > MAX_EXPORT)
    throw new Error(`${found.length} layers; at most ${MAX_EXPORT} per call.`);
  const used = new Map<string, number>();
  return found.map(({ id, pageId }) => {
    const label = exportLabel(file, objectsOf(file, pageId)[id]!);
    let base = slug(label) || `layer-${id.slice(0, 8)}`;
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    if (n > 1) base = `${base}-${n}`;
    return { id, pageId, base, label };
  });
}

/**
 * The converter's standalone SVG of a vector-only layer (an icon: paths,
 * bools, shapes, or a board / group of only those), or undefined when it
 * holds text, images or anything it draws as HTML.
 */
export async function converterSvg(
  file: ReplicaFile,
  pageId: string,
  id: string,
): Promise<string | undefined> {
  const page = file.data.pagesIndex[pageId as Uuid] as unknown as Page | undefined;
  if (!page?.objects[id]) return undefined;
  // a standalone file has no flow: layers sit where they are stored, so a
  // flex / grid board of vectors is an icon too (code export keeps its layout)
  const objects = { ...page.objects } as Record<string, Shape>;
  const stack = [id];
  while (stack.length) {
    const s = objects[stack.pop()!] as (Shape & Record<string, unknown>) | undefined;
    if (!s) continue;
    if (s['layout'] || s['layoutType']) {
      const { layout: _l, layoutType: _t, ...rest } = s;
      objects[s.id] = rest as unknown as Shape;
    }
    stack.push(...((s['shapes'] as string[] | undefined) ?? []));
  }
  const shape = objects[id]!;
  const { html } = await convertShape(shape, objects, {
    resolveImageUrl: imageUrlFor,
    compact: true,
    format: false,
  });
  const t = html.trim();
  if (!t.startsWith('<svg') || /<(div|span|p|img|foreignObject)\b/i.test(t)) return undefined;
  // one root svg: a second top-level one means separate elements
  if (t.indexOf('<svg', 1) !== -1 && !t.endsWith('</svg>')) return undefined;
  return t
    .replace(/^<svg\b([^>]*)>/, (_m, attrs: string) => {
      const kept = attrs
        .replace(/\s(style|class|data-[\w-]+)="[^"]*"/g, '')
        .replace(/\sxmlns="[^"]*"/, '');
      // a file needs its size (code export drops it when CSS fixes it)
      const vb = /\sviewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(kept);
      const sized = /\swidth="/.test(kept) || !vb ? '' : ` width="${vb[1]}" height="${vb[2]}"`;
      return `<svg xmlns="http://www.w3.org/2000/svg"${sized}${kept}>`;
    })
    .replace(/\sdata-[\w-]+="[^"]*"/g, '');
}

function size(n: number): string {
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`;
}

export async function exportShapes(args: ExportArgs): Promise<ToolResult> {
  const format = args.format ?? 'png';
  if (!args.dir) return fail('download_asset: exporting layers needs dir (an absolute folder).');
  if (!isAbsolute(args.dir))
    return fail(`download_asset: dir must be an absolute path, got "${args.dir}".`);
  if (args.shapeIds?.length && args.selector)
    return fail('download_asset: pass shapeIds or selector, not both.');
  if (args.scale !== undefined && format === 'svg')
    return fail('download_asset: scale applies to png (an SVG has no pixels).');
  const scale = args.scale ?? 1;
  const ids = await resolveIds({ fileId: args.fileId, pageId: args.pageId });
  const token = await requireToken();
  const ctx = await engine(token);
  const file = await ctx.store.get(ids.fileId as Uuid);
  const targets = targetsOf(file, args);

  const cap = await canRenderWithPenpot(ctx.baseUrl, ctx.token);
  const lines: string[] = [];
  const warnings: string[] = [];
  const sources: string[] = [];
  let saved = 0;
  const t0 = performance.now();
  const formats: Array<'png' | 'svg'> = format === 'both' ? ['svg', 'png'] : [format];

  for (const fmt of formats) {
    const results = new Map<string, RenderEachItem & { from: 'penpot' | 'converter' }>();
    const used = { penpot: '', converter: '' };
    // svg: the converter writes vector-only layers (icons) exactly and compactly
    if (fmt === 'svg')
      for (const t of targets) {
        const svg = exactVectors(file, t.pageId, t.id)
          ? await converterSvg(file, t.pageId, t.id).catch(() => undefined)
          : undefined;
        if (svg) {
          const vb = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
          results.set(t.id, {
            id: t.id,
            svg,
            width: Number(vb?.[1] ?? 0),
            height: Number(vb?.[2] ?? 0),
            from: 'converter',
          });
          used.converter = 'penpot-tools converter (vector layers: compact, exact geometry)';
        }
      }
    const rest = targets.filter((t) => !results.has(t.id));
    let unavailable = cap.ok ? '' : `Penpot's render page is unavailable: ${cap.reason}`;
    if (rest.length && cap.ok) {
      try {
        const byPage = new Map<string, Target[]>();
        for (const t of rest) byPage.set(t.pageId, [...(byPage.get(t.pageId) ?? []), t]);
        for (const [pageId, list] of byPage) {
          const r = await renderEachWithPenpot({
            baseUrl: ctx.baseUrl,
            token: ctx.token,
            fileId: file.id,
            pageId,
            objectIds: list.map((t) => t.id),
            format: fmt,
            scale,
          });
          for (const it of r.items) results.set(it.id, { ...it, from: 'penpot' });
          for (const w of r.warnings) if (!warnings.includes(w)) warnings.push(w);
          used.penpot =
            fmt === 'svg'
              ? "Penpot's SVG renderer (layers with text, images or effects: the <svg> its exporter serialises, cleaned)"
              : `Penpot's ${r.renderer} renderer`;
        }
      } catch (err) {
        if (!isPenpotRenderError(err) || err.code === 'invalid-input') throw err;
        unavailable = `Penpot render failed: ${err.message}`;
        for (const t of rest) results.delete(t.id);
      }
    }
    if (rest.length && unavailable) {
      if (fmt === 'png')
        used.penpot = `APPROXIMATE: penpot-tools converter preview, not Penpot's renderer (${unavailable})`;
      for (const t of rest) {
        if (fmt === 'svg') {
          results.set(t.id, {
            id: t.id,
            width: 0,
            height: 0,
            from: 'penpot',
            error: `holds text, images or effects: needs Penpot's render page (${unavailable})`,
          });
          continue;
        }
        try {
          const shot = await takeShot({
            ctx,
            file,
            fileId: file.id,
            pageId: t.pageId,
            ids: [t.id],
            scale,
            fullSize: true,
            approximateOnly: unavailable,
          });
          results.set(t.id, {
            id: t.id,
            png: Buffer.from(shot.output.base64, 'base64'),
            width: shot.output.pixelWidth,
            height: shot.output.pixelHeight,
            from: 'penpot',
          });
        } catch (err) {
          results.set(t.id, {
            id: t.id,
            width: 0,
            height: 0,
            from: 'penpot',
            error: (err as Error).message,
          });
        }
      }
    }
    const approximate = fmt === 'png' && !!unavailable;
    const both = !!(used.converter && used.penpot);
    for (const s of [used.converter, used.penpot].filter(Boolean))
      sources.push(`${fmt}: ${s}${fmt === 'png' && scale !== 1 ? ` @${scale}x` : ''}`);
    const fonts = new Set<string>();
    let withText = 0;
    let linkedFonts = false;
    for (const t of targets) {
      const it = results.get(t.id);
      const name = `${t.base}${fmt === 'png' && scale !== 1 ? `@${scale}x` : ''}.${fmt}`;
      if (!it || it.error || (!it.png && !it.svg)) {
        lines.push(`${t.id} "${t.label}" ${fmt}: not exported (${it?.error ?? 'not rendered'})`);
        continue;
      }
      try {
        const bytes = it.png ?? Buffer.from(it.svg!, 'utf8');
        const out = await saveBytes(bytes, join(args.dir, name), {
          overwrite: args.overwrite,
          extensions: ['png', 'svg'],
        });
        saved++;
        const dims = it.png
          ? `${it.width}×${it.height} px`
          : it.width
            ? `${Math.round(it.width)}×${Math.round(it.height)}`
            : '';
        const notes = [
          dims,
          size(out.bytes),
          ...(both ? [it.from === 'converter' ? 'converter' : 'Penpot'] : []),
          ...(approximate ? ['APPROXIMATE'] : []),
        ];
        lines.push(`${t.id} "${t.label}" → ${out.path} (${notes.filter(Boolean).join(', ')})`);
        if (it.texts || it.foreign) {
          withText++;
          for (const f of it.fonts ?? []) fonts.add(f);
          if (it.svg?.includes('@font-face')) linkedFonts = true;
        }
        if (it.failedImages)
          warnings.push(`${name}: ${it.failedImages} image(s) could not be inlined (linked).`);
      } catch (err) {
        lines.push(`${t.id} "${t.label}" ${fmt}: ${(err as Error).message}`);
      }
    }
    if (withText)
      warnings.push(
        `${withText} SVG(s) hold live text${fonts.size ? ` in ${[...fonts].join(', ')}` : ''}: the fonts are ${linkedFonts ? `linked from ${ctx.baseUrl} (an @font-face <style>), not embedded` : 'not embedded'}, so the text renders as designed only where they load (Penpot's own exporter traces texts into paths).`,
      );
  }
  const total = targets.length * formats.length;
  const head = `download_asset: exported ${saved} of ${total} file(s) for ${targets.length} layer(s) of file "${file.name}" to ${args.dir} · ${Math.round(performance.now() - t0)} ms`;
  const out: ToolResult = {
    content: [
      {
        type: 'text',
        text: [
          head,
          ...sources.map((s) => `source ${s}`),
          ...lines,
          ...warnings.map((w) => `warning: ${w}`),
        ].join('\n'),
      },
    ],
  };
  return saved === 0 ? { ...out, isError: true } : out;
}

/**
 * Whether the converter's SVG of the layer is exact: it draws a path's or a
 * bool's inner / outer stroke centred (SVG has no stroke alignment), so a
 * subtree with one goes to Penpot's renderer.
 */
function exactVectors(file: ReplicaFile, pageId: string, id: string): boolean {
  const objects = objectsOf(file, pageId);
  const stack = [id];
  while (stack.length) {
    const s = objects[stack.pop()!];
    if (!s) continue;
    if (
      (s['type'] === 'path' || s['type'] === 'bool') &&
      ((s['strokes'] as Array<Record<string, unknown>> | undefined) ?? []).some(
        (st) =>
          (st['strokeAlignment'] === 'inner' || st['strokeAlignment'] === 'outer') &&
          Number(st['strokeWidth'] ?? 1) > 0,
      )
    )
      return false;
    stack.push(...((s['shapes'] as string[] | undefined) ?? []));
  }
  return true;
}
