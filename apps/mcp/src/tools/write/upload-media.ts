/**
 * `upload_media`: images into the file (→ `penpot-media:<id>` in markup) and
 * fonts into the file's team (Penpot's dashboard font upload: the type from
 * the bytes, family / weight / style from the font's names, a family the
 * team has already gets the new variant; then markup's `font-family` finds
 * it). Sources are absolute paths or http(s) URLs (public addresses only, as
 * markup images).
 */
import { randomUUID } from 'node:crypto';
import { basename, isAbsolute } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { sniffImageType, type Uuid } from '@penpot-tools/penpot-edit';
import {
  fontFileMeta,
  readFontNames,
  sniffFontType,
  type FontFileMeta,
  type FontMime,
} from '@penpot-tools/penpot-text';
import { engine, forgetFontCatalog, rememberUpload, type EngineContext } from '../../runtime.ts';
import { requireWriteToken } from '../../state.ts';
import { fail, guard } from '../result.ts';
import { agentWrite, noteAgentWrite } from '../../session.ts';
import { callTarget } from '../../call-notices.ts';
import { resolveIds } from '../target.ts';
import { CANNOT_UPLOAD, fetchPublic, IMAGE_LIMITS, readImageFile } from './markup-images.ts';
import { WRITE_ANNOTATIONS } from './schemas.ts';

/** Penpot's default `font-max-file-size`. */
export const FONT_MAX_BYTES = 30 * 1024 * 1024;
const MAX_BYTES = Math.max(IMAGE_LIMITS.perImage, FONT_MAX_BYTES);
const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900, 950];

type FontOverride = { family?: string; weight?: number; style?: 'normal' | 'italic' };

