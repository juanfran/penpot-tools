import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { planMarkupImport, planMarkupPatch } from '@penpot-tools/markup';
import type { ReplicaFile } from '@penpot-tools/penpot-edit';
import { engine, fontCatalog, readSnapshot, textOptions, uploadedMedia } from '../../runtime.ts';
import { prewarmRenderer } from '../../shots.ts';
import { readState, requireWriteToken } from '../../state.ts';
import {
  EDITABLE_OPTIONS,
  looksEditable,
  mediaForImport,
  parseMarkupHeader,
} from '../markup-header.ts';
import { fail, guard } from '../result.ts';
import { pageOf, resolveIds, targetLine, type Target } from '../target.ts';
import { runWrite } from './run.ts';
import { WRITE_ANNOTATIONS, writeCommon } from './schemas.ts';

const ROOT = '00000000-0000-0000-0000-000000000000';

/** Uploaded media → `file.data.media`, so patch markup can reference it right away. */
function withUploads(file: ReplicaFile): ReplicaFile {
  const ups = uploadedMedia(file.id);
  if (!ups.size) return file;
  const media = ((file.data as { media?: Record<string, unknown> }).media ??= {});
  for (const m of ups.values()) media[m.id] ??= { ...m };
  return file;
}

export function registerWriteMarkupTool(server: McpServer): void {
  server.registerTool(
    'write_markup',
    {
      title: 'Write HTML markup to Penpot',
      description:
        'patch: send back get_html({editable:true}) markup with your edits (data-id = existing layer, no data-id = new layer, prune deletes missing ones). import: plain HTML → new board. Mode defaults to patch when the markup has data-id. Guide: penpot://write-guide.',
      inputSchema: {
        markup: z.string().min(1),
        mode: z.enum(['patch', 'import']).optional(),
        target: z
          .string()
          .optional()
          .describe(
            "patch: shape id or 'page' (default: the markup header). import: board to add into (default: the page).",
          ),
        prune: z
          .boolean()
          .optional()
          .describe('patch: delete layers of the target missing from the markup. Default false.'),
        position: z
          .object({ x: z.number(), y: z.number() })
          .optional()
          .describe('import: top-left on the page. Default: free spot right of the content.'),
        name: z.string().optional().describe('import: name of the new board.'),
        ...writeCommon,
      },
      annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true, title: 'Write markup' },
    },
    guard('write_markup', async (args) => {
      const header = parseMarkupHeader(args.markup);
      const mode = args.mode ?? (looksEditable(args.markup) ? 'patch' : 'import');
      let ids: Target;
      if (mode === 'patch' && !args.fileId && header.fileId) {
        const { selection } = await readState();
        ids = {
          fileId: header.fileId,
          pageId: args.pageId ?? header.pageId,
          selection,
          from: 'markup',
        };
      } else {
        ids = await resolveIds({ fileId: args.fileId, pageId: args.pageId });
      }
      const token = await requireWriteToken(ids.fileId);
      const ctx = await engine(token);
      if (args.screenshot && !args.dryRun) prewarmRenderer(ctx);
      const current = withUploads(await ctx.store.get(ids.fileId as never));
      const pageId = pageOf(current, ids.pageId);
      const catalog = await fontCatalog(ctx, current.teamId);
      const penpot = textOptions(ctx);
      const warnings: string[] = [];

      if (mode === 'import') {
        const parentId = args.target && args.target !== 'page' ? args.target : undefined;
        const plan = await planMarkupImport({
          file: current,
          pageId: pageId as never,
          ...(parentId ? { parentId: parentId as never } : {}),
          ...(args.position ? { position: args.position } : {}),
          ...(args.name ? { name: args.name } : {}),
          markup: mediaForImport(args.markup, uploadedMedia(ids.fileId)),
          ...(penpot ? { penpot } : {}),
          build: { fontCatalog: catalog },
        });
        const created = plan.rootIds.map((id) => `created board ${id}`);
        return runWrite({
          tool: 'write_markup import',
          ctx,
          fileId: ids.fileId,
          pageId,
          base: current,
          plan,
          dryRun: args.dryRun,
          screenshot: args.screenshot,
          targetLine: targetLine(current, pageId, ids, parentId ? ` · into ${parentId}` : ''),
          extra: [
            ...created,
            'next: get_html({shapeId, editable:true}) to read it back for patch edits.',
          ],
        });
      }

      // patch -----------------------------------------------------------------
      let target = args.target ?? header.target;
      if (!target) {
        const sel = ids.selection;
        target = sel && sel.fileId === ids.fileId && sel.shapeId ? sel.shapeId : 'page';
      }
      if (target === ROOT) target = 'page';
      let base = current;
      if (header.rev !== undefined && header.rev !== current.revn) {
        const snap = readSnapshot(ids.fileId, header.rev);
        if (snap) base = withUploads(structuredClone(snap));
        else
          warnings.push(
            `markup was read at revn ${header.rev}, file is at ${current.revn} and that read is no longer cached: planned against the current file, so values others changed since may be reverted where your markup repeats the old ones. Re-read with get_html({editable:true}) when in doubt.`,
          );
      }
      if (target !== 'page' && !base.data.pagesIndex[pageId as never]?.objects[target as never]) {
        return fail(
          `write_markup: target ${target} is not on page ${pageId}. Pass target (shape id or 'page') and pageId, or send the markup with its <!-- penpot … --> header.`,
        );
      }
      const plan = await planMarkupPatch({
        file: base,
        pageId: pageId as never,
        target: target as never,
        markup: args.markup,
        prune: args.prune,
        ...(penpot ? { penpot } : {}),
        serialize: { ...EDITABLE_OPTIONS, pageId: pageId as never },
        fontCatalog: catalog,
        // `base` may be the (advanced) snapshot of an older read: refusals then say it is stale
        currentRevn: current.revn,
      });
      if (plan.changes.length === 0) {
        return {
          content: [
            {
              type: 'text',
              text: [
                `write_markup patch: nothing to write (markup equals the file) · revn ${current.revn}`,
                targetLine(current, pageId, ids, ` · target ${target}`),
                ...[...warnings, ...plan.warnings].map((w) => `- ${w}`),
              ].join('\n'),
            },
          ],
        };
      }
      return runWrite({
        tool: 'write_markup patch',
        ctx,
        fileId: ids.fileId,
        pageId,
        base,
        plan,
        dryRun: args.dryRun,
        screenshot: args.screenshot,
        targetLine: targetLine(current, pageId, ids, ` · target ${target}`),
        warnings,
        extra: plan.diff.some((d) => d.kind === 'created')
          ? [
              'new layers have ids now: re-read with get_html({editable:true}) before patching them.',
            ]
          : [],
      });
    }),
  );
}
