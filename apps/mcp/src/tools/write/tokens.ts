import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  composePlans,
  fileLibraries,
  rememberTokenSource,
  noopOpsWarning,
  planApplyToken,
  planLinkMatching,
  planTokens,
  planUnapplyToken,
  runLabelled,
  type ApplyTokenOp,
  type LinkMatchingOp,
  type LinkReport,
  type NoopOp,
  type ReplicaFile,
  type TokenOp,
  type TokenWritePlan,
  type UnapplyTokenOp,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import { engine, fontCatalog } from '../../runtime.ts';
import { prewarmRenderer } from '../../shots.ts';
import { requireWriteToken } from '../../state.ts';
import { guard } from '../result.ts';
import { pageOf, resolveIds, targetLine } from '../target.ts';
import { runWrite } from './run.ts';
import { unlinkedSourceNote } from '../token-source-note.ts';
import { selectorMatches, scopeLines, type SelectorMatch } from './scope.ts';
import { assertOps, opNames } from './op-specs.ts';
import { opSchema, WRITE_ANNOTATIONS, writeCommon } from './schemas.ts';

const TOKEN_OPS = opNames('tokens');

type Op = { op: string } & Record<string, unknown>;

/** `ids` (id or list) → `shapeIds`, page defaulted. */
function targetOf(op: Op, pageId: Uuid): Record<string, unknown> {
  const { op: _kind, ids, ...rest } = op;
  void _kind;
  const shapeIds = ids === undefined ? rest['shapeIds'] : Array.isArray(ids) ? ids : [ids];
  return { pageId, ...rest, ...(shapeIds !== undefined ? { shapeIds } : {}) };
}

export function registerTokensTool(server: McpServer): void {
  server.registerTool(
    'tokens',
    {
      title: 'Design tokens',
      description:
        'Ops in order; never replaces the whole library. apply/unapply: ids or selector + token; link-matching binds hand-set values to tokens. Fields: penpot://ops/tokens; rules: penpot://guide/tokens.',
      inputSchema: {
        ops: z.array(opSchema(TOKEN_OPS)).min(1).max(200),
        ...writeCommon,
      },
      annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true, title: 'Tokens' },
    },
    guard('tokens', async (args) => {
      assertOps('tokens', args.ops);
      const ids = await resolveIds({ fileId: args.fileId, pageId: args.pageId });
      const token = await requireWriteToken(ids.fileId);
      const ctx = await engine(token);
      if (args.screenshot && !args.dryRun) prewarmRenderer(ctx);
      const file = await ctx.store.get(ids.fileId as never);
      const pageId = pageOf(file, ids.pageId) as Uuid;
      const catalog = await fontCatalog(ctx, file.teamId);
      const libs = await prepareSourceSwitch(ctx, file, args.ops as Op[]);
      // Consecutive library ops are planned together (they compose), apply /
      // unapply runs on the result of everything before them.
      // `first` = index of the run's first op in the call: messages say `op #N`
      // (0-based, like `$N` in edit) for the whole call, not per run.
      type Kind = 'lib' | 'apply' | 'unapply' | 'link';
      const runs: Array<{ kind: Kind; ops: Op[]; first: number }> = [];
      (args.ops as Op[]).forEach((op, i) => {
        const kind: Kind =
          op.op === 'apply'
            ? 'apply'
            : op.op === 'unapply'
              ? 'unapply'
              : op.op === 'link-matching'
                ? 'link'
                : 'lib';
        const last = runs[runs.length - 1];
        // link-matching reads the file as everything before it left it: one per run
        if (last && last.kind === kind && kind !== 'link') last.ops.push(op);
        else runs.push({ kind, ops: [op], first: i });
      });
      const reports: string[] = [];
      const scoped: SelectorMatch[] = [];
      const scopeOf = (cur: ReplicaFile, r: { ops: Op[]; first: number }) => {
        r.ops.forEach((o, k) => {
          if (o['selector'] !== undefined)
            scoped.push(
              selectorMatches(cur, r.first + k, (o['pageId'] as string) ?? pageId, o['selector']),
            );
        });
      };
      const total = (args.ops as Op[]).length;
      const multi = total > 1;
      const noops: NoopOp[] = [];
      const steps = runs.map((r) => (cur: ReplicaFile): WritePlan => {
        const firstOpIndex = multi ? r.first : undefined;
        if (r.kind !== 'lib') scopeOf(cur, r);
        if (r.kind === 'link') {
          const op = targetOf(r.ops[0]!, pageId) as unknown as LinkMatchingOp;
          const p = runLabelled(`op #${r.first} (link-matching)`, () =>
            planLinkMatching(cur, op, { catalog }),
          );
          reports.push(linkLine(p.link, firstOpIndex));
          if (multi && p.changes.length === 0)
            noops.push({ index: r.first, label: 'link-matching' });
          return p;
        }
        const ops = r.ops.map((o) => targetOf(o, pageId));
        const p: TokenWritePlan =
          r.kind === 'lib'
            ? planTokens(cur, r.ops as unknown as TokenOp[], {
                catalog,
                firstOpIndex,
                ...(libs ? { linkedLibraries: libs.linked, indirectLibraries: libs.indirect } : {}),
              })
            : r.kind === 'apply'
              ? planApplyToken(cur, ops as unknown as ApplyTokenOp[], { catalog, firstOpIndex })
              : planUnapplyToken(cur, ops as unknown as UnapplyTokenOp[], { firstOpIndex });
        if (multi) noops.push(...(p.noopOps ?? []));
        return p;
      });
      const plan = steps.length === 1 ? steps[0]!(file) : composePlans(file, steps);
      if (noops.length) plan.warnings.push(noopOpsWarning(noops, total));
      // still a source after these ops, and one Penpot can no longer read
      if (plan.changes.length && !(args.ops as Op[]).some((o) => o.op === 'set-source')) {
        const note = await unlinkedSourceNote(ctx, file);
        if (note) plan.warnings.push(note);
      }
      return runWrite({
        tool: 'tokens',
        ctx,
        fileId: ids.fileId,
        pageId,
        base: file,
        plan,
        dryRun: args.dryRun,
        screenshot: args.screenshot,
        basedOn: args.basedOn,
        targetLine: targetLine(file, pageId, ids),
        extra: () => [...reports, ...scopeLines(file, scoped)],
      });
    }),
  );
}

