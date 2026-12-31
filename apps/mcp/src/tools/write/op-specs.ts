/**
 * The fields every op of every ops tool (edit, components, tokens, library,
 * pages, comments) takes, as one declarative table per tool. It validates a call
 * before anything is planned (unknown fields, missing required ones, wrong
 * types: `op #2 create-theme: sets must be an array of set names, got
 * object`), lists the valid ops of a tool and renders `penpot://ops/<tool>`.
 * The tool schemas stay untyped per op (token-cheap); this is the contract.
 */
import {
  ACTION_TYPES,
  checkSelector,
  EVENT_TYPES,
  EXPORT_FORMATS,
  OVERLAY_POSITIONS,
} from '@penpot-tools/penpot-edit';
import { CONFIRM_OVER } from './bulk-guard.ts';

/** A field's type: one kind, or several (`['string', 'null']`). */
type Kind =
  | 'string'
  | 'number'
  | 'boolean'
  | 'object'
  | 'null'
  /** Array of strings. */
  | 'strings'
  /** A layer id / `$N`, or a list of them. */
  | 'ids'
  | 'selector'
  /** Any JSON value (a token value, a DTCG document). */
  | 'any';

interface Field {
  kind: Kind | readonly Kind[];
  required?: boolean;
  /** Allowed string values. */
  values?: readonly string[];
  /** What the items / value are, for messages (`set names`). */
  noun?: string;
  /** Array of objects with these fields (`create-set` tokens). */
  items?: Record<string, Field>;
}

interface OpSpec {
  fields: Record<string, Field>;
  /**
   * Shape targets: these keys name the layers the op acts on. `required`: one
   * must be given; `exclusive`: at most one.
   */
  target?: { keys: readonly string[]; required: boolean; exclusive: boolean };
  /** At least one of these must be given (`property` or `pos`). */
  oneOf?: readonly string[][];
}

export type OpsTool = 'edit' | 'components' | 'tokens' | 'library' | 'pages' | 'comments';

// --- field helpers --------------------------------------------------------

const str: Field = { kind: 'string' };
const num: Field = { kind: 'number' };
const bool: Field = { kind: 'boolean' };
const obj: Field = { kind: 'object' };
const any: Field = { kind: 'any' };
const req = (f: Field): Field => ({ ...f, required: true });
const strs = (noun: string): Field => ({ kind: 'strings', noun });
const oneOf = (...values: string[]): Field => ({ kind: 'string', values });
/** A ruler guide's axis, worded for agents that think in vertical / horizontal. */
const guideAxis: Field = {
  ...oneOf('x', 'y'),
  noun: '"x": a vertical line at an x position, "y": a horizontal line at a y position',
};
const ids: Field = { kind: 'ids' };
const selector: Field = { kind: 'selector' };
const placement = { index: num, above: str, below: str, cell: obj };
const pageRef: Field = { kind: 'string', noun: 'a page id or exact name' };

// --- edit -----------------------------------------------------------------

/** Bulk safety (`bulk-guard.ts`): the layer count the op must reach; consent to remove many. */
const bulk = { expect: num, confirm: bool };

const EDIT_TARGET = { keys: ['ids', 'selector'], required: true, exclusive: true } as const;
const editOp = (fields: Record<string, Field> = {}, extra: Partial<OpSpec> = {}): OpSpec => ({
  fields: { ids, selector, ...bulk, ...fields },
  target: EDIT_TARGET,
  ...extra,
});

/** An op that works on the whole page without a target. */
const ANYWHERE = { target: { ...EDIT_TARGET, required: false } };

/** add-interaction / update-interaction fields (engine: `InteractionInput`). */
const INTERACTION: Record<string, Field> = {
  event: oneOf(...EVENT_TYPES),
  delay: num,
  action: oneOf(...ACTION_TYPES),
  destination: { kind: ['string', 'null'] },
  url: str,
  preserveScroll: bool,
  position: oneOf(...OVERLAY_POSITIONS),
  x: num,
  y: num,
  relativeTo: { kind: ['string', 'null'] },
  closeOnClickOutside: bool,
  backgroundOverlay: bool,
  animation: { kind: ['object', 'null'] },
};

