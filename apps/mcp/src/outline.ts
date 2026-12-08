/**
 * `get_html` past its `maxChars` budget: instead of the code, an outline of
 * the target's parts (layers with id, type, size of their own answer) and
 * the exact calls that fetch each one. Nothing is cut mid-markup: the agent
 * reads the parts it needs, or opts out with `maxChars: 0`.
 *
 * The contract: a part listed to fetch comes back as code at the same
 * `maxChars`. Sizes are read off the one build of the whole (the
 * converter's `partSizes`, editable markup sliced exactly) plus what the
 * part's answer adds around its code (`overhead`). Those are within
 * `bounds` of the real answer: a part fits unmeasured only when
 * `size × hi ≤ maxChars`, and is over unmeasured only when `size × lo >
 * maxChars`. A part in between is measured (`measure`: its own answer
 * built), closest to the budget first, within a time budget; one left
 * unmeasured is listed as possibly over and its parts are outlined.
 * Measured sizes are kept (`cache`): a repeated call measures only what
 * the time budget left open before, so its listing settles once every open
 * part was measured.
 *
 * The answer (`head` + outline) stays within `maxChars`: fewer lines
 * (shallowest parts first), a shorter head, and it says so.
 */
import type { Page, Shape } from '@penpot-tools/converter/types';
import { listedChildIds } from './convert.ts';

/** What a part's answer adds around its code when the caller cannot say (title, sections). */
const PART_OVERHEAD = 400;
/** Real answer / size ranges seen for code export sizes (5 pages, every mode: 0.83–1.11). */
const CODE_BOUNDS = { lo: 0.75, hi: 1.25 } as const;
const MEASURE_MS = 900;
/** Measuring time even when the caller's `deadline` has passed. */
const MIN_MEASURE_MS = 250;
const MAX_MEASURE = 48;
const MAX_LINES = 60;
const MIN_LINES = 6;
const MAX_CALLS = 12;
const MIN_CALLS = 3;
/** Levels that split into several parts; a level with one listed part does not count. */
const MAX_DEPTH = 4;
/** Indentation stops here (a long chain of single parts). */
const MAX_INDENT = 8;
/** Levels at all (a chain of single parts). */
const MAX_HOPS = 64;

/** Exact sizes measured before, by layer id (the caller scopes it: file, revn, options). */
export interface SizeCacheView {
  get(id: string): number | undefined;
  set(id: string, size: number): void;
}

/**
 * Measured answer sizes for a session, least recently used out past `max`
 * entries, forgotten after `ttlMs` (comments, which a size includes, change
 * without a file revn).
 */
export class SizeCache {
  private readonly entries = new Map<string, { size: number; at: number }>();
  constructor(
    private readonly max = 2000,
    private readonly ttlMs = 10 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}
  scoped(scope: string): SizeCacheView {
    return {
      get: (id) => {
        const key = `${scope}\0${id}`;
        const e = this.entries.get(key);
        if (!e) return undefined;
        this.entries.delete(key);
        if (this.now() - e.at > this.ttlMs) return undefined;
        this.entries.set(key, e);
        return e.size;
      },
      set: (id, size) => {
        const key = `${scope}\0${id}`;
        this.entries.delete(key);
        this.entries.set(key, { size, at: this.now() });
        while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
      },
    };
  }
  get size(): number {
    return this.entries.size;
  }
}

