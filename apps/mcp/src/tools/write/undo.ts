import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  executeUndo,
  otherDiffOf,
  tokenLibraryDiff,
  tokensSourceId,
  fileLibraries,
  UndoNotFoundError,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import {
  engine,
  fileOfWrite,
  getJournal,
  layoutPassOptions,
  lockOptions,
  noteOwnWrite,
  rememberWrite,
} from '../../runtime.ts';
import { requireWriteToken } from '../../state.ts';
import { fail, guard } from '../result.ts';
import { sourceText } from '../../call-notices.ts';
import { pageName, resolveIds } from '../target.ts';
import { noteAgentWrite } from '../../session.ts';
import type { McpContentBlock } from '../../screenshot.ts';
import { shotContent, takeShot } from '../../shots.ts';
import { formatDiffBlock, positionsOf, shotTarget, type Pos } from './run.ts';
import { WRITE_ANNOTATIONS } from './schemas.ts';
import { commentSteps, undoCommentsWrite } from './comments-undo.ts';
import { fetchProfile } from '../../penpot-api.ts';

export function registerUndoTool(server: McpServer): void {
  server.registerTool(
    'undo',
    {
      title: 'Undo a write',
      description:
        'Undo a write by its writeId (journaled across restarts). Parts changed since are kept and listed.',
      inputSchema: {
        writeId: z.string().min(1),
        fileId: z.string().optional().describe('Rarely: the journal knows the file.'),
        dryRun: z.boolean().optional(),
        screenshot: z.boolean().optional(),
      },
      annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true, title: 'Undo' },
    },
    guard('undo', async ({ writeId, fileId, dryRun, screenshot }) => {
      // this process's writes, else the journal (a write of an earlier process,
      // a copy-to-file made on its target file)
      const journaled = fileId
        ? undefined
        : (fileOfWrite(writeId) ??
          (await getJournal()
            .fileOf(writeId)
            .catch(() => undefined)));
      const resolved = fileId || journaled ? undefined : await resolveIds({});
      const target = fileId ?? journaled ?? resolved!.fileId;
      const source = fileId
        ? 'fileId given'
        : journaled
          ? `the file of write ${writeId}`
          : sourceText(resolved!);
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
      // the token library before the undo (the replica may be updated in
      // place), for the lines saying what it reverts there: not layers
      const tokensBefore = {
        ...pre,
        tokens: structuredClone(pre.tokens),
        data: {
          ...pre.data,
          tokensStatus: structuredClone((pre.data as { tokensStatus?: unknown }).tokensStatus),
        },
      } as typeof pre;
      // a comments call: its steps, not file changes (comments-undo.ts)
      const steps = commentSteps(
        await getJournal()
          .get(target as Uuid, writeId)
          .catch(() => undefined),
      );
      if (steps) {
        const r = await undoCommentsWrite({
          token,
          me: await fetchProfile(token),
          fileId: target,
          revn: pre.revn,
          writeId,
          steps,
          target: `target: file "${pre.name}" ${target} (${source})`,
          dryRun,
        });
        return { content: [{ type: 'text', text: r.text }], ...(r.isError && { isError: true }) };
      }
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
          layout: await layoutPassOptions(ctx, pre.teamId),
        });
      } catch (err) {
        if (err instanceof UndoNotFoundError) {
          const elsewhere = await getJournal()
            .fileOf(writeId)
            .catch(() => undefined);
          return fail(
            elsewhere && elsewhere !== target
              ? `undo: write ${writeId} was made on file ${elsewhere}, not ${target}: call undo({writeId}) without fileId, or with fileId:"${elsewhere}".`
              : `undo: no write ${writeId} in the undo journal (looked in file ${target}'s and every file's on this machine): it was never journaled here, or another machine / journal dir made it.`,
          );
        }
        throw err;
      }
      if (res.status === 'written') {
        rememberWrite(res.writeId, target);
        noteOwnWrite(ctx, target, res.revn, res.plan.changes);
      }
      // where the undone layers are now: a page they were put back on, not one
      // they left (undoing a move-to-page deletes them on its destination)
      const shotPage = (
        res.plan.diff.find((d) => d.pageId && d.kind !== 'deleted') ??
        res.plan.diff.find((d) => d.pageId)
      )?.pageId;
      // undoing a write is writing to that file: the session goes on there
      if (res.status === 'written') noteAgentWrite(target, shotPage, 'written');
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
      // a library sync undone: the file keeps the sync date it was marked with
      const label =
        status === 'written'
          ? (
              await getJournal()
                .get(target as Uuid, writeId)
                .catch(() => undefined)
            )?.label
          : undefined;
      if (label === 'library sync-consumers' || label === 'library pull-updates')
        lines.push(
          "note: the file stays marked synced with its libraries (Penpot's update notice will not offer these changes again); library({ops:[{op:'pull-updates'}]}) on it re-applies them.",
        );
      const post =
        status === 'dry-run' ? res.preview : (ctx.store.peek(target as Uuid) ?? undefined);
      const shown = post ?? pre;
      lines.splice(
        1,
        0,
        `target: file "${shown.name}" ${target}${
          shotPage && shown.data.pagesIndex[shotPage as Uuid]
            ? ` · page "${pageName(shown, shotPage)}" ${shotPage}`
            : ''
        } (${source})`,
      );
      lines.push(
        ...formatDiffBlock(res.plan.diff, {
          label: status === 'written' || status === 'dry-run' ? 'diff' : 'planned (not written)',
          // created/deleted subtrees and layers that only moved fold, like the other writes
          objectsOf: (pid) => post?.data.pagesIndex[pid as Uuid]?.objects as never,
          before,
          other: status === 'noop' ? [] : otherDiffOf(pre, res.plan.changes),
        }),
      );
      const library =
        (status === 'written' || status === 'dry-run') && post
          ? tokenLibraryDiff(tokensBefore, post)
          : [];
      if (library.length)
        lines.push(
          `token library (${status === 'dry-run' ? 'would be reverted' : 'reverted'}):`,
          ...library,
        );
      const warnings = [...new Set([...(res.warnings ?? []), ...res.plan.warnings])];
      // an undo can make a library the tokens source again: one the file no longer links
      const restored =
        (status === 'written' || status === 'dry-run') && post ? tokensSourceId(post) : null;
      if (restored && restored !== tokensSourceId(tokensBefore) && ctx.client.getFileLibraries) {
        const linked = await fileLibraries(
          ctx.client as Parameters<typeof fileLibraries>[0],
          target as Uuid,
        ).catch(() => undefined);
        if (linked && !linked.some((l) => l.id === restored && !l.indirect))
          warnings.push(
            `the tokens source is again library ${restored}, which is not linked to this file any more: library {op:"link", library:"${restored}"} links it back (Penpot reads the source's tokens only from linked libraries), or tokens {op:"set-source", library:null} makes the file use its own tokens`,
          );
      }
      if (warnings.length) {
        lines.push(`warnings (${warnings.length}):`);
        for (const w of warnings) lines.push(`- ${w}`);
      }
      const failed = status === 'refused' || status === 'rejected';
      const content: McpContentBlock[] = [{ type: 'text', text: lines.join('\n') }];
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
