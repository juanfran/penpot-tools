import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import { frame, group, makeFile, objectsOf, rect, seed, uuid } from '../testing/index.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import { planApplyToken, planPropagateTokens, planUnapplyToken } from './apply.ts';
import { PlanError } from './plan.ts';
import { textShape, withTokens } from './testing.ts';

type Rec = Record<string, any>;

function setup() {
  const file = makeFile();
  const p = file.pageId;
  const board = frame({ name: 'Board', x: 0, y: 0, width: 400, height: 300 });
  const flex = frame({
    name: 'Flex',
    x: 500,
    y: 0,
    width: 200,
    height: 200,
    layout: 'flex',
    layoutFlexDir: 'column',
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutPadding: { p1: 1, p2: 2, p3: 3, p4: 4 },
  });
  const box = rect({
    name: 'Box',
    x: 10,
    y: 10,
    width: 100,
    height: 50,
    parentId: board.id,
    frameId: board.id,
    appliedTokens: { strokeColor: 'old.token' },
  });
  const child = rect({
    name: 'Child',
    x: 510,
    y: 10,
    width: 20,
    height: 20,
    parentId: flex.id,
    frameId: flex.id,
  });
  const text = textShape({
    name: 'Label',
    x: 20,
    y: 100,
    width: 80,
    height: 18,
    parentId: board.id,
    frameId: board.id,
    leaf: { typographyRefId: uuid(), typographyRefFile: file.id },
  });
  seed(file, p, [board, flex, box, child, text]);
  withTokens(
    file,
    {
      core: {
        'color.primary': ['color', '#3366FF'],
        'color.soft': ['color', 'rgba({color.primary}, 0.5)'],
        'radius.md': ['border-radius', '8'],
        'size.w': ['sizing', '{space.base} * 30'],
        'space.base': ['spacing', '4'],
        'space.gap': ['spacing', '{space.base} * 3'],
        'op.half': ['opacity', '50%'],
        'rot.q': ['rotation', '90'],
        'stroke.thin': ['stroke-width', '2'],
        'font.size': ['font-size', '20'],
        'font.family': ['font-family', ['Inter']],
        'font.weight': ['font-weight', 'bold'],
        'font.ls': ['letter-spacing', '0.5'],
        'text.case': ['text-case', 'uppercase'],
        'text.deco': ['text-decoration', 'underline'],
        'type.body': [
          'typography',
          { fontFamily: '{font.family}', fontSize: '16', fontWeight: '600', lineHeight: '150%' },
        ],
        'shadow.md': [
          'shadow',
          [{ offsetX: '0', offsetY: '4', blur: '8', spread: '0', color: 'rgba(0,0,0,0.25)' }],
        ],
        'dim.x': ['dimensions', '40'],
        broken: ['color', '{missing}'],
      },
      off: { 'only.off': ['color', '#00ff00'] },
    },
    { activeSets: ['core'] },
  );
  return { file, p, board, flex, box, child, text };
}

const objs = (f: ReplicaFile, p: Uuid) => objectsOf(f, p) as Record<string, Rec>;

function post(file: ReplicaFile, changes: unknown[]) {
  const f = structuredClone(file);
  applyChanges(f, changes as never);
  return f;
}

