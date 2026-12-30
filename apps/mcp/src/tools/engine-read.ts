/**
 * Read tools built on the engine's replica: `find`, `lint`, and the
 * editable markup behind `get_html({editable:true})`.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { toEditableMarkup } from '@penpot-tools/markup';
import {
  didYouMean,
  findShapes,
  LINT_CHECKS,
  lintDesign,
  type LintCheck,
  type LintIssue,
  type ReplicaFile,
  type Selector,
  type Uuid,
  ROOT_ID,
  writeRenderer,
} from '@penpot-tools/penpot-edit';
import { engine, layersUnder, noteRead, rememberRead } from '../runtime.ts';
import { requireToken } from '../state.ts';
import { EDITABLE_OPTIONS, markupHeader } from './markup-header.ts';
import { guard, ok } from './result.ts';
import {
  pageForShapes,
  pageName,
  pageOf,
  resolveIds,
  firstPageNote,
  viewerPageOf,
} from './target.ts';
import { READ_ANNOTATIONS } from './write/schemas.ts';

const LAYERS_PER_GROUP = 3;

/**
 * Lint issues as text, compact: errors all listed, identical ones on one
 * line (first layers by path, the rest by id). Warnings and
 * infos with the same check, message and fix are grouped ("N layers: …",
 * the first few layers named), and each check lists at most `maxPerCheck`
 * such lines per severity, the rest counted. Infos are only counted unless
 * `includeInfo`.
 */
export function formatLintIssues(
  issues: readonly LintIssue[],
  opts: { includeInfo?: boolean; maxPerCheck?: number } = {},
): string[] {
  const max = opts.maxPerCheck ?? 12;
  const layer = (i: LintIssue) => `${i.path || i.name} (${i.shapeId})`;
  const tail = (i: LintIssue) => `${i.message}${i.fix ? ` → ${i.fix}` : ''}`;
  const lines: string[] = [];
  // errors: every layer, but one line per identical problem (the first
  // layers named with their paths, the rest by id)
  const errors = new Map<string, LintIssue[]>();
  for (const i of issues) {
    if (i.severity !== 'error') continue;
    const k = `${i.check}\n${tail(i)}`;
    errors.set(k, [...(errors.get(k) ?? []), i]);
  }
  for (const g of errors.values()) {
    const first = g[0]!;
    if (g.length === 1) {
      lines.push(`error ${first.check} ${layer(first)}: ${tail(first)}`);
      continue;
    }
    const named = g.slice(0, LAYERS_PER_GROUP).map(layer).join('; ');
    const rest = g.slice(LAYERS_PER_GROUP).map((i) => i.shapeId);
    lines.push(
      `error ${first.check} ${g.length} layers: ${tail(first)} — ${named}${rest.length ? `; +${rest.length} more: ${rest.join(', ')}` : ''}`,
    );
  }

  for (const severity of ['warning', 'info'] as const) {
    const of = issues.filter((i) => i.severity === severity);
    if (!of.length) continue;
    if (severity === 'info' && !opts.includeInfo) {
      const by = new Map<string, number>();
      for (const i of of) by.set(i.check, (by.get(i.check) ?? 0) + 1);
      lines.push(
        `+ ${of.length} info (${[...by].map(([k, n]) => `${n} ${k}`).join(', ')}); includeInfo:true lists them`,
      );
      continue;
    }
    const checks = [...new Set(of.map((i) => i.check))];
    for (const check of checks) {
      const groups = new Map<string, LintIssue[]>();
      for (const i of of.filter((x) => x.check === check)) {
        const k = tail(i);
        groups.set(k, [...(groups.get(k) ?? []), i]);
      }
      const list = [...groups.values()];
      for (const g of list.slice(0, max)) {
        const first = g[0]!;
        if (g.length === 1) {
          lines.push(`${severity} ${check} ${layer(first)}: ${tail(first)}`);
          continue;
        }
        const named = g.slice(0, LAYERS_PER_GROUP).map(layer).join('; ');
        const more = g.length > LAYERS_PER_GROUP ? `; +${g.length - LAYERS_PER_GROUP} more` : '';
        lines.push(`${severity} ${check} ${g.length} layers: ${tail(first)} — ${named}${more}`);
      }
      if (list.length > max) {
        const rest = list.slice(max);
        const n = rest.reduce((a, g) => a + g.length, 0);
        lines.push(
          `… ${n} more ${check} ${severity}(s) in ${rest.length} group(s); checks:["${check}"] with maxPerCheck lists them`,
        );
      }
    }
  }
  return lines;
}

