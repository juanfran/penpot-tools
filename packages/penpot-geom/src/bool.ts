/** Boolean shapes (`type: 'bool'`): what Penpot stores and how to send one is in the README, "Paths and bools". */
export const BOOL_TYPES = ['union', 'difference', 'intersection', 'exclude'] as const;
export type BoolType = (typeof BOOL_TYPES)[number];
