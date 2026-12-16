import { describe, expect, it } from 'vitest';
import type { Uuid } from '../types.ts';
import { PlanError } from './context.ts';
import { planEdit } from './plan.ts';
import { normalizeUrl } from './prototype.ts';
import { frame, makeFile, obj, rect, roundTrip, seed } from './test-helpers.ts';

type Rec = Record<string, any>;

function scene() {
  const f = makeFile();
  const p = f.pageId;
  const home = frame({ name: 'Home', x: 0, y: 0, width: 360, height: 640 });
  const checkout = frame({ name: 'Checkout', x: 500, y: 0, width: 360, height: 640 });
  const menu = frame({ name: 'Menu', x: 1000, y: 0, width: 200, height: 300 });
  const inHome = { parentId: home.id, frameId: home.id };
  const button = rect({ name: 'Buy', ...inHome, x: 20, y: 500, width: 120, height: 40 } as never);
  const card = frame({ name: 'Card', ...inHome, x: 20, y: 20, width: 300, height: 200 });
  const inCard = { parentId: card.id, frameId: card.id };
  const icon = rect({ name: 'Icon', ...inCard, x: 30, y: 30, width: 20, height: 20 } as never);
  const loose = rect({ name: 'Loose', x: 2000, y: 0, width: 10, height: 10 } as never);
  seed(f, p, [home, checkout, menu, button, card, icon, loose]);
  return { f, p, home, checkout, menu, button, card, icon, loose };
}

const page = (file: any, p: Uuid) => file.data.pagesIndex[p] as Rec;
const flows = (file: any, p: Uuid) => Object.values(page(file, p).flows ?? {}) as Rec[];

function fails(fn: () => unknown, re: RegExp) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PlanError);
    expect((e as Error).message).toMatch(re);
    return;
  }
  throw new Error('expected a PlanError');
}

