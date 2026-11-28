/**
 * Read tools built on the engine's replica: `find`, `lint`, and the
 * editable markup behind `get_html({editable:true})`.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { toEditableMarkup } from '@penpot-tools/markup';
import {
  findShapes,
  LINT_CHECKS,
  lintDesign,
  type LintCheck,
  type ReplicaFile,
  type Selector,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import { engine, rememberRead } from '../runtime.ts';
import { requireToken } from '../state.ts';
import { EDITABLE_OPTIONS, markupHeader } from './markup-header.ts';
import { guard, ok } from './result.ts';
import { pageName, pageOf, resolveIds } from './target.ts';
import { READ_ANNOTATIONS } from './write/schemas.ts';

const ROOT = '00000000-0000-0000-0000-000000000000';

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
}): Promise<EditableRead> {
  const ids = await resolveIds(args);
  const ctx = await engine(await requireToken());
  const file = await ctx.store.get(ids.fileId as Uuid);
  const pageId = pageOf(file, ids.pageId);
  const objects = file.data.pagesIndex[pageId as Uuid]!.objects as Record<
    string,
    { name?: string; type?: string }
  >;
  const target = ids.shapeId && ids.shapeId !== ROOT ? ids.shapeId : 'page';
  if (target !== 'page' && !objects[target]) {
    throw new Error(`Shape ${target} not found on page "${pageName(file, pageId)}" ${pageId}`);
  }
  rememberRead(file);
  const markup = await toEditableMarkup(file, target === 'page' ? [] : [target], {
    ...EDITABLE_OPTIONS,
    pageId: pageId as Uuid,
  });
  const what =
    target === 'page'
      ? `page "${pageName(file, pageId)}"`
      : `"${objects[target]!.name}" (${objects[target]!.type}) on page "${pageName(file, pageId)}"`;
  const text = [
    `# Editable markup — ${what} · revn ${file.revn}`,
    'Edit and send to write_markup as is (keep the header and data-id; new elements have none). Dialect: penpot://write-guide.',
    markupHeader({ fileId: file.id, pageId, target, rev: file.revn }),
    markup,
  ].join('\n');
  return { text, file, pageId, target };
}

export function registerEngineReadTools(server: McpServer): void {
  server.registerTool(
    'find',
    {
      title: 'Find layers by selector',
      description:
        'Layers matching a selector (keys ANDed): name, path ("Card / * / Title", ** = any depth), type, text, token, tokenAttr, fill, stroke, color ({color, tolerance}), component, within, childOf, hidden, locked, any, limit. Names: exact, glob or /regex/. Returns id, type, layer path. The same selector works in edit/tokens/library ops.',
      inputSchema: {
        selector: z.record(z.string(), z.unknown()),
        allPages: z.boolean().optional().describe('Search every page. Default: one page.'),
        limit: z.number().int().min(1).max(500).optional().describe('Default 50.'),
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
        limit: args.limit ?? 50,
      });
      const lines = [
        `find: ${res.total} match(es)${res.truncated ? `, showing ${res.matches.length}` : ''} · ${pageId ? `page "${pageName(file, pageId)}"` : 'all pages'} · revn ${file.revn}`,
      ];
      for (const m of res.matches) {
        lines.push(
          `${m.id} ${m.type}${m.component ? `(${m.component})` : ''} ${m.path}` +
            (m.text !== undefined ? ` "${m.text}"` : '') +
            (pageId ? '' : ` @${m.page}`),
        );
      }
      return ok(lines.join('\n'));
    }),
  );

  server.registerTool(
    'lint',
    {
      title: 'Design lint',
      description: `Check a page or subtrees: ${LINT_CHECKS.join(', ')}. Returns issues with layer paths and fixes.`,
      inputSchema: {
        shapeId: z.string().optional().describe('Subtree to check (like the other tools).'),
        shapeIds: z
          .array(z.string())
          .optional()
          .describe('Subtrees to check. Default: the selection, else the page.'),
        checks: z.array(z.enum(LINT_CHECKS as [LintCheck, ...LintCheck[]])).optional(),
        includeInfo: z
          .boolean()
          .optional()
          .describe('List info-level issues too (default: counted only).'),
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
      const pageId = pageOf(file, ids.pageId);
      const explicit = [
        ...new Set([...(args.shapeId ? [args.shapeId] : []), ...(args.shapeIds ?? [])]),
      ];
      const rootIds = explicit.length
        ? explicit
        : ids.shapeId && ids.shapeId !== ROOT
          ? [ids.shapeId]
          : undefined;
      const res = lintDesign(file, {
        pageId: pageId as Uuid,
        ...(rootIds ? { rootIds: rootIds as Uuid[] } : {}),
        ...(args.checks ? { checks: args.checks as LintCheck[] } : {}),
      });
      const lines = [
        `lint: ${res.issues.length} issue(s) in ${res.checked} layer(s) · page "${pageName(file, pageId)}"${rootIds ? ` · ${rootIds.length} subtree(s)` : ''}`,
      ];
      const shown = args.includeInfo ? res.issues : res.issues.filter((i) => i.severity !== 'info');
      for (const i of shown.slice(0, 150)) {
        lines.push(
          `${i.severity} ${i.check} ${i.path || i.name} (${i.shapeId}): ${i.message}${i.fix ? ` → ${i.fix}` : ''}`,
        );
      }
      if (shown.length > 150) lines.push(`… ${shown.length - 150} more`);
      const hidden = res.issues.length - shown.length;
      if (hidden) {
        const by = new Map<string, number>();
        for (const i of res.issues)
          if (i.severity === 'info') by.set(i.check, (by.get(i.check) ?? 0) + 1);
        lines.push(
          `+ ${hidden} info (${[...by].map(([k, n]) => `${n} ${k}`).join(', ')}); includeInfo:true lists them`,
        );
      }
      return ok(lines.join('\n'));
    }),
  );
}
