import { describe, expect, it } from 'vitest';
import { simulate } from '../simulate.ts';
import { frame, makeFile, rect, seed, uuid } from '../testing/index.ts';
import type { Shape } from '../types.ts';
import { planLinkMatching } from './link-matching.ts';
import { textShape, withTokens } from './testing.ts';

type Rec = Record<string, unknown>;

function page(shapes: Shape[]) {
  const file = makeFile();
  seed(file, file.pageId, shapes);
  return file;
}

const fill = (c: string) => [{ fillColor: c, fillOpacity: 1 }];

function after(file: ReturnType<typeof page>, plan: { changes: unknown[] }) {
  const post = simulate(file, plan.changes as never).post;
  return post.data.pagesIndex[file.pageId]!.objects as unknown as Record<string, Rec>;
}

function nodes(content: unknown): Rec[] {
  const out: Rec[] = [];
  const visit = (n: Rec) => {
    if (n['type'] === 'paragraph' || typeof n['text'] === 'string') out.push(n);
    for (const c of (n['children'] as Rec[] | undefined) ?? []) visit(c);
  };
  visit(content as Rec);
  return out;
}

describe('planLinkMatching: per-side values', () => {
  it('mixed paddings link side by side, each to its own token', () => {
    const card = frame({
      name: 'Card',
      fills: [],
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutGap: { rowGap: 32, columnGap: 0 },
      layoutPadding: { p1: 32, p2: 40, p3: 32, p4: 40 },
      r1: 8,
      r2: 8,
      r3: 0,
      r4: 0,
    });
    const file = page([card]);
    withTokens(file, {
      core: {
        'space.8': ['spacing', '32'],
        'space.10': ['spacing', '40'],
        'radius.m': ['border-radius', '8'],
      },
    });
    const plan = planLinkMatching(file, { pageId: file.pageId });
    expect(after(file, plan)[card.id]!['appliedTokens']).toEqual({
      p1: 'space.8',
      p3: 'space.8',
      p2: 'space.10',
      p4: 'space.10',
      rowGap: 'space.8',
      r1: 'radius.m',
      r2: 'radius.m',
    });
    expect(plan.link.skipped).toEqual([]);
    expect(plan.link.linked.map((l) => l.what)).toContain('padding 40px on right + left');
  });
});

