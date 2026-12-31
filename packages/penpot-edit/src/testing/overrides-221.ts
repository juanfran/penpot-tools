/**
 * What Penpot 2.21 refuses in the component overrides of a file it validates
 * (`files/validate.cljc`: `check-no-swap-slot`, `check-not-swapped`,
 * `check-ref-component-id`, `check-ref-in-near-main`, `check-no-duplicate-ref`,
 * `check-valid-touched`), one line per problem.
 */
import {
  findContentRef,
  findRefShape,
  hasSwapGroup,
  inCopy,
  isInstanceHead,
  libraryMap,
  SWAP_SLOT_PREFIX,
  touchedOf,
  type Objects,
  type ShapeRecord,
} from '../components/model.ts';
import { textOverrides } from '../apply/text-overrides.ts';
import { OVERRIDES_MIGRATION } from '../client/save-command.ts';
import type { ReplicaFile } from '../types.ts';

/** `file` as Penpot 2.21 reads it, when it holds no swap and no text override yet. */
export function as221<T extends ReplicaFile>(file: T): T {
  return { ...file, migrations: [OVERRIDES_MIGRATION] };
}

const LEGACY = ['text-content-attribute', 'text-content-structure'];

export function overrideProblems221(file: ReplicaFile, libraries: ReplicaFile[] = []): string[] {
  const libs = libraryMap(file, libraries);
  const out: string[] = [];
  for (const pageId of file.data.pages) {
    const objects = file.data.pagesIndex[pageId]!.objects as unknown as Objects;
    for (const s of Object.values(objects)) {
      const bad = (what: string) => out.push(`${what}: "${String(s.name)}" ${s.id}`);
      const touched = touchedOf(s);
      if (touched.some((t) => t.startsWith(SWAP_SLOT_PREFIX))) bad('misplaced-slot');
      if (touched.some((t) => LEGACY.includes(t))) bad('legacy-text-touched');
      if (textOverrides(touched).size && !touched.includes('content-group'))
        bad('invalid-text-touched');
      if (!inCopy(s)) continue;
      const refs = ((s['shapes'] as string[] | undefined) ?? [])
        .map((id) => objects[id]?.shapeRef)
        .filter(Boolean);
      if (new Set(refs).size !== refs.length) bad('duplicate-ref');
      const parent = objects[s.parentId as string] as ShapeRecord | undefined;
      if (hasSwapGroup(s) && !(isInstanceHead(s) && inCopy(parent))) bad('misplaced-swap-group');
      const ref = findRefShape(libs, objects, s)?.shape;
      if (!ref) {
        bad('ref-shape-not-found');
        continue;
      }
      if (isInstanceHead(s) !== isInstanceHead(ref)) bad('ref-shape-is-head');
      if (!inCopy(parent)) continue;
      if (isInstanceHead(s) && !hasSwapGroup(s) && s.componentId !== ref.componentId)
        bad('component-id-mismatch');
      const near = findContentRef(libs, objects, parent!)?.shape;
      if (near && !((near['shapes'] as unknown[]) ?? []).includes(s.shapeRef))
        bad('ref-not-in-near-main');
    }
  }
  return out;
}
