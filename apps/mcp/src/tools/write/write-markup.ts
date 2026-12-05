import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  describeLanded,
  planMarkupImport,
  planMarkupPatch,
  tokenizeHint,
  type InstanceReport,
} from '@penpot-tools/markup';
import {
  composePlans,
  planLinkMatching,
  type LinkReport,
  type ReplicaFile,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import { engine, fontCatalog, readSnapshot, textOptions, uploadedMedia } from '../../runtime.ts';
import { prewarmRenderer } from '../../shots.ts';
import { readState, requireWriteToken } from '../../state.ts';
import {
  EDITABLE_OPTIONS,
  fromHeader,
  looksEditable,
  mediaForImport,
  parseMarkupHeader,
} from '../markup-header.ts';
import { fail, guard } from '../result.ts';
import { pageOf, resolveIds, targetLine, type Target } from '../target.ts';
import { libsOf } from './components.ts';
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

/** `copies: "Day row" ×8 (Day row / State=Default) · 16 overrides` */
function instancesLine(r: InstanceReport): string {
  return `copies: ${r.lines.join(', ')}${r.overrides ? ` · ${r.overrides} override${r.overrides === 1 ? '' : 's'}` : ''}`;
}

export function registerWriteMarkupTool(server: McpServer): void {
  server.registerTool(
    'write_markup',
    {
      title: 'Write HTML markup to Penpot',
      description:
        'patch = get_html({editable:true}) markup sent back with your edits (data-id = existing layer, none = new). import = plain HTML → new layers (default mode when the markup has no data-id). data-component="Name" (+data-variant) = a copy, data-name children override its layers; data-main / data-variants declare components / variant sets. Rules: penpot://write-guide.',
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
          .describe('patch: delete layers of the target missing from the markup.'),
        position: z
          .object({ x: z.number(), y: z.number() })
          .optional()
          .describe('import: top-left on the page (default: a free spot right of the content).'),
        name: z.string().optional().describe('import: name of the new board.'),
        index: z
          .number()
          .int()
          .optional()
          .describe(
            'import: slot in target, or above/below a sibling id (flex: visual order, 0 first, -1 last).',
          ),
        above: z.string().optional(),
        below: z.string().optional(),
        tokenize: z
          .boolean()
          .optional()
          .describe(
            'import: also link values equal to exactly one theme-safe token (else library colour / typography), as tokens link-matching.',
          ),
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
      // `data-component` may name a library component
      const libraries = /data-(component|variant)/.test(args.markup)
        ? await libsOf(ctx, current)
        : [];

      if (mode === 'import') {
        const parentId = args.target && args.target !== 'page' ? args.target : undefined;
        const plan = await planMarkupImport({
          file: current,
          pageId: pageId as never,
          ...(parentId ? { parentId: parentId as never } : {}),
          ...(args.position ? { position: args.position } : {}),
          ...(args.name ? { name: args.name } : {}),
          ...(args.index !== undefined ? { index: args.index } : {}),
          ...(args.above ? { above: args.above as never } : {}),
          ...(args.below ? { below: args.below as never } : {}),
          markup: mediaForImport(args.markup, uploadedMedia(ids.fileId)),
          ...(penpot ? { penpot } : {}),
          ...(libraries.length ? { libraries } : {}),
          build: { fontCatalog: catalog },
        });
        // Where each root landed, read from the written file (after the layout pass).
        const created = (written: ReplicaFile | undefined) =>
          (written
            ? describeLanded(written, pageId as Uuid, plan.rootIds, parentId as Uuid | undefined)
            : plan.landed
          )
            .map((l) => `created ${l}`)
            .concat((plan.components ?? []).map((l) => `created ${l}`))
            .concat(plan.instances ? [instancesLine(plan.instances)] : []);
        let link: LinkReport | undefined;
        const write: WritePlan = args.tokenize
          ? composePlans(current, [
              () => plan,
              (cur) => {
                const p = planLinkMatching(
                  cur,
                  { pageId: pageId as Uuid, shapeIds: plan.rootIds },
                  { catalog },
                );
                link = p.link;
                return p;
              },
            ])
          : plan;
        // Without tokenize: one line on what it would have linked (dry link-matching).
        const hint = args.tokenize
          ? undefined
          : tokenizeHint(current, pageId as Uuid, plan, { catalog });
        return runWrite({
          tool: 'write_markup import',
          ctx,
          fileId: ids.fileId,
          pageId,
          base: current,
          plan: write,
          dryRun: args.dryRun,
          screenshot: args.screenshot,
          basedOn: args.basedOn,
          targetLine: targetLine(current, pageId, ids, parentId ? ` · into ${parentId}` : ''),
          extra: (written) => [
            ...created(written),
            ...(link ? [`tokenize: ${(link as LinkReport).summary}`] : []),
            ...(hint ? [hint] : []),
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
      // The markup is diffed against what it was read from (plus the patches
      // sent from it): edits made since by any other write — edit, tokens,
      // components, another markup, another session — then fail their
      // preconditions with old → new instead of being reverted.
      let base = current;
      if (header.rev !== undefined) {
        const snap = readSnapshot(ids.fileId, header.rev, header.read);
        if (snap) base = withUploads(structuredClone(snap));
        else if (header.rev !== current.revn)
          return fail(
            `write_markup: markup is stale: it was read at revn ${header.rev}, the file is at ${current.revn}, and that read is not kept by this server (another session, a restart, or too old). Planning it against the current file could revert changes made since, so nothing was written. Re-read with get_html({editable:true}) and redo the edits on the fresh markup.`,
          );
      }
      if (target !== 'page' && !base.data.pagesIndex[pageId as never]?.objects[target as never]) {
        return fail(
          `write_markup: target ${target} is not on page ${pageId}. Pass target (shape id or 'page') and pageId, or send the markup with its <!-- penpot … --> header.`,
        );
      }
      // Anything above the header (a title line, notes) is not markup.
      const cut = fromHeader(args.markup);
      if (/<[a-z]/i.test(cut.dropped)) {
        warnings.push(
          `ignored ${cut.dropped.length} chars before the <!-- penpot … --> header (elements go after it): "${cut.dropped.slice(0, 60)}"`,
        );
      }
      const plan = await planMarkupPatch({
        file: base,
        pageId: pageId as never,
        target: target as never,
        markup: cut.markup,
        prune: args.prune,
        ...(penpot ? { penpot } : {}),
        serialize: { ...EDITABLE_OPTIONS, pageId: pageId as never },
        fontCatalog: catalog,
        ...(libraries.length ? { libraries } : {}),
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
      const result = await runWrite({
        tool: 'write_markup patch',
        ctx,
        fileId: ids.fileId,
        pageId,
        base,
        plan,
        dryRun: args.dryRun,
        screenshot: args.screenshot,
        basedOn: args.basedOn,
        targetLine: targetLine(current, pageId, ids, ` · target ${target}`),
        warnings,
        ...(header.rev !== undefined && header.read
          ? { markup: { rev: header.rev, read: header.read } }
          : {}),
        extra: [
          ...(plan.instances ? [instancesLine(plan.instances)] : []),
          ...(plan.diff.some((d) => d.kind === 'created')
            ? [
                'new layers have ids now: re-read with get_html({editable:true}) before patching them.',
              ]
            : []),
        ],
      });
      // Layers changed since this markup was read (by any tool, this session
      // or another) are refused, never reverted: say how to go on.
      const first = result.content[0];
      if (result.isError && first?.type === 'text' && /failed preconditions/.test(first.text)) {
        first.text +=
          '\nnext: these layers changed since your markup was read (by another write in this session or by someone else). Re-read with get_html({editable:true}) and redo your edits on the fresh markup.';
      }
      return result;
    }),
  );
}