describe('add-interaction', () => {
  it('navigate on click: stored as Penpot does, a flow starts at the board, undone exactly', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'add-interaction', ids: s.button.id, destination: s.checkout.id }],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.button.id).interactions).toEqual([
      {
        eventType: 'click',
        actionType: 'navigate',
        destination: s.checkout.id,
        preserveScroll: false,
      },
    ]);
    expect(flows(post, s.p)).toMatchObject([{ name: 'Flow 1', startingFrame: s.home.id }]);
    expect(plan.warnings.join('\n')).toMatch(/flow "Flow 1" now starts at "Home"/);
    // the flow is a page precondition, the shape one too
    expect(plan.preconditions.some((c) => c.kind === 'page' && c.attrs.includes('flows'))).toBe(
      true,
    );
    expect(plan.diff.map((d) => `${d.name} ${d.attrs?.join(',')}`)).toEqual(
      expect.arrayContaining(['Buy interactions', 'Home flow "Flow 1" starts here']),
    );
  });

  it('no implicit flow when the board is already linked or starts one', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'add-interaction', ids: s.button.id, destination: s.checkout.id },
        { op: 'add-interaction', ids: s.icon.id, destination: s.menu.id, action: 'open-overlay' },
      ],
    });
    const post = roundTrip(s.f, plan);
    expect(flows(post, s.p)).toHaveLength(1);
  });

  it('overlay defaults: center, auto relative-to; manual position relative to the layer', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        {
          op: 'add-interaction',
          ids: s.icon.id,
          action: 'open-overlay',
          destination: s.menu.id,
          closeOnClickOutside: true,
          animation: { type: 'slide', direction: 'up' },
        },
        {
          op: 'add-interaction',
          ids: s.icon.id,
          event: 'mouse-enter',
          action: 'toggle-overlay',
          destination: s.menu.id,
          position: 'manual',
          x: 10,
          y: 40,
        },
        {
          op: 'add-interaction',
          ids: s.icon.id,
          event: 'mouse-leave',
          action: 'close-overlay',
        },
      ],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.icon.id).interactions).toEqual([
      {
        eventType: 'click',
        actionType: 'open-overlay',
        destination: s.menu.id,
        overlayPosType: 'center',
        overlayPosition: { x: 0, y: 0 },
        positionRelativeTo: null,
        closeClickOutside: true,
        animation: {
          animationType: 'slide',
          duration: 300,
          easing: 'linear',
          direction: 'up',
          way: 'in',
          offsetEffect: false,
        },
      },
      {
        eventType: 'mouse-enter',
        actionType: 'toggle-overlay',
        destination: s.menu.id,
        overlayPosType: 'manual',
        overlayPosition: { x: 10, y: 40 },
        positionRelativeTo: s.icon.id,
      },
      { eventType: 'mouse-leave', actionType: 'close-overlay' },
    ]);
  });

  it('after-delay on a board, open-url normalized, relativeTo an enclosing board', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        {
          op: 'add-interaction',
          ids: s.home.id,
          event: 'after-delay',
          destination: s.checkout.id,
          animation: { type: 'push', direction: 'left', duration: 200, easing: 'ease-in' },
        },
        { op: 'add-interaction', ids: s.button.id, action: 'open-url', url: ' penpot.app ' },
        {
          op: 'add-interaction',
          ids: s.icon.id,
          action: 'open-overlay',
          destination: s.menu.id,
          relativeTo: s.card.id,
          position: 'top-left',
        },
      ],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.home.id).interactions[0]).toMatchObject({
      eventType: 'after-delay',
      delay: 600,
      animation: { animationType: 'push', direction: 'left', duration: 200, easing: 'ease-in' },
    });
    expect(obj(post, s.p, s.button.id).interactions[0]).toEqual({
      eventType: 'click',
      actionType: 'open-url',
      url: 'http://penpot.app',
    });
    expect(obj(post, s.p, s.icon.id).interactions[0].positionRelativeTo).toBe(s.card.id);
  });

  it('refuses what Penpot does not allow', () => {
    const s = scene();
    const run = (op: Rec) => () => planEdit(s.f, { pageId: s.p, ops: [op as never] });
    fails(
      run({ op: 'add-interaction', ids: s.loose.id, destination: s.home.id }),
      /top level of the page/,
    );
    fails(
      run({
        op: 'add-interaction',
        ids: s.button.id,
        event: 'after-delay',
        destination: s.menu.id,
      }),
      /after-delay is only for boards/,
    );
    fails(
      run({ op: 'add-interaction', ids: s.button.id, destination: s.home.id }),
      /its own board/,
    );
    fails(
      run({ op: 'add-interaction', ids: s.button.id, destination: s.icon.id }),
      /must be a board/,
    );
    fails(run({ op: 'add-interaction', ids: s.home.id, destination: s.home.id }), /itself/);
    fails(run({ op: 'add-interaction', ids: s.button.id }), /navigate needs a destination/);
    fails(
      run({
        op: 'add-interaction',
        ids: s.button.id,
        action: 'open-overlay',
        destination: s.menu.id,
        animation: { type: 'push' },
      }),
      /push is for navigate only/,
    );
    fails(
      run({ op: 'add-interaction', ids: s.button.id, action: 'open-url', url: 'ftp://x' }),
      /not a valid http/,
    );
    fails(
      run({ op: 'add-interaction', ids: s.button.id, action: 'prev-screen', url: 'x.com' }),
      /url does not apply to prev-screen/,
    );
    fails(
      run({
        op: 'add-interaction',
        ids: s.button.id,
        action: 'open-overlay',
        destination: s.menu.id,
        relativeTo: s.checkout.id,
      }),
      /must be self, null \(auto\) or a board that encloses/,
    );
  });

  it('warns when navigating to a board hidden in view mode', () => {
    const s = scene();
    (s.f.data.pagesIndex[s.p]!.objects as Rec)[s.checkout.id].hideInViewer = true;
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'add-interaction', ids: s.button.id, destination: s.checkout.id }],
    });
    expect(plan.warnings.join('\n')).toMatch(/hidden in view mode/);
  });
});

