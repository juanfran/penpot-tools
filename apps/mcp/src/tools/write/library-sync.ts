/**
 * `library` ops that sync copies across files, as the editor's "library
 * updated" notice: `consumers` (which files use this library, and what
 * changed since each synced), `sync-consumers` (push this library into
 * them: one atomic, undoable write per file) and `pull-updates` (this file
 * takes its libraries' updates). Each consumer write goes through
 * `runWrite` (preconditions, journal, text measurement) and is followed by
 * `update-file-library-sync-status`, so the notice goes away.
 */
import {
  ComponentError,
  fileLibraries,
  libraryFileReferences,
  mapLimit,
  markLibrarySynced,
  planLibrarySync,
  type LibraryClient,
  type LibrarySyncReport,
  type LinkedLibrary,
  type ReplicaFile,
  type Uuid,
  type WriteResult,
} from '@penpot-tools/penpot-edit';
import { engine, fontCatalog, type EngineContext } from '../../runtime.ts';
import { requireWriteToken } from '../../state.ts';
import { fail, ok, type ToolResult } from '../result.ts';
import { resolveIds, targetLine } from '../target.ts';
import { runWrite } from './run.ts';

/** The ops that act on several files; each goes alone in its call. */
export const SYNC_OPS = new Set(['consumers', 'sync-consumers', 'pull-updates']);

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

type Client = LibraryClient & EngineContext['client'];

function clientOf(ctx: EngineContext): Client {
  const c = ctx.client;
  if (!c.getFileLibraries || !c.rpc)
    throw new ComponentError('this Penpot client cannot list file libraries');
  return c as Client;
}

/**
 * Library replicas loaded once per call: every consumer links the same
 * library, and `store.get` costs a revision check per call.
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
  names
    .slice(0, max)
    .map((n) => `"${n}"`)
    .join(', ') + (names.length > max ? ` +${names.length - max} more` : '');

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

/** Plan one file's sync from `libraryIds` with every library it links loaded. */
async function planFor(
  ctx: EngineContext,
  load: (id: string) => Promise<ReplicaFile>,
  fileId: string,
  libraryIds: readonly string[],
) {
  const [file, linked] = await Promise.all([
    ctx.store.get(fileId as Uuid),
    fileLibraries(clientOf(ctx), fileId as Uuid),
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

/** Mark `fileId` synced with each library; failures become warning lines. */
async function markSynced(
  ctx: EngineContext,
  fileId: string,
  libs: ReadonlyArray<{ id: string; name: string }>,
): Promise<string[]> {
  const out: string[] = [];
  for (const l of libs) {
    try {
      await markLibrarySynced(clientOf(ctx), fileId as Uuid, l.id as Uuid);
    } catch (err) {
      out.push(
        `could not mark the file synced with "${l.name}" (${(err as Error).message}): Penpot may still offer that update`,
      );
    }
  }
  return out;
}

function textOf(r: ToolResult): string {
  return r.content
    .filter((c) => c.type === 'text')
    .map((c) => (c as { text: string }).text)
    .join('\n');
}

export async function runSyncOp(op: Op, args: SyncArgs): Promise<ToolResult> {
  if (op.op === 'consumers') return consumers(op, args);
  if (op.op === 'sync-consumers') return syncConsumers(op, args);
  return pullUpdates(op, args);
}

// ---------------------------------------------------------------------------

async function consumers(op: Op, args: SyncArgs): Promise<ToolResult> {
  const ids = await resolveIds({ fileId: args.fileId });
  const ctx = await engine();
  const client = clientOf(ctx);
  const load = libraryLoader(ctx);
  // Fetched, not the replica: the backend stamps a colour / typography's
  // `modifiedAt` when it saves it, which our own writes' replica cannot know.
  const [lib, refs] = await Promise.all([
    ctx.client.getFile(ids.fileId as Uuid),
    libraryFileReferences(client, ids.fileId as Uuid),
  ]);
  const head = `library consumers: ${libLabel(lib)} · ${plural(refs.length, 'file')} link it`;
  if (!refs.length)
    return ok(
      `${head}.\nA file uses a library once it is shared (Penpot: "Publish as library") and linked from that file's libraries.`,
    );
  const check = op['check'] === true;
  let stale = 0;
  const rows = await mapLimit(refs, PARALLEL, async (ref) => {
    const own = (await fileLibraries(client, ref.id)).find((l) => l.id === lib.id);
    const synced = time(own?.syncedAt);
    const changed = changedSince(lib, synced);
    let line = `- "${ref.name}" ${ref.id} · synced ${own?.syncedAt ?? 'never'} · `;
    line += changed.length
      ? `${plural(changed.length, 'library asset')} changed since: ${quoted(changed)}`
      : 'no library asset changed since';
    if (check) {
      try {
        const { plan } = await planFor(ctx, load, ref.id, [lib.id]);
        const r = plan.librarySync[0]!;
        line += `\n  ${plan.changes.length ? 'to sync' : 'nothing to sync'} ${reportLine(r)}`;
        if (plan.changes.length) stale++;
      } catch (err) {
        line += `\n  could not plan: ${(err as Error).message}`;
      }
    } else if (changed.length) stale++;
    return line;
  });
  return ok(
    [
      head,
      ...rows,
      check
        ? `${plural(stale, 'file')} to sync.`
        : 'Dates are a hint (an asset changed by a tool that does not record it is not listed): check:true plans each file; sync-consumers (dryRun:true first) writes them.',
    ].join('\n'),
  );
}

// ---------------------------------------------------------------------------

async function syncConsumers(op: Op, args: SyncArgs): Promise<ToolResult> {
  const ids = await resolveIds({ fileId: args.fileId });
  const ctx = await engine(await requireWriteToken());
  const client = clientOf(ctx);
  const load = libraryLoader(ctx);
  const lib = await load(ids.fileId);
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
        const marks = args.dryRun ? [] : await markSynced(ctx, ref.id, [lib]);
        const note = report.endsWith(': up to date') ? '' : ` (${report})`;
        const marked = args.dryRun || marks.length ? '' : ', marked synced';
        return [`## "${file.name}" ${file.id}: up to date${note}${marked}`, ...marks].join('\n');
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
        onResult: async (r) => {
          res = r;
          if (r.status === 'written') marks = await markSynced(ctx, ref.id, [lib]);
        },
        extra: () => [
          report,
          ...(res?.status === 'written'
            ? ['marked synced: its library-update notice is gone']
            : []),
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
  const plan = planLibrarySync(file, libs, {
    libraryIds: targets.map((l) => l.id),
    catalog: await fontCatalog(ctx, file.teamId),
  });
  const reports = plan.librarySync.map(reportLine);
  if (!plan.changes.length) {
    const marks = args.dryRun ? [] : await markSynced(ctx, file.id, targets);
    return ok(
      [
        `library pull-updates: nothing to update in ${libLabel(file)}${args.dryRun ? ' (dry run)' : ''}`,
        ...reports,
        ...(args.dryRun ? [] : ['marked synced: its library-update notice is gone']),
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
      if (r.status === 'written') marks = await markSynced(ctx, file.id, targets);
    },
    extra: () => [
      ...reports,
      ...(status === 'written' ? ['marked synced: its library-update notice is gone'] : []),
      ...marks,
    ],
  });
}
