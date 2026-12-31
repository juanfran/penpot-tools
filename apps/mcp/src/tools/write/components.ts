import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { FontCatalog } from '@penpot-tools/penpot-text';
import {
  ComponentError,
  componentFullName,
  composePlans,
  describeCreatedVariant,
  didYouMean,
  resolveSelectorRefs,
  findShapes,
  formulaToProperties,
  propertiesToFormula,
  variantComponents,
  getComponent,
  isNoopWarning,
  labelError,
  noopOpsWarning,
  resolveLayer,
  planAddVariant,
  planAddVariantProperty,
  planCombineAsVariants,
  planCreateComponent,
  planCreateVariantSet,
  planDeleteComponent,
  planDetach,
  planInstantiate,
  planOverride,
  planRemoveVariantProperty,
  planRenameComponent,
  planAnnotateComponent,
  planDuplicateComponent,
  planUpdateMain,
  planRenameVariantProperty,
  planRenameVariantSet,
  planResetOverrides,
  planRestoreComponent,
  planSetVariantPropertyValue,
  planReplaceWithCopy,
  planSwap,
  planSwitchVariant,
  propertyIndex,
  resolveComponentRef,
  type CreatedVariant,
  type NoopOp,
  type ReplicaFile,
  type Selector,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import { engine, fontCatalog, linkedLibraries, type EngineContext } from '../../runtime.ts';
import { prewarmRenderer } from '../../shots.ts';
import { requireWriteToken } from '../../state.ts';
import { guard } from '../result.ts';
import { pageOf, resolveIds, targetLine } from '../target.ts';
import {
  BulkGuardError,
  expectError,
  removalCheck,
  removedLayers,
  withoutGuardFields,
  CONFIRM_OVER,
} from './bulk-guard.ts';
import { runWrite } from './run.ts';
import { updateLibraryMain } from './update-library-main.ts';
import { selectorMatches, scopeLines, type SelectorMatch } from './scope.ts';
import { assertOps, opNames } from './op-specs.ts';
import { opSchema, WRITE_ANNOTATIONS, writeCommon } from './schemas.ts';

const COMPONENT_OPS = opNames('components');

type Op = { op: (typeof COMPONENT_OPS)[number] } & Record<string, unknown>;

interface OpOut {
  componentId?: string;
  /** Shapes the op made or acted on (`$N`). */
  ids: string[];
  variantId?: string;
  /** Canonical set summary (`Set: Prop=A|B, …`) for set-making ops. */
  summary?: string;
  /** `replace`: the layers of each drawing that gave way. */
  replaced?: string[][];
}

const LIB_OPS = new Set([
  'instantiate',
  'reset',
  'detach',
  'swap',
  'replace',
  'switch-variant',
  'update-main',
]);

/** A string field (its type is checked by `assertOps`); an empty one counts as missing. */
function str(op: Op, key: string, required = true): string | undefined {
  const v = op[key];
  if (v === undefined || v === null || v === '') {
    if (required) throw new ComponentError(`${op.op}: "${key}" is required`);
    return undefined;
  }
  return v as string;
}

export function registerComponentsTool(server: McpServer): void {
  server.registerTool(
    'components',
    {
      title: 'Components and variants',
      description:
        'Ops in order. component = name ("Path / Name"), id or "$N" (op N). override/reset/swap/switch-variant take `layer` (name or "A / B" path inside the copy `id`) for a nested copy. Fields: penpot://ops/components; rules: penpot://guide/components.',
      inputSchema: {
        ops: z.array(opSchema(COMPONENT_OPS)).min(1).max(200),
        ...writeCommon,
      },
      annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true, title: 'Components' },
    },
    guard('components', async (args) => {
      assertOps('components', args.ops);
      const ids = await resolveIds({ fileId: args.fileId, pageId: args.pageId });
      const token = await requireWriteToken(ids.fileId);
      const ctx = await engine(token);
      if (args.screenshot && !args.dryRun) prewarmRenderer(ctx);
      const file = await ctx.store.get(ids.fileId as never);
      const pageId = pageOf(file, ids.pageId) as Uuid;
      const ops = args.ops as Op[];
      const guardErrors: string[] = [];
      // libraries: for the ops that take a library's component, and for any op naming one
      // and for an op on a component record whose name is not this file's (a
      // library's says where to edit it)
      const libraries = ops.some(
        (o) =>
          LIB_OPS.has(o.op) ||
          typeof o['libraryFileId'] === 'string' ||
          (OWN_OPS.has(o.op) && !resolvesHere(file, o)),
      )
        ? await libsOf(ctx, file)
        : [];
      // an override's fontFamily can be one of the team's uploaded fonts
      const catalog = ops.some((o) => o.op === 'override' && /font/i.test(JSON.stringify(o)))
        ? await fontCatalog(ctx, file.teamId)
        : undefined;
      // update-main of a library's main: two writes (library, then this file), alone in its call
      const only = ops.length === 1 ? ops[0]! : undefined;
      if (only?.op === 'update-main' && only['expect'] === undefined) {
        const copyId = copyTarget(file, libraries, pageId, withoutGuardFields(only), [], true);
        const head = objectsOf(file, pageId)[copyId];
        const from = head?.['componentFile'];
        if (typeof from === 'string' && from !== file.id)
          return updateLibraryMain({
            ctx,
            file,
            pageId,
            libraries,
            copyId,
            libraryId: from as Uuid,
            ids,
            op: only,
            dryRun: args.dryRun,
            screenshot: args.screenshot,
            basedOn: args.basedOn,
          });
      }
      const outs: OpOut[] = [];
      const lines: string[] = [];
      const noops: NoopOp[] = [];
      const scoped: SelectorMatch[] = [];
      const steps = ops.map((asked, i) => (cur: ReplicaFile): WritePlan => {
        const op = withSelectorRefs(asked, i, outs);
        const match =
          op['selector'] !== undefined
            ? selectorMatches(cur, i, pageId, op['selector'])
            : undefined;
        // of a replace its own line says it: what it matched is copies by then
        if (match && op.op !== 'replace') scoped.push(match);
        // expect (bulk safety): checked on the layers the op reaches
        let expected: string | undefined;
        try {
          if (op['expect'] !== undefined)
            expected = expectError(i, op, match ? match.ids : shapeRefs(op, outs));
        } catch {
          // an unresolved $N: the planner says why
        }
        if (expected) guardErrors.push(expected);
        try {
          resolveWarnings.length = 0;
          const { plan, out } = planOne(
            cur,
            libraries,
            pageId,
            withoutGuardFields(op),
            outs,
            catalog,
          );
          for (const w of resolveWarnings) if (!plan.warnings.includes(w)) plan.warnings.push(w);
          outs[i] = out;
          if (ops.length > 1 && plan.changes.length === 0) {
            noops.push({ index: i, label: noopLabel(cur, pageId, op, out, outs) });
            plan.warnings = plan.warnings.filter((w) => !isNoopWarning(w));
          }
          lines.push(
            `op #${i} ${op.op}:` +
              (out.componentId
                ? ` component ${fullName([cur, ...libraries], out.componentId)}${out.componentId}`
                : '') +
              (out.variantId ? ` variant set ${out.variantId}` : '') +
              (out.ids.length ? ` shapes ${out.ids.join(', ')}` : '') +
              (out.summary ? ` · ${out.summary}` : ''),
          );
          return plan;
        } catch (err) {
          const label = `op #${i} (${op.op})`;
          // a runtime error (input of the wrong shape) never reaches the caller raw
          if (err instanceof TypeError || err instanceof RangeError) throw labelError(err, label);
          if (err instanceof Error) err.message = `${label}: ${err.message}`;
          // the expect the op missed too, not only the planner's refusal
          if (guardErrors.length && err instanceof Error)
            throw new BulkGuardError([...guardErrors, err.message]);
          throw err;
        }
      });
      const plan = steps.length === 1 ? steps[0]!(file) : composePlans(file, steps);
      // confirm: what the whole plan removes (a swap's / switch's replaced copy content aside)
      // a drawing replaced was asked for; one of that many layers looks like a whole screen
      const gaveWay = new Set(
        outs.flatMap((o) => (o?.replaced ?? []).filter((d) => d.length <= CONFIRM_OVER).flat()),
      );
      const removal = removalCheck(
        removedLayers(plan.diff, objectsOf(file, pageId) as never, pageId).filter(
          (id) => !gaveWay.has(id),
        ),
        ops,
        args.dryRun,
      );
      if (removal.error) guardErrors.push(removal.error);
      if (guardErrors.length) throw new BulkGuardError(guardErrors);
      if (removal.warning) plan.warnings.push(removal.warning);
      if (noops.length) plan.warnings.push(noopOpsWarning(noops, ops.length));
      return runWrite({
        tool: 'components',
        ctx,
        fileId: ids.fileId,
        pageId,
        base: file,
        plan,
        dryRun: args.dryRun,
        screenshot: args.screenshot,
        basedOn: args.basedOn,
        targetLine: targetLine(file, pageId, ids),
        extra: () => [...lines, ...scopeLines(file, scoped)],
      });
    }),
  );
}