describe('update / remove interaction', () => {
  function linked() {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        {
          op: 'add-interaction',
          ids: s.button.id,
          destination: s.checkout.id,
          preserveScroll: true,
        },
        { op: 'add-interaction', ids: s.button.id, event: 'mouse-enter', destination: s.menu.id },
      ],
    });
    return { ...s, f: roundTrip(s.f, plan) };
  }

  it('update keeps the fields the action still uses', () => {
    const s = linked();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'update-interaction', ids: s.button.id, index: 0, action: 'open-overlay' },
        { op: 'update-interaction', ids: s.button.id, index: -1, animation: { type: 'dissolve' } },
      ],
    });
    const post = roundTrip(s.f, plan);
    const [a, b] = obj(post, s.p, s.button.id).interactions;
    expect(a).toEqual({
      eventType: 'click',
      actionType: 'open-overlay',
      destination: s.checkout.id,
      overlayPosType: 'center',
      overlayPosition: { x: 0, y: 0 },
      positionRelativeTo: null,
    });
    expect(b.animation).toEqual({ animationType: 'dissolve', duration: 300, easing: 'linear' });
    fails(
      () =>
        planEdit(s.f, {
          pageId: s.p,
          ops: [{ op: 'update-interaction', ids: s.button.id, index: 5, event: 'click' }],
        }),
      /has 2 interaction\(s\); index 5/,
    );
  });

  it('a kept animation follows set-action-type: push goes off navigate, a slide keeps way / offset', () => {
    const s = scene();
    const linkedAnim = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [
          {
            op: 'add-interaction',
            ids: s.button.id,
            destination: s.checkout.id,
            animation: { type: 'push', direction: 'up' },
          },
          {
            op: 'add-interaction',
            ids: s.button.id,
            event: 'mouse-enter',
            destination: s.checkout.id,
            animation: { type: 'slide', direction: 'left', way: 'out', offsetEffect: true },
          },
        ],
      }),
    );
    const plan = planEdit(linkedAnim, {
      pageId: s.p,
      ops: [
        { op: 'update-interaction', ids: s.button.id, index: 0, action: 'open-overlay' },
        { op: 'update-interaction', ids: s.button.id, index: 1, action: 'toggle-overlay' },
      ],
    });
    expect(plan.warnings.join('\n')).toMatch(/animation push of "Buy" #0 dropped/);
    const post = roundTrip(linkedAnim, plan);
    const [a, b] = obj(post, s.p, s.button.id).interactions;
    expect(a.actionType).toBe('open-overlay');
    expect(a.animation).toBeUndefined();
    expect(b.actionType).toBe('toggle-overlay');
    expect(b.animation).toEqual({
      animationType: 'slide',
      duration: 300,
      easing: 'linear',
      direction: 'left',
      way: 'out',
      offsetEffect: true,
    });
    // back to navigate: the stored way / offset play again
    const back = roundTrip(
      post,
      planEdit(post, {
        pageId: s.p,
        ops: [{ op: 'update-interaction', ids: s.button.id, index: 1, action: 'navigate' }],
      }),
    );
    expect(obj(back, s.p, s.button.id).interactions[1].animation).toMatchObject({
      way: 'out',
      offsetEffect: true,
    });
    // an animation sent with the update is still checked
    fails(
      () =>
        planEdit(linkedAnim, {
          pageId: s.p,
          ops: [
            {
              op: 'update-interaction',
              ids: s.button.id,
              index: 0,
              action: 'open-overlay',
              animation: { type: 'push' },
            },
          ],
        }),
      /push is for navigate only/,
    );
  });

  it('manual overlay position starts centred over the layer’s board (calc-overlay-pos-initial)', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        // Buy is in Home (360×640), Menu is 200×300
        {
          op: 'add-interaction',
          ids: s.button.id,
          action: 'open-overlay',
          destination: s.menu.id,
          position: 'manual',
        },
        // Icon is in Card (300×200); y given
        {
          op: 'add-interaction',
          ids: s.icon.id,
          action: 'open-overlay',
          destination: s.menu.id,
          position: 'manual',
          y: 5,
        },
      ],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.button.id).interactions[0].overlayPosition).toEqual({ x: 80, y: 170 });
    expect(obj(post, s.p, s.icon.id).interactions[0].overlayPosition).toEqual({ x: 50, y: 5 });
  });

  it('a stale destination (open-url) is not a link: remove by destination and delete keep it', () => {
    const s = scene();
    const stale = {
      eventType: 'click',
      actionType: 'open-url',
      url: 'http://example.com',
      destination: s.checkout.id,
    };
    obj(s.f, s.p, s.button.id).interactions = [stale];
    const removed = planEdit(s.f, {
      pageId: s.p,
      ops: [{ op: 'remove-interaction', ids: s.button.id, destination: s.checkout.id }],
    });
    expect(removed.changes).toEqual([]);
    const del = planEdit(s.f, { pageId: s.p, ops: [{ op: 'delete', ids: s.checkout.id }] });
    const post = roundTrip(s.f, del);
    expect(obj(post, s.p, s.button.id).interactions).toEqual([stale]);
    expect(del.warnings.join('\n')).not.toMatch(/interaction/);
  });

  it('remove by index, by destination, all', () => {
    const s = linked();
    const one = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'remove-interaction', ids: s.button.id, index: 0 }],
      }),
    );
    expect(obj(one, s.p, s.button.id).interactions.map((i: Rec) => i.destination)).toEqual([
      s.menu.id,
    ]);
    const dest = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [{ op: 'remove-interaction', ids: s.button.id, destination: s.menu.id }],
      }),
    );
    expect(obj(dest, s.p, s.button.id).interactions).toHaveLength(1);
    const all = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'remove-interaction', ids: s.button.id }] }),
    );
    expect(obj(all, s.p, s.button.id).interactions).toEqual([]);
  });
});

