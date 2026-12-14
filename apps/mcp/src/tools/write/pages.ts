import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { planPages, type PageOp, type Uuid } from '@penpot-tools/penpot-edit';
import { engine } from '../../runtime.ts';
import { requireWriteToken } from '../../state.ts';
import { fail, guard } from '../result.ts';
import { resolveIds, targetLine } from '../target.ts';
import { FILE_OPS, runFileOp } from './file-ops.ts';
import { runWrite } from './run.ts';
import { assertOps, opNames } from './op-specs.ts';
import { opSchema, WRITE_ANNOTATIONS, writeCommon } from './schemas.ts';

const PAGE_OPS = opNames('pages');

export function registerPagesTool(server: McpServer): void {
  server.registerTool(
    'pages',
    {
      title: 'Pages and files',
      description:
        'Page ops (also ruler guides, plugin data) in order; pageId "$N" = the page of op N. A duplicate keeps layer ids: pass pageId with them. File / version / project / team ops go alone, outside undo. Fields: penpot://ops/pages.',
      inputSchema: {
        ops: z.array(opSchema(PAGE_OPS)).min(1).max(50),
        fileId: writeCommon.fileId,
        dryRun: writeCommon.dryRun,
        basedOn: writeCommon.basedOn,
      },
      annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true, title: 'Pages' },
    },
    guard('pages', async (args) => {
      assertOps('pages', args.ops);
      const ops = args.ops as Array<{ op: string } & Record<string, unknown>>;
      const fileOps = ops.filter((o) => FILE_OPS.has(o.op));
      if (fileOps.length) {
        if (ops.length > 1)
          return fail(
            `pages: ${fileOps[0]!.op} must be the only op of the call (file ops go alone).`,
          );
        return runFileOp(fileOps[0]!, args.fileId, args.dryRun);
      }
      const ids = await resolveIds({ fileId: args.fileId });
      const token = await requireWriteToken(ids.fileId);
      const ctx = await engine(token);
      const file = await ctx.store.get(ids.fileId as never);
      for (const o of ops) {
        if ((o.op === 'delete' || o.op === 'move' || o.op === 'duplicate') && !o['pageId'])
          return fail(`pages: ${o.op} needs an explicit pageId.`);
        const pageScoped =
          o.op === 'rename' ||
          o.op === 'set-background' ||
          o.op === 'add-guide' ||
          o.op === 'update-guide' ||
          o.op === 'remove-guide' ||
          (o.op === 'set-plugin-data' && o['scope'] !== 'file');
        if (!o['pageId'] && pageScoped) o['pageId'] = ids.pageId ?? file.data.pages[0];
      }
      const plan = planPages(file, ops as unknown as PageOp[]);
      const pageId = (plan.pages.find((p) => file.data.pagesIndex[p as Uuid]) ??
        ids.pageId ??
        file.data.pages[0]) as string;
      return runWrite({
        tool: 'pages',
        ctx,
        fileId: ids.fileId,
        pageId,
        base: file,
        plan,
        dryRun: args.dryRun,
        basedOn: args.basedOn,
        targetLine: targetLine(
          file,
          file.data.pagesIndex[pageId as Uuid] ? pageId : (file.data.pages[0] as string),
          ids,
        ),
        extra: plan.summaries,
        // a created / duplicated page is its op's summary line, not one line per layer
        summarisedPages: new Set(plan.pages.filter((p) => !file.data.pagesIndex[p as Uuid])),
      });
    }),
  );
}