describe('planApplyToken: token type → shape attributes', () => {
  it('color → fills[0] on shapes, keeps the other applied tokens', () => {
    const { file, p, box } = setup();
    const plan = planApplyToken(file, { pageId: p, shapeIds: [box.id], token: 'color.soft' });
    const s = objs(post(file, plan.changes), p)[box.id]!;
    expect(s['fills'][0]).toEqual({ fillColor: '#3366ff', fillOpacity: 0.5 });
    expect(s['appliedTokens']).toEqual({ strokeColor: 'old.token', fill: 'color.soft' });
  });

  it('color → strokeColor creates a stroke like Penpot (inner, solid, width 1)', () => {
    const { file, p, box } = setup();
    const plan = planApplyToken(file, {
      pageId: p,
      shapeIds: [box.id],
      token: 'color.primary',
      attributes: ['strokeColor'],
    });
    const s = objs(post(file, plan.changes), p)[box.id]!;
    expect(s['strokes']).toEqual([
      {
        strokeWidth: 1,
        strokeStyle: 'solid',
        strokeAlignment: 'inner',
        strokeColor: '#3366ff',
        strokeOpacity: 1,
      },
    ]);
    expect(s['appliedTokens'].strokeColor).toBe('color.primary');
  });

  it('border-radius → r1..r4, or one corner', () => {
    const { file, p, box } = setup();
    const all = objs(
      post(
        file,
        planApplyToken(file, { pageId: p, shapeIds: [box.id], token: 'radius.md' }).changes,
      ),
      p,
    )[box.id]!;
    expect([all['r1'], all['r2'], all['r3'], all['r4']]).toEqual([8, 8, 8, 8]);
    expect(Object.keys(all['appliedTokens'])).toEqual(['strokeColor', 'r1', 'r2', 'r3', 'r4']);
    const one = objs(
      post(
        file,
        planApplyToken(file, {
          pageId: p,
          shapeIds: [box.id],
          token: 'radius.md',
          attributes: ['r1'],
        }).changes,
      ),
      p,
    )[box.id]!;
    expect([one['r1'], one['r2']]).toEqual([8, 0]);
  });

  it('sizing → width/height with full geometry', () => {
    const { file, p, box } = setup();
    const plan = planApplyToken(file, {
      pageId: p,
      shapeIds: [box.id],
      token: 'size.w',
      attributes: ['width'],
    });
    const s = objs(post(file, plan.changes), p)[box.id]!;
    expect(s['width']).toBe(120);
    expect(s['selrect'].width).toBe(120);
    expect(s['points'][1]).toEqual({ x: 130, y: 10 });
    expect(s['height']).toBe(50);
    expect(s['appliedTokens'].width).toBe('size.w');
  });

  it('spacing → gaps on a layout board, margins on its children (Penpot default)', () => {
    const { file, p, flex, child, box } = setup();
    const plan = planApplyToken(file, {
      pageId: p,
      shapeIds: [flex.id, child.id, box.id],
      token: 'space.gap',
    });
    const o = objs(post(file, plan.changes), p);
    expect(o[flex.id]!['layoutGap']).toEqual({ rowGap: 12, columnGap: 12 });
    expect(o[flex.id]!['appliedTokens']).toEqual({ rowGap: 'space.gap', columnGap: 'space.gap' });
    expect(o[child.id]!['layoutItemMargin']).toEqual({ m1: 12, m2: 12, m3: 12, m4: 12 });
    // a plain rect takes neither
    expect(o[box.id]!['appliedTokens']).toEqual({ strokeColor: 'old.token' });
    expect(plan.warnings.join('\n')).toMatch(/"Box" \(rect\) takes none of rowGap, columnGap/);
  });

  it('spacing → padding merges with the other sides', () => {
    const { file, p, flex } = setup();
    const plan = planApplyToken(file, {
      pageId: p,
      shapeIds: [flex.id],
      token: 'space.base',
      attributes: ['p1', 'p3'],
    });
    expect(objs(post(file, plan.changes), p)[flex.id]!['layoutPadding']).toEqual({
      p1: 4,
      p2: 2,
      p3: 4,
      p4: 4,
    });
  });

  it('opacity, rotation, stroke width, shadow, dimensions on x', () => {
    const { file, p, box } = setup();
    const plan = planApplyToken(file, [
      { pageId: p, shapeIds: [box.id], token: 'op.half' },
      { pageId: p, shapeIds: [box.id], token: 'stroke.thin' },
      { pageId: p, shapeIds: [box.id], token: 'shadow.md' },
      { pageId: p, shapeIds: [box.id], token: 'dim.x', attributes: ['x'] },
      { pageId: p, shapeIds: [box.id], token: 'rot.q' },
    ]);
    const s = objs(post(file, plan.changes), p)[box.id]!;
    expect(s['opacity']).toBe(0.5);
    expect(s['strokes'][0]).toMatchObject({
      strokeWidth: 2,
      strokeWidthTop: 2,
      strokeWidthRight: 2,
      strokeWidthBottom: 2,
      strokeWidthLeft: 2,
    });
    expect(s['shadow']).toHaveLength(1);
    expect(s['shadow'][0]).toMatchObject({
      style: 'drop-shadow',
      offsetX: 0,
      offsetY: 4,
      blur: 8,
      spread: 0,
      hidden: false,
      color: { color: '#000000', opacity: 0.25 },
    });
    expect(s['rotation']).toBe(90);
    // x is relative to the parent board (at 0,0): moved to 40 before rotating
    expect(Math.round(s['selrect'].x)).toBe(40);
    expect(s['appliedTokens']).toMatchObject({
      opacity: 'op.half',
      strokeWidthTop: 'stroke.thin',
      strokeWidthLeft: 'stroke.thin',
      shadow: 'shadow.md',
      x: 'dim.x',
      rotation: 'rot.q',
      strokeColor: 'old.token',
    });
  });

  it('stroke-width on a side-only border (CSS border-bottom) keeps the other sides bare', () => {
    const { file, p, box } = setup();
    const f = structuredClone(file);
    const shape = objs(f, p)[box.id]!;
    // as the import stores `border-bottom: 1px solid`
    shape['strokes'] = [
      {
        strokeColor: '#d5e3dd',
        strokeOpacity: 1,
        strokeStyle: 'solid',
        strokeAlignment: 'inner',
        strokeWidth: 0,
        strokeWidthTop: 0,
        strokeWidthRight: 0,
        strokeWidthBottom: 1,
        strokeWidthLeft: 0,
      },
    ];
    shape['appliedTokens'] = { strokeWidthTop: 'stroke.thin' };
    for (const attributes of [undefined, ['strokeWidth']]) {
      const plan = planApplyToken(f, {
        pageId: p,
        shapeIds: [box.id],
        token: 'stroke.thin',
        ...(attributes ? { attributes } : {}),
      });
      const s = objs(post(f, plan.changes), p)[box.id]!;
      expect(s['strokes'][0]).toMatchObject({
        strokeWidthTop: 0,
        strokeWidthRight: 0,
        strokeWidthBottom: 2,
        strokeWidthLeft: 0,
      });
      // a width token on an undrawn side would draw it: dropped
      expect(s['appliedTokens']).toEqual({ strokeWidthBottom: 'stroke.thin' });
      expect(plan.warnings.join('\n')).toMatch(
        /stroke is on the bottom side only; "stroke.thin" applied to strokeWidthBottom/,
      );
    }
    // the sides by name are deliberate
    const all = planApplyToken(f, {
      pageId: p,
      shapeIds: [box.id],
      token: 'stroke.thin',
      attributes: ['strokeWidthTop', 'strokeWidthRight', 'strokeWidthBottom', 'strokeWidthLeft'],
    });
    expect(objs(post(f, all.changes), p)[box.id]!['strokes'][0]).toMatchObject({
      strokeWidthTop: 2,
      strokeWidthLeft: 2,
    });
  });

  it('font-size → text content leaves; drops the typography ref and the stale position data', () => {
    const { file, p, text } = setup();
    const plan = planApplyToken(file, { pageId: p, shapeIds: [text.id], token: 'font.size' });
    const s = objs(post(file, plan.changes), p)[text.id]!;
    const para = s['content'].children[0].children[0];
    expect(para['fontSize']).toBe('20');
    expect(para.children[0]['fontSize']).toBe('20');
    expect(para.children[0]['typographyRefId']).toBeUndefined();
    expect(s['positionData']).toBeUndefined();
    expect(plan.textsToMeasure).toEqual([{ pageId: p, id: text.id }]);
    expect(s['appliedTokens']).toEqual({ fontSize: 'font.size' });
  });

  it('font-family / font-weight → Penpot font ids from the catalog', () => {
    const { file, p, text } = setup();
    const plan = planApplyToken(file, [
      { pageId: p, shapeIds: [text.id], token: 'font.family' },
      { pageId: p, shapeIds: [text.id], token: 'font.weight' },
    ]);
    const leaf = objs(post(file, plan.changes), p)[text.id]!['content'].children[0].children[0]
      .children[0];
    expect(leaf).toMatchObject({
      fontId: 'gfont-inter',
      fontFamily: 'Inter',
      fontVariantId: '700',
      fontWeight: '700',
      fontStyle: 'normal',
    });
  });

  it('letter spacing, text case, decoration (strike-through → line-through)', () => {
    const { file, p, text } = setup();
    const plan = planApplyToken(file, [
      { pageId: p, shapeIds: [text.id], token: 'font.ls' },
      { pageId: p, shapeIds: [text.id], token: 'text.case' },
      { pageId: p, shapeIds: [text.id], token: 'text.deco' },
    ]);
    const leaf = objs(post(file, plan.changes), p)[text.id]!['content'].children[0].children[0]
      .children[0];
    expect(leaf).toMatchObject({
      letterSpacing: '0.5',
      textTransform: 'uppercase',
      textDecoration: 'underline',
    });
  });

  it('typography → every sub-value, and it replaces the atomic typography tokens', () => {
    const { file, p, text } = setup();
    const plan = planApplyToken(file, [
      { pageId: p, shapeIds: [text.id], token: 'font.size' },
      { pageId: p, shapeIds: [text.id], token: 'color.primary' },
      { pageId: p, shapeIds: [text.id], token: 'type.body' },
    ]);
    const s = objs(post(file, plan.changes), p)[text.id]!;
    const leaf = s['content'].children[0].children[0].children[0];
    expect(leaf).toMatchObject({
      fontId: 'gfont-inter',
      fontSize: '16',
      fontWeight: '600',
      fontVariantId: '600',
      lineHeight: '1.5',
    });
    expect(leaf['fills'][0]).toEqual({ fillColor: '#3366ff', fillOpacity: 1 });
    expect(s['appliedTokens']).toEqual({ fill: 'color.primary', typography: 'type.body' });
  });

  it('two applies in one plan compose (no clobbering), with one inverse that restores the original', () => {
    const { file, p, box } = setup();
    const plan = planApplyToken(file, [
      { pageId: p, shapeIds: [box.id], token: 'color.primary' },
      { pageId: p, shapeIds: [box.id], token: 'radius.md' },
    ]);
    const after = post(file, plan.changes);
    const s = objs(after, p)[box.id]!;
    expect(s['appliedTokens']).toEqual({
      strokeColor: 'old.token',
      fill: 'color.primary',
      r1: 'radius.md',
      r2: 'radius.md',
      r3: 'radius.md',
      r4: 'radius.md',
    });
    expect(s['fills'][0].fillColor).toBe('#3366ff');
    expect(s['r1']).toBe(8);
    applyChanges(after, plan.inverse);
    expect(objs(after, p)[box.id]).toEqual(objs(file, p)[box.id]);
    expect(
      plan.preconditions.some((x) => x.shapeId === box.id && x.attrs.includes('appliedTokens')),
    ).toBe(true);
  });

  it('selector targets and group expansion', () => {
    const { file, p, box, text } = setup();
    const plan = planApplyToken(file, {
      pageId: p,
      selector: { within: objs(file, p)[box.id]!['parentId'] as Uuid, type: ['rect', 'text'] },
      token: 'color.primary',
    });
    const o = objs(post(file, plan.changes), p);
    expect(o[box.id]!['appliedTokens'].fill).toBe('color.primary');
    expect(o[text.id]!['appliedTokens'].fill).toBe('color.primary');
  });

  it('selector.limit caps the shapes targeted after groups expand', () => {
    const file = makeFile();
    const p = file.pageId;
    const g = group({ name: 'Icons', x: 0, y: 0, width: 300, height: 20 });
    const leaves = [0, 1, 2].map((i) =>
      rect({ name: `leaf${i}`, x: i * 100, y: 0, width: 20, height: 20, parentId: g.id }),
    );
    const solo = rect({ name: 'solo', x: 0, y: 100, width: 20, height: 20 });
    seed(file, p, [g, ...leaves, solo]);
    withTokens(file, { core: { 'color.primary': ['color', '#3366FF'] } });
    const tokened = (limit: number) => {
      const plan = planApplyToken(file, {
        pageId: p,
        selector: { name: ['Icons', 'solo'], limit },
        token: 'color.primary',
      });
      const o = objs(post(file, plan.changes), p);
      return [...leaves, solo].filter((s) => o[s.id]!['appliedTokens']?.fill).map((s) => s.name);
    };
    // layer-panel order: solo, then the group's leaves top first (leaf2, leaf1, leaf0);
    // limit counts leaves, not the group: limit 2 = solo + one leaf, never 4 shapes
    expect(tokened(2)).toEqual(['leaf2', 'solo']);
    expect(tokened(3)).toEqual(['leaf1', 'leaf2', 'solo']);
    expect(tokened(4)).toEqual(['leaf0', 'leaf1', 'leaf2', 'solo']);
    expect(() => tokened(501)).toThrow(/selector\.limit: at most 500/);
  });

  it('refuses broken tokens, wrong attributes and unknown tokens with clear errors', () => {
    const { file, p, box } = setup();
    expect(() => planApplyToken(file, { pageId: p, shapeIds: [box.id], token: 'broken' })).toThrow(
      /does not resolve: missing reference \{missing\}/,
    );
    expect(() =>
      planApplyToken(file, {
        pageId: p,
        shapeIds: [box.id],
        token: 'color.primary',
        attributes: ['r1'],
      }),
    ).toThrow(/cannot go on r1/);
    expect(() => planApplyToken(file, { pageId: p, shapeIds: [box.id], token: 'nope' })).toThrow(
      PlanError,
    );
  });

  it('a token only in an inactive set is written with a warning', () => {
    const { file, p, box } = setup();
    const plan = planApplyToken(file, { pageId: p, shapeIds: [box.id], token: 'only.off' });
    expect(objs(post(file, plan.changes), p)[box.id]!['fills'][0].fillColor).toBe('#00ff00');
    expect(plan.warnings.join()).toMatch(/inactive set "off"/);
  });
});

