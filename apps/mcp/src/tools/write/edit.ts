import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { planEdit, type EditOp, type EditPlan } from '@penpot-tools/penpot-edit';
import { engine } from '../../runtime.ts';
import { prewarmRenderer } from '../../shots.ts';
import { requireWriteToken } from '../../state.ts';
import { guard } from '../result.ts';
import { pageOf, resolveIds, targetLine } from '../target.ts';
import { runWrite } from './run.ts';
import { scopeLines } from './scope.ts';
import { assertOps, opNames } from './op-specs.ts';
import { opSchema, WRITE_ANNOTATIONS, writeCommon } from './schemas.ts';

const EDIT_OPS = opNames('edit');

export function formatOpResults(plan: EditPlan): string[] {
  const out: string[] = [];
  plan.results.forEach((r, i) => {
    const created = r.created.length ? ` → created ${r.created.join(', ')}` : '';
    const targets =
      r.targets.length > 6
        ? `${r.targets.length} shapes`
        : r.targets.length
          ? r.targets.join(', ')
          : 'nothing';
    out.push(`op #${i} ${r.op}: ${targets}${created}`);
  });
  return out;
}

export function registerEditTool(server: McpServer): void {
  server.registerTool(
    'edit',
    {
      title: 'Batch layer edits',
      description:
        'Ops in order on one page: move resize rotate reparent reorder delete duplicate rename hide show lock unlock group ungroup wrap-in-board set remeasure. Each takes ids (id, list, "$N" = shapes op N made) or selector (as find). Reference: penpot://write-guide#edit.',
      inputSchema: {
        ops: z.array(opSchema(EDIT_OPS)).min(1).max(200),
        atomic: z
          .boolean()
          .optional()
          .describe(
            'All or nothing if a shape changed meanwhile. Default: true when the tree changes.',
          ),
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
      const plan = planEdit(file, {
        pageId: pageId as never,
        ops: args.ops as unknown as EditOp[],
        ...(args.atomic !== undefined ? { atomic: args.atomic } : {}),
      });
      return runWrite({
        tool: 'edit',
        ctx,
        fileId: ids.fileId,
        pageId,
        base: file,
        plan,
        dryRun: args.dryRun,
        screenshot: args.screenshot,
        targetLine: targetLine(file, pageId, ids),
        extra: [
          ...formatOpResults(plan),
          ...scopeLines(
            file,
            (args.ops as Array<{ selector?: unknown }>).flatMap((op, i) =>
              op.selector !== undefined
                ? [{ index: i, pageId, ids: plan.results[i]?.targets ?? [] }]
                : [],
            ),
          ),
        ],
      });
    }),
  );
}