/** The shapes an op names by `ids` / `id` (`$N` resolved): what expect / confirm count. */
function shapeRefs(op: Op, outs: OpOut[]): string[] {
  const raw = (op['ids'] ?? op['id'] ?? []) as string | string[];
  return (Array.isArray(raw) ? raw : [raw]).map((v) => ref(v, outs, 'shape'));
}

const objectsOf = (file: ReplicaFile, pageId: Uuid) =>
  (file.data.pagesIndex[pageId]?.objects ?? {}) as unknown as Record<
    string,
    Record<string, unknown> | undefined
  >;

/** `override "Day row" › Day`: the op, the copy (or component) it acted on, its `layer`. */
function noopLabel(file: ReplicaFile, pageId: Uuid, op: Op, out: OpOut, outs: OpOut[]): string {
  const objects = objectsOf(file, pageId);
  const head = typeof op['id'] === 'string' ? objects[ref(op['id'], outs, 'shape')] : undefined;
  const shape = head ?? (out.ids[0] ? objects[out.ids[0]] : undefined);
  const comp = out.componentId ? getComponent(file, out.componentId as Uuid) : undefined;
  const what = shape ? `"${String(shape['name'])}"` : comp ? `"${comp.name}"` : '';
  const layer = head && typeof op['layer'] === 'string' ? ` › ${op['layer']}` : '';
  return `${op.op}${what ? ` ${what}` : ''}${layer}`;
}

