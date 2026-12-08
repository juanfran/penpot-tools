import { isAbsolute, join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Page, Shape } from '@penpot-tools/converter/types';
import {
  fileLibraries,
  sniffImageType,
  type ReplicaFile,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import { noteCallWarning } from '../call-notices.ts';
import { CLIENT_NAME } from '../client-name.ts';
import { getPenpotBase } from '../penpot-api.ts';
import { engine, loadPage as fetchPage, noteRead, type EngineContext } from '../runtime.ts';
import { getFileEditPermission, requireToken } from '../state.ts';
import { saveBytes, type McpContentBlock, type McpImageBlock } from '../screenshot.ts';
import {
  componentCatalog,
  matchesQuery,
  queryTerms,
  unreadableCopies,
} from './component-catalog.ts';
import { exportShapes, MAX_EXPORT } from './export-shapes.ts';
import { fail, guard, ok, type ToolResult } from './result.ts';
import { resolveIds, resolveReadTarget } from './target.ts';
import { READ_ANNOTATIONS, SAVES_FILES } from './write/schemas.ts';

interface AssetReference {
  shapeId: string;
  shapeName: string;
}

interface AssetEntry {
  id: string;
  name?: string;
  mediaType: string;
  width: number;
  height: number;
  references: AssetReference[];
}

export function collectPageAssets(page: Page): AssetEntry[] {
  const byId = new Map<string, AssetEntry>();

  const record = (
    shape: Shape,
    media: { id: string; mtype: string; width: number; height: number; name?: string },
  ): void => {
    let entry = byId.get(media.id);
    if (!entry) {
      entry = {
        id: media.id,
        name: media.name,
        mediaType: media.mtype,
        width: media.width,
        height: media.height,
        references: [],
      };
      byId.set(media.id, entry);
    } else if (!entry.name && media.name) {
      entry.name = media.name;
    }
    entry.references.push({ shapeId: shape.id, shapeName: shape.name });
  };

  for (const shape of Object.values(page.objects)) {
    if (shape.type === 'image') {
      const meta = shape.metadata;
      if (meta?.id) record(shape, meta);
    }
    if (Array.isArray(shape.fills)) {
      for (const fill of shape.fills) {
        if (fill.fillImage?.id) record(shape, fill.fillImage);
      }
    }
    if (Array.isArray(shape.strokes)) {
      for (const stroke of shape.strokes) {
        if (stroke.strokeImage?.id) record(shape, stroke.strokeImage);
      }
    }
  }

  return Array.from(byId.values());
}

/** Inline results: one image each at most this big, and this many per call. */
const MAX_INLINE_BYTES = 5 * 1024 * 1024;
const MAX_INLINE = 8;
/** Saved to disk. */
const MAX_SAVE_BYTES = 50 * 1024 * 1024;

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'];

type McpImageMime = McpImageBlock['mimeType'];

/**
 * The type of downloaded bytes: sniffed from the bytes (as upload_media
 * does), else the first value of `Content-Type` (a server that sends the
 * header twice reads `image/png, image/png` through fetch).
 */
export function assetMime(bytes: Uint8Array, contentType: string | null): string {
  const sniffed = sniffImageType(bytes);
  if (sniffed) return sniffed;
  const first = (contentType ?? '').split(',')[0]!.split(';')[0]!.trim().toLowerCase();
  return first === 'image/jpg' ? 'image/jpeg' : first;
}

async function fetchAssetBytes(
  token: string,
  id: string,
  max: number,
): Promise<{ buffer: Buffer; mimeType: string } | { errorText: string }> {
  const url = `${getPenpotBase()}/assets/by-file-media-id/${encodeURIComponent(id)}`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Token ${token}`,
      'x-client': CLIENT_NAME,
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    return { errorText: `Penpot asset fetch failed (${res.status}): ${text || res.statusText}` };
  }
  const tooBig = (n: number) =>
    `Asset ${id} is ${n} bytes; exceeds the ${max}-byte cap${max < MAX_SAVE_BYTES ? ' for inline results (pass dir or outputPath to save it)' : ''}.`;
  const length = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(length) && length > max) return { errorText: tooBig(length) };
  const arrayBuffer = await res.arrayBuffer();
  if (arrayBuffer.byteLength > max) return { errorText: tooBig(arrayBuffer.byteLength) };
  const buffer = Buffer.from(arrayBuffer);
  return { buffer, mimeType: assetMime(buffer, res.headers.get('content-type')) };
}

/**
 * The libraries `fileId` links directly (the ones its assets panel lists),
 * through the replica store: a later call refetches only what changed. A
 * library that cannot be read is a warning, not a failure.
 */
async function linkedLibraries(ctx: EngineContext, fileId: string): Promise<ReplicaFile[]> {
  const c = ctx.client;
  if (!c.getFileLibraries) return [];
  const linked = (
    await fileLibraries(c as Parameters<typeof fileLibraries>[0], fileId as Uuid)
  ).filter((l) => !l.indirect);
  const files = await Promise.all(
    linked.map((l) =>
      ctx.store.get(l.id).catch((err: unknown) => {
        noteCallWarning(
          `library "${l.name}" ${l.id} could not be read (${(err as Error).message}); its components are not listed.`,
        );
        return undefined;
      }),
    ),
  );
  return files.filter((f): f is ReplicaFile => !!f);
}

/** Font families (with their weights) the texts of `file` use, on every page. */
export function fontsUsed(file: ReplicaFile): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const walk = (n: unknown): void => {
    if (!n || typeof n !== 'object') return;
    const r = n as Record<string, unknown>;
    if (typeof r['fontFamily'] === 'string' && r['fontFamily']) {
      const set = out.get(r['fontFamily']) ?? new Set<string>();
      const w = r['fontWeight'];
      if (w !== undefined && w !== null && w !== '')
        set.add(`${String(w)}${r['fontStyle'] === 'italic' ? ' italic' : ''}`);
      out.set(r['fontFamily'], set);
    }
    for (const c of (r['children'] as unknown[] | undefined) ?? []) walk(c);
  };
  for (const pageId of file.data.pages) {
    const objects = (file.data.pagesIndex[pageId]?.objects ?? {}) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    for (const s of Object.values(objects)) if (s['type'] === 'text') walk(s['content']);
  }
  return out;
}

const weights = (list: Iterable<string>) =>
  [...list].sort((a, b) => parseFloat(a) - parseFloat(b) || a.localeCompare(b)).join(', ');

/**
 * `list_assets({kind:"fonts"})`: the fonts the file uses and the team's own
 * (`terms`: only the families that hold them).
 */
async function fontsText(
  ctx: EngineContext,
  file: ReplicaFile,
  token: string,
  terms: readonly string[] = [],
): Promise<string> {
  const teamId =
    file.teamId ?? (await getFileEditPermission(token, file.id).catch(() => null))?.teamId;
  const used = new Map([...fontsUsed(file)].filter(([f]) => matchesQuery(f, terms)));
  let custom: Array<{
    fontId: string;
    fontFamily: string;
    fontWeight: unknown;
    fontStyle: unknown;
  }> = [];
  let error = '';
  if (teamId && ctx.client.rpc)
    custom = await ctx.client
      .rpc<typeof custom>('get-font-variants', { teamId })
      .catch((err: unknown) => {
        error = (err as Error).message;
        return [];
      });
  const families = new Map<string, Set<string>>();
  for (const v of custom) {
    if (!matchesQuery(v.fontFamily, terms)) continue;
    const set = families.get(v.fontFamily) ?? new Set<string>();
    set.add(`${String(v.fontWeight)}${v.fontStyle === 'italic' ? ' italic' : ''}`);
    families.set(v.fontFamily, set);
  }
  return [
    `# Fonts — file "${file.name}" ${file.id}${teamId ? ` · team ${teamId}` : ''}`,
    used.size
      ? `used by its texts (${used.size}): ${[...used].map(([f, w]) => `${f}${w.size ? ` (${weights(w)})` : ''}`).join(' · ')}`
      : terms.length
        ? 'no font its texts use matches'
        : 'no text uses a font yet',
    families.size
      ? `team custom fonts (${families.size}): ${[...families].map(([f, w]) => `${f} (${weights(w)})`).join(' · ')}`
      : error
        ? `team custom fonts: could not be read (${error})`
        : 'team custom fonts: none uploaded',
    "Any Google Font also works by its family name (font-family in markup, fontFamily in edit set / library typographies); Penpot's default is Source Sans Pro. Another name falls back.",
  ].join('\n');
}

