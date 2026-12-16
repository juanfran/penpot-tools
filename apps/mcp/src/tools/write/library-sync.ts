/**
 * `library` ops on files rather than assets. Sync, as the editor's "library
 * updated" notice: `consumers` (which files use this library, and what
 * changed since each synced), `sync-consumers` (push this library into
 * them: one atomic, undoable write per file) and `pull-updates` (this file
 * takes its libraries' updates). Each consumer write goes through
 * `runWrite` (preconditions, journal, text measurement) and is followed by
 * `update-file-library-sync-status`, so the notice goes away. Sharing:
 * `publish` / `unpublish` (Penpot `set-file-shared`) and `link` / `unlink`
 * (a library in this file).
 */
import { UUID_RE } from '@penpot-tools/penpot-model';
import {
  ComponentError,
  fileLibraries,
  libraryFileReferences,
  linkLibrary,
  mapLimit,
  markLibrarySynced,
  planLibrarySync,
  planTokens,
  setFileShared,
  tokensSourceId,
  unlinkLibrary,
  type LibraryClient,
  type LibrarySyncReport,
  type LinkedLibrary,
  type ReplicaFile,
  type Uuid,
  type WriteResult,
} from '@penpot-tools/penpot-edit';
import { engine, fontCatalog, type EngineContext } from '../../runtime.ts';
import { requireWriteToken } from '../../state.ts';
import { fail, firstOf, ok, type ToolResult } from '../result.ts';
import { resolveIds, targetLine } from '../target.ts';
import { runWrite } from './run.ts';
import { callTarget } from '../../call-notices.ts';
import { noteAgentWrite } from '../../session.ts';

/** The ops on files (not assets); each goes alone in its call. */
export const SYNC_OPS = new Set([
  'consumers',
  'sync-consumers',
  'pull-updates',
  'publish',
  'unpublish',
  'link',
  'unlink',
]);

/** Consumer files planned / written at once. */
const PARALLEL = 4;

type Op = { op: string } & Record<string, unknown>;

interface SyncArgs {
  fileId?: string;
  pageId?: string;
  dryRun?: boolean;
  screenshot?: boolean;
  basedOn?: number;
}

/** A library as loaded for a sync: its revision then, checked before marking. */
type LoadedLib = { id: string; name: string; revn?: number };

type Client = LibraryClient & EngineContext['client'];

function clientOf(ctx: EngineContext): Client {
  const c = ctx.client;
  if (!c.getFileLibraries || !c.rpc)
    throw new ComponentError('this Penpot client cannot list file libraries');
  return c as Client;
}

/**
 * Library replicas loaded once per call: every consumer links the same
 * library, and `store.get` costs a revision check per call. The store's
 * copy is the server's: after a write that changes a colour, typography or
 * component, `executeWrite` leaves it to be refetched (the backend stamps
 * their `modifiedAt`, which the typography sync merges into texts).
 */
function libraryLoader(ctx: EngineContext) {
  const cache = new Map<string, Promise<ReplicaFile>>();
  return (id: string) => {
    let p = cache.get(id);
    if (!p) cache.set(id, (p = ctx.store.get(id as Uuid)));
    return p;
  };
}