/** The libraries `file` uses (replicas), or none when they cannot be listed. */
export function libsOf(ctx: EngineContext, file: ReplicaFile): Promise<ReplicaFile[]> {
  return linkedLibraries(ctx, file.id).catch(() => []);
}

/** `"Card / Small" `: the whole name of a component one of `files` has. */
function fullName(files: readonly ReplicaFile[], id: string): string {
  for (const f of files) {
    const c = getComponent(f, id as Uuid);
    if (c) return `"${componentFullName(c)}" `;
  }
  return '';
}

/** `op` with the `$N` inside its selector replaced by the layers of op N. */
function withSelectorRefs(op: Op, i: number, outs: OpOut[]): Op {
  if (!op['selector']) return op;
  const resolve = (v: string): Uuid[] => {
    const one = ref(v, outs, 'shape') as Uuid;
    return v.includes('.') ? [one] : (outs[Number(v.slice(1))]!.ids as Uuid[]);
  };
  try {
    return { ...op, selector: resolveSelectorRefs(op['selector'] as Selector, resolve) };
  } catch (err) {
    if (err instanceof Error) err.message = `op #${i} (${op.op}): ${err.message}`;
    throw err;
  }
}

function ref(v: string, outs: OpOut[], what: 'component' | 'shape'): string {
  const m = /^\$(\d+)(?:\.(\d+))?$/.exec(v);
  if (!m) return v;
  const o = outs[Number(m[1])];
  if (!o) throw new ComponentError(`${v}: op #${m[1]} has not run yet`);
  if (what === 'component') {
    if (!o.componentId) throw new ComponentError(`${v}: op #${m[1]} made no component`);
    return o.componentId;
  }
  const id = o.ids[m[2] ? Number(m[2]) : 0];
  if (!id) throw new ComponentError(`${v}: op #${m[1]} has no shape ${m[2] ?? 0}`);
  return id;
}

