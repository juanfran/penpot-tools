/**
 * Transit-JSON codec (read and write), written from the Transit spec
 * (https://github.com/cognitect/transit-format) and checked against what a
 * real Penpot backend emits. Nothing here is copied from transit-js or
 * Penpot; Penpot's `common/src/app/common/transit.cljc` and the
 * `t/add-handlers!` calls in its types were only read to learn the tag names
 * and payload shapes.
 *
 * Reading:
 *   - both modes: compact (`["^ ", k, v, …]` maps, `["~#tag", v]` tagged
 *     values, `^0`/`^1`… cache codes) and verbose (`{k: v}` maps,
 *     `{"~#tag": v}` tagged values, no cache). Penpot answers in verbose mode;
 *     its frontend writes compact mode.
 *   - scalars: `~:kw`, `~$sym`, `~u` uuid, `~m` / `~t` instants, `~i` / `~n`
 *     integers, `~d` doubles, `~f` decimals, `~z` NaN/±INF, `~b` bytes,
 *     `~c` chars, `~?t`/`~?f` booleans and `~_` null (map keys), escaped
 *     strings `~~`, `~^`, `` ~` ``.
 *   - tags: `set`, `list`, `cmap`, `'` plus Penpot's `ordered-map`,
 *     `ordered-set`, `shape`, `matrix`, `point`, `rect`, `penpot/tokens-lib`,
 *     `penpot/token-set`, `penpot/token-theme`, `penpot/token`,
 *     `penpot/tokens-status`, `penpot/fills`, and the two storage encodings
 *     a `get-file` can carry: `penpot/objects-map/v2` (decoded to the plain
 *     id → shape map) and `penpot/pointer` (kept as a {@link TaggedValue}:
 *     the engine's client refuses a file that still holds one). Any other
 *     tag is kept as a {@link TaggedValue} so nothing is lost; pass
 *     `handlers` to add more.
 *
 * Record tags (`shape`, `matrix`, `penpot/token`…) decode to plain objects.
 * Their tag is remembered in a non-enumerable symbol property (see
 * {@link tagOf}) so `encode` writes them back tagged.
 *
 * Writing: compact mode with the key cache by default (`verbose: true` for
 * the verbose form). Plain-object keys become keywords (camelCase →
 * kebab-case unless `kebabKeys: false`); use a JS `Map` for string keys.
 * Plain strings stay strings, escaped when they start with `~`, `^` or `` ` ``;
 * wrap with {@link kw} / {@link uuid} to send keywords and uuids.
 */

import { pathDataToString } from './path-data.ts';

// ---------------------------------------------------------------------------
// Value types
// ---------------------------------------------------------------------------

/** A Clojure keyword (`~:name`). */
export class Keyword {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  toString(): string {
    return `:${this.name}`;
  }
  toJSON(): string {
    return this.name;
  }
}

/** A Transit uuid (`~u…`), only produced when decoding with `uuids: 'object'`. */
export class TransitUuid {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
  toString(): string {
    return this.value;
  }
  toJSON(): string {
    return this.value;
  }
}

/** Tagged value without a handler: kept verbatim so it can be written back. */
export class TaggedValue {
  readonly tag: string;
  readonly value: unknown;
  constructor(tag: string, value: unknown) {
    this.tag = tag;
    this.value = value;
  }
}

/** Non-enumerable marker carrying the Transit tag a value was decoded from. */
export const TRANSIT_TAG: unique symbol = Symbol.for('penpot-tools/transit-tag') as never;

export function kw(name: string): Keyword {
  return new Keyword(name);
}
export function uuid(value: string): TransitUuid {
  return new TransitUuid(value);
}
export function tagged(tag: string, value: unknown): TaggedValue {
  return new TaggedValue(tag, value);
}
/** Mark `value` (object or array) so `encode` writes it as `["~#tag", value]`. */
export function withTag<T extends object>(tag: string, value: T): T {
  Object.defineProperty(value, TRANSIT_TAG, { value: tag, enumerable: false, configurable: true });
  return value;
}
/** Non-enumerable marker on decoded `ordered-map` objects holding their entries in order. */
export const ORDERED_ENTRIES: unique symbol = Symbol.for(
  'penpot-tools/transit-ordered-entries',
) as never;

