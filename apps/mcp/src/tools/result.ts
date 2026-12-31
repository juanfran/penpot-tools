/**
 * Tool results and error mapping. Every handler is wrapped in `guard`: a
 * thrown error becomes an `isError` result whose text the agent can act on
 * (Penpot answers through `explainPenpotError`, planner refusals listing
 * every issue), and the engine notices of the call (`call-notices.ts`) are
 * attached to its result as `warning:` lines.
 */
import { PenpotApiError, PenpotNetworkError } from '@penpot-tools/penpot-edit';
import {
  callFiles,
  callTarget,
  sourceText,
  takeCallNotices,
  withCallNotices,
} from '../call-notices.ts';
import type { McpContentBlock } from '../screenshot.ts';
import { dropOldConnections } from '../keep-alive.ts';
import { applyPenpotUrl } from '../penpot-url.ts';
import { OPS_TOPIC } from './write/op-specs.ts';
import { seeLine } from '../resources.ts';
import { shortIdsEnabled } from '../runtime.ts';
import { fileNotFound } from '../session.ts';
import { expandShortIds, hasShortIds, shortenIds } from '../short-ids.ts';
import { connectedAs, explainPenpotError, noteTokenAnswer, PenpotAccessError } from '../state.ts';
import { fileOfIds, namingPages, resolvePageNames } from './target.ts';

export interface ToolResult {
  [key: string]: unknown;
  content: McpContentBlock[];
  isError?: boolean;
}

export const ok = (text: string): ToolResult => ({ content: [{ type: 'text', text }] });

export const fail = (text: string): ToolResult => ({
  content: [{ type: 'text', text }],
  isError: true,
});

/** Lines of a planner refusal (`PlanError.errors`, `MarkupError.issues`, `SelectorError.errors`). */
function issuesOf(err: unknown): string[] | undefined {
  const e = err as { errors?: unknown; issues?: unknown };
  if (Array.isArray(e?.issues)) return e.issues.map(String);
  if (Array.isArray(e?.errors) && e.errors.every((x) => typeof x === 'string'))
    return e.errors as string[];
  return undefined;
}

/** `a, b, c +N more`: the first `max` items. */
export const firstOf = (items: readonly string[], max: number) =>
  items.slice(0, max).join(', ') + (items.length > max ? ` +${items.length - max} more` : '');

/** `a, b, c, …`: the first `max` items. */
export const firstOfElided = (items: readonly string[], max: number) =>
  items.slice(0, max).join(', ') + (items.length > max ? ', …' : '');

/** Appended to every Penpot 404 (another account's file, a deleted one, a wrong id). */
const accessHint = (account: string | undefined) =>
  `${account ? `Connected as ${account}. ` : ''}To use another account call connect; list_files lists the files this one can open.`;

/** The guide topic of each write tool's refusals (`penpot://guide/<topic>`). */
const TOOL_TOPIC: Record<string, string> = { ...OPS_TOPIC, write_markup: 'markup' };

/**
 * `see: …` after a refusal: the resource that explains it, so the agent
 * reads one topic instead of guessing (op fields, selector keys, the
 * markup dialect, components).
 */
export function seeAlso(tool: string, err: unknown, text: string): string {
  const name = (err as Error | undefined)?.name;
  const refs: string[] = [];
  if (name === 'OpsInputError') refs.push(`penpot://ops/${tool}`);
  else if (name === 'SelectorError') refs.push('penpot://guide/selectors');
  else if (TOOL_TOPIC[tool]) {
    refs.push(`penpot://guide/${TOOL_TOPIC[tool]}`);
    if (name === 'MarkupError') refs.push('penpot://supported-css');
    if (tool !== 'components' && /\b(component|copy|copies|variants?)\b/i.test(text))
      refs.push('penpot://guide/components');
  }
  return refs.length ? `\n${seeLine(refs)}` : '';
}

