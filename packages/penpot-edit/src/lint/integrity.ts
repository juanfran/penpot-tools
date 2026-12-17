/**
 * `integrity`: the structure Penpot's own validator checks
 * (`common/files/validate.cljc`, the plugin API's `File.validate()`),
 * without writing anything. Each issue starts with Penpot's error code.
 * A subset (listed in {@link INTEGRITY_NOT_CHECKED}): what needs other
 * files, the schema of every attribute or the editor's sync rules is left
 * to Penpot.
 */
import { ROOT_ID } from '../apply/util.ts';
import { componentsOf } from '../components/model.ts';
import type { LintContext, Rec } from './context.ts';

/** What `integrity` does not check: said with its result. */
export const INTEGRITY_NOT_CHECKED =
  'not checked (Penpot validates them on its side): geometry (selrect / points vs transform), the schema of each attribute and of text content, touched / sync groups, swap slots, shape-ref cycles and head rules of nested copies, copies of components of other files (their libraries are not read here), variant names, tokens status';

export function checkIntegrity(ctx: LintContext): void {
  const objects = ctx.objects;
  const pageId = ctx.pageId;
  const fileId = ctx.file.id;
  const comps = componentsOf(ctx.file) as unknown as Record<string, Rec>;
  const scoped = (id: string) => !ctx.rootsGiven || ctx.inScope.has(id);
  const report = (s: Rec, code: string, msg: string) =>
    ctx.report('integrity', 'error', s, `${code}: ${msg}`);
  const listedBy = new Map<string, string>();

  for (const [id, s] of Object.entries(objects)) {
    if (id === ROOT_ID || !scoped(id)) continue;
    const pid = s['parentId'] as string | undefined;
    const parent = pid ? objects[pid] : undefined;
    if (!parent) report(s, 'parent-not-found', `its parent ${String(pid)} is not on the page`);
    else if (!((parent['shapes'] as string[] | undefined) ?? []).includes(id))
      report(s, 'child-not-in-parent', `its parent "${String(parent['name'])}" does not list it`);
    const fid = s['frameId'] as string | undefined;
    if (!fid || !objects[fid])
      report(s, 'frame-not-found', `its frame ${String(fid)} is not on the page`);
    else if (parent) {
      const want = parent['type'] === 'frame' ? pid : (parent['frameId'] as string | undefined);
      if (fid !== want)
        report(
          s,
          'invalid-frame',
          `its frameId is ${fid}, but its parent places it in ${String(want)}`,
        );
    }
  }
  for (const [id, s] of Object.entries(objects)) {
    const kids = (s['shapes'] as string[] | undefined) ?? [];
    if (new Set(kids).size !== kids.length && scoped(id))
      report(s, 'duplicated-children', 'lists a child twice');
    for (const k of kids) {
      if (!objects[k] && scoped(id)) report(s, 'child-not-found', `lists a missing child ${k}`);
      const other = listedBy.get(k);
      if (other && other !== id && objects[k] && scoped(k))
        report(objects[k]!, 'invalid-parent', `listed by two parents (${other}, ${id})`);
      listedBy.set(k, id);
    }
  }

  // components: mains and local copies
  for (const [id, s] of Object.entries(objects)) {
    if (!scoped(id) || !s['componentId']) continue;
    const local = s['componentFile'] === fileId || s['componentFile'] === undefined;
    const c = local ? comps[s['componentId'] as string] : undefined;
    if (s['mainInstance'] === true) {
      if (!local) {
        report(
          s,
          'component-main-external',
          `a main of component ${String(s['componentId'])} of another file`,
        );
        continue;
      }
      if (!c)
        report(
          s,
          'component-not-found',
          `main of component ${String(s['componentId'])}, which this file does not have`,
        );
      else if (!c['deleted'] && c['mainInstanceId'] !== id)
        report(
          s,
          'invalid-main-instance-id',
          `its component "${String(c['name'])}" names another main (${String(c['mainInstanceId'])})`,
        );
      else if (!c['deleted'] && c['mainInstancePage'] !== pageId)
        report(
          s,
          'invalid-main-instance-page',
          `its component "${String(c['name'])}" says its main is on page ${String(c['mainInstancePage'])}`,
        );
      continue;
    }
    if (local && !c && s['componentRoot'] === true)
      report(
        s,
        'component-not-found',
        `copy of component ${String(s['componentId'])}, which this file does not have`,
      );
    if (local && c && s['componentRoot'] === true && s['type'] !== 'frame')
      report(
        s,
        'instance-head-not-frame',
        `a copy head of type ${String(s['type'])} (Penpot's copies are boards)`,
      );
  }
  // a local copy's layers point at layers of its main
  const allObjects = new Map<string, Rec>();
  for (const pid of ctx.file.data.pages)
    for (const [k, v] of Object.entries(
      (ctx.file.data.pagesIndex[pid]?.objects ?? {}) as unknown as Record<string, Rec>,
    ))
      allObjects.set(k, v);
  for (const c of Object.values(comps))
    if (c['deleted'] && c['objects'])
      for (const [k, v] of Object.entries(c['objects'] as Record<string, Rec>))
        allObjects.set(k, v);
  for (const [id, s] of Object.entries(objects)) {
    if (!scoped(id) || !s['shapeRef'] || s['mainInstance'] === true) continue;
    // the copy it belongs to: the nearest instance head (a nested copy's own)
    const head = instanceHeadOf(objects, id);
    if (!head || head['mainInstance'] === true) continue;
    if (head['componentFile'] !== undefined && head['componentFile'] !== fileId) continue;
    if (!allObjects.has(s['shapeRef'] as string))
      report(
        s,
        'ref-shape-not-found',
        `its shapeRef ${String(s['shapeRef'])} is no layer of this file`,
      );
  }
  // records whose main is gone (Penpot `invalid-main-instance`), on this page
  for (const c of Object.values(comps)) {
    if (c['deleted'] || c['mainInstancePage'] !== pageId) continue;
    const main = objects[c['mainInstanceId'] as string];
    if (!main)
      ctx.report(
        'integrity',
        'error',
        objects[ROOT_ID] ?? { id: ROOT_ID, name: 'Root' },
        `invalid-main-instance: component "${String(c['name'])}" ${String(c['id'])} has no main on this page (${String(c['mainInstanceId'])})`,
      );
    else if (main['componentId'] !== c['id'] || main['mainInstance'] !== true)
      report(
        main,
        'component-id-mismatch',
        `component "${String(c['name'])}" names it as its main, but it is ${main['mainInstance'] ? `the main of ${String(main['componentId'])}` : 'not a main'}`,
      );
  }

  // variants
  for (const [id, s] of Object.entries(objects)) {
    if (!scoped(id) || s['isVariantContainer'] !== true) continue;
    const kids = ((s['shapes'] as string[] | undefined) ?? [])
      .map((k) => objects[k])
      .filter((k): k is Rec => !!k);
    let props: number | undefined;
    for (const k of kids) {
      const kc = comps[k['componentId'] as string];
      if (k['mainInstance'] !== true || !kc) {
        report(
          k,
          'variant-not-main',
          `inside variant set "${String(s['name'])}" but not a component main`,
        );
        continue;
      }
      if (kc['variantId'] !== id)
        report(
          k,
          'main-instance-invalid-variant-id',
          `in variant set "${String(s['name'])}" but its component's variantId is ${String(kc['variantId'])}`,
        );
      const n = ((kc['variantProperties'] as unknown[] | undefined) ?? []).length;
      if (props === undefined) props = n;
      else if (n !== props)
        report(
          k,
          'invalid-variant-properties',
          `${n} variant properties, the set's first variant has ${props}`,
        );
    }
  }
  for (const [id, s] of Object.entries(objects)) {
    if (!scoped(id) || s['mainInstance'] !== true) continue;
    const c = comps[s['componentId'] as string];
    // the main's own variantId (Penpot checks the shape, then the component against it)
    const own = s['variantId'] as string | undefined;
    if (own) {
      const set = objects[own];
      if (!set || set['isVariantContainer'] !== true)
        report(
          s,
          'main-instance-invalid-variant-id',
          `its variantId ${own} is no variant set on this page`,
        );
      else if (c && c['variantId'] !== own)
        report(
          s,
          'variant-component-bad-id',
          `its variantId is ${own}, its component's ${String(c['variantId'] ?? '(none)')}`,
        );
    }
    if (!c?.['variantId']) continue;
    const container = objects[c['variantId'] as string];
    if (!container || container['isVariantContainer'] !== true || s['parentId'] !== c['variantId'])
      report(
        s,
        'parent-not-variant',
        `its component is a variant of ${String(c['variantId'])}, which is not its parent variant set`,
      );
  }
}

/** The nearest layer at or above `id` that is an instance head (it has a `componentId`). */
function instanceHeadOf(objects: Record<string, Rec>, id: string): Rec | undefined {
  let cur: Rec | undefined = objects[id];
  const seen = new Set<string>();
  while (cur && !seen.has(String(cur['id']))) {
    seen.add(String(cur['id']));
    if (cur['componentId']) return cur;
    const pid = cur['parentId'] as string | undefined;
    if (!pid || pid === cur['id']) return undefined;
    cur = objects[pid];
  }
  return undefined;
}
