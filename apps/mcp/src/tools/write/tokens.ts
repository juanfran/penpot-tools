import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  composePlans,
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
        'Ops in order: create-token update-token rename-token delete-token create-set rename-set update-set delete-set move-set rename-set-group delete-set-group create-theme update-theme delete-theme activate-theme deactivate-theme activate-set deactivate-set import-dtcg apply unapply link-matching. apply/unapply take ids or selector + token (+ attributes); applying writes the resolved value too. link-matching {ids?|selector?, kinds?, library?} links every hand-set value that equals exactly one theme-safe token (else a library colour / typography), lists ambiguous ones. Never replaces the whole library. Reference: penpot://write-guide#tokens.',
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
            ? planTokens(cur, r.ops as unknown as TokenOp[], { catalog, firstOpIndex })
            : r.kind === 'apply'
              ? planApplyToken(cur, ops as unknown as ApplyTokenOp[], { catalog, firstOpIndex })
              : planUnapplyToken(cur, ops as unknown as UnapplyTokenOp[], { firstOpIndex });
        if (multi) noops.push(...(p.noopOps ?? []));
        return p;
      });
      const plan = steps.length === 1 ? steps[0]!(file) : composePlans(file, steps);
      if (noops.length) plan.warnings.push(noopOpsWarning(noops, total));
      return runWrite({
        tool: 'tokens',
        ctx,
        fileId: ids.fileId,
        pageId,
        base: file,
        plan,
        dryRun: args.dryRun,
        screenshot: args.screenshot,
        targetLine: targetLine(file, pageId, ids),
        extra: () => [...reports, ...scopeLines(file, scoped)],
      });
    }),
  );
}

/** `link-matching: linked 23 values: {color.action} ×12, …` (`op #N` in a batch). */
export function linkLine(report: LinkReport, opIndex?: number): string {
  return `${opIndex !== undefined ? `op #${opIndex} ` : ''}link-matching: ${report.summary}`;
}
