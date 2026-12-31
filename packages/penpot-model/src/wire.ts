/**
 * Typed Transit encoding of `update-file` bodies.
 *
 * Penpot decodes every RPC body (JSON or Transit) with its malli schemas and
 * `json-transformer`, which turns strings into keywords/uuids only where a
 * schema names the type. Several slots of `update-file` are `::sm/any` and
 * get no decoding at all: `mod-obj` `set` values, `add-page` `page`,
 * `mov-objects` / `reorder-children` `shapes`. Over JSON those stay strings
 * and plain maps (keywords stored as strings, `selrect` not a Rect, uuids
 * that never match the `objects` keys), and Penpot either rejects the shape
 * or stores something that silently does nothing.
 *
 * This module turns our camelCase {@link Change} objects into the value
 * Penpot's Transit reader + schemas expect: kebab keyword keys, `type` and
 * `attr` as keywords, uuids as `~u`, enums as keywords, geometry as the
 * `rect` / `matrix` / `point` records, `shape` records, sets, ordered maps,
 * path content as `penpot/path-data` bytes, token records. The typing comes
 * from the wire annotations on the zod schemas in schemas.ts (the ones
 * `validateChanges` uses), never from guessing at values.
 */
import type { z } from 'zod';
import type { Change, ObjOperation } from './changes.ts';
import { encodePathData, type PathSegment } from './path-data.ts';
import {
  attrSchemaFor,
  changeSchemas,
  LEGACY_ATTR_TYPES,
  SHAPE_TYPES,
  shapeSchemas,
  wireAnnotation,
  type ShapeType,
  type WireAnnotation,
} from './schemas.ts';
import {
  kw,
  stringify,
  tagged,
  toCamel,
  toKebab,
  uuid as tuuid,
  withTag,
  type EncodeOptions,
} from './transit.ts';

export class WireEncodeError extends Error {
  readonly path: string;
  constructor(path: string, message: string) {
    super(`${path ? path + ': ' : ''}${message}`);
    this.name = 'WireEncodeError';
    this.path = path;
  }
}

export interface WireOptions {
  /**
   * Type of an existing shape. Only `content` depends on it (text vs
   * path/bool vs svg-raw); without it the type is inferred from the value.
   * Shapes added earlier in the same body are known automatically.
   */
  shapeType?: (id: string) => ShapeType | undefined;
}

export interface UpdateFileCommit {
  changes: readonly Change[];
  commitId?: string;
  /** Free-form origin keyword for Penpot's logs, e.g. `penpot-tools`. */
  hintOrigin?: string;
  hintEvents?: readonly string[];
}

/** `update-file` params, camelCase, as the JSON API takes them. */
export interface UpdateFileBody {
  id: string;
  sessionId: string;
  revn: number;
  vern: number;
  features?: readonly string[];
  changes?: readonly Change[];
  /** Send as separate commits (Penpot keeps the longest valid prefix). */
  changesWithMetadata?: readonly UpdateFileCommit[];
  skipValidate?: boolean;
}

/**
 * `update-file-v2` params (Penpot 2.21+), camelCase. Its schemas are closed
 * and want every key of a commit: `undoGroup` and `tags` are sent empty
 * (nothing in our writes is the editor's undo or a derived change).
 */
export interface UpdateFileV2Body {
  id: string;
  sessionId: string;
  revn: number;
  vern: number;
  features?: readonly string[];
  /** Penpot keeps the longest valid prefix. */
  commits: ReadonlyArray<{
    commitId: string;
    /** Revision the changes were computed on. */
    baseRevn: number;
    changes: readonly Change[];
  }>;
}

// ---------------------------------------------------------------------------
// Schema-driven walker
// ---------------------------------------------------------------------------

interface Ctx {
  /**
   * The slot is decoded by Penpot's schema (add-obj `obj`, assign `value`):
   * an SVG path string may stay a string. Elsewhere it must be bytes.
   */
  decoded: boolean;
}

type AnyDef = {
  type: string;
  innerType?: z.ZodType;
  in?: z.ZodType;
  getter?: () => z.ZodType;
  shape?: Record<string, z.ZodType>;
  element?: z.ZodType;
  keyType?: z.ZodType;
  valueType?: z.ZodType;
  options?: z.ZodType[];
  discriminator?: string;
  values?: unknown[];
};

const defOf = (s: z.ZodType): AnyDef => (s as unknown as { _zod: { def: AnyDef } })._zod.def;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

const WRAPPERS = new Set([
  'optional',
  'nullable',
  'default',
  'readonly',
  'nonoptional',
  'catch',
  'prefault',
]);