/**
 * Entries of a decoded map in wire order. For an `ordered-map` decoded to a
 * plain object this is the true order even for integer-like keys, which JS
 * objects would otherwise sort first.
 */
export function orderedEntries(value: object): Array<[string, unknown]> {
  if (value instanceof Map) return [...value].map(([k, v]) => [keyToString(k) ?? String(k), v]);
  const e = (value as { [ORDERED_ENTRIES]?: Array<[string, unknown]> })[ORDERED_ENTRIES];
  return e ?? Object.entries(value);
}

/** Tag a decoded record came from (`shape`, `penpot/token-set`…), if any. */
export function tagOf(value: unknown): string | undefined {
  if (value instanceof TaggedValue) return value.tag;
  if (value !== null && typeof value === 'object') {
    return (value as { [TRANSIT_TAG]?: string })[TRANSIT_TAG];
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Key conversion (same rules as Penpot's JSON API)
// ---------------------------------------------------------------------------

/** `fill-color` → `fillColor`, `skip-undelete?` → `skipUndelete`, `r1` → `r1`. */
export function toCamel(name: string): string {
  if (!name.includes('-') && !name.includes('_') && !/[?!]$/.test(name)) return name;
  const parts = name.replace(/[?!]+$/, '').split(/[-_]+/);
  let out = parts[0] ?? '';
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i]!;
    if (p.length > 0) out += p[0]!.toUpperCase() + p.slice(1);
  }
  return out;
}

/** `layoutItemHSizing` → `layout-item-h-sizing`. Digits stay attached (`r1`, `x1`). */
export function toKebab(name: string): string {
  if (!/[A-Z]/.test(name)) return name;
  return name.replace(/[A-Z]/g, (c, i: number) => (i === 0 ? '' : '-') + c.toLowerCase());
}

// ---------------------------------------------------------------------------
// Cache (shared rules for reader and writer)
// ---------------------------------------------------------------------------

const CACHE_DIGITS = 44;
const CACHE_BASE = 48;
const CACHE_MAX = CACHE_DIGITS * CACHE_DIGITS;

function isCacheable(s: string, asMapKey: boolean): boolean {
  if (s.length <= 3) return false;
  if (asMapKey) return true;
  if (s.charCodeAt(0) !== 126 /* ~ */) return false;
  const c = s.charCodeAt(1);
  return c === 58 /* : */ || c === 36 /* $ */ || c === 35 /* # */;
}

function isCacheCode(s: string): boolean {
  return s.length > 1 && s.charCodeAt(0) === 94 /* ^ */ && s.charCodeAt(1) !== 32 /* space */;
}

function codeToIndex(code: string): number {
  if (code.length === 2) return code.charCodeAt(1) - CACHE_BASE;
  return (code.charCodeAt(1) - CACHE_BASE) * CACHE_DIGITS + (code.charCodeAt(2) - CACHE_BASE);
}

function indexToCode(i: number): string {
  const hi = Math.floor(i / CACHE_DIGITS);
  const lo = String.fromCharCode((i % CACHE_DIGITS) + CACHE_BASE);
  return hi === 0 ? '^' + lo : '^' + String.fromCharCode(hi + CACHE_BASE) + lo;
}

// ---------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------

/** What a {@link TagHandler} can do besides reading its payload. */
export interface TagContext {
  /**
   * Decode a Transit-JSON string embedded in the payload (its own document:
   * fresh cache), with the same options as the outer decode.
   */
  decodeNested(text: string): unknown;
}

export type TagHandler = (
  value: unknown,
  tag: string,
  opts: ResolvedDecodeOptions,
  ctx: TagContext,
) => unknown;

export interface DecodeOptions {
  /** Convert keyword map keys from kebab-case to camelCase (as Penpot's JSON API does). Default false. */
  camelCaseKeys?: boolean;
  /** Keyword values as plain strings (default) or {@link Keyword} instances. */
  keywords?: 'string' | 'object';
  /** UUIDs as plain strings (default) or {@link TransitUuid} instances. */
  uuids?: 'string' | 'object';
  /** `set` / `ordered-set` as JS `Set` (default) or arrays. */
  sets?: 'set' | 'array';
  /** Instants as `Date` (default), ISO strings or epoch milliseconds. */
  instants?: 'date' | 'iso' | 'ms';
  /** Maps as plain objects (default) or JS `Map`s (keeps keyword/string key distinction). */
  maps?: 'object' | 'map';
  /** Extra / overriding tag handlers. Receives the already-decoded tag payload. */
  handlers?: Record<string, TagHandler>;
}

export type ResolvedDecodeOptions = Required<Omit<DecodeOptions, 'handlers'>> & {
  handlers: Record<string, TagHandler>;
};

/**
 * Options that make a Transit `get-file` decode to exactly what the JSON API
 * returns (camelCase keys, plain strings, arrays for sets, ISO instants, path
 * content as an SVG-like string) — checked attribute by attribute against a
 * 12 MB real file. Token libraries still come back with their ids (the JSON
 * API replaces them with a DTCG export), which is why we read in Transit.
 */
export const JSON_COMPAT: DecodeOptions = {
  camelCaseKeys: true,
  keywords: 'string',
  uuids: 'string',
  sets: 'array',
  instants: 'iso',
  maps: 'object',
  handlers: {
    'penpot/path-data': (v, tag) =>
      v instanceof Uint8Array ? pathDataToString(v) : new TaggedValue(tag, v),
  },
};

/** Marker for a decoded `~#tag` string, only lives inside the decoder. */
class Tag {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
}

function recordHandler(value: unknown, tag: string): unknown {
  if (value !== null && typeof value === 'object') return withTag(tag, value as object);
  return new TaggedValue(tag, value);
}

function setHandler(value: unknown, tag: string, opts: ResolvedDecodeOptions): unknown {
  const items = Array.isArray(value) ? value : [];
  if (opts.sets === 'array') return tag === 'set' ? items : withTag(tag, items);
  const s = new Set(items);
  return tag === 'set' ? s : withTag(tag, s);
}

function pairsToMap(pairs: unknown[], opts: ResolvedDecodeOptions, flat: boolean): unknown {
  const entries: Array<[unknown, unknown]> = [];
  if (flat) {
    for (let i = 0; i + 1 < pairs.length; i += 2) entries.push([pairs[i], pairs[i + 1]]);
  } else {
    for (const p of pairs) {
      if (Array.isArray(p) && p.length === 2) entries.push([p[0], p[1]]);
    }
  }
  return buildMap(entries, opts);
}

function orderedMapHandler(value: unknown, tag: string, opts: ResolvedDecodeOptions): unknown {
  if (!Array.isArray(value)) {
    // Some writers emit the payload as a map already.
    return value !== null && typeof value === 'object' ? withTag(tag, value) : value;
  }
  // Penpot writes `(vec linked-map)`: a vector of [k v] pairs. Accept the
  // flat [k v k v] form too.
  const flat = value.length > 0 && !value.every((p) => Array.isArray(p) && p.length === 2);
  const out = withTag(tag, pairsToMap(value, opts, flat) as object);
  if (!(out instanceof Map)) {
    // A plain object reorders integer-like keys ("1", "20"); keep the real order.
    const entries: Array<[string, unknown]> = [];
    if (flat)
      for (let i = 0; i + 1 < value.length; i += 2)
        entries.push([keyToString(value[i]) ?? '', value[i + 1]]);
    else
      for (const [k, v] of value as Array<[unknown, unknown]>)
        entries.push([keyToString(k) ?? '', v]);
    Object.defineProperty(out, ORDERED_ENTRIES, {
      value: entries,
      enumerable: false,
      configurable: true,
    });
  }
  return out;
}

/** Tag of Penpot's `ObjectsMap` (`common/src/app/common/types/objects_map.cljc`). */
export const OBJECTS_MAP_TAG = 'penpot/objects-map/v2';

/**
 * `penpot/objects-map/v2`: a page's `objects` stored with the
 * `fdata/objects-map` feature. The payload is `{id: "<transit>"}` where each
 * value is one shape written by `t/encode-str` as its own compact Transit
 * document (own cache), or `null` for an entry never compacted. Penpot
 * ≥ 2.20 sends it whatever features the client declares (backend commit
 * a474de4abf), so it decodes to the same plain id → shape map the backend
 * sends for a file without the feature.
 */
function objectsMapHandler(
  value: unknown,
  tag: string,
  opts: ResolvedDecodeOptions,
  ctx: TagContext,
): unknown {
  const nested = (v: unknown): unknown => (typeof v === 'string' ? ctx.decodeNested(v) : v);
  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    for (const [k, v] of value) out.set(k, nested(v));
    return out;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return new TaggedValue(tag, value);
  }
  const obj = value as Record<string, unknown>;
  if (opts.maps === 'map') {
    const out = new Map<unknown, unknown>();
    for (const k of Object.keys(obj)) out.set(k, nested(obj[k]));
    return out;
  }
  for (const k of Object.keys(obj)) obj[k] = nested(obj[k]);
  return obj;
}

