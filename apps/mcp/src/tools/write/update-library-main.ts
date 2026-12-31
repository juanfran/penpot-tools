/**
 * components update-main on a copy whose main is in a linked library
 * (Penpot `update-component`): two writes, the library's first (its main
 * takes the copy's values), then this file's (the copy loses its overrides
 * and the copies of that component sync from the library as written). Each
 * is an ordinary journaled write. Undo takes the library's writeId first, then
 * this file's: undone, this file's copies point again at main layers the
 * library's write may have removed, and Penpot refuses a reference to a layer
 * the library does not have.
 */
import {
  applyChanges,
  composePlans,
  planLibrarySync,
  planUpdateLibraryMain,
  type ReplicaFile,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import { fontCatalog, type EngineContext } from '../../runtime.ts';
import { fail, ok, textOf, type ToolResult } from '../result.ts';
import { targetLine, type Target } from '../target.ts';
import { removalCheck, removedLayers } from './bulk-guard.ts';
import { runWrite } from './run.ts';

export interface LibraryMainCall {
  ctx: EngineContext;
  file: ReplicaFile;
  pageId: Uuid;
  /** The file's linked libraries (replicas). */
  libraries: ReplicaFile[];
  copyId: Uuid;
  libraryId: Uuid;
  ids: Pick<Target, 'from' | 'selection' | 'why'>;
  /** The op as sent: its `confirm` lets a push that removes many main layers through. */
  op: { op: string; confirm?: unknown };
  dryRun?: boolean;
  screenshot?: boolean;
  basedOn?: number;
}

export async function updateLibraryMain(call: LibraryMainCall): Promise<ToolResult> {
  const { ctx, file, pageId, libraries, copyId, libraryId } = call;
  const lib = libraries.find((l) => l.id === libraryId);
  if (!lib)
    return fail(
      `components update-main: the main is in library ${libraryId}, which is not linked to this file (or this token cannot open it): library link it, or edit the main where it is (fileId:"${libraryId}").`,
    );
  const p = planUpdateLibraryMain(file, lib, copyId, libraries);
  const head = `components update-main: the main is in library "${lib.name}" ${lib.id}: two writes, the library's first, then this file's (undo: the library's writeId first, then this file's)`;
  if (!p.library.changes.length) return ok(`${head}\n${p.library.warnings.join('\n')}`);
  const comp = p.library.componentId;
  const mainPage = pageOfShape(lib, p.library.mainId) ?? lib.data.pages[0]!;
  // a structural push can remove main layers (every copy then loses them)
  const removal = removalCheck(
    removedLayers(
      p.library.diff,
      lib.data.pagesIndex[mainPage]!.objects as unknown as Record<string, Record<string, unknown>>,
      mainPage,
    ),
    [call.op],
    call.dryRun,
  );
  if (removal.error) return fail(`${head}\nnothing written (neither file): ${removal.error}`);
  if (removal.warning) p.library.warnings.push(removal.warning);
  // a layer the library gained and this file has not pulled yet looks like
  // one the copy dropped: never removed from the library without consent
  if (p.unswapped.length && call.op.confirm !== true) {
    const names = p.unswapped.slice(0, 6).map((n) => JSON.stringify(n));
    const more = p.unswapped.length > 6 ? ` and ${p.unswapped.length - 6} more` : '';
    const what = `the library's main has layers this copy lacks (${names.join(', ')}${more}) and update-main would remove them from the library. The copy is probably behind it: library pull-updates first`;
    if (!call.dryRun)
      return fail(
        `${head}\nnothing written (neither file): ${what}, or resend with confirm:true to remove them`,
      );
    p.library.warnings.push(`${what}; the real write is refused without confirm:true`);
  }
  // this file's write is checked first (its preconditions: the copy as read):
  // a copy someone else changed since refuses the call before the library is written
  if (!call.dryRun) {
    const pre = await runWrite({
      tool: 'components update-main',
      ctx,
      fileId: file.id,
      pageId,
      base: file,
      plan: p.consumer,
      dryRun: true,
      basedOn: call.basedOn,
      targetLine: targetLine(file, pageId, call.ids),
    });
    if (pre.isError)
      return {
        ...pre,
        content: [
          {
            type: 'text',
            text: `${head}\nnothing written (neither file): this file's write would be refused:\n${textOf(pre)}`,
          },
        ],
      };
  }
  const libRes = await runWrite({
    tool: 'components update-main (library)',
    ctx,
    fileId: lib.id,
    pageId: mainPage,
    base: lib,
    plan: {
      ...p.library,
      warnings: [
        ...p.library.warnings,
        `other files that use "${lib.name}" get its library-update notice (library pull-updates there)`,
      ],
    },
    dryRun: call.dryRun,
    fanOut: true,
    targetLine: targetLine(lib, mainPage, call.ids),
  });
  if (libRes.isError)
    return {
      ...libRes,
      content: [
        {
          type: 'text',
          text: `${head}\nnothing written: the library's write was refused:\n${textOf(libRes)}`,
        },
      ],
    };
  // the library as it now is: written (fresh), or as the dry run leaves it
  let after: ReplicaFile;
  if (call.dryRun) {
    after = structuredClone(lib);
    applyChanges(after, p.library.changes);
  } else after = await ctx.store.get(lib.id as never);
  const others = libraries.filter((l) => l.id !== lib.id);
  const catalog = await fontCatalog(ctx, file.teamId);
  const plan = composePlans(file, [
    (): WritePlan => p.consumer,
    (cur: ReplicaFile): WritePlan =>
      planLibrarySync(cur, [after, ...others], {
        libraryIds: [lib.id],
        assets: ['components'],
        componentIds: [comp],
        catalog,
      }),
  ]);
  const appRes = await runWrite({
    tool: 'components update-main',
    ctx,
    fileId: file.id,
    pageId,
    base: file,
    plan,
    dryRun: call.dryRun,
    screenshot: call.screenshot,
    basedOn: call.basedOn,
    targetLine: targetLine(file, pageId, call.ids),
  });
  const libText = `— library "${lib.name}":\n${textOf(libRes)}`;
  if (appRes.isError && !call.dryRun)
    return {
      ...appRes,
      content: [
        {
          type: 'text',
          text: `${head}\nthe library WAS written; this file was not: the copy keeps its overrides (they now match its main). library pull-updates brings the change here, or undo the library's writeId to revert it.\n${libText}\n— this file (refused):\n${textOf(appRes)}`,
        },
      ],
    };
  return {
    ...appRes,
    content: [{ type: 'text', text: `${head}\n${libText}\n— this file:` }, ...appRes.content],
  };
}

function pageOfShape(file: ReplicaFile, id: Uuid): Uuid | undefined {
  return file.data.pages.find(
    (pid) => !!(file.data.pagesIndex[pid]?.objects as Record<string, unknown> | undefined)?.[id],
  );
}
