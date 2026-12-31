import { describe, expect, it } from 'vitest';
import { parseTranscript } from './transcript.ts';

const lines = (...e: unknown[]) => e.map((x) => JSON.stringify(x)).join('\n');
const usage = (n: number) => ({ input_tokens: 1, cache_read_input_tokens: n });

describe('parseTranscript', () => {
  it('joins each call with its answer, its images and its time', () => {
    const t = parseTranscript(
      lines(
        {
          type: 'assistant',
          at: 1000,
          message: {
            usage: usage(99),
            content: [
              { type: 'tool_use', id: 'a', name: 'mcp__penpot-viewer__edit', input: { x: 1 } },
            ],
          },
        },
        {
          type: 'user',
          at: 3500,
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'a',
                is_error: true,
                content: [{ type: 'text', text: 'no' }, { type: 'image' }],
              },
            ],
          },
        },
        {
          type: 'assistant',
          message: { usage: usage(199), content: [{ type: 'text', text: 'Hecho' }] },
        },
        { type: 'result', subtype: 'success', result: 'Hecho', num_turns: 2, duration_ms: 4000 },
      ),
    );
    expect(t.calls).toEqual([
      {
        tool: 'edit',
        mcp: true,
        input: { x: 1 },
        output: 'no',
        images: 1,
        error: true,
        seconds: 2.5,
      },
    ]);
    expect(t).toMatchObject({
      answer: 'Hecho',
      turns: 2,
      contextStart: 100,
      contextEnd: 200,
      seconds: 4,
    });
    expect(t.aborted).toBeUndefined();
  });

  it('says why a run was cut short, and survives a broken line', () => {
    expect(parseTranscript('{"type":').aborted).toBe('no result');
    expect(
      parseTranscript(
        lines({ type: 'result', subtype: 'success', is_error: true, result: 'usage limit' }),
      ).aborted,
    ).toContain('usage limit');
  });
});