const EDIT = {
  move: editOp({ dx: num, dy: num, x: num, y: num, relativeTo: oneOf('parent', 'page') }),
  resize: editOp({
    width: num,
    height: num,
    anchor: oneOf(
      'top-left',
      'top',
      'top-right',
      'left',
      'center',
      'right',
      'bottom-left',
      'bottom',
      'bottom-right',
    ),
    keepAspect: bool,
    scale: bool,
  }),
  rotate: editOp({ by: num, to: num }),
  align: editOp({ to: req(oneOf('left', 'hcenter', 'right', 'top', 'vcenter', 'bottom')) }),
  distribute: editOp({ axis: req(oneOf('horizontal', 'vertical')) }),
  flip: editOp({ axis: req(oneOf('horizontal', 'vertical')) }),
  reparent: editOp({ parent: req(str), ...placement, x: num, y: num }),
  reorder: editOp({ to: oneOf('front', 'back', 'forward', 'backward'), ...placement }),
  'move-to-page': editOp({ page: req(pageRef), parent: str, ...placement, x: num, y: num }),
  'copy-to-page': editOp({ page: req(pageRef), parent: str, ...placement, x: num, y: num }),
  'copy-to-file': editOp({
    file: req({ ...str, noun: 'a file id or Penpot link' }),
    page: pageRef,
    parent: str,
    ...placement,
    x: num,
    y: num,
  }),
  delete: editOp({ force: bool }),
  duplicate: editOp({
    dx: num,
    dy: num,
    x: num,
    y: num,
    relativeTo: oneOf('parent', 'page'),
    ...placement,
    inPlace: bool,
    count: num,
    name: str,
  }),
  rename: editOp({ name: req(str) }),
  hide: editOp(),
  show: editOp(),
  lock: editOp(),
  unlock: editOp(),
  group: editOp({ name: str }),
  ungroup: editOp(),
  'wrap-in-board': editOp({ name: str, layout: oneOf('flex', 'grid'), props: obj }),
  boolean: editOp({
    type: req(oneOf('union', 'difference', 'intersection', 'exclude')),
    name: str,
  }),
  mask: editOp({ name: str }),
  unmask: editOp(),
  flatten: editOp(),
  'add-interaction': editOp(INTERACTION),
  'update-interaction': editOp({ index: req(num), ...INTERACTION }),
  'remove-interaction': editOp({ index: num, destination: str }),
  'add-flow': editOp({ name: str }),
  'rename-flow': editOp({ name: req(str) }),
  'remove-flow': editOp(),
  'add-export': editOp({ type: oneOf(...EXPORT_FORMATS), scale: num, suffix: str }),
  'remove-export': editOp({ index: num }),
  set: editOp({ props: req(obj) }),
  'replace-color': editOp(
    { from: req(str), to: req(str), tolerance: num, linked: bool, allPages: bool },
    ANYWHERE,
  ),
  'replace-text': editOp(
    { find: req(str), replace: req(str), matchCase: bool, wholeWord: bool, allPages: bool },
    ANYWHERE,
  ),
  remeasure: editOp(),
} satisfies Record<string, OpSpec>;

// --- components -----------------------------------------------------------

const SHAPES = { keys: ['ids', 'id', 'selector'], required: true, exclusive: true } as const;
const shapes = { ids, id: str, selector, ...bulk };
const component = { component: req(str), variant: str, libraryFileId: str };
const propRef = { property: str, pos: num };

