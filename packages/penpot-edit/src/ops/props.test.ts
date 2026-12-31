import { describe, expect, it } from 'vitest';
import { planEdit } from './plan.ts';
import { frame, makeFile, obj, path, rect, roundTrip, seed, text, uuid } from './test-helpers.ts';

function scene() {
  const f = makeFile();
  const p = f.pageId;
  const card = frame({ name: 'Card', x: 0, y: 0, width: 300, height: 200 });
  const body = text({
    name: 'Body',
    text: 'Hello',
    color: '#333333',
    parentId: card.id,
    frameId: card.id,
    x: 10,
    y: 10,
    width: 100,
    height: 20,
  });
  const note = text({
    name: 'Note',
    text: 'Small',
    color: '#333333',
    parentId: card.id,
    frameId: card.id,
    x: 10,
    y: 40,
    width: 100,
    height: 20,
  });
  const other = text({
    name: 'Outside',
    text: 'Out',
    color: '#333333',
    x: 400,
    y: 0,
    width: 100,
    height: 20,
  });
  const box = rect({
    name: 'Box',
    parentId: card.id,
    frameId: card.id,
    x: 10,
    y: 100,
    width: 50,
    height: 50,
    appliedTokens: { fill: 'color.bg', r1: 'radius.s' },
  });
  seed(f, p, [card, body, note, other, box]);
  return { f, p, card, body, note, other, box };
}