export const DEFAULT_HANDLERS: Readonly<Record<string, TagHandler>> = {
  "'": (v) => v,
  set: setHandler,
  'ordered-set': setHandler,
  list: (v) => v,
  cmap: (v, _t, opts) => {
    const entries: Array<[unknown, unknown]> = [];
    const arr = Array.isArray(v) ? v : [];
    for (let i = 0; i + 1 < arr.length; i += 2) entries.push([arr[i], arr[i + 1]]);
    return opts.maps === 'map' ? new Map(entries) : buildMap(entries, opts);
  },
  'ordered-map': orderedMapHandler,
  shape: recordHandler,
  matrix: recordHandler,
  point: recordHandler,
  rect: recordHandler,
  'penpot/tokens-lib': recordHandler,
  'penpot/token-set': recordHandler,
  'penpot/token-theme': recordHandler,
  'penpot/token': recordHandler,
  'penpot/tokens-status': recordHandler,
  'penpot/fills': recordHandler,
  [OBJECTS_MAP_TAG]: objectsMapHandler,
};

function keyToString(k: unknown): string | undefined {
  if (typeof k === 'string') return k;
  if (k instanceof Keyword) return k.name;
  if (k instanceof TransitUuid) return k.value;
  if (typeof k === 'number' || typeof k === 'boolean' || typeof k === 'bigint') return String(k);
  if (k === null) return 'null';
  if (k instanceof Date) return k.toISOString();
  return undefined;
}

