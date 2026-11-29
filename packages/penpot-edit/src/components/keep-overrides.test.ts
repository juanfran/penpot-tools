/**
 * Overrides carried across a swap (keepTouched) and a variant switch:
 * Penpot `generate-keep-touched` with `update-attrs-on-switch` (attrs and
 * their tokens) and `keep-swapped-item` / `drop-swapped-item` (swapped
 * nested copies). What is kept is noted in the diff, what is not warned.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { simulate } from '../simulate.ts';
import { frame, makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import type { ReplicaFile, Shape, Uuid, WritePlan } from '../types.ts';
import {
  planCombineAsVariants,
  planCreateComponent,
  planInstantiate,
  planOverride,
  planSwap,
  planSwitchVariant,
} from './index.ts';

type Rec = Record<string, any>;

const BLACK = [
  {
    strokeColor: '#000000',
    strokeOpacity: 1,
    strokeWidth: 2,
    strokeStyle: 'solid',
    strokeAlignment: 'center',
  },
];
const stroke = (c: string) => [{ ...BLACK[0], strokeColor: c }];

function text(o: Rec): Shape {
  const t: Rec = {
    ...rect(o),
    type: 'text',
    growType: 'fixed',
    content: {
      type: 'root',
      children: [
        {
          type: 'paragraph-set',
          children: [
            {
              type: 'paragraph',
              children: [
                {
                  text: o['text'] ?? 'Go',
                  fontId: 'sourcesanspro',
                  fontFamily: 'sourcesanspro',
                  fontVariantId: 'regular',
                  fontSize: '14',
                  fontWeight: '400',
                  fontStyle: 'normal',
                  fills: [{ fillColor: '#000000', fillOpacity: 1 }],
                },
              ],
            },
          ],
        },
      ],
    },
  };
  for (const k of ['r1', 'r2', 'r3', 'r4', 'proportion', 'proportionLock', 'text']) delete t[k];
  return t as unknown as Shape;
}

/** Apply a plan, then its inverse; the file must be back where it was. */
function apply(file: ReplicaFile, plan: WritePlan): ReplicaFile {
  const sim = simulate(file, plan.changes);
  expect(sim.hazards).toEqual([]);
  expect(sim.structure).toEqual([]);
  expect(sim.report.skipped).toEqual([]);
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  const back = structuredClone(post);
  applyChanges(back, plan.inverse);
  expect(compareReplicas(back, file)).toEqual([]);
  return post;
}

const leafText = (s: Rec) => s['content'].children[0].children[0].children[0].text;

/** An icon component: a 24×24 board with one stroked "Glyph". */
function icon(name: string, x: number, glyph: Rec = {}) {
  const f = frame({ name, x, y: 0, width: 24, height: 24, fills: [] });
  const g = rect({
    name: 'Glyph',
    x: x + 2,
    y: 2,
    width: 20,
    height: 20,
    parentId: f.id,
    frameId: f.id,
    fills: [],
    strokes: BLACK,
    ...glyph,
  });
  return [f, g];
}

function makeComponent(file: ReplicaFile, pageId: Uuid, id: Uuid) {
  const p = planCreateComponent(file, { pageId, shapeIds: [id] });
  return { file: apply(file, p), componentId: p.componentId };
}