describe('set', () => {
  it('fills, strokes, opacity, radius shortcut; tokens driving a value set by hand are unapplied', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        {
          op: 'set',
          ids: s.box.id,
          props: {
            fills: [{ fillColor: '#123456', fillOpacity: 0.5 }],
            opacity: 0.8,
            radius: 8,
            blendMode: 'multiply',
          },
        },
      ],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.box.id)).toMatchObject({
      opacity: 0.8,
      r1: 8,
      r4: 8,
      blendMode: 'multiply',
      fills: [{ fillColor: '#123456' }],
    });
    expect(obj(post, s.p, s.box.id).appliedTokens).toBeUndefined();
    expect(plan.changes).toHaveLength(1);
    expect(plan.warnings.join('\n')).toMatch(/token on fill unapplied/);
  });

  it('appliedTokens merge key by key; null removes one key', () => {
    const s = scene();
    const post = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [
          {
            op: 'set',
            ids: s.box.id,
            props: { appliedTokens: { strokeColor: 'color.line', r1: null } },
          },
        ],
      }),
    );
    expect(obj(post, s.p, s.box.id).appliedTokens).toEqual({
      fill: 'color.bg',
      strokeColor: 'color.line',
    });
  });

  it('rejects unknown keys and invalid values with readable messages', () => {
    const s = scene();
    expect(() =>
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'set', ids: s.box.id, props: { flavour: '#fff' } as never }],
      }),
    ).toThrow(/unknown key flavour \(accepted: name, hidden/);
    expect(() =>
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'set', ids: s.box.id, props: { fills: [{ fillColor: 'red' }] } }],
      }),
    ).toThrow(/props.fills: .*fillColor.*hex color/);
    expect(() =>
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'set', ids: s.card.id, props: { layoutFlexDir: 'rows' } }],
      }),
    ).toThrow(/props.layoutFlexDir: expected one of row\|row-reverse/);
    expect(() =>
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'set', ids: s.box.id, props: { radius: [1, 2] } as never }],
      }),
    ).toThrow(/radius/);
  });

  it('a colour or a border the short way: what an agent writes first', () => {
    const s = scene();
    const after = (props: Record<string, unknown>) => {
      const plan = planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'set', ids: s.box.id, props: props as never }],
      });
      expect(plan.warnings.join('\n')).not.toMatch(/props read as/);
      return obj(roundTrip(s.f, plan), s.p, s.box.id);
    };
    const green = { fills: [{ fillColor: '#1f7a4d', fillOpacity: 1 }] };
    for (const props of [
      { fill: '#1f7a4d' },
      { fills: '#1f7a4d' },
      { fills: ['#1f7a4d'] },
      { fills: [{ color: '#1f7a4d' }] },
      { fills: [{ fillColor: '#1f7a4d', fillOpacity: 1 }] },
    ])
      expect(after(props), JSON.stringify(props)).toMatchObject(green);
    expect(after({ fills: [{ color: '#1f7a4d', opacity: 0.5 }] })).toMatchObject({
      fills: [{ fillColor: '#1f7a4d', fillOpacity: 0.5 }],
    });
    expect(after({ fill: 'none' })['fills'] ?? []).toEqual([]);
    const line = {
      strokeColor: '#dddddd',
      strokeOpacity: 1,
      strokeWidth: 2,
      strokeAlignment: 'inner',
      strokeStyle: 'dashed',
    };
    for (const props of [
      { border: '2px dashed #ddd' },
      { strokes: ['2px dashed #ddd'] },
      { strokes: [{ color: '#ddd', width: 2, style: 'dashed' }] },
    ])
      expect(after(props), JSON.stringify(props)).toMatchObject({ strokes: [line] });
    // what is not one of these still gets the prop's own check
    expect(() => after({ fills: [{ color: 'nope' }] })).toThrow(/props.fills: \[0\]/);
    expect(() => after({ border: '2px wavy #ddd' })).toThrow(/props.border: expected "1px solid/);
  });

  it('CSS names: translated when they map onto one attribute, else refused with the way to do it', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        {
          op: 'set',
          ids: s.card.id,
          props: {
            display: 'flex',
            'flex-direction': 'column',
            padding: '8px 16px',
            gap: 12,
            justifyContent: 'space-between',
            'align-items': 'flex-end',
            background: '#ff000080',
            'border-radius': '4px 8px',
          } as never,
        },
        { op: 'set', ids: s.body.id, props: { 'font-size': '18px', fontWeight: 'bold' } as never },
      ],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.card.id)).toMatchObject({
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutPadding: { p1: 8, p2: 16, p3: 8, p4: 16 },
      layoutPaddingType: 'simple',
      layoutGap: { rowGap: 12, columnGap: 12 },
      layoutJustifyContent: 'space-between',
      layoutAlignItems: 'end',
      fills: [{ fillColor: '#ff0000', fillOpacity: 0.502 }],
      r1: 4,
      r2: 8,
      r3: 4,
      r4: 8,
    });
    expect(plan.warnings.join('\n')).toContain(
      'props read as Penpot attributes: display → layout, flex-direction → layoutFlexDir, padding → layoutPadding + layoutPaddingType',
    );
    const err = (props: Record<string, unknown>) => {
      try {
        planEdit(s.f, { pageId: s.p, ops: [{ op: 'set', ids: s.card.id, props: props as never }] });
      } catch (e) {
        return (e as Error).message;
      }
      return '';
    };
    expect(err({ x: 200 })).toMatch(/props.x is not a set prop: use the move op/);
    expect(err({ width: 0 })).toMatch(/props.width: expected a size > 0 px/);
    expect(err({ color: '#fff' })).toMatch(/color is the colour of a text; its paint is fill/);
    expect(err({ layoutPading: { p1: 1 } })).toMatch(
      /unknown key layoutPading; did you mean layoutPadding/,
    );
    expect(err({ padding: 4, layoutPadding: { p1: 1, p2: 1, p3: 1, p4: 1 } })).toMatch(
      /padding and layoutPadding both set layoutPadding/,
    );
    expect(err({ background: 'linear-gradient(red, blue)' })).toMatch(
      /props.background: expected a colour/,
    );
    expect(err({ lineHeight: '24px' })).toMatch(/ratio of the font size/);
    expect(err({ justifyContent: 'left' })).toMatch(/give start or end/);
    expect(err({ padding: [1, 2, 3, 4], layoutPaddingType: 'simple' })).toMatch(
      /sides are uneven, which layoutPaddingType simple cannot hold/,
    );
    // grid CSS names: tracks translated, cell placement pointed elsewhere
    const grid = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [
          {
            op: 'set',
            ids: s.card.id,
            props: {
              display: 'grid',
              'grid-template-columns': 'repeat(2, 1fr) 120px',
              gridTemplateRows: 'auto 25%',
              gridAutoFlow: 'column',
            } as never,
          },
        ],
      }),
    );
    expect(obj(grid, s.p, s.card.id)).toMatchObject({
      layout: 'grid',
      layoutGridDir: 'column',
      layoutGridColumns: [
        { type: 'flex', value: 1 },
        { type: 'flex', value: 1 },
        { type: 'fixed', value: 120 },
      ],
      layoutGridRows: [{ type: 'auto' }, { type: 'percent', value: 25 }],
    });
    expect(err({ gridTemplateColumns: 'minmax(10px, 1fr)' })).toMatch(
      /props.gridTemplateColumns: track "minmax\(10px, 1fr\)" has no Penpot equivalent/,
    );
    expect(err({ gridTemplateRows: 'repeat(1000000000, repeat(1000, 1px))' })).toMatch(
      /props.gridTemplateRows: more than 1000 tracks/,
    );
    expect(err({ gridColumn: '1 / 3' })).toMatch(/gridColumn is not a set prop: use write_markup/);
    expect(err({ textTransform: 'small-caps' })).toMatch(/textTransform: expected none | upper/);
    expect(err({ verticalAlign: 'baseline' })).toMatch(/verticalAlign: expected top | center/);
    expect(err({ overflow: 'scroll' })).toMatch(/overflow: expected hidden | visible/);
    expect(err({ filter: 'grayscale(1)' })).toMatch(/filter: expected 8 or "blur\(8px\)"/);
    expect(err({ boxShadow: '4px red' })).toMatch(/boxShadow: cannot read "4px red"/);
    expect(err({ typography: 'Body' })).toMatch(
      /typography is not a set prop: use library apply-typography/,
    );
    // named colours and per-corner radii
    const named = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [
          {
            op: 'set',
            ids: s.box.id,
            props: { background: 'rebeccapurple', 'border-top-left-radius': '6px' } as never,
          },
        ],
      }),
    );
    expect(obj(named, s.p, s.box.id)).toMatchObject({
      fills: [{ fillColor: '#663399', fillOpacity: 1 }],
      r1: 6,
    });
    // background on a layer painted by an image: refused, not silently replaced
    const img = structuredClone(s.f);
    (obj(img, s.p, s.box.id) as Record<string, unknown>)['fills'] = [
      { fillOpacity: 1, fillImage: { id: uuid(), width: 10, height: 10, mtype: 'image/png' } },
    ];
    expect(() =>
      planEdit(img, {
        pageId: s.p,
        ops: [{ op: 'set', ids: s.box.id, props: { background: '#ff0000' } as never }],
      }),
    ).toThrow(/props.background: .* is painted by an image or gradient fill/);
    // an explicit padding type wins over the one padding implies
    const typed = planEdit(s.f, {
      pageId: s.p,
      ops: [
        {
          op: 'set',
          ids: s.card.id,
          props: { layout: 'flex', padding: 8, layoutPaddingType: 'multiple' } as never,
        },
      ],
    });
    expect(obj(roundTrip(s.f, typed), s.p, s.card.id).layoutPaddingType).toBe('multiple');
  });

  it('layout: flex with Penpot defaults, layout item props, layout removal', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        {
          op: 'set',
          ids: s.card.id,
          props: {
            layout: 'flex',
            layoutFlexDir: 'column',
            layoutGap: { rowGap: 12, columnGap: 0 },
          },
        },
        { op: 'set', ids: s.box.id, props: { layoutItemHSizing: 'fill', layoutItemMinW: 20 } },
      ],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.card.id)).toMatchObject({
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutGap: { rowGap: 12 },
      layoutJustifyContent: 'start',
      // from where its children are
      layoutPadding: { p1: 10, p2: 10, p3: 10, p4: 10 },
    });
    expect(obj(post, s.p, s.box.id)).toMatchObject({
      layoutItemHSizing: 'fill',
      layoutItemMinW: 20,
    });
    const removed = roundTrip(
      post,
      planEdit(post, {
        pageId: s.p,
        ops: [{ op: 'set', ids: s.card.id, props: { layout: null } }],
      }),
    );
    expect(obj(removed, s.p, s.card.id).layoutFlexDir).toBeUndefined();
    expect(obj(removed, s.p, s.box.id).layoutItemHSizing).toBeUndefined();
  });

  it('layoutItemAlignSelf stretch implies fill on the cross axis (Penpot stretches by fill)', () => {
    const s = scene();
    const flex = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'set', ids: s.card.id, props: { layout: 'flex', layoutFlexDir: 'column' } }],
    });
    const base = roundTrip(s.f, flex);
    const plan = planEdit(base, {
      pageId: s.p,
      ops: [
        { op: 'set', ids: s.box.id, props: { layoutItemAlignSelf: 'stretch' } },
        {
          op: 'set',
          ids: s.body.id,
          props: { layoutItemAlignSelf: 'stretch', layoutItemHSizing: 'fix' },
        },
      ],
    });
    const post = roundTrip(base, plan);
    expect(obj(post, s.p, s.box.id)).toMatchObject({
      layoutItemAlignSelf: 'stretch',
      layoutItemHSizing: 'fill',
    });
    expect(obj(post, s.p, s.body.id).layoutItemHSizing).toBe('fix');
    expect(plan.warnings).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /op #0.*"Box": layoutItemAlignSelf stretch → layoutItemHSizing: fill/,
        ),
        expect.stringMatching(/op #1.*"Body".*does not stretch.*layoutItemHSizing fix kept/),
      ]),
    );
    // a row board: the cross axis is the height; align-items stretch is warned
    const row = planEdit(s.f, {
      pageId: s.p,
      ops: [
        {
          op: 'set',
          ids: s.card.id,
          props: { layout: 'flex', flexDirection: 'row', layoutAlignItems: 'stretch' } as never,
        },
        { op: 'set', ids: s.box.id, props: { layoutItemAlignSelf: 'stretch' } },
      ],
    });
    expect(obj(roundTrip(s.f, row), s.p, s.box.id).layoutItemVSizing).toBe('fill');
    expect(row.warnings.join('\n')).toMatch(/layoutAlignItems stretch resizes no child/);
  });

  it('inapplicable props are skipped with a warning (bulk-safe)', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'set', ids: [s.body.id, s.box.id], props: { radius: 4, layout: 'flex', text: 'x' } },
      ],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.box.id).r1).toBe(4);
    expect(obj(post, s.p, s.body.id).r1).toBeUndefined();
    const w = plan.warnings.join('\n');
    expect(w).toMatch(/r1 not set on "Body": a text has no corner radius/);
    expect(w).toMatch(/only boards have a layout/);
    expect(w).toMatch(/text not set on "Box"/);
  });

  it('text shortcut keeps the style of the first run, \\n makes paragraphs, position-data reset', () => {
    const s = scene();
    const post = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'set', ids: s.body.id, props: { text: 'Line one\nLine two' } }],
      }),
    );
    const t = obj(post, s.p, s.body.id);
    const paras = t.content.children[0].children;
    expect(paras).toHaveLength(2);
    expect(paras[1].children[0]).toMatchObject({
      text: 'Line two',
      fontId: 'sourcesanspro',
      fills: [{ fillColor: '#333333' }],
    });
    expect(t.positionData).toBeUndefined();
  });

  it('no-op when values are already there', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'set', ids: s.box.id, props: { name: 'Box' } }],
    });
    expect(plan.changes).toEqual([]);
  });
});

