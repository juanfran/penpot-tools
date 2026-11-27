import { describe, expect, it } from 'vitest';
import { planEdit } from './plan.ts';
import { frame, makeFile, obj, rect, roundTrip, seed, text } from './test-helpers.ts';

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
        ops: [{ op: 'set', ids: s.box.id, props: { colour: '#fff' } as never }],
      }),
    ).toThrow(/unknown key colour \(accepted: name, hidden/);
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
      layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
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
    expect(plan.atomic).toBeUndefined();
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
    expect(obj(post, s.p, s.body.id)).toMatchObject({ name: 'label-2', hidden: true });
    expect(obj(post, s.p, s.note.id)).toMatchObject({ name: 'label-1', hidden: true });
  });
});