/**
 * For `set-source` ops: the libraries linked to the file (directly: the
 * ones Penpot's libraries dialog offers) and, for each library an op names,
 * its token library read now and made known to the replica, so the planner
 * can copy its status and re-resolve the layers. Undefined when no op
 * switches the source.
 */
async function prepareSourceSwitch(
  ctx: Awaited<ReturnType<typeof engine>>,
  file: ReplicaFile,
  ops: readonly Op[],
): Promise<
  | { linked: Array<{ id: Uuid; name: string }>; indirect: Array<{ id: Uuid; name: string }> }
  | undefined
> {
  const wanted = ops.filter((o) => o.op === 'set-source').map((o) => o['library']);
  if (!wanted.length) return undefined;
  const c = ctx.client;
  if (!c.getFileLibraries)
    throw new Error('set-source: this Penpot client cannot list file libraries');
  const all = await fileLibraries(c as Parameters<typeof fileLibraries>[0], file.id);
  const linked = all.filter((l) => !l.indirect).map((l) => ({ id: l.id, name: l.name }));
  const indirect = all.filter((l) => l.indirect).map((l) => ({ id: l.id, name: l.name }));
  for (const want of wanted) {
    if (typeof want !== 'string' || want === file.id) continue;
    const hits = linked.filter((l) => l.id === want || l.name === want);
    // unknown or ambiguous: the planner says so
    if (hits.length !== 1) continue;
    try {
      rememberTokenSource(file, await ctx.store.get(hits[0]!.id, { tokenSource: false }));
    } catch (err) {
      rememberTokenSource(file, {
        fileId: hits[0]!.id,
        name: hits[0]!.name,
        tokens: null,
        error: (err as Error).message,
      });
    }
  }
  return { linked, indirect };
}

/** `link-matching: linked 23 values: {color.action} ×12, …` (`op #N` in a batch). */
export function linkLine(report: LinkReport, opIndex?: number): string {
  return `${opIndex !== undefined ? `op #${opIndex} ` : ''}link-matching: ${report.summary}`;
}
