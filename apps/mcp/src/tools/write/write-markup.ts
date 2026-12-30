import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  describeLanded,
  importViewportWidth,
  parseHtml,
  PATCH_VIEWPORT_WIDTH,
  planMarkupImport,
  planMarkupPatch,
  tokenizeHint,
  type InstanceReport,
  type MElement,
} from '@penpot-tools/markup';
import {
  composePlans,
  gridCellProblem,
  planLinkMatching,
  type GridCellPlace,
  type LinkReport,
  type ReplicaFile,
  type Uuid,
  type WritePlan,
  shareFile,
  writeRenderer,
} from '@penpot-tools/penpot-edit';
import {
  engine,
  fontCatalog,
  markupTextOptions,
  readSnapshot,
  rememberUpload,
  uploadedMedia,
} from '../../runtime.ts';
import { prewarmRenderer } from '../../shots.ts';
import { requireWriteToken } from '../../state.ts';
import {
  EDITABLE_OPTIONS,
  fromHeader,
  looksEditable,
  keepRootPlace,
  mediaForImport,
  parseMarkupHeader,
} from '../markup-header.ts';
import { fail, guard } from '../result.ts';
import { noteCallTarget, takeCallNotices } from '../../call-notices.ts';
import { intentNow } from '../../session.ts';
import {
  pageForShapes,
  pageOf,
  resolveIds,
  targetLine,
  viewerNow,
  type Target,
} from '../target.ts';
import { libsOf } from './components.ts';
import { BulkGuardError, removalCheck, removedLayers } from './bulk-guard.ts';
import {
  CANNOT_UPLOAD,
  unusedUploads,
  unusedUploadsTail,
  uploadMarkupImages,
  type UploadedImage,
} from './markup-images.ts';
import { unstyledUtilityClasses } from './utility-classes.ts';
import { runWrite } from './run.ts';
import { WRITE_ANNOTATIONS, writeCommon } from './schemas.ts';

const ROOT = '00000000-0000-0000-0000-000000000000';

/** `cell` of an import into a grid: 1-based row / column (+ spans), or an area name. */
function gridCell(c: Record<string, number | string>): GridCellPlace {
  // the same strict check as edit's cell (penpot-edit)
  const problem = gridCellProblem(c);
  if (problem) throw new Error(problem);
  return c as GridCellPlace;
}

/** Per file: image bytes (sha-256) already uploaded by write_markup in this process. */
const uploadedByHash = new Map<string, Map<string, UploadedImage>>();

/** Uploaded media → `file.data.media`, so patch markup can reference it right away. */
function withUploads(file: ReplicaFile): ReplicaFile {
  const ups = uploadedMedia(file.id);
  if (!ups.size) return file;
  const media = ((file.data as { media?: Record<string, unknown> }).media ??= {});
  for (const m of ups.values()) media[m.id] ??= { ...m };
  return file;
}

type MediaRef = { width?: unknown; height?: unknown; mtype?: unknown };

/**
 * Every image the file holds or draws: its media library (session uploads
 * included, `withUploads`) and the images its layers use on any page (an
 * image layer's `metadata`, image fills and strokes), which `data.media`
 * does not list.
 */
export function mediaOfFile(file: ReplicaFile): Record<string, MediaRef> {
  const out: Record<string, MediaRef> = {};
  const add = (m: unknown) => {
    const r = m as (MediaRef & { id?: unknown }) | undefined;
    if (r && typeof r.id === 'string' && !out[r.id]) out[r.id] = r;
  };
  for (const m of Object.values((file.data as { media?: Record<string, unknown> }).media ?? {}))
    add(m);
  for (const page of Object.values(file.data.pagesIndex ?? {}))
    for (const o of Object.values((page as { objects?: Record<string, unknown> }).objects ?? {})) {
      const s = o as {
        metadata?: unknown;
        fills?: Array<{ fillImage?: unknown }>;
        strokes?: Array<{ strokeImage?: unknown }>;
      };
      add(s.metadata);
      for (const f of s.fills ?? []) add(f?.fillImage);
      for (const st of s.strokes ?? []) add(st?.strokeImage);
    }
  return out;
}

/**
 * The layer a header-less patch describes: the data-id of the markup's one
 * root element, when it is a layer of the file (any page). Undefined for
 * several roots, a new root or an unknown id.
 */
