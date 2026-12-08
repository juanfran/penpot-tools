import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { planEdit, type EditOp, type EditPlan } from '@penpot-tools/penpot-edit';
import { engine } from '../../runtime.ts';
import { prewarmRenderer } from '../../shots.ts';
import { requireWriteToken } from '../../state.ts';
import { guard } from '../result.ts';
import { pageOf, resolveIds, targetLine } from '../target.ts';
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
        'Ops in order on one page, each on ids (id, list, "$N" = shapes op N made) or a selector (as find). Fields: penpot://ops/edit; semantics: penpot://guide/edit.',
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
      const plan = planEdit(file, {
        pageId: pageId as never,
        ops: ops.map(withoutGuardFields) as unknown as EditOp[],
        ...(args.atomic !== undefined ? { atomic: args.atomic } : {}),
      });
      // expect / confirm (bulk safety): all or nothing, whatever `atomic` says
      const objects = (file.data.pagesIndex[pageId as never]?.objects ?? {}) as unknown as Record<
        string,
        Record<string, unknown> | undefined
      >;
      const guardErrors = ops.flatMap(
        (op, i) => expectError(i, op, plan.results[i]?.targets ?? []) ?? [],
      );
      // what the whole plan removes, however (a group then a delete of it…)
      const removal = removalCheck(removedLayers(plan.diff, objects, pageId), ops, args.dryRun);
      if (removal.error) guardErrors.push(removal.error);
      if (removal.warning) plan.warnings.push(removal.warning);
      if (guardErrors.length) throw new BulkGuardError(guardErrors);
      return runWrite({
        tool: 'edit',
        ctx,
        fileId: ids.fileId,
        pageId,
        base: file,
        plan,
        dryRun: args.dryRun,
        screenshot: args.screenshot,
        basedOn: args.basedOn,
        atomic: args.atomic,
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
