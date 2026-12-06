/**
 * `get_html` past its `maxChars` budget: instead of the code, an outline of
 * the target's parts (layers with id, type, size and the estimated size of
 * their own code) and the exact calls that fetch each one. Nothing is cut
 * mid-markup: the agent reads the parts it needs, or opts out with
 * `maxChars: 0`.
 */
import type { Page, Shape } from '@penpot-tools/converter/types';
import { listedChildIds } from './convert.ts';

/** What a part's own `get_html` adds around its code (title, sections). */
const PART_OVERHEAD = 400;
/**
 * Margin on a part's measured code: its own response re-derives classes,
 * vars and wrappers, so it runs a little longer than its share of the whole.
 */
const PART_MARGIN = 1.15;
const MAX_LINES = 60;
const MAX_DEPTH = 4;
const MAX_CALLS = 12;

export interface OutlineInput {
  page: Page;
  fileId: string;
  pageId: string;
  /** The layer get_html was asked for; undefined = the page. */
  targetId?: string;
  /** Layer id → characters of its part of the response. */
  sizeByShapeId: Record<string, number>;
  /** The whole response that was not sent. */
  total: number;
  maxChars: number;
  /** Other arguments a part's call repeats (format, styling, editable…). */
  args: Record<string, unknown>;
  /**
   * Characters every part's response repeats whatever its size (the design
   * block, icon symbols, the border-box rule), counted into each estimate.
   */
  sharedChars?: number;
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

export function outline(input: OutlineInput): string {
  const { page, maxChars, sizeByShapeId } = input;
  const size = (s: Shape) => sizeByShapeId[s.id] ?? 0;
  const lines: string[] = [];
  const fetchable: Shape[] = [];
  const onePiece: Shape[] = [];
  const deeper: Shape[] = [];
  let omitted = 0;
  const shared = input.sharedChars ?? 0;
  const estimate = (n: number) => Math.round(n * PART_MARGIN) + PART_OVERHEAD + shared;

  const walk = (id: string | undefined, depth: number) => {
    for (const s of childrenOf(page, id)) {
      const n = size(s);
      if (n === 0) continue; // hidden, or drawn inside an icon's one <svg>
      if (lines.length >= MAX_LINES) {
        omitted++;
        continue;
      }
      const box = `${Math.round(s.selrect?.width ?? 0)}×${Math.round(s.selrect?.height ?? 0)}`;
      const kids = childrenOf(page, s.id).filter((c) => size(c) > 0);
      const est = estimate(n);
      const over = est > maxChars;
      const goDeeper = over && kids.length > 0 && depth + 1 < MAX_DEPTH;
      const flag = !over
        ? ''
        : goDeeper
          ? ' · over budget, parts below'
          : kids.length
            ? ' · over budget, get_html it for its parts'
            : ' · over budget, one piece';
      lines.push(
        `${'  '.repeat(depth)}- ${s.name} · ${s.type} ${box} · ~${k(est)} chars · id ${s.id}${flag}`,
      );
      if (!over) fetchable.push(s);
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
  const note =
    '\nSizes are estimates; a part that still runs over maxChars comes back as its own outline.';
  return [
    `\n## Outline (the code is ~${k(input.total)} chars ≈ ${k(Math.round(input.total / 4))} tokens, over maxChars ${maxChars}: nothing was cut, fetch the parts you need)`,
    lines.length ? lines.join('\n') : '_No visible parts._',
    calls.length
      ? `\n## Fetch\n\`\`\`\n${calls.join('\n')}\n\`\`\`\nEverything at once: \`${whole}\`.${big}${note}`
      : `\nNo part fits maxChars ${maxChars}: raise it, or everything at once: \`${whole}\`.${big}`,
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