export function existingRoot(file: ReplicaFile, markup: string): string | undefined {
  const roots = parseHtml(markup).nodes.filter((n): n is MElement => n.type === 'element');
  const id = roots.length === 1 ? roots[0]!.attrs.get('data-id') : undefined;
  if (!id || id === ROOT) return undefined;
  const on = (p: string) => !!file.data.pagesIndex[p as never]?.objects[id as never];
  return (file.data.pages as string[]).some(on) ? id : undefined;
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
        'patch = get_html({editable:true}) markup sent back with your edits (data-id = existing layer, none = new). import = plain HTML → new layers (the default without data-id). data-component="Name" (+data-variant) = a copy, data-name children override its layers; data-main / data-variants declare components / variant sets. Rules: penpot://write-guide.',
      inputSchema: {
        markup: z.string().min(1),
        mode: z.enum(['patch', 'import']).optional(),
        target: z
          .string()
          .optional()
          .describe(
            "patch: shape id or 'page' (default: the markup header). import: board to add into (default: page).",
          ),
        prune: z
          .boolean()
          .optional()
          .describe('patch: delete target layers missing from the markup.'),
        confirm: z.boolean().optional(),
        position: z
          .object({ x: z.number(), y: z.number() })
          .optional()
          .describe(
            'import: page top-left of the first new board (default: free spot right of the content).',
          ),
        name: z
          .string()
          .optional()
          .describe('import: name of the new board (one top-level element).'),
        index: z
          .number()
          .int()
          .optional()
          .describe(
            'import: slot in target, or above/below a sibling id (flex: visual order, 0 first, -1 last).',
          ),
        above: z.string().optional(),
        below: z.string().optional(),
        cell: z
          .record(z.string(), z.union([z.number(), z.string()]))
          .optional()
          .describe('import into a grid: {row, column, rowSpan?, columnSpan?} | {area}'),
        tokenize: z
          .boolean()
          .optional()
          .describe(
            'import: link values equal to exactly one theme-safe token (else library colour / typography).',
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
        const { selection } = await viewerNow();
        const pid = args.pageId ?? header.pageId;
        noteCallTarget({
          at: intentNow(),
          fileId: header.fileId,
          from: 'markup',
          ...(selection ? { selection } : {}),
        });
        ids = {
          fileId: header.fileId,
          ...(pid ? { pageId: pid } : {}),
          selection,
          from: 'markup',
        };
      } else {
        ids = await resolveIds({ fileId: args.fileId, pageId: args.pageId });
      }
      const token = await requireWriteToken(ids.fileId);
      const ctx = await engine(token);
      if (args.screenshot && !args.dryRun) prewarmRenderer(ctx);
      const markupSrc = args.markup;
      const current = withUploads(await ctx.store.get(ids.fileId as never));
      // data: / file / http(s) images: read and rewritten to penpot-media:<id>
      // with made-up ids (sized from their header); the write is planned and
      // checked with them, and only once every check passed are they
      // uploaded and the real ids swapped in (runWrite `beforeSend`). A
      // refused call, an error or a dry run uploads nothing.
      const injected: Array<[Record<string, unknown>, string]> = [];
      const uploadImages = async (markup: string, into: ReplicaFile[], viewport: number) => {
        let known = uploadedByHash.get(ids.fileId);
        if (!known) uploadedByHash.set(ids.fileId, (known = new Map()));
        const upload = ctx.client.uploadMedia;
        const images = await uploadMarkupImages(markup, {
          known,
          viewport,
          // uploaded only by `commit`, once the write passed every check
          ...(args.dryRun || !upload
            ? {}
            : {
                upload: async (bytes: Uint8Array, name: string, type: string) => {
                  const m = await upload.call(ctx.client, ids.fileId as Uuid, bytes, name, type);
                  const info = {
                    id: m.id,
                    name: m.name,
                    width: m.width,
                    height: m.height,
                    mtype: m.mtype,
                  };
                  rememberUpload(ids.fileId, info);
                  return info;
                },
              }),
        });
        // images to upload and no way to: refused, never written with made-up ids
        if (!args.dryRun && !upload && Object.keys(images.media).length)
          throw new Error(CANNOT_UPLOAD);
        for (const file of into) {
          for (const m of Object.values(images.media)) {
            const media = ((file.data as { media?: Record<string, unknown> }).media ??= {});
            if (media[m.id]) continue;
            media[m.id] = { ...m };
            injected.push([media, m.id]);
          }
        }
        let line: string | undefined;
        let sent: string[] = [];
        return {
          ...images,
          /** Once planned: only the images its layers use are uploaded (and counted). */
          usedBy: (changes: readonly unknown[]) => {
            const json = JSON.stringify(changes);
            images.only(new Set(Object.keys(images.media).filter((id) => json.includes(id))));
          },
          /** The summary line: dry run, or once uploaded. */
          lines: () => {
            const l = args.dryRun ? images.dryRunSummary() : line;
            return l ? [l] : [];
          },
          beforeSend: images.commit
            ? async () => {
                const done = await images.commit!();
                line = done.summary;
                sent = Object.values(done.ids);
                return done.ids;
              }
            : undefined,
          /** A write refused or failed after its images went up: say they are unused. */
          leftover: async <
            R extends { isError?: boolean; content: Array<{ type: string; text?: string }> },
          >(
            call: Promise<R>,
          ): Promise<R> => {
            const note = () =>
              `the ${unusedUploads(sent.length, 'uploaded for this write', `(media ${sent.join(', ')})`)}: ${unusedUploadsTail(sent.length)}.`;
            let result: R;
            try {
              result = await call;
            } catch (err) {
              if (sent.length && err instanceof Error) err.message += `\n${note()}`;
              throw err;
            }
            const first = result.content[0];
            if (result.isError && sent.length && first?.type === 'text')
              first.text += `\n${note()}`;
            return result;
          },
        };
      };
      // the made-up media entries leave the replica whatever the outcome
      const dropInjected = () => {
        for (const [media, id] of injected.splice(0)) delete media[id];
      };
      // A patch without its header line: the target is the one root
      // element's data-id (never the whole page, whose top-level layers
      // would be placed where that markup does not say).
      const headerless = mode === 'patch' && !header.target;
      const inferred = headerless && !args.target ? existingRoot(current, markupSrc) : undefined;
      const pageId =
        inferred && !args.pageId
          ? pageForShapes(current, undefined, [inferred], ids.pageId).pageId
          : pageOf(current, ids.pageId);
      const catalog = await fontCatalog(ctx, current.teamId);
      const penpot = await markupTextOptions(ctx, current.teamId);
      // gradients are stored for the renderer the user's editor runs
      const renderer =
        penpot?.renderer ?? (await writeRenderer(ctx.client, current.teamId as Uuid | undefined));
      const warnings: string[] = [];
      const unstyled = unstyledUtilityClasses(markupSrc);
      if (unstyled) warnings.push(unstyled);
      // `data-component` may name a library component
      const libraries = /data-(component|variant)/.test(markupSrc)
        ? await libsOf(ctx, current)
        : [];

      if (mode === 'import') {
        const parentId = args.target && args.target !== 'page' ? args.target : undefined;
        const unknown = mediaForImport(markupSrc, mediaOfFile(current)).unknown;
        if (unknown.length)
          return fail(
            `write_markup: penpot-media:${unknown.join(', penpot-media:')} is not an image of this file (upload_media returns the ids; list_assets lists the file's). Nothing was written.`,
          );
        const cell = args.cell ? gridCell(args.cell) : undefined;
        if (parentId && !current.data.pagesIndex[pageId as never]?.objects[parentId as never])
          return fail(
            `write_markup: target ${parentId} is not on page ${pageId}. Nothing was written.`,
          );
        const images = await uploadImages(
          markupSrc,
          [current],
          importViewportWidth(
            markupSrc,
            parentId === undefined
              ? undefined
              : Number(current.data.pagesIndex[pageId as never]?.objects[parentId as never]?.width),
          ),
        );
        try {
          const fileMedia = mediaOfFile(current);
          const media = mediaForImport(images.markup, fileMedia);
          const plan = await planMarkupImport({
            file: current,
            pageId: pageId as never,
            ...(parentId ? { parentId: parentId as never } : {}),
            ...(args.position ? { position: args.position } : {}),
            ...(args.name ? { name: args.name } : {}),
            ...(args.index !== undefined ? { index: args.index } : {}),
            ...(args.above ? { above: args.above as never } : {}),
            ...(args.below ? { below: args.below as never } : {}),
            ...(cell ? { cell } : {}),
            markup: media.markup,
            ...(penpot ? { penpot } : {}),
            ...(libraries.length ? { libraries } : {}),
            build: {
              renderer,
              fontCatalog: catalog,
              media: Object.fromEntries(
                Object.entries(fileMedia).map(([id, m]) => [
                  id,
                  { width: Number(m.width), height: Number(m.height), mtype: String(m.mtype) },
                ]),
              ),
            },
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
          images.usedBy(plan.changes);
          return await images.leftover(
            runWrite({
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
              warnings: [...images.failures, ...warnings],
              ...(images.beforeSend ? { beforeSend: images.beforeSend } : {}),
              extra: (written) => [
                ...images.lines(),
                ...created(written),
                ...(link ? [`tokenize: ${(link as LinkReport).summary}`] : []),
                ...(hint ? [hint] : []),
                'next: get_html({shapeId, editable:true}) to read it back for patch edits.',
              ],
            }),
          );
        } finally {
          dropInjected();
        }
      }

      // patch -----------------------------------------------------------------
      let target = args.target ?? header.target ?? inferred;
      // the viewer's layer only when the call is on the viewer's file and page (ids.shapeId)
      if (!target) target = ids.shapeId ?? 'page';
      if (target === ROOT) target = 'page';
      if (headerless) {
        const name = (current.data.pagesIndex[pageId as never]?.objects as never)?.[target]?.[
          'name'
        ];
        const dropped = /Editable markup of/.test(markupSrc)
          ? ' (get_html puts it right above "Editable markup of…": send its text back whole)'
          : '';
        const how =
          target === 'page'
            ? 'target: the page (top-level layers keep their place unless the markup positions them)'
            : `target: ${target === inferred ? "the root element's data-id" : args.target ? 'as passed' : 'the viewer selection'}, "${name ?? target}"`;
        warnings.push(
          `no <!-- penpot … --> header line${dropped}. ${how}. Without it, changes others made since your read are not checked and may be reverted.`,
        );
      }
      // The markup is diffed against what it was read from (plus the patches
      // sent from it): edits made since by any other write — edit, tokens,
      // components, another markup, another session — then fail their
      // preconditions with old → new instead of being reverted.
      let base = current;
      if (header.rev !== undefined) {
        const snap = readSnapshot(ids.fileId, header.rev, header.read);
        if (snap) base = withUploads(shareFile(snap));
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
      const cut = fromHeader(markupSrc);
      if (/<[a-z]/i.test(cut.dropped)) {
        warnings.push(
          `ignored ${cut.dropped.length} chars before the <!-- penpot … --> header (elements go after it): "${cut.dropped.slice(0, 60)}"`,
        );
      }
      // A root found by its data-id keeps its place: its page / parent
      // placement would read as an offset in target mode.
      let markup = cut.markup;
      if (inferred && target === inferred) {
        const kept = keepRootPlace(markup);
        markup = kept.markup;
        if (kept.dropped.length)
          warnings.push(
            `the root's placement (${kept.dropped.join('; ')}) was not applied: without the header it cannot tell page from parent coordinates, so "${
              (current.data.pagesIndex[pageId as never]?.objects as never)?.[target]?.['name'] ??
              target
            }" stays where it is (move it with edit move).`,
          );
      }
      const images = await uploadImages(
        markup,
        base === current ? [base] : [base, current],
        PATCH_VIEWPORT_WIDTH,
      );
      try {
        const plan = await planMarkupPatch({
          file: base,
          pageId: pageId as never,
          target: target as never,
          markup: images.markup,
          prune: args.prune,
          ...(penpot ? { penpot } : {}),
          serialize: { ...EDITABLE_OPTIONS, renderer, pageId: pageId as never },
          fontCatalog: catalog,
          ...(libraries.length ? { libraries } : {}),
          // `base` may be the (advanced) snapshot of an older read: refusals then say it is stale
          currentRevn: current.revn,
        });
        // bulk safety (bulk-guard.ts): over 50 layers removed needs confirm
        const removal = removalCheck(
          removedLayers(plan.diff, base.data.pagesIndex[pageId as never]?.objects as never, pageId),
          [{ op: 'prune', confirm: args.confirm }],
          args.dryRun,
          '(write_markup confirm)',
        );
        if (removal.error) throw new BulkGuardError([removal.error]);
        if (removal.warning) warnings.push(removal.warning);
        if (plan.changes.length === 0) {
          return {
            content: [
              {
                type: 'text',
                text: [
                  `write_markup patch: nothing to write (markup equals the file) · revn ${current.revn}`,
                  targetLine(current, pageId, ids, ` · target ${target}`),
                  ...(() => {
                    const all = [
                      ...new Set([
                        ...images.failures,
                        ...warnings,
                        ...plan.warnings,
                        ...takeCallNotices(),
                      ]),
                    ];
                    return all.length
                      ? [`warnings (${all.length}):`, ...all.map((w) => `- ${w}`)]
                      : [];
                  })(),
                ].join('\n'),
              },
            ],
          };
        }
        images.usedBy(plan.changes);
        const result = await images.leftover(
          runWrite({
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
            warnings: [...images.failures, ...warnings],
            ...(header.rev !== undefined && header.read
              ? { markup: { rev: header.rev, read: header.read } }
              : {}),
            ...(images.beforeSend ? { beforeSend: images.beforeSend } : {}),
            extra: (_written, status) => [
              ...images.lines(),
              ...(plan.instances ? [instancesLine(plan.instances)] : []),
              ...(status === 'written' && plan.diff.some((d) => d.kind === 'created')
                ? [
                    'new layers have ids now: re-read with get_html({editable:true}) before patching them.',
                  ]
                : []),
            ],
          }),
        );
        // Layers changed since this markup was read (by any tool, this session
        // or another) are refused, never reverted: say how to go on.
        const first = result.content[0];
        if (result.isError && first?.type === 'text' && /failed preconditions/.test(first.text)) {
          first.text +=
            '\nnext: these layers changed since your markup was read (by another write in this session or by someone else). Re-read with get_html({editable:true}) and redo your edits on the fresh markup.';
        }
        return result;
      } finally {
        dropInjected();
      }
    }),
  );
}
