/**
 * One pass over a scratch copy of the replica that gives everything a write
 * needs before it is sent: the resulting file (dryRun preview, new replica),
 * the inverse (journal / undo), what Penpot would skip, data-loss hazards and
 * structural problems of the result.
 */
import { shareFile } from './clone-file.ts';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges, type ApplyReport } from './apply/index.ts';
import { containerObjects } from './apply/shapes.ts';
import { cleanPath, componentFullName, componentsOf } from './components/model.ts';
import { setsInGroup } from './apply/tokens.ts';
import { ROOT_ID, type Objects } from './apply/util.ts';
import { InverseBuilder } from './inverse.ts';
import type { PlanIntent, ReplicaFile, Uuid } from './types.ts';

export interface Simulation {
  post: ReplicaFile;
  inverse: Change[];
  /** State the inverse cannot restore exactly. */
  inexact: string[];
  report: ApplyReport;
  /** Changes that would silently lose data (Penpot quirks). The write must be refused. */
  hazards: string[];
  /** Structural problems in the result (dangling parents, children listed twice…). */
  structure: string[];
}

type Rec = Record<string, unknown>;

export interface SimulateOptions {
  /** Removals the plan declares as intended (not reported as hazards). */
  intents?: readonly PlanIntent[];
}

export function simulate(
  file: ReplicaFile,
  changes: readonly Change[],
  opts: SimulateOptions = {},
): Simulation {
  const post = shareFile(file);
  const builder = new InverseBuilder(file);
  const hazards: string[] = [];
  const report: ApplyReport = { skipped: [], approximate: [] };
  // set-token-set without tokens empties a set; only a hazard if the batch
  // does not put those tokens back afterwards (as our own inverses do).
  const wiped: Array<{ i: number; setId: Uuid; name: string; tokenIds: Uuid[] }> = [];
  changes.forEach((c, i) => {
    for (const h of hazardsOf(post, c, opts.intents))
      hazards.push(`change #${i} (${c.type}): ${h}`);
    if (c.type === 'set-token-set' && c.attrs) {
      const set = post.tokens?.sets.find((s) => s.id === c.id);
      const given = (c.attrs as unknown as Rec)['tokens'];
      const count = given && typeof given === 'object' ? Object.keys(given).length : 0;
      if (set && set.tokens.length > 0 && count === 0) {
        wiped.push({ i, setId: set.id, name: set.name, tokenIds: set.tokens.map((t) => t.id) });
      }
    }
    const finish = builder.prepare(post, c);
    const r = applyChanges(post, [c]);
    for (const s of r.skipped) report.skipped.push({ ...s, index: i });
    report.approximate.push(...r.approximate);
    finish(post);
  });
  const pages = new Set<Uuid>();
  for (const c of changes as unknown as Rec[]) {
    if (c['pageId']) pages.add(c['pageId'] as Uuid);
    // a component's name is checked against its main's
    if (c['type'] === 'mod-component') {
      const comp = componentsOf(post)[c['id'] as string];
      if (comp?.['mainInstancePage']) pages.add(comp['mainInstancePage'] as Uuid);
    }
  }
  // Only problems this write introduces: a file already damaged elsewhere
  // must not block unrelated edits.
  const structure = [...pages].flatMap((p) => {
    const after = validateTree(post, p);
    if (!after.length) return [];
    const before = new Set(validateTree(file, p));
    return after.filter((e) => !before.has(e));
  });
  // what a later change of the batch deletes on purpose is not lost (an
  // undo of "add tokens, then edit the set" restores the set, then deletes them)
  const deletedLater = (i: number, setId: Uuid, tokenId: Uuid) =>
    changes.some((c, j) => {
      if (j <= i) return false;
      const r = c as unknown as Rec;
      if (r['type'] === 'set-token-set') return r['id'] === setId && r['attrs'] === null;
      return (
        r['type'] === 'set-token' &&
        r['setId'] === setId &&
        r['tokenId'] === tokenId &&
        r['attrs'] === null
      );
    });
  for (const w of wiped) {
    const now = post.tokens?.sets.find((s) => s.id === w.setId);
    const lost = w.tokenIds.filter(
      (id) => !now?.tokens.some((t) => t.id === id) && !deletedLater(w.i, w.setId, id),
    );
    if (lost.length) {
      hazards.push(
        `change #${w.i} (set-token-set): would wipe ${lost.length} token(s) of set "${w.name}" (set-token-set replaces the set; re-add them with set-token)`,
      );
    }
  }
  const { inverse, inexact } = builder.result();
  return { post, inverse, inexact, report, hazards, structure };
}

/**
 * Penpot change types that are valid but silently drop data. Spec quirks
 * (`set-token-set` emptying a set is checked over the whole batch in
 * `simulate`): `mod-component`
 * removes `annotation` / `variantId` / `variantProperties` it does not carry,
 * `add-component` over an existing id replaces the whole record.
 */