describe('bulk edits by selector (P2.21)', () => {
  it('every text with #333 inside Card → token content.primary', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        {
          op: 'set',
          selector: { type: 'text', fill: '#333', within: { name: 'Card' } },
          props: { appliedTokens: { fill: 'content.primary' } },
        },
      ],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.body.id).appliedTokens).toEqual({ fill: 'content.primary' });
    expect(obj(post, s.p, s.note.id).appliedTokens).toEqual({ fill: 'content.primary' });
    expect(obj(post, s.p, s.other.id).appliedTokens).toBeUndefined();
    expect(plan.results[0]!.targets).toHaveLength(2);
    expect(plan.atomic).toBe(true); // a batch is all or nothing by default
  });

  it('a later op sees what an earlier one did', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'rename', selector: { type: 'text', within: s.card.id }, name: 'label-{index}' },
        { op: 'hide', selector: { name: 'label-*' } },
      ],
    });
    const post = roundTrip(s.f, plan);
    // {index} follows reading order (Body is above Note), not the layer panel
    expect(obj(post, s.p, s.body.id)).toMatchObject({ name: 'label-1', hidden: true });
    expect(obj(post, s.p, s.note.id)).toMatchObject({ name: 'label-2', hidden: true });
  });
});

describe('set on texts (content, not shape attributes)', () => {
  const leaves = (t: Record<string, any>) =>
    t.content.children[0].children.flatMap((p: any) => [p, ...p.children]);

  it('fills recolour every paragraph and run, drop the shape fills, patch position-data in place', () => {
    const s = scene();
    const fills = [{ fillColor: '#6f6a5f', fillOpacity: 1 }];
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'set', selector: { name: 'Body', fill: '#333333' }, props: { fills } }],
    });
    const post = roundTrip(s.f, plan);
    const t = obj(post, s.p, s.body.id);
    for (const n of leaves(t)) expect(n.fills).toEqual(fills);
    expect(t.positionData).toHaveLength(1);
    expect(t.positionData[0]).toMatchObject({ fills, text: 'Hello', x: 10 });
    expect(t.fills).toBeUndefined();
    expect(plan.diff[0]!.attrs).toEqual(expect.arrayContaining(['content', 'positionData']));
    expect(plan.warnings.join('\n')).not.toMatch(/position data cleared/);
    // the selector now finds it by its new colour
    const again = planEdit(post, {
      pageId: s.p,
      ops: [{ op: 'set', selector: { name: 'Body', fill: '#6f6a5f' }, props: { fills } }],
    });
    expect(again.changes).toEqual([]);
  });

  it('a text fill set by value unapplies its fill token', () => {
    const s = scene();
    const s2 = structuredClone(s.f);
    (obj(s2, s.p, s.body.id) as any).appliedTokens = { fill: 'color.ink' };
    const plan = planEdit(s2, {
      pageId: s.p,
      ops: [
        { op: 'set', ids: s.body.id, props: { fills: [{ fillColor: '#111111', fillOpacity: 1 }] } },
      ],
    });
    expect(obj(roundTrip(s2, plan), s.p, s.body.id).appliedTokens).toBeUndefined();
  });

  it('fontSize / fontWeight / fontFamily go into the runs with Penpot font ids; position-data is cleared for re-measuring', () => {
    const s = scene();
    const s2 = structuredClone(s.f);
    const body = obj(s2, s.p, s.body.id) as any;
    body.growType = 'auto-width';
    body.appliedTokens = { typography: 'type.body', fill: 'color.ink' };
    body.content.children[0].children[0].children[0].typographyRefId =
      '7f3b32b9-4007-4796-bff9-000000000001';
    const plan = planEdit(s2, {
      pageId: s.p,
      ops: [
        {
          op: 'set',
          ids: s.body.id,
          props: { fontSize: 18, fontWeight: 'bold', fontFamily: 'Inter', lineHeight: 1.4 },
        },
      ],
    });
    const post = roundTrip(s2, plan);
    const t = obj(post, s.p, s.body.id);
    const leaf = t.content.children[0].children[0].children[0];
    expect(leaf).toMatchObject({
      fontSize: '18',
      fontId: 'gfont-inter',
      fontFamily: 'Inter',
      fontWeight: '700',
      fontStyle: 'normal',
      lineHeight: '1.4',
      text: 'Hello',
    });
    expect(leaf.fontVariantId).toBe('700');
    expect(leaf.typographyRefId).toBeUndefined();
    expect(t.content.children[0].children[0].fontSize).toBe('18');
    expect(t.positionData).toBeUndefined();
    // the grow type is the text's: it is measured again, not fixed
    expect(t.growType).toBe('auto-width');
    // a typography token no longer describes the text; its fill token still does
    expect(t.appliedTokens).toEqual({ fill: 'color.ink' });
    expect(plan.warnings.join('\n')).toMatch(/position data cleared/);
  });

  it('a font prop set by value says which library typography it detached; the same value detaches nothing', () => {
    const s = scene();
    const s2 = structuredClone(s.f) as any;
    const ref = '7f3b32b9-4007-4796-bff9-000000000001';
    s2.data.typographies = { [ref]: { id: ref, name: 'Body', path: 'Tidewise' } };
    const body = obj(s2, s.p, s.body.id) as any;
    const leaf = body.content.children[0].children[0].children[0];
    leaf.typographyRefId = ref;
    leaf.typographyRefFile = s2.id;
    const set = (props: Record<string, unknown>) =>
      planEdit(s2, { pageId: s.p, ops: [{ op: 'set', ids: s.body.id, props }] });
    expect(set({ fontSize: 20 }).warnings.join('\n')).toMatch(
      /fontSize set by value detached it from typography "Tidewise \/ Body".*apply-typography/,
    );
    const same = set({ fontSize: Number(leaf.fontSize) });
    expect(same.changes).toEqual([]);
    expect(same.warnings.join('\n')).not.toMatch(/detached/);
  });

  it('fontWeight alone keeps the family and picks its variant', () => {
    const s = scene();
    const post = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'set', ids: s.body.id, props: { fontWeight: 700 } }],
      }),
    );
    const leaf = obj(post, s.p, s.body.id).content.children[0].children[0].children[0];
    expect(leaf).toMatchObject({
      fontId: 'sourcesanspro',
      fontWeight: '700',
      fontVariantId: 'bold',
    });
  });

  it('font props on a non-text are skipped with a warning; bad values are refused', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'set', ids: [s.box.id, s.body.id], props: { fontSize: 20 } }],
    });
    expect(plan.warnings.join('\n')).toMatch(/fontSize not set on "Box": it is a rect/);
    expect(
      obj(roundTrip(s.f, plan), s.p, s.body.id).content.children[0].children[0].children[0]
        .fontSize,
    ).toBe('20');
    expect(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'set', ids: s.body.id, props: { fontSize: -1 } }] }),
    ).toThrow(/props.fontSize: expected a number > 0/);
    expect(() =>
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'set', ids: s.body.id, props: { fontWeight: 'heavy' } }],
      }),
    ).toThrow(/props.fontWeight/);
  });
});