/** lint's default `maxChars`. */
export const LINT_MAX_CHARS = 8000;

/**
 * The lint answer within `maxChars` (0 = no cap): the head lines, then the
 * issue lines. Over the cap, a summary per check (issues by severity) comes
 * first and as many issue lines as fit follow, the rest counted; `tail`
 * lines (the fix) are always kept.
 */
export function fitLintText(
  head: readonly string[],
  lines: readonly string[],
  issues: readonly LintIssue[],
  maxChars: number,
  tail: readonly string[] = [],
): string {
  const full = [...head, ...lines, ...tail].join('\n');
  if (maxChars <= 0 || full.length <= maxChars) return full;
  const by = new Map<string, number>();
  for (const i of issues) {
    const k = `${i.severity} ${i.check}`;
    by.set(k, (by.get(k) ?? 0) + 1);
  }
  const rank = (k: string) => ['error', 'warning', 'info'].indexOf(k.split(' ')[0]!);
  const summary = [...by]
    .sort((a, b) => rank(a[0]) - rank(b[0]) || b[1] - a[1])
    .map(([k, n]) => `${k} ×${n}`)
    .join(' · ');
  const top = [
    ...head,
    `summary (answer over maxChars ${maxChars}; checks / shapeIds / maxPerCheck narrow it, maxChars:0 = all): ${summary}`,
  ];
  // the fix line goes first when even the header and summary do not fit
  let end = [...tail];
  if ([...top, ...end].join('\n').length > maxChars && end.length)
    end = ['fix: (left out: over maxChars)'];
  const fixed = [...top, ...end].join('\n').length;
  if (fixed > maxChars)
    return [
      ...top,
      `… ${lines.length} line(s) not shown: maxChars ${maxChars} is under the header and summary (${fixed} chars)`,
      ...end,
    ].join('\n');
  let size = fixed + 60;
  const shown: string[] = [];
  for (const l of lines) {
    if (size + l.length + 1 > maxChars) break;
    shown.push(l);
    size += l.length + 1;
  }
  const rest = lines.length - shown.length;
  return [
    ...top,
    ...shown,
    ...(rest ? [`… ${rest} more line(s) not shown (maxChars)`] : []),
    ...end,
  ].join('\n');
}

/** Shape ids prefilled in a `link-matching` fix at most; more → the lint scope. */
const LINK_IDS = 12;

/**
 * The one `tokens` call that applies every `link-matching` fix lint listed
 * (`fix: tokens({ops:[{op:"link-matching",kinds:[…],ids:[…]}]})`), scoped
 * to the layers reported (their subtrees), else to the lint's own subtrees,
 * else the page. Undefined when no issue links.
 */
export function linkFixLine(
  issues: readonly LintIssue[],
  rootIds?: readonly string[],
  target: { fileId?: string; pageId?: string } = {},
): string | undefined {
  const linkable = issues.filter((i) => i.link?.length);
  if (!linkable.length) return undefined;
  const kinds = [...new Set(linkable.flatMap((i) => i.link!))];
  const ids = [...new Set(linkable.map((i) => i.shapeId as string))];
  const scope = ids.length <= LINK_IDS ? ids : rootIds?.length ? rootIds : undefined;
  const op = { op: 'link-matching', kinds, ...(scope ? { ids: scope } : {}) };
  const where = scope === ids ? '' : scope ? ' (the linted subtrees)' : ' (the whole page)';
  return `fix: tokens(${JSON.stringify({ ...target, ops: [op] })})${where} links the ${linkable.length} value(s) marked "link-matching links"`;
}

