import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  fileLibraries,
  placeInLayout,
  planEdit,
  type DiffEntry,
  type EditOp,
  type EditPlan,
  type ReplicaFile,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import { engine, fontCatalog, type EngineContext } from '../../runtime.ts';
import { looksLikeUrl, parsePenpotUrl } from '../../penpot-url.ts';
import { rpcOf } from '../files.ts';
import { prewarmRenderer } from '../../shots.ts';
import { requireWriteToken } from '../../state.ts';
import { guard } from '../result.ts';
import { pageName, pageOf, resolveIds, targetLine } from '../target.ts';
import {
  BulkGuardError,
  expectError,
  removalCheck,
  removedLayers,
  withoutGuardFields,
} from './bulk-guard.ts';
import { runWrite } from './run.ts';
import { scopeLines } from './scope.ts';
import { assertOps, opNames } from './op-specs.ts';
import { opSchema, WRITE_ANNOTATIONS, writeCommon } from './schemas.ts';

const EDIT_OPS = opNames('edit');

/**
 * One line per op. `written`: the file as written (the preview on a dry
 * run): a duplicate's copies then say where they landed (`at x,y w×h`, and
 * their place among the items of a layout).
 */
function formatOpResults(plan: EditPlan, file: ReplicaFile, written?: ReplicaFile): string[] {
  const out: string[] = [];
  const page = (id: string) => `"${pageName(file, id)}" ${id}`;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const at = (id: string, pageId: string | undefined) => {
    if (!written) return '';
    const pages = pageId ? [pageId] : written.data.pages;
    for (const p of pages) {
      const o = (written.data.pagesIndex[p]?.objects as Record<string, Record<string, any>>)?.[id];
      const b = o?.['selrect'] as { x: number; y: number; width: number; height: number };
      if (b) {
        const place = placeInLayout(written, p as Uuid, id as Uuid);
        return ` at ${r2(b.x)},${r2(b.y)} ${r2(b.width)}×${r2(b.height)}${place ? `, ${place}` : ''}`;
      }
    }
    return '';
  };
  plan.results.forEach((r, i) => {
    const created =
      r.op === 'move-to-page'
        ? r.created.length
          ? ` → moved to page ${r.page ? page(r.page) : '?'} (same ids)`
          : ''
        : r.created.length
          ? ` → created ${r.created
              .map((id) => (r.op === 'duplicate' ? `${id}${at(id, r.page)}` : id))
              .join(', ')}${r.page ? ` on page ${page(r.page)}` : ''}`
          : '';
    const targets =
      r.targets.length > 6
        ? `${r.targets.length} shapes`
        : r.targets.length
          ? r.targets.join(', ')
          : 'nothing';
    out.push(`op #${i} ${r.op}: ${r.note ?? `${targets}${created}`}`);
  });
  return out;
}

/**
 * A move to another page shows in the engine's diff as every moved layer
 * deleted on one page and created on the other: one `↕` line per moved
 * root instead (`+N inside`).
 */
function foldPageMoves(plan: EditPlan): (diff: readonly DiffEntry[]) => DiffEntry[] {
  const roots = new Set(
    plan.results.flatMap((r) => (r.op === 'move-to-page' ? r.created : []) as string[]),
  );
  if (!roots.size) return (d) => [...d];
  return (diff) => {
    const created = new Map<string, DiffEntry>();
    for (const d of diff) if (d.kind === 'created') created.set(`${d.id}`, d);
    const moved = new Set(
      diff
        .filter((d) => d.kind === 'deleted' && created.get(d.id)?.pageId !== d.pageId)
        .map((d) => d.id as string),
    );
    const inside = new Map<string, number>();
    const out: DiffEntry[] = [];
    for (const d of diff) {
      if (!moved.has(d.id)) {
        out.push(d);
        continue;
      }
      if (d.kind !== 'created') continue;
      if (roots.has(d.id)) out.push({ ...d, kind: 'moved' });
      else {
        const root = [...roots].find((r) =>
          d.path.startsWith(`${created.get(r)?.path ?? '\0'} / `),
        );
        if (root) inside.set(root, (inside.get(root) ?? 0) + 1);
      }
    }
    return out.map((d) =>
      d.kind === 'moved' && inside.get(d.id)
        ? ({ ...d, inside: inside.get(d.id) } as DiffEntry)
        : d,
    );
  };
}

