/**
 * The file-level ops of `pages` (each alone in its call): create, rename,
 * delete / restore (Penpot's trash), duplicate, move to another project, and
 * saved versions (Penpot's file snapshots: save, restore, rename, delete).
 * Plus `versionsReport`, the listing `list_files({versionsOf})` prints.
 *
 * None of them is an `update-file`: they are not in the undo journal, and
 * every result says how to take it back instead. The destructive ones ask
 * for an explicit confirmation field and refuse, with what would be lost,
 * without it:
 * - delete-file: `confirm` = the file's exact name; `force` too when it is
 *   the file open in the viewer or a library other files use. Penpot only
 *   moves it to the team's trash (restore-file brings it back until Penpot
 *   purges it); its background `delete-object` job, a few seconds later,
 *   absorbs a shared library into the files using it (local copies of its
 *   assets, unlinked), unshares it and marks the file deleted again: a
 *   restore before that job ran is undone by it, so restore-file watches
 *   for it and restores again;
 * - move-file to another team of a library other files use: `force` (their
 *   links are dropped, and moving it back does not relink them);
 * - restore-version: `confirm: true`. Penpot stores the current state as an
 *   automatic version first; nothing is saved implicitly by us.
 */
import {
  defaultWriteQueue,
  libraryFileReferences,
  PenpotApiError,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import { callTarget } from '../../call-notices.ts';
import { rpcEventStream } from '../../penpot-api.ts';
import { engine, type EngineContext } from '../../runtime.ts';
import { forgetFile, noteAgentWrite } from '../../session.ts';
import { requireWriteToken } from '../../state.ts';
import { draftsProject } from '../files.ts';
import { fail, ok, type ToolResult } from '../result.ts';
import { pageName, resolveIds, StaleSelectionError, viewerNow } from '../target.ts';

type Op = { op: string } & Record<string, unknown>;

/** The ops of `pages` that act on a whole file (each alone in a call). */
export const FILE_OPS = new Set([
  'create-file',
  'rename-file',
  'delete-file',
  'restore-file',
  'duplicate-file',
  'move-file',
  'save-version',
  'restore-version',
  'rename-version',
  'delete-version',
  'lock-version',
  'unlock-version',
]);

const NOT_UNDOABLE = 'Not in the undo journal (undo cannot revert it)';

/**
 * restore-file's watch for Penpot's delete job (live: it runs 3–5 s after
 * delete-file). A deletion younger than `settleMs` may still have it
 * pending: the restore is watched until the deletion is that old, polling
 * the trash every `pollMs`; a restore made again is confirmed `confirmMs`
 * later. Mutable for tests.
 */
export const RESTORE_WATCH = { settleMs: 15_000, pollMs: 500, confirmMs: 1_500 };

const DAY_MS = 86_400_000;

/** What this process knows of the files it deleted (restore-file reads it). */
const deletions = new Map<string, { at: number; shared: boolean; consumers: string[] }>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function rpc(ctx: EngineContext) {
  const r = ctx.client.rpc;
  if (!r) throw new Error('this Penpot client cannot call file commands.');
  return <T>(method: string, body: unknown) => r.call(ctx.client, method, body) as Promise<T>;
}

const when = (iso: unknown) =>
  typeof iso === 'string' && iso.length >= 16 ? `${iso.slice(0, 16).replace('T', ' ')} UTC` : '?';

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export async function runFileOp(
  op: Op,
  fileIdArg: string | undefined,
  dryRun: boolean | undefined,
): Promise<ToolResult> {
  switch (op.op) {
    case 'create-file':
      return createFile(op, fileIdArg, dryRun);
    case 'rename-file':
      return renameFile(op, fileIdArg, dryRun);
    case 'delete-file':
      return deleteFile(op, fileIdArg, dryRun);
    case 'restore-file':
      return restoreFile(fileIdArg, dryRun);
    case 'duplicate-file':
      return duplicateFile(op, fileIdArg, dryRun);
    case 'move-file':
      return moveFile(op, fileIdArg, dryRun);
    default:
      return versionOp(op, fileIdArg, dryRun);
  }
}

// --- create / rename --------------------------------------------------------

async function createFile(op: Op, fileIdArg: string | undefined, dryRun: boolean | undefined) {
  const name = text(op['name']);
  if (!name) return fail('pages: create-file needs a non-empty name.');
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
    if (!projectId) return fail('pages: create-file: pass projectId (the current file has none).');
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

async function renameFile(op: Op, fileIdArg: string | undefined, dryRun: boolean | undefined) {
  const name = text(op['name']);
  if (!name) return fail('pages: rename-file needs a non-empty name.');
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

// --- delete / restore -------------------------------------------------------

interface DeletedRow {
  id: string;
  name?: string;
  projectId?: string;
  teamId?: string;
  willBeDeletedAt?: string;
}

type Call = ReturnType<typeof rpc>;

const trashOf = (call: Call, teamId: string) =>
  call<DeletedRow[]>('get-team-deleted-files', { teamId }).catch(() => [] as DeletedRow[]);

/**
 * The live files using `libraryId` (Penpot's references count the ones in
 * the trash too: those are left out).
 */
async function liveConsumers(
  call: Call,
  libraryId: string,
  teamId: string | undefined,
): Promise<Array<{ id: string; name: string }>> {
  const refs = await libraryFileReferences(
    { rpc: (m, b) => call(m, b) } as Parameters<typeof libraryFileReferences>[0],
    libraryId as Uuid,
  ).catch(() => []);
  if (!refs.length || !teamId) return refs;
  const trashed = new Set((await trashOf(call, teamId)).map((r) => r.id));
  return refs.filter((r) => !trashed.has(r.id));
}

async function isShared(call: Call, fileId: string, teamId: string | undefined) {
  if (!teamId) return false;
  const shared = await call<Array<{ id: string }>>('get-team-shared-files', { teamId }).catch(
    () => [],
  );
  return (shared ?? []).some((f) => f.id === fileId);
}

const names = (list: ReadonlyArray<{ name: string }>) =>
  `${list
    .slice(0, 5)
    .map((c) => `"${c.name}"`)
    .join(', ')}${list.length > 5 ? ', …' : ''}`;

/** What deleting a shared library does to the files using it (Penpot's delete job). */
function absorbNote(consumers: ReadonlyArray<{ name: string }>): string {
  return consumers.length
    ? `Penpot copies the components, colours and typographies each of the ${consumers.length} file(s) using it (${names(consumers)}) uses from it into that file as local assets, unlinks them, and unshares it`
    : 'Penpot unshares it';
}

async function deleteFile(op: Op, fileIdArg: string | undefined, dryRun: boolean | undefined) {
  const ids = await resolveIds({ fileId: fileIdArg });
  const token = await requireWriteToken(ids.fileId);
  const ctx = await engine(token);
  const call = rpc(ctx);
  const file = await ctx.store.get(ids.fileId as Uuid);
  const what = `file "${file.name}" ${file.id}`;
  const viewer = (await viewerNow()).selection;
  const shared = await isShared(call, file.id, file.teamId);
  const consumers = shared ? await liveConsumers(call, file.id, file.teamId) : [];
  const reasons = [
    ...(viewer?.fileId === file.id ? ['it is the file open in the viewer'] : []),
    ...(consumers.length
      ? [`it is a library ${consumers.length} file(s) use (${names(consumers)})`]
      : []),
  ];
  const effect =
    `it moves ${what} (${file.data.pages.length} page(s)) to the team's trash, where Penpot purges it after the team's retention period (restore-file brings it back until then)` +
    (shared
      ? `. As a shared library: ${absorbNote(consumers)}; a restore brings it back unshared and unlinked`
      : '');
  const confirmed = op['confirm'] === file.name;
  if (dryRun)
    return ok(
      `pages: dry run: delete-file: ${effect}.${reasons.length ? ` Needs force: true (${reasons.join('; ')}).` : ''}${confirmed ? '' : ` Needs confirm: ${JSON.stringify(file.name)} (the file's exact name).`}`,
    );
  if (!confirmed)
    return fail(
      `pages: delete-file refused: ${effect}. ${NOT_UNDOABLE}. To confirm, send confirm: ${JSON.stringify(file.name)} (the file's exact name)${op['confirm'] !== undefined ? `; got ${JSON.stringify(op['confirm'])}` : ''}.`,
    );
  if (reasons.length && op['force'] !== true)
    return fail(
      `pages: delete-file refused: ${reasons.join('; ')}${consumers.length ? ` (${absorbNote(consumers)})` : ''}. Add force: true to delete ${what} anyway.`,
    );
  await defaultWriteQueue.run(file.id, () => call('delete-file', { id: file.id }));
  deletions.set(file.id, { at: Date.now(), shared, consumers: consumers.map((c) => c.name) });
  ctx.store.invalidate(file.id);
  for (const c of consumers) ctx.store.invalidate(c.id as Uuid);
  forgetFile(file.id);
  // when Penpot purges it (the team's retention period)
  const row = file.teamId
    ? (await trashOf(call, file.teamId)).find((r) => r.id === file.id)
    : undefined;
  return ok(
    `pages: deleted ${what}: in the team's trash${row?.willBeDeletedAt ? ` until ${when(row.willBeDeletedAt)}, when Penpot purges it` : ' until Penpot purges it'}.` +
      (shared
        ? ` It was a shared library: ${absorbNote(consumers)} (in a few seconds, in the background); a restore brings it back unshared and unlinked.`
        : '') +
      ` ${NOT_UNDOABLE}: pages({fileId:"${file.id}", ops:[{op:"restore-file"}]}) restores it until then.` +
      (viewer?.fileId === file.id
        ? ' The viewer still selects it: calls without fileId fail until another file is opened.'
        : ''),
  );
}

/**
 * How long ago the file was deleted: this process's own record, else read
 * off `willBeDeletedAt` (the deletion time plus the team's retention, a
 * whole number of days), allowing a minute of clock skew.
 */
function deletionAge(row: DeletedRow): number | undefined {
  const mine = deletions.get(row.id);
  if (mine) return Date.now() - mine.at;
  const purge = Date.parse(row.willBeDeletedAt ?? '');
  if (!Number.isFinite(purge)) return undefined;
  const r = (((Date.now() - purge) % DAY_MS) + DAY_MS) % DAY_MS;
  return r > DAY_MS - 60_000 ? 0 : r;
}

async function restoreFile(fileIdArg: string | undefined, dryRun: boolean | undefined) {
  if (!fileIdArg)
    return fail('pages: restore-file needs fileId (the deleted file; never a guess).');
  const token = await requireWriteToken();
  const ctx = await engine(token);
  const call = rpc(ctx);
  const teams = await call<Array<{ id: string; name: string }>>('get-teams', {});
  let found: { row: DeletedRow; team: { id: string; name: string } } | undefined;
  for (const team of teams) {
    const row = (await trashOf(call, team.id)).find((r) => r.id === fileIdArg);
    if (row) {
      found = { row, team };
      break;
    }
  }
  if (!found)
    return fail(
      `pages: restore-file: file ${fileIdArg} is in no trash of the token's teams (purged, never deleted, or another team's). list_files lists the live files.`,
    );
  const { row, team } = found;
  const what = `file "${row.name ?? fileIdArg}" ${fileIdArg}`;
  const known = deletions.get(fileIdArg);
  const library = known
    ? known.shared
      ? ` It was a shared library: it comes back unshared${known.consumers.length ? ` and the ${known.consumers.length} file(s) that used it keep local copies of the assets they used, unlinked` : ''} (library publish shares it again; library link relinks a file).`
      : ''
    : ' If it was a shared library, it comes back unshared and the files that used it keep local copies of the assets they used, unlinked (library publish, library link).';
  if (dryRun)
    return ok(
      `pages: dry run: would restore ${what} from team "${team.name}"'s trash into project ${row.projectId ?? '?'}.${library}`,
    );
  const restore = () =>
    rpcEventStream(token, 'restore-deleted-team-files', { teamId: team.id, ids: [fileIdArg] });
  const inTrash = async () => (await trashOf(call, team.id)).some((r) => r.id === fileIdArg);
  await restore();
  ctx.store.invalidate(fileIdArg as Uuid);
  deletions.delete(fileIdArg);
  const done = `pages: restored ${what} into project ${row.projectId ?? '?'} (team "${team.name}").`;
  const tail = `${library} ${NOT_UNDOABLE}: delete-file moves it back to the trash.`;

  // Penpot's delete job of a recent deletion marks the file deleted again
  // when it runs: watch for it, then restore again (that one sticks).
  const age = deletionAge(row);
  if (age === undefined || age >= RESTORE_WATCH.settleMs) return ok(done + tail);
  const until = Date.now() + RESTORE_WATCH.settleMs - age;
  while (Date.now() < until) {
    await sleep(RESTORE_WATCH.pollMs);
    if (!(await inTrash())) continue;
    await restore();
    await sleep(RESTORE_WATCH.confirmMs);
    ctx.store.invalidate(fileIdArg as Uuid);
    if (await inTrash())
      return fail(
        `pages: restore-file: ${what} was restored twice and Penpot moved it back to the trash both times (its background delete job). Try restore-file again in a minute.`,
      );
    return ok(
      `${done} It was deleted ${Math.round(age / 1000)} s before: Penpot's background delete job then moved it back to the trash, so it was restored a second time, after that job; still restored ${Math.round(RESTORE_WATCH.confirmMs / 100) / 10} s later.${tail}`,
    );
  }
  return ok(
    `${done} warning: it was deleted ${Math.round(age / 1000)} s before restoring and Penpot's background delete job for it was not seen run (it usually does within 5 s); if it runs late it moves the file back to the trash: if list_files no longer shows it, restore-file again.${tail}`,
  );
}

// --- duplicate / move -------------------------------------------------------

/** Penpot's dashboard name for a copy: "<name> (copy)", then "(copy 2)", … unused in the project. */
async function copyName(call: Call, file: { name: string; projectId?: string }) {
  const used = new Set(
    file.projectId
      ? (
          await call<Array<{ name: string }>>('get-project-files', {
            projectId: file.projectId,
          }).catch(() => [])
        ).map((f) => f.name)
      : [],
  );
  for (let n = 1; ; n++) {
    const candidate = `${file.name} (copy${n > 1 ? ` ${n}` : ''})`;
    if (!used.has(candidate)) return candidate;
  }
}

async function duplicateFile(op: Op, fileIdArg: string | undefined, dryRun: boolean | undefined) {
  const ids = await resolveIds({ fileId: fileIdArg });
  const token = await requireWriteToken(ids.fileId);
  const ctx = await engine(token);
  const call = rpc(ctx);
  const file = await ctx.store.get(ids.fileId as Uuid);
  const name = text(op['name']) || (await copyName(call, file));
  if (dryRun)
    return ok(
      `pages: dry run: would duplicate file "${file.name}" ${file.id} as "${name}" in the same project.`,
    );
  const copy = await call<{ id: string; name: string; projectId?: string }>('duplicate-file', {
    fileId: file.id,
    name,
  });
  return ok(
    `pages: duplicated file "${file.name}" ${file.id} → "${copy.name}" ${copy.id} in project ${copy.projectId ?? file.projectId ?? '?'} (same pages, layer ids and linked libraries; not shared as a library). ${NOT_UNDOABLE}: delete-file on the copy removes it. Calls without fileId still use the current file: pass fileId:"${copy.id}" to work on the copy.`,
  );
}

async function moveFile(op: Op, fileIdArg: string | undefined, dryRun: boolean | undefined) {
  const projectId = text(op['projectId']);
  if (!projectId) return fail('pages: move-file needs projectId (list_files lists the projects).');
  const ids = await resolveIds({ fileId: fileIdArg });
  const token = await requireWriteToken(ids.fileId);
  const ctx = await engine(token);
  const call = rpc(ctx);
  const file = await ctx.store.get(ids.fileId as Uuid);
  if (file.projectId === projectId)
    return fail(`pages: move-file: file "${file.name}" is already in project ${projectId}.`);
  const project = await call<{ id: string; name: string; teamId?: string }>('get-project', {
    id: projectId,
  });
  const what = `file "${file.name}" ${file.id} from project ${file.projectId ?? '?'} to project "${project.name}" ${projectId}`;
  const crossTeam = !!(project.teamId && file.teamId && project.teamId !== file.teamId);
  // Penpot drops every library link that would cross teams (move-files)
  const consumers =
    crossTeam && (await isShared(call, file.id, file.teamId))
      ? await liveConsumers(call, file.id, file.teamId)
      : [];
  const dropped = crossTeam
    ? ` Another team: Penpot drops its links to the old team's libraries${consumers.length ? `, and the links of the ${consumers.length} file(s) of the old team using it as a library (${names(consumers)}): they keep their copies of its components, no longer linked to it` : ''}; moving it back does not relink them (library link does).`
    : '';
  if (dryRun) return ok(`pages: dry run: would move ${what}.${dropped}`);
  if (consumers.length && op['force'] !== true)
    return fail(
      `pages: move-file refused: ${what} goes to another team.${dropped} Add force: true to move it anyway.`,
    );
  await defaultWriteQueue.run(file.id, () =>
    call('move-files', { ids: [file.id], projectId: projectId }),
  );
  ctx.store.invalidate(file.id);
  for (const c of consumers) ctx.store.invalidate(c.id as Uuid);
  return ok(
    `pages: moved ${what}.${dropped} ${NOT_UNDOABLE}: move-file with projectId "${file.projectId ?? '?'}" moves it back${crossTeam ? ' (without the dropped links)' : ''}.`,
  );
}

// --- versions ---------------------------------------------------------------

/** A saved version as `get-file-snapshots` lists it. */
export interface VersionRow {
  id: string;
  label: string;
  revn?: number;
  createdAt?: string;
  createdBy?: 'user' | 'system' | 'admin' | string;
  lockedBy?: string | null;
  profileId?: string;
  deletedAt?: string | null;
}

async function versionsOf(ctx: EngineContext, fileId: string): Promise<VersionRow[]> {
  const rows = await rpc(ctx)<VersionRow[]>('get-file-snapshots', { fileId });
  return [...(rows ?? [])].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function versionLine(v: VersionRow): string {
  const kind =
    v.createdBy === 'user'
      ? 'saved'
      : `automatic${v.deletedAt ? `, kept until ${when(v.deletedAt)}` : ''}`;
  return `"${v.label}" ${v.id} · ${when(v.createdAt)}${v.revn !== undefined ? ` · revn ${v.revn}` : ''} · ${kind}${v.lockedBy ? ' · locked' : ''}`;
}

/** `list_files({versionsOf})`: a file's saved and automatic versions, newest first. */
export async function versionsReport(ctx: EngineContext, fileId: string): Promise<string> {
  const list = await versionsOf(ctx, fileId);
  const saved = list.filter((v) => v.createdBy === 'user').length;
  return [
    `# Versions of file ${fileId}: ${saved} saved, ${list.length - saved} automatic (newest first)`,
    ...list.map(versionLine),
    ...(list.length ? [] : ['none yet']),
    `save: pages({fileId:"${fileId}", ops:[{op:"save-version", label:"…"}]}) · restore (replaces the file's content): {op:"restore-version", id, confirm:true}`,
  ].join('\n');
}

/** A version by id, or by its label when exactly one has it. */
function pickVersion(list: readonly VersionRow[], ref: string): VersionRow {
  const byId = list.find((v) => v.id === ref);
  if (byId) return byId;
  const byLabel = list.filter((v) => v.label === ref);
  if (byLabel.length === 1) return byLabel[0]!;
  throw new Error(
    byLabel.length
      ? `${byLabel.length} versions are labelled "${ref}": pass the id (${byLabel.map((v) => v.id).join(', ')}).`
      : `no version "${ref}" (list_files({versionsOf}) lists them).`,
  );
}

async function versionOp(op: Op, fileIdArg: string | undefined, dryRun: boolean | undefined) {
  const ids = await resolveIds({ fileId: fileIdArg });
  const token = await requireWriteToken(ids.fileId);
  const ctx = await engine(token);
  const call = rpc(ctx);
  const fileId = ids.fileId;
  if (op.op === 'save-version') {
    const label = text(op['label']);
    if (!label) return fail('pages: save-version needs a non-empty label.');
    if (dryRun) return ok(`pages: dry run: would save version "${label}" of file ${fileId}.`);
    const v = await call<VersionRow>('create-file-snapshot', { fileId, label });
    return ok(
      `pages: saved version "${v?.label ?? label}" ${v?.id ?? '?'} of file ${fileId}${v?.revn !== undefined ? ` at revn ${v.revn}` : ''}. restore-version {id, confirm:true} brings the file back to it; list_files({versionsOf}) lists the versions. ${NOT_UNDOABLE}: delete-version removes it.`,
    );
  }
  const ref = text(op['id']);
  if (!ref) return fail(`pages: ${op.op} needs id (a version id or its exact label).`);
  const list = await versionsOf(ctx, fileId);
  let v: VersionRow;
  try {
    v = pickVersion(list, ref);
  } catch (err) {
    return fail(`pages: ${op.op}: ${(err as Error).message}`);
  }
  if (op.op === 'rename-version') {
    const label = text(op['label']);
    if (!label) return fail('pages: rename-version needs a non-empty label.');
    if (dryRun) return ok(`pages: dry run: would rename version ${versionLine(v)} to "${label}".`);
    await call('update-file-snapshot', { fileId, id: v.id, label });
    return ok(
      `pages: renamed version ${v.id} "${v.label}" → "${label}". ${NOT_UNDOABLE}: rename-version again.`,
    );
  }
  if (op.op === 'lock-version' || op.op === 'unlock-version') {
    const lock = op.op === 'lock-version';
    if (v.createdBy !== 'user')
      return fail(`pages: ${op.op}: ${versionLine(v)} is automatic; only saved versions lock.`);
    if (lock === !!v.lockedBy)
      return ok(`pages: ${op.op}: version ${versionLine(v)} is already ${lock ? '' : 'un'}locked.`);
    if (dryRun)
      return ok(`pages: dry run: would ${lock ? '' : 'un'}lock version ${versionLine(v)}.`);
    await call(lock ? 'lock-file-snapshot' : 'unlock-file-snapshot', { fileId, id: v.id });
    return ok(
      `pages: ${lock ? 'locked' : 'unlocked'} version ${v.id} "${v.label}": ${lock ? "only its creator (this token's profile) can delete it or unlock it" : 'any editor can delete it'}. ${NOT_UNDOABLE}: ${lock ? 'unlock' : 'lock'}-version reverts it.`,
    );
  }
  if (op.op === 'delete-version') {
    if (v.createdBy !== 'user')
      return fail(
        `pages: delete-version: ${versionLine(v)} is automatic; Penpot removes those itself.`,
      );
    if (dryRun) return ok(`pages: dry run: would delete version ${versionLine(v)}.`);
    await call('delete-file-snapshot', { fileId, id: v.id });
    return ok(`pages: deleted version ${versionLine(v)}. ${NOT_UNDOABLE}.`);
  }
  // restore-version
  const file = await ctx.store.get(fileId as Uuid);
  const effect = `replaces the whole content of file "${file.name}" ${fileId} (now revn ${file.revn}) with version ${versionLine(v)}: every change made since leaves the file, for everyone who has it open`;
  if (op['confirm'] !== true)
    return fail(
      `pages: restore-version refused: it ${effect}. Penpot first keeps the current state as an automatic version (restorable for the team's retention period); to keep a named one, run save-version first. ${NOT_UNDOABLE}. Send confirm: true to restore.`,
    );
  if (dryRun) return ok(`pages: dry run: restore-version ${effect}.`);
  await defaultWriteQueue.run(fileId, () => call('restore-file-snapshot', { fileId, id: v.id }));
  ctx.store.invalidate(fileId as Uuid);
  noteAgentWrite(fileId, undefined, 'written', callTarget()?.at);
  // the automatic version Penpot made of the state before the restore
  const backup = (await versionsOf(ctx, fileId).catch(() => [] as VersionRow[])).find(
    (x) => x.createdBy !== 'user' && !list.some((o) => o.id === x.id),
  );
  return ok(
    `pages: restored file "${file.name}" ${fileId} to version "${v.label}" ${v.id}. ` +
      (backup
        ? `The state before it is the automatic version ${versionLine(backup)}: restore-version {id:"${backup.id}", confirm:true} goes back. `
        : '') +
      `${NOT_UNDOABLE}; read the file again before editing (earlier reads are of the replaced content).`,
  );
}
