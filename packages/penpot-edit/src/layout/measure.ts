/**
 * The text measurer the layout pass uses in production: penpot-text's
 * `measureTexts` (headless Chromium with the fonts the instance serves, the
 * same measurement the MCP's text completion and the markup patch use),
 * bound to a Penpot instance.
 */
import { measureTexts, type TextMeasurerOptions } from '@penpot-tools/penpot-text';
import type { MeasureOutput, TextMeasurer } from './reflow.ts';

export function penpotTextMeasurer(opts: TextMeasurerOptions): TextMeasurer {
  return async (inputs) =>
    (await measureTexts(inputs as never, opts)) as unknown as MeasureOutput[];
}
