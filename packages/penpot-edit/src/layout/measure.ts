/**
 * The text measurer the layout pass uses in production: penpot-text's
 * `measureTexts` (headless Chromium with the fonts the instance serves, the
 * same measurement the MCP's text completion and the markup patch use),
 * bound to a Penpot instance.
 *
 * A text in a team's own font is measured with it only when the catalog has
 * the team's fonts: pass `catalog` (one team), or `catalogFor` to get it per
 * file from the team the layout pass names.
 */
import {
  measureTexts,
  type FontCatalog,
  type TextMeasurerOptions,
} from '@penpot-tools/penpot-text';
import type { MeasureOutput, TextMeasurer } from './reflow.ts';

export interface PenpotTextMeasurerOptions extends TextMeasurerOptions {
  /** The catalog of a file's team (builtin + Google + its own fonts), when `catalog` is not given. */
  catalogFor?: (teamId: string) => Promise<FontCatalog>;
}

export function penpotTextMeasurer(opts: PenpotTextMeasurerOptions): TextMeasurer {
  const { catalogFor, ...base } = opts;
  // the layout pass says which renderer it lays out for; the texts follow it
  return async (inputs, o) => {
    const catalog =
      base.catalog ?? (catalogFor && o?.teamId ? await catalogFor(o.teamId) : undefined);
    return (await measureTexts(inputs as never, {
      ...base,
      ...(catalog ? { catalog } : {}),
      ...(o?.renderer ? { renderer: o.renderer } : {}),
    })) as unknown as MeasureOutput[];
  };
}
