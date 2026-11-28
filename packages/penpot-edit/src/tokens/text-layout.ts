/**
 * Texts whose glyphs move after a token / typography write (font, size,
 * spacing, case) lose their `positionData`: Penpot's workspace re-measures a
 * text without it when the page opens, but the viewer, exports and
 * thumbnails render nothing until then. `measureTextChanges` measures those
 * texts with penpot-text (headless Chromium, the fonts the instance serves)
 * and adds their `positionData` and, for auto-width / auto-height texts, the
 * new size, so the result is complete without opening the editor.
 */
import { measureTexts, type TextMeasurerOptions } from '@penpot-tools/penpot-text';
import type { GrowType } from '@penpot-tools/penpot-text';
import type { ReplicaFile } from '../types.ts';
import { PlanBuilder, type TokenWritePlan } from './plan.ts';

export type MeasureTextChangesOptions = TextMeasurerOptions;

export async function measureTextChanges(
  file: ReplicaFile,
  plan: TokenWritePlan,
  opts: MeasureTextChangesOptions,
): Promise<TokenWritePlan> {
  if (plan.textsToMeasure.length === 0) return plan;
  const b = new PlanBuilder(file);
  b.emit(...plan.changes);
  const targets = plan.textsToMeasure.filter((t) => b.shape(t.pageId, t.id)?.type === 'text');
  const inputs = targets.map((t) => {
    const s = b.shape(t.pageId, t.id)!;
    const sr = s.selrect as unknown as { x: number; y: number; width: number; height: number };
    return {
      content: s['content'] as never,
      growType: ((s['growType'] as GrowType | undefined) ?? 'fixed') as GrowType,
      width: sr.width,
      height: sr.height,
      x: sr.x,
      y: sr.y,
    };
  });
  const measured = await measureTexts(inputs, opts);
  targets.forEach((t, i) => {
    const m = measured[i]!;
    for (const w of m.warnings) b.warn(`text ${t.id}: ${w}`);
    const s = b.shape(t.pageId, t.id)!;
    const sr = s.selrect as unknown as { width: number; height: number };
    const grow = s['growType'] as string | undefined;
    if (
      (grow === 'auto-width' || grow === 'auto-height') &&
      (Math.abs(m.width - sr.width) > 0.01 || Math.abs(m.height - sr.height) > 0.01)
    ) {
      const width = grow === 'auto-width' ? m.width : sr.width;
      // Its own size, not a hand resize: the grow type stays.
      b.geometry(t.pageId, (edit) =>
        edit.resize(t.id, width, m.height, 'top-left', { fitText: true }),
      );
      // The resize moved the old position data; replace it with the measured one at the new box.
    }
    const now = b.shape(t.pageId, t.id)!;
    const nsr = now.selrect as unknown as { x: number; y: number };
    const dx = nsr.x - inputs[i]!.x;
    const dy = nsr.y - inputs[i]!.y;
    const pd = m.positionData.map((e) => ({ ...e, x: e.x + dx, y: e.y + dy }));
    b.mod(t.pageId, t.id, { positionData: pd }, { ignoreTouched: true });
  });
  const out = b.finish();
  out.warnings = [...new Set([...plan.warnings, ...out.warnings])];
  out.textsToMeasure = [];
  // Keep the entity guards (tokens, sets, colours…) of the original plan.
  out.preconditions = [
    ...out.preconditions,
    ...plan.preconditions.filter((p) => p.kind && p.kind !== 'shape'),
  ];
  out.rootIds = plan.rootIds;
  if (plan.atomic) out.atomic = true;
  return out;
}
