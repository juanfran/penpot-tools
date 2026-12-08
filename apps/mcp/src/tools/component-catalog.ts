/**
 * The component catalog `list_assets({kind:"components"})` prints: a file's
 * own components and its linked libraries', one entry per component or
 * variant set (its variants listed under it), with what an agent needs to
 * pick one and use it — name and path, ids (component: `instantiate`,
 * `data-component`; main: `get_html`, `get_screenshot`, `download_asset`),
 * size of the main, variant properties, annotation. Filtered by `query`
 * (every term, in name / path / properties / annotation) and paged.
 */
import {
  componentFullName,
  componentsOf,
  variantComponents,
  variantSetProperties,
  type ComponentRecord,
  type ReplicaFile,
  type Uuid,
} from '@penpot-tools/penpot-edit';

export interface CatalogSource {
  file: ReplicaFile;
  /** The file being read (else a linked library). */
  local: boolean;
}

export interface CatalogOptions {
  /** Copies (in the file) of components of libraries not in the sources ({@link unreadableCopies}). */
  unreadable?: UnreadableCopies;
  query?: string;
  /** Entries (a component, or a variant set with its variants) per page. Default 50. */
  limit?: number;
  offset?: number;
}

/** Variants listed under one set at most; the rest are counted. */
const MAX_VARIANTS = 40;
const ANNOTATION_CHARS = 120;

interface Line {
  text: string;
  /** Lowercased text the query terms are matched against. */
  search: string;
}

interface Entry {
  source: number;
  name: string;
  head: Line;
  /** Variants of a set (empty for a plain component). */
  variants: Line[];
}

const round = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : '?');

function annotation(c: ComponentRecord): string {
  const a = c.annotation?.replace(/\s+/g, ' ').trim();
  if (!a) return '';
  return ` — "${a.length > ANNOTATION_CHARS ? `${a.slice(0, ANNOTATION_CHARS - 1)}…` : a}"`;
}

function mainOf(file: ReplicaFile, c: ComponentRecord): Record<string, unknown> | undefined {
  const objects = file.data.pagesIndex[c.mainInstancePage]?.objects as unknown as
    | Record<string, Record<string, unknown>>
    | undefined;
  return objects?.[c.mainInstanceId];
}

/** `<component id> · main <main id> 24×24` */
function ids(file: ReplicaFile, c: ComponentRecord): string {
  const main = mainOf(file, c);
  return `${c.id} · main ${c.mainInstanceId}${main ? ` ${round(main['width'])}×${round(main['height'])}` : ' (missing)'}`;
}

const formula = (c: ComponentRecord) =>
  (c.variantProperties ?? []).map((p) => `${p.name}=${p.value === '' ? '""' : p.value}`).join(', ');

