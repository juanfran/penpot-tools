/**
 * Engine notices of one tool call: what the Penpot client warned about while
 * the call ran, and the files the call read whose team uses a Penpot feature
 * penpot-tools does not know. `guard` runs every handler in its own scope
 * and attaches the notices to that call's result (write tools fold them into
 * their `warnings` list with {@link takeCallNotices}).
 *
 * Deduplicated per call: one line per set of unknown features (naming the
 * files), each client warning once. Repeated on every call that reads such a
 * file, since the agent may act on any of those results. Other client
 * warnings fire once per client: they reach the call that raised them, or,
 * raised outside any call, the next call that uses the same client
 * (instance + token; see {@link noteClientUsed}).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ClientWarning, ReplicaFile } from '@penpot-tools/penpot-edit';

/** How to ask about one file the call read. */
export interface FileNoticeSource {
  /**
   * Unknown features of the file or its team (`PenpotClient.unknownFeatures`),
   * or undefined when the client cannot tell (then the client's own warning
   * message is told instead).
   */
  unknownFeatures(): string[] | undefined;
  /** The file's name, when known. */
  name(): string | undefined;
  /** The file as this server holds it now (after the call's write too), when it does. */
  file?(): ReplicaFile | undefined;
}

class CallNotes {
  readonly files = new Map<string, FileNoticeSource>();
  /** The same, kept once the notices are taken (see {@link callFiles}). */
  readonly read = new Map<string, FileNoticeSource>();
  readonly warnings = new Set<string>();
  /** Lines already taken: never told twice in one call. */
  readonly told = new Set<string>();
  /** Queues of the clients this call used: their warnings raised outside any call. */
  readonly queues = new Set<Set<string>>();
  /** The file the call resolved and where it came from (`tools/target.ts`). */
  target: CallTarget | undefined;
}

/** What a call acts on, for errors that name it and for the session's working file. */
export interface CallTarget {
  fileId: string;
  from: 'args' | 'selection' | 'markup' | 'session';
  why?: 'written' | 'created' | 'read';
  /** The viewer selection as read by the call. */
  selection?: { fileId: string; pageId?: string };
  /** When the call resolved its target: its write is dated then (`session.ts`). */
  at?: number;
}

/** Why calls without fileId use the session's file. */
export const sessionWhy = (why: CallTarget['why']) =>
  why === 'created'
    ? 'created by create-file'
    : why === 'read'
      ? 'the last file this session named'
      : 'the file this session last wrote to';

/** `(fileId given)`, `(session file: …)`, `(viewer selection)`, `(markup header)`. */
export function sourceText(t: Pick<CallTarget, 'from' | 'why'>): string {
  if (t.from === 'args') return 'fileId given';
  if (t.from === 'markup') return 'markup header';
  if (t.from === 'selection') return 'viewer selection';
  return `session file: ${sessionWhy(t.why)}`;
}

const scope = new AsyncLocalStorage<CallNotes>();
/** Client warnings raised outside any call by a client without its own queue: told on the next call. */
const pending = new Set<string>();

/** Run `fn` as one tool call; its notices are read with {@link takeCallNotices}. */
export function withCallNotices<T>(fn: () => Promise<T>): Promise<T> {
  return scope.run(new CallNotes(), fn);
}

/** Identity of the current tool call (undefined outside one), to keep per-call state by. */
export function currentCall(): object | undefined {
  return scope.getStore();
}

/** The current call acts on this file (set when its target is resolved). */
export function noteCallTarget(t: CallTarget): void {
  const notes = scope.getStore();
  if (notes) notes.target = t;
}

export function callTarget(): CallTarget | undefined {
  return scope.getStore()?.target;
}

/** A line for the current call's warnings (a target note: the file it acts on is not the viewer's, …). */
export function noteCallWarning(message: string): void {
  scope.getStore()?.warnings.add(message);
}

/** The current call read `fileId`. */
export function noteFileRead(fileId: string, source: FileNoticeSource): void {
  const notes = scope.getStore();
  notes?.files.set(fileId, source);
  notes?.read.set(fileId, source);
}

/** The files the current call read, as this server holds them now. */
export function callFiles(): ReplicaFile[] {
  return [...(scope.getStore()?.read.values() ?? [])].flatMap((s) => s.file?.() ?? []);
}

/**
 * The current call uses the client whose out-of-call warnings go to `queue`
 * (the `queue` it passes to {@link noteClientWarning}): the call tells them.
 */
export function noteClientUsed(queue: Set<string>): void {
  scope.getStore()?.queues.add(queue);
}

/**
 * A Penpot client warning. An unknown feature is told through the file it
 * belongs to (it is in `unknownFeatures` from now on), unless the client
 * cannot list them; anything else as is. Raised outside any call, it waits
 * in `queue` (the client's own, see {@link noteClientUsed}) or, without
 * one, for the next call of any client.
 */
export function noteClientWarning(
  message: string,
  warning: ClientWarning,
  file?: (fileId: string) => FileNoticeSource,
  queue?: Set<string>,
): void {
  const notes = scope.getStore();
  if (warning.kind === 'unknown-feature' && file && notes) {
    const src = file(warning.fileId);
    if (src.unknownFeatures() !== undefined) {
      if (!notes.files.has(warning.fileId)) notes.files.set(warning.fileId, src);
      return;
    }
  }
  (notes?.warnings ?? queue ?? pending).add(message);
}

/** The line about files whose team uses features penpot-tools does not know. */
export function unknownFeaturesLine(files: readonly string[], features: readonly string[]): string {
  const which = files.length === 1 ? `file ${files[0]}` : `files ${files.join(', ')}`;
  const one = features.length === 1;
  const list = features.map((f) => `"${f}"`).join(', ');
  return (
    `${which}: its Penpot team uses feature${one ? '' : 's'} ${list} unknown to penpot-tools ` +
    `(a newer Penpot?): data that depends on ${one ? 'it' : 'them'} may be missing from what this ` +
    'call read and may not be preserved by writes; check the result in Penpot.'
  );
}

/**
 * The current call's notices, removed from it (a second take returns only
 * what was not told yet). Includes the warnings raised outside any call.
 */
export function takeCallNotices(): string[] {
  const notes = scope.getStore();
  const out: string[] = [];
  if (notes) {
    const byFeatures = new Map<string, { features: string[]; files: string[] }>();
    for (const [fileId, src] of notes.files) {
      const features = src.unknownFeatures();
      if (!features?.length) continue;
      const key = features.join('\n');
      let group = byFeatures.get(key);
      if (!group) byFeatures.set(key, (group = { features, files: [] }));
      const name = src.name();
      group.files.push(name ? `"${name}" (${fileId})` : fileId);
    }
    notes.files.clear();
    for (const g of byFeatures.values()) out.push(unknownFeaturesLine(g.files, g.features));
    out.push(...notes.warnings);
    notes.warnings.clear();
    for (const q of notes.queues) {
      out.push(...q);
      q.clear();
    }
  }
  out.push(...pending);
  pending.clear();
  if (!notes) return out;
  const fresh = out.filter((l) => !notes.told.has(l));
  for (const l of fresh) notes.told.add(l);
  return fresh;
}
