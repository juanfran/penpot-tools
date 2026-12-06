import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  executeUndo,
  penpotTextMeasurer,
  UndoNotFoundError,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import {
  engine,
  fileOfWrite,
  getJournal,
  lockOptions,
  noteOwnWrite,
  rememberWrite,
  textOptions,
} from '../../runtime.ts';
import { requireWriteToken } from '../../state.ts';
import { fail, guard } from '../result.ts';
import { resolveIds } from '../target.ts';
import type { McpContentBlock } from '../../screenshot.ts';
import { shotContent, takeShot } from '../../shots.ts';
import { formatDiffBlock, positionsOf, shotTarget, type Pos } from './run.ts';
import { WRITE_ANNOTATIONS } from './schemas.ts';

export function registerUndoTool(server: McpServer): void {
  server.registerTool(
    'undo',
    {
      title: 'Undo a write',
      description:
        'Undo a write by its writeId (journaled across restarts). Parts whose layers changed since are not undone and are listed; a token edit is undone in the library and its layers re-resolved.',
      inputSchema: {
        writeId: z.string().min(1),
        fileId: z.string().optional().describe('Only for writes made by another process.'),
        dryRun: z.boolean().optional(),
        screenshot: z.boolean().optional(),
      },
      annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true, title: 'Undo' },
    },
    guard('undo', async ({ writeId, fileId, dryRun, screenshot }) => {
      const target = fileId ?? fileOfWrite(writeId) ?? (await resolveIds({})).fileId;
      const token = await requireWriteToken(target);
      const ctx = await engine(token);
      // where the layers were, for the diff's `moved a → b` labels
      const pre = await ctx.store.get(target as Uuid);
      const positions = new Map<string, Map<string, Pos>>();
      const before = (pid: string) => {
        if (!positions.has(pid))
          positions.set(pid, positionsOf(pre.data.pagesIndex[pid as Uuid]?.objects as never));
        return positions.get(pid);
      };
      let res;
      try {
        res = await executeUndo({
          client: ctx.client,
          store: ctx.store,
          fileId: target as Uuid,
          writeId,
          dryRun,
          journal: getJournal(),
          lock: lockOptions(),
          label: `undo ${writeId}`,
          // a partial / token-level undo re-lays out: texts it resizes or
          // re-styles are measured, as in every other write
          layout: (() => {
            const t = textOptions(ctx);
            return t ? { measureText: penpotTextMeasurer(t) } : {};
          })(),
        });
      } catch (err) {
        if (err instanceof UndoNotFoundError)
          return fail(
            `undo: no write ${writeId} in the journal of file ${target}. Pass the fileId the write was made on.`,
          );
        throw err;
      }
      if (res.status === 'written') {
        rememberWrite(res.writeId, target);
        noteOwnWrite(ctx, target, res.revn, res.plan.changes);
      }
      const status = res.status ?? 'written';
      const lines = [
        `undo ${writeId}: ${
          status === 'written'
            ? `${res.partial ? `partly undone (${res.refused.length} part(s) not undone, see warnings)` : 'undone'} · writeId ${res.writeId} (undo it to redo)`
            : status === 'refused'
              ? 'not undone (refused, nothing written: see warnings)'
              : status
        } · revn ${res.revn}`,
        ...(res.tokenLevel ? [res.tokenLevel] : []),
      ];
      const post =
        status === 'dry-run' ? res.preview : (ctx.store.peek(target as Uuid) ?? undefined);
      lines.push(
        ...formatDiffBlock(res.plan.diff, {
          label: status === 'written' || status === 'dry-run' ? 'diff' : 'planned (not written)',
          // created/deleted subtrees and layers that only moved fold, like the other writes
          objectsOf: (pid) => post?.data.pagesIndex[pid as Uuid]?.objects as never,
          before,
        }),
      );
      const warnings = [...new Set([...(res.warnings ?? []), ...res.plan.warnings])];
      if (warnings.length) {
        lines.push(`warnings (${warnings.length}):`);
        for (const w of warnings) lines.push(`- ${w}`);
      }
      const failed = status === 'refused' || status === 'rejected';
      const content: McpContentBlock[] = [{ type: 'text', text: lines.join('\n') }];
      const shotPage = res.plan.diff.find((d) => d.pageId)?.pageId;
      if (screenshot && !failed && post && shotPage) {
        try {
          const { ids, crop } = shotTarget(post, shotPage, {
            ...res.plan,
            diff: res.plan.diff.filter((d) => d.pageId === shotPage),
          });
          const shot = await takeShot({
            ctx,
            fileId: target,
            pageId: shotPage,
            ids,
            ...(crop ? { crop } : {}),
            file: post,
            ...(status === 'dry-run'
              ? { approximateOnly: 'dry run: nothing saved for Penpot to render' }
              : {}),
          });
          content.push(...shotContent(shot, 'screenshot'));
        } catch (err) {
          content.push({ type: 'text', text: `screenshot failed: ${(err as Error).message}` });
        }
      }
      return failed ? { content, isError: true } : { content };
    }),
  );
}