function buildMap(entries: Array<[unknown, unknown]>, opts: ResolvedDecodeOptions): unknown {
  if (opts.maps === 'map') return new Map(entries);
  const obj: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    const s = keyToString(k);
    if (s === undefined) return new Map(entries); // composite keys: cannot be an object
    obj[s] = v;
  }
  return obj;
}

class Decoder {
  private cache: string[] = [];
  private idx = 0;
  private readonly opts: ResolvedDecodeOptions;
  /** Wire key → object key, for `maps: 'object'` (keys repeat a lot). */
  private readonly keyMemo = new Map<string, string>();
  private readonly ctx: TagContext;

  constructor(opts: ResolvedDecodeOptions) {
    this.opts = opts;
    this.ctx = { decodeNested: (text) => this.decodeNested(text) };
  }

  /**
   * An embedded Transit document: its cache starts empty and the outer one
   * is restored after. The key memo is shared (it maps resolved wire text,
   * which does not depend on the cache).
   */
  private decodeNested(text: string): unknown {
    const cache = this.cache;
    const idx = this.idx;
    this.cache = [];
    this.idx = 0;
    try {
      return this.decode(JSON.parse(text), false, false);
    } finally {
      this.cache = cache;
      this.idx = idx;
    }
  }

  private cacheWrite(v: string): void {
    if (this.idx === CACHE_MAX) this.idx = 0;
    this.cache[this.idx++] = v;
  }

  decode(node: unknown, asMapKey: boolean, tagValue: boolean): unknown {
    if (node === null || node === undefined) return null;
    if (typeof node === 'string') return this.decodeString(node, asMapKey);
    if (Array.isArray(node)) {
      if (node[0] === '^ ') return this.decodeArrayMap(node);
      return this.decodeArray(node, asMapKey, tagValue);
    }
    if (typeof node === 'object') return this.decodeObject(node as Record<string, unknown>);
    return node;
  }

