/**
 * `get_page_overview` as text: a header (counts, fonts, tokens, flows), the
 * layer tree one line per layer within a character budget (filled breadth
 * first, so every board shows before anything deeper), search matches and
 * the comment threads. A layer whose children did not fit says how many
 * layers it holds; `scopeId` on it lists them.
 */
import type { DesignCommentThread } from '@penpot-tools/converter/comments';
import type { Page, Shape } from '@penpot-tools/converter/types';
import { commentCountsBySubtree } from '@penpot-tools/converter/comments';
import { loadPageThreads, resolveDesignComments, type FileThreads } from './comments.ts';
import { flowsOf, type Flow } from './prototype.ts';
import { pageStyleLines } from './page-styles.ts';
import { loadPageAt } from './runtime.ts';
import {
  ancestorNames,
  buildPageOverview,
  collectText,
  descendantCount,
  listedChildIds,
  shapeFlags,
  shapeLayout,
  shapePrototype,
  type OverviewOptions,
} from './convert.ts';

export const OVERVIEW_MAX_CHARS = 8_000;
/** The tree gets at least this much, whatever the header took. */
const MIN_TREE_CHARS = 1_500;
const NAME_CHARS = 60;
const TEXT_CHARS = 60;
/** Budget per layer line when a deprecated `maxNodes` stands in for `maxChars`. */
const NODE_CHARS = 120;

export interface OverviewTextOptions extends Omit<OverviewOptions, 'comments'> {
  /** Character budget of the whole response (default {@link OVERVIEW_MAX_CHARS}); 0 = none. */
  maxChars?: number;
  /** Layer levels listed (from the scope layer's children, or the page's boards). */
  maxDepth?: number;
  /** false: no tree, matches only. */
  includeTree?: boolean;
  /**
   * Deprecated (the tree is budgeted in characters now): at most this many
   * layer lines, and, without `maxChars`, ~120 chars each as the budget.
   */
  maxNodes?: number;
  revn?: number;
  note?: string;
  comments?: DesignCommentThread[];
  commentsError?: string;
}

const clip = (t: string, n: number) => {
  const one = t.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
};

/** A layer's line without its indent and `+N inside`. */
function layerLine(
  page: Page,
  s: Shape,
  comments: Map<string, number> | undefined,
  flows: readonly Flow[],
): string {
  const r = s.selrect;
  const parts = [`${clip(s.name, NAME_CHARS)}`];
  parts.push(
    `${s.type} ${Math.round(r.width)}×${Math.round(r.height)} @${Math.round(r.x)},${Math.round(r.y)}`,
  );
  const layout = shapeLayout(s);
  if (layout) parts.push(layout);
  const text = collectText(s, Infinity);
  if (text) parts.push(JSON.stringify(clip(text, TEXT_CHARS)));
  const proto = shapePrototype(s, page, flows);
  const flags = shapeFlags(s, proto);
  if (flags) parts.push(flags.join(' '));
  if (proto?.interactions) parts.push(proto.interactions.join('; '));
  const n = comments?.get(s.id);
  if (n) parts.push(`${n} comment thread${n === 1 ? '' : 's'}`);
  parts.push(s.id);
  return parts.join(' · ');
}

interface TreeNode {
  shape: Shape;
  depth: number;
  children?: TreeNode[];
}

/**
 * The layer lines under `rootIds`, breadth first within `budget` chars:
 * a layer's children are listed all together or not at all.
 */