export interface EditableRead {
  text: string;
  file: ReplicaFile;
  pageId: string;
  target: string;
}

/** `get_html({editable:true})`: header line + the markup the patch planner accepts. */
export async function editableMarkup(args: {
  fileId?: string;
  pageId?: string;
  shapeId?: string;
  maxPathLength?: number;
}): Promise<EditableRead> {
  const ids = await resolveIds(args);
  const ctx = await engine(await requireToken());
  const file = await ctx.store.get(ids.fileId as Uuid);
  // the page the session or the viewer is on for this file
  const viewer = ids.pageId ?? viewerPageOf(ids, file.id);
  const picked = pageForShapes(file, args.pageId, args.shapeId ? [args.shapeId] : [], viewer);
  const { pageId } = picked;
  const note =
    picked.note ??
    (!args.pageId && !args.shapeId && !viewer ? firstPageNote(file, ids) : undefined);
  const objects = file.data.pagesIndex[pageId as Uuid]!.objects as Record<
    string,
    { name?: string; type?: string }
  >;
  const target = ids.shapeId && ids.shapeId !== ROOT_ID ? ids.shapeId : 'page';
  if (target !== 'page' && !objects[target]) {
    throw new Error(`Shape ${target} not found on page "${pageName(file, pageId)}" ${pageId}`);
  }
  const read = rememberRead(file);
  noteRead(
    ctx,
    file.id,
    file.revn,
    target === 'page'
      ? { page: pageId }
      : { pageId, layers: layersUnder(objects as never, [target]) },
  );
  const markup = await toEditableMarkup(file, target === 'page' ? [] : [target], {
    ...EDITABLE_OPTIONS,
    // gradients read as the user's editor draws them (write_markup stores them so)
    renderer: await writeRenderer(ctx.client, file.teamId as Uuid | undefined),
    ...(args.maxPathLength ? { maxPathLength: args.maxPathLength } : {}),
    pageId: pageId as Uuid,
  });
  const what =
    target === 'page'
      ? `page "${pageName(file, pageId)}"`
      : `"${objects[target]!.name}" (${objects[target]!.type}) on page "${pageName(file, pageId)}"`;
  // Header first and the prose in a comment: the whole text is the markup
  // write_markup takes back, as is.
  const about = [
    `Editable markup of ${what} · revn ${file.revn}. Send write_markup the header line and only the elements you change, each whole with its data-id (new elements have none, inside their parent); all of it works too. One text or style: edit set is shorter. Dialect: penpot://write-guide.`,
    ...(note ? [`note: ${note}`] : []),
  ]
    .join(' ')
    .replace(/-->/g, '->');
  const text = [
    markupHeader({ fileId: file.id, pageId, target, rev: file.revn, read }),
    `<!-- ${about} -->`,
    markup,
  ].join('\n');
  return { text, file, pageId, target };
}

/**
 * The one layer a selector names (`get_html({selector})`): on `pageId`,
 * else on every page. Several matches are refused with the list (ids and
 * paths) so the caller picks one.
 */