describe('flows', () => {
  it('add (Flow N, one per board), rename, remove; undone exactly', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'add-flow', ids: [s.home.id, s.checkout.id] },
        { op: 'add-flow', ids: s.menu.id, name: 'Menu flow' },
        { op: 'rename-flow', ids: s.checkout.id, name: 'Buying' },
        { op: 'remove-flow', ids: s.home.id },
      ],
    });
    const post = roundTrip(s.f, plan);
    expect(
      flows(post, s.p)
        .map((f) => `${f.name}@${f.startingFrame}`)
        .sort(),
    ).toEqual([`Buying@${s.checkout.id}`, `Menu flow@${s.menu.id}`].sort());
    fails(
      () => planEdit(post, { pageId: s.p, ops: [{ op: 'add-flow', ids: s.menu.id }] }),
      /already starts flow "Menu flow"/,
    );
    fails(
      () => planEdit(post, { pageId: s.p, ops: [{ op: 'remove-flow', ids: s.home.id }] }),
      /no flow starts at "Home"; flows on this page: "(Buying|Menu flow)"/,
    );
    fails(
      () => planEdit(post, { pageId: s.p, ops: [{ op: 'add-flow', ids: s.button.id }] }),
      /must be a board/,
    );
  });

  it('deleting a board removes its flow, the interactions leading to it and its guides', () => {
    const s = scene();
    const linked = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [
          { op: 'add-interaction', ids: s.button.id, destination: s.checkout.id },
          { op: 'add-flow', ids: s.checkout.id },
        ],
      }),
    );
    const g = 'aaaaaaaa-0000-4000-8000-000000000001';
    page(linked, s.p).guides = {
      [g]: { id: g, axis: 'x', position: 520, frameId: s.checkout.id },
    };
    const plan = planEdit(linked, {
      pageId: s.p,
      ops: [{ op: 'delete', ids: s.checkout.id }],
    });
    const post = roundTrip(linked, plan);
    expect(obj(post, s.p, s.button.id).interactions).toEqual([]);
    expect(flows(post, s.p).map((f) => f.startingFrame)).toEqual([s.home.id]);
    expect(page(post, s.p).guides).toBeUndefined();
    expect(plan.warnings.join('\n')).toMatch(/flow "Flow 2" started at a deleted board: removed/);
    // the diff names the removed flow on the deleted board's line
    expect(plan.diff.find((d) => d.id === s.checkout.id)).toMatchObject({
      kind: 'deleted',
      attrs: ['flow "Flow 2" removed'],
    });
  });

  it('duplicating a board that starts a flow starts one at the copy and copies its guides', () => {
    const s = scene();
    const g = 'aaaaaaaa-0000-4000-8000-000000000002';
    page(s.f, s.p).guides = { [g]: { id: g, axis: 'x', position: 100, frameId: s.home.id } };
    const withFlow = roundTrip(
      s.f,
      planEdit(s.f, { pageId: s.p, ops: [{ op: 'add-flow', ids: s.home.id }] }),
    );
    const plan = planEdit(withFlow, {
      pageId: s.p,
      ops: [{ op: 'duplicate', ids: s.home.id }],
    });
    const post = roundTrip(withFlow, plan);
    const copy = plan.results[0]!.created[0]!;
    expect(
      flows(post, s.p)
        .map((f) => `${f.name}@${f.startingFrame === copy ? 'copy' : f.startingFrame}`)
        .sort(),
    ).toEqual([`Flow 1@${s.home.id}`, 'Flow 2@copy']);
    const guides = Object.values(page(post, s.p).guides) as Rec[];
    expect(guides.find((x) => x.frameId === copy)).toMatchObject({ axis: 'x', position: 510 });
  });
});