/** A `copy-to-file` op's file (id or Penpot link) and its page, if the link names one. */
function copyTargetIds(op: Record<string, unknown>): { fileId: string; pageId?: string } {
  const f = op['file'];
  if (typeof f !== 'string' || !f.trim())
    throw new Error('copy-to-file needs file (a file id or link)');
  if (!looksLikeUrl(f)) return { fileId: String(f).trim() };
  const u = parsePenpotUrl(f);
  return { fileId: u.fileId, ...(u.pageId ? { pageId: u.pageId } : {}) };
}

/**
 * Clone the source file's media objects the copy uses into the target file
 * (`clone-file-media-object`: same stored image, a row of the target's):
 * placeholder id → the clone's id.
 */
async function cloneMedia(
  ctx: EngineContext,
  targetFileId: string,
  media: Readonly<Record<string, string>>,
): Promise<Record<string, string>> {
  const call = rpcOf(ctx);
  const out: Record<string, string> = {};
  for (const [placeholder, id] of Object.entries(media)) {
    const m = await call<{ id: string }>('clone-file-media-object', {
      id,
      fileId: targetFileId,
      isLocal: true,
    });
    out[placeholder] = m.id;
  }
  return out;
}

export function registerEditTool(server: McpServer): void {
  server.registerTool(
    'edit',
    {
      title: 'Batch layer edits',
      description:
        'Ops in order on a page (replace-*: allPages for the whole file), by ids (or "$N" = shapes op N made) or a selector (as find): {op:"set", selector:{name:"Buy"}, props:{text:"Buy now"}}. Examples: penpot://write-guide; fields: penpot://ops/edit.',
      inputSchema: {
        ops: z.array(opSchema(EDIT_OPS)).min(1).max(200),
        atomic: z
          .boolean()
          .optional()
          .describe('false: write the ops on layers nobody changed meanwhile, skip the rest.'),
        ...writeCommon,
      },
      annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true, title: 'Edit layers' },
    },
    guard('edit', async (args) => {
      assertOps('edit', args.ops);
      const ids = await resolveIds({ fileId: args.fileId, pageId: args.pageId });
      const token = await requireWriteToken(ids.fileId);
      const ctx = await engine(token);
      if (args.screenshot && !args.dryRun) prewarmRenderer(ctx);
      const file = await ctx.store.get(ids.fileId as never);
      const pageId = pageOf(file, ids.pageId);
      const ops = args.ops as Array<Record<string, unknown> & { op: string }>;
      const toFile = ops.find((o) => o.op === 'copy-to-file');
      if (toFile)
        return copyToFile(
          ctx,
          file,
          pageId,
          ops,
          toFile,
          args,
          `file "${file.name}" ${file.id} · page "${pageName(file, pageId)}"`,
        );
      // a font set by name can be one of the team's uploaded fonts
      const catalog = /font/i.test(JSON.stringify(ops))
        ? await fontCatalog(ctx, file.teamId)
        : undefined;
      const plan = planEdit(
        file,
        {
          pageId: pageId as never,
          ops: ops.map(withoutGuardFields) as unknown as EditOp[],
          ...(args.atomic !== undefined ? { atomic: args.atomic } : {}),
        },
        catalog ? { fontCatalog: catalog } : {},
      );
      // expect / confirm (bulk safety): all or nothing, whatever `atomic` says
      const objects = (file.data.pagesIndex[pageId as never]?.objects ?? {}) as unknown as Record<
        string,
        Record<string, unknown> | undefined
      >;
      const guardErrors = ops.flatMap(
        (op, i) =>
          expectError(i, op, plan.results[i]?.targets ?? [], plan.results[i]?.followed) ?? [],
      );
      // what the whole plan removes, however (a group then a delete of it…)
      // layers a move-to-page takes along are not removed
      const landed = new Set(
        plan.diff
          .filter((d) => d.kind === 'created' && d.pageId && d.pageId !== pageId)
          .map((d) => d.id as string),
      );
      const removal = removalCheck(
        removedLayers(plan.diff, objects, pageId).filter((id) => !landed.has(id)),
        ops,
        args.dryRun,
      );
      if (removal.error) guardErrors.push(removal.error);
      if (removal.warning) plan.warnings.push(removal.warning);
      if (guardErrors.length) throw new BulkGuardError(guardErrors);
      // where the result is: the page a move / copy landed layers on, or the
      // first one a replace on every page changed when this one had nothing
      const replaced = plan.results.flatMap((r) => r.pages ?? []);
      const elsewhere =
        replaced.length && plan.diff.every((d) => d.pageId !== pageId) ? replaced[0] : undefined;
      return runWrite({
        tool: 'edit',
        ctx,
        fileId: ids.fileId,
        pageId: plan.landedOn ?? elsewhere ?? pageId,
        // the session stays on the source page (Penpot's editor does too)
        session: { fileId: ids.fileId, pageId },
        base: file,
        diffFold: foldPageMoves(plan),
        plan,
        dryRun: args.dryRun,
        screenshot: args.screenshot,
        basedOn: args.basedOn,
        atomic: args.atomic,
        targetLine: targetLine(file, pageId, ids),
        extra: (written) => [
          ...formatOpResults(plan, file, written),
          ...(plan.landedOn && plan.landedOn !== pageId
            ? [
                `calls without pageId stay on page "${pageName(file, pageId)}" ${pageId}; pass pageId:"${plan.landedOn}" to work on the layers on page "${pageName(file, plan.landedOn) || plan.landedOn}"`,
              ]
            : []),
          ...scopeLines(
            file,
            // a replace on every page says where in its own line
            (args.ops as Array<{ selector?: unknown; allPages?: unknown }>).flatMap((op, i) =>
              op.selector !== undefined && op.allPages !== true
                ? [{ index: i, pageId, ids: plan.results[i]?.targets ?? [] }]
                : [],
            ),
          ),
        ],
      });
    }),
  );
}