export async function selectOne(args: {
  fileId?: string;
  pageId?: string;
  selector?: Record<string, unknown>;
}): Promise<{ fileId: string; pageId: string; shapeId: string }> {
  const ids = await resolveIds({ fileId: args.fileId, pageId: args.pageId });
  const file = await (await engine(await requireToken())).store.get(ids.fileId as Uuid);
  const pageId = args.pageId ? pageOf(file, args.pageId) : undefined;
  const res = findShapes(file, {
    ...(pageId ? { pageId: pageId as Uuid } : {}),
    selector: args.selector as Selector,
    limit: 10,
  });
  const where = pageId ? `page "${pageName(file, pageId)}"` : 'any page';
  const cap = args.selector?.['limit'];
  const total = typeof cap === 'number' ? Math.min(res.total, cap) : res.total;
  if (total === 0)
    throw new Error(
      `selector matched no layer on ${where}${res.suggestions ? `. ${didYouMean(res.suggestions)}` : ''}`,
    );
  if (total > 1) {
    const list = res.matches.map((m) => `${m.id} ${m.type} ${m.path} @${m.page}`).join('\n');
    throw new Error(
      `selector matched ${res.total} layers on ${where}; pass one shapeId (or narrow the selector, limit:1 = the first):\n${list}${res.truncated ? '\n…' : ''}`,
    );
  }
  const m = res.matches[0]!;
  return { fileId: file.id, pageId: m.pageId, shapeId: m.id };
}