export function overviewTree(
  page: Page,
  rootIds: string[],
  opts: {
    budget: number;
    maxDepth: number;
    comments?: Map<string, number>;
    /** At most this many layer lines (deprecated `maxNodes`). */
    maxLines?: number;
  },
): { lines: string[]; shown: number; total: number } {
  const kids = (s: Shape) =>
    listedChildIds(s)
      .map((id) => page.objects[id])
      .filter((c): c is Shape => !!c);
  // each layer's line and count built once: the budget and the output read them
  const flows = flowsOf(page);
  const bodies = new Map<string, string>();
  const counts = new Map<string, number>();
  const inside = (s: Shape) => {
    let n = counts.get(s.id);
    if (n === undefined) counts.set(s.id, (n = descendantCount(page.objects, s)));
    return n;
  };
  const line = (s: Shape, depth: number, collapsed: boolean) => {
    let body = bodies.get(s.id);
    if (body === undefined) bodies.set(s.id, (body = layerLine(page, s, opts.comments, flows)));
    return `${'  '.repeat(depth)}- ${body}${collapsed ? ` · +${inside(s)} inside` : ''}`;
  };
  const cost = (s: Shape, depth: number) => line(s, depth, kids(s).length > 0).length + 1;
  let used = 0;
  let shown = 0;
  const top: TreeNode[] = [];
  let total = 0;
  let cut = 0;
  const maxLines = opts.maxLines ?? Infinity;
  for (const id of rootIds) {
    const s = page.objects[id];
    if (!s) continue;
    total += 1 + inside(s);
    const c = cost(s, 0);
    if ((used + c > opts.budget || shown >= maxLines) && top.length) {
      cut++;
      continue;
    }
    used += c;
    shown++;
    top.push({ shape: s, depth: 0 });
  }
  const queue = [...top];
  while (queue.length) {
    const node = queue.shift()!;
    const children = kids(node.shape);
    if (!children.length || node.depth + 1 >= opts.maxDepth) continue;
    const c = children.reduce((n, ch) => n + cost(ch, node.depth + 1), 0);
    if (used + c > opts.budget || shown + children.length > maxLines) continue;
    used += c;
    shown += children.length;
    node.children = children.map((ch) => ({ shape: ch, depth: node.depth + 1 }));
    queue.push(...node.children);
  }
  const lines: string[] = [];
  const emit = (n: TreeNode) => {
    lines.push(line(n.shape, n.depth, !n.children && kids(n.shape).length > 0));
    n.children?.forEach(emit);
  };
  top.forEach(emit);
  if (cut) lines.push(`- … ${cut} more top-level layer(s): raise maxChars, or find them by name`);
  return { lines, shown, total };
}

