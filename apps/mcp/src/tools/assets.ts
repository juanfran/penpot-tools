import { isAbsolute, join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Page, Shape } from '@penpot-tools/converter/types';
import { sniffImageType } from '@penpot-tools/penpot-edit';
import { CLIENT_NAME } from '../client-name.ts';
import { getPenpotBase } from '../penpot-api.ts';
import { loadPage as fetchPage } from '../runtime.ts';
import { requireToken } from '../state.ts';
import { saveBytes, type McpContentBlock, type McpImageBlock } from '../screenshot.ts';
import { fail, guard, ok, type ToolResult } from './result.ts';
import { resolveReadTarget } from './target.ts';
import { READ_ANNOTATIONS } from './write/schemas.ts';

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

/** `Shape A` 1a2b3c4d, `Shape B` …: who uses an asset, capped. */
function usedBy(refs: readonly AssetReference[]): string {
  const shown = refs.slice(0, 3).map((r) => `"${r.shapeName}" ${r.shapeId}`);
  return shown.join(', ') + (refs.length > 3 ? ` +${refs.length - 3} more` : '');
}

export function registerAssetTools(server: McpServer): void {
  server.registerTool(
    'list_assets',
    {
      title: 'Image assets of a page',
      description:
        'Images the page uses (image layers, fill/stroke images), once each: id (download_asset), type, size, name, layers using it.',
      inputSchema: {
        fileId: z.string().optional(),
        pageId: z.string().optional(),
      },
      annotations: READ_ANNOTATIONS,
    },
    guard('list_assets', async ({ fileId, pageId }) => {
      const token = await requireToken();
      const ids = await resolveReadTarget(token, { fileId, pageId });
      const page = await fetchPage(token, ids.fileId, ids.pageId);
      const assets = collectPageAssets(page);
      const text = [
        ...(ids.note ? [`note: ${ids.note}`] : []),
        `# Assets — page "${page.name}" (${assets.length} unique)`,
        ...assets.map(
          (a) =>
            `${a.id} ${a.mediaType} ${a.width}×${a.height}${a.name ? ` "${a.name}"` : ''} · used by ${usedBy(a.references)}`,
        ),
        ...(assets.length ? ['download_asset({ids, dir}) saves them to a folder.'] : []),
      ].join('\n');
      return ok(text);
    }),
  );

  server.registerTool(
    'download_asset',
    {
      title: 'Download image assets',
      description:
        'Images by id (list_assets): inline (≤8, svg as text) or saved: dir (absolute) as <id>.<ext>, outputPath one.',
      inputSchema: {
        id: z.string().optional(),
        ids: z.array(z.string()).optional(),
        dir: z.string().optional(),
        outputPath: z.string().optional(),
        overwrite: z.boolean().optional(),
        fileId: z.string().optional(),
      },
      annotations: READ_ANNOTATIONS,
    },
    guard('download_asset', async (args): Promise<ToolResult> => {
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