async function readSource(src: string): Promise<{ bytes: Uint8Array; name: string }> {
  if (/^https?:\/\//i.test(src)) return fetchPublic(src, { accept: '*/*', cap: MAX_BYTES });
  if (!isAbsolute(src)) throw new Error('not an absolute path or http(s) URL');
  return { bytes: await readImageFile(src, MAX_BYTES), name: basename(src) };
}

export function registerUploadMediaTool(server: McpServer): void {
  server.registerTool(
    'upload_media',
    {
      title: 'Upload images or fonts',
      description:
        'Images → <img src="penpot-media:<id>"> ids; fonts (TTF, OTF, WOFF, WOFF2) → the file\'s team for font-family (font overrides family/weight/style; pages delete-font). Absolute paths or http(s) URLs.',
      inputSchema: {
        paths: z.array(z.string().min(1)).min(1).max(20),
        fileId: z.string().optional(),
        font: z
          .object({ family: z.string(), weight: z.number(), style: z.string() })
          .partial()
          .optional(),
        dryRun: z.boolean().optional(),
      },
      annotations: { ...WRITE_ANNOTATIONS, title: 'Upload media' },
    },
    guard('upload_media', async ({ paths, fileId, font: given, dryRun }) => {
      const font = given as FontOverride | undefined;
      if (font?.weight !== undefined && !WEIGHTS.includes(font.weight))
        return fail(
          `upload_media: font.weight ${font.weight}: Penpot takes ${WEIGHTS.join(', ')}.`,
        );
      if (font?.style !== undefined && font.style !== 'normal' && font.style !== 'italic')
        return fail(`upload_media: font.style ${JSON.stringify(font.style)}: normal or italic.`);
      if (font?.family !== undefined && !font.family.trim())
        return fail('upload_media: font.family is empty.');
      const ids = await resolveIds({ fileId });
      const token = await requireWriteToken(ids.fileId);
      const ctx = await engine(token);
      const lines: string[] = [];
      let okCount = 0;
      let images = 0;
      /** Images among the sources (dry run included): `font` does not apply to them. */
      const imageSrcs: string[] = [];
      const fonts: Array<{ src: string; name: string; bytes: Uint8Array; type: FontMime }> = [];
      for (const src of paths) {
        try {
          const { bytes, name } = await readSource(src);
          const image = sniffImageType(bytes);
          if (image) {
            imageSrcs.push(src);
            if (bytes.length > IMAGE_LIMITS.perImage)
              throw new Error(`an image larger than ${IMAGE_LIMITS.perImage / 1024 / 1024} MB`);
            if (!ctx.client.uploadMedia) throw new Error(CANNOT_UPLOAD);
            if (dryRun) {
              okCount++;
              lines.push(
                `- ${src} → would upload an image (${image}, ${bytes.length} bytes) to the file`,
              );
              continue;
            }
            const m = await ctx.client.uploadMedia(ids.fileId as Uuid, bytes, name, image);
            rememberUpload(ids.fileId, {
              id: m.id,
              name: m.name,
              width: m.width,
              height: m.height,
              mtype: m.mtype,
            });
            okCount++;
            images++;
            lines.push(
              `- ${src} → <img src="penpot-media:${m.id}"> (${m.mtype}, ${m.width}×${m.height})`,
            );
            continue;
          }
          const type = sniffFontType(bytes);
          if (!type)
            throw new Error(
              'neither an image (PNG, JPEG, GIF, WebP, SVG) nor a font (TTF, OTF, WOFF, WOFF2): checked its bytes',
            );
          fonts.push({ src, name, bytes, type });
        } catch (err) {
          lines.push(`- ${src}: ERROR ${(err as Error).message}`);
        }
      }
      if (fonts.length) {
        if (fonts.length > 1 && (font?.weight !== undefined || font?.style !== undefined))
          return fail(
            'upload_media: font.weight / font.style name one variant: upload one font per call with them (font.family alone applies to all).',
          );
        const r = await uploadFonts(ctx, ids.fileId, fonts, font, dryRun === true);
        okCount += r.ok;
        lines.push(...r.lines);
      }
      if (font && imageSrcs.length) {
        const which =
          imageSrcs.length === 1
            ? `${imageSrcs[0]} is an image`
            : `${imageSrcs.length} sources are images (${imageSrcs.slice(0, 3).join(', ')}${imageSrcs.length > 3 ? ', …' : ''})`;
        lines.push(
          `warning: font applies to font files only and was ignored for ${imageSrcs.length === 1 ? 'it' : 'them'}: ${which}${dryRun ? '' : ', uploaded as an image'}. To upload a font, pass its TTF, OTF, WOFF or WOFF2 file.`,
        );
      }
      if (images && !dryRun) {
        // uploading to a file is writing to it: the session's working file
        const w = agentWrite();
        noteAgentWrite(
          ids.fileId,
          w?.fileId === ids.fileId ? w.pageId : undefined,
          'written',
          callTarget()?.at,
        );
      }
      const text = [
        dryRun
          ? `upload_media: dry run, nothing uploaded: ${okCount}/${paths.length} would upload (file ${ids.fileId})`
          : `upload_media: ${okCount}/${paths.length} uploaded (file ${ids.fileId})`,
        ...lines,
      ].join('\n');
      return okCount === 0 ? fail(text) : { content: [{ type: 'text', text }] };
    }),
  );
}

interface TeamVariant {
  fontId: string;
  fontFamily: string;
  fontWeight: number | string;
  fontStyle: string;
}

/**
 * The fonts into the file's team, as Penpot's dashboard: a family the team
 * has keeps its font id (the new file is one more variant of it), a variant
 * it has already is not uploaded again.
 */
async function uploadFonts(
  ctx: EngineContext,
  fileId: string,
  fonts: ReadonlyArray<{ src: string; name: string; bytes: Uint8Array; type: FontMime }>,
  override: FontOverride | undefined,
  /** Read the fonts and say what would happen; upload nothing. */
  dryRun = false,
): Promise<{ ok: number; uploaded: number; lines: string[] }> {
  const lines: string[] = [];
  const client = ctx.client;
  if (!client.uploadFontVariant)
    return {
      ok: 0,
      uploaded: 0,
      lines: fonts.map((f) => `- ${f.src}: ERROR this client cannot upload fonts`),
    };
  const teamId = (await ctx.store.get(fileId as Uuid)).teamId;
  if (!teamId)
    return {
      ok: 0,
      uploaded: 0,
      lines: fonts.map((f) => `- ${f.src}: ERROR the file's team is unknown`),
    };
  const existing: TeamVariant[] = client.getFontVariants
    ? ((await client.getFontVariants(teamId)) as TeamVariant[])
    : client.rpc
      ? await client.rpc<TeamVariant[]>('get-font-variants', { teamId })
      : [];
  const familyIds = new Map(existing.map((v) => [v.fontFamily, v.fontId]));
  let ok = 0;
  let uploaded = 0;
  for (const f of fonts) {
    try {
      const read = fontFileMeta(readFontNames(f.bytes), f.name);
      const meta: FontFileMeta = {
        ...read,
        ...(override?.family ? { family: override.family.trim() } : {}),
        ...(override?.weight !== undefined
          ? { weight: override.weight as FontFileMeta['weight'] }
          : {}),
        ...(override?.style ? { style: override.style } : {}),
      };
      if (f.bytes.length > FONT_MAX_BYTES)
        throw new Error(`a font larger than ${FONT_MAX_BYTES / 1024 / 1024} MB (Penpot's limit)`);
      const variant = `${meta.weight}${meta.style === 'italic' ? ' italic' : ''}`;
      const use = `markup: font-family:"${meta.family}"; font-weight:${meta.weight}${meta.style === 'italic' ? '; font-style:italic' : ''}`;
      const known = familyIds.get(meta.family);
      if (
        known &&
        existing.some(
          (v) =>
            v.fontId === known &&
            Number(v.fontWeight) === meta.weight &&
            v.fontStyle === meta.style,
        )
      ) {
        ok++;
        lines.push(
          `- ${f.src} → font "${meta.family}" ${variant}: the team has this variant already, not uploaded${dryRun ? '' : ' again'} (${use})`,
        );
        continue;
      }
      if (dryRun) {
        ok++;
        // the next files of this call see it as the team's
        const fontId = known ?? `new:${meta.family}`;
        familyIds.set(meta.family, fontId);
        existing.push({
          fontId,
          fontFamily: meta.family,
          fontWeight: meta.weight,
          fontStyle: meta.style,
        });
        lines.push(
          `- ${f.src} → would upload font "${meta.family}" ${variant} (${f.type}) to team ${teamId}: ${known ? "a new variant of the team's family" : 'a new family'}; every member of the team sees it (${use})`,
        );
        continue;
      }
      const fontId = known ?? randomUUID();
      const v = await client.uploadFontVariant({
        teamId,
        fontId: fontId as Uuid,
        fontFamily: meta.family,
        fontWeight: meta.weight,
        fontStyle: meta.style,
        files: { [f.type]: f.bytes },
      });
      uploaded++;
      familyIds.set(meta.family, fontId);
      existing.push({
        fontId,
        fontFamily: meta.family,
        fontWeight: meta.weight,
        fontStyle: meta.style,
      });
      ok++;
      const read2 =
        read.family !== meta.family || read.weight !== meta.weight || read.style !== meta.style;
      lines.push(
        `- ${f.src} → font "${meta.family}" ${variant} (${f.type}${known ? ", a new variant of the team's family" : ''}) in team ${teamId}, id custom-${fontId}${v.id ? ` variant ${v.id}` : ''}; ${use}` +
          (read2
            ? ` (the file names it "${read.family}" ${read.weight}${read.style === 'italic' ? ' italic' : ''})`
            : ''),
      );
    } catch (err) {
      lines.push(`- ${f.src}: ERROR ${(err as Error).message}`);
    }
  }
  if (!dryRun) forgetFontCatalog(teamId);
  if (uploaded)
    lines.push(
      `note: team fonts are outside undo; pages({ops:[{op:"delete-font", family, confirm: family}]}) removes one (dryRun first).`,
    );
  return { ok, uploaded, lines };
}