const COMPONENTS = {
  create: { fields: { ...shapes, name: str }, target: SHAPES },
  instantiate: {
    fields: { ...component, parent: str, x: num, y: num, ...placement },
  },
  override: { fields: { ...shapes, layer: str, props: req(obj) }, target: SHAPES },
  reset: { fields: { ...shapes, layer: str }, target: SHAPES },
  'update-main': { fields: shapes, target: SHAPES },
  detach: { fields: { ...shapes, layer: str }, target: SHAPES },
  swap: { fields: { ...shapes, layer: str, ...component, keepOverrides: bool }, target: SHAPES },
  replace: { fields: { ...shapes, ...component, keepSize: bool }, target: SHAPES },
  'switch-variant': {
    fields: { ...shapes, layer: str, ...propRef, value: req(str) },
    target: SHAPES,
    oneOf: [['property', 'pos']],
  },
  rename: { fields: { ...component, name: req(str) } },
  duplicate: { fields: { ...component, name: str } },
  annotate: {
    fields: {
      ...component,
      annotation: req({
        kind: ['string', 'null'],
        noun: 'the annotation text, or null to remove it',
      }),
    },
  },
  delete: { fields: component },
  restore: { fields: { component: req(str) } },
  'combine-as-variants': {
    fields: { ...shapes, name: str, properties: strs('property names') },
    target: SHAPES,
  },
  'create-variant-set': { fields: { ...component, duplicate: bool } },
  'add-variant': { fields: component },
  'add-variant-property': { fields: { ...component, name: str, value: str } },
  'rename-variant-property': {
    fields: { ...component, ...propRef, name: req(str) },
    oneOf: [['property', 'pos']],
  },
  'set-variant-property': {
    fields: { ...component, ...propRef, value: req(str) },
    oneOf: [['property', 'pos']],
  },
  'remove-variant-property': {
    fields: { ...component, ...propRef },
    oneOf: [['property', 'pos']],
  },
  'rename-variant-set': { fields: { ...component, name: req(str) } },
} satisfies Record<string, OpSpec>;

// --- tokens ---------------------------------------------------------------

const TOKEN_INPUT: Record<string, Field> = {
  name: req(str),
  type: req(str),
  value: req(any),
  description: str,
};
const LAYERS = { keys: ['ids', 'shapeIds', 'selector'], required: true, exclusive: false };
const layers = { ids, shapeIds: ids, selector, pageId: str, expandGroups: bool };
const setRef = req({ ...str, noun: 'a set name or id' });
const themeRef = req({ ...str, noun: 'a theme "Group/Name" or id' });
const setNames = strs('set names');

const TOKENS = {
  'create-token': { fields: { set: str, ...TOKEN_INPUT } },
  'update-token': {
    fields: { set: str, name: req(str), value: any, type: str, description: str, newName: str },
  },
  'rename-token': { fields: { set: str, name: req(str), newName: req(str), remap: bool } },
  'delete-token': { fields: { set: str, name: req(str), unapply: bool } },
  'create-set': {
    fields: {
      name: req(str),
      description: str,
      tokens: { kind: 'any', noun: 'token objects', items: TOKEN_INPUT },
      active: bool,
    },
  },
  'rename-set': { fields: { set: setRef, newName: req(str) } },
  'update-set': { fields: { set: setRef, description: req(str) } },
  'delete-set': { fields: { set: setRef } },
  'move-set': {
    fields: {
      set: setRef,
      before: { kind: ['string', 'null'] },
      beforeGroup: { kind: ['string', 'null'] },
    },
  },
  'rename-set-group': { fields: { path: req(str), newName: req(str) } },
  'delete-set-group': { fields: { path: req(str) } },
  'create-theme': {
    fields: { name: req(str), group: str, sets: setNames, description: str, active: bool },
  },
  'update-theme': {
    fields: {
      theme: themeRef,
      name: str,
      group: str,
      sets: setNames,
      addSets: setNames,
      removeSets: setNames,
      description: str,
    },
  },
  'delete-theme': { fields: { theme: themeRef } },
  'activate-theme': { fields: { theme: themeRef } },
  'deactivate-theme': { fields: { theme: themeRef } },
  'activate-set': { fields: { set: setRef } },
  'deactivate-set': { fields: { set: setRef } },
  'set-source': {
    fields: {
      library: req({
        kind: ['string', 'null'],
        noun: "a linked library id or name, or null for the file's own tokens",
      }),
    },
  },
  'import-dtcg': {
    fields: {
      json: req({ kind: ['object', 'string'], noun: 'a DTCG document (object or JSON text)' }),
      activate: bool,
      format: oneOf('auto', 'single', 'multi'),
      setName: str,
    },
  },
  apply: {
    fields: { ...layers, token: req(str), attributes: strs('token attributes') },
    target: LAYERS,
  },
  unapply: {
    fields: { ...layers, token: str, attributes: strs('token attributes') },
    target: LAYERS,
    oneOf: [['token', 'attributes']],
  },
  'link-matching': {
    fields: {
      ids,
      shapeIds: ids,
      selector,
      pageId: str,
      kinds: strs('kinds (color radius spacing stroke-width typography font-size)'),
      library: bool,
    },
    target: { ...LAYERS, required: false },
  },
} satisfies Record<string, OpSpec>;

