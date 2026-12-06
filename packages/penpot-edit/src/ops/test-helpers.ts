/**
 * Fixtures and assertions shared by the ops / find / pages unit tests (not
 * a test file itself).
 */
import { expect } from 'vitest';
import { computeShapeGeometry, groupGeometry, pathGeometry } from '@penpot-tools/penpot-geom';
import { validateChanges } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { simulate } from '../simulate.ts';
import {
  frame,
  group,
  makeFile,
  objectsOf,
  rect,
  ROOT_ID,
  seed,
  uuid,
} from '../testing/fixtures.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../types.ts';

export { frame, group, makeFile, objectsOf, rect, ROOT_ID, seed, uuid };

type Rec = Record<string, unknown>;

export function rotatedRect(
  opts: Rec & { x: number; y: number; width: number; height: number; rotation: number },
): Shape {
  const g = computeShapeGeometry(opts);
  const { rotation: _r, ...rest } = opts;
  return rect({ ...rest, ...g } as never);
}

export function circle(opts: Rec = {}): Shape {
  return {
    ...rect(opts as never),
    type: 'circle',
    r1: undefined,
    r2: undefined,
    r3: undefined,
    r4: undefined,
  } as unknown as Shape;
}

export function path(opts: Rec & { d: string }): Shape {
  const { d, ...rest } = opts;
  const g = pathGeometry(d);
  return {
    id: uuid(),
    name: 'Path',
    type: 'path',
    parentId: ROOT_ID,
    frameId: ROOT_ID,
    x: null,
    y: null,
    width: null,
    height: null,
    ...g,
    content: d,
    fills: [],
    strokes: [
      {
        strokeColor: '#000000',
        strokeOpacity: 1,
        strokeWidth: 1,
        strokeAlignment: 'center',
        strokeStyle: 'solid',
      },
    ],
    ...rest,
  } as unknown as Shape;
}

export function textContent(text: string, color = '#333333') {
  const leaf = {
    text,
    fontId: 'sourcesanspro',
    fontFamily: 'sourcesanspro',
    fontVariantId: 'regular',
    fontSize: '14',
    fontWeight: '400',
    fontStyle: 'normal',
    letterSpacing: '0',
    textDecoration: 'none',
    textTransform: 'none',
    fills: [{ fillColor: color, fillOpacity: 1 }],
  };
  const { text: _t, ...attrs } = leaf;
  return {
    type: 'root',
    verticalAlign: 'top',
    children: [
      {
        type: 'paragraph-set',
        children: [
          {
            type: 'paragraph',
            textAlign: 'left',
            textDirection: 'ltr',
            lineHeight: '1.2',
            ...attrs,
            children: [leaf],
          },
        ],
      },
    ],
  };
}

export function text(opts: Rec & { text: string; color?: string }): Shape {
  const { text: t, color, ...rest } = opts;
  const r = rect(rest as never) as unknown as Rec;
  for (const k of ['r1', 'r2', 'r3', 'r4', 'fills', 'strokes', 'proportion', 'proportionLock'])
    delete r[k];
  const x = (rest['x'] as number) ?? 0;
  const y = (rest['y'] as number) ?? 0;
  return {
    ...r,
    type: 'text',
    name: rest['name'] ?? t,
    growType: 'fixed',
    content: textContent(t, color),
    positionData: [
      {
        x,
        y: y + 17,
        width: 50,
        height: 17,
        text: t,
        fills: [{ fillColor: color ?? '#333333', fillOpacity: 1 }],
        fontFamily: 'sourcesanspro',
        fontSize: '14',
        fontWeight: '400',
        fontStyle: 'normal',
        textDecoration: 'none',
        textTransform: 'none',
      },
    ],
  } as unknown as Shape;
}

/** A group whose stored geometry is exactly what reg-objects recomputes. */
export function groupOf(children: Shape[], opts: Rec = {}): Shape {
  const g = groupGeometry(children.map((c) => ({ points: c.points as never })));
  return group({ ...opts, ...g } as never);
}

/** Equality modulo JSON nulls (Penpot treats nil and absent alike) and false flips. */
export function normalize(f: ReplicaFile): unknown {
  const c = structuredClone(f) as unknown as Record<string, any>;
  const strip = (o: Rec) => {
    for (const k of Object.keys(o)) {
      if (o[k] === null || o[k] === undefined) delete o[k];
      else if ((k === 'flipX' || k === 'flipY') && o[k] === false) delete o[k];
    }
    return o;
  };
  for (const page of Object.values(c['data'].pagesIndex) as any[]) {
    for (const s of Object.values(page.objects) as any[]) strip(s);
  }
  for (const comp of Object.values(c['data'].components ?? {}) as any[]) {
    strip(comp);
    for (const s of Object.values(comp.objects ?? {}) as any[]) strip(s);
  }
  return c;
}

/** Apply the plan, then its inverse: the file must be back to the original. Returns the edited file. */
export function roundTrip(
  file: ReplicaFile,
  plan: WritePlan,
  opts: { inverseHazards?: boolean } = {},
): ReplicaFile {
  const typeIn = (f: ReplicaFile) => (id: string) => {
    for (const p of f.data.pages) {
      const s = (f.data.pagesIndex[p]?.objects as Rec | undefined)?.[id] as Rec | undefined;
      if (s) return s['type'] as never;
    }
    return undefined;
  };
  expect(validateChanges(plan.changes, { shapeType: typeIn(file) })).toEqual({ ok: true });
  const post = structuredClone(file);
  const r = applyChanges(post, plan.changes);
  expect(r.skipped).toEqual([]);
  const v = validateChanges(plan.inverse, {
    shapeType: (id) => {
      for (const p of post.data.pages) {
        const s = (post.data.pagesIndex[p]?.objects as Rec | undefined)?.[id] as Rec | undefined;
        if (s) return s['type'] as never;
      }
      return undefined;
    },
  });
  expect(v).toEqual({ ok: true });
  // executeUndo refuses an inverse that simulate flags as losing data
  if (!opts.inverseHazards) expect(simulate(post, plan.inverse).hazards).toEqual([]);
  const back = structuredClone(post);
  applyChanges(back, plan.inverse);
  expect(normalize(back)).toEqual(normalize(file));
  return post;
}

export function ids(): () => Uuid {
  return () => uuid();
}

export function obj(file: ReplicaFile, pageId: Uuid, id: Uuid): Record<string, any> {
  return objectsOf(file, pageId)[id] as Record<string, any>;
}
