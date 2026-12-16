/**
 * How the main-axis space of a flex line is shared among its growing items,
 * as Penpot and as CSS do it. Penpot's `fill` has no basis or grow factor:
 * both of its layouts start every `fill` layer at its min size
 * (`layoutItemMin*`, else 0.01) and grow them by equal shares, capped by
 * their max (`flex_layout/layout_data.cljc` `distribute-space`; the WASM
 * layout the same). CSS grows `flex: 1` items (what the read-back prints for
 * `fill`) from their flex-basis (0) by their flex-grow and freezes an item
 * its min / max clamps at that size, sharing the rest among the others
 * (CSS Flexbox §9.7 "Resolving Flexible Lengths"). Without min / max both
 * give equal sizes; with them they differ: a `flex:1` sidebar with
 * `min-width: 300px` beside a `flex:1` main in a 500px row is 400 / 100 in
 * Penpot (min + half of the rest) and 300 / 200 in a browser.
 *
 * The import compares Penpot's sharing with the sizes Chromium measured
 * (html-to-penpot `layout/fill-shares.ts`); a write that re-lays out an
 * existing board compares the stored layout with `cssFillShares` for the
 * same box (penpot-edit `lint/fill-shares.ts`).
 */

export interface FillItem {
  /** Min main size (Penpot: `layoutItemMin*`, else 0.01; CSS: the min-width / min-height). */
  min: number;
  /** Max main size (Infinity when none). */
  max: number;
}

/** The start of every warning about the two sharings (callers dedupe on it). */
export const FILL_SHARES_NOTE =
  'Penpot shares the space of its fill layers equally from their min size';

/** Penpot's sizes for the `fill` items: their min, then equal shares capped by their max. */
export function penpotFillShares(fills: ReadonlyArray<FillItem>, space: number): number[] {
  const out = fills.map((f) => f.min);
  let left = space - out.reduce((a, b) => a + b, 0);
  for (let guard = 0; left > 1e-9 && guard < 1000; guard++) {
    const open = out.map((v, i) => i).filter((i) => out[i]! < fills[i]!.max - 1e-9);
    if (!open.length) break;
    const share = left / open.length;
    for (const i of open) {
      const inc = Math.min(share, fills[i]!.max - out[i]!);
      out[i] = out[i]! + inc;
      left -= inc;
    }
  }
  return out;
}

/** CSS min / max clamp: the min wins over a smaller max. */
const clamp = (v: number, f: FillItem) => Math.max(f.min, Math.min(v, f.max));

/**
 * CSS flexbox's sizes for `flex: 1` items (grow 1, basis 0) sharing `space`
 * (the line's main size minus gaps, margins and the other items): equal
 * shares, an item its min / max clamps frozen there and the rest shared
 * again, until no item is clamped.
 */
export function cssFillShares(fills: ReadonlyArray<FillItem>, space: number): number[] {
  const hyp = fills.map((f) => clamp(0, f));
  // shrinking: a basis-0 item never shrinks below its min, the others are 0
  if (hyp.reduce((a, b) => a + b, 0) >= space) return hyp;
  const target = fills.map(() => 0);
  const frozen = fills.map(() => false);
  for (let guard = 0; guard <= fills.length; guard++) {
    const open = fills.map((_, i) => i).filter((i) => !frozen[i]);
    if (!open.length) break;
    const used = target.reduce((t, v, i) => (frozen[i] ? t + v : t), 0);
    const share = (space - used) / open.length;
    let violation = 0;
    const clamped = new Map<number, number>();
    for (const i of open) {
      const c = clamp(share, fills[i]!);
      clamped.set(i, c);
      violation += c - share;
    }
    const freeze = (i: number) =>
      Math.abs(violation) < 1e-9 ||
      (violation > 0 ? clamped.get(i)! > share : clamped.get(i)! < share);
    for (const i of open) {
      target[i] = clamped.get(i)!;
      if (freeze(i)) frozen[i] = true;
    }
  }
  return target;
}