describe('rename {index} in reading order', () => {
  it('plain board: top-to-bottom, then left-to-right', () => {
    const f = makeFile();
    const p = f.pageId;
    const card = frame({ name: 'Card', x: 0, y: 0, width: 300, height: 300 });
    const at = (name: string, x: number, y: number) =>
      rect({ name, parentId: card.id, frameId: card.id, x, y, width: 40, height: 40 });
    // layer order (front first) deliberately unlike the visual one
    const a = at('a', 0, 0);
    const b = at('b', 100, 5);
    const c = at('c', 0, 100);
    const d = at('d', 100, 100);
    seed(f, p, [card, c, a, d, b]);
    const plan = planEdit(f, {
      pageId: p,
      ops: [{ op: 'rename', selector: { type: 'rect', within: card.id }, name: 'Cell {index}' }],
    });
    const post = roundTrip(f, plan);
    expect([a, b, c, d].map((x) => obj(post, p, x.id).name)).toEqual([
      'Cell 1',
      'Cell 2',
      'Cell 3',
      'Cell 4',
    ]);
  });

  it('flex board: the layout order; grid: by cell; explicit ids keep their order', () => {
    const f = makeFile();
    const p = f.pageId;
    const row = frame({
      name: 'Row',
      x: 0,
      y: 0,
      width: 300,
      height: 40,
      layout: 'flex',
      layoutFlexDir: 'row-reverse',
    });
    const k = (name: string, x: number) =>
      rect({ name, parentId: row.id, frameId: row.id, x, y: 0, width: 40, height: 40 });
    // a reverse direction shows `shapes` in order, seen from the left
    const k1 = k('k1', 0);
    const k2 = k('k2', 50);
    const k3 = k('k3', 100);
    seed(f, p, [row, k1, k2, k3]);
    const grid = frame({ name: 'Grid', x: 0, y: 100, width: 200, height: 200, layout: 'grid' });
    const g = (name: string) =>
      rect({ name, parentId: grid.id, frameId: grid.id, x: 0, y: 100, width: 10, height: 10 });
    const g1 = g('g1');
    const g2 = g('g2');
    const g3 = g('g3');
    (grid as any).layoutGridCells = {
      c1: { id: 'c1', row: 1, column: 2, shapes: [g2.id] },
      c2: { id: 'c2', row: 1, column: 1, shapes: [g1.id] },
      c3: { id: 'c3', row: 2, column: 1, shapes: [g3.id] },
    };
    seed(f, p, [grid, g1, g3, g2]);
    const plan = planEdit(f, {
      pageId: p,
      ops: [
        { op: 'rename', selector: { childOf: row.id }, name: 'R{index}' },
        { op: 'rename', selector: { childOf: grid.id }, name: 'G{index}' },
        { op: 'rename', ids: [k3.id, k1.id], name: 'X{index}' },
      ],
    });
    const post = roundTrip(f, plan);
    expect(obj(post, p, k2.id).name).toBe('R2');
    expect([g1, g2, g3].map((x) => obj(post, p, x.id).name)).toEqual(['G1', 'G2', 'G3']);
    expect([k3, k1].map((x) => obj(post, p, x.id).name)).toEqual(['X1', 'X2']);
  });

  it.each(['row', 'column', 'row-reverse', 'column-reverse'])(
    '%s: {index} counts in the order the items show',
    (layoutFlexDir) => {
      const f = makeFile();
      const p = f.pageId;
      const board = frame({
        name: 'Board',
        width: 300,
        height: 300,
        layout: 'flex',
        layoutFlexDir,
      });
      const along = layoutFlexDir.startsWith('row') ? 'x' : 'y';
      const kids = [0, 50, 100].map((at) =>
        rect({ parentId: board.id, frameId: board.id, width: 40, height: 40, [along]: at }),
      );
      const shapes = layoutFlexDir.endsWith('reverse') ? kids : [...kids].reverse();
      seed(f, p, [board, ...shapes]);
      const plan = planEdit(f, {
        pageId: p,
        ops: [{ op: 'rename', selector: { childOf: board.id }, name: '{index}' }],
      });
      const post = roundTrip(f, plan);
      expect(kids.map((k) => obj(post, p, k.id).name)).toEqual(['1', '2', '3']);
    },
  );
});

