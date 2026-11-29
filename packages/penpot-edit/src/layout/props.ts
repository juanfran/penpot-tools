/**
 * Layout attributes as stored on shapes (Penpot JSON form, camelCase keys,
 * keyword values as strings), read the way the Penpot editor feeds them to
 * its WASM layout (frontend `render_wasm/api.cljs` `set-flex-layout`,
 * `set-grid-layout-data`, `set-layout-data`; defaults from
 * `common/render_wasm/serializers.cljs`):
 *
 * - paddings and margins are read side by side (`p1..p4`, `m1..m4`), the
 *   `simple`/`multiple` type is not consulted;
 * - nil `justify-content` / `align-content` are `stretch`, nil
 *   `align-items` / `justify-items` are `start`, nil sizing is `fix`,
 *   nil wrap is `nowrap`;
 * - min/max only exist when stored (`layoutItemMinW`… may be absent).
 */
import type { ShapeRecord } from '../apply/util.ts';

export type Sizing = 'fix' | 'fill' | 'auto';
export type FlexDir = 'row' | 'row-reverse' | 'column' | 'column-reverse';
export type Justify =
  | 'start'
  | 'center'
  | 'end'
  | 'space-between'
  | 'space-around'
  | 'space-evenly'
  | 'stretch';
export type AlignItems = 'start' | 'center' | 'end' | 'stretch';
export type AlignContent = Justify;
export type AlignSelf = 'auto' | 'start' | 'center' | 'end' | 'stretch';

export interface Sides {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ContainerProps {
  kind: 'flex' | 'grid';
  dir: FlexDir;
  rowGap: number;
  columnGap: number;
  padding: Sides;
  justifyContent: Justify;
  alignItems: AlignItems;
  alignContent: AlignContent;
  justifyItems: AlignItems;
  wrap: boolean;
}

export interface ItemProps {
  hSizing: Sizing;
  vSizing: Sizing;
  minW?: number;
  maxW?: number;
  minH?: number;
  maxH?: number;
  margin: Sides;
  alignSelf?: AlignSelf;
  absolute: boolean;
  hidden: boolean;
  zIndex: number;
}

type Rec = Record<string, unknown>;

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const optNum = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

export function layoutKind(s: ShapeRecord | undefined): 'flex' | 'grid' | undefined {
  if (!s || s.type !== 'frame') return undefined;
  const l = s['layout'];
  return l === 'flex' || l === 'grid' ? l : undefined;
}

export function containerProps(s: ShapeRecord): ContainerProps {
  const gap = (s['layoutGap'] as Rec | undefined) ?? {};
  const pad = (s['layoutPadding'] as Rec | undefined) ?? {};
  const kind = layoutKind(s) ?? 'flex';
  return {
    kind,
    dir: (str(s['layoutFlexDir']) as FlexDir | undefined) ?? 'row',
    rowGap: num(gap['rowGap']),
    columnGap: num(gap['columnGap']),
    padding: {
      top: num(pad['p1']),
      right: num(pad['p2']),
      bottom: num(pad['p3']),
      left: num(pad['p4']),
    },
    justifyContent: (str(s['layoutJustifyContent']) as Justify | undefined) ?? 'stretch',
    alignItems: (str(s['layoutAlignItems']) as AlignItems | undefined) ?? 'start',
    alignContent: (str(s['layoutAlignContent']) as AlignContent | undefined) ?? 'stretch',
    justifyItems: (str(s['layoutJustifyItems']) as AlignItems | undefined) ?? 'start',
    wrap: s['layoutWrapType'] === 'wrap',
  };
}

export function itemProps(s: ShapeRecord): ItemProps {
  const m = (s['layoutItemMargin'] as Rec | undefined) ?? {};
  const sizing = (v: unknown): Sizing => (v === 'fill' || v === 'auto' ? v : 'fix');
  const p: ItemProps = {
    hSizing: sizing(s['layoutItemHSizing']),
    vSizing: sizing(s['layoutItemVSizing']),
    // a `simple` margin is m1 vertical + m2 horizontal (Penpot `child-margins`)
    margin:
      s['layoutItemMarginType'] === 'multiple'
        ? { top: num(m['m1']), right: num(m['m2']), bottom: num(m['m3']), left: num(m['m4']) }
        : { top: num(m['m1']), right: num(m['m2']), bottom: num(m['m1']), left: num(m['m2']) },
    absolute: s['layoutItemAbsolute'] === true,
    hidden: s['hidden'] === true,
    zIndex: num(s['layoutItemZIndex']),
  };
  const minW = optNum(s['layoutItemMinW']);
  const maxW = optNum(s['layoutItemMaxW']);
  const minH = optNum(s['layoutItemMinH']);
  const maxH = optNum(s['layoutItemMaxH']);
  if (minW !== undefined) p.minW = minW;
  if (maxW !== undefined) p.maxW = maxW;
  if (minH !== undefined) p.minH = minH;
  if (maxH !== undefined) p.maxH = maxH;
  const as = str(s['layoutItemAlignSelf']);
  if (as === 'auto' || as === 'start' || as === 'center' || as === 'end' || as === 'stretch')
    p.alignSelf = as;
  return p;
}

/** Attributes a container reads to lay its children out. */
export const CONTAINER_ATTRS: ReadonlySet<string> = new Set([
  'layout',
  'layoutFlexDir',
  'layoutGap',
  'layoutGapType',
  'layoutPadding',
  'layoutPaddingType',
  'layoutJustifyContent',
  'layoutAlignItems',
  'layoutAlignContent',
  'layoutJustifyItems',
  'layoutWrapType',
  'layoutGridDir',
  'layoutGridRows',
  'layoutGridColumns',
  'layoutGridCells',
  'shapes',
]);

/** Attributes of a child that its layout parent reads. */
export const ITEM_ATTRS: ReadonlySet<string> = new Set([
  'layoutItemHSizing',
  'layoutItemVSizing',
  'layoutItemMinW',
  'layoutItemMaxW',
  'layoutItemMinH',
  'layoutItemMaxH',
  'layoutItemMargin',
  'layoutItemMarginType',
  'layoutItemAlignSelf',
  'layoutItemAbsolute',
  'hidden',
]);

/** Geometry attributes: a change to any of them may move or resize a shape. */
export const GEOMETRY_ATTRS: ReadonlySet<string> = new Set([
  'x',
  'y',
  'width',
  'height',
  'selrect',
  'points',
  'transform',
  'transformInverse',
  'rotation',
  'flipX',
  'flipY',
  'content',
]);