/** Untyped value (extra keys of open maps, `::sm/any`): plain objects get keyword keys. */
function generic(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(generic);
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) out[k] = generic(x);
    return out;
  }
  return v;
}

/**
 * A shape attribute no schema of its type declares (carried from stored
 * data: see schemas.ts): typed as older Penpot versions stored it when we
 * know how and the value fits, else as it was read.
 */
function undeclared(attr: string, v: unknown, ctx: Ctx, path: string): unknown {
  const s = LEGACY_ATTR_TYPES[attr];
  if (s && v !== null && s.safeParse(v).success) return typed(v, s, ctx, path);
  return generic(v);
}

/** An attribute value as `mod-obj` sends it. */
function attrValue(
  attr: string,
  v: unknown,
  shapeType: ShapeType | undefined,
  ctx: Ctx,
  path: string,
): unknown {
  const s = attrSchemaFor(attr, shapeType);
  return s ? typed(v, s, ctx, path) : undeclared(attr, v, ctx, path);
}

function typed(v: unknown, s: z.ZodType | undefined, ctx: Ctx, path: string): unknown {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (!s) return generic(v);
  const ann = wireAnnotation(s);
  if (ann) return annotated(v, s, ann, ctx, path);
  const def = defOf(s);
  if (WRAPPERS.has(def.type)) return typed(v, def.innerType, ctx, path);
  switch (def.type) {
    case 'pipe':
      return typed(v, def.in, ctx, path);
    case 'lazy':
      return typed(v, def.getter!(), ctx, path);
    case 'object':
      return object(v, def, ctx, path);
    case 'array':
      return Array.isArray(v)
        ? v.map((x, i) => typed(x, def.element, ctx, `${path}[${i}]`))
        : generic(v);
    case 'record':
      return map(v, def, 'keyword', false, ctx, path);
    case 'union':
      return typed(v, pickOption(v, def), ctx, path);
    default:
      return generic(v);
  }
}

function object(v: unknown, def: AnyDef, ctx: Ctx, path: string): unknown {
  if (!isPlainObject(v)) return generic(v);
  const shape = def.shape ?? {};
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    if (x === undefined) continue;
    out[k] = typed(x, shape[k], ctx, path ? `${path}.${k}` : k);
  }
  // Required-but-nullable keys (`[:before-path [:maybe …]]`, shadow `:id`)
  // must be present: send nil when the caller left them out.
  for (const [k, sub] of Object.entries(shape)) {
    if (k in out) continue;
    if (defOf(sub).type === 'nullable' || wireAnnotation(sub)?.kind === 'nil-if-absent')
      out[k] = null;
  }
  return out;
}

function map(
  v: unknown,
  def: AnyDef,
  keys: 'keyword' | 'keyword-verbatim' | 'uuid' | 'string',
  ordered: boolean,
  ctx: Ctx,
  path: string,
): unknown {
  if (!isPlainObject(v)) return generic(v);
  const out = new Map<unknown, unknown>();
  for (const [k, x] of Object.entries(v)) {
    if (x === undefined) continue;
    const key =
      keys === 'uuid'
        ? tuuid(k)
        : keys === 'keyword'
          ? kw(toKebab(k))
          : keys === 'keyword-verbatim'
            ? kw(k)
            : k;
    out.set(key, typed(x, def.valueType, ctx, `${path}.${k}`));
  }
  return ordered ? withTag('ordered-map', out) : out;
}

/** Union branch for `v`: by discriminator when there is one, else the first that parses. */
function pickOption(v: unknown, def: AnyDef): z.ZodType | undefined {
  const options = def.options ?? [];
  if (def.discriminator && isPlainObject(v)) {
    const d = v[def.discriminator];
    for (const o of options) {
      const lit = defOf(o).shape?.[def.discriminator];
      if (lit && literalValues(lit).includes(d)) return o;
    }
  }
  return options.find((o) => o.safeParse(v).success);
}

function literalValues(s: z.ZodType): unknown[] {
  const def = defOf(s);
  if (WRAPPERS.has(def.type)) return literalValues(def.innerType!);
  return def.values ?? [];
}