describe('planUnapplyToken', () => {
  it('removes only the keys, values stay', () => {
    const { file, p, box } = setup();
    const applied = post(
      file,
      planApplyToken(file, [
        { pageId: p, shapeIds: [box.id], token: 'color.primary' },
        { pageId: p, shapeIds: [box.id], token: 'radius.md' },
      ]).changes,
    );
    const plan = planUnapplyToken(applied, { pageId: p, shapeIds: [box.id], token: 'radius.md' });
    const s = objs(post(applied, plan.changes), p)[box.id]!;
    expect(s['appliedTokens']).toEqual({ strokeColor: 'old.token', fill: 'color.primary' });
    expect(s['r1']).toBe(8);
    expect(plan.changes).toHaveLength(1);
  });
});

describe('planPropagateTokens', () => {
  it('rewrites values after a token value changes and is a no-op when nothing changed', () => {
    const { file, p, box } = setup();
    const applied = post(
      file,
      planApplyToken(file, { pageId: p, shapeIds: [box.id], token: 'color.primary' }).changes,
    );
    expect(planPropagateTokens(applied).changes.filter((c) => c.type === 'mod-obj')).toHaveLength(
      0,
    );
    const t = applied.tokens!.sets[0]!.tokens.find((x) => x.name === 'color.primary')!;
    t.value = '#ff0000';
    const plan = planPropagateTokens(applied);
    expect(objs(post(applied, plan.changes), p)[box.id]!['fills'][0].fillColor).toBe('#ff0000');
    // the stroke token "old.token" does not exist: reported as such, with the call that unlinks it
    expect(plan.warnings).toContain(
      `token "old.token" is not in the token library (deleted, or its import undone): 1 layer still links it and keeps the value it gave ("Box" ${box.id}); unlink: tokens {ops:[{op:"unapply", token:"old.token", ids:["${box.id}"]}]}, or create the token again`,
    );
    expect(plan.warnings.join()).not.toMatch(/"old.token" is not in any active set/);
    // that call unlinks it
    const un = planUnapplyToken(applied, { shapeIds: [box.id], token: 'old.token' });
    expect(objs(post(applied, un.changes), p)[box.id]!['appliedTokens']).not.toHaveProperty(
      'strokeColor',
    );
  });

  it('a token only in an inactive set is still "not in any active set"', () => {
    const { file, p, box } = setup();
    const applied = post(
      file,
      planApplyToken(file, { pageId: p, shapeIds: [box.id], token: 'color.primary' }).changes,
    );
    objs(applied, p)[box.id]!['appliedTokens'] = { fill: 'only.off' };
    const plan = planPropagateTokens(applied);
    expect(plan.warnings.join()).toMatch(/"only.off" is not in any active set/);
    expect(plan.warnings.join()).not.toMatch(/not in the token library/);
  });
});
