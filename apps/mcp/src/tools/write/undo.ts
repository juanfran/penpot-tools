import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeUndo, UndoNotFoundError, type Uuid } from '@penpot-tools/penpot-edit';
import {
  engine,
  fileOfWrite,
  getJournal,
  lockOptions,
  advanceSnapshots,
  rememberWrite,
} from '../../runtime.ts';
import { requireWriteToken } from '../../state.ts';
import { fail, guard } from '../result.ts';
import { resolveIds } from '../target.ts';
import { formatDiff } from './run.ts';
import { WRITE_ANNOTATIONS } from './schemas.ts';

export function registerUndoTool(server: McpServer): void {
  server.registerTool(
    'undo',
    {
      title: 'Undo a write',
      description:
        'Undo a write by its writeId (from any write response, kept in the journal across restarts). Parts whose layers changed after that write are not undone and are listed.',
      inputSchema: {
        writeId: z.string().min(1),
        fileId: z.string().optional().describe('Needed only for writes made by another process.'),
        dryRun: z.boolean().optional(),
      },
      annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true, title: 'Undo' },
    },
    guard('undo', async ({ writeId, fileId, dryRun }) => {
      const target = fileId ?? fileOfWrite(writeId) ?? (await resolveIds({})).fileId;
      const token = await requireWriteToken(target);
      const ctx = await engine(token);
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
        });
      } catch (err) {
        if (err instanceof UndoNotFoundError)
          return fail(
            `undo: no write ${writeId} in the journal of file ${target}. Pass the fileId the write was made on.`,
          );
        throw err;
      }
      if (res.status === 'written') {
        advanceSnapshots(target, res.plan.changes);
        rememberWrite(res.writeId, target);
      }
      const status = res.status ?? 'written';
      const lines = [
        `undo ${writeId}: ${status === 'written' ? `undone · writeId ${res.writeId} (undo it to redo)` : status} · revn ${res.revn}`,
      ];
      if (res.plan.diff.length) lines.push(...formatDiff(res.plan.diff));
      const warnings = [...new Set([...(res.warnings ?? []), ...res.plan.warnings])];
      if (warnings.length) {
        lines.push(`warnings (${warnings.length}):`);
        for (const w of warnings) lines.push(`- ${w}`);
      }
      const text = lines.join('\n');
      return status === 'refused' || status === 'rejected'
        ? fail(text)
        : { content: [{ type: 'text', text }] };
    }),
  );
}