export interface OutlineInput {
  page: Page;
  fileId: string;
  pageId: string;
  /** The layer get_html was asked for; undefined = the page. */
  targetId?: string;
  /** Layer id → characters of its own code (see the module comment). */
  sizeByShapeId: Record<string, number>;
  /** The whole response that was not sent. */
  total: number;
  /** `total` is a lower bound (the code was left unformatted). */
  totalAtLeast?: boolean;
  maxChars: number;
  /** Other arguments a part's call repeats (format, styling, editable…). */
  args: Record<string, unknown>;
  /** What the everything-at-once call adds (the components mode `total` was measured in). */
  wholeArgs?: Record<string, unknown>;
  /** What a part's answer adds around its code, at most (default PART_OVERHEAD). */
  overhead?: (shapeId: string) => number;
  /** The real answer is within [size × lo, size × hi]. */
  bounds?: { lo: number; hi: number };
  /** The exact size of a part's own answer, for the parts the bounds leave open. */
  measure?: (shapeId: string) => Promise<number>;
  /** Sizes measured before (and where new ones go). */
  cache?: SizeCacheView;
  /**
   * What the answer says before the outline (title, sections), longest
   * first: a shorter one is used when the longer does not fit maxChars.
   */
  head?: string[];
  /** Characters the caller adds before the head: the answer fits the rest. */
  reserved?: number;
  /**
   * When the whole answer should be ready (epoch ms): measuring stops then
   * (at most MEASURE_MS, at least MIN_MEASURE_MS), so the builds before the
   * outline do not add to its time.
   */
  deadline?: number;
}

type State = 'fits' | 'over' | 'unsure';
interface Verdict {
  size: number;
  state: State;
}

const k = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : `${(n / 1000).toFixed(1)}k`);

function childrenOf(page: Page, id: string | undefined): Shape[] {
  const parent = id
    ? page.objects[id]
    : Object.values(page.objects).find((s) => s.parentId === s.id);
  if (!parent) return [];
  return listedChildIds(parent)
    .map((c) => page.objects[c])
    .filter((s): s is Shape => !!s);
}