function annotated(v: unknown, s: z.ZodType, ann: WireAnnotation, ctx: Ctx, path: string): unknown {
  switch (ann.kind) {
    case 'uuid':
      if (typeof v !== 'string') return generic(v);
      return tuuid(v.toLowerCase());
    case 'keyword':
      return typeof v === 'string' ? kw(v) : generic(v);
    case 'instant': {
      if (v instanceof Date) return v;
      const d = new Date(v as string | number);
      if (Number.isNaN(d.getTime()))
        throw new WireEncodeError(path, `invalid instant ${String(v)}`);
      return d;
    }
    case 'set': {
      if (v instanceof Set) v = [...v];
      if (!Array.isArray(v)) return generic(v);
      const element = defOf(s).element;
      return new Set(v.map((x, i) => typed(x, element, ctx, `${path}[${i}]`)));
    }
    case 'map':
      return map(v, defOf(s), ann.keys, ann.ordered ?? false, ctx, path);
    case 'record': {
      if (!isPlainObject(v)) return generic(v);
      const withDefaults = ann.defaults ? { ...ann.defaults(), ...stripUndefined(v) } : v;
      return withTag(ann.tag, object(withDefaults, defOf(s), ctx, path) as object);
    }
    case 'shape':
      return shape(v, ctx, path);
    case 'path-content':
      return pathContent(v, ctx, path);
    case 'nil-if-absent':
      return typed(v, defOf(s).innerType, ctx, path);
  }
}

function stripUndefined(v: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined));
}

function shape(v: unknown, ctx: Ctx, path: string): unknown {
  if (!isPlainObject(v)) return generic(v);
  const type = v['type'];
  if (typeof type !== 'string' || !(SHAPE_TYPES as readonly string[]).includes(type)) {
    throw new WireEncodeError(path, `unknown shape type ${JSON.stringify(type)}`);
  }
  const def = defOf(shapeSchemas[type as ShapeType]);
  const out = object(v, def, ctx, path) as Record<string, unknown>;
  const declared = def.shape ?? {};
  for (const [k, x] of Object.entries(v))
    if (x !== undefined && !(k in declared)) out[k] = undeclared(k, x, ctx, `${path}.${k}`);
  return withTag('shape', out);
}

// ---------------------------------------------------------------------------
// Path content
// ---------------------------------------------------------------------------

/** Thrown for an SVG path string we cannot turn into segments (arcs, quadratics…). */
class UnparseablePath extends WireEncodeError {}

function pathContent(v: unknown, ctx: Ctx, path: string): unknown {
  let segments: PathSegment[] | undefined;
  if (typeof v === 'string') {
    segments = parseSvgPath(v);
    if (!segments) {
      // A decoded slot (add-obj obj) can keep it: Penpot parses SVG paths itself.
      if (ctx.decoded) return v;
      throw new UnparseablePath(path, 'path string uses commands other than M/L/H/V/C/Z');
    }
  } else if (Array.isArray(v)) {
    segments = v.map((seg, i) => normalizeSegment(seg, `${path}[${i}]`));
  } else {
    return generic(v);
  }
  return tagged('penpot/path-data', encodePathData(segments));
}

function normalizeSegment(seg: unknown, path: string): PathSegment {
  const s = seg as { command?: string; params?: Record<string, number | undefined> };
  const p = s.params ?? {};
  const num = (k: string): number => {
    const n = p[k];
    if (typeof n !== 'number') throw new WireEncodeError(path, `${s.command} needs params.${k}`);
    return n;
  };
  switch (s.command) {
    case 'move-to':
    case 'line-to':
      return { command: s.command, params: { x: num('x'), y: num('y') } };
    case 'curve-to':
      return {
        command: 'curve-to',
        params: {
          x: num('x'),
          y: num('y'),
          c1x: num('c1x'),
          c1y: num('c1y'),
          c2x: num('c2x'),
          c2y: num('c2y'),
        },
      };
    case 'close-path':
      return { command: 'close-path', params: {} };
    default:
      throw new WireEncodeError(path, `unknown path command ${JSON.stringify(s.command)}`);
  }
}

const PATH_TOKEN = /([MmLlHhVvCcZz])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)|([\s,]+)|(.)/g;

/**
 * Parse an SVG path made of M/L/H/V/C/Z (absolute or relative), which
 * covers the form Penpot's JSON API returns (`M0.0,0.0L10.5,0.0…Z`).
 * Returns undefined for anything else (S/Q/T/A, garbage).
 */
