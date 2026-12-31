/**
 * Read-only view of one page for the lint checks: tree walks, visibility,
 * paint order, boxes and layer paths. Nothing here mutates the file.
 */
import { layerPath } from '../diff.ts';
import { ROOT_ID } from '../apply/util.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import type { LintCheck, LintIssue } from './types.ts';

export type Rec = Record<string, unknown>;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class LintContext {
  readonly objects: Record<string, Rec>;
  /** Shapes in scope, parents before children, back to front within a parent. */
  readonly scope: Rec[] = [];
  readonly inScope = new Set<string>();
  readonly issues: LintIssue[] = [];
  private readonly paths = new Map<string, string>();
  /** Limited to subtrees (`rootIds`): checks of the whole page keep to them. */
  readonly rootsGiven: boolean;

  constructor(
    readonly file: ReplicaFile,
    readonly pageId: Uuid,
    rootIds?: Uuid[],
  ) {
    this.rootsGiven = !!rootIds?.length;
    const page = file.data.pagesIndex[pageId];
    if (!page) throw new Error(`lint: page ${pageId} not found in file ${file.id}`);
    this.objects = (page.objects ?? {}) as unknown as Record<string, Rec>;
    // A page always has its root frame; a bare subtree export may not.
    const roots = rootIds?.length
      ? rootIds
      : this.objects[ROOT_ID]
        ? [ROOT_ID]
        : (Object.keys(this.objects).filter((id) => {
            const pid = this.objects[id]!['parentId'] as string | undefined;
            return !pid || pid === id || !this.objects[pid];
          }) as Uuid[]);
    for (const r of roots) {
      if (!this.objects[r]) throw new Error(`lint: shape ${r} not found on page ${pageId}`);
      this.walk(r);
    }
  }

  private walk(id: string): void {
    if (this.inScope.has(id)) return;
    const s = this.objects[id];
    if (!s) return;
    if (id !== ROOT_ID) {
      this.inScope.add(id);
      this.scope.push(s);
    }
    for (const c of this.children(id)) this.walk(String(c['id']));
  }

  shape(id: unknown): Rec | undefined {
    return typeof id === 'string' ? this.objects[id] : undefined;
  }

  /** Children back to front (Penpot stores the top layer last). */
  children(id: string): Rec[] {
    const s = this.objects[id];
    const ids = (s?.['shapes'] as string[] | undefined) ?? [];
    return ids.map((c) => this.objects[c]).filter((c): c is Rec => !!c && c['id'] !== id);
  }

  parent(s: Rec): Rec | undefined {
    const pid = s['parentId'] as string | undefined;
    if (!pid || pid === s['id']) return undefined;
    return this.objects[pid];
  }

  /** Ancestors nearest first, root frame included. */
  ancestors(s: Rec): Rec[] {
    const out: Rec[] = [];
    const seen = new Set<unknown>([s['id']]);
    let cur = this.parent(s);
    while (cur && !seen.has(cur['id'])) {
      out.push(cur);
      seen.add(cur['id']);
      if (cur['id'] === ROOT_ID) break;
      cur = this.parent(cur);
    }
    return out;
  }

  /** The layer right under the page root that holds `s` (itself at the top). */
  topLevel(s: Rec): Rec {
    return (
      this.ancestors(s)
        .filter((a) => a['id'] !== ROOT_ID)
        .at(-1) ?? s
    );
  }

  /** Hidden itself or through an ancestor. */
  hidden(s: Rec): boolean {
    if (s['hidden']) return true;
    return this.ancestors(s).some((a) => a['hidden']);
  }

  /** Hidden, or at layer opacity 0, itself or through an ancestor: nothing of it shows. */
  invisible(s: Rec): boolean {
    const clear = (x: Rec) => x['hidden'] || Number(x['opacity'] ?? 1) <= 0;
    return !!clear(s) || this.ancestors(s).some(clear);
  }

  /** Inside a component copy (values come from the main). */
  inCopy(s: Rec): boolean {
    return !!s['shapeRef'];
  }

  private readonly artworkMemo = new Map<string, boolean>();

  /**
   * An illustration / icon container: a group or a board without layout
   * whose whole subtree is vector shapes (paths, bools, ellipses, rects,
   * svg-raw, groups), at least one of them not a rect, and that reads as
   * drawn rather than as UI: an svg-raw in it (an SVG import), more drawn
   * shapes (paths, bools) than rects and ellipses, or icon size (≤ 64px a
   * side). Its children overlap and carry raw colours on purpose (SVG
   * imports, drawn artwork). A text-free card (background rect, avatar
   * ellipse, divider path) is UI: its layers are checked.
   */
  isArtwork(s: Rec): boolean {
    const t = s['type'];
    if ((t !== 'group' && t !== 'frame') || isRoot(s) || hasLayout(s)) return false;
    const id = String(s['id']);
    const memo = this.artworkMemo.get(id);
    if (memo !== undefined) return memo;
    let vector = false;
    let raw = false;
    let drawn = 0;
    let plain = 0;
    const ok = (n: Rec, depth: number): boolean => {
      if (depth > 50) return false;
      for (const c of this.children(String(n['id']))) {
        const ct = c['type'];
        if (ct === 'path' || ct === 'bool' || ct === 'svg-raw') {
          vector = true;
          drawn++;
          if (ct === 'svg-raw') raw = true;
        } else if (ct === 'circle') {
          vector = true;
          plain++;
        } else if (ct === 'group') {
          if (!ok(c, depth + 1)) return false;
        } else if (ct === 'rect') plain++;
        else return false;
        if (ct === 'bool' && !ok(c, depth + 1)) return false;
      }
      return true;
    };
    const icon = Number(s['width'] ?? Infinity) <= 64 && Number(s['height'] ?? Infinity) <= 64;
    const res = ok(s, 0) && vector && (raw || drawn > plain || icon);
    this.artworkMemo.set(id, res);
    return res;
  }

  /** The outermost artwork container holding `s` (not `s` itself), if any. */
  artworkOf(s: Rec): Rec | undefined {
    let out: Rec | undefined;
    for (const a of this.ancestors(s)) {
      if (!this.isArtwork(a)) break;
      out = a;
    }
    return out;
  }

  path(s: Rec): string {
    const id = String(s['id']);
    let p = this.paths.get(id);
    if (p === undefined) {
      p = layerPath(this.objects as never, id as Uuid);
      this.paths.set(id, p);
    }
    return p;
  }

  report(
    check: LintCheck,
    severity: LintIssue['severity'],
    s: Rec,
    message: string,
    extra: Partial<Pick<LintIssue, 'fix' | 'attr' | 'relatedId' | 'link'>> = {},
  ): void {
    this.issues.push({
      check,
      severity,
      shapeId: String(s['id']) as Uuid,
      name: String(s['name'] ?? ''),
      path: this.path(s),
      message,
      ...extra,
    });
  }
}

