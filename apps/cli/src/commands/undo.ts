/**
 * `undo <writeId> [--file <id>]`: undo a write recorded in the journal
 * (`executeUndo`): its inverse changes are applied where nothing changed
 * since; what cannot be undone is listed and the command exits with 1.
 * Without `--file`, the journal directory is searched for the write id.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { executeUndo, UndoNotFoundError } from '@penpot-tools/penpot-edit';
import { reportWrite, summarize } from '../report.ts';
import { CliError, UsageError, type Context } from '../runtime.ts';

export const UNDO_OPTIONS = {
  file: { type: 'string' },
  'dry-run': { type: 'boolean' },
} as const;

export interface UndoValues {
  file?: string;
  'dry-run'?: boolean;
}

async function findFileOf(ctx: Context, writeId: string): Promise<string> {
  const dir = ctx.journal.dir;
  let names: string[] = [];
  try {
    names = (await fs.readdir(dir)).filter((n) => n.endsWith('.jsonl'));
  } catch {
    // no journal yet
  }
  for (const n of names) {
    const raw = await fs.readFile(join(dir, n), 'utf8');
    if (!raw.includes(writeId)) continue;
    for (const line of raw.split('\n')) {
      if (!line.includes(writeId)) continue;
      try {
        const e = JSON.parse(line) as { writeId?: string; fileId?: string };
        if (e.writeId === writeId && e.fileId) return e.fileId;
      } catch {
        // torn line
      }
    }
  }
  throw new CliError(`write ${writeId} not found in the journal (${dir}); pass --file <fileId>`);
}

export async function undo(ctx: Context, pos: string[], v: UndoValues): Promise<number> {
  const writeId = pos[0];
  if (!writeId) throw new UsageError('undo: missing <writeId>');
  const fileId = v.file ?? (await findFileOf(ctx, writeId));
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
      client: ctx.client,
      store: ctx.store,
      fileId: before.id,
      writeId,
      journal: ctx.journal,
      dryRun: !!v['dry-run'],
      ...(ctx.rt.lock ? { lock: ctx.rt.lock } : {}),
      label: `cli undo ${writeId}`,
      layout: ctx.layout,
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