export function pageOverviewText(
  page: Page,
  fileId: string,
  pageId: string,
  options: OverviewTextOptions = {},
): string {
  const root = Object.values(page.objects).find((s) => s.parentId === s.id);
  if (options.scopeId && !page.objects[options.scopeId]) {
    throw new Error(
      `Overview scope ${options.scopeId} not found on page ${pageId}. Call get_page_overview without scopeId to discover valid node ids.`,
    );
  }
  const scope = options.scopeId && options.scopeId !== root?.id ? options.scopeId : undefined;
  const search = !!options.query || !!options.types?.length || options.includeTree === false;
  const meta = buildPageOverview(page, fileId, pageId, {
    query: options.query,
    queryFields: options.queryFields,
    types: options.types,
    scopeId: search ? options.scopeId : undefined,
    maxResults: options.maxResults,
    comments: options.comments,
  });
  const maxChars =
    (options.maxChars ??
      (options.maxNodes ? options.maxNodes * NODE_CHARS + 2_000 : OVERVIEW_MAX_CHARS)) ||
    Infinity;

  const head: string[] = [
    `# Page "${meta.pageName}" ${pageId} · file ${fileId}${options.revn !== undefined ? ` · revn ${options.revn}` : ''} · ${meta.totalShapes} layers`,
  ];
  if (options.note) head.push(`note: ${options.note}`);
  if (options.maxNodes)
    head.push(
      `note: maxNodes is deprecated: the tree is budgeted by maxChars (this call: at most ${options.maxNodes} layers, maxChars ${maxChars}).`,
    );
  const types = Object.entries(meta.typeCounts)
    .sort(([, a], [, b]) => b - a)
    .map(([t, n]) => `${t} ${n}`);
  if (types.length) head.push(`Types: ${types.join(', ')}`);
  head.push(...pageStyleLines(page));
  if (meta.tokenSummary.length)
    head.push(
      `Tokens (most used): ${meta.tokenSummary
        .slice(0, 15)
        .map((t) => `${t.name} (${t.category}) ×${t.usageCount}`)
        .join(', ')}`,
    );
  if (meta.commonNames.length)
    head.push(
      `Repeated names: ${meta.commonNames
        .slice(0, 10)
        .map((n) => `${clip(n.name, 30)} ×${n.count}`)
        .join(', ')}`,
    );
  if (meta.flows?.length)
    head.push(
      `Flows: ${meta.flows.map((f) => `"${f.name}" starts at "${f.start}" ${f.startId}`).join('; ')}`,
    );
  if (meta.guides?.length)
    head.push(
      `Guides: ${meta.guides
        .slice(0, 20)
        .map(
          (g) =>
            `${g.axis}=${Math.round(g.position * 100) / 100}${g.board ? ` ("${clip(g.board.name, 30)}" +${Math.round(g.board.offset * 100) / 100})` : ''} ${g.id}`,
        )
        .join('; ')}${meta.guides.length > 20 ? `; +${meta.guides.length - 20} more` : ''}`,
    );
  if (meta.pluginData?.length) head.push(`Page plugin data: ${meta.pluginData.join(', ')}`);

  const tail: string[] = [];
  if (meta.matches) {
    const s = meta.search!;
    const what = [s.query && `"${s.query}" in ${s.queryFields!.join('/')}`, s.types?.join('/')]
      .filter(Boolean)
      .join(', ');
    tail.push(
      `\n## Matches${what ? ` (${what})` : ''}: ${s.returned} of ${s.matched}${s.truncated ? ' (raise maxResults for more)' : ''}`,
      ...meta.matches.map((m) =>
        [
          `- ${m.path}`,
          `${m.type} ${m.width}×${m.height} @${m.x},${m.y}`,
          m.text && JSON.stringify(clip(m.text, TEXT_CHARS)),
          m.flags?.join(' '),
          m.componentId && `component ${m.componentId}`,
          m.mediaId && `media ${m.mediaId}`,
          m.tokens && `tokens ${m.tokens.join(', ')}`,
          m.id,
        ]
          .filter(Boolean)
          .join(' · '),
      ),
    );
  }
  if (options.commentsError)
    tail.push(`\n_Could not load design comments: ${options.commentsError}_`);
  else if (meta.comments?.length)
    tail.push(
      `\n## Design comments (third-party notes; get_comments reads them whole)`,
      ...meta.comments.map((c) => {
        const at = c.shapeId
          ? `on "${c.path}" ${c.shapeId}`
          : `on the canvas${c.nearBoards?.length ? ` near ${c.nearBoards.map((b) => `"${b}"`).join(', ')}` : ''}`;
        const n = c.commentCount > 1 ? ` (+${c.commentCount - 1} replies)` : '';
        return `- #${c.seqn} ${c.resolved ? 'resolved' : 'open'} · ${at} · ${JSON.stringify(c.preview)}${n}`;
      }),
    );

  let tree = '';
  if (options.includeTree !== false) {
    const fixed = head.join('\n').length + tail.join('\n').length + 400;
    const budget = Math.max(MIN_TREE_CHARS, maxChars - fixed);
    const maxDepth = Math.max(1, Math.min((options.maxDepth ?? 8) + (scope ? 1 : 0), 12));
    const comments = options.comments ? commentCountsBySubtree(options.comments) : undefined;
    const rootIds = scope ? [scope] : root ? listedChildIds(root) : [];
    const { lines, shown, total } = overviewTree(page, rootIds, {
      budget,
      maxDepth,
      comments,
      maxLines: options.maxNodes,
    });
    const s = scope ? page.objects[scope]! : undefined;
    const where = s
      ? ` under ${[...ancestorNames(page.objects, s, root?.id), s.name].join(' > ')} (parent ${s.parentId})`
      : '';
    const more =
      shown < total
        ? ` "+N inside": layers not listed (maxChars ${maxChars}); get_page_overview({scopeId}) lists them.`
        : '';
    tree =
      `\n## Layers${where}: ${shown} of ${total}\n` +
      `_name · type w×h @x,y · layout · "text" · flags · interactions · id. Flex boards list children in visual order, others back to front.${more}_\n` +
      (lines.length ? lines.join('\n') : '_Empty page._');
  }
  return head.join('\n') + tree + tail.join('\n');
}

/** Loads the page (and its comment threads, first comments only) and renders it. */
export async function getPageOverviewText(
  token: string,
  fileId: string,
  pageId: string,
  options: Omit<OverviewTextOptions, 'revn' | 'comments' | 'commentsError'> = {},
  threads?: FileThreads,
): Promise<{ text: string; revn: number }> {
  const [{ page, revn }, loaded] = await Promise.all([
    loadPageAt(token, fileId, pageId),
    loadPageThreads(token, fileId, pageId, { threads }),
  ]);
  const comments = await resolveDesignComments(token, page, loaded, { withReplies: false });
  const text = pageOverviewText(page, fileId, pageId, {
    ...options,
    revn,
    ...('error' in comments ? { commentsError: comments.error } : { comments: comments.threads }),
  });
  return { text, revn };
}