  private decodeString(s: string, asMapKey: boolean): unknown {
    // The cache keeps the raw string: how it parses depends on where it is
    // read (a keyword is camelCased only as a map key).
    if (isCacheable(s, asMapKey)) {
      this.cacheWrite(s);
      return this.parseString(s, asMapKey);
    }
    if (isCacheCode(s)) {
      const raw = this.cache[codeToIndex(s)];
      if (typeof raw !== 'string') throw new Error(`transit: unknown cache code ${s}`);
      return this.parseString(raw, asMapKey);
    }
    return this.parseString(s, asMapKey);
  }

  private parseString(s: string, asMapKey: boolean): unknown {
    if (s.charCodeAt(0) !== 126 /* ~ */ || s.length < 2) return s;
    const c = s[1]!;
    const rest = s.slice(2);
    switch (c) {
      case '~':
      case '^':
      case '`':
        return s.slice(1);
      case '#':
        return new Tag(rest);
      case ':':
        // Map keys always come back as Keyword so `buildMap` can tell them
        // from string keys; values follow the `keywords` option.
        if (asMapKey) return new Keyword(this.opts.camelCaseKeys ? toCamel(rest) : rest);
        return this.opts.keywords === 'object' ? new Keyword(rest) : rest;
      case 'u':
        return this.opts.uuids === 'object' ? new TransitUuid(rest) : rest;
      case 'm':
        return this.instant(new Date(Number(rest)), Number(rest));
      case 't': {
        const d = new Date(rest);
        return this.instant(d, d.getTime());
      }
      case 'i': {
        const n = Number(rest);
        if (Number.isSafeInteger(n)) return n;
        try {
          return BigInt(rest);
        } catch {
          return new TaggedValue('i', rest);
        }
      }
      case 'n':
        try {
          return BigInt(rest);
        } catch {
          return new TaggedValue('n', rest);
        }
      case 'd':
        return Number(rest);
      case 'z':
        if (rest === 'NaN') return NaN;
        if (rest === 'INF') return Infinity;
        if (rest === '-INF') return -Infinity;
        return new TaggedValue('z', rest);
      case 'b':
        return Uint8Array.from(Buffer.from(rest, 'base64'));
      case 'c':
        return rest;
      case '?':
        return rest === 't';
      case '_':
        return null;
      case '$':
        return new TaggedValue('$', rest);
      default:
        // Unknown scalar tag (`~f` decimal, `~r` uri, custom): keep it.
        return new TaggedValue(c, rest);
    }
  }

  private instant(d: Date, ms: number): unknown {
    if (this.opts.instants === 'ms') return ms;
    if (this.opts.instants === 'iso') return Number.isNaN(ms) ? null : d.toISOString();
    return d;
  }

  private applyTag(tag: string, payload: unknown, asMapKey: boolean): unknown {
    const handler = this.opts.handlers[tag];
    if (handler) return handler(this.decode(payload, asMapKey, true), tag, this.opts, this.ctx);
    return new TaggedValue(tag, this.decode(payload, asMapKey, false));
  }

  private decodeArray(node: unknown[], asMapKey: boolean, tagValue: boolean): unknown {
    if (tagValue) {
      const out: unknown[] = Array.from({ length: node.length });
      for (let i = 0; i < node.length; i++) out[i] = this.decode(node[i], asMapKey, false);
      return out;
    }
    if (node.length === 2 && typeof node[0] === 'string') {
      const mark = this.idx;
      const head = this.decode(node[0], false, false);
      if (head instanceof Tag) return this.applyTag(head.name, node[1], asMapKey);
      // Not a tag: forget whatever the probe cached and decode normally.
      this.idx = mark;
    }
    const out: unknown[] = Array.from({ length: node.length });
    for (let i = 0; i < node.length; i++) out[i] = this.decode(node[i], asMapKey, false);
    return out;
  }