export function registerEngineReadTools(server: McpServer): void {
  server.registerTool(
    'find',
    {
      title: 'Find layers by selector',
      description:
        'Layers matching a selector (keys ANDed: id(s), name, path, type, text, token, tokenAttr, fill, stroke, color, component, within, childOf, has, hidden, locked, any, limit). Returns id, type, path. Same selector in edit/tokens/library ops; syntax: penpot://guide/selectors.',
      inputSchema: {
        selector: z.record(z.string(), z.unknown()),
        allPages: z.boolean().optional(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe('Page size (default 50); selector.limit caps the matches.'),
        offset: z.number().int().min(0).optional(),
        fileId: z.string().optional(),
        pageId: z.string().optional(),
      },
      annotations: { ...READ_ANNOTATIONS, title: 'Find layers' },
    },
    guard('find', async (args) => {
      const ids = await resolveIds({ fileId: args.fileId, pageId: args.pageId });
      const ctx = await engine(await requireToken());
      const file = await ctx.store.get(ids.fileId as Uuid);
      const pageId = args.allPages ? undefined : pageOf(file, ids.pageId);
      const res = findShapes(file, {
        ...(pageId ? { pageId: pageId as Uuid } : {}),
        selector: args.selector as Selector,
        // selector.limit is the set (its first N matches); limit / offset page through it
        limit: args.limit ?? (args.selector['limit'] as number | undefined) ?? 50,
        ...(args.offset ? { offset: args.offset } : {}),
      });
      // finding a layer does not show its state: not a read of any layer
      noteRead(ctx, file.id, file.revn, { file: true });
      const from = args.offset ?? 0;
      const capped =
        args.selector['limit'] !== undefined && res.total > Number(args.selector['limit']);
      const partial = res.truncated || from > 0 || capped;
      const shown = from
        ? `${res.matches.length ? `${from + 1}–${from + res.matches.length}` : 'none'}`
        : String(res.matches.length);
      const lines = [
        `find: ${res.total} match(es)${partial ? `, showing ${shown}` : ''}${capped ? ` (selector.limit ${String(args.selector['limit'])})` : ''} · ${pageId ? `page "${pageName(file, pageId)}"` : 'all pages'} · revn ${file.revn}`,
      ];
      for (const m of res.matches) {
        lines.push(
          `${m.id} ${m.type}${m.component ? `(${m.component})` : ''} ${m.path}` +
            (m.text !== undefined ? ` "${m.text}"` : '') +
            (pageId ? '' : ` @${m.page}`),
        );
      }
      lines.push(...(res.notes ?? []));
      if (res.suggestions) lines.push(didYouMean(res.suggestions));
      if (res.truncated) lines.push(`next: offset ${from + res.matches.length}`);
      return ok(lines.join('\n'));
    }),
  );

  server.registerTool(
    'lint',
    {
      title: 'Design lint',
      description:
        'Check a page or subtrees (default: all but integrity, the file structure). Returns issues with layer paths and fixes.',
      inputSchema: {
        shapeId: z.string().optional(),
        shapeIds: z
          .array(z.string())
          .optional()
          .describe('Subtrees (default: the selection, else the page).'),
        checks: z.array(z.enum(LINT_CHECKS as [LintCheck, ...LintCheck[]])).optional(),
        includeInfo: z.boolean().optional().describe('List info issues (default: counted only).'),
        maxPerCheck: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe('Warning/info lines per check (default 12); errors: all.'),
        maxChars: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(`Default ${LINT_MAX_CHARS}; past it a summary per check. 0 = all.`),
        fileId: z.string().optional(),
        pageId: z.string().optional(),
      },
      annotations: { ...READ_ANNOTATIONS, title: 'Lint' },
    },
    guard('lint', async (args) => {
      const ids = await resolveIds({
        fileId: args.fileId,
        pageId: args.pageId,
        ...(args.shapeId ? { shapeId: args.shapeId } : {}),
      });
      const ctx = await engine(await requireToken());
      const file = await ctx.store.get(ids.fileId as Uuid);
      const explicit = [
        ...new Set([...(args.shapeId ? [args.shapeId] : []), ...(args.shapeIds ?? [])]),
      ];
      const { pageId, note } = pageForShapes(
        file,
        args.pageId,
        explicit.length ? explicit : ids.shapeId ? [ids.shapeId] : [],
        ids.pageId ?? viewerPageOf(ids, file.id),
      );
      const rootIds = explicit.length
        ? explicit
        : ids.shapeId && ids.shapeId !== ROOT_ID
          ? [ids.shapeId]
          : undefined;
      const res = lintDesign(file, {
        pageId: pageId as Uuid,
        ...(rootIds ? { rootIds: rootIds as Uuid[] } : {}),
        ...(args.checks ? { checks: args.checks as LintCheck[] } : {}),
      });
      // integrity is about the file: every other page too, unless the call narrowed it
      let allPages = false;
      if (args.checks?.includes('integrity' as LintCheck)) {
        const narrowed = !!(rootIds || args.pageId);
        allPages = !narrowed && file.data.pages.length > 1;
        if (narrowed)
          res.notes = [
            ...(res.notes ?? []),
            `integrity: this page only${rootIds ? ' (these subtrees)' : ''}; without pageId / shapeIds it checks every page`,
          ];
        else
          for (const other of file.data.pages) {
            if (other === pageId) continue;
            const more = lintDesign(file, {
              pageId: other as Uuid,
              checks: ['integrity' as LintCheck],
            });
            const label = `page "${pageName(file, other as string)}"`;
            res.issues.push(...more.issues.map((i) => ({ ...i, path: `${label}: ${i.path}` })));
            res.checked += more.checked;
          }
      }
      // issues name layers, they do not show them: not a read of any layer
      noteRead(ctx, file.id, file.revn, { file: true });
      const head = [
        `lint: ${res.issues.length} issue(s) in ${res.checked} layer(s) · ${allPages ? `${file.data.pages.length} pages (integrity; the other checks: page "${pageName(file, pageId)}")` : `page "${pageName(file, pageId)}"`}${rootIds ? ` · ${rootIds.length} subtree(s)` : ''} · revn ${file.revn}`,
        ...(note ? [`note: ${note}`] : []),
        ...(res.notes ?? []).map((n) => `note: ${n}`),
      ];
      const lines = formatLintIssues(res.issues, {
        includeInfo: args.includeInfo,
        ...(args.maxPerCheck ? { maxPerCheck: args.maxPerCheck } : {}),
      });
      // the page lint looked at (and its file when not the default), so the
      // call lands there whatever the viewer shows
      const fix = linkFixLine(res.issues, rootIds, {
        ...(args.fileId ? { fileId: file.id } : {}),
        pageId,
      });
      return ok(
        fitLintText(head, lines, res.issues, args.maxChars ?? LINT_MAX_CHARS, fix ? [fix] : []),
      );
    }),
  );
}