describe('set grid tracks', () => {
  it('a new column count moves the cells as Penpot does (cut children re-placed, warned)', () => {
    const f = makeFile();
    const p = f.pageId;
    const fr = { type: 'flex', value: 1 };
    const g = frame({ name: 'Stats', x: 0, y: 0, width: 400, height: 100, layout: 'grid' });
    const kids = ['A', 'B', 'C', 'D'].map((name, i) =>
      rect({ name, parentId: g.id, frameId: g.id, x: i * 100, y: 0, width: 50, height: 50 }),
    );
    const cellIds = kids.map(() => uuid());
    Object.assign(g as unknown as Record<string, unknown>, {
      layoutGridDir: 'row',
      layoutGridColumns: [fr, fr, fr, fr],
      layoutGridRows: [fr],
      layoutGridCells: Object.fromEntries(
        kids.map((k, i) => [
          cellIds[i]!,
          {
            id: cellIds[i]!,
            row: 1,
            column: i + 1,
            rowSpan: 1,
            columnSpan: 1,
            position: 'manual',
            alignSelf: 'auto',
            justifySelf: 'auto',
            shapes: [k.id],
          },
        ]),
      ),
    });
    seed(f, p, [g, ...[...kids].reverse()]);
    const plan = planEdit(f, {
      pageId: p,
      ops: [{ op: 'set', ids: g.id, props: { layoutGridColumns: [fr, fr] } }],
    });
    const post = obj(roundTrip(f, plan), p, g.id);
    expect(post['layoutGridRows']).toHaveLength(2);
    const at = Object.values(post['layoutGridCells'] as Record<string, any>)
      .filter((c) => c.shapes.length)
      .map((c) => `${c.row},${c.column}`);
    expect(at.sort()).toEqual(['1,1', '1,2', '2,1', '2,2']);
    expect(plan.warnings.join('\n')).toMatch(/grid "Stats": added 1 row \(1fr\)/);
    expect(plan.warnings.join('\n')).toMatch(/"C" row 1, column 3 → row 2, column 1/);
  });
});