const time = (v: unknown): number | undefined => {
  if (v instanceof Date) return v.getTime();
  if (typeof v !== 'string' && typeof v !== 'number') return undefined;
  const t = typeof v === 'number' ? v : Date.parse(v);
  return Number.isFinite(t) ? t : undefined;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const quoted = (names: readonly string[], max = 6) =>
  firstOf(
    names.map((n) => `"${n}"`),
    max,
  );

type Assets = Record<string, Record<string, unknown>>;

/** Assets of `lib` changed after `since` (Penpot's notice compares these dates). */
function changedSince(lib: ReplicaFile, since: number | undefined): string[] {
  const data = lib.data as unknown as Record<string, Assets | undefined>;
  const out: string[] = [];
  for (const kind of ['components', 'colors', 'typographies'] as const)
    for (const a of Object.values(data[kind] ?? {})) {
      const t = time(a['modifiedAt']);
      if (t !== undefined && (since === undefined || t > since))
        out.push(`${String(a['name'] ?? a['id'])}${a['deleted'] ? ' (deleted)' : ''}`);
    }
  return out;
}

/** One line of what a library's sync changes in a file. */
export function reportLine(r: LibrarySyncReport): string {
  const parts = [
    ...(r.copies.length
      ? [
          `${plural(r.copies.length, 'copy', 'copies')}${r.components.length ? ` of ${quoted(r.components)}` : ''}`,
        ]
      : []),
    ...(r.colors ? [plural(r.colors, 'colour use')] : []),
    ...(r.typographies ? [plural(r.typographies, 'typography use')] : []),
    ...(r.detached ? [`${r.detached} detached (asset gone from the library)`] : []),
    ...(r.deleted.length ? [`deleted in the library: ${quoted(r.deleted)}`] : []),
    ...(r.missing
      ? [`${plural(r.missing, 'copy', 'copies')} of components gone, left as they are`]
      : []),
  ];
  return `from "${r.libraryName}": ${parts.length ? parts.join(' · ') : 'up to date'}`;
}

const libLabel = (l: { id: string; name: string }) => `"${l.name}" ${l.id}`;

/**
 * Plan one file's sync from `libraryIds` with every library it links loaded
 * (`known`: its `fileLibraries`, when the caller has them).
 */
async function planFor(
  ctx: EngineContext,
  load: (id: string) => Promise<ReplicaFile>,
  fileId: string,
  libraryIds: readonly string[],
  known?: Awaited<ReturnType<typeof fileLibraries>>,
) {
  const [file, linked] = await Promise.all([
    ctx.store.get(fileId as Uuid),
    known ?? fileLibraries(clientOf(ctx), fileId as Uuid),
  ]);
  const libs = await Promise.all(linked.map((l) => load(l.id)));
  const plan = planLibrarySync(file, libs, {
    libraryIds: libraryIds as Uuid[],
    catalog: await fontCatalog(ctx, file.teamId),
  });
  return { file, linked, plan };
}

/** The page a diff is mostly on (for the target line and the screenshot). */
function pageOfPlan(file: ReplicaFile, diff: ReadonlyArray<{ pageId?: string }>): string {
  return (diff.find((d) => d.pageId)?.pageId ?? file.data.pages[0]) as string;
}

/**
 * Mark `fileId` synced with each library; failures become warning lines. A
 * library whose revision moved since it was loaded for the sync is not
 * marked: the file did not get what changed meanwhile, so Penpot's notice
 * must keep offering it.
 */
async function markSynced(
  ctx: EngineContext,
  fileId: string,
  libs: readonly LoadedLib[],
): Promise<string[]> {
  const out: string[] = [];
  for (const l of libs) {
    try {
      if (l.revn !== undefined) {
        const now = (await ctx.client.getRevision(l.id as Uuid)).revn;
        if (now !== l.revn) {
          out.push(
            `not marked synced with "${l.name}": it changed while this ran (revn ${l.revn} → ${now}), so Penpot keeps offering its update; sync again to take it`,
          );
          continue;
        }
      }
      await markLibrarySynced(clientOf(ctx), fileId as Uuid, l.id as Uuid);
    } catch (err) {
      out.push(
        `could not mark the file synced with "${l.name}" (${(err as Error).message}): Penpot may still offer that update`,
      );
    }
  }
  return out;
}

/** The "marked synced" line, when every library was. */
const marked = (libs: readonly LoadedLib[], marks: readonly string[]) =>
  marks.length ? [] : libs.length ? ['marked synced: its library-update notice is gone'] : [];

function textOf(r: ToolResult): string {
  return r.content
    .filter((c) => c.type === 'text')
    .map((c) => (c as { text: string }).text)
    .join('\n');
}

export async function runSyncOp(op: Op, args: SyncArgs): Promise<ToolResult> {
  switch (op.op) {
    case 'consumers': {
      const ids = await resolveIds({ fileId: args.fileId });
      return ok(await consumersReport(await engine(), ids.fileId, op['check'] === true));
    }
    case 'sync-consumers':
      return syncConsumers(op, args);
    case 'pull-updates':
      return pullUpdates(op, args);
    case 'publish':
    case 'unpublish':
      return publish(op, args);
    default:
      return linkOp(op, args);
  }
}

// ---------------------------------------------------------------------------

/**
 * The files linking `libraryId`, when each synced and what changed since
 * (read-only: `library` consumers and `list_files({consumersOf})`).
 */
export async function consumersReport(
  ctx: EngineContext,
  libraryId: string,
  check: boolean,
): Promise<string> {
  const client = clientOf(ctx);
  const load = libraryLoader(ctx);
  // Fetched, not the replica: the server's `modifiedAt` stamps are what
  // Penpot's notice compares.
  const [lib, refs] = await Promise.all([
    ctx.client.getFile(libraryId as Uuid),
    libraryFileReferences(client, libraryId as Uuid),
  ]);
  const head = `library consumers: ${libLabel(lib)} · ${plural(refs.length, 'file')} link it`;
  if (!refs.length)
    return `${head}.\nA file uses a library once it is published (library publish) and linked from that file (library link).`;
  let stale = 0;
  const rows = await mapLimit(refs, PARALLEL, async (ref) => {
    const linked = await fileLibraries(client, ref.id);
    const own = linked.find((l) => l.id === lib.id);
    const synced = time(own?.syncedAt);
    const changed = changedSince(lib, synced);
    let line = `- "${ref.name}" ${ref.id} · synced ${own?.syncedAt ?? 'never'} · `;
    line += changed.length
      ? `${plural(changed.length, 'library asset')} changed since: ${quoted(changed)}`
      : 'no library asset changed since';
    if (check) {
      try {
        const { plan } = await planFor(ctx, load, ref.id, [lib.id], linked);
        const r = plan.librarySync[0]!;
        line += `\n  ${plan.changes.length ? 'to sync' : 'nothing to sync'} ${reportLine(r)}`;
        if (plan.changes.length) stale++;
      } catch (err) {
        line += `\n  could not plan: ${(err as Error).message}`;
      }
    } else if (changed.length) stale++;
    return line;
  });
  return [
    head,
    ...rows,
    check
      ? `${plural(stale, 'file')} to sync.`
      : 'Dates are a hint (an asset changed by a tool that does not record it is not listed): library consumers with check:true plans each file; library sync-consumers (dryRun:true first) writes them.',
  ].join('\n');
}

// ---------------------------------------------------------------------------

async function syncConsumers(op: Op, args: SyncArgs): Promise<ToolResult> {
  const ids = await resolveIds({ fileId: args.fileId });
  // marking a file synced needs edit rights on the library too: checked once, here
  const ctx = await engine(await requireWriteToken(ids.fileId));
  const client = clientOf(ctx);
  const load = libraryLoader(ctx);
  const lib = await load(ids.fileId);
  const libAt: LoadedLib = { id: lib.id, name: lib.name, revn: lib.revn };
  const refs = await libraryFileReferences(client, lib.id);
  const wanted = op['files'] as string[] | undefined;
  const unknown = (wanted ?? []).filter((f) => !refs.some((r) => r.id === f));
  if (unknown.length)
    return fail(
      `library sync-consumers: ${unknown.join(', ')} ${unknown.length === 1 ? 'does' : 'do'} not link ${libLabel(lib)}; library consumers lists the files that do.`,
    );
  const targets = wanted ? refs.filter((r) => wanted.includes(r.id)) : refs;
  if (!targets.length) return ok(`library sync-consumers: no file links ${libLabel(lib)}.`);
  const label = 'library sync-consumers';
  let written = 0;
  let failed = 0;
  let upToDate = 0;
  const notes: string[] = [];
  if (args.screenshot)
    notes.push('screenshot: not taken for several files (pull-updates takes one)');
  const sections = await mapLimit(targets, PARALLEL, async (ref): Promise<string> => {
    try {
      await requireWriteToken(ref.id);
      const { file, plan } = await planFor(ctx, load, ref.id, [lib.id]);
      const report = reportLine(plan.librarySync[0]!);
      if (!plan.changes.length) {
        upToDate++;
        const marks = args.dryRun ? [] : await markSynced(ctx, ref.id, [libAt]);
        const note = report.endsWith(': up to date') ? '' : ` (${report})`;
        const mark = args.dryRun || marks.length ? '' : ', marked synced';
        return [`## "${file.name}" ${file.id}: up to date${note}${mark}`, ...marks].join('\n');
      }
      let res: WriteResult | undefined;
      let marks: string[] = [];
      const pageId = pageOfPlan(file, plan.diff);
      const out = await runWrite({
        tool: label,
        ctx,
        fileId: ref.id,
        pageId,
        base: file,
        plan,
        dryRun: args.dryRun,
        targetLine: targetLine(file, pageId, { from: 'args', selection: undefined }),
        fanOut: true,
        onResult: async (r) => {
          res = r;
          if (r.status === 'written') marks = await markSynced(ctx, ref.id, [libAt]);
        },
        extra: () => [
          report,
          ...(res?.status === 'written' ? marked([libAt], marks) : []),
          ...marks,
        ],
      });
      if (out.isError) failed++;
      else if (res?.status === 'written') written++;
      return `## "${file.name}" ${file.id}\n${textOf(out)}`;
    } catch (err) {
      failed++;
      return `## "${ref.name}" ${ref.id}: not synced: ${(err as Error).message}`;
    }
  });
  const passOn = await libraryConsumersOf(ctx, targets);
  const summary = args.dryRun
    ? `${label}: dry run on ${plural(targets.length, 'file')} linking ${libLabel(lib)} (${targets.length - upToDate - failed} to sync, ${upToDate} up to date${failed ? `, ${failed} failed` : ''}); nothing written`
    : `${label}: ${libLabel(lib)} → ${plural(targets.length, 'file')}: ${written} written, ${upToDate} up to date${failed ? `, ${failed} NOT synced (see below)` : ''}. Each write has its own writeId (undo per file).`;
  const lines = [
    summary,
    ...notes,
    ...sections,
    ...(passOn.length
      ? [
          `next: ${quoted(passOn)} ${passOn.length === 1 ? 'is a library' : 'are libraries'} with consumers of ${passOn.length === 1 ? 'its' : 'their'} own: library({ops:[{op:'sync-consumers'}], fileId}) on ${passOn.length === 1 ? 'it' : 'each'} passes the update on.`,
        ]
      : []),
  ];
  const nothing = failed === targets.length;
  return {
    content: [{ type: 'text', text: lines.join('\n') }],
    ...(nothing ? { isError: true } : {}),
  };
}

/** Synced consumers that are libraries used by other files (the update goes on from them). */
async function libraryConsumersOf(
  ctx: EngineContext,
  files: ReadonlyArray<{ id: Uuid; name: string }>,
): Promise<string[]> {
  const used = await mapLimit(files, PARALLEL, async (f) => {
    try {
      return (await libraryFileReferences(clientOf(ctx), f.id)).length ? f.name : undefined;
    } catch {
      return undefined;
    }
  });
  return used.filter((n): n is string => !!n);
}

// ---------------------------------------------------------------------------

async function pullUpdates(op: Op, args: SyncArgs): Promise<ToolResult> {
  const ids = await resolveIds({ fileId: args.fileId, pageId: args.pageId });
  const ctx = await engine(await requireWriteToken(ids.fileId));
  const load = libraryLoader(ctx);
  const file = await ctx.store.get(ids.fileId as Uuid);
  const linked = await fileLibraries(clientOf(ctx), file.id);
  if (!linked.length) return fail(`library pull-updates: file ${libLabel(file)} uses no library.`);
  let targets: LinkedLibrary[] = linked;
  const want = op['library'];
  if (typeof want === 'string') {
    const hit = linked.filter((l) => l.id === want || l.name === want);
    if (hit.length !== 1)
      return fail(
        `library pull-updates: "${want}" is ${hit.length ? 'ambiguous' : 'not a library of this file'}; its libraries: ${linked.map(libLabel).join(', ')}.`,
      );
    targets = hit;
  }
  const libs = await Promise.all(linked.map((l) => load(l.id)));
  const at: LoadedLib[] = targets.map((t) => ({
    id: t.id,
    name: t.name,
    revn: libs.find((l) => l.id === t.id)?.revn,
  }));
  const plan = planLibrarySync(file, libs, {
    libraryIds: targets.map((l) => l.id),
    catalog: await fontCatalog(ctx, file.teamId),
  });
  const reports = plan.librarySync.map(reportLine);
  if (!plan.changes.length) {
    const marks = args.dryRun ? [] : await markSynced(ctx, file.id, at);
    return ok(
      [
        `library pull-updates: nothing to update in ${libLabel(file)}${args.dryRun ? ' (dry run)' : ''}`,
        ...reports,
        ...(args.dryRun ? [] : marked(at, marks)),
        ...marks,
      ].join('\n'),
    );
  }
  let status: WriteResult['status'];
  let marks: string[] = [];
  const pageId =
    ids.pageId && file.data.pagesIndex[ids.pageId as Uuid]
      ? ids.pageId
      : pageOfPlan(file, plan.diff);
  return runWrite({
    tool: 'library pull-updates',
    ctx,
    fileId: file.id,
    pageId,
    base: file,
    plan,
    dryRun: args.dryRun,
    screenshot: args.screenshot,
    basedOn: args.basedOn,
    targetLine: targetLine(file, pageId, ids),
    onResult: async (r) => {
      status = r.status;
      if (r.status === 'written') marks = await markSynced(ctx, file.id, at);
    },
    extra: () => [...reports, ...(status === 'written' ? marked(at, marks) : []), ...marks],
  });
}

// ---------------------------------------------------------------------------

/** `publish` / `unpublish` the call's file as a shared library. */
async function publish(op: Op, args: SyncArgs): Promise<ToolResult> {
  const ids = await resolveIds({ fileId: args.fileId });
  const ctx = await engine(await requireWriteToken(ids.fileId));
  const client = clientOf(ctx);
  const file = await ctx.store.get(ids.fileId as Uuid);
  const label = `library ${op.op}`;
  if (op.op === 'publish') {
    if (args.dryRun) return ok(`${label}: dry run: would share ${libLabel(file)} as a library.`);
    await setFileShared(client, file.id);
    noteAgentWrite(file.id, undefined, 'written', callTarget()?.at);
    return ok(
      `${label}: ${libLabel(file)} is a shared library: other files of the team can link it (library link) and use its components, colours and typographies.`,
    );
  }
  if (!(await sharedFiles(client, file.teamId)).some((f) => f.id === file.id))
    return ok(`${label}: ${libLabel(file)} is not a shared library: nothing to unpublish.`);
  const users = await libraryFileReferences(client, file.id);
  const list = users.map(libLabel).join(', ');
  const what = users.length
    ? `${plural(users.length, 'file')} using it (${list}) get a local copy of the components, colours and typographies they use from it (and its tokens where it is their source) and are unlinked: Penpot absorbs it into each. This cannot be undone (not in the undo journal)`
    : 'no file links it';
  if (args.dryRun) return ok(`${label}: dry run: would stop sharing ${libLabel(file)}; ${what}.`);
  if (users.length && op['force'] !== true)
    return fail(`${label}: ${libLabel(file)} is in use: ${what}. Send force:true to unpublish.`);
  await setFileShared(client, file.id, false);
  noteAgentWrite(file.id, undefined, 'written', callTarget()?.at);
  // the backend rewrote every consumer (and the library's flag)
  for (const u of users) ctx.store.invalidate(u.id);
  ctx.store.invalidate(file.id);
  return ok(
    `${label}: ${libLabel(file)} is no longer a shared library${users.length ? `; ${plural(users.length, 'file')} absorbed its assets and ${users.length === 1 ? 'was' : 'were'} unlinked (not undoable): ${list}` : ''}.`,
  );
}

/** The team's shared libraries (`get-team-shared-files`). */
async function sharedFiles(
  client: ReturnType<typeof clientOf>,
  teamId: string | undefined,
): Promise<Array<{ id: string; name: string }>> {
  const rows =
    (await client.rpc<Array<Record<string, unknown>> | null>('get-team-shared-files', {
      teamId,
    })) ?? [];
  return rows.map((f) => ({ id: String(f['id']), name: String(f['name']) }));
}

/**
 * What in `file` refers to library `libId`: copies of its components (their
 * heads), and the other layers whose fills, strokes or texts use its colours
 * / typographies (`positionData` repeats the text's: not looked at).
 */
function libraryUses(file: ReplicaFile, libId: string): { copies: number; layers: number } {
  let copies = 0;
  let layers = 0;
  const refers = (v: unknown): boolean => {
    if (Array.isArray(v)) return v.some(refers);
    if (!v || typeof v !== 'object') return false;
    return Object.entries(v).some(([k, x]) =>
      k.endsWith('RefFile') ? x === libId : k !== 'positionData' && refers(x),
    );
  };
  for (const page of Object.values(file.data.pagesIndex)) {
    const objects = (page.objects ?? {}) as unknown as Record<string, Record<string, unknown>>;
    const inCopy = new Set<string>();
    const mark = (id: string) => {
      inCopy.add(id);
      for (const k of (objects[id]?.['shapes'] as string[] | undefined) ?? []) mark(k);
    };
    const heads = new Set(
      Object.keys(objects).filter(
        (id) => objects[id]!['componentId'] && objects[id]!['componentFile'] === libId,
      ),
    );
    const nested = (id: string): boolean => {
      for (let p = objects[id]?.['parentId'] as string | undefined; p && p !== id; ) {
        if (heads.has(p)) return true;
        const up = objects[p]?.['parentId'] as string | undefined;
        p = up === p ? undefined : up;
      }
      return false;
    };
    for (const id of heads)
      if (!nested(id)) {
        copies++;
        mark(id);
      }
    // the layers of those copies use its assets as their main does: not counted again
    for (const [id, s] of Object.entries(objects)) if (!inCopy.has(id) && refers(s)) layers++;
  }
  return { copies, layers };
}

/** `link` / `unlink` a library in the call's file. */
async function linkOp(op: Op, args: SyncArgs): Promise<ToolResult> {
  const ids = await resolveIds({ fileId: args.fileId });
  const ctx = await engine(await requireWriteToken(ids.fileId));
  const client = clientOf(ctx);
  const file = await ctx.store.get(ids.fileId as Uuid);
  const label = `library ${op.op}`;
  const want = String(op['library'] ?? '');
  const linked = await fileLibraries(client, file.id);
  if (op.op === 'unlink') {
    const hit = linked.filter((l) => !l.indirect && (l.id === want || l.name === want));
    if (hit.length !== 1)
      return fail(
        `${label}: "${want}" is ${hit.length ? 'ambiguous' : 'not linked to this file'}; its libraries: ${linked.map(libLabel).join(', ') || 'none'}.`,
      );
    const lib = hit[0]!;
    const uses = libraryUses(file, lib.id);
    const parts = [
      ...(uses.copies ? [`${plural(uses.copies, 'copy', 'copies')} of its components`] : []),
      ...(uses.layers ? [`${plural(uses.layers, 'layer')} with its colours / typographies`] : []),
    ];
    const keep = parts.length
      ? ` What uses it stays (${parts.join(', ')}): copies show as from a missing library, colours and typographies keep their values.`
      : '';
    // Penpot's libraries dialog: unlinking the tokens source makes the file
    // its own source again. Switched first (a write, undoable), so a refused
    // switch leaves the link in place.
    let switched: ToolResult | undefined;
    if (tokensSourceId(file) === lib.id) {
      const catalog = await fontCatalog(ctx, file.teamId);
      const pageId = file.data.pages[0]!;
      switched = await runWrite({
        tool: 'library',
        ctx,
        fileId: file.id,
        pageId,
        base: file,
        plan: planTokens(file, { op: 'set-source', library: null }, { catalog }),
        dryRun: args.dryRun,
        basedOn: args.basedOn,
        targetLine: targetLine(file, pageId, ids),
      });
      if (switched.isError) return switched;
    }
    const tokens = switched
      ? ` It was the file's tokens source: the file uses its own tokens again (${args.dryRun ? 'would be written' : 'written first, undoable with undo; the link itself is not'}):\n${textOf(switched)}`
      : '';
    if (args.dryRun)
      return ok(
        `${label}: dry run: would unlink ${libLabel(lib)} from ${libLabel(file)}.${keep}${tokens}`,
      );
    await unlinkLibrary(client, file.id, lib.id);
    noteAgentWrite(file.id, undefined, 'written', callTarget()?.at);
    return ok(`${label}: ${libLabel(lib)} unlinked from ${libLabel(file)}.${keep}${tokens}`);
  }
  // only a direct link counts: one used through another library is linked directly
  if (linked.some((l) => !l.indirect && (l.id === want || l.name === want)))
    return ok(`${label}: "${want}" is already a library of ${libLabel(file)}.`);
  const byId = UUID_RE.test(want);
  const shared = await sharedFiles(client, file.teamId);
  const hit = shared.filter((f) => (byId ? f.id === want.toLowerCase() : f.name === want));
  if (hit.length !== 1)
    return fail(
      `${label}: ${hit.length ? `"${want}" names ${hit.length} shared libraries: pass its id` : `no shared library of the team ${byId ? 'has the id' : 'is named'} "${want}" (library publish shares a file)`}; shared: ${shared.map((f) => `"${f.name}" ${f.id}`).join(', ') || 'none'}.`,
    );
  const lib = hit[0]!;
  if (lib.id === file.id) return fail(`${label}: a file cannot be linked to itself.`);
  if (args.dryRun)
    return ok(`${label}: dry run: would link ${libLabel(lib)} to ${libLabel(file)}.`);
  await linkLibrary(client, file.id, lib.id as Uuid);
  noteAgentWrite(file.id, undefined, 'written', callTarget()?.at);
  return ok(
    `${label}: ${libLabel(lib)} linked to ${libLabel(file)}: its components instantiate here (components instantiate, libraryFileId) and its colours / typographies apply; library pull-updates brings its later changes.`,
  );
}
