import type { GeomMatrix, GeomPoint, GeomRect } from '@penpot-tools/converter/types';

/** 2D affine matrix, CSS/SVG convention: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Matrix = GeomMatrix;
export type Point = GeomPoint;
export type Rect = GeomRect;

/** Penpot `selrect`: a rect with its corners duplicated as x1/y1/x2/y2. */
export interface Selrect extends GeomRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Penpot `points`: the four corners of the selrect after `transform`, in order tl, tr, br, bl of the untransformed selrect. */
export type Points = [Point, Point, Point, Point];
