/**
 * Tool results and error mapping. Every handler is wrapped in `guard`: a
 * thrown error becomes an `isError` result whose text the agent can act on
 * (Penpot answers through `explainPenpotError`, planner refusals listing
 * every issue).
 */
import { PenpotApiError, PenpotNetworkError } from '@penpot-tools/penpot-edit';
import type { McpContentBlock } from '../screenshot.ts';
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
  return refs.length ? `\nsee: ${refs.join(', ')}` : '';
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

export function guard<A>(
  tool: string,
  handler: (args: A) => Promise<ToolResult>,
  opts: { token?: () => string | undefined } = {},
): (args: A) => Promise<ToolResult> {
  return async (args: A) => {
    try {
      return await handler(args);
    } catch (err) {
      if (err instanceof PenpotApiError) {
        const token = opts.token?.();
        if (token) noteTokenAnswer(token, err.status, err.body);
      }
      return fail(errorText(err, tool));
    }
  };
}
