/** Claude Code's `stream-json` output → what the checks look at. */
import type { Call, Transcript } from './types.ts';

interface Block {
  type: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  text?: string;
  tool_use_id?: string;
  is_error?: boolean;
  content?: string | Block[];
}

interface Event {
  type: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  num_turns?: number;
  duration_ms?: number;
  usage?: { output_tokens?: number };
  /** Added by the runner: ms since the start. */
  at?: number;
  message?: {
    id?: string;
    content?: string | Block[];
    usage?: Record<string, number | undefined>;
  };
}

const PREFIX = 'mcp__penpot-viewer__';

const textOf = (c: Block['content']): string =>
  typeof c === 'string'
    ? c
    : (c ?? [])
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('\n');

export function parseTranscript(jsonl: string): Transcript {
  const calls = new Map<string, Call & { at: number }>();
  const texts: string[] = [];
  const context: number[] = [];
  let result: Event | undefined;
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    let e: Event;
    try {
      e = JSON.parse(line) as Event;
    } catch {
      continue;
    }
    if (e.type === 'result') result = e;
    const content = e.message?.content;
    if (e.type === 'assistant') {
      const u = e.message?.usage;
      if (u)
        context.push(
          (u['input_tokens'] ?? 0) +
            (u['cache_read_input_tokens'] ?? 0) +
            (u['cache_creation_input_tokens'] ?? 0),
        );
    }
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (e.type === 'assistant' && b.type === 'text' && b.text) texts.push(b.text);
      if (b.type === 'tool_use')
        calls.set(b.id!, {
          tool: b.name!.replace(PREFIX, ''),
          mcp: b.name!.startsWith(PREFIX),
          input: b.input ?? {},
          output: '',
          images: 0,
          error: false,
          seconds: 0,
          at: e.at ?? 0,
        });
      const call = b.type === 'tool_result' ? calls.get(b.tool_use_id!) : undefined;
      if (call) {
        call.output = textOf(b.content);
        call.images = Array.isArray(b.content)
          ? b.content.filter((x) => x.type === 'image').length
          : 0;
        call.error = b.is_error === true;
        call.seconds = ((e.at ?? 0) - call.at) / 1000;
      }
    }
  }
  const aborted = !result
    ? 'no result'
    : result.subtype !== 'success' || result.is_error
      ? `${result.subtype ?? 'error'}: ${(result.result ?? '').slice(0, 200)}`
      : undefined;
  return {
    calls: [...calls.values()].map(({ at: _, ...c }) => c),
    texts,
    answer: result?.result ?? texts.at(-1) ?? '',
    turns: result?.num_turns ?? context.length,
    contextStart: context[0] ?? 0,
    contextEnd: context.at(-1) ?? 0,
    outputTokens: result?.usage?.output_tokens ?? 0,
    seconds: (result?.duration_ms ?? 0) / 1000,
    ...(aborted ? { aborted } : {}),
  };
}
