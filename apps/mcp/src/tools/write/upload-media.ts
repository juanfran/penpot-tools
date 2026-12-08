import { readFile, stat } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { sniffImageType, type Uuid } from '@penpot-tools/penpot-edit';
import { engine, rememberUpload } from '../../runtime.ts';
import { requireWriteToken } from '../../state.ts';
import { fail, guard } from '../result.ts';
import { agentWrite, noteAgentWrite } from '../../session.ts';
import { callTarget } from '../../call-notices.ts';
import { resolveIds } from '../target.ts';
import { IMAGE_LIMITS, NOT_AN_IMAGE } from './markup-images.ts';
import { WRITE_ANNOTATIONS } from './schemas.ts';

const MAX_BYTES = IMAGE_LIMITS.perImage;

export function registerUploadMediaTool(server: McpServer): void {
  server.registerTool(
    'upload_media',
    {
      title: 'Upload images to the file',
      description:
        'Upload local images (absolute paths; PNG, JPEG, GIF, WebP or SVG, checked from the bytes) → ids for <img src="penpot-media:<id>"> in markup.',
      inputSchema: {
        paths: z.array(z.string().min(1)).min(1).max(20),
        fileId: z.string().optional(),
      },
      annotations: { ...WRITE_ANNOTATIONS, title: 'Upload media' },
    },
    guard('upload_media', async ({ paths, fileId }) => {
      const ids = await resolveIds({ fileId });
      const token = await requireWriteToken(ids.fileId);
      const ctx = await engine(token);
      if (!ctx.client.uploadMedia) return fail('upload_media: this client cannot upload media.');
      const lines: string[] = [];
      let okCount = 0;
      for (const path of paths) {
        try {
          if (!isAbsolute(path)) throw new Error('not an absolute path');
          const info = await stat(path);
          if (!info.isFile()) throw new Error('not a regular file');
          if (info.size > MAX_BYTES) throw new Error(`larger than ${MAX_BYTES / 1024 / 1024} MB`);
          const bytes = new Uint8Array(await readFile(path));
          const type = sniffImageType(bytes);
          if (!type) throw new Error(NOT_AN_IMAGE);
          const m = await ctx.client.uploadMedia(ids.fileId as Uuid, bytes, basename(path), type);
          rememberUpload(ids.fileId, {
            id: m.id,
            name: m.name,
            width: m.width,
            height: m.height,
            mtype: m.mtype,
          });
          okCount++;
          lines.push(
            `- ${path} → <img src="penpot-media:${m.id}"> (${m.mtype}, ${m.width}×${m.height})`,
          );
        } catch (err) {
          lines.push(`- ${path}: ERROR ${(err as Error).message}`);
        }
      }
      if (okCount) {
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
        `upload_media: ${okCount}/${paths.length} uploaded to file ${ids.fileId}`,
        ...lines,
      ].join('\n');
      return okCount === 0 ? fail(text) : { content: [{ type: 'text', text }] };
    }),
  );
}
