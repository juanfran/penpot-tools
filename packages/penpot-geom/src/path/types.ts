/**
 * Penpot path content as plain segments — the JSON form `update-file`
 * accepts for `content` of `path`/`bool` shapes (schema `schema:segment` in
 * `common/src/app/common/types/path/impl.cljc`). Only four commands exist:
 * every SVG command is reduced to these (H/V → line-to, Q/T/S/A → curve-to,
 * relative → absolute).
 */
export type PathSegment = MoveTo | LineTo | CurveTo | ClosePath;

export interface MoveTo {
  command: 'move-to';
  params: { x: number; y: number };
}

export interface LineTo {
  command: 'line-to';
  params: { x: number; y: number };
}

export interface CurveTo {
  command: 'curve-to';
  params: { x: number; y: number; c1x: number; c1y: number; c2x: number; c2y: number };
}

export interface ClosePath {
  command: 'close-path';
  params?: Record<string, never>;
}

/** What `content` can be on the wire: Penpot returns a string, and accepts a string or segments. */
export type PathContentInput = string | readonly PathSegment[] | null | undefined;
