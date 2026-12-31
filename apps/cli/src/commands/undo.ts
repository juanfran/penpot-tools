/**
 * `undo <writeId> [--file <id>]`: undo a write recorded in the journal
 * (`executeUndo`): its inverse changes are applied where nothing changed
 * since; what cannot be undone is listed and the command exits with 1.
 * Without `--file`, the journal directory is searched for the write id.
 */
import { executeUndo, UndoNotFoundError } from '@penpot-tools/penpot-edit';
import { reportWrite, summarize } from '../report.ts';
import { CliError, UsageError, type Context, type OptionValues } from '../runtime.ts';

export const UNDO_OPTIONS = {
  file: { type: 'string' },
  'dry-run': { type: 'boolean' },
} as const;

export async function undo(
  ctx: Context,
  pos: string[],
  v: OptionValues<typeof UNDO_OPTIONS>,
): Promise<number> {
  const writeId = pos[0];
  if (!writeId) throw new UsageError('undo: missing <writeId>');
  const fileId = v.file ?? (await ctx.journal.fileOf(writeId));
  if (!fileId)
    throw new CliError(
      `write ${writeId} not found in the journal (${ctx.journal.dir}); pass --file <fileId>`,
    );
  const before = await ctx.file(fileId);
  // a comments call (MCP `comments`): comment steps, not file changes
  const entry = await ctx.journal.get(before.id, writeId);
  if (entry && Array.isArray((entry as { comments?: unknown }).comments))
    throw new CliError(
      `write ${writeId} is a comments call (comment threads, not file data): undo it with the MCP's undo tool`,
    );
  let res;
  try {
    res = await executeUndo({
      ...ctx.writeArgs(v),
      fileId: before.id,
      writeId,
      label: `cli undo ${writeId}`,
    });
  } catch (err) {
    if (err instanceof UndoNotFoundError) throw new CliError(err.message);
    throw err;
  }
  const summary = summarize('undo', before, res);
  summary['undoOf'] = writeId;
  summary['refused'] = res.refused;
  const code = reportWrite(ctx, summary);
  return code || (res.refused.length ? 1 : 0);
}
