/**
 * Penpot constraints of an absolutely positioned element, from the insets it
 * was written with. Penpot keeps a child where it is when its board resizes
 * according to `constraintsH` (`left` | `right` | `leftright` | `center` |
 * `scale`) and `constraintsV` (`top` | `bottom` | `topbottom` | `center` |
 * `scale`); the default is `left` / `top` (Penpot `constraints.cljc`:
 * `start`, `end`, `fixed` = both edges, `center`). Absolute children of a
 * flex/grid board follow them too.
 *
 * - `right: 0` (no `left`) → `right`; `bottom` → `bottom`;
 * - both insets → `leftright` / `topbottom` (the box stretches with the
 *   board), except a fixed size with `auto` margins on that axis: `center`;
 * - `left: 50%` pulled back by half its size (`translate(-50%)` or a
 *   negative margin) → `center`.
 *
 * Anything else keeps Penpot's default (nothing is set).
 */
import type { MeasuredNode } from '../types';

export interface Constraints {
  constraintsH?: 'right' | 'leftright' | 'center';
  constraintsV?: 'bottom' | 'topbottom' | 'center';
}

const isSet = (v: string | undefined): v is string =>
  v !== undefined && v.trim() !== '' && v.trim() !== 'auto';

const near = (a: number, b: number) => Math.abs(a - b) <= 1;

function axis(
  node: MeasuredNode,
  [start, end, size, mStart, mEnd]: readonly [string, string, string, string, string],
  half: number,
  shift: number,
): 'end' | 'both' | 'center' | undefined {
  const a = node.authored ?? {};
  const s = isSet(a[start]);
  const e = isSet(a[end]);
  if (s && e)
    return isSet(a[size]) && a[mStart]?.trim() === 'auto' && a[mEnd]?.trim() === 'auto'
      ? 'center'
      : 'both';
  if (e) return 'end';
  if (s && a[start]!.trim() === '50%') {
    const margin = parseFloat(a[mStart] ?? '');
    if (near(shift, -half) || (Number.isFinite(margin) && near(margin, -half))) return 'center';
  }
  return undefined;
}

export function constraintsFromInsets(node: MeasuredNode): Constraints {
  const t = node.transform;
  // only a pure translation can centre (a rotated box keeps its own constraints)
  const translate = t && t.a === 1 && t.b === 0 && t.c === 0 && t.d === 1 ? t : undefined;
  const h = axis(
    node,
    ['left', 'right', 'width', 'margin-left', 'margin-right'],
    node.rect.width / 2,
    translate?.e ?? 0,
  );
  const v = axis(
    node,
    ['top', 'bottom', 'height', 'margin-top', 'margin-bottom'],
    node.rect.height / 2,
    translate?.f ?? 0,
  );
  const out: Constraints = {};
  if (h) out.constraintsH = h === 'end' ? 'right' : h === 'both' ? 'leftright' : 'center';
  if (v) out.constraintsV = v === 'end' ? 'bottom' : v === 'both' ? 'topbottom' : 'center';
  return out;
}
