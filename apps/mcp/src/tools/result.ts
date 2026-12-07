/**
 * Tool results and error mapping. Every handler is wrapped in `guard`: a
 * thrown error becomes an `isError` result whose text the agent can act on
 * (Penpot answers through `explainPenpotError`, planner refusals listing
 * every issue), and the engine notices of the call (`call-notices.ts`) are
 * attached to its result as `warning:` lines.
 */
import { PenpotApiError, PenpotNetworkError } from '@penpot-tools/penpot-edit';
import { callTarget, takeCallNotices, withCallNotices } from '../call-notices.ts';
import type { McpContentBlock } from '../screenshot.ts';
import { applyPenpotUrl } from '../penpot-url.ts';
import { seeLine } from '../resources.ts';
import { fileNotFound } from '../session.ts';
import { explainPenpotError, noteTokenAnswer, PenpotAccessError } from '../state.ts';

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

/** Appended to every Penpot 404 (a deleted file, a stale viewer selection, a wrong id). */
export const LIST_FILES_HINT =
  'If the file was deleted or the viewer selection is stale, list_files lists the files this token can open (pass fileId/pageId).';

/** The guide topic of each write tool's refusals (`penpot://guide/<topic>`). */
const TOOL_TOPIC: Record<string, string> = {
  write_markup: 'markup',
  edit: 'edit',
  pages: 'edit',
  components: 'components',
  tokens: 'tokens',
  library: 'tokens',
  comments: 'comments',
};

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

export function errorText(err: unknown, tool: string): string {
  if (err instanceof PenpotAccessError) return `${tool}: ${err.message}`;
  if (err instanceof PenpotApiError) {
    const explained = explainPenpotError({
      method: err.method,
      status: err.status,
      body: err.body ?? { type: err.type, code: err.code, hint: err.hint },
    });
    const hint = err.hint && !explained.message.includes(err.hint) ? ` (${err.hint})` : '';
    const missing = err.status === 404 && tool !== 'list_files' ? ` ${LIST_FILES_HINT}` : '';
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

/** Where the call's file came from, for an error that names it. */
const SOURCES = {
  args: 'fileId given',
  markup: 'markup header',
  selection: 'viewer selection',
  session: 'session file',
} as const;

/**
 * A "not found" error names the file the call acted on and where it came
 * from (a layer or page missing from the file the agent did not mean).
 */
function withTarget(text: string): string {
  const t = callTarget();
  if (!t || !/not found|not on page|no longer exists/i.test(text) || text.includes(t.fileId))
    return text;
  const how =
    t.from === 'session'
      ? `${SOURCES.session}: ${t.why === 'created' ? 'created by create-file' : 'the file this session last wrote to'}`
      : SOURCES[t.from];
  return `${text}\n(looked in file ${t.fileId}: ${how}; pass fileId for another)`;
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
      let result: ToolResult;
      try {
        // a Penpot link passed as fileId: its file, page and boards
        applyPenpotUrl(tool, args);
        result = await handler(args);
      } catch (err) {
        if (err instanceof PenpotApiError) {
          const token = opts.token?.();
          if (token) noteTokenAnswer(token, err.status, err.body);
          // the session's file, when Penpot says that file is not there
          if (err.status === 404) fileNotFound(err.fileId);
        }
        result = fail(withTarget(errorText(err, tool)));
      }
      return withNotices(result, takeCallNotices());
    });
  GUARDED.add(guarded);
  return guarded;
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