// --- library --------------------------------------------------------------

const color = req({ ...str, noun: 'a library colour id, name or "path / name"' });
const typography = req({ ...str, noun: 'a library typography id, name or "path / name"' });
const numOrStr: Field = { kind: ['number', 'string'] };
const TYPO = {
  path: str,
  fontFamily: str,
  fontWeight: numOrStr,
  fontStyle: oneOf('normal', 'italic'),
  fontSize: numOrStr,
  lineHeight: numOrStr,
  letterSpacing: numOrStr,
  textTransform: oneOf('none', 'uppercase', 'lowercase', 'capitalize'),
};

const LIBRARY = {
  'add-color': { fields: { name: req(str), path: str, color: req(str), opacity: num } },
  'update-color': {
    fields: { color, name: str, path: str, value: str, opacity: num, sync: bool },
  },
  'rename-color': { fields: { color, name: req(str), path: str } },
  'delete-color': { fields: { color } },
  'apply-color': {
    fields: { color, ...layers, to: oneOf('fill', 'stroke'), index: num },
    target: LAYERS,
  },
  'add-typography': { fields: { name: req(str), ...TYPO } },
  'update-typography': { fields: { typography, name: str, ...TYPO, sync: bool } },
  'rename-typography': { fields: { typography, name: req(str), path: str } },
  'delete-typography': { fields: { typography } },
  'apply-typography': { fields: { typography, ...layers }, target: LAYERS },
  consumers: { fields: { check: bool } },
  'sync-consumers': { fields: { files: strs('file ids') } },
  'pull-updates': { fields: { library: { ...str, noun: 'a library file id or name' } } },
  publish: { fields: {} },
  unpublish: { fields: { force: bool } },
  link: { fields: { library: req({ ...str, noun: 'a shared library file id or name' }) } },
  unlink: { fields: { library: req({ ...str, noun: 'a library file id or name' }) } },
} satisfies Record<string, OpSpec>;

// --- pages ----------------------------------------------------------------

const pageId = req({ ...str, noun: 'a page id or "$N"' });

const PAGES = {
  create: { fields: { name: str, index: num, id: str } },
  rename: { fields: { pageId: str, name: req(str) } },
  duplicate: { fields: { pageId, name: str, index: num } },
  delete: { fields: { pageId, force: bool } },
  move: { fields: { pageId, index: req(num) } },
  'set-background': {
    fields: { pageId: str, color: req({ kind: ['string', 'null'], noun: 'a hex colour or null' }) },
  },
  'add-guide': {
    fields: {
      pageId: str,
      axis: req(guideAxis),
      position: req(num),
      board: str,
      color: { kind: ['string', 'null'], noun: 'a hex colour or null' },
      id: str,
    },
  },
  'update-guide': {
    fields: {
      pageId: str,
      id: req(str),
      position: num,
      board: {
        kind: ['string', 'null'],
        noun: 'a board (id, name or path), or null to free the guide',
      },
      color: { kind: ['string', 'null'], noun: 'a hex colour or null' },
    },
  },
  'remove-guide': { fields: { pageId: str, id: str, board: str, all: bool } },
  'set-plugin-data': {
    fields: {
      scope: oneOf('page', 'file', 'color', 'typography', 'component'),
      pageId: str,
      id: {
        kind: 'string',
        noun: 'the library colour / typography / component: id, name or "path / name" (scope)',
      },
      pluginData: req({ ...obj, noun: '{namespace: {key: "value" | null}}' }),
    },
  },
  'create-file': { fields: { name: req(str), projectId: str } },
  'rename-file': { fields: { name: req(str) } },
  'duplicate-file': { fields: { name: str } },
  'move-file': { fields: { projectId: req(str), force: bool } },
  'delete-file': {
    fields: { confirm: { kind: 'string', noun: "the file's exact name" }, force: bool },
  },
  'restore-file': { fields: {} },
  'save-version': { fields: { label: req(str) } },
  'restore-version': {
    fields: { id: req({ ...str, noun: 'a version id or its exact label' }), confirm: bool },
  },
  'rename-version': { fields: { id: req(str), label: req(str) } },
  'delete-version': { fields: { id: req(str) } },
  'lock-version': { fields: { id: req(str) } },
  'unlock-version': { fields: { id: req(str) } },
  'create-project': { fields: { name: req(str), teamId: str } },
  'rename-project': { fields: { projectId: req(str), name: req(str) } },
  'restore-project': { fields: { projectId: req(str) } },
  'pin-project': { fields: { projectId: req(str) } },
  'unpin-project': { fields: { projectId: req(str) } },
  'delete-project': {
    fields: {
      projectId: req(str),
      confirm: { kind: 'string', noun: "the project's exact name" },
      force: bool,
    },
  },
  'create-team': { fields: { name: req(str) } },
  'rename-team': { fields: { teamId: req(str), name: req(str) } },
  'delete-team': {
    fields: {
      teamId: req(str),
      confirm: { kind: 'string', noun: "the team's exact name" },
      force: bool,
    },
  },
  'delete-font': {
    fields: {
      family: req(str),
      weight: num,
      style: oneOf('normal', 'italic'),
      teamId: str,
      confirm: { kind: 'string', noun: "the font family's exact name" },
    },
  },
} satisfies Record<string, OpSpec>;