describe('no-op ops in a batch', () => {
  it('are named (index + target) when other ops change something', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'set', ids: s.box.id, props: { opacity: 0.5 } },
        { op: 'show', ids: s.body.id },
        { op: 'show', ids: [s.note.id, s.other.id] },
        { op: 'rename', ids: s.card.id, name: 'Card' },
      ],
    });
    expect(plan.changes.length).toBeGreaterThan(0);
    expect(plan.warnings).toContain(
      'nothing to change in 3 of 4 ops: #1 show "Body"; #2 show "Note" +1; #3 rename "Card"',
    );
    const none = planEdit(s.f, { pageId: s.p, ops: [{ op: 'show', ids: s.body.id }] });
    expect(none.warnings).toEqual(['nothing to change: every op was already satisfied']);
  });

  it('are named next to a remeasure (which writes only once executed)', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'show', ids: s.body.id },
        { op: 'remeasure', ids: s.card.id },
      ],
    });
    expect(plan.changes).toEqual([]);
    expect(plan.remeasure).toHaveLength(1);
    expect(plan.warnings).toEqual(['nothing to change in 1 of 2 ops: #0 show "Body"']);
  });
});

describe('set: paint defaults and svg wrapper boards', () => {
  const G = {
    type: 'linear',
    startX: 0,
    startY: 0.5,
    endX: 1,
    endY: 0.5,
    width: 1,
    stops: [
      { color: '#ff0000', opacity: 1, offset: 0 },
      { color: '#0000ff', opacity: 1, offset: 1 },
    ],
  };

  it('a gradient fill or stroke given without opacity is stored at opacity 1 (as import and patch store it)', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        {
          op: 'set',
          ids: s.box.id,
          props: {
            fills: [{ fillColorGradient: G }, { fillColor: '#00ff00', fillOpacity: 0.5 }],
            strokes: [
              {
                strokeColorGradient: G,
                strokeWidth: 2,
                strokeAlignment: 'inner',
                strokeStyle: 'solid',
              },
            ],
          },
        },
      ],
    });
    const post = roundTrip(s.f, plan);
    const box = obj(post, s.p, s.box.id);
    expect(box.fills).toEqual([
      { fillColorGradient: G, fillOpacity: 1 },
      { fillColor: '#00ff00', fillOpacity: 0.5 },
    ]);
    expect(box.strokes[0]).toMatchObject({ strokeColorGradient: G, strokeOpacity: 1 });
  });

  function svgScene() {
    const f = makeFile();
    const p = f.pageId;
    const icon = frame({ name: 'Star icon', x: 0, y: 0, width: 24, height: 24, fills: [] });
    const star = path({
      name: 'Star icon path',
      d: 'M12 2 L15 9 L22 9 L16 14 L18 21 L12 17 L6 21 L8 14 L2 9 L9 9 Z',
      parentId: icon.id,
      frameId: icon.id,
    });
    const card = frame({ name: 'Card', x: 100, y: 0, width: 200, height: 100 });
    const bg = rect({
      name: 'Bg',
      parentId: card.id,
      frameId: card.id,
      x: 100,
      y: 0,
      width: 200,
      height: 100,
    });
    seed(f, p, [icon, star, card, bg]);
    return { f, p, icon, star, card };
  }

  it('strokes / fills / caps set on an svg wrapper board warn and name its vector children', () => {
    const s = svgScene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        {
          op: 'set',
          ids: s.icon.id,
          props: {
            strokes: [
              {
                strokeColor: '#ff0000',
                strokeOpacity: 1,
                strokeWidth: 2,
                strokeAlignment: 'center',
                strokeStyle: 'solid',
                strokeCapEnd: 'round',
              },
            ],
          },
        },
      ],
    });
    const w = plan.warnings.join('\n');
    expect(w).toMatch(/"Star icon".*board around vector layers/);
    expect(w).toContain(s.star.id);
    expect(w).toContain('Star icon path');
  });

  it('a board with other content, or props that are not paint, does not warn', () => {
    const s = svgScene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'set', ids: s.card.id, props: { fills: [{ fillColor: '#ffffff', fillOpacity: 1 }] } },
        { op: 'set', ids: s.icon.id, props: { opacity: 0.5 } },
      ],
    });
    expect(plan.warnings.join('\n')).not.toMatch(/vector layers/);
  });
});