function componentOf(
  file: ReplicaFile,
  libraries: ReplicaFile[],
  op: Op,
  outs: OpOut[],
): { componentId: Uuid; fileId: Uuid } {
  const raw = ref(str(op, 'component')!, outs, 'component');
  const r = resolveComponentRef(file, libraries, {
    component: raw,
    ...(typeof op['variant'] === 'string' ? { variant: op['variant'] } : {}),
    ...(typeof op['libraryFileId'] === 'string' ? { fileId: op['libraryFileId'] as Uuid } : {}),
    ...(SET_LEVEL_OPS.has(op.op) ? { scope: 'set' as const } : {}),
  });
  resolveWarnings.push(...r.warnings);
  return r;
}

/** Ops that edit a component record: this file's components only. */
const OWN_OPS = new Set(['annotate', 'rename', 'delete']);

/** Whether `op`'s component (a name or id, not `$N`) resolves in `file` itself. */
function resolvesHere(file: ReplicaFile, op: Op): boolean {
  const c = op['component'];
  if (typeof c !== 'string' || c.startsWith('$')) return true;
  try {
    resolveComponentRef(file, [], {
      component: c,
      ...(typeof op['variant'] === 'string' ? { variant: op['variant'] } : {}),
      ...(SET_LEVEL_OPS.has(op.op) ? { scope: 'set' as const } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Ops that edit a component record act on this file's components only (a
 * library's is edited in the library): say where, instead of "not found".
 */
function ownComponentOnly(
  file: ReplicaFile,
  libraries: readonly ReplicaFile[],
  op: Op,
  c: { fileId: Uuid },
): void {
  if (c.fileId === file.id) return;
  const lib = libraries.find((l) => l.id === c.fileId);
  throw new ComponentError(
    `${op.op}: the component is in library ${lib ? `"${lib.name}" ` : ''}${c.fileId}: ${op.op} it there (fileId:"${c.fileId}"); copies here follow when this file syncs with the library`,
  );
}

/**
 * A delete takes what names one component only: its id, its whole `path /
 * name`, or the values of one variant. Anything looser, sent again, finds and
 * deletes the next one: "Icon", then "Old / Icon"; a set, then each variant.
 */
function oneByName(file: ReplicaFile, op: Op, given: string, id: Uuid): void {
  const c = getComponent(file, id)!;
  const formula = typeof op['variant'] === 'string' ? op['variant'] : '';
  if (given === c.id && !formula) return;
  const whole = componentFullName(c);
  const parts = given.split('/').map((p) => p.trim());
  if (
    given !== c.id &&
    given !== c.variantId &&
    parts.filter(Boolean).join(' / ').toLowerCase() !== whole.toLowerCase()
  )
    throw new ComponentError(
      `delete: no component is named "${given}"; the closest is "${whole}" ${c.id}: pass that name or id to delete it`,
    );
  if (!c.variantId) return;
  const asked = formulaToProperties(formula);
  const fits = variantComponents(file, c.variantId).filter((v) =>
    asked.every((a) => v.variantProperties?.some((p) => p.name === a.name && p.value === a.value)),
  );
  if (asked.length && fits.length === 1) return;
  const list = fits.map((v) => `${propertiesToFormula(v.variantProperties ?? [])} ${v.id}`);
  throw new ComponentError(
    `delete: ${asked.length ? `${fits.length} variants of "${whole}" are ${formula}` : `"${whole}" is a variant set`}: pass the id of the one to delete: ${list.join('; ')} (the whole set: edit {op:"delete", ids:"${c.variantId}", force:true})`,
  );
}

/** Ops that act on a whole variant set: any variant of it identifies the set. */
const SET_LEVEL_OPS = new Set([
  'rename',
  'add-variant-property',
  'rename-variant-property',
  'remove-variant-property',
  'rename-variant-set',
]);

/** Warnings of the component references resolved by the op being planned. */
const resolveWarnings: string[] = [];

function shapeIds(file: ReplicaFile, pageId: Uuid, op: Op, outs: OpOut[]): Uuid[] {
  if (op['selector']) {
    const r = findShapes(file, { pageId, selector: op['selector'] as Selector });
    if (!r.matches.length) {
      const hint = didYouMean(r.suggestions);
      throw new ComponentError(`selector matched nothing${hint ? `; ${hint}` : ''}`);
    }
    resolveWarnings.push(...(r.notes ?? []));
    return r.matches.map((m) => m.id);
  }
  const list = shapeRefs(op, outs);
  if (!list.length) throw new ComponentError(`${op.op}: "ids" (or "selector") is required`);
  return list as Uuid[];
}

/**
 * The copy an op acts on: `id` (or selector), or with `layer` the layer of
 * that copy it names (id, name or path, as `override`). For the ops that
 * need a copy head (`head`), a layer inside a nested copy is refused with
 * the head to use instead.
 */
function copyTarget(
  file: ReplicaFile,
  libraries: ReplicaFile[],
  pageId: Uuid,
  op: Op,
  outs: OpOut[],
  head: boolean,
): Uuid {
  const copy = shapeIds(file, pageId, op, outs)[0]!;
  if (typeof op['layer'] !== 'string' || op['layer'] === '') return copy;
  const id = resolveLayer(file, libraries, copy, ref(op['layer'], outs, 'shape')) as Uuid;
  if (!head) return id;
  const objects = objectsOf(file, pageId);
  const s = objects[id];
  if (s && !s['componentId']) {
    let cur = objects[String(s['parentId'])];
    while (cur && !cur['componentId'] && cur['parentId'] && cur['id'] !== copy)
      cur = objects[String(cur['parentId'])];
    const hint =
      cur && cur['componentId'] && cur['id'] !== copy
        ? `; its nested copy is "${String(cur['name'])}" (${String(cur['id'])})`
        : '';
    throw new ComponentError(
      `${op.op}: layer "${String(op['layer'])}" (${id}) is not a nested copy${hint}`,
    );
  }
  return id;
}

function propPos(file: ReplicaFile, componentId: Uuid, op: Op): number {
  const c = getComponent(file, componentId);
  if (!c?.variantId) throw new ComponentError(`component ${componentId} is not a variant`);
  if (typeof op['pos'] === 'number') return op['pos'];
  const name = str(op, 'property')!;
  const pos = propertyIndex(c.variantProperties ?? [], name);
  if (pos < 0)
    throw new ComponentError(
      `property "${name}" not found (${(c.variantProperties ?? []).map((p) => p.name).join(', ')})`,
    );
  return pos;
}

/** `created 2 variants: Property 1=Value 1 (component …, main …); …`. */
function variantsLine(vs: readonly CreatedVariant[]): string {
  return `created ${vs.length} variant${vs.length === 1 ? '' : 's'}: ${vs.map(describeCreatedVariant).join('; ')}`;
}

function variantIdOf(file: ReplicaFile, componentId: Uuid): Uuid {
  const c = getComponent(file, componentId);
  if (!c?.variantId) throw new ComponentError(`component ${componentId} is not a variant`);
  return c.variantId;
}

function addVariant(file: ReplicaFile, componentId: Uuid): { plan: WritePlan; out: OpOut } {
  const p = planAddVariant(file, componentId);
  return {
    plan: p,
    out: {
      componentId: p.componentId,
      ids: p.rootIds,
      summary: `${p.summary} · ${variantsLine(p.variants)}`,
    },
  };
}

function planOne(
  file: ReplicaFile,
  libraries: ReplicaFile[],
  pageId: Uuid,
  op: Op,
  outs: OpOut[],
  catalog?: FontCatalog,
): { plan: WritePlan; out: OpOut } {
  switch (op.op) {
    case 'create': {
      const p = planCreateComponent(file, {
        pageId,
        shapeIds: shapeIds(file, pageId, op, outs),
        ...(typeof op['name'] === 'string' ? { name: op['name'] } : {}),
      });
      return { plan: p, out: { componentId: p.componentId, ids: [p.mainId] } };
    }
    case 'instantiate': {
      const c = componentOf(file, libraries, op, outs);
      const lib = c.fileId === file.id ? null : (libraries.find((l) => l.id === c.fileId) ?? null);
      const parent =
        typeof op['parent'] === 'string' ? ref(op['parent'], outs, 'shape') : undefined;
      const p = planInstantiate(file, lib, c.componentId, {
        pageId,
        ...(parent && parent !== 'root' ? { parentId: parent as Uuid } : {}),
        ...(typeof op['x'] === 'number' ? { x: op['x'] } : {}),
        ...(typeof op['y'] === 'number' ? { y: op['y'] } : {}),
        ...(typeof op['index'] === 'number' ? { index: op['index'] } : {}),
        ...(typeof op['above'] === 'string'
          ? { above: ref(op['above'], outs, 'shape') as Uuid }
          : {}),
        ...(typeof op['below'] === 'string'
          ? { below: ref(op['below'], outs, 'shape') as Uuid }
          : {}),
      });
      return { plan: p, out: { componentId: c.componentId, ids: [p.copyId] } };
    }
    case 'override': {
      const target = copyTarget(file, libraries, pageId, op, outs, false);
      const props = (op['props'] ?? {}) as Record<string, unknown>;
      if (!Object.keys(props).length) throw new ComponentError('override: "props" is required');
      return {
        plan: planOverride(file, target, props, catalog ? { catalog } : {}),
        out: { ids: [target] },
      };
    }
    case 'reset':
    case 'detach': {
      const id = copyTarget(file, libraries, pageId, op, outs, true);
      const p =
        op.op === 'reset'
          ? planResetOverrides(file, libraries, id)
          : planDetach(file, libraries, id);
      return { plan: p, out: { ids: [id] } };
    }
    case 'update-main': {
      const id = copyTarget(file, libraries, pageId, op, outs, true);
      const p = planUpdateMain(file, id, libraries);
      return { plan: p, out: { componentId: p.componentId, ids: [id, p.mainId] } };
    }
    case 'swap': {
      const id = copyTarget(file, libraries, pageId, op, outs, true);
      const c = componentOf(file, libraries, op, outs);
      const p = planSwap(file, libraries, id, c.componentId, {
        libraryFileId: c.fileId,
        // Default on: an agent swapping an icon expects its overrides to stay.
        keepTouched: op['keepOverrides'] !== false,
      });
      return { plan: p, out: { componentId: c.componentId, ids: [id] } };
    }
    case 'replace': {
      const c = componentOf(file, libraries, op, outs);
      const p = planReplaceWithCopy(file, libraries, {
        pageId,
        ids: shapeIds(file, pageId, op, outs),
        componentId: c.componentId,
        libraryFileId: c.fileId,
        keepSize: op['keepSize'] === true,
        skip: op['selector'] !== undefined,
      });
      return {
        plan: p,
        out: {
          componentId: c.componentId,
          ids: p.copyIds,
          summary: p.summary,
          replaced: p.replaced,
        },
      };
    }
    case 'switch-variant': {
      const id = copyTarget(file, libraries, pageId, op, outs, true);
      const property = typeof op['pos'] === 'number' ? op['pos'] : str(op, 'property')!;
      const p = planSwitchVariant(file, libraries, id, { property, value: str(op, 'value')! });
      return { plan: p, out: { componentId: p.componentId, ids: [id] } };
    }
    case 'rename': {
      const c = componentOf(file, libraries, op, outs);
      ownComponentOnly(file, libraries, op, c);
      return {
        plan: planRenameComponent(file, c.componentId, str(op, 'name')!),
        out: { componentId: c.componentId, ids: [] },
      };
    }
    case 'duplicate': {
      const c = componentOf(file, libraries, op, outs);
      if (c.fileId !== file.id)
        throw new ComponentError(
          `duplicate: the component is in library ${c.fileId}; duplicate it there (fileId of the library), or instantiate it here`,
        );
      // a variant: Penpot's "Add new variant" (a new variant of its set)
      if (getComponent(file, c.componentId)?.variantId) {
        const added = addVariant(file, c.componentId);
        const { warnings } = added.plan;
        warnings.push('a variant is duplicated as a new variant of its set (add-variant)');
        if (str(op, 'name', false) !== undefined)
          warnings.push(
            "name ignored: the new variant takes its set's name (set-variant-property gives it its own values)",
          );
        return added;
      }
      const name = str(op, 'name', false);
      const p = planDuplicateComponent(file, c.componentId, name !== undefined ? { name } : {});
      return { plan: p, out: { componentId: p.componentId, ids: [p.mainId] } };
    }
    case 'annotate': {
      const c = componentOf(file, libraries, op, outs);
      ownComponentOnly(file, libraries, op, c);
      const text = op['annotation'];
      return {
        plan: planAnnotateComponent(file, c.componentId, typeof text === 'string' ? text : null),
        out: { componentId: c.componentId, ids: [] },
      };
    }
    case 'delete': {
      const c = componentOf(file, libraries, op, outs);
      ownComponentOnly(file, libraries, op, c);
      oneByName(file, op, ref(str(op, 'component')!, outs, 'component'), c.componentId);
      return {
        plan: planDeleteComponent(file, c.componentId),
        out: { componentId: c.componentId, ids: [] },
      };
    }
    case 'restore': {
      const id = ref(str(op, 'component')!, outs, 'component') as Uuid;
      return {
        plan: planRestoreComponent(file, id, { pageId }),
        out: { componentId: id, ids: [] },
      };
    }
    case 'combine-as-variants': {
      const p = planCombineAsVariants(file, {
        pageId,
        mainIds: shapeIds(file, pageId, op, outs),
        ...(typeof op['name'] === 'string' ? { name: op['name'] } : {}),
        ...(op['properties'] !== undefined ? { properties: op['properties'] as string[] } : {}),
      });
      return { plan: p, out: { variantId: p.variantId, ids: p.rootIds, summary: p.summary } };
    }
    case 'create-variant-set': {
      const c = componentOf(file, libraries, op, outs);
      const main = getComponent(file, c.componentId)!.mainInstanceId;
      // Penpot's "Create variant" also duplicates the main (2 variants); duplicate:false = 1
      const p = planCreateVariantSet(file, {
        pageId,
        mainId: main,
        ...(op['duplicate'] === false ? { duplicate: false } : {}),
      });
      return {
        plan: p,
        out: {
          variantId: p.variantId,
          componentId: c.componentId,
          ids: p.rootIds,
          summary: `${p.summary} · ${variantsLine(p.variants)}`,
        },
      };
    }
    case 'add-variant': {
      const c = componentOf(file, libraries, op, outs);
      return addVariant(file, c.componentId);
    }
    case 'add-variant-property': {
      const c = componentOf(file, libraries, op, outs);
      const p = planAddVariantProperty(file, variantIdOf(file, c.componentId), {
        ...(typeof op['name'] === 'string' ? { name: op['name'] } : {}),
        ...(typeof op['value'] === 'string' ? { value: op['value'] } : {}),
      });
      return { plan: p, out: { componentId: c.componentId, ids: [] } };
    }
    case 'rename-variant-property': {
      const c = componentOf(file, libraries, op, outs);
      const p = planRenameVariantProperty(
        file,
        variantIdOf(file, c.componentId),
        propPos(file, c.componentId, op),
        str(op, 'name')!,
      );
      return { plan: p, out: { componentId: c.componentId, ids: [] } };
    }
    case 'set-variant-property': {
      const c = componentOf(file, libraries, op, outs);
      const p = planSetVariantPropertyValue(
        file,
        c.componentId,
        propPos(file, c.componentId, op),
        str(op, 'value')!,
      );
      return { plan: p, out: { componentId: c.componentId, ids: [] } };
    }
    case 'remove-variant-property': {
      const c = componentOf(file, libraries, op, outs);
      const p = planRemoveVariantProperty(
        file,
        variantIdOf(file, c.componentId),
        propPos(file, c.componentId, op),
      );
      return { plan: p, out: { componentId: c.componentId, ids: [] } };
    }
    case 'rename-variant-set': {
      const c = componentOf(file, libraries, op, outs);
      const p = planRenameVariantSet(file, variantIdOf(file, c.componentId), str(op, 'name')!);
      return { plan: p, out: { componentId: c.componentId, ids: [] } };
    }
  }
}
