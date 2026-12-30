import { expect } from 'vitest';

export interface TextEntry {
  name: string;
  chars: number;
}

/** The blocks of a text, named by their first line (of a code block, its code). */
export const textBlocks = (text: string): TextEntry[] =>
  text.split('\n\n').map((b) => ({
    name: `"${b
      .replace(/^`{3}.*\n/, '')
      .split('\n')[0]!
      .slice(0, 40)}"`,
    chars: b.length,
  }));

/** Agents read `what` in every session: when it outgrows its budget, the failure says what to do. */
export function expectWithinBudget(
  what: string,
  budget: number,
  entries: TextEntry[],
  total: number,
) {
  const over = total - budget;
  const largest = [...entries].sort((a, b) => b.chars - a.chars).slice(0, 5);
  expect(
    over,
    `${what}: ${over} chars over its budget (${total} of ${budget}).
Largest: ${largest.map((e) => `${e.name} ${e.chars}`).join(', ')}.
Move detail to a \`penpot://guide/<topic>\` or \`penpot://ops/<tool>\` resource and cut ${over + 100} chars or more at once, so the next change fits. Do not trim it word by word, and never raise the budget for text.\n`,
  ).toBeLessThanOrEqual(0);
}