// --- comments -------------------------------------------------------------

const thread = req({ kind: ['string', 'number'], noun: 'a thread: 7, "#7", its id or "$N"' });
const commentRef = req({ ...str, noun: 'a comment: "#7.2" (2nd of thread 7) or its id' });
const text = req(str);
const mentions = strs('team member names, emails or ids');

const COMMENTS = {
  create: {
    fields: {
      text,
      shapeId: str,
      selector,
      at: oneOf('top-right', 'top-left', 'center', 'bottom-right', 'bottom-left'),
      x: num,
      y: num,
      mentions,
    },
    target: { keys: ['shapeId', 'selector'], required: false, exclusive: true },
  },
  reply: { fields: { thread, text, mentions } },
  resolve: { fields: { thread } },
  reopen: { fields: { thread } },
  edit: { fields: { comment: commentRef, text, mentions } },
  delete: { fields: { comment: commentRef } },
  'delete-thread': { fields: { thread } },
} satisfies Record<string, OpSpec>;

const TABLES = {
  edit: EDIT,
  components: COMPONENTS,
  tokens: TOKENS,
  library: LIBRARY,
  pages: PAGES,
  comments: COMMENTS,
};

export const OP_SPECS: Record<OpsTool, Record<string, OpSpec>> = TABLES;

/** The op names of a tool, in table order (the tool's `op` enum). */
export function opNames<T extends OpsTool>(tool: T): [OpName<T>, ...OpName<T>[]] {
  return Object.keys(TABLES[tool]) as [OpName<T>, ...OpName<T>[]];
}

export type OpName<T extends OpsTool> = keyof (typeof TABLES)[T] & string;

// --- validation -----------------------------------------------------------

const kinds = (f: Field): readonly Kind[] => (Array.isArray(f.kind) ? f.kind : [f.kind as Kind]);

function expected(f: Field): string {
  if (f.values)
    return `one of ${f.values.map((v) => `"${v}"`).join(', ')}${f.noun ? ` (${f.noun})` : ''}`;
  if (f.items) return `an array of ${f.noun ?? 'objects'}`;
  if (f.noun && !Array.isArray(f.kind) && f.kind === 'string') return f.noun;
  return kinds(f)
    .map((k) => {
      switch (k) {
        case 'string':
          return 'a string';
        case 'number':
          return 'a number';
        case 'boolean':
          return 'true or false';
        case 'object':
          return f.noun ?? 'an object';
        case 'null':
          return 'null';
        case 'strings':
          return `an array of ${f.noun ?? 'strings'}`;
        case 'ids':
          return 'a layer id ("$N" too) or an array of them';
        case 'selector':
          return 'a selector object (as find)';
        case 'any':
          return 'a value';
      }
    })
    .join(' or ');
}

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'object') return 'object';
  const s = JSON.stringify(v) ?? String(v);
  return `${typeof v} ${s.length > 40 ? `${s.slice(0, 37)}…` : s}`;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