  /**
   * Object key for a wire map key, honouring the cache exactly like
   * `decodeString(raw, true)` would. Keys that decode to an exotic scalar
   * (`~f`, `~$`…) keep their wire text.
   */
  /**
   * Set right before decoding the value of a `plugin-data` key: the next map
   * keeps its keys as written. They are plugin namespaces (`:my-plugin`),
   * data rather than attribute names; camelCasing them would lose the name.
   */
  private verbatimNext = false;

  private valueOf(key: string, node: unknown): unknown {
    this.verbatimNext = this.opts.camelCaseKeys && key === 'pluginData';
    try {
      return this.decode(node, false, false);
    } finally {
      this.verbatimNext = false;
    }
  }

  /** Whether the map being decoded keeps its keys verbatim (consumes the flag). */
  private takeVerbatim(): boolean {
    const v = this.verbatimNext;
    this.verbatimNext = false;
    return v;
  }

  private objectKey(raw: unknown, verbatim = false): string {
    if (typeof raw !== 'string') return keyToString(this.decode(raw, true, false)) ?? String(raw);
    let wire = raw;
    if (isCacheable(raw, true)) this.cacheWrite(raw);
    else if (isCacheCode(raw)) {
      const hit = this.cache[codeToIndex(raw)];
      if (typeof hit !== 'string') throw new Error(`transit: unknown cache code ${raw}`);
      wire = hit;
    }
    if (verbatim)
      return wire.startsWith('~:')
        ? wire.slice(2)
        : (keyToString(this.parseString(wire, true)) ?? wire);
    let key = this.keyMemo.get(wire);
    if (key === undefined) {
      key = keyToString(this.parseString(wire, true)) ?? wire;
      this.keyMemo.set(wire, key);
    }
    return key;
  }

  private decodeArrayMap(node: unknown[]): unknown {
    const verbatim = this.takeVerbatim();
    if (this.opts.maps === 'object') {
      const obj: Record<string, unknown> = {};
      for (let i = 1; i + 1 < node.length; i += 2) {
        const key = this.objectKey(node[i], verbatim);
        obj[key] = this.valueOf(key, node[i + 1]);
      }
      return obj;
    }
    return this.decodeArrayMapEntries(node);
  }

  private decodeArrayMapEntries(node: unknown[]): unknown {
    const entries: Array<[unknown, unknown]> = [];
    for (let i = 1; i + 1 < node.length; i += 2) {
      const k = this.decode(node[i], true, false);
      const v = this.decode(node[i + 1], false, false);
      entries.push([k, v]);
    }
    return buildMap(entries, this.opts);
  }

  private decodeObject(obj: Record<string, unknown>): unknown {
    const verbatim = this.takeVerbatim();
    const keys = Object.keys(obj);
    if (keys.length === 1) {
      const head = this.decode(keys[0], false, false);
      if (head instanceof Tag) return this.applyTag(head.name, obj[keys[0]!], false);
    }
    if (this.opts.maps === 'object') {
      const out: Record<string, unknown> = {};
      for (const k of keys) {
        const key = this.objectKey(k, verbatim);
        out[key] = this.valueOf(key, obj[k]);
      }
      return out;
    }
    const entries: Array<[unknown, unknown]> = [];
    for (const k of keys)
      entries.push([this.decode(k, true, false), this.decode(obj[k], false, false)]);
    return buildMap(entries, this.opts);
  }
}

function resolveDecode(opts: DecodeOptions = {}): ResolvedDecodeOptions {
  return {
    camelCaseKeys: opts.camelCaseKeys ?? false,
    keywords: opts.keywords ?? 'string',
    uuids: opts.uuids ?? 'string',
    sets: opts.sets ?? 'set',
    instants: opts.instants ?? 'date',
    maps: opts.maps ?? 'object',
    handlers: { ...DEFAULT_HANDLERS, ...opts.handlers },
  };
}

/** Decode an already `JSON.parse`d Transit tree. */
export function decode(json: unknown, opts?: DecodeOptions): unknown {
  return new Decoder(resolveDecode(opts)).decode(json, false, false);
}

/** Parse a Transit-JSON string. */
export function parse(text: string, opts?: DecodeOptions): unknown {
  return decode(JSON.parse(text), opts);
}

// ---------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------