export function parseSvgPath(d: string): PathSegment[] | undefined {
  const tokens: Array<string | number> = [];
  for (const m of d.matchAll(PATH_TOKEN)) {
    if (m[1]) tokens.push(m[1]);
    else if (m[2]) tokens.push(Number(m[2]));
    else if (m[4]) return undefined;
  }
  const out: PathSegment[] = [];
  let i = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  const nums = (n: number): number[] | undefined => {
    const r = tokens.slice(i, i + n);
    if (r.length < n || r.some((x) => typeof x !== 'number')) return undefined;
    i += n;
    return r as number[];
  };
  while (i < tokens.length) {
    const t = tokens[i];
    if (typeof t === 'string') {
      cmd = t;
      i++;
      if (cmd === 'Z' || cmd === 'z') {
        out.push({ command: 'close-path', params: {} });
        cx = sx;
        cy = sy;
        continue;
      }
    } else if (!cmd || cmd === 'Z' || cmd === 'z') {
      return undefined;
    }
    const rel = cmd === cmd.toLowerCase();
    const ox = rel ? cx : 0;
    const oy = rel ? cy : 0;
    switch (cmd.toUpperCase()) {
      case 'M':
      case 'L': {
        const n = nums(2);
        if (!n) return undefined;
        cx = ox + n[0]!;
        cy = oy + n[1]!;
        if (cmd.toUpperCase() === 'M') {
          out.push({ command: 'move-to', params: { x: cx, y: cy } });
          sx = cx;
          sy = cy;
          cmd = rel ? 'l' : 'L'; // implicit line-to after the first pair
        } else out.push({ command: 'line-to', params: { x: cx, y: cy } });
        break;
      }
      case 'H': {
        const n = nums(1);
        if (!n) return undefined;
        cx = (rel ? cx : 0) + n[0]!;
        out.push({ command: 'line-to', params: { x: cx, y: cy } });
        break;
      }
      case 'V': {
        const n = nums(1);
        if (!n) return undefined;
        cy = (rel ? cy : 0) + n[0]!;
        out.push({ command: 'line-to', params: { x: cx, y: cy } });
        break;
      }
      case 'C': {
        const n = nums(6);
        if (!n) return undefined;
        const [c1x, c1y, c2x, c2y, x, y] = n as [number, number, number, number, number, number];
        out.push({
          command: 'curve-to',
          params: {
            c1x: ox + c1x,
            c1y: oy + c1y,
            c2x: ox + c2x,
            c2y: oy + c2y,
            x: ox + x,
            y: oy + y,
          },
        });
        cx = ox + x;
        cy = oy + y;
        break;
      }
      default:
        return undefined;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

const DECODED: Ctx = { decoded: true };
const RAW: Ctx = { decoded: false };

function operation(op: ObjOperation, shapeType: ShapeType | undefined, path: string): unknown {
  switch (op.type) {
    case 'set': {
      const attr = toCamel(op.attr);
      const flags = { ignoreTouched: op.ignoreTouched, ignoreGeometry: op.ignoreGeometry };
      let val: unknown;
      try {
        val = attrValue(attr, op.val, shapeType, RAW, `${path}.val`);
      } catch (e) {
        // An SVG path we cannot parse: `assign` has Penpot decode it, with
        // the same touched semantics as `set` (see AssignOperation).
        if (e instanceof UnparseablePath) {
          return { type: kw('assign'), value: { [attr]: op.val }, ...flags };
        }
        throw e;
      }
      return { type: kw('set'), attr: kw(toKebab(attr)), val, ...flags };
    }
    case 'assign': {
      const value = new Map<unknown, unknown>();
      for (const [k, x] of Object.entries(op.value)) {
        if (x === undefined) continue;
        const attr = toCamel(k);
        value.set(kw(toKebab(attr)), attrValue(attr, x, shapeType, DECODED, `${path}.value.${k}`));
      }
      return {
        type: kw('assign'),
        value,
        ignoreTouched: op.ignoreTouched,
        ignoreGeometry: op.ignoreGeometry,
      };
    }
    case 'set-touched':
      return {
        type: kw('set-touched'),
        touched: op.touched === null ? null : new Set(op.touched.map((t) => kw(t))),
      };
    case 'set-remote-synced':
      return { type: kw('set-remote-synced'), remoteSynced: op.remoteSynced };
    default:
      return generic(op);
  }
}

/**
 * One change as a typed tree (`Keyword`, `TransitUuid`, records, `Set`,
 * `Map`) ready for `stringify`. `types` tracks shapes added earlier in the
 * same body.
 */
export function changeToTransit(
  change: Change,
  opts: WireOptions = {},
  types: Map<string, ShapeType> = new Map(),
  path = 'change',
): Record<string, unknown> {
  const c = change as unknown as Record<string, unknown>;
  const type = String(c['type']);
  const schema = changeSchemas[type];
  if (!schema) throw new WireEncodeError(path, `unknown change type ${JSON.stringify(type)}`);

  let out: Record<string, unknown>;
  if (change.type === 'mod-obj') {
    let shapeType = types.get(change.id) ?? opts.shapeType?.(change.id);
    const { operations, ...rest } = change;
    out = object(rest, defOf(schema), RAW, path) as Record<string, unknown>;
    out['operations'] = operations.map((op, i) => {
      const encoded = operation(op, shapeType, `${path}.operations[${i}]`);
      // a type change (group → bool, bool → path…): later values are of the new type
      if (op.type === 'set' && toCamel(op.attr) === 'type' && typeof op.val === 'string') {
        shapeType = op.val as ShapeType;
        types.set(change.id, shapeType);
      }
      return encoded;
    });
  } else {
    out = object(c, defOf(schema), change.type === 'add-obj' ? DECODED : RAW, path) as Record<
      string,
      unknown
    >;
  }
  out['type'] = kw(type);

  if (change.type === 'add-obj') types.set(change.id, change.obj.type as ShapeType);
  if (change.type === 'add-page' && change.page) {
    for (const [id, o] of Object.entries(change.page.objects ?? {})) {
      types.set(id, (o as { type: ShapeType }).type);
    }
  }
  if (change.type === 'del-component' && 'skipUndelete' in out) {
    // Penpot's key is `:skip-undelete?`; a `:`-prefixed key is written as is.
    out[':skip-undelete?'] = out['skipUndelete'];
    delete out['skipUndelete'];
  }
  return out;
}

/** `update-file` params as a typed tree (see {@link changeToTransit}). */
export function updateFileBodyToTransit(
  body: UpdateFileBody,
  opts: WireOptions = {},
): Record<string, unknown> {
  const types = new Map<string, ShapeType>();
  const enc = (changes: readonly Change[], prefix: string) =>
    changes.map((c, i) => changeToTransit(c, opts, types, `${prefix}[${i}]`));
  const out: Record<string, unknown> = {
    id: tuuid(body.id),
    sessionId: tuuid(body.sessionId),
    revn: body.revn,
    vern: body.vern,
  };
  if (body.features) out['features'] = new Set(body.features);
  if (body.changesWithMetadata) {
    out['changesWithMetadata'] = body.changesWithMetadata.map((m, i) => {
      const commit: Record<string, unknown> = { changes: enc(m.changes, `commit[${i}].changes`) };
      if (m.commitId) commit['commitId'] = tuuid(m.commitId);
      if (m.hintOrigin) commit['hintOrigin'] = kw(m.hintOrigin);
      if (m.hintEvents) commit['hintEvents'] = [...m.hintEvents];
      return commit;
    });
  }
  if (body.changes) out['changes'] = enc(body.changes, 'changes');
  if (body.skipValidate !== undefined) out['skipValidate'] = body.skipValidate;
  return out;
}

/**
 * The `update-file` request body as Transit JSON text (compact, cached).
 * Throws {@link WireEncodeError} for values that cannot be typed (unknown
 * shape type, bad instant, incomplete path segment).
 */
export function encodeUpdateFileBody(
  body: UpdateFileBody,
  opts: WireOptions & Pick<EncodeOptions, 'verbose'> = {},
): string {
  return stringify(updateFileBodyToTransit(body, opts), { verbose: opts.verbose });
}

/** The `update-file-v2` request body as Transit JSON text (see {@link encodeUpdateFileBody}). */
export function encodeUpdateFileV2Body(body: UpdateFileV2Body, opts: WireOptions = {}): string {
  const types = new Map<string, ShapeType>();
  return stringify({
    id: tuuid(body.id),
    sessionId: tuuid(body.sessionId),
    revn: body.revn,
    vern: body.vern,
    ...(body.features ? { features: new Set(body.features) } : {}),
    commits: body.commits.map((c, i) => ({
      commitId: tuuid(c.commitId),
      baseRevn: c.baseRevn,
      undoGroup: null,
      tags: [],
      changes: c.changes.map((change, j) =>
        changeToTransit(change, opts, types, `commit[${i}].changes[${j}]`),
      ),
    })),
  });
}

/** One shape (as in add-obj `obj`) as a tagged `shape` record. */
export function shapeToTransit(shapeValue: unknown): unknown {
  return shape(shapeValue, RAW, 'shape');
}

/** One attribute value typed as `mod-obj` `set` sends it. */
export function attrToTransit(attr: string, val: unknown, shapeType?: ShapeType): unknown {
  const a = toCamel(attr);
  return attrValue(a, val, shapeType, RAW, a);
}