function fits(k: Kind, v: unknown): boolean {
  switch (k) {
    case 'string':
      return typeof v === 'string';
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'boolean':
      return typeof v === 'boolean';
    case 'object':
    case 'selector':
      return isObj(v);
    case 'null':
      return v === null;
    case 'strings':
      return Array.isArray(v) && v.every((x) => typeof x === 'string');
    case 'ids':
      return typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string'));
    case 'any':
      return true;
  }
}

/** Problems with one value against its field (`where`: `sets`, `tokens[1].type`). */
function checkField(where: string, f: Field, v: unknown): string[] {
  if (f.items) {
    if (!Array.isArray(v)) return [`${where} must be ${expected(f)}, got ${typeOf(v)}`];
    return v.flatMap((item, i) =>
      isObj(item)
        ? checkFields(`${where}[${i}]`, f.items!, item)
        : [`${where}[${i}] must be an object, got ${typeOf(item)}`],
    );
  }
  if (!kinds(f).some((k) => fits(k, v)))
    return [`${where} must be ${expected(f)}, got ${typeOf(v)}`];
  if (f.values && !f.values.includes(v as string))
    return [`${where} must be ${expected(f)}, got ${typeOf(v)}`];
  if (kinds(f).includes('selector')) return checkSelector(v, where);
  return [];
}

/** Arguments of the call that agents put inside an op. */
const CALL_ARGS = new Set(['dryRun', 'screenshot', 'basedOn', 'atomic', 'fileId']);

/** An op a tool does not have: the tools that have it, as calls. */
export function otherTool(op: unknown): string | undefined {
  if (typeof op !== 'string') return undefined;
  const calls = (Object.keys(OP_SPECS) as OpsTool[])
    .filter((t) => Object.hasOwn(OP_SPECS[t], op))
    .map((t) => `${t}({ops:[{op:"${op}", …}]})`);
  return calls.length ? `another tool has it: ${calls.join(' or ')}` : undefined;
}

function checkFields(
  where: string,
  fields: Record<string, Field>,
  o: Record<string, unknown>,
  skip: ReadonlySet<string> = new Set(),
): string[] {
  const out: string[] = [];
  const pre = where ? `${where}.` : '';
  const unknown = Object.keys(o).filter((k) => !(k in fields) && !skip.has(k));
  const callArgs = where ? [] : unknown.filter((k) => CALL_ARGS.has(k));
  if (unknown.length)
    out.push(
      `unknown field${unknown.length > 1 ? 's' : ''} ${unknown.map((k) => pre + k).join(', ')}` +
        (callArgs.length
          ? ` (${callArgs.join(', ')} go${callArgs.length > 1 ? '' : 'es'} at the top level of the call, next to ops: {${callArgs[0]}: …, ops:[…]})`
          : ''),
    );
  for (const [k, f] of Object.entries(fields)) {
    const v = o[k];
    if (v === undefined) {
      if (f.required) out.push(`missing ${pre}${k} (${expected(f)})`);
      continue;
    }
    out.push(...checkField(pre + k, f, v));
  }
  return out;
}

/** Problems with one op, each `op #i <name>: …`. */
export function checkOp(tool: OpsTool, op: unknown, i: number): string[] {
  const specs = OP_SPECS[tool];
  if (!isObj(op)) return [`op #${i}: must be an object {op, …}, got ${typeOf(op)}`];
  const name = op['op'];
  const spec = typeof name === 'string' ? specs[name] : undefined;
  if (!spec)
    return [`op #${i}: unknown op ${typeOf(name)}; ${tool} ops: ${Object.keys(specs).join(' ')}`];
  const errs = checkFields('', spec.fields, op, new Set(['op']));
  const given = (keys: readonly string[]) => keys.filter((k) => op[k] !== undefined);
  if (spec.target) {
    const g = given(spec.target.keys);
    if (spec.target.required && g.length === 0)
      errs.push(`needs ${spec.target.keys.join(' or ')} (the layers it acts on)`);
    if (spec.target.exclusive && g.length > 1)
      errs.push(`give only one of ${spec.target.keys.join(', ')} (got ${g.join(', ')})`);
  }
  for (const group of spec.oneOf ?? [])
    if (given(group).length === 0) errs.push(`needs ${group.join(' or ')}`);
  return errs.map((e) => `op #${i} ${name}: ${e}`);
}

