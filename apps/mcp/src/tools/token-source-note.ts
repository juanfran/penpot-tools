/**
 * A tokens source the file no longer links: Penpot's editor reads a
 * source's tokens only from the file's linked libraries, so it shows no
 * themes, sets or tokens for that file, while the engine still reads the
 * library by id. Said wherever an agent reads or writes those tokens.
 */
import { fileLibraries, tokensSourceId, type ReplicaFile } from '@penpot-tools/penpot-edit';
import type { EngineContext } from '../runtime.ts';

export async function unlinkedSourceNote(
  ctx: EngineContext,
  file: ReplicaFile,
): Promise<string | undefined> {
  const sourceId = tokensSourceId(file);
  if (!sourceId || !ctx.client.getFileLibraries) return undefined;
  const linked = await fileLibraries(
    ctx.client as Parameters<typeof fileLibraries>[0],
    file.id,
  ).catch(() => undefined);
  if (!linked || linked.some((l) => l.id === sourceId && !l.indirect)) return undefined;
  return `the tokens source, library ${sourceId}, is not linked to this file any more: Penpot's editor shows no themes, sets or tokens for the file until it is (library {op:"link", library:"${sourceId}"} links it back), or tokens {op:"set-source", library:null} makes the file use its own tokens`;
}