function entriesOf(file: ReplicaFile, source: number): Entry[] {
  const live = Object.values(componentsOf(file)).filter((c) => !c.deleted);
  const out: Entry[] = [];
  const sets = new Map<Uuid, ComponentRecord[]>();
  for (const c of live) {
    if (c.variantId) {
      const list = sets.get(c.variantId) ?? [];
      list.push(c);
      sets.set(c.variantId, list);
      continue;
    }
    const name = componentFullName(c);
    out.push({
      source,
      name,
      head: {
        text: `${name} · ${ids(file, c)}${annotation(c)}`,
        search: `${name} ${c.annotation ?? ''}`.toLowerCase(),
      },
      variants: [],
    });
  }
  for (const [variantId, members] of sets) {
    // the set's order (as the editor lists them); variants it does not hold last
    const ordered = variantComponents(file, variantId);
    const rest = members.filter((m) => !ordered.some((o) => o.id === m.id));
    const all = [...ordered.filter((o) => !o.deleted), ...rest];
    const name = componentFullName(all[0]!);
    const columns = variantSetProperties(file, variantId);
    const props = columns
      .map((p) => `${p.name}=${p.values.map((v) => (v === '' ? '""' : v)).join('|')}`)
      .join(', ');
    out.push({
      source,
      name,
      head: {
        text: `${name} · variant set ${variantId} · ${all.length} variant(s): ${props}`,
        // a value names some variants, not the set: matched per variant
        search: `${name} ${columns.map((p) => p.name).join(' ')}`.toLowerCase(),
      },
      variants: all.map((c) => ({
        text: `  ${formula(c) || '(no properties)'} · ${ids(file, c)}${annotation(c)}`,
        search: `${name} ${formula(c)} ${c.annotation ?? ''}`.toLowerCase(),
      })),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export interface UnreadableCopies {
  copies: number;
  components: number;
  libraries: string[];
}

/**
 * Component copies on `file`'s pages whose component lives in a file not in
 * `readable` (a library that is unlinked, deleted or could not be read):
 * they show on the canvas but no catalog lists their component.
 */
export function unreadableCopies(
  file: ReplicaFile,
  readable: ReadonlySet<string>,
): UnreadableCopies | undefined {
  let copies = 0;
  const components = new Set<string>();
  const libraries = new Set<string>();
  for (const pageId of file.data.pages) {
    const objects = (file.data.pagesIndex[pageId]?.objects ?? {}) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    for (const s of Object.values(objects)) {
      const lib = s['componentFile'] as string | undefined;
      if (!s['componentId'] || !s['componentRoot'] || s['mainInstance'] || !lib) continue;
      if (lib === file.id || readable.has(lib)) continue;
      copies++;
      components.add(`${lib}/${String(s['componentId'])}`);
      libraries.add(lib);
    }
  }
  return copies ? { copies, components: components.size, libraries: [...libraries] } : undefined;
}

const unreadableLine = (u: UnreadableCopies) =>
  `${u.copies} cop${u.copies === 1 ? 'y' : 'ies'} of ${u.components} component(s) whose library can't be read (unlinked or deleted): ${u.libraries.join(', ')}. They stay on the canvas; their components are not listed here (library link relinks one; list_files finds it).`;

const matches = (search: string, terms: readonly string[]) =>
  terms.every((t) => search.includes(t));

/** A `query` as lowercase terms (every one must be present). */
export const queryTerms = (query: string | undefined) =>
  (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);

/** `text` holds every term (case-insensitive). */
export const matchesQuery = (text: string, terms: readonly string[]) =>
  matches(text.toLowerCase(), terms);

/**
 * One entry kept by the query: a set whose own name / properties match keeps
 * every variant, else only the variants that match (none: dropped).
 */
function filtered(e: Entry, terms: readonly string[]): Entry | undefined {
  if (!terms.length || matches(e.head.search, terms)) return e;
  if (!e.variants.length) return undefined;
  const variants = e.variants.filter((v) => matches(v.search, terms));
  return variants.length ? { ...e, variants } : undefined;
}

export function componentCatalog(
  sources: readonly CatalogSource[],
  opts: CatalogOptions = {},
): string {
  const terms = queryTerms(opts.query);
  const limit = opts.limit ?? 50;
  const offset = opts.offset ?? 0;
  const all = sources.flatMap((s, i) => entriesOf(s.file, i));
  const kept = all.flatMap((e) => filtered(e, terms) ?? []);
  const page = kept.slice(offset, offset + limit);
  const label = (s: CatalogSource) =>
    `${s.local ? 'file' : 'library'} "${s.file.name}" ${s.file.id}`;
  const counts = sources.map((s, i) => `${label(s)} (${all.filter((e) => e.source === i).length})`);
  const shown =
    kept.length > page.length || offset
      ? `, showing ${page.length ? `${offset + 1}–${offset + page.length}` : 'none'}`
      : '';
  const lines = [
    `# Components — ${counts.join(' · ')}`,
    `${kept.length} ${terms.length ? `match(es) for "${opts.query}"` : 'entries'} (a component or a variant set)${shown}`,
  ];
  if (opts.unreadable) lines.push(unreadableLine(opts.unreadable));
  if (!all.length) {
    if (!opts.unreadable)
      lines.push(
        'No components. Make them with components create, or write_markup import data-main / data-variants.',
      );
    return lines.join('\n');
  }
  let source = -1;
  for (const e of page) {
    if (e.source !== source) {
      source = e.source;
      lines.push(`## ${label(sources[source]!)}${sources[source]!.local ? ' (local)' : ''}`);
    }
    lines.push(e.head.text);
    for (const v of e.variants.slice(0, MAX_VARIANTS)) lines.push(v.text);
    if (e.variants.length > MAX_VARIANTS)
      lines.push(
        `  … ${e.variants.length - MAX_VARIANTS} more variant(s): query "${e.name} <property value>" narrows them`,
      );
  }
  if (!kept.length && all.length) lines.push('Nothing matches; fewer terms or another word.');
  if (offset + page.length < kept.length) lines.push(`next: offset ${offset + page.length}`);
  if (page.length)
    lines.push(
      'Use: components instantiate {component:"Path / Name" or id, variant:"Prop=Value, …"} · markup data-component / data-variant (local or library, by the same name). Main ids: get_html / get_screenshot / download_asset with that file\'s fileId.',
    );
  return lines.join('\n');
}