/** Every problem of a call's ops, then one `<op> takes …` line per op that had one. */
export function checkOps(tool: OpsTool, ops: readonly unknown[]): string[] {
  const errs: string[] = [];
  const bad = new Set<string>();
  ops.forEach((op, i) => {
    const e = checkOp(tool, op, i);
    if (!e.length) return;
    errs.push(...e);
    const name = isObj(op) ? op['op'] : undefined;
    if (typeof name === 'string' && OP_SPECS[tool][name]) bad.add(name);
  });
  for (const name of bad) errs.push(`${name} takes ${signature(tool, name)}`);
  return errs;
}

/** Refusal of a call whose ops do not fit {@link OP_SPECS} (listed like a planner refusal). */
export class OpsInputError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(errors.join('\n'));
    this.name = 'OpsInputError';
    this.errors = errors;
  }
}

/** Throws {@link OpsInputError} listing every problem; nothing is planned. */
export function assertOps(tool: OpsTool, ops: readonly unknown[]): void {
  const errs = checkOps(tool, ops);
  if (errs.length) throw new OpsInputError(errs);
}

// --- help -----------------------------------------------------------------

function typeLabel(f: Field): string {
  if (f.values) return f.values.join('|');
  if (f.items)
    return `[{${Object.entries(f.items)
      .map(([k, x]) => `${k}${x.required ? '' : '?'}`)
      .join(', ')}}]`;
  return kinds(f)
    .map((k) =>
      k === 'strings'
        ? `[${f.noun ?? 'string'}]`
        : k === 'ids'
          ? 'id|[ids]'
          : k === 'string'
            ? 'str'
            : k === 'number'
              ? 'num'
              : k === 'boolean'
                ? 'bool'
                : k === 'object'
                  ? '{}'
                  : k,
    )
    .join('|');
}

/** `{name: str, group?: str, sets?: [set names], …}` (+ the target / one-of rules). */
export function signature(tool: OpsTool, name: string): string {
  const spec = OP_SPECS[tool][name]!;
  const fields = Object.entries(spec.fields)
    // expect / confirm of edit and components: said once (opsHelp), not on each op
    .filter(([k]) => !((tool === 'edit' || tool === 'components') && k in bulk))
    .map(([k, f]) => `${k}${f.required ? '' : '?'}: ${typeLabel(f)}`)
    .join(', ');
  const rules = [
    ...(spec.target?.required
      ? [`${spec.target.exclusive ? 'one' : 'one or more'} of ${spec.target.keys.join('/')}`]
      : []),
    ...(spec.oneOf ?? []).map((g) => `one of ${g.join('/')}`),
  ];
  return `{${fields}}${rules.length ? ` (${rules.join('; ')})` : ''}`;
}

/** The `penpot://guide/<topic>` that explains each tool's ops. */
export const OPS_TOPIC: Record<OpsTool, string> = {
  edit: 'edit',
  pages: 'pages',
  components: 'components',
  tokens: 'tokens',
  library: 'tokens',
  comments: 'comments',
};

/** `penpot://ops/<tool>`: one line per op with its fields. */
export function opsHelp(tool: OpsTool): string {
  return [
    `# ${tool} ops`,
    '',
    `Fields per op (\`?\` = optional). Semantics: penpot://guide/${OPS_TOPIC[tool]}.`,
    ...(tool === 'edit' || tool === 'components'
      ? [
          `Every op that targets layers also takes \`expect?: num\` (the call is refused unless it reaches exactly that many) and \`confirm?: bool\` (needed when the call removes more than ${CONFIRM_OVER} layers).`,
        ]
      : []),
    '',
    ...Object.keys(OP_SPECS[tool]).map((n) => `- ${n} ${signature(tool, n)}`),
    '',
  ].join('\n');
}
