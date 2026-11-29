import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { planLibrary, type LibraryOp, type Uuid } from '@penpot-tools/penpot-edit';
import { engine, fontCatalog } from '../../runtime.ts';
import { prewarmRenderer } from '../../shots.ts';
import { requireWriteToken } from '../../state.ts';
import { guard } from '../result.ts';
import { pageOf, resolveIds, targetLine } from '../target.ts';
import { runWrite } from './run.ts';
import { selectorMatches, scopeLines } from './scope.ts';
import { assertOps, opNames } from './op-specs.ts';
import { opSchema, WRITE_ANNOTATIONS, writeCommon } from './schemas.ts';

const LIBRARY_OPS = opNames('library');

export function registerLibraryTool(server: McpServer): void {
  server.registerTool(
    'library',
    {
      title: 'Library colours and typographies',
      description:
        'Ops in order: add-color update-color rename-color delete-color apply-color add-typography update-typography rename-typography delete-typography apply-typography. Refer to an asset by id, name or "path / name"; apply-* take ids or selector. Updates re-sync the shapes that use it. Reference: penpot://write-guide#library.',
      inputSchema: {
        ops: z.array(opSchema(LIBRARY_OPS)).min(1).max(200),
        ...writeCommon,
      },
      annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true, title: 'Library' },
    },
    guard('library', async (args) => {
      assertOps('library', args.ops);
      const ids = await resolveIds({ fileId: args.fileId, pageId: args.pageId });
      const token = await requireWriteToken(ids.fileId);
      const ctx = await engine(token);
      if (args.screenshot && !args.dryRun) prewarmRenderer(ctx);
      const file = await ctx.store.get(ids.fileId as never);
      const pageId = pageOf(file, ids.pageId) as Uuid;
      const ops = (args.ops as Array<Record<string, unknown>>).map((o) => {
        if (o['op'] !== 'apply-color' && o['op'] !== 'apply-typography') return o;
        const { ids: list, ...rest } = o;
        return {
          pageId,
          ...rest,
          ...(list !== undefined ? { shapeIds: Array.isArray(list) ? list : [list] } : {}),
        };
      });
      const plan = planLibrary(file, ops as unknown as LibraryOp[], {
        catalog: await fontCatalog(ctx, file.teamId),
      });
      const scope = scopeLines(
        file,
        (args.ops as Array<Record<string, unknown>>).flatMap((o, i) =>
          o['selector'] !== undefined
            ? [selectorMatches(file, i, (o['pageId'] as string) ?? pageId, o['selector'])]
            : [],
        ),
      );
      return runWrite({
        tool: 'library',
        ctx,
        fileId: ids.fileId,
        pageId,
        base: file,
        plan,
        dryRun: args.dryRun,
        screenshot: args.screenshot,
        targetLine: targetLine(file, pageId, ids),
        extra: scope,
      });
    }),
  );
}