describe('swap keeping overrides (a nested icon in a card)', () => {
  /** Icon / Wind, Icon / Thermometer (+ a red one), and a Stat card holding a Wind copy. */
  function statKit() {
    let file: ReplicaFile = makeFile();
    const pageId = (file as Rec)['pageId'] as Uuid;
    const wind = icon('Icon / Wind', 500);
    const thermo = icon('Icon / Thermometer', 600);
    const red = icon('Icon / Red', 700, { strokes: stroke('#FF0000') });
    const stat = frame({ name: 'Stat', x: 0, y: 0, width: 200, height: 80 });
    const value = text({ name: 'Value', x: 40, y: 8, width: 100, height: 20, parentId: stat.id });
    (value as Rec)['frameId'] = stat.id;
    seed(file, pageId, [...wind, ...thermo, ...red, stat, value]);
    const ids: Record<string, Uuid> = {};
    for (const [k, s] of [
      ['wind', wind[0]!],
      ['thermo', thermo[0]!],
      ['red', red[0]!],
    ] as const) {
      const c = makeComponent(file, pageId, s.id);
      file = c.file;
      ids[k] = c.componentId;
    }
    const nested = planInstantiate(file, null, ids['wind']!, {
      pageId,
      parentId: stat.id,
      x: 8,
      y: 8,
    });
    file = apply(file, nested);
    ids['mainIcon'] = nested.copyId;
    const s = makeComponent(file, pageId, stat.id);
    file = s.file;
    ids['stat'] = s.componentId;
    const copy = planInstantiate(file, null, ids['stat']!, { pageId, x: 0, y: 400 });
    file = apply(file, copy);
    ids['copy'] = copy.copyId;
    const o = objectsOf(file, pageId);
    ids['icon'] = (o[copy.copyId]!['shapes'] as Uuid[]).find(
      (id) => o[id]!['componentId'] === ids['wind'],
    )!;
    ids['glyph'] = (o[ids['icon']]!['shapes'] as Uuid[])[0]!;
    return { file, pageId, ids };
  }

  it('keeps a stroke override and its token on the matching layer; the diff says so', () => {
    const k = statKit();
    let file = apply(
      k.file,
      planOverride(k.file, k.ids['glyph']!, {
        strokes: stroke('#3366FF'),
        appliedTokens: { strokeColor: 'color.accent' },
      }),
    );
    const plan = planSwap(file, [], k.ids['icon']!, k.ids['thermo']!, { keepTouched: true });
    file = apply(file, plan);
    const o = objectsOf(file, k.pageId);
    const head = o[k.ids['icon']!]!;
    expect(head).toMatchObject({ name: 'Icon / Thermometer', componentId: k.ids['thermo'] });
    expect(head['touched']).toContain(`swap-slot-${k.ids['mainIcon']}`);
    const glyph = o[(head['shapes'] as Uuid[])[0]!]!;
    expect(glyph['strokes']).toEqual(stroke('#3366FF'));
    expect(glyph['appliedTokens']).toEqual({ strokeColor: 'color.accent' });
    expect(glyph['touched']).toContain('stroke-group');
    expect(plan.warnings.filter((w) => /not kept/.test(w))).toEqual([]);
    const d = plan.diff.find((x) => x.id === k.ids['icon'])!;
    expect(d.attrs).toContain('kept overrides: "Glyph" (strokes, token strokeColor)');
  });

  it('a token whose value already matches is carried too (group touched)', () => {
    const k = statKit();
    let file = apply(
      k.file,
      planOverride(k.file, k.ids['glyph']!, { appliedTokens: { strokeColor: 'color.ink' } }),
    );
    const plan = planSwap(file, [], k.ids['icon']!, k.ids['thermo']!, { keepTouched: true });
    file = apply(file, plan);
    const o = objectsOf(file, k.pageId);
    const glyph = o[(o[k.ids['icon']!]!['shapes'] as Uuid[])[0]!]!;
    expect(glyph['appliedTokens']).toEqual({ strokeColor: 'color.ink' });
    expect(glyph['touched']).toContain('stroke-group');
  });

  it('warns about what it could not keep: the components differ there', () => {
    const k = statKit();
    const file = apply(
      k.file,
      planOverride(k.file, k.ids['glyph']!, {
        strokes: stroke('#3366FF'),
        appliedTokens: { strokeColor: 'color.accent' },
      }),
    );
    const plan = planSwap(file, [], k.ids['icon']!, k.ids['red']!, { keepTouched: true });
    const post = apply(file, plan);
    const o = objectsOf(post, k.pageId);
    const glyph = o[(o[k.ids['icon']!]!['shapes'] as Uuid[])[0]!]!;
    expect(glyph['strokes']).toEqual(stroke('#FF0000'));
    expect(plan.warnings).toContainEqual(
      expect.stringMatching(
        /overrides on "Glyph" in "Stat \/ Icon \/ Wind" not kept in "Icon \/ Red": strokes \(the two components differ in it\)/,
      ),
    );
  });

  it('a plain swap (no keepTouched) still drops them, as the editor swap panel', () => {
    const k = statKit();
    const file = apply(
      k.file,
      planOverride(k.file, k.ids['glyph']!, { strokes: stroke('#3366FF') }),
    );
    const post = apply(file, planSwap(file, [], k.ids['icon']!, k.ids['thermo']!));
    const o = objectsOf(post, k.pageId);
    expect(o[(o[k.ids['icon']!]!['shapes'] as Uuid[])[0]!]!['strokes']).toEqual(BLACK);
  });
});