export async function outline(input: OutlineInput): Promise<string> {
  const { page, maxChars, sizeByShapeId } = input;
  const bounds = input.bounds ?? CODE_BOUNDS;
  const own = (s: Shape) => sizeByShapeId[s.id] ?? 0;
  const kidsCache = new Map<string | undefined, Shape[]>();
  const kidsOf = (id: string | undefined) => {
    let kids = kidsCache.get(id);
    if (!kids) kidsCache.set(id, (kids = childrenOf(page, id).filter((c) => own(c) > 0)));
    return kids;
  };
  const overhead = (s: Shape) => input.overhead?.(s.id) ?? PART_OVERHEAD;
  const call = (id?: string, extra: Record<string, unknown> = {}) =>
    `get_html(${JSON.stringify({
      fileId: input.fileId,
      pageId: input.pageId,
      ...(id ? { shapeId: id } : {}),
      ...input.args,
      ...extra,
    })})`;
  const whole = call(input.targetId, { ...input.wholeArgs, maxChars: 0 });
  const about = input.totalAtLeast ? 'over ' : '~';

  const room = maxChars - (input.reserved ?? 0);
  // the first that fits, else the shortest (a budget below even that)
  const fitting = (...answers: string[]) =>
    answers.find((a) => a.length <= room) ??
    answers.reduce((a, b) => (b.length < a.length ? b : a));
  const lastHead = input.head?.at(-1) ?? '';

  const top = kidsOf(input.targetId);
  if (input.targetId && !top.length) {
    const piece = `\n## One piece (${about}${k(input.total)} chars ≈ ${k(Math.round(input.total / 4))} tokens, over maxChars ${maxChars})`;
    const full = `${piece}\nThis layer has no parts to fetch on their own (an icon, a long text…): fetch it whole with \`${whole}\`.`;
    return fitting(lastHead + full, full, `${piece}: fetch it with maxChars: 0.`);
  }

  // Decide, level by level (the parts of what is over or open), measuring
  // the open ones closest to the budget first. Verdicts are in breadth-first
  // order: the shallowest parts are listed first when lines are cut.
  const verdicts = new Map<string, Verdict>();
  const start = Date.now();
  const deadline = Math.min(
    start + MEASURE_MS,
    Math.max(input.deadline ?? Infinity, start + MIN_MEASURE_MS),
  );
  let measured = 0;
  let level = top.map((s) => ({ s, depth: 0 }));
  for (let hop = 0; hop < MAX_HOPS && level.length; hop++) {
    const open: Shape[] = [];
    for (const { s } of level) {
      const known = input.cache?.get(s.id);
      if (known !== undefined) {
        verdicts.set(s.id, { size: known, state: known <= maxChars ? 'fits' : 'over' });
        continue;
      }
      const size = own(s) + overhead(s);
      const state: State =
        size * bounds.hi <= maxChars ? 'fits' : size * bounds.lo > maxChars ? 'over' : 'unsure';
      verdicts.set(s.id, { size, state });
      if (state === 'unsure') open.push(s);
    }
    const closeness = (s: Shape) => Math.abs(Math.log(verdicts.get(s.id)!.size / maxChars));
    open.sort((a, b) => closeness(a) - closeness(b));
    for (const s of open) {
      if (!input.measure || measured >= MAX_MEASURE || Date.now() > deadline) break;
      measured++;
      try {
        const size = await input.measure(s.id);
        input.cache?.set(s.id, size);
        verdicts.set(s.id, { size, state: size <= maxChars ? 'fits' : 'over' });
      } catch {
        // left open
      }
    }
    const next: typeof level = [];
    for (const { s, depth } of level) {
      if (verdicts.get(s.id)!.state === 'fits') continue;
      const kids = kidsOf(s.id);
      const d = kids.length > 1 ? depth + 1 : depth;
      if (d < MAX_DEPTH) for (const c of kids) next.push({ s: c, depth: d });
    }
    level = next.slice(0, MAX_LINES * 4);
  }

  const render = (maxLines: number, maxCalls: number): string => {
    const capped = maxLines >= MAX_LINES;
    const shown = new Set([...verdicts.keys()].slice(0, maxLines));
    const lines: string[] = [];
    const fetchable: Shape[] = [];
    const onePiece: Shape[] = [];
    const deeper: Shape[] = [];
    let omitted = 0;
    let open = 0;
    const walk = (id: string | undefined, depth: number): void => {
      for (const s of kidsOf(id)) {
        const v = verdicts.get(s.id);
        if (!v) continue;
        if (!shown.has(s.id)) {
          omitted++;
          continue;
        }
        const box = `${Math.round(s.selrect?.width ?? 0)}×${Math.round(s.selrect?.height ?? 0)}`;
        const kids = kidsOf(s.id);
        const goDeeper = v.state !== 'fits' && kids.some((c) => shown.has(c.id));
        const what = v.state === 'unsure' ? 'may be over budget (estimate)' : 'over budget';
        if (v.state === 'unsure') open++;
        const flag =
          v.state === 'fits'
            ? ''
            : goDeeper
              ? ` · ${what}, parts below`
              : kids.length
                ? ` · ${what}, get_html it for its parts`
                : ` · ${what}, one piece`;
        lines.push(
          `${'  '.repeat(Math.min(depth, MAX_INDENT))}- ${s.name} · ${s.type} ${box} · ~${k(v.size)} chars · id ${s.id}${flag}`,
        );
        if (v.state === 'fits') fetchable.push(s);
        else if (goDeeper) walk(s.id, depth + 1);
        else if (kids.length) deeper.push(s);
        else onePiece.push(s);
      }
    };
    walk(input.targetId, 0);
    if (omitted)
      lines.push(
        `- … ${omitted} more part(s) not listed (${capped ? `the outline shows at most ${MAX_LINES} lines` : `to keep this answer within maxChars ${maxChars}`}): get_html a part above for its own outline; get_page_overview lists the layers left out`,
      );

    const calls = fetchable.slice(0, maxCalls).map((s) => `${call(s.id)}  // ${s.name}`);
    if (fetchable.length > maxCalls)
      calls.push(`// … ${fetchable.length - maxCalls} more: same call with the part's id`);
    // (those parts are flagged in their lines above)
    const big = [
      onePiece.length
        ? `\n${onePiece.length} part(s) over the budget in one piece (an icon, a long text…): fetch with maxChars: 0.`
        : '',
      deeper.length
        ? `\n${deeper.length} part(s) over the budget with parts not listed: get_html one for an outline of its parts.`
        : '',
    ].join('');
    const note = `\nEvery part without a flag fits maxChars ${maxChars}${
      open
        ? '; "may be over budget" sizes are estimates (a part fetched anyway comes back as code or as its own outline)'
        : ''
    }.`;
    return [
      `\n## Outline (the code is ${about}${k(input.total)} chars ≈ ${k(Math.round(input.total / 4))} tokens, over maxChars ${maxChars}: nothing was cut, fetch the parts you need)`,
      lines.length ? lines.join('\n') : '_No visible parts._',
      calls.length
        ? `\n## Fetch\n\`\`\`\n${calls.join('\n')}\n\`\`\`\nEverything at once: \`${whole}\`.${big}${note}`
        : `\nNo part fits maxChars ${maxChars} for sure: raise it, or everything at once: \`${whole}\`.${big}${open ? note : ''}`,
    ].join('\n');
  };

  // As many lines and calls as fit the budget: fewer lines down to a
  // readable minimum, then the shorter head, then fewer lines still; past
  // that, one line saying so.
  const heads = input.head?.length ? input.head : [''];
  let lines = MAX_LINES;
  let calls = MAX_CALLS;
  let head = heads[0]!;
  let text = head + render(lines, calls);
  while (text.length > room && lines > MIN_LINES) {
    lines = Math.max(MIN_LINES, Math.floor(lines * 0.75));
    calls = Math.max(MIN_CALLS, Math.floor(calls * 0.75));
    text = head + render(lines, calls);
  }
  for (const h of heads.slice(1)) {
    if (text.length <= room) break;
    head = h;
    text = head + render(lines, calls);
  }
  while (text.length > room && lines > 1) {
    lines--;
    calls = Math.min(calls, lines);
    text = head + render(lines, calls);
  }
  if (text.length <= room) return text;
  const overview = `get_page_overview(${JSON.stringify({ fileId: input.fileId, pageId: input.pageId })})`;
  const small = `\nmaxChars ${maxChars} is too small even for an outline of the parts (the code is ${about}${k(input.total)} chars): \`${overview}\` lists the layers; raise maxChars, or everything at once: \`${whole}\`.`;
  return fitting(
    lastHead + small,
    small,
    `\nmaxChars ${maxChars} too small for an outline: get_page_overview lists layers; maxChars: 0 returns all.`,
  );
}

/**
 * Characters of each layer's element in the editable markup (one element
 * per line, one space of indent per level): from its line to the next
 * tag line indented as much or less. Only tag lines are structure: a text's
 * content lines (any indent, even column 0) belong to the open element.
 */
export function editableSizes(markup: string): Record<string, number> {
  const out: Record<string, number> = {};
  const lines = markup.split('\n');
  const open: { id: string; indent: number; start: number }[] = [];
  let offset = 0;
  const close = (indent: number, at: number) => {
    while (open.length && open[open.length - 1]!.indent >= indent) {
      const e = open.pop()!;
      out[e.id] = at - e.start;
    }
  };
  for (const line of lines) {
    const m = /^( *)<[a-zA-Z][^>]*?\sdata-id="([^"]+)"/.exec(line);
    const indent = /^ */.exec(line)![0].length;
    const tag = /^<[a-zA-Z!]/.test(line.trimStart());
    if (m || tag) close(indent, offset);
    if (m) open.push({ id: m[2]!, indent: m[1]!.length, start: offset });
    offset += line.length + 1;
  }
  close(-1, offset);
  return out;
}