export function hazardsOf(
  file: ReplicaFile,
  c: Change,
  intents: readonly PlanIntent[] = [],
): string[] {
  const out: string[] = [];
  const cc = c as unknown as Rec;
  switch (c.type) {
    case 'mod-component': {
      const comp = (file.data.components as Rec | undefined)?.[c.id] as Rec | undefined;
      if (comp) {
        const intended = new Set(
          intents
            .filter((x) => x.kind === 'drop-component-fields' && x.componentId === c.id)
            .flatMap((x) => x.fields as string[]),
        );
        for (const k of ['annotation', 'variantId', 'variantProperties']) {
          if (intended.has(k)) continue;
          if (
            comp[k] !== undefined &&
            comp[k] !== null &&
            (cc[k] === undefined || cc[k] === null)
          ) {
            out.push(
              `would remove ${k} of component "${String(comp['name'])}" (mod-component drops fields it does not carry)`,
            );
          }
        }
      }
      break;
    }
    case 'add-component': {
      const comp = (file.data.components as Rec | undefined)?.[c.id] as Rec | undefined;
      if (comp && (comp['objects'] !== undefined || comp['deleted'])) {
        out.push(
          `would replace deleted component "${String(comp['name'])}" and lose its stored shapes`,
        );
      }
      break;
    }
    case 'del-obj':
      if (c.id === ROOT_ID) out.push('would delete the root frame');
      break;
    case 'rename-token-set-group':
    case 'move-token-set':
    case 'move-token-set-group': {
      // Penpot puts the moved set(s) at the new name, replacing a set already there.
      const lib = file.tokens;
      if (!lib) break;
      const group = c.type !== 'move-token-set';
      const from = c.type === 'rename-token-set-group' ? c.setGroupPath : c.fromPath;
      const to =
        c.type === 'rename-token-set-group' ? [...from.slice(0, -1), c.setGroupFname] : c.toPath;
      const fromStr = from.join('/');
      const toStr = to.join('/');
      if (fromStr === toStr) break;
      const moved = group ? setsInGroup(lib, from) : lib.sets.filter((x) => x.name === fromStr);
      const ids = new Set(moved.map((x) => x.id));
      for (const m of moved) {
        const target = group ? toStr + m.name.slice(fromStr.length) : toStr;
        const hit = lib.sets.find((x) => x.name === target && !ids.has(x.id));
        if (hit) out.push(`would replace token set "${hit.name}" (${hit.tokens.length} token(s))`);
      }
      break;
    }
    default: {
      const t = (c as { type: string }).type;
      if (t === 'set-tokens-lib')
        out.push('set-tokens-lib replaces the whole token library; use granular token changes');
    }
  }
  return out;
}

/** Tree invariants Penpot's validator checks, on one page. */
export function validateTree(file: ReplicaFile, pageId: Uuid): string[] {
  const objects = containerObjects(file, { pageId }) as Objects | undefined;
  if (!objects) return [];
  const errors: string[] = [];
  const listedBy = new Map<string, string>();
  for (const [id, s] of Object.entries(objects)) {
    if (id !== ROOT_ID) {
      const pid = s.parentId as string | undefined;
      const parent = pid ? objects[pid] : undefined;
      if (!parent) errors.push(`shape ${id} (${String(s.name)}) has a missing parent ${pid}`);
      else if (!((parent['shapes'] as string[] | undefined) ?? []).includes(id)) {
        errors.push(`shape ${id} (${String(s.name)}) is not listed by its parent ${pid}`);
      }
      const fid = s.frameId as string | undefined;
      if (!fid || !objects[fid])
        errors.push(`shape ${id} (${String(s.name)}) has a missing frame ${fid}`);
    }
    for (const k of (s['shapes'] as string[] | undefined) ?? []) {
      if (!objects[k]) errors.push(`shape ${id} lists a missing child ${k}`);
      const other = listedBy.get(k);
      if (other && other !== id)
        errors.push(`shape ${k} is listed by two parents (${other}, ${id})`);
      listedBy.set(k, id);
    }
  }
  errors.push(...mainNameErrors(file, objects));
  return errors;
}

/**
 * A main's name is its component's `path / name` (Penpot
 * `invalid-main-instance-name`); a variant set stores clean names and its
 * mains and components carry the set's (`variant-container-bad-name`,
 * `variant-main-bad-name`, `variant-component-bad-name`).
 */
function mainNameErrors(file: ReplicaFile, objects: Objects): string[] {
  const comps = componentsOf(file);
  const errors: string[] = [];
  for (const [id, s] of Object.entries(objects)) {
    if (s['isVariantContainer'] === true && String(s.name) !== cleanPath(String(s.name)))
      errors.push(`variant set ${id}: its name "${String(s.name)}" is not in path form`);
    if (s['mainInstance'] !== true || !s['componentId']) continue;
    const c = comps[s['componentId'] as string];
    if (!c || c.deleted || c.mainInstanceId !== id) continue;
    const full = componentFullName(c);
    if (!c.variantId) {
      if (s.name !== full)
        errors.push(
          `main ${id}: its name "${String(s.name)}" is not its component's "${full}" (rename the component with it)`,
        );
      continue;
    }
    const parent = objects[s.parentId as string];
    const onBoard =
      !!parent && (parent['isVariantContainer'] === true || s['variantId'] === parent.id);
    if (!onBoard || String(parent!.name) !== cleanPath(String(parent!.name))) continue;
    if (s.name !== parent!.name || full !== parent!.name)
      errors.push(
        `variant main ${id}: it and its component must carry the set's name "${String(parent!.name)}"`,
      );
  }
  return errors;
}