describe('exports and hideInViewer', () => {
  it('add-export goes first with Penpot defaults; remove by index / all; set replaces', () => {
    const s = scene();
    const plan = planEdit(s.f, {
      pageId: s.p,
      ops: [
        { op: 'add-export', ids: s.icon.id, type: 'svg' },
        { op: 'add-export', ids: s.icon.id, scale: 2, suffix: '@2x' },
      ],
    });
    const post = roundTrip(s.f, plan);
    expect(obj(post, s.p, s.icon.id).exports).toEqual([
      { type: 'png', scale: 2, suffix: '@2x' },
      { type: 'svg', scale: 1, suffix: '' },
    ]);
    const rm = roundTrip(
      post,
      planEdit(post, { pageId: s.p, ops: [{ op: 'remove-export', ids: s.icon.id, index: 1 }] }),
    );
    expect(obj(rm, s.p, s.icon.id).exports).toEqual([{ type: 'png', scale: 2, suffix: '@2x' }]);
    const none = roundTrip(
      post,
      planEdit(post, { pageId: s.p, ops: [{ op: 'remove-export', ids: s.icon.id }] }),
    );
    expect(obj(none, s.p, s.icon.id).exports).toEqual([]);
    const set = roundTrip(
      s.f,
      planEdit(s.f, {
        pageId: s.p,
        ops: [
          {
            op: 'set',
            ids: [s.home.id, s.button.id],
            props: { exports: [{ type: 'pdf' }], hideInViewer: true },
          },
        ],
      }),
    );
    expect(obj(set, s.p, s.home.id)).toMatchObject({
      exports: [{ type: 'pdf', scale: 1, suffix: '' }],
      hideInViewer: true,
    });
    expect(obj(set, s.p, s.button.id).hideInViewer).toBeUndefined();
    fails(
      () =>
        planEdit(s.f, {
          pageId: s.p,
          ops: [{ op: 'set', ids: s.home.id, props: { exports: [{ type: 'gif' as never }] } }],
        }),
      /exports\[0\]\.type: expected one of png/,
    );
  });
});

describe('normalizeUrl (Penpot normalize-url)', () => {
  it('adds http://, keeps https, refuses other schemes and blanks', () => {
    expect(normalizeUrl('example.com/a')).toBe('http://example.com/a');
    expect(normalizeUrl('https://x.org')).toBe('https://x.org');
    expect(normalizeUrl('localhost:3000')).toBe('http://localhost:3000');
    expect(normalizeUrl('mailto:a@b.c')).toBeUndefined();
    expect(normalizeUrl('javascript:alert(1)')).toBeUndefined();
    expect(normalizeUrl('a b.com')).toBeUndefined();
  });
});

describe('fixedScroll (Penpot "Fix when scrolling")', () => {
  it('is stored on a layer of a board; anywhere else it is stored and warned', () => {
    const f = makeFile();
    const p = f.pageId;
    const board = frame({ name: 'Screen', width: 400, height: 800 });
    const header = rect({ name: 'Header', parentId: board.id, frameId: board.id });
    const loose = rect({ name: 'Loose', x: 600 });
    seed(f, p, [board, header, loose]);
    const plan = planEdit(f, {
      pageId: p,
      ops: [{ op: 'set', ids: [header.id, loose.id], props: { fixedScroll: true } }],
    });
    const post = roundTrip(f, plan);
    expect(obj(post, p, header.id).fixedScroll).toBe(true);
    expect(obj(post, p, loose.id).fixedScroll).toBe(true);
    expect(plan.warnings.join('\n')).toMatch(
      /"Loose".*only takes effect on a layer directly inside a board.*not in a board/,
    );
    expect(plan.warnings.join('\n')).not.toMatch(/"Header"/);
    const off = roundTrip(
      post,
      planEdit(post, {
        pageId: p,
        ops: [{ op: 'set', ids: header.id, props: { fixedScroll: false } }],
      }),
    );
    expect(obj(off, p, header.id).fixedScroll).toBe(false);
  });
});
