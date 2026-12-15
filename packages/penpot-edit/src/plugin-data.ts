/**
 * Plugin data namespaces: what an agent writes ↔ the keyword Penpot stores.
 *
 * Penpot keeps plugin data as `{:plugin-data {<keyword> {key value}}}` on a
 * shape, page, file, library colour, typography or component. Its plugin API
 * only ever reads two kinds of keyword:
 *
 * - `getSharedPluginData(ns, key)` reads `:shared/<ns>` (any plugin);
 * - `getPluginData(key)` reads `:plugin/<plugin-id>` (the plugin's own data;
 *   the id is the UUID Penpot gave the plugin when it was installed).
 *
 * So a namespace as an agent writes it maps to a stored keyword:
 *
 * | written           | stored              | a plugin reads it with             |
 * |-------------------|---------------------|------------------------------------|
 * | `my-plugin`       | `shared/my-plugin`  | `getSharedPluginData("my-plugin")` |
 * | `<uuid>`          | `plugin/<uuid>`     | that plugin's `getPluginData`      |
 * | `shared/x`, `plugin/x` | as written     | (as above)                         |
 * | `:raw`            | `raw`, verbatim     | no plugin API (data of another tool) |
 *
 * Reads show a stored keyword in the same notation (`displayNamespace`), so
 * what an agent reads it can write back.
 */

type Rec = Record<string, unknown>;

/** `{namespace: {key: value | null}}`: values are strings; `null` removes the key. */
export type PluginDataInput = Record<string, Record<string, string | null>>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The keyword (without `:`) Penpot stores for a namespace as written. */
export function storedNamespace(ns: string): string {
  if (ns.startsWith(':')) return ns.slice(1);
  if (ns.startsWith('shared/') || ns.startsWith('plugin/')) return ns;
  if (UUID_RE.test(ns)) return `plugin/${ns.toLowerCase()}`;
  return `shared/${ns}`;
}

/** A stored keyword in the notation agents write (inverse of {@link storedNamespace}). */
export function displayNamespace(stored: string): string {
  if (stored.startsWith('shared/')) {
    const ns = stored.slice('shared/'.length);
    // `shared/<uuid>` written as `<uuid>` would land in plugin/: keep the prefix
    return UUID_RE.test(ns) || ns.startsWith(':') ? stored : ns;
  }
  if (stored.startsWith('plugin/')) {
    const id = stored.slice('plugin/'.length);
    return UUID_RE.test(id) ? id : stored;
  }
  return `:${stored}`;
}

/** Shape-independent check of a `pluginData` patch (strings only; `null` removes a key). */
export function checkPluginData(ctx: { fail(m: string): never }, v: unknown, at: string): void {
  if (!v || typeof v !== 'object' || Array.isArray(v))
    ctx.fail(`${at}: expected {namespace: {key: "value" | null}} (null removes the key)`);
  for (const [ns, keys] of Object.entries(v as Rec)) {
    const stored = storedNamespace(ns);
    if (!ns.trim() || stored.endsWith('/') || stored === '')
      ctx.fail(
        `${at}: namespace ${JSON.stringify(ns)} is empty; use the name plugins read it with (e.g. "my-plugin" → getSharedPluginData("my-plugin", key))`,
      );
    if (!keys || typeof keys !== 'object' || Array.isArray(keys))
      ctx.fail(`${at}.${ns}: expected {key: "value" | null}`);
    for (const [k, val] of Object.entries(keys as Rec)) {
      if (val !== null && typeof val !== 'string')
        ctx.fail(
          `${at}.${ns}.${k}: expected a string (plugin data stores strings; JSON.stringify an object) or null to remove it`,
        );
    }
  }
}

/**
 * The keys of `data` that change `current` (Penpot's stored plugin data of
 * the object), as `{namespace (stored), key, value}` in input order.
 */
export function pluginDataEdits(
  current: unknown,
  data: PluginDataInput,
): Array<{ namespace: string; key: string; value: string | null }> {
  const cur = (current ?? {}) as Record<string, Record<string, string> | undefined>;
  const out: Array<{ namespace: string; key: string; value: string | null }> = [];
  for (const [ns, keys] of Object.entries(data)) {
    const stored = storedNamespace(ns);
    for (const [key, value] of Object.entries(keys)) {
      if ((cur[stored]?.[key] ?? null) === value) continue;
      out.push({ namespace: stored, key, value });
    }
  }
  return out;
}

/** Namespaces of stored plugin data that hold keys, as agents write them (removing the last key leaves `{}`, as Penpot). */
export function pluginNamespaces(data: unknown): string[] {
  return Object.entries((data ?? {}) as Rec)
    .filter(([, kv]) => kv && typeof kv === 'object' && Object.keys(kv).length > 0)
    .map(([ns]) => displayNamespace(ns));
}
