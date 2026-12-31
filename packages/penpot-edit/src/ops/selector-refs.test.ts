import { describe, expect, it } from 'vitest';
import { planEdit } from './plan.ts';
import { frame, makeFile, obj, roundTrip, seed, text } from './test-helpers.ts';

function scene() {
  const f = makeFile();
  const p = f.pageId;
  const card = frame({ name: 'Card / Small', x: 0, y: 0, width: 100, height: 100 });
  const inner = frame({ name: 'Inner', parentId: card.id, frameId: card.id });
  const title = text({ name: 'Title', text: 'Old', parentId: inner.id, frameId: inner.id });
  seed(f, p, [card, inner, title]);
  return { f, p, card: card.id, title: title.id };
}

describe('$N inside a selector', () => {
  for (const [name, selector] of [
    ['within', { type: 'text', within: '$0' }],
    ['childOf, nested', { type: 'text', childOf: { name: 'Inner', childOf: '$0.0' } }],
    ['any / ids', { type: 'text', any: [{ within: { ids: ['$0'] } }] }],
    ['has', { name: 'Title', within: { has: { name: 'Inner' }, id: '$0' } }],
  ] as const)
    it(name, () => {
      const s = scene();
      const plan = planEdit(s.f, {
        pageId: s.p,
        ops: [
          { op: 'duplicate', ids: s.card },
          { op: 'set', selector, props: { text: 'New' } },
        ] as never,
      });
      const post = roundTrip(s.f, plan);
      const [made] = plan.results[1]!.targets;
      expect(plan.results[1]!.targets).toHaveLength(1);
      expect(made).not.toBe(s.title);
      expect(JSON.stringify(obj(post, s.p, made!)['content'])).toContain('New');
    });

  it('an op that has not run yet is said', () => {
    const s = scene();
    expect(() =>
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'hide', selector: { within: '$3' } }] as never }),
    ).toThrow(/\$3: op #3 has not run yet/);
  });
});

it('a selector by the last part of a layer name acts on it and warns', () => {
  const s = scene();
  const plan = planEdit(s.f, { pageId: s.p, ops: [{ op: 'hide', selector: { name: 'Small' } }] });
  expect(plan.results[0]!.targets).toEqual([s.card]);
  expect(plan.warnings.join()).toContain(`"Small" taken as "Card / Small" ${s.card}`);
});

it('a delete takes only the name given: repeated, it removes no other layer', () => {
  const s = scene();
  const del = (selector: unknown) =>
    planEdit(s.f, { pageId: s.p, ops: [{ op: 'delete', selector }] as never });
  for (const selector of [{ name: 'Small' }, { within: { name: 'Small' } }])
    expect(() => del(selector)).toThrow(/matched no shape .*did you mean: .*"Card \/ Small/);
  expect(del({ name: 'Card / Small' }).results[0]!.targets).toEqual([s.card]);
});