/** `Shape A` 1a2b3c4d, `Shape B` …: who uses an asset, capped. */
function usedBy(refs: readonly AssetReference[]): string {
  const shown = refs.slice(0, 3).map((r) => `"${r.shapeName}" ${r.shapeId}`);
  return shown.join(', ') + (refs.length > 3 ? ` +${refs.length - 3} more` : '');
}

export function registerAssetTools(server: McpServer): void {
  server.registerTool(
    'list_assets',
    {
      title: 'Images and components',
      description:
        'Images the page uses, once each: id (download_asset), type, size, name, layers using it. kind "components": the components and variants of the file and its libraries; query = words all present. "fonts": fonts used and the team\'s own.',
      inputSchema: {
        fileId: z.string().optional(),
        pageId: z.string().optional(),
        kind: z.enum(['images', 'components', 'fonts']).optional(),
        query: z.string().optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      },
      annotations: READ_ANNOTATIONS,
    },
    guard('list_assets', async ({ fileId, pageId, kind, query, limit, offset }) => {
      const token = await requireToken();
      const fileOf = async () => {
        const ids = await resolveIds({ fileId });
        const ctx = await engine(token);
        return { ctx, file: await ctx.store.get(ids.fileId as Uuid) };
      };
      const components = async () => {
        const { ctx, file } = await fileOf();
        const libraries = await linkedLibraries(ctx, file.id);
        // components are library assets: read with tokens and colours
        noteRead(ctx, file.id, file.revn, { library: true });
        const unreadable = unreadableCopies(file, new Set(libraries.map((l) => l.id)));
        return componentCatalog(
          [{ file, local: true }, ...libraries.map((l) => ({ file: l, local: false }))],
          { query, limit, offset, ...(unreadable ? { unreadable } : {}) },
        );
      };
      const images = async (terms: readonly string[] = []) => {
        const ids = await resolveReadTarget(token, { fileId, pageId });
        const page = await fetchPage(token, ids.fileId, ids.pageId);
        const assets = collectPageAssets(page).filter((a) =>
          matchesQuery(`${a.name ?? ''} ${a.mediaType}`, terms),
        );
        return [
          ...(ids.note ? [`note: ${ids.note}`] : []),
          `# Assets — page "${page.name}" (${assets.length} ${terms.length ? `match(es) for "${query}"` : 'unique'})`,
          ...assets.map(
            (a) =>
              `${a.id} ${a.mediaType} ${a.width}×${a.height}${a.name ? ` "${a.name}"` : ''} · used by ${usedBy(a.references)}`,
          ),
          ...(assets.length ? ['download_asset({ids, dir}) saves them to a folder.'] : []),
        ].join('\n');
      };
      if (kind === 'components') return ok(await components());
      if (kind === 'fonts') {
        const { ctx, file } = await fileOf();
        return ok(await fontsText(ctx, file, token, queryTerms(query)));
      }
      if (kind === 'images' || (query === undefined && limit === undefined && offset === undefined))
        return ok(await images(queryTerms(query)));
      // a search without kind: every kind (limit / offset page the components)
      const terms = queryTerms(query);
      const { ctx, file } = await fileOf();
      return ok(
        [
          'note: no kind: searched images, components and fonts (kind narrows it; limit / offset page the components).',
          await images(terms),
          await components(),
          await fontsText(ctx, file, token, terms),
        ].join('\n\n'),
      );
    }),
  );

  server.registerTool(
    'download_asset',
    {
      title: 'Download image assets',
      description:
        'Images by id (list_assets): inline (≤8, svg as text) or saved: dir (absolute) as <id>.<ext>, outputPath one. Layers (icons…): shapeIds or selector + dir → a file each; format (default png), scale (raster).',
      inputSchema: {
        id: z.string().optional(),
        ids: z.array(z.string()).optional(),
        dir: z.string().optional(),
        outputPath: z.string().optional(),
        overwrite: z.boolean().optional(),
        fileId: z.string().optional(),
        pageId: z.string().optional(),
        shapeIds: z.array(z.string()).min(1).max(MAX_EXPORT).optional(),
        selector: z.record(z.string(), z.unknown()).optional(),
        format: z.enum(['png', 'svg', 'both', 'jpeg', 'webp']).optional(),
        scale: z.number().min(0.25).max(4).optional(),
      },
      annotations: SAVES_FILES,
    },
    guard('download_asset', async (args): Promise<ToolResult> => {
      if (args.shapeIds || args.selector) {
        if (args.id || args.ids || args.outputPath)
          return fail(
            'download_asset: layers (shapeIds / selector) go to dir; id / ids / outputPath are for images.',
          );
        return exportShapes(args);
      }
      if (args.format || args.scale !== undefined || args.pageId)
        return fail('download_asset: format / scale / pageId go with shapeIds or selector.');
      const list = [...new Set([...(args.id ? [args.id] : []), ...(args.ids ?? [])])];
      if (!list.length) return fail('download_asset: pass id or ids (list_assets lists them).');
      if (args.outputPath && args.dir)
        return fail('download_asset: pass dir or outputPath, not both.');
      if (args.outputPath && list.length > 1)
        return fail('download_asset: outputPath takes one id; pass dir to save several.');
      if (args.dir && !isAbsolute(args.dir))
        return fail(`download_asset: dir must be an absolute path, got "${args.dir}".`);
      const save = !!(args.outputPath || args.dir);
      if (!save && list.length > MAX_INLINE)
        return fail(
          `download_asset: ${list.length} ids inline is too many (max ${MAX_INLINE}); pass dir to save them.`,
        );
      const token = await requireToken();
      const lines: string[] = [];
      const content: McpContentBlock[] = [];
      let failed = 0;
      for (const id of list) {
        const got = await fetchAssetBytes(token, id, save ? MAX_SAVE_BYTES : MAX_INLINE_BYTES);
        if ('errorText' in got) {
          failed++;
          lines.push(`${id}: ${got.errorText}`);
          continue;
        }
        const { buffer, mimeType } = got;
        const ext = EXT[mimeType];
        if (save) {
          if (!ext) {
            failed++;
            lines.push(`${id}: not an image (${mimeType || 'unknown type'}); not saved`);
            continue;
          }
          // the file is named for what its bytes are: a .jpg path for png bytes saves a .png
          const asked = args.outputPath;
          const own = asked && /\.([a-z0-9]+)$/i.exec(asked)?.[1]?.toLowerCase();
          const off =
            own &&
            IMAGE_EXTENSIONS.includes(own) &&
            own !== ext &&
            !(own === 'jpeg' && ext === 'jpg');
          const path = asked
            ? off
              ? `${asked.slice(0, -own.length - 1)}.${ext}`
              : asked
            : join(args.dir!, `${id}.${ext}`);
          try {
            const saved = await saveBytes(buffer, path, {
              overwrite: args.overwrite,
              extensions: IMAGE_EXTENSIONS,
            });
            lines.push(
              `${id} → ${saved.path} (${mimeType}, ${saved.bytes} bytes${off ? `; saved as .${ext}, not .${own}: the bytes are ${ext}` : ''})`,
            );
          } catch (err) {
            failed++;
            lines.push(`${id}: ${(err as Error).message}`);
          }
          continue;
        }
        if (mimeType === 'image/svg+xml') {
          content.push({ type: 'text', text: `${id} (svg):\n${buffer.toString('utf8')}` });
        } else if (ext) {
          lines.push(`${id}: ${mimeType}, ${buffer.length} bytes`);
          content.push({
            type: 'image',
            data: buffer.toString('base64'),
            mimeType: mimeType as McpImageMime,
          });
        } else {
          failed++;
          lines.push(`${id}: unsupported type ${mimeType || '(none)'}`);
        }
      }
      const head = `download_asset: ${list.length - failed} of ${list.length} ${save ? 'saved' : 'fetched'}`;
      const out: ToolResult = {
        content: [{ type: 'text', text: [head, ...lines].join('\n') }, ...content],
      };
      // nothing came back: an error, so the agent does not read on as if it had
      return failed === list.length ? { ...out, isError: true } : out;
    }),
  );
}
