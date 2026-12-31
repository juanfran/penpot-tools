import type { Uuid } from '../types.ts';
import type { PlanContext } from './context.ts';
import { GeometryEdit } from './geometry.ts';
import type { ResizeOp } from './types.ts';

const round2 = (n: number) => Math.round(n * 100) / 100;

/** `resize` of one layer. A sizing key in `props` (what the same op sets) is kept. */
export function resizeLayer(
  ctx: PlanContext,
  id: Uuid,
  opts: Pick<ResizeOp, 'width' | 'height' | 'scale' | 'keepAspect' | 'anchor'>,
  props: Record<string, unknown> = {},
): void {
  const { width: w, height: h } = opts;
  const s = ctx.need(id);
  const sr = s.selrect as unknown as { width: number; height: number };
  const keep = opts.scale === true || (opts.keepAspect ?? s.proportionLock === true);
  const ratio = sr.width / Math.max(sr.height, 1e-9);
  const nw = w ?? (keep ? h! * ratio : sr.width);
  let nh = h ?? (keep ? w! / ratio : sr.height);
  const geo = new GeometryEdit(ctx);
  if (opts.scale === true) {
    const f = nw / Math.max(sr.width, 1e-9);
    // both given: the width's scale, the height may be off by rounding (½ px)
    if (Math.abs(nh - sr.height * f) > 0.5)
      ctx.fail(
        `${ctx.describe(id)}: scale keeps the proportions (${round2(sr.width)}×${round2(sr.height)}): width ${round2(nw)} gives height ${round2(sr.height * f)}; give width or height, or both in that ratio`,
      );
    nh = sr.height * f;
    const r = geo.scaleTree(id, f, opts.anchor);
    if (r.unbound.length)
      ctx.warn(
        `scaled ${ctx.describe(id)}: ${r.unbound.length} token binding(s) removed, their values were scaled: ${r.unbound.slice(0, 8).join(', ')}${r.unbound.length > 8 ? ', …' : ''}`,
      );
    if (r.unlinked)
      ctx.warn(
        `scaled ${ctx.describe(id)}: ${r.unlinked} text(s) unlinked from their library typography (font size scaled)`,
      );
  } else {
    geo.resize(id, nw, nh, opts.anchor);
    const stuck = geo.notFollowing(id);
    if (stuck.length)
      ctx.warn(
        `${ctx.describe(id)} resized: ${stuck.length} layer(s) won't follow: ${stuck.slice(0, 4).join(', ')}${stuck.length > 4 ? `, +${stuck.length - 4} more` : ''}; set their constraintsH/V (edit set) or sizing`,
      );
  }
  geo.commit();
  // a hand-set size turns fill/auto sizing into fix (Penpot's measures panel)
  const sizing: Record<string, unknown> = {};
  if (
    !('layoutItemHSizing' in props) &&
    Math.abs(nw - sr.width) > 1e-9 &&
    ['fill', 'auto'].includes(String(s['layoutItemHSizing']))
  ) {
    sizing['layoutItemHSizing'] = 'fix';
  }
  if (
    !('layoutItemVSizing' in props) &&
    Math.abs(nh - sr.height) > 1e-9 &&
    ['fill', 'auto'].includes(String(s['layoutItemVSizing']))
  ) {
    sizing['layoutItemVSizing'] = 'fix';
  }
  if (Object.keys(sizing).length) {
    ctx.mod(id, sizing);
    ctx.warn(`${ctx.describe(id)}: sizing switched to fix because its size was set by hand`);
  }
}