/**
 * `copy-to-file`: the layers read on this file's page, written into another
 * file (one write of that file; its media cloned just before sending).
 */
async function copyToFile(
  ctx: EngineContext,
  source: Awaited<ReturnType<EngineContext['store']['get']>>,
  pageId: string,
  ops: Array<Record<string, unknown> & { op: string }>,
  op: Record<string, unknown>,
  args: { dryRun?: boolean; screenshot?: boolean; atomic?: boolean },
  /** `file "…" · page "…"` the layers come from. */
  sourceLine: string,
) {
  if (ops.length > 1)
    throw new Error(
      'edit: copy-to-file goes alone in its call (it writes another file); send the other ops in their own call',
    );
  const t = copyTargetIds(op);
  const token = await requireWriteToken(t.fileId);
  const tctx = await engine(token);
  const target = await tctx.store.get(t.fileId as never);
  const libraries = (await fileLibraries(tctx.client, t.fileId as Uuid)).map((l) => l.id as string);
  const sameTeam = !!source.teamId && source.teamId === target.teamId;
  const catalog = sameTeam ? undefined : await fontCatalog(tctx, target.teamId);
  const planOp = withoutGuardFields(op);
  if (t.pageId && planOp['page'] === undefined) planOp['page'] = t.pageId;
  planOp['file'] = t.fileId;
  const plan = planEdit(
    source,
    { pageId: pageId as never, ops: [planOp] as unknown as EditOp[] },
    { copyTarget: { file: target, libraries, ...(catalog ? { fontCatalog: catalog } : {}) } },
  );
  const expectErr = expectError(0, op as never, plan.results[0]?.targets ?? []);
  if (expectErr) throw new BulkGuardError([expectErr]);
  const dest = plan.target!;
  const media = dest.media;
  return runWrite({
    tool: 'edit',
    ctx: tctx,
    fileId: dest.fileId,
    pageId: dest.pageId,
    session: { fileId: source.id, pageId },
    base: target,
    plan,
    dryRun: args.dryRun,
    screenshot: args.screenshot,
    atomic: args.atomic,
    targetLine: targetLine(target, dest.pageId, { from: 'args' }, ` · copied from ${sourceLine}`),
    ...(Object.keys(media).length
      ? { beforeSend: () => cloneMedia(tctx, dest.fileId, media) }
      : {}),
    extra: [
      ...formatOpResults(plan, target),
      `copied into file "${target.name}" ${target.id}, page ${dest.pageId}: calls without fileId stay on file ${source.id}; pass fileId:"${target.id}" (and pageId) to work on the copy. undo({writeId}) alone finds the file it was written to.`,
    ],
  });
}