/** `account`: who is connected (`connectedAs`), told on a 404. */
export function errorText(err: unknown, tool: string, account?: string): string {
  if (err instanceof PenpotAccessError) return `${tool}: ${err.message}`;
  if (err instanceof PenpotApiError) {
    const explained = explainPenpotError({
      method: err.method,
      status: err.status,
      body: err.body ?? { type: err.type, code: err.code, hint: err.hint },
    });
    const hint = err.hint && !explained.message.includes(err.hint) ? ` (${err.hint})` : '';
    const missing = err.status === 404 && tool !== 'list_files' ? ` ${accessHint(account)}` : '';
    return `${tool}: ${explained.message}${hint}${missing}`;
  }
  if (err instanceof PenpotNetworkError) return `${tool}: ${err.message}`;
  const issues = issuesOf(err);
  if (issues?.length) {
    const name = (err as Error).name;
    const what =
      name === 'MarkupError'
        ? 'the markup cannot be applied (nothing written)'
        : 'refused (nothing written)';
    const listed = issues.map((i) => `- ${i}`).join('\n');
    return `${tool}: ${what}:\n${listed}${seeAlso(tool, err, listed)}`;
  }
  if (err instanceof Error && err.name === 'ComponentError')
    return `${tool}: ${err.message}${seeAlso(tool, err, err.message)}`;
  // A runtime error is a bug or input of a shape nothing checked: say which.
  if (err instanceof TypeError || err instanceof RangeError || err instanceof ReferenceError)
    return `${tool}: unexpected error (${err.name}: ${err.message}); nothing written`;
  return `${tool}: ${err instanceof Error ? err.message : String(err)}`;
}

/**
 * A "not found" error names the file the call acted on and where it came
 * from (a layer or page missing from the file the agent did not mean).
 */
function withTarget(text: string): string {
  const t = callTarget();
  if (!t || !/not found|not on page|no longer exists/i.test(text) || text.includes(t.fileId))
    return text;
  // a layer missing from the page the call worked on: most often on another page of the file
  const other = /not found on page|not on page/i.test(text) ? 'pageId (or fileId)' : 'fileId';
  return `${text}\n(looked in file ${t.fileId}: ${sourceText(t)}; pass ${other} for another)`;
}

const GUARDED = new WeakSet<object>();

/** Whether `fn` is a {@link guard}ed tool handler (`createServer` refuses any other). */
export function isGuarded(fn: unknown): boolean {
  return typeof fn === 'function' && GUARDED.has(fn);
}

export function guard<A>(
  tool: string,
  handler: (args: A) => Promise<ToolResult>,
  opts: { token?: () => string | undefined } = {},
): (args: A) => Promise<ToolResult> {
  const guarded = (args: A) =>
    withCallNotices(async () => {
      dropOldConnections();
      let result: ToolResult;
      try {
        // a Penpot link passed as fileId: its file, page and boards
        applyPenpotUrl(tool, args);
        const pages = namingPages(args);
        if (pages.length || hasShortIds(args)) {
          const file = await fileOfIds(args as Record<string, never>);
          if (file) {
            resolvePageNames(pages, file);
            expandShortIds(args, file);
          }
        }
        result = await handler(args);
      } catch (err) {
        if (err instanceof PenpotApiError) {
          const token = opts.token?.();
          if (token) noteTokenAnswer(token, err.status, err.body);
          // the session's file, when Penpot says that file is not there
          if (err.status === 404) fileNotFound(err.fileId);
        }
        const account =
          err instanceof PenpotApiError && err.status === 404 ? await connectedAs() : undefined;
        result = fail(withTarget(errorText(err, tool, account)));
      }
      return withShortIds(withNotices(result, takeCallNotices()));
    });
  GUARDED.add(guarded);
  return guarded;
}

/** The answer's layer ids cut (see `short-ids.ts`). */
function withShortIds(result: ToolResult): ToolResult {
  const files = shortIdsEnabled() ? callFiles() : [];
  if (!files.length) return result;
  return {
    ...result,
    content: result.content.map((c) =>
      c.type === 'text' ? { ...c, text: shortenIds(c.text, files) } : c,
    ),
  };
}

/**
 * `notices` as `warning:` lines: after the error of a refusal (they may
 * explain it), else in a text block before the result, so they are read
 * first and JSON or markup results stay intact.
 */
export function withNotices(result: ToolResult, notices: readonly string[]): ToolResult {
  if (!notices.length) return result;
  const text = notices.map((n) => `warning: ${n}`).join('\n');
  const first = result.content[0];
  if (result.isError && first?.type === 'text') {
    return {
      ...result,
      content: [{ ...first, text: `${first.text}\n${text}` }, ...result.content.slice(1)],
    };
  }
  return { ...result, content: [{ type: 'text', text }, ...result.content] };
}
