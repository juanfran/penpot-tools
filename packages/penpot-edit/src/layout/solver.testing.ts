/** Inputs of the flex / grid solvers, shared by their tests. */
import type { FlexChild } from './flex.ts';
import type { ContainerProps } from './props.ts';

export const props = (o: Partial<ContainerProps> = {}): ContainerProps => ({
  kind: 'flex',
  dir: 'row',
  rowGap: 0,
  columnGap: 0,
  padding: { top: 0, right: 0, bottom: 0, left: 0 },
  justifyContent: 'stretch',
  alignItems: 'start',
  alignContent: 'stretch',
  justifyItems: 'start',
  wrap: false,
  ...o,
});
export const m0 = { top: 0, right: 0, bottom: 0, left: 0 };
export const child = (id: string, w: number, h: number, o: Partial<FlexChild> = {}): FlexChild => ({
  id,
  box: { x: 0, y: 0, width: w, height: h },
  hFill: false,
  vFill: false,
  margin: m0,
  ...o,
});
