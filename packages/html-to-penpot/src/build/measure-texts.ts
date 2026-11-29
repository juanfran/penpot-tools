import type { Shape } from '@penpot-tools/converter/types';
import { measureTexts, type FontCatalog, type MeasureTextInput } from '@penpot-tools/penpot-text';
import type { TextJob } from './tree';
import { shapeGeometry } from './geometry';

export interface MeasureTextJobsOptions {
  baseUrl: string;
  token?: string;
  catalog?: FontCatalog;
  renderer?: 'wasm' | 'svg';
}

/**
 * Give every text shape Penpot's own layout: `positionData` and, for
 * auto-width / auto-height texts, the size Penpot's renderer would compute
 * (so Penpot never "heals" it on open). penpot-text mounts each text the
 * way Penpot does, with the instance's font files.
 *
 * A text Chromium kept on one line stays on one line: when Penpot's natural
 * width is a hair wider than the measured box (font shaping differs by a
 * fraction of a pixel), the box is widened to it instead of wrapping.
 */
export async function measureTextJobs(
  shapes: Shape[],
  jobs: readonly TextJob[],
  opts: MeasureTextJobsOptions,
): Promise<string[]> {
  if (jobs.length === 0) return [];
  const warnings: string[] = [];
  const measurerOpts = {
    baseUrl: opts.baseUrl,
    ...(opts.token ? { token: opts.token } : {}),
    ...(opts.catalog ? { catalog: opts.catalog } : {}),
    ...(opts.renderer ? { renderer: opts.renderer } : {}),
  };
  // Natural widths for the single-line auto-height/fixed texts.
  const natural = await measureTexts(
    jobs.map((j) => ({
      content: j.content,
      growType: 'auto-width' as const,
      x: j.box.x,
      y: j.box.y,
    })),
    measurerOpts,
  );
  const inputs: MeasureTextInput[] = jobs.map((j, i) => {
    let width = j.box.width;
    if (j.growType !== 'auto-width' && j.singleLine) {
      const nat = natural[i]!.width;
      if (nat > width && nat - width <= Math.max(4, width * 0.05)) width = nat;
    }
    return {
      content: j.content,
      growType: j.growType,
      width,
      height: j.box.height,
      x: j.box.x,
      y: j.box.y,
    };
  });
  const measured = await measureTexts(inputs, measurerOpts);
  measured.forEach((m, i) => {
    const job = jobs[i]!;
    const shape = shapes[job.shapeIndex] as unknown as Record<string, unknown>;
    const box = { x: job.box.x, y: job.box.y, width: m.width, height: m.height };
    if (job.growType === 'fixed') box.height = job.box.height;
    if (job.anchor) {
      // Where the board's flex layout puts a text of this size.
      const a = job.anchor;
      box.x = a.box.x + (a.box.width - box.width) * a.x;
      box.y = a.box.y + (a.box.height - box.height) * a.y;
    }
    const g = shapeGeometry(box, job.matrix);
    // Position-data is absolute and unrotated, anchored at the selrect: a
    // transformed text's selrect is centred on its rotated centre, not at
    // the layout box origin we measured from.
    const dx = g.selrect.x - job.box.x;
    const dy = g.selrect.y - job.box.y;
    const positionData =
      dx || dy ? m.positionData.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })) : m.positionData;
    Object.assign(shape, g, { positionData });
    for (const w of m.warnings) {
      const msg = `"${String(shape['name'])}": ${w}`;
      if (!warnings.includes(msg)) warnings.push(msg);
    }
  });
  return warnings;
}
