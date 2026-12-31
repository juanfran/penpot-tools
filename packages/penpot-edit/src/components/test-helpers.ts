/** Fixtures the swap and switch tests share. */
import type { Uuid } from '../types.ts';

type Rec = Record<string, any>;

/** One solid 2 px stroke, centred. */
export const strokes = (c: string) => [
  {
    strokeColor: c,
    strokeOpacity: 1,
    strokeWidth: 2,
    strokeStyle: 'solid',
    strokeAlignment: 'center',
  },
];

/** The children of layer `id`, in list order. */
export const kids = (o: Rec, id: Uuid): Rec[] => (o[id]['shapes'] as Uuid[]).map((k) => o[k]);