export interface EncodeOptions {
  /** Verbose mode: maps as JSON objects, `{"~#tag": v}`, no cache. Default false (compact). */
  verbose?: boolean;
  /** Plain-object keys are written as keywords (default true). False: as strings. */
  keywordKeys?: boolean;
  /** Convert camelCase plain-object keys to kebab-case keywords (default true). */
  kebabKeys?: boolean;
}

class WriteCache {
  private map = new Map<string, string>();
  private idx = 0;

  write(s: string, asMapKey: boolean): string {
    if (!isCacheable(s, asMapKey)) return s;
    if (this.idx === CACHE_MAX) {
      this.map.clear();
      this.idx = 0;
    }
    const code = this.map.get(s);
    if (code !== undefined) return code;
    this.map.set(s, indexToCode(this.idx++));
    return s;
  }
}

function escapeString(s: string): string {
  if (s.length === 0) return s;
  const c = s.charCodeAt(0);
  if (c === 126 /* ~ */ || c === 94 /* ^ */ || c === 96 /* ` */) return '~' + s;
  return s;
}

function isPlainObject(v: object): boolean {
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

class Encoder {
  private readonly cache: WriteCache | null;
  private readonly verbose: boolean;
  private readonly keywordKeys: boolean;
  private readonly kebabKeys: boolean;

  constructor(opts: EncodeOptions) {
    this.verbose = opts.verbose ?? false;
    this.cache = this.verbose ? null : new WriteCache();
    this.keywordKeys = opts.keywordKeys ?? true;
    this.kebabKeys = opts.kebabKeys ?? true;
  }

  private str(s: string, asMapKey: boolean): string {
    return this.cache ? this.cache.write(s, asMapKey) : s;
  }

  /** A scalar as a string (needed for map keys and for tagged scalars). */
  private scalarString(v: unknown, asMapKey: boolean): string | undefined {
    if (typeof v === 'string') return this.str(escapeString(v), asMapKey);
    if (v instanceof Keyword) return this.str('~:' + v.name, asMapKey);
    if (v instanceof TransitUuid) return this.str('~u' + v.value, asMapKey);
    if (v === null || v === undefined) return this.str('~_', asMapKey);
    if (typeof v === 'boolean') return this.str(v ? '~?t' : '~?f', asMapKey);
    if (typeof v === 'bigint') return this.str('~n' + v.toString(), asMapKey);
    if (typeof v === 'number') {
      if (Number.isNaN(v)) return this.str('~zNaN', asMapKey);
      if (v === Infinity) return this.str('~zINF', asMapKey);
      if (v === -Infinity) return this.str('~z-INF', asMapKey);
      return this.str(Number.isInteger(v) ? '~i' + v : '~d' + v, asMapKey);
    }
    if (v instanceof Date) return this.str('~m' + v.getTime(), asMapKey);
    if (v instanceof Uint8Array)
      return this.str('~b' + Buffer.from(v).toString('base64'), asMapKey);
    if (v instanceof TaggedValue && v.tag.length === 1 && typeof v.value === 'string') {
      return this.str('~' + v.tag + v.value, asMapKey);
    }
    return undefined;
  }

  private objectKey(k: string): string {
    if (k.startsWith(':')) return this.str('~:' + k.slice(1), true);
    if (!this.keywordKeys) return this.str(escapeString(k), true);
    return this.str('~:' + (this.kebabKeys ? toKebab(k) : k), true);
  }

  /**
   * A tagged value. `rep` is a thunk: the tag is written before its value,
   * so it must take its cache code before anything inside the value does,
   * or the reader resolves later `^` codes to the wrong strings.
   */
  private tag(tag: string, rep: () => unknown): unknown {
    const t = this.str('~#' + tag, false);
    const value = rep();
    if (this.verbose) return { [t]: value };
    return [t, value];
  }

  private map(entries: Array<[unknown, unknown]>, plainKeys: boolean): unknown {
    // Keys must all be scalars; otherwise Transit needs a `cmap`.
    if (!plainKeys) {
      const composite = entries.some(([k]) => this.isComposite(k));
      if (composite) {
        return this.tag('cmap', () => {
          const flat: unknown[] = [];
          for (const [k, v] of entries) flat.push(this.enc(k), this.enc(v));
          return flat;
        });
      }
    }
    if (this.verbose) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of entries) {
        const key = plainKeys ? this.objectKey(k as string) : this.scalarString(k, true)!;
        out[key] = this.enc(v);
      }
      return out;
    }
    const out: unknown[] = ['^ '];
    for (const [k, v] of entries) {
      const key = plainKeys ? this.objectKey(k as string) : this.scalarString(k, true)!;
      out.push(key, this.enc(v));
    }
    return out;
  }

  private isComposite(k: unknown): boolean {
    if (k === null || k === undefined) return false;
    if (typeof k !== 'object') return false;
    return !(
      k instanceof Keyword ||
      k instanceof TransitUuid ||
      k instanceof Date ||
      k instanceof Uint8Array ||
      (k instanceof TaggedValue && k.tag.length === 1)
    );
  }

  enc(v: unknown): unknown {
    if (v === null || v === undefined) return null;
    switch (typeof v) {
      case 'string':
        return this.str(escapeString(v), false);
      case 'boolean':
        return v;
      case 'number':
        if (!Number.isFinite(v)) return this.scalarString(v, false);
        if (Number.isInteger(v) && !Number.isSafeInteger(v))
          return this.str('~i' + BigInt(v), false);
        return v;
      case 'bigint':
        return this.str('~n' + v.toString(), false);
      case 'object':
        break;
      default:
        throw new Error(`transit: cannot encode a ${typeof v}`);
    }
    const o = v as object;
    if (
      o instanceof Keyword ||
      o instanceof TransitUuid ||
      o instanceof Date ||
      o instanceof Uint8Array
    ) {
      return this.scalarString(o, false);
    }
    if (o instanceof TaggedValue) {
      if (o.tag.length === 1 && typeof o.value === 'string') return this.scalarString(o, false);
      return this.tag(o.tag, () => this.enc(o.value));
    }
    const tag = (o as { [TRANSIT_TAG]?: string })[TRANSIT_TAG];
    if (o instanceof Set) {
      return this.tag(tag ?? 'set', () => [...o].map((x) => this.enc(x)));
    }
    if (Array.isArray(o)) {
      if (tag === 'set' || tag === 'ordered-set' || tag === 'list' || tag === 'penpot/fills') {
        return this.tag(tag, () => o.map((x) => this.enc(x)));
      }
      return o.map((x) => this.enc(x));
    }
    if (o instanceof Map) {
      if (tag === 'ordered-map') {
        return this.tag(tag, () => [...o].map(([k, val]) => [this.enc(k), this.enc(val)]));
      }
      return tag ? this.tag(tag, () => this.map([...o], false)) : this.map([...o], false);
    }
    if (isPlainObject(o) || tag !== undefined) {
      const entries = Object.entries(o).filter(([, val]) => val !== undefined);
      if (tag === 'ordered-map') {
        // Keys of an ordered-map are kept as given (Penpot uses string keys there).
        return this.tag(tag, () =>
          entries.map(([k, val]) => [this.str(escapeString(k), false), this.enc(val)]),
        );
      }
      return tag ? this.tag(tag, () => this.map(entries, true)) : this.map(entries, true);
    }
    throw new Error(`transit: cannot encode ${Object.prototype.toString.call(o)}`);
  }
}

/** Encode a JS value to a Transit-JSON tree (ready for `JSON.stringify`). */
export function encode(value: unknown, opts: EncodeOptions = {}): unknown {
  const enc = new Encoder(opts);
  const isScalar =
    value === null ||
    value === undefined ||
    typeof value !== 'object' ||
    value instanceof Keyword ||
    value instanceof TransitUuid ||
    value instanceof Date ||
    value instanceof Uint8Array;
  if (isScalar) {
    // Top-level scalars must be quoted.
    const inner = enc.enc(value);
    return opts.verbose ? { "~#'": inner } : ["~#'", inner];
  }
  return enc.enc(value);
}

/** Encode a JS value to a Transit-JSON string. */
export function stringify(value: unknown, opts?: EncodeOptions): string {
  return JSON.stringify(encode(value, opts));
}
