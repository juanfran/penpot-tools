import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { PenpotApiError, planPages, type PageOp, type Uuid } from '@penpot-tools/penpot-edit';
import { engine } from '../../runtime.ts';
import { noteAgentWrite } from '../../session.ts';
import { callTarget } from '../../call-notices.ts';
import { requireWriteToken } from '../../state.ts';
import { draftsProject } from '../files.ts';
import { fail, guard, ok } from '../result.ts';
import { pageName, resolveIds, StaleSelectionError, targetLine } from '../target.ts';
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
        'Page ops in order; pageId "$N" = the page of op N (e.g. one a create made). A duplicate keeps the layer ids: pass pageId with them. create-file (default: this file\'s project) / rename-file go alone. Fields: penpot://ops/pages.',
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
      const fileOps = ops.filter((o) => o.op === 'create-file' || o.op === 'rename-file');
      if (fileOps.length) {
        if (ops.length > 1)
          return fail('pages: create-file / rename-file must be the only op of the call.');
        return fileOp(fileOps[0]!, args.fileId, args.dryRun);
      }
      const ids = await resolveIds({ fileId: args.fileId });
      const token = await requireWriteToken(ids.fileId);
      const ctx = await engine(token);
      const file = await ctx.store.get(ids.fileId as never);
      for (const o of ops) {
        if ((o.op === 'delete' || o.op === 'move' || o.op === 'duplicate') && !o['pageId'])
          return fail(`pages: ${o.op} needs an explicit pageId.`);
        if (!o['pageId'] && (o.op === 'rename' || o.op === 'set-background'))
          o['pageId'] = ids.pageId ?? file.data.pages[0];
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

async function fileOp(
  op: { op: string } & Record<string, unknown>,
  fileIdArg: string | undefined,
  dryRun: boolean | undefined,
) {
  const name = typeof op['name'] === 'string' ? op['name'].trim() : '';
  if (!name) return fail(`pages: ${op.op} needs a non-empty name.`);
  if (op.op === 'create-file') {
    let projectId = typeof op['projectId'] === 'string' ? op['projectId'] : undefined;
    const ctx = await engine();
    if (!projectId) {
      // The file is gone (a stale viewer selection): never guess a project.
      const gone = async (fileId: string, teamId: string | undefined) => {
        const drafts = teamId ? await draftsProject(ctx, teamId) : undefined;
        return fail(
          `pages: create-file: file ${fileId} no longer exists, so its project is unknown. Pass projectId` +
            (drafts ? ` (the selected team's Drafts: "${drafts}")` : '') +
            '; list_files lists the projects.',
        );
      };
      let ids;
      try {
        ids = await resolveIds({ fileId: fileIdArg });
      } catch (err) {
        if (err instanceof StaleSelectionError)
          return gone(err.selection.fileId, err.selection.teamId);
        throw err;
      }
      try {
        projectId = (await ctx.store.get(ids.fileId as never)).projectId;
      } catch (err) {
        if (!(err instanceof PenpotApiError && err.status === 404)) throw err;
        return gone(ids.fileId, ids.from === 'selection' ? ids.selection?.teamId : undefined);
      }
      if (!projectId)
        return fail('pages: create-file: pass projectId (the current file has none).');
    }
    if (dryRun) return ok(`pages: dry run: would create file "${name}" in project ${projectId}.`);
    if (!ctx.client.createFile) return fail('pages: this client cannot create files.');
    const f = await ctx.client.createFile(projectId as Uuid, name);
    const created = await ctx.store.get(f.id);
    const first = created.data.pages[0] as string;
    // the session works on it from now on: calls without fileId go there
    noteAgentWrite(f.id, first, 'created', callTarget()?.at);
    return ok(
      `pages: created file "${f.name}" ${f.id} in project ${projectId} · revn ${created.revn}\n` +
        `first page "${pageName(created, first)}" ${first}\n` +
        `This session's calls without fileId now use this file (until you write to another, or the viewer selection changes after your last write).`,
    );
  }
  const ids = await resolveIds({ fileId: fileIdArg });
  const token = await requireWriteToken(ids.fileId);
  const ctx = await engine(token);
  if (dryRun) return ok(`pages: dry run: would rename file ${ids.fileId} to "${name}".`);
  if (!ctx.client.renameFile) return fail('pages: this client cannot rename files.');
  await ctx.client.renameFile(ids.fileId as Uuid, name);
  ctx.store.invalidate(ids.fileId as Uuid);
  noteAgentWrite(ids.fileId, undefined, 'written', callTarget()?.at);
  return ok(`pages: renamed file ${ids.fileId} to "${name}".`);
}