describe('variant switch keeps swapped nested copies', () => {
  /**
   * Button / Primary and Button / Ghost, each a Bg, a Label and a nested
   * Icon / Arrow copy (Ghost's at another place); Icon / Share to swap in.
   * `ghostIconName` renames Ghost's nested icon (no name counterpart then);
   * `null` gives Ghost no icon at all.
   */
  function buttonKit(ghostIconName?: string | null) {
    let file: ReplicaFile = makeFile();
    const pageId = (file as Rec)['pageId'] as Uuid;
    const arrow = icon('Icon / Arrow', 500);
    const share = icon('Icon / Share', 600, { fills: [{ fillColor: '#00AA00', fillOpacity: 1 }] });
    const mk = (name: string, y: number, color: string) => {
      const b = frame({ name, x: 0, y, width: 160, height: 40 });
      const bg = rect({
        name: 'Bg',
        x: 0,
        y,
        width: 160,
        height: 40,
        parentId: b.id,
        frameId: b.id,
        fills: [{ fillColor: color, fillOpacity: 1 }],
      });
      const lb = text({ name: 'Label', x: 40, y: y + 10, width: 80, height: 20, parentId: b.id });
      (lb as Rec)['frameId'] = b.id;
      return [b, bg, lb];
    };
    const primary = mk('Button / Primary', 0, '#0000FF');
    const ghost = mk('Button / Ghost', 100, '#EEEEEE');
    seed(file, pageId, [...arrow, ...share, ...primary, ...ghost]);
    const ids: Record<string, Uuid> = {};
    let c = makeComponent(file, pageId, arrow[0]!.id);
    file = c.file;
    ids['arrow'] = c.componentId;
    c = makeComponent(file, pageId, share[0]!.id);
    file = c.file;
    ids['share'] = c.componentId;
    for (const [key, main, x] of [
      ['primary', primary[0]!, 8],
      ['ghost', ghost[0]!, 128],
    ] as const) {
      if (key === 'ghost' && ghostIconName === null) {
        const m = makeComponent(file, pageId, main.id);
        file = m.file;
        ids[key] = m.componentId;
        ids[`${key}Main`] = main.id;
        continue;
      }
      const n = planInstantiate(file, null, ids['arrow']!, {
        pageId,
        parentId: main.id,
        x,
        y: main.y as number,
      });
      file = apply(file, n);
      ids[`${key}Icon`] = n.copyId;
      if (key === 'ghost' && ghostIconName)
        objectsOf(file, pageId)[n.copyId]!['name'] = ghostIconName;
      const m = makeComponent(file, pageId, main.id);
      file = m.file;
      ids[key] = m.componentId;
      ids[`${key}Main`] = main.id;
    }
    file = apply(
      file,
      planCombineAsVariants(file, { pageId, mainIds: [ids['primaryMain']!, ids['ghostMain']!] }),
    );
    const copy = planInstantiate(file, null, ids['primary']!, { pageId, x: 0, y: 600 });
    file = apply(file, copy);
    ids['copy'] = copy.copyId;
    const o = objectsOf(file, pageId);
    const kids = (o[copy.copyId]!['shapes'] as Uuid[]).map((id) => o[id]!);
    ids['label'] = kids.find((s) => s['name'] === 'Label')!['id'] as Uuid;
    ids['icon'] = kids.find((s) => s['componentId'] === ids['arrow'])!['id'] as Uuid;
    // swap the icon for Share and override the label: the agent's design
    file = apply(file, planSwap(file, [], ids['icon']!, ids['share']!));
    file = apply(file, planOverride(file, ids['label']!, { text: 'Share' }));
    return { file, pageId, ids };
  }

  it('the swapped icon takes the place of the new variant’s icon; text kept', () => {
    const k = buttonKit();
    const plan = planSwitchVariant(k.file, [], k.ids['copy']!, {
      property: 'Property 1',
      value: 'Ghost',
    });
    expect(plan.componentId).toBe(k.ids['ghost']);
    const post = apply(k.file, plan);
    const o = objectsOf(post, k.pageId);
    const root = o[k.ids['copy']!]!;
    expect(root['componentId']).toBe(k.ids['ghost']);
    const kids = (root['shapes'] as Uuid[]).map((id) => o[id]!);
    expect(kids.map((s) => s['name'])).toEqual(['Bg', 'Label', 'Icon / Share']);
    const ic = kids[2]!;
    // the very same swapped copy, moved where Ghost has its icon (x 128 in the main)
    expect(ic['id']).toBe(k.ids['icon']);
    expect(ic['componentId']).toBe(k.ids['share']);
    expect(ic['parentId']).toBe(k.ids['copy']);
    expect(ic['touched']).toEqual([`swap-slot-${k.ids['ghostIcon']}`]);
    expect((ic['selrect'] as Rec)['x'] - (root['selrect'] as Rec)['x']).toBe(128);
    const glyph = o[(ic['shapes'] as Uuid[])[0]!]!;
    expect(glyph['fills']).toEqual([{ fillColor: '#00AA00', fillOpacity: 1 }]);
    expect((glyph['selrect'] as Rec)['x'] - (root['selrect'] as Rec)['x']).toBe(130);
    // Ghost's own Arrow copy is gone (one icon only)
    expect(Object.values(o).filter((s) => s['parentId'] === k.ids['copy']).length).toBe(3);
    expect(leafText(kids[1]!)).toBe('Share');
    expect(plan.warnings.filter((w) => /not kept/.test(w))).toEqual([]);
    const d = plan.diff.find((x) => x.id === k.ids['copy'])!;
    expect(d.attrs).toContain('kept overrides: "Label" (text); "Icon / Share" (swapped copy)');
    // fill override on Bg: the variants differ in it, so it is not kept, and said
    const k2 = buttonKit();
    const bg = (objectsOf(k2.file, k2.pageId)[k2.ids['copy']!]!['shapes'] as Uuid[])[0]!;
    const f2 = apply(
      k2.file,
      planOverride(k2.file, bg, { fills: [{ fillColor: '#FF00FF', fillOpacity: 1 }] }),
    );
    const sw2 = planSwitchVariant(f2, [], k2.ids['copy']!, {
      property: 'Property 1',
      value: 'Ghost',
    });
    expect(sw2.warnings).toContainEqual(
      expect.stringMatching(
        /overrides on "Bg" in "Button" not kept in "Button \[Property 1=Ghost\]": fills/,
      ),
    );
  });

  it('switching back: the swap follows again (slot points to the Primary main’s icon)', () => {
    const k = buttonKit();
    let file = apply(
      k.file,
      planSwitchVariant(k.file, [], k.ids['copy']!, { property: 'Property 1', value: 'Ghost' }),
    );
    file = apply(
      file,
      planSwitchVariant(file, [], k.ids['copy']!, { property: 'Property 1', value: 'Primary' }),
    );
    const o = objectsOf(file, k.pageId);
    const ic = o[k.ids['icon']!]!;
    expect(ic).toMatchObject({ componentId: k.ids['share'], parentId: k.ids['copy'] });
    expect(ic['touched']).toEqual([`swap-slot-${k.ids['primaryIcon']}`]);
    expect((ic['selrect'] as Rec)['x'] - (o[k.ids['copy']!]!['selrect'] as Rec)['x']).toBe(8);
  });

  it('a renamed slot: the swapped copy goes to the nested copy in the same place', () => {
    const k = buttonKit('Glyph slot');
    const plan = planSwitchVariant(k.file, [], k.ids['copy']!, {
      property: 'Property 1',
      value: 'Ghost',
    });
    const post = apply(k.file, plan);
    const o = objectsOf(post, k.pageId);
    const ic = o[k.ids['icon']!]!;
    expect(ic).toMatchObject({ componentId: k.ids['share'], parentId: k.ids['copy'] });
    expect(ic['touched']).toEqual([`swap-slot-${k.ids['ghostIcon']}`]);
    expect((ic['selrect'] as Rec)['x'] - (o[k.ids['copy']!]!['selrect'] as Rec)['x']).toBe(128);
    expect(plan.warnings.filter((w) => /not kept/.test(w))).toEqual([]);
  });

  it('no counterpart in the new variant: the swapped copy is removed and a warning says so', () => {
    const k = buttonKit(null);
    const plan = planSwitchVariant(k.file, [], k.ids['copy']!, {
      property: 'Property 1',
      value: 'Ghost',
    });
    const post = apply(k.file, plan);
    const o = objectsOf(post, k.pageId);
    expect(o[k.ids['icon']!]).toBeUndefined();
    const kids = (o[k.ids['copy']!]!['shapes'] as Uuid[]).map((id) => o[id]!);
    expect(kids.map((s) => s['name'])).toEqual(['Bg', 'Label']);
    expect(plan.warnings).toContainEqual(
      expect.stringMatching(/swapped copy "Icon \/ Share" not kept: .*it was removed/),
    );
  });
});
