/**
 * Conversions of a page or layer to code, kept per state of what they read.
 *
 * One `get_html` builds the same code more than once over a session (the
 * page again, a part its outline measured and the agent then fetches), and
 * on a big page a build takes most of the call. A build is reused only for
 * the same page object at the same revision, with the same options and the
 * same library files, token sources and semantic rules: the caller puts all
 * of that in the key ({@link stateOf} for the objects).
 *
 * Bounded by entries and characters, least recently used first out. A page
 * read at a new state drops the builds of its old ones, which can never be
 * asked for again and would keep the old page in memory.
 */

/** What every bundle has: its text, for the size bound. */
interface CodeText {
  code: string;
  css: string;
  designCss: string;
}

interface Entry {
  scope: string;
  state: string;
  build: Promise<CodeText>;
  chars: number;
}

const ids = new WeakMap<object, number>();
let lastId = 0;

/**
 * A key for `object` as it is now: the replica replaces a file's objects on
 * a refetch (even at the same revision) and updates them in place, with a
 * new revision, on a write.
 */
export function stateOf(object: object, revn?: number): string {
  let id = ids.get(object);
  if (id === undefined) ids.set(object, (id = ++lastId));
  return revn === undefined ? `${id}` : `${id}@${revn}`;
}

export class CodeCache {
  private readonly entries = new Map<string, Entry>();
  private chars = 0;

  constructor(
    private readonly max = 64,
    private readonly maxChars = 24_000_000,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  /**
   * The build for `key` of `scope` (a page of a file) at `state`, made with
   * `build` on a miss. Concurrent callers share one build; a failed one is
   * not kept. The result is shared: do not mutate it.
   */
  get<T extends CodeText>(
    at: { scope: string; state: string },
    key: string,
    build: () => Promise<T>,
  ): Promise<T> {
    const id = JSON.stringify([at.scope, at.state, key]);
    const hit = this.entries.get(id);
    if (hit) {
      this.entries.delete(id);
      this.entries.set(id, hit); // most recent last
      return hit.build as Promise<T>;
    }
    for (const [k, e] of this.entries)
      if (e.scope === at.scope && e.state !== at.state) this.drop(k);
    const made = build();
    const entry: Entry = { ...at, build: made, chars: 0 };
    this.entries.set(id, entry);
    made.then(
      (b) => {
        if (this.entries.get(id) !== entry) return;
        entry.chars = b.code.length + b.css.length + b.designCss.length;
        this.chars += entry.chars;
        this.trim();
      },
      () => {
        if (this.entries.get(id) === entry) this.drop(id);
      },
    );
    this.trim();
    return made;
  }

  private drop(id: string): void {
    this.chars -= this.entries.get(id)?.chars ?? 0;
    this.entries.delete(id);
  }

  private trim(): void {
    for (const id of this.entries.keys()) {
      if (this.entries.size <= this.max && this.chars <= this.maxChars) break;
      this.drop(id);
    }
  }
}
