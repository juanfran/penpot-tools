import { randomUUID } from 'node:crypto';

/**
 * A save sent without `PenpotClient` (live checks that must not depend on
 * it), with the command the instance has: `update-file`, or
 * `update-file-v2` on Penpot ≥ 2.21 (`client/save-command.ts`). Throws when
 * Penpot rejects the changes. `id` builds the commit id for `rpc`'s encoding.
 */
export async function rawSave<T extends { rejected?: unknown }>(
  rpc: (method: string, body: Record<string, unknown>) => Promise<T>,
  body: Record<string, unknown>,
  id: (uuid: string) => unknown = (v) => v,
): Promise<T> {
  try {
    return await rpc('update-file', body);
  } catch (e) {
    if (!String(e).includes('update-file-v2-required')) throw e;
  }
  const { changes, ...head } = body;
  const res = await rpc('update-file-v2', {
    ...head,
    commits: [
      { commitId: id(randomUUID()), baseRevn: head['revn'], undoGroup: null, tags: [], changes },
    ],
  });
  if (res.rejected) throw new Error(`update-file-v2 rejected: ${JSON.stringify(res.rejected)}`);
  return res;
}
