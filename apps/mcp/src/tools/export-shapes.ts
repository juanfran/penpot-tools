/**
 * `download_asset({shapeIds | selector, format, scale, dir})`: layers saved
 * as files, many at once — the icons and illustrations a developer extracts.
 *
 * Who draws them:
 * - SVG of a vector-only layer (an icon: paths, bools, shapes, boards /
 *   groups of only those) that everything in it is on the converter's
 *   exact allowlist (`inexact`: no effect, blend, mask, dash, marker, image
 *   paint, inner / outer path stroke, nothing past its box): the
 *   converter's compact SVG (`viewBox="0 0 w h"`, box-relative rounded
 *   path data).
 * - Everything else: Penpot's render page (`render.html`, the page its
 *   exporter drives), loaded once per page of the file and 24 layers, each
 *   layer captured on its own: PNG with the team's renderer (as the
 *   editor), SVG from its SVG renderer — the `<svg>` the exporter serialises,
 *   cleaned (images inlined, unreferenced defs / ids and classes no
 *   <style> selects dropped, numbers to 3 decimals; texts stay text). A
 *   batch that fails is rendered again a layer at a time (within 60 s per
 *   format, stopping after 2 layers in a row fail), so a layer
 *   Penpot cannot render costs only itself. Penpot's exporter service
 *   itself is not used: it authenticates browser sessions only, never
 *   access tokens.
 * - A layer Penpot does not render (page unavailable: old instance, no
 *   Chromium; or that layer fails): PNG from the converter preview, marked
 *   APPROXIMATE; its SVG is not written.
 *
 * Files are named after the layer (a main: its component's path, name and
 * variant values), kebab-case, distinct within the call (`uniqueNames`); PNG at another scale ends in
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
  ROOT_ID,
} from '@penpot-tools/penpot-edit';
import { imageUrlFor } from '../penpot-api.ts';
import { canRenderWithPenpot } from '../render/capabilities.ts';
import { isPenpotRenderError } from '../render/plan.ts';
import {
  RENDER_BUDGET_MS,
  renderEachWithPenpot,
  type RenderEachItem,
} from '../render/penpot-render.ts';
import { engine } from '../runtime.ts';
import { encodeRaster, RASTER_EXT } from '../render/encode.ts';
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
  format?: 'png' | 'svg' | 'both' | 'jpeg' | 'webp';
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

/** A name's UTF-8 bytes at most, before a `-N` suffix and `@<scale>x.<ext>`. */
const SLUG_BYTES = 200;

/** Latin letters NFKD does not split into a base letter and a mark. */
const FOLD: Record<string, string> = {
  ø: 'o',
  æ: 'ae',
  œ: 'oe',
  ß: 'ss',
  đ: 'd',
  ð: 'd',
  ł: 'l',
  þ: 'th',
  ı: 'i',
  ħ: 'h',
  ŧ: 't',
  ŋ: 'n',
};

/**
 * A file name from a layer name: lower case, Latin letters folded to ASCII
 * (accents dropped, ø → o, ß → ss), letters of other scripts kept, anything
 * else a single `-`.
 */
export function slug(text: string): string {
  const s = text
    .toLowerCase()
    .normalize('NFKD')
    // accents go off Latin letters only: other scripts' marks are spelling
    // (ガ's dakuten, Devanagari vowel signs), kept and recomposed
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .replace(/[øæœßđðłþıħŧŋ]/g, (c) => FOLD[c]!)
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  // file systems count bytes (255 a name): room left for "-NN@4x.png"
  let out = '';
  let bytes = 0;
  for (const ch of s) {
    bytes += Buffer.byteLength(ch);
    if (bytes > SLUG_BYTES) break;
    out += ch;
  }
  out = out.replace(/-+$/, '');
  // names Windows reserves, whatever the extension
  return /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(out) ? `${out}-` : out;
}

/**
 * One distinct file name per layer: a repeated name gets `-2`, `-3`, … (a
 * suffix is skipped while another layer's own name holds it), so no file
 * of the call replaces another. Names depend on the layers only, never on
 * the folder: exporting again names the same layer the same.
 */