describe('planLinkMatching', () => {
  it('links exact, theme-safe, unique matches and changes no value', () => {
    const box = rect({ name: 'Box', fills: fill('#3366FF'), r1: 8, r2: 8, r3: 8, r4: 8 });
    const odd = rect({ name: 'Odd', fills: fill('#123456') });
    const row = frame({
      name: 'Row',
      fills: [],
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutGap: { rowGap: 0, columnGap: 16 },
      layoutPadding: { p1: 16, p2: 16, p3: 16, p4: 16 },
    });
    const file = page([box, odd, row]);
    withTokens(file, {
      core: {
        'color.brand': ['color', '#3366ff'],
        'radius.m': ['border-radius', '8'],
        'space.m': ['spacing', '16'],
      },
    });
    const plan = planLinkMatching(file, { pageId: file.pageId });
    const objects = after(file, plan);
    expect(objects[box.id]!['appliedTokens']).toEqual({
      fill: 'color.brand',
      r1: 'radius.m',
      r2: 'radius.m',
      r3: 'radius.m',
      r4: 'radius.m',
    });
    expect(objects[row.id]!['appliedTokens']).toEqual({
      columnGap: 'space.m',
      p1: 'space.m',
      p2: 'space.m',
      p3: 'space.m',
      p4: 'space.m',
    });
    expect(objects[odd.id]!['appliedTokens']).toBeUndefined();
    // Only appliedTokens: the values were already the tokens'.
    for (const c of plan.changes as unknown as Rec[]) {
      const attrs = ((c['operations'] as Rec[]) ?? []).map((o) => o['attr']);
      expect(attrs.filter((a) => a !== 'appliedTokens' && a !== 'fills')).toEqual([]);
    }
    expect(objects[box.id]!['fills']).toEqual(fill('#3366ff'));
    expect(plan.link.linked).toHaveLength(4);
    expect(plan.link.summary).toBe(
      'linked 4 values: {space.m} ×2, {color.brand} ×1, {radius.m} ×1',
    );
  });

  it('a side-only border (CSS border-top) is linked on its drawn side only', () => {
    const sides = {
      strokeWidthTop: 1,
      strokeWidthRight: 0,
      strokeWidthBottom: 0,
      strokeWidthLeft: 0,
    };
    const bar = rect({
      name: 'Tab bar',
      fills: [],
      strokes: [{ strokeColor: '#d5e3dd', strokeOpacity: 1, strokeWidth: 1, ...sides }],
    });
    const file = page([bar]);
    withTokens(file, { core: { 'rule.hairline': ['stroke-width', '1'] } });
    const plan = planLinkMatching(file, { pageId: file.pageId, kinds: ['stroke-width'] });
    const o = after(file, plan)[bar.id]!;
    expect(o['appliedTokens']).toEqual({ strokeWidthTop: 'rule.hairline' });
    expect((o['strokes'] as Rec[])[0]).toMatchObject(sides);
    expect(plan.link.linked.map((l) => l.what)).toEqual(['stroke width 1px on top']);
  });

  it('links the alias, not the primitive it points to', () => {
    const box = rect({ name: 'Box', fills: fill('#3366ff') });
    const file = page([box]);
    withTokens(file, {
      core: {
        'color.blue.500': ['color', '#3366ff'],
        'color.brand': ['color', '{color.blue.500}'],
        'color.action': ['color', '{color.brand}'],
      },
    });
    const plan = planLinkMatching(file, { pageId: file.pageId });
    expect(after(file, plan)[box.id]!['appliedTokens']).toEqual({ fill: 'color.action' });
    expect(plan.link.skipped).toEqual([]);
  });

  it('lists ambiguous matches instead of linking them', () => {
    const box = rect({ name: 'Box', fills: fill('#3366ff') });
    const file = page([box]);
    withTokens(file, {
      core: { 'color.brand': ['color', '#3366ff'], 'color.ink': ['color', '#3366FF'] },
    });
    const plan = planLinkMatching(file, { pageId: file.pageId });
    expect(plan.changes).toEqual([]);
    expect(plan.link.skipped).toEqual([
      {
        shapeId: box.id,
        name: 'Box',
        what: 'fill #3366ff',
        reason: 'ambiguous',
        candidates: ['{color.ink}', '{color.brand}'],
      },
    ]);
    expect(plan.link.summary).toBe(
      'linked nothing; 1 ambiguous (several match: apply one): "Box" fill #3366ff ({color.ink}, {color.brand})',
    );
  });

  it('skips tokens whose value differs in another theme', () => {
    const title = textShape({ name: 'Card title', leaf: { fills: fill('#2a211c') } });
    const card = rect({ name: 'Card', fills: fill('#ff5500') });
    const file = page([title, card]);
    withTokens(
      file,
      {
        core: { 'color.accent': ['color', '#ff5500'] },
        'mode/light': { 'color.surface': ['color', '#ffffff'] },
        'mode/dark': { 'color.surface': ['color', '#2a211c'] },
      },
      {
        themes: { 'Mode/Light': ['core', 'mode/light'], 'Mode/Dark': ['core', 'mode/dark'] },
        activeThemes: ['Mode/Dark'],
      },
    );
    const plan = planLinkMatching(file, { pageId: file.pageId });
    const objects = after(file, plan);
    expect(objects[card.id]!['appliedTokens']).toEqual({ fill: 'color.accent' });
    expect(objects[title.id]!['appliedTokens']).toBeUndefined();
    expect(plan.link.skipped.map((s) => [s.name, s.reason, s.candidates])).toEqual([
      ['Card title', 'theme-specific', ['{color.surface}']],
    ]);
  });

  it('lists translucent paints whose colour is a token instead of making them opaque', () => {
    // GPT round 4: `#b6f2dd @ 73%` left as info after link-matching, unexplained.
    const solid = rect({ name: 'Solid', fills: fill('#b6f2dd') });
    const glow = rect({
      name: 'Glow',
      fills: [],
      strokes: [{ strokeColor: '#b6f2dd', strokeOpacity: 0.44, strokeWidth: 1 }],
    });
    const file = page([solid, glow]);
    withTokens(file, { core: { 'palette.lagoon-100': ['color', '#b6f2dd'] } });
    const plan = planLinkMatching(file, { pageId: file.pageId, kinds: ['color'] });
    const objects = after(file, plan);
    expect(objects[solid.id]!['appliedTokens']).toEqual({ fill: 'palette.lagoon-100' });
    expect(objects[glow.id]!['appliedTokens']).toBeUndefined();
    expect(plan.link.skipped.map((s) => [s.name, s.reason, s.candidates])).toEqual([
      ['Glow', 'translucent', ['{palette.lagoon-100}']],
    ]);
    expect(plan.link.summary).toBe(
      'linked 1 value: {palette.lagoon-100} ×1; 1 translucent, not linked (a colour token would set the paint\'s opacity to 100%; a token with that alpha links): "Glow" stroke #b6f2dd @ 44% ({palette.lagoon-100})',
    );
  });

  it('names the theme aliases a primitive link will not follow', () => {
    // Opus round 2: strokes #0b6f6a linked to color.sea.600 (theme-safe),
    // missed by a later accent change.
    const lines = [0, 1, 2].map((i) =>
      rect({
        name: `Line ${i}`,
        fills: [],
        strokes: [{ strokeColor: '#0B6F6A', strokeOpacity: 1, strokeWidth: 1 }],
      }),
    );
    const file = page(lines);
    withTokens(
      file,
      {
        core: { 'color.sea.600': ['color', '#0b6f6a'], 'color.sea.400': ['color', '#3aa39b'] },
        'theme/light': { 'color.accent': ['color', '{color.sea.600}'] },
        'theme/dark': { 'color.accent': ['color', '{color.sea.400}'] },
      },
      {
        themes: {
          'Mode/Light': ['core', 'theme/light'],
          'Mode/Dark': ['core', 'theme/dark'],
        },
        activeThemes: ['Mode/Light'],
      },
    );
    const plan = planLinkMatching(file, { pageId: file.pageId });
    expect(after(file, plan)[lines[0]!.id]!['appliedTokens']).toEqual({
      strokeColor: 'color.sea.600',
    });
    expect(plan.link.summary).toBe(
      'linked 3 values: {color.sea.600} ×3; also equal theme aliases: #0b6f6a={color.accent} (3 layers): relink with tokens apply if they should follow the theme',
    );
  });

  it('links a text to the library typography all its runs have, keeping its layout', () => {
    const body = textShape({ name: 'Body' });
    const positionData = structuredClone((body as unknown as Rec)['positionData']);
    expect(positionData).toBeTruthy();
    const loose = textShape({ name: 'Loose', leaf: { lineHeight: '1.5' } });
    const file = page([body, loose]);
    const typo = (id: string, name: string, lineHeight: string) => ({
      id,
      name,
      path: 'Text',
      fontId: 'sourcesanspro',
      fontFamily: 'sourcesanspro',
      fontVariantId: 'regular',
      fontSize: '14',
      fontWeight: '400',
      fontStyle: 'normal',
      lineHeight,
      letterSpacing: '0',
      textTransform: 'none',
    });
    const bodyId = uuid();
    (file.data as unknown as Rec)['typographies'] = {
      [bodyId]: typo(bodyId, 'Body', '1.2'),
      x: typo('x', 'Loose 2', '2'),
    };
    const plan = planLinkMatching(file, { pageId: file.pageId });
    const objects = after(file, plan);
    for (const n of nodes(objects[body.id]!['content']))
      expect(n).toMatchObject({ typographyRefId: bodyId, typographyRefFile: file.id });
    expect(objects[body.id]!['positionData']).toEqual(positionData);
    expect(plan.textsToMeasure).toEqual([]);
    expect(nodes(objects[loose.id]!['content']).some((n) => n['typographyRefId'])).toBe(false);
    expect(plan.link.summary).toBe('linked 1 value: typography "Text / Body" ×1');
  });

  it('links a typography token only when line height and spacing match too', () => {
    const same = textShape({ name: 'Same' });
    const tall = textShape({ name: 'Tall', leaf: { lineHeight: '1.5' } });
    const file = page([same, tall]);
    withTokens(file, {
      core: {
        'type.body': [
          'typography',
          { fontFamily: 'sourcesanspro', fontSize: '14', fontWeight: '400', lineHeight: '1.2' },
        ],
      },
    });
    const plan = planLinkMatching(file, { pageId: file.pageId });
    const objects = after(file, plan);
    expect(objects[same.id]!['appliedTokens']).toEqual({ typography: 'type.body' });
    expect(objects[tall.id]!['appliedTokens']).toBeUndefined();
    expect(plan.link.skipped.map((s) => [s.name, s.reason])).toEqual([['Tall', 'differs']]);
  });

  it('never links shapes inside component copies, mixed values or other kinds', () => {
    const copy = rect({ name: 'Copy', shapeRef: uuid(), fills: fill('#3366ff') });
    const two = textShape({ name: 'Two', leaf: { fills: fill('#3366ff') } });
    const c = (two as unknown as Rec)['content'] as Rec;
    const para = ((c['children'] as Rec[])[0]!['children'] as Rec[])[0]!;
    const leaf = (para['children'] as Rec[])[0]!;
    para['children'] = [leaf, { ...leaf, text: ' world', fills: fill('#000000') }];
    const round = rect({ name: 'Round', fills: fill('#3366ff'), r1: 8, r2: 8, r3: 8, r4: 8 });
    const file = page([copy, two, round]);
    withTokens(file, {
      core: { 'color.brand': ['color', '#3366ff'], 'radius.m': ['border-radius', '8'] },
    });
    const plan = planLinkMatching(file, { pageId: file.pageId, kinds: ['radius'] });
    const objects = after(file, plan);
    expect(objects[round.id]!['appliedTokens']).toEqual({
      r1: 'radius.m',
      r2: 'radius.m',
      r3: 'radius.m',
      r4: 'radius.m',
    });
    expect(objects[copy.id]!['appliedTokens']).toBeUndefined();
    const all = planLinkMatching(file, { pageId: file.pageId });
    const post = after(file, all);
    expect(post[copy.id]!['appliedTokens']).toBeUndefined();
    expect(post[two.id]!['appliedTokens']).toBeUndefined();
    expect(all.link.skipped.map((s) => [s.name, s.what, s.reason])).toEqual([
      ['Two', 'text colour #3366ff', 'mixed'],
    ]);
  });

  it('links library colours when no token holds the value, within the given subtree', () => {
    const card = frame({ name: 'Card', fills: fill('#ff0000') });
    const inner = rect({
      name: 'Inner',
      parentId: card.id,
      frameId: card.id,
      fills: fill('#00ff00'),
    });
    const outside = rect({ name: 'Outside', fills: fill('#00ff00') });
    const file = page([card, inner, outside]);
    const g = uuid();
    (file.data as unknown as Rec)['colors'] = {
      [g]: { id: g, name: 'Green', path: 'Brand', color: '#00ff00', opacity: 1 },
    };
    const plan = planLinkMatching(file, { pageId: file.pageId, shapeIds: [card.id] });
    const objects = after(file, plan);
    expect(objects[inner.id]!['fills']).toEqual([
      { fillColor: '#00ff00', fillOpacity: 1, fillColorRefId: g, fillColorRefFile: file.id },
    ]);
    expect((objects[outside.id]!['fills'] as Rec[])[0]!['fillColorRefId']).toBeUndefined();
    expect(plan.link.summary).toBe('linked 1 value: colour "Brand / Green" ×1');
  });
});