export function isRoot(s: Rec): boolean {
  return s['id'] === ROOT_ID;
}

export function isBoard(s: Rec): boolean {
  return s['type'] === 'frame';
}

export function hasLayout(s: Rec | undefined): boolean {
  return !!s && isBoard(s) && (s['layout'] === 'flex' || s['layout'] === 'grid');
}

/** A board that clips its children (Penpot: `showContent` false). The root never clips. */
export function clips(s: Rec): boolean {
  return isBoard(s) && !isRoot(s) && s['clipContent'] !== false && !s['showContent'];
}

/** Axis-aligned bounds of the shape as drawn (from `points`, else `selrect`, else x/y/w/h). */
export function boxOf(s: Rec): Box | null {
  const pts = s['points'] as Array<{ x: number; y: number }> | undefined;
  if (Array.isArray(pts) && pts.length >= 4) {
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
  }
  const sr = s['selrect'] as Box | undefined;
  if (sr && typeof sr.x === 'number')
    return { x: sr.x, y: sr.y, width: sr.width, height: sr.height };
  if (typeof s['x'] === 'number' && typeof s['width'] === 'number')
    return {
      x: s['x'] as number,
      y: s['y'] as number,
      width: s['width'] as number,
      height: (s['height'] as number) ?? 0,
    };
  return null;
}

export function isRotated(s: Rec): boolean {
  const r = Number(s['rotation'] ?? 0);
  return Number.isFinite(r) && Math.abs(r % 360) > 0.01 && Math.abs((r % 360) - 360) > 0.01;
}

export function contains(outer: Box, inner: Box, tol = 0.5): boolean {
  return (
    outer.x <= inner.x + tol &&
    outer.y <= inner.y + tol &&
    outer.x + outer.width + tol >= inner.x + inner.width &&
    outer.y + outer.height + tol >= inner.y + inner.height
  );
}

export function intersection(a: Box, b: Box): Box | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  if (x2 <= x || y2 <= y) return null;
  return { x, y, width: x2 - x, height: y2 - y };
}

export const fmt = (n: number) => String(Math.round(n * 100) / 100);