export function uniqueNames(roots: readonly string[]): string[] {
  const own = new Set(roots);
  const used = new Set<string>();
  return roots.map((root) => {
    let name = root;
    const stem = root.replace(/-+$/, ''); // "con-" (a reserved name) → con-2
    for (let n = 2; used.has(name) || (name !== root && own.has(name)); n++) name = `${stem}-${n}`;
    used.add(name);
    return name;
  });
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
      if (!pageId || id === ROOT_ID) missing.push(id);
      else found.push({ id, pageId });
    }
    if (missing.length)
      throw new Error(
        `layer(s) not found ${args.pageId ? `on page ${args.pageId}` : 'in the file'}: ${missing.join(', ')}`,
      );
  } else {
    const selector = args.selector as Selector;
    const res = findShapes(file, {
      ...(args.pageId ? { pageId: args.pageId as Uuid } : {}),
      selector,
      limit: MAX_EXPORT + 1,
    });
    if (!res.total)
      throw new Error(
        `selector matched no layer on ${args.pageId ? `page "${pageName(file, args.pageId)}"` : 'any page'}${res.suggestions ? `. ${didYouMean(res.suggestions)}` : ''}`,
      );
    for (const m of res.matches) found.push({ id: m.id, pageId: m.pageId });
    // the set is the selector's first selector.limit matches
    const set = selector.limit !== undefined ? Math.min(res.total, selector.limit) : res.total;
    if (set > MAX_EXPORT)
      throw new Error(
        `selector matched ${set} layers; at most ${MAX_EXPORT} per call. Narrow it (pageId, name, type, component), or export them in batches by shapeIds: find({selector, limit:${MAX_EXPORT}, offset}) lists ${MAX_EXPORT} ids at a time.`,
      );
  }
  if (found.length > MAX_EXPORT)
    throw new Error(`${found.length} layers; at most ${MAX_EXPORT} per call.`);
  const labels = found.map(({ id, pageId }) => exportLabel(file, objectsOf(file, pageId)[id]!));
  const bases = uniqueNames(
    found.map(({ id }, i) => slug(labels[i]!) || `layer-${id.slice(0, 8)}`),
  );
  return found.map(({ id, pageId }, i) => ({ id, pageId, base: bases[i]!, label: labels[i]! }));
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
  const root = standalone(objects, id);
  if (!root) return undefined;
  const shape = objects[root]!;
  const { html } = await convertShape(shape, objects, {
    resolveImageUrl: imageUrlFor,
    compact: true,
    format: false,
    // as Penpot's own SVG export draws it (its SVG renderer: gradients in the unit box)
    renderer: 'svg',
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

const GEOMETRY = [
  'x',
  'y',
  'width',
  'height',
  'selrect',
  'points',
  'transform',
  'transformInverse',
];
const RADII = ['r1', 'r2', 'r3', 'r4', 'rx', 'ry'];

/** A stroke the box does not hold (centre / outer): the svg's viewBox would cut it. */
const spills = (s: Record<string, unknown>) =>
  ((s['strokes'] as Array<Record<string, unknown>> | undefined) ?? []).some(
    (st) => st['strokeAlignment'] !== 'inner' && Number(st['strokeWidth'] ?? 1) > 0,
  );

/**
 * The id to convert so that the converter writes `id` as one svg (in the
 * `objects` copy, changed in place): a rect / circle is wrapped in a group
 * of its box; a board with its own fill / stroke becomes a bare board over
 * a background rect of that paint (the converter draws a painted board as
 * a box). Undefined when the result would not be exact: a stroke outside
 * the box, or paint the root svg would carry in its style (opacity, blend,
 * shadow, blur), which a file drops.
 */
function standalone(objects: Record<string, Shape>, id: string): string | undefined {
  const s = objects[id] as unknown as Record<string, unknown>;
  // the file's viewBox is the layer's box: what lies past it (a board that
  // shows its content, a group's stroke) would be cut, Penpot's export keeps it
  const clips = s['type'] === 'frame' && s['clipContent'] !== false && s['showContent'] !== true;
  if (!clips && !fits(objects, id)) return undefined;
  const hidden = (list: unknown) =>
    ((list as Array<Record<string, unknown>> | undefined) ?? []).every((x) => x['hidden']);
  if (
    (s['opacity'] !== undefined && s['opacity'] !== 1) ||
    (s['blendMode'] && s['blendMode'] !== 'normal') ||
    !hidden(s['shadow']) ||
    ['blur', 'backgroundBlur'].some((k) => s[k] && !(s[k] as Record<string, unknown>)['hidden'])
  )
    return undefined;
  const pick = (keys: string[]) =>
    Object.fromEntries(keys.filter((k) => k in s).map((k) => [k, s[k]]));
  // a lone shape, path or bool goes in a group of its box: the converter
  // then draws it as an icon's vector (drawShape: fill-rule, caps, exact
  // rect / circle strokes) in a viewBox of that box
  const type = s['type'];
  if (type === 'rect' || type === 'circle' || type === 'path' || type === 'bool') {
    if ((type === 'rect' || type === 'circle') && spills(s)) return undefined;
    // a path's points are its rotated box: not the group's
    if ((type === 'path' || type === 'bool') && !identity(s['transform'])) return undefined;
    const box = extent(s);
    if (!box) return undefined;
    const wrap = `${id}-export`;
    const [x, y, width, height] = [box.x1, box.y1, box.x2 - box.x1, box.y2 - box.y1];
    objects[wrap] = {
      ...pick(GEOMETRY),
      x,
      y,
      width,
      height,
      selrect: { x, y, width, height, x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2 },
      id: wrap,
      type: 'group',
      name: s['name'],
      parentId: s['parentId'],
      frameId: s['frameId'],
      shapes: [id],
    } as unknown as Shape;
    objects[id] = { ...s, parentId: wrap } as unknown as Shape;
    // a stroke reaching past the box (a centred path stroke, round caps)
    // would be cut by the viewBox: Penpot's render keeps it
    return fits(objects, wrap) ? wrap : undefined;
  }
  const painted =
    ((s['fills'] as unknown[] | undefined) ?? []).length ||
    ((s['strokes'] as unknown[] | undefined) ?? []).length;
  if (s['type'] === 'frame' && painted) {
    if (spills(s)) return undefined;
    const bg = `${id}-export-bg`;
    objects[bg] = {
      ...pick([...GEOMETRY, ...RADII]),
      id: bg,
      type: 'rect',
      name: 'background',
      parentId: id,
      frameId: id,
      fills: s['fills'] ?? [],
      strokes: s['strokes'] ?? [],
      ...(s['appliedTokens'] ? { appliedTokens: s['appliedTokens'] } : {}),
    } as unknown as Shape;
    objects[id] = {
      ...s,
      fills: [],
      strokes: [],
      shapes: [bg, ...((s['shapes'] as string[] | undefined) ?? [])],
    } as unknown as Shape;
  }
  return id;
}

type Obj = Record<string, unknown>;

/** The axis-aligned box of a shape (its corners when rotated). */
function extent(s: Obj): { x1: number; y1: number; x2: number; y2: number } | undefined {
  const pts = s['points'] as Array<{ x: number; y: number }> | undefined;
  if (pts?.length)
    return {
      x1: Math.min(...pts.map((p) => p.x)),
      y1: Math.min(...pts.map((p) => p.y)),
      x2: Math.max(...pts.map((p) => p.x)),
      y2: Math.max(...pts.map((p) => p.y)),
    };
  const r = (s['selrect'] as Obj | undefined) ?? s;
  const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((k) => Number(r[k]));
  if (![x, y, w, h].every(Number.isFinite)) return undefined;
  return { x1: x!, y1: y!, x2: x! + w!, y2: y! + h! };
}

/** How far a shape's strokes reach past its outline. */
function strokeReach(s: Obj): number {
  let pad = 0;
  for (const st of (s['strokes'] as Obj[] | undefined) ?? []) {
    const w = Number(st['strokeWidth'] ?? 1);
    const a = st['strokeAlignment'] ?? 'center';
    pad = Math.max(pad, a === 'inner' ? 0 : a === 'outer' ? w : w / 2);
  }
  return pad;
}

/** Every visible descendant of `id`, strokes included, inside `id`'s box. */
function fits(objects: Record<string, Shape>, id: string): boolean {
  const box = extent(objects[id] as unknown as Obj);
  if (!box) return false;
  const eps = 0.01;
  const stack = [...(((objects[id] as unknown as Obj)['shapes'] as string[] | undefined) ?? [])];
  while (stack.length) {
    const k = objects[stack.pop()!] as unknown as Obj | undefined;
    if (!k || k['hidden']) continue;
    const e = extent(k);
    const pad = strokeReach(k);
    if (
      !e ||
      e.x1 - pad < box.x1 - eps ||
      e.y1 - pad < box.y1 - eps ||
      e.x2 + pad > box.x2 + eps ||
      e.y2 + pad > box.y2 + eps
    )
      return false;
    stack.push(...((k['shapes'] as string[] | undefined) ?? []));
  }
  return true;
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
  // an SVG has no pixels: its scale is ignored, warned
  const svgScale = args.scale !== undefined && format === 'svg';
  const scale = svgScale ? 1 : (args.scale ?? 1);
  const ids = await resolveIds({ fileId: args.fileId, pageId: args.pageId });
  const token = await requireToken();
  const ctx = await engine(token);
  const file = await ctx.store.get(ids.fileId as Uuid);
  const targets = targetsOf(file, args);

  const cap = await canRenderWithPenpot(ctx.baseUrl, ctx.token);
  const lines: string[] = [];
  const warnings: string[] = svgScale
    ? [`scale ${args.scale} ignored: it applies to png / jpeg / webp (an SVG has no pixels).`]
    : [];
  const sources: string[] = [];
  let saved = 0;
  const t0 = performance.now();
  const formats: Array<'png' | 'svg' | 'jpeg' | 'webp'> =
    format === 'both' ? ['svg', 'png'] : [format];

  for (const fmt of formats) {
    // jpeg / webp: rendered as png, encoded when saved
    const raster = fmt !== 'svg';
    const renderFmt = raster ? 'png' : 'svg';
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
    // why each layer Penpot did not render (the whole page unavailable, its
    // page's render failed, or that layer alone failed)
    const failed = new Map<string, string>();
    const down = cap.ok ? '' : `Penpot's render page is unavailable: ${cap.reason}`;
    if (rest.length && !down) {
      const byPage = new Map<string, Target[]>();
      for (const t of rest) byPage.set(t.pageId, [...(byPage.get(t.pageId) ?? []), t]);
      // one time budget for this format's renders, every page together
      const endAt = Date.now() + RENDER_BUDGET_MS;
      for (const [pageId, list] of byPage) {
        try {
          const r = await renderEachWithPenpot({
            baseUrl: ctx.baseUrl,
            token: ctx.token,
            fileId: file.id,
            pageId,
            objectIds: list.map((t) => t.id),
            format: renderFmt,
            scale,
            endAt,
          });
          for (const it of r.items)
            if (it.error) failed.set(it.id, `Penpot render failed: ${it.error}`);
            else results.set(it.id, { ...it, from: 'penpot' });
          for (const w of r.warnings) if (!warnings.includes(w)) warnings.push(w);
          if (r.items.some((it) => !it.error))
            used.penpot =
              fmt === 'svg'
                ? "Penpot's SVG renderer (layers the converter does not write exactly as one SVG: text, images, effects, boards…; the <svg> its exporter serialises, cleaned)"
                : `Penpot's ${r.renderer} renderer`;
        } catch (err) {
          if (!isPenpotRenderError(err) || err.code === 'invalid-input') throw err;
          for (const t of list) failed.set(t.id, `Penpot render failed: ${err.message}`);
        }
      }
    } else for (const t of rest) failed.set(t.id, down);
    // a layer Penpot did not render: png / jpeg / webp from the converter preview (marked), SVG not written
    const approx = new Set<string>();
    for (const t of rest) {
      const why = failed.get(t.id);
      if (why === undefined) continue;
      if (fmt === 'svg') {
        results.set(t.id, {
          id: t.id,
          width: 0,
          height: 0,
          from: 'penpot',
          error: `not a vector-only layer the converter draws exactly: needs Penpot's render (${why})`,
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
          approximateOnly: why,
        });
        results.set(t.id, {
          id: t.id,
          png: Buffer.from(shot.output.base64, 'base64'),
          width: shot.output.pixelWidth,
          height: shot.output.pixelHeight,
          from: 'penpot',
        });
        approx.add(t.id);
      } catch (err) {
        // why Penpot did not render it first: the preview's failure is secondary
        results.set(t.id, {
          id: t.id,
          width: 0,
          height: 0,
          from: 'penpot',
          error: `${why.replace(/\.$/, '')}; the converter preview failed too: ${(err as Error).message}`,
        });
      }
    }
    if (approx.size) {
      const reasons = [...new Set([...approx].map((id) => failed.get(id)))];
      const all = approx.size === rest.length && !used.penpot;
      used.converter = `APPROXIMATE: penpot-tools converter preview, not Penpot's renderer, for ${all ? 'every layer' : `${approx.size} layer(s)`} (${reasons.join('; ')})`;
    }
    const both = !!(used.converter && used.penpot);
    for (const s of [used.converter, used.penpot].filter(Boolean))
      sources.push(`${fmt}: ${s}${raster && scale !== 1 ? ` @${scale}x` : ''}`);
    const fonts = new Set<string>();
    let withText = 0;
    let linkedFonts = false;
    for (const t of targets) {
      const it = results.get(t.id);
      const name = `${t.base}${raster && scale !== 1 ? `@${scale}x` : ''}.${raster ? RASTER_EXT[fmt] : 'svg'}`;
      if (!it || it.error || (!it.png && !it.svg)) {
        lines.push(`${t.id} "${t.label}" ${fmt}: not exported (${it?.error ?? 'not rendered'})`);
        continue;
      }
      try {
        const bytes = it.png
          ? await encodeRaster(it.png, fmt === 'svg' ? 'png' : fmt)
          : Buffer.from(it.svg!, 'utf8');
        const out = await saveBytes(bytes, join(args.dir, name), {
          overwrite: args.overwrite,
          extensions: ['png', 'svg', 'jpg', 'webp'],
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
          ...(both && !approx.has(t.id) ? [it.from === 'converter' ? 'converter' : 'Penpot'] : []),
          ...(approx.has(t.id)
            ? [
                failed.get(t.id)?.includes('not tried')
                  ? 'APPROXIMATE: not tried by Penpot in the time budget'
                  : 'APPROXIMATE',
              ]
            : []),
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

const CAPS = new Set([undefined, null, 'round', 'square']);

const identity = (t: unknown) => {
  if (!t) return true;
  const m = t as Record<string, number>;
  return m['a'] === 1 && m['b'] === 0 && m['c'] === 0 && m['d'] === 1 && !m['e'] && !m['f'];
};

/**
 * Why the converter's compact SVG would not draw `s` exactly (undefined:
 * it would). An allowlist of what its exact path (`vectorContainerSvg` /
 * `vectorPaint`) models — a refused shape would send the converter to a
 * looser fallback that drops what it cannot draw (a child's shadow) — so
 * anything else goes to Penpot's renderer.
 */
function inexact(s: Record<string, unknown>, root: boolean): string | undefined {
  const type = s['type'];
  if (!['path', 'bool', 'rect', 'circle', 'group', 'frame'].includes(String(type)))
    return `a ${String(type)}`;
  const on = (list: unknown) =>
    ((list as Array<Record<string, unknown>> | undefined) ?? []).some((x) => !x['hidden']);
  if (on(s['shadow'])) return 'a shadow';
  for (const k of ['blur', 'backgroundBlur']) {
    const blur = s[k] as Record<string, unknown> | undefined;
    if (blur && !blur['hidden'] && Number(blur['value'] ?? 0) > 0) return 'a blur';
  }
  if (s['blendMode'] && s['blendMode'] !== 'normal') return 'a blend mode';
  if (type === 'group' && s['maskedGroup']) return 'a mask';
  const fills = (s['fills'] as Array<Record<string, unknown>> | undefined) ?? [];
  const strokes = (s['strokes'] as Array<Record<string, unknown>> | undefined) ?? [];
  if (fills.length > 1 || strokes.length > 1) return 'several fills or strokes';
  if (fills.some((f) => f['fillImage'])) return 'an image fill';
  for (const st of strokes) {
    if (st['strokeImage']) return 'an image stroke';
    if (st['strokeStyle'] && st['strokeStyle'] !== 'solid') return 'a dashed stroke';
    if (!CAPS.has(st['strokeCapStart'] as string) || !CAPS.has(st['strokeCapEnd'] as string))
      return 'a stroke marker';
  }
  if (type === 'group' || type === 'frame') {
    if (root) return undefined; // the root's paint and opacity: standalone()
    if (s['opacity'] !== undefined && s['opacity'] !== 1) return 'a translucent group';
    if (type === 'frame' && (fills.length || strokes.length || !identity(s['transform'])))
      return 'a painted or rotated board inside';
    return undefined;
  }
  if (type === 'path' || type === 'bool') {
    // SVG has no stroke alignment: the converter strokes centred
    if (
      strokes.some(
        (st) =>
          (st['strokeAlignment'] === 'inner' || st['strokeAlignment'] === 'outer') &&
          Number(st['strokeWidth'] ?? 1) > 0,
      )
    )
      return 'an inner / outer path stroke';
    return undefined;
  }
  // rect / circle
  if (!identity(s['transform'])) return 'a rotated shape';
  const tokens = s['appliedTokens'] as Record<string, unknown> | undefined;
  if (tokens?.['fill'] || tokens?.['strokeColor']) return 'a token colour';
  const r = s['r1'] ?? 0;
  if (type === 'rect' && [s['r2'], s['r3'], s['r4']].some((x) => (x ?? r) !== r))
    return 'mixed corner radii';
  return undefined;
}

/** Whether the converter's SVG of the layer and everything visible in it is exact. */
function exactVectors(file: ReplicaFile, pageId: string, id: string): boolean {
  const objects = objectsOf(file, pageId);
  const stack: Array<[string, boolean]> = [[id, true]];
  while (stack.length) {
    const [sid, root] = stack.pop()!;
    const s = objects[sid];
    if (!s || (!root && s['hidden'])) continue;
    if (inexact(s, root)) return false;
    for (const k of (s['shapes'] as string[] | undefined) ?? []) stack.push([k, false]);
  }
  return true;
}
