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
 */
import type { Page, Shape } from '@penpot-tools/converter/types';
import { listedChildIds } from './convert.ts';

/** What a part's answer adds around its code when the caller cannot say (title, sections). */
const PART_OVERHEAD = 400;
/** Real answer / size ranges seen for code export sizes (Dashboard, every mode: 0.79–1.18). */
const CODE_BOUNDS = { lo: 0.75, hi: 1.25 } as const;
const MEASURE_MS = 900;
const MAX_MEASURE = 48;
const MAX_LINES = 60;
const MAX_DEPTH = 4;
const MAX_CALLS = 12;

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
  maxChars: number;
  /** Other arguments a part's call repeats (format, styling, editable…). */
  args: Record<string, unknown>;
  /** What a part's answer adds around its code, at most (default PART_OVERHEAD). */
  overhead?: (shapeId: string) => number;
  /** The real answer is within [size × lo, size × hi]. */
  bounds?: { lo: number; hi: number };
  /** The exact size of a part's own answer, for the parts the bounds leave open. */
  measure?: (shapeId: string) => Promise<number>;
}

type State = 'fits' | 'over' | 'unsure';
interface Verdict {
  size: number;
  state: State;
  measured: boolean;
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
  const kidsOf = (id: string | undefined) => childrenOf(page, id).filter((c) => own(c) > 0);
  const overhead = (s: Shape) => input.overhead?.(s.id) ?? PART_OVERHEAD;

  // Decide, level by level (the parts of what is over or open), measuring
  // the open ones closest to the budget first.
  const verdicts = new Map<string, Verdict>();
  const deadline = Date.now() + MEASURE_MS;
  let measured = 0;
  let level = kidsOf(input.targetId);
  for (let depth = 0; depth < MAX_DEPTH && level.length; depth++) {
    const open: Shape[] = [];
    for (const s of level) {
      const size = own(s) + overhead(s);
      const state: State =
        size * bounds.hi <= maxChars ? 'fits' : size * bounds.lo > maxChars ? 'over' : 'unsure';
      verdicts.set(s.id, { size, state, measured: false });
      if (state === 'unsure') open.push(s);
    }
    const closeness = (s: Shape) => Math.abs(Math.log(verdicts.get(s.id)!.size / maxChars));
    open.sort((a, b) => closeness(a) - closeness(b));
    for (const s of open) {
      if (!input.measure || measured >= MAX_MEASURE || Date.now() > deadline) break;
      measured++;
      try {
        const size = await input.measure(s.id);
        verdicts.set(s.id, { size, state: size <= maxChars ? 'fits' : 'over', measured: true });
      } catch {
        // left open
      }
    }
    level = level.filter((s) => verdicts.get(s.id)!.state !== 'fits').flatMap((s) => kidsOf(s.id));
    if (level.length > MAX_LINES * 4) level = level.slice(0, MAX_LINES * 4);
  }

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
      if (lines.length >= MAX_LINES) {
        omitted++;
        continue;
      }
      const box = `${Math.round(s.selrect?.width ?? 0)}×${Math.round(s.selrect?.height ?? 0)}`;
      const kids = kidsOf(s.id);
      const goDeeper = v.state !== 'fits' && kids.length > 0 && depth + 1 < MAX_DEPTH;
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
        `${'  '.repeat(depth)}- ${s.name} · ${s.type} ${box} · ~${k(v.size)} chars · id ${s.id}${flag}`,
      );
      if (v.state === 'fits') fetchable.push(s);
      else if (goDeeper) walk(s.id, depth + 1);
      else if (kids.length) deeper.push(s);
      else onePiece.push(s);
    }
  };
  walk(input.targetId, 0);
  if (omitted)
    lines.push(`- … ${omitted} more part(s): call get_html on a part above to see inside it`);

  const call = (id: string) =>
    `get_html(${JSON.stringify({ fileId: input.fileId, pageId: input.pageId, shapeId: id, ...input.args })})`;
  const calls = fetchable.slice(0, MAX_CALLS).map((s) => `${call(s.id)}  // ${s.name}`);
  if (fetchable.length > MAX_CALLS)
    calls.push(`// … ${fetchable.length - MAX_CALLS} more: same call with the part's id`);
  const whole = `get_html(${JSON.stringify({
    fileId: input.fileId,
    pageId: input.pageId,
    ...(input.targetId ? { shapeId: input.targetId } : {}),
    ...input.args,
    maxChars: 0,
  })})`;
  const list = (xs: Shape[]) => xs.map((s) => `"${s.name}" ${s.id}`).join(', ');
  const big = [
    onePiece.length
      ? `\nOver the budget in one piece (an icon, a long text…): ${list(onePiece)}; fetch with maxChars: 0.`
      : '',
    deeper.length
      ? `\nOver the budget, with parts deeper than this outline goes: ${list(deeper)}; call get_html on it for an outline of its parts.`
      : '',
  ].join('');
  const note = `\nEvery part without a flag fits maxChars ${maxChars}${
    open
      ? '; "may be over budget" sizes are estimates (a part fetched anyway comes back as code or as its own outline)'
      : ''
  }.`;
  return [
    `\n## Outline (the code is ~${k(input.total)} chars ≈ ${k(Math.round(input.total / 4))} tokens, over maxChars ${maxChars}: nothing was cut, fetch the parts you need)`,
    lines.length ? lines.join('\n') : '_No visible parts._',
    calls.length
      ? `\n## Fetch\n\`\`\`\n${calls.join('\n')}\n\`\`\`\nEverything at once: \`${whole}\`.${big}${note}`
      : `\nNo part fits maxChars ${maxChars} for sure: raise it, or everything at once: \`${whole}\`.${big}${open ? note : ''}`,
  ].join('\n');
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
