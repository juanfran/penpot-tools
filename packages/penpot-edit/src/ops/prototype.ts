/**
 * Prototyping and export settings: interactions on layers, the page's flows
 * and a layer's export presets. Spec (read, re-implemented):
 * `common/types/shape/interactions.cljc` (schema, defaults, `set-*`
 * helpers, `valid-destination?`, `normalize-url`), `common/types/page.cljc`
 * (`valid-flow-starting-frame?`), the editor's
 * `data/workspace/interactions.cljs` (`add-interaction`, `remove-interaction`,
 * `add-flow`, `rename-flow`, `remove-flow`, the implicit flow of a first
 * interaction) and `ui/workspace/sidebar/options/menus/exports.cljs`.
 */
import type { Change } from '@penpot-tools/penpot-model';
import { ROOT_ID, type ShapeRecord } from '../apply/util.ts';
import { uniqueName } from '../pages/pages.ts';
import type { Uuid } from '../types.ts';
import type { PlanContext } from './context.ts';

type Rec = Record<string, unknown>;

export const EVENT_TYPES = [
  'click',
  'mouse-press',
  'mouse-over',
  'mouse-enter',
  'mouse-leave',
  'after-delay',
] as const;
export const ACTION_TYPES = [
  'navigate',
  'open-overlay',
  'toggle-overlay',
  'close-overlay',
  'prev-screen',
  'open-url',
] as const;
export const OVERLAY_POSITIONS = [
  'manual',
  'center',
  'top-left',
  'top-right',
  'top-center',
  'bottom-left',
  'bottom-right',
  'bottom-center',
] as const;
export const ANIMATION_TYPES = ['dissolve', 'slide', 'push'] as const;
export const EASINGS = ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out'] as const;
export const DIRECTIONS = ['right', 'left', 'up', 'down'] as const;
export const EXPORT_FORMATS = ['png', 'jpeg', 'webp', 'svg', 'pdf'] as const;

/** Penpot `default-delay`. */
const DEFAULT_DELAY = 600;
const DEFAULT_DURATION = 300;

/** An animation as edit ops take it (Penpot's `animation` map). */
export interface AnimationInput {
  type: (typeof ANIMATION_TYPES)[number];
  /** ms (default 300). */
  duration?: number;
  /** Default `linear`. */
  easing?: (typeof EASINGS)[number];
  /** slide / push (default `right`). */
  direction?: (typeof DIRECTIONS)[number];
  /** slide of a navigate: `in` (default) or `out`. */
  way?: 'in' | 'out';
  /** slide of a navigate: the current screen slides away too (default false). */
  offsetEffect?: boolean;
}

/** One interaction as edit ops take it and reads print it. */
export interface InteractionInput {
  /** Trigger (default `click`). `after-delay` only on boards. */
  event?: (typeof EVENT_TYPES)[number];
  /** after-delay: ms (default 600). */
  delay?: number;
  /** What it does (default `navigate`). */
  action?: (typeof ACTION_TYPES)[number];
  /** Board id or `$N`: navigate / overlays (required); close-overlay: the overlay to close (default: the one holding the layer). */
  destination?: string | null;
  /** open-url: the address (`example.com` gets `http://`). */
  url?: string;
  /** navigate: keep the scroll position. */
  preserveScroll?: boolean;
  /** Overlays: where it opens (default `center`). */
  position?: (typeof OVERLAY_POSITIONS)[number];
  /** Overlays, `position: manual`: offset of the overlay from the layer's board. */
  x?: number;
  y?: number;
  /** Overlays: `self`, an enclosing board's id, or null = auto (the screen). Manual positions are always relative to the layer. */
  relativeTo?: string | null;
  closeOnClickOutside?: boolean;
  backgroundOverlay?: boolean;
  /** null = none. Push only for navigate. */
  animation?: AnimationInput | null;
}

const INPUT_KEYS = new Set([
  'event',
  'delay',
  'action',
  'destination',
  'url',
  'preserveScroll',
  'position',
  'x',
  'y',
  'relativeTo',
  'closeOnClickOutside',
  'backgroundOverlay',
  'animation',
]);

/** Which input fields each action reads (besides event / delay / action). */
const ACTION_FIELDS: Record<string, readonly string[]> = {
  navigate: ['destination', 'preserveScroll', 'animation'],
  'open-overlay': [
    'destination',
    'position',
    'x',
    'y',
    'relativeTo',
    'closeOnClickOutside',
    'backgroundOverlay',
    'animation',
  ],
  'toggle-overlay': [
    'destination',
    'position',
    'x',
    'y',
    'relativeTo',
    'closeOnClickOutside',
    'backgroundOverlay',
    'animation',
  ],
  'close-overlay': ['destination', 'animation'],
  'prev-screen': [],
  'open-url': ['url'],
};

const isOverlay = (a: string) => a === 'open-overlay' || a === 'toggle-overlay';

/** Penpot `normalize-url`: trimmed, `http://` added when there is no scheme; only http(s) with a host. */
export function normalizeUrl(value: string): string | undefined {
  const v = value.trim();
  // a colon followed by a digit is a port (`localhost:3000`), not a scheme
  const explicit = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(v);
  if (explicit && !/^https?:\/\//i.test(v)) return undefined;
  const out = explicit ? v : `http://${v}`;
  if (/\s/.test(out)) return undefined;
  try {
    const u = new URL(out);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) return undefined;
  } catch {
    return undefined;
  }
  return out;
}

/** A layer that may hold interactions: a board, or anything inside a board (Penpot hides the prototype tab for top-level non-boards). */
function checkSource(ctx: PlanContext, id: Uuid): ShapeRecord {
  const s = ctx.need(id);
  if (s.type !== 'frame' && (s.frameId ?? ROOT_ID) === ROOT_ID)
    ctx.fail(
      `${ctx.describe(id)} is a ${String(s.type)} at the top level of the page: only boards and layers inside a board can have interactions (as in Penpot)`,
    );
  return s;
}

/** The boards that enclose `id` (nearest first). */
function enclosingBoards(ctx: PlanContext, id: Uuid): Uuid[] {
  return ctx.ancestors(id).filter((a) => a !== ROOT_ID && ctx.shape(a)?.type === 'frame');
}

/**
 * Stored interaction → input form (the vocabulary reads print and edit ops
 * take). `self` for a relative-to that is the layer itself.
 */
export function interactionToInput(i: Rec, sourceId?: string): InteractionInput {
  const out: Rec = {
    event: i['eventType'] ?? 'click',
    action: i['actionType'] ?? 'navigate',
  };
  const action = String(out['action']);
  if (out['event'] === 'after-delay') out['delay'] = i['delay'] ?? DEFAULT_DELAY;
  const fields = ACTION_FIELDS[action] ?? [];
  if (fields.includes('destination') && i['destination'] != null)
    out['destination'] = i['destination'];
  if (action === 'navigate' && i['preserveScroll'] === true) out['preserveScroll'] = true;
  if (action === 'open-url' && typeof i['url'] === 'string') out['url'] = i['url'];
  if (isOverlay(action)) {
    const pos = (i['overlayPosType'] as string | undefined) ?? 'center';
    out['position'] = pos;
    if (pos === 'manual') {
      const p = (i['overlayPosition'] as Rec | undefined) ?? {};
      out['x'] = Number(p['x'] ?? 0);
      out['y'] = Number(p['y'] ?? 0);
    } else if (i['positionRelativeTo'] != null) {
      out['relativeTo'] = i['positionRelativeTo'] === sourceId ? 'self' : i['positionRelativeTo'];
    }
    if (i['closeClickOutside'] === true) out['closeOnClickOutside'] = true;
    if (i['backgroundOverlay'] === true) out['backgroundOverlay'] = true;
  }
  const anim = i['animation'] as Rec | undefined;
  if (fields.includes('animation') && anim?.['animationType']) {
    const a: Rec = {
      type: anim['animationType'],
      duration: anim['duration'] ?? DEFAULT_DURATION,
      easing: anim['easing'] ?? 'linear',
    };
    if (anim['animationType'] !== 'dissolve' && anim['direction'])
      a['direction'] = anim['direction'];
    if (anim['animationType'] === 'slide' && action === 'navigate') {
      if (anim['way'] && anim['way'] !== 'in') a['way'] = anim['way'];
      if (anim['offsetEffect'] === true) a['offsetEffect'] = true;
    }
    out['animation'] = a;
  }
  return out as InteractionInput;
}

function oneOf<T extends string>(
  ctx: PlanContext,
  v: unknown,
  values: readonly T[],
  what: string,
): T {
  if (typeof v !== 'string' || !values.includes(v as T))
    ctx.fail(`${what}: expected one of ${values.join(', ')}, got ${JSON.stringify(v)}`);
  return v as T;
}

function nonNegInt(ctx: PlanContext, v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0)
    ctx.fail(`${what}: expected a whole number of ms >= 0, got ${JSON.stringify(v)}`);
  return v as number;
}

/**
 * Validate an interaction for layer `sourceId` and build what Penpot stores,
 * with the editor's defaults (`set-action-type`, `set-event-type`,
 * `set-animation-type`). `resolve` turns a destination / relative-to
 * reference (`$N`) into a layer id. Fields that the action does not use are
 * refused (Penpot keeps them stale; an agent sending one made a mistake).
 */
export function buildInteraction(
  ctx: PlanContext,
  sourceId: Uuid,
  input: InteractionInput,
  resolve: (ref: string) => Uuid,
): Rec {
  const src = checkSource(ctx, sourceId);
  if (!input || typeof input !== 'object') ctx.fail('expected interaction fields');
  const unknown = Object.keys(input).filter((k) => !INPUT_KEYS.has(k));
  if (unknown.length)
    ctx.fail(`unknown interaction field(s) ${unknown.join(', ')} (${[...INPUT_KEYS].join(', ')})`);
  const event = oneOf(ctx, input.event ?? 'click', EVENT_TYPES, 'event');
  const action = oneOf(ctx, input.action ?? 'navigate', ACTION_TYPES, 'action');
  const allowed = ACTION_FIELDS[action]!;
  const stray = Object.keys(input).filter(
    (k) =>
      !['event', 'action', 'delay'].includes(k) &&
      !allowed.includes(k) &&
      (input as Rec)[k] !== undefined,
  );
  if (stray.length)
    ctx.fail(
      `${stray.join(', ')} ${stray.length > 1 ? 'do' : 'does'} not apply to ${action}${allowed.length ? ` (it takes ${allowed.join(', ')})` : ''}`,
    );
  const out: Rec = { eventType: event, actionType: action };
  // event
  if (event === 'after-delay') {
    if (src.type !== 'frame')
      ctx.fail(
        `event after-delay is only for boards (${ctx.describe(sourceId)} is a ${String(src.type)}), as in Penpot`,
      );
    out['delay'] = input.delay === undefined ? DEFAULT_DELAY : nonNegInt(ctx, input.delay, 'delay');
  } else if (input.delay !== undefined) ctx.fail('delay applies to event after-delay only');

  // destination
  if (allowed.includes('destination')) {
    const raw = input.destination;
    if (raw == null) {
      if (action !== 'close-overlay')
        ctx.fail(
          `${action} needs a destination: the id of a board on this page (Penpot stores none, and the interaction does nothing)`,
        );
    } else {
      if (typeof raw !== 'string') ctx.fail('destination: expected a board id');
      const dest = resolve(raw);
      const d = ctx.shape(dest);
      if (!d || dest === ROOT_ID)
        ctx.fail(`destination ${raw}: no such layer on page "${ctx.pageName()}"`);
      if (d!.type !== 'frame')
        ctx.fail(
          `destination ${ctx.describe(dest)} is a ${String(d!.type)}: the destination must be a board`,
        );
      if (dest === sourceId) ctx.fail(`destination: a board cannot lead to itself`);
      if (dest === src.frameId)
        ctx.fail(
          `destination ${ctx.describe(dest)} is the board that holds ${ctx.describe(sourceId)}: a layer cannot lead to its own board (Penpot's rule)`,
        );
      out['destination'] = dest;
      if (action === 'navigate' && d!['hideInViewer'] === true)
        ctx.warn(
          `${ctx.describe(dest)} is hidden in view mode (hideInViewer): navigating to it shows the first board instead; set it to show (edit set {hideInViewer:false})`,
        );
    }
  }
  if (action === 'navigate') out['preserveScroll'] = input.preserveScroll === true;
  if (action === 'open-url') {
    if (typeof input.url !== 'string' || !input.url.trim())
      ctx.fail('open-url needs a url (http or https)');
    const url = normalizeUrl(input.url);
    if (!url)
      ctx.fail(
        `url ${JSON.stringify(input.url)} is not a valid http(s) address (Penpot rejects it too)`,
      );
    out['url'] = url;
  }
  if (isOverlay(action)) {
    const pos = oneOf(ctx, input.position ?? 'center', OVERLAY_POSITIONS, 'position');
    out['overlayPosType'] = pos;
    const hasXY = input.x !== undefined || input.y !== undefined;
    if (pos === 'manual') {
      for (const k of ['x', 'y'] as const)
        if (input[k] !== undefined && (typeof input[k] !== 'number' || !Number.isFinite(input[k])))
          ctx.fail(`${k}: expected a number`);
      // Penpot `calc-overlay-pos-initial`: centred over the layer's board
      const centre = manualStart(ctx, src, out['destination'] as Uuid | undefined);
      out['overlayPosition'] = { x: input.x ?? centre.x, y: input.y ?? centre.y };
      // manual positions are relative to the layer (the editor sets it, the viewer forces it)
      if (input.relativeTo != null && input.relativeTo !== 'self' && input.relativeTo !== sourceId)
        ctx.fail('relativeTo: a manual position is always relative to the layer itself (self)');
      out['positionRelativeTo'] = sourceId;
    } else {
      if (hasXY) ctx.fail('x / y apply to position manual only');
      out['overlayPosition'] = { x: 0, y: 0 };
      const rel = input.relativeTo;
      if (rel == null) out['positionRelativeTo'] = null;
      else if (rel === 'self') out['positionRelativeTo'] = sourceId;
      else {
        if (typeof rel !== 'string') ctx.fail('relativeTo: expected self, a board id or null');
        const r = resolve(rel);
        if (r !== sourceId && !enclosingBoards(ctx, sourceId).includes(r))
          ctx.fail(
            `relativeTo ${rel}: must be self, null (auto) or a board that encloses ${ctx.describe(sourceId)}${
              enclosingBoards(ctx, sourceId).length
                ? ` (${enclosingBoards(ctx, sourceId)
                    .map((b) => `${ctx.describe(b)} ${b}`)
                    .join(', ')})`
                : ''
            }`,
          );
        out['positionRelativeTo'] = r;
      }
    }
    if (input.closeOnClickOutside !== undefined)
      out['closeClickOutside'] = input.closeOnClickOutside === true;
    if (input.backgroundOverlay !== undefined)
      out['backgroundOverlay'] = input.backgroundOverlay === true;
  }
  if (allowed.includes('animation') && input.animation != null)
    out['animation'] = buildAnimation(ctx, action, input.animation);
  return out;
}

/**
 * Penpot `calc-overlay-pos-initial`: a manual overlay starts centred over the
 * layer's board (the layer itself when it is a board), as an offset from that
 * board's corner.
 */
function manualStart(ctx: PlanContext, src: ShapeRecord, dest: Uuid | undefined): Pt {
  const d = dest ? ctx.shape(dest) : undefined;
  const orig = src.type === 'frame' ? src : ctx.shape(src.frameId as Uuid);
  if (!d || !orig) return { x: 0, y: 0 };
  const size = (s: ShapeRecord) => {
    const r = s['selrect'] as { width?: number; height?: number } | undefined;
    return { w: Number(r?.width ?? s['width'] ?? 0), h: Number(r?.height ?? s['height'] ?? 0) };
  };
  const o = size(orig);
  const t = size(d);
  return { x: (o.w - t.w) / 2, y: (o.h - t.h) / 2 };
}

type Pt = { x: number; y: number };

function buildAnimation(ctx: PlanContext, action: string, a: AnimationInput): Rec {
  if (typeof a !== 'object') ctx.fail('animation: expected {type, duration?, easing?, …} or null');
  const extra = Object.keys(a).filter(
    (k) => !['type', 'duration', 'easing', 'direction', 'way', 'offsetEffect'].includes(k),
  );
  if (extra.length) ctx.fail(`animation: unknown field(s) ${extra.join(', ')}`);
  const type = oneOf(ctx, a.type, ANIMATION_TYPES, 'animation.type');
  if (type === 'push' && action !== 'navigate')
    ctx.fail('animation push is for navigate only (Penpot forbids it on overlays)');
  const out: Rec = {
    animationType: type,
    duration:
      a.duration === undefined
        ? DEFAULT_DURATION
        : nonNegInt(ctx, a.duration, 'animation.duration'),
    easing: oneOf(ctx, a.easing ?? 'linear', EASINGS, 'animation.easing'),
  };
  if (type === 'dissolve') {
    if (a.direction !== undefined || a.way !== undefined || a.offsetEffect !== undefined)
      ctx.fail('animation dissolve takes duration and easing only');
    return out;
  }
  out['direction'] = oneOf(ctx, a.direction ?? 'right', DIRECTIONS, 'animation.direction');
  if (type === 'push') {
    if (a.way !== undefined || a.offsetEffect !== undefined)
      ctx.fail('animation push takes duration, easing and direction');
    return out;
  }
  // slide: the schema wants way and offset-effect even where the viewer ignores them (overlays)
  if (action !== 'navigate' && (a.way !== undefined || a.offsetEffect !== undefined))
    ctx.fail('animation.way / offsetEffect apply to a slide of navigate only');
  out['way'] = oneOf(ctx, a.way ?? 'in', ['in', 'out'] as const, 'animation.way');
  if (a.offsetEffect !== undefined && typeof a.offsetEffect !== 'boolean')
    ctx.fail('animation.offsetEffect: expected a boolean');
  out['offsetEffect'] = a.offsetEffect === true;
  return out;
}

const interactionsOf = (s: ShapeRecord | undefined): Rec[] =>
  Array.isArray(s?.['interactions']) ? (s!['interactions'] as unknown as Rec[]) : [];

/**
 * Penpot `has-destination`: the actions whose `destination` means something.
 * Another action can carry a stale one (Penpot keeps it when the action
 * changes); it leads nowhere.
 */
export function hasDestination(i: Rec): boolean {
  return ['navigate', 'open-overlay', 'toggle-overlay', 'close-overlay'].includes(
    String(i['actionType']),
  );
}

/** Penpot `flow-origin?` / `destination?`: an interaction that starts or continues a flow. */
const flowOrigin = (i: Rec) => hasDestination(i) && i['destination'] != null;

function flowsOf(ctx: PlanContext): Rec[] {
  const page = ctx.work.data.pagesIndex[ctx.pageId] as unknown as Rec;
  return Object.values((page['flows'] ?? {}) as Record<string, Rec>);
}

/** Penpot `get-root-frame`: the top-level board holding `id` (undefined at the page root). */
function rootBoard(ctx: PlanContext, id: Uuid): Uuid | undefined {
  let cur = ctx.shape(id);
  if (cur && cur.type !== 'frame') cur = ctx.shape(cur.frameId as Uuid);
  while (cur && cur.id !== ROOT_ID) {
    if (cur.type === 'frame' && (cur.frameId ?? ROOT_ID) === ROOT_ID) return cur.id as Uuid;
    cur = ctx.shape(cur.frameId as Uuid);
  }
  return undefined;
}

/** Penpot `connected-frame?`: the board (or a layer in it) starts a flow link, or one leads to it. */
function connected(ctx: PlanContext, boardId: Uuid): boolean {
  for (const id of [boardId, ...ctx.descendants(boardId)])
    if (interactionsOf(ctx.shape(id)).some(flowOrigin)) return true;
  for (const s of Object.values(ctx.objects()))
    if (
      interactionsOf(s).some(
        (i) => flowOrigin(i) && (i['destination'] as string | undefined) === boardId,
      )
    )
      return true;
  return false;
}

function newFlow(ctx: PlanContext, boardId: Uuid, name?: string): Rec {
  const used = new Set(flowsOf(ctx).map((f) => String(f['name'])));
  const flowName = name ?? uniqueName('Flow', used, (n) => ` ${n}`, true);
  const id = ctx.newId();
  const flow = { id, name: flowName, startingFrame: boardId };
  ctx.emit({ type: 'set-flow', pageId: ctx.pageId, id, params: flow } as Change);
  return flow;
}

/**
 * `add-interaction`: appended to each layer. As the editor: the destination
 * is shown in view mode unless hidden on purpose (`show-in-viewer`), and the
 * first link of a top-level board that is in no flow yet starts one there
 * (`Flow N`).
 */
export function addInteraction(
  ctx: PlanContext,
  ids: Uuid[],
  input: InteractionInput,
  resolve: (ref: string) => Uuid,
): void {
  for (const id of ids) {
    const inter = buildInteraction(ctx, id, input, resolve);
    // decided on the page before the interaction is added (the editor's `state`)
    const root = flowOrigin(inter) ? rootBoard(ctx, id) : undefined;
    const implicitFlow =
      root !== undefined &&
      !connected(ctx, root) &&
      !flowsOf(ctx).some((f) => f['startingFrame'] === root);
    ctx.mod(id, { interactions: [...interactionsOf(ctx.shape(id)), inter] });
    const dest = inter['destination'] as Uuid | undefined;
    // `show-in-viewer`: drops a `false` flag, keeps an explicit `true`
    if (dest && ctx.shape(dest)?.['hideInViewer'] === false) ctx.mod(dest, { hideInViewer: null });
    if (implicitFlow) {
      const f = newFlow(ctx, root!);
      ctx.warn(
        `flow "${String(f['name'])}" now starts at ${ctx.describe(root!)} (Penpot starts one with the first link of a board in no flow); rename-flow / remove-flow to change it`,
      );
    }
  }
}

function indexIn(ctx: PlanContext, id: Uuid, list: Rec[], index: unknown): number {
  if (typeof index !== 'number' || !Number.isInteger(index))
    ctx.fail('index: expected a whole number (0 = first interaction)');
  const i = (index as number) < 0 ? list.length + (index as number) : (index as number);
  if (i < 0 || i >= list.length)
    ctx.fail(
      `${ctx.describe(id)} has ${list.length} interaction(s); index ${String(index)} is out of range`,
    );
  return i;
}

/** `update-interaction`: the interaction at `index` with these fields changed (the others kept when the action still uses them). */
export function updateInteraction(
  ctx: PlanContext,
  ids: Uuid[],
  index: number,
  fields: InteractionInput,
  resolve: (ref: string) => Uuid,
): void {
  for (const id of ids) {
    const list = interactionsOf(ctx.need(id));
    const i = indexIn(ctx, id, list, index);
    const cur = interactionToInput(list[i]!, id) as Rec;
    const merged: Rec = { ...cur, ...fields };
    // an explicit change of action keeps only what the new action uses
    const action = String(merged['action']);
    const keep = ACTION_FIELDS[action] ?? [];
    for (const k of Object.keys(cur))
      if (!(k in fields) && !['event', 'action', 'delay'].includes(k) && !keep.includes(k))
        delete merged[k];
    if (merged['event'] !== 'after-delay' && !('delay' in fields)) delete merged['delay'];
    // a change of position resets manual x/y and relative-to unless given
    if ('position' in fields && fields.position !== 'manual') {
      if (!('x' in fields)) delete merged['x'];
      if (!('y' in fields)) delete merged['y'];
    }
    if (fields.position === 'manual' && !('relativeTo' in fields)) delete merged['relativeTo'];
    // an animation kept from before follows Penpot's `set-action-type`: one
    // the new action does not allow (push off navigate) goes; a slide keeps
    // its stored way / offset-effect (only a navigate plays them)
    const stored = list[i]!['animation'] as Rec | undefined;
    const carried = !('animation' in fields) && merged['animation'] != null ? stored : undefined;
    if (carried) {
      if (carried['animationType'] === 'push' && action !== 'navigate') {
        delete merged['animation'];
        ctx.warn(
          `animation push of ${ctx.describe(id)} #${i} dropped: ${action} cannot push (as Penpot)`,
        );
      } else if (carried['animationType'] === 'slide') {
        const { way: _w, offsetEffect: _o, ...rest } = merged['animation'] as Rec;
        void _w;
        void _o;
        merged['animation'] = rest;
      }
    }
    for (const [k, v] of Object.entries(merged)) if (v === undefined) delete merged[k];
    const inter = buildInteraction(ctx, id, merged as InteractionInput, resolve);
    const anim = inter['animation'] as Rec | undefined;
    if (carried?.['animationType'] === 'slide' && anim?.['animationType'] === 'slide') {
      if (carried['way'] !== undefined) anim['way'] = carried['way'];
      if (carried['offsetEffect'] !== undefined) anim['offsetEffect'] = carried['offsetEffect'];
    }
    const next = [...list];
    next[i] = inter;
    ctx.mod(id, { interactions: next });
    const dest = inter['destination'] as Uuid | undefined;
    if (dest && ctx.shape(dest)?.['hideInViewer'] === false) ctx.mod(dest, { hideInViewer: null });
  }
}

/** `remove-interaction`: by index, those leading to `destination`, or all. */
export function removeInteraction(
  ctx: PlanContext,
  ids: Uuid[],
  opts: { index?: number; destination?: Uuid },
): void {
  if (opts.index !== undefined && opts.destination !== undefined)
    ctx.fail('give index or destination, not both (neither = all)');
  for (const id of ids) {
    const list = interactionsOf(ctx.need(id));
    if (!list.length) {
      if (opts.index !== undefined) ctx.fail(`${ctx.describe(id)} has no interactions`);
      continue;
    }
    let next: Rec[];
    if (opts.index !== undefined) {
      const i = indexIn(ctx, id, list, opts.index);
      next = list.filter((_, k) => k !== i);
    } else if (opts.destination !== undefined) {
      next = list.filter((x) => !(hasDestination(x) && x['destination'] === opts.destination));
    } else next = [];
    if (next.length !== list.length) ctx.mod(id, { interactions: next });
  }
}

// ---------------------------------------------------------------------------
// flows
// ---------------------------------------------------------------------------

function flowAt(ctx: PlanContext, boardId: Uuid): Rec | undefined {
  return flowsOf(ctx).find((f) => f['startingFrame'] === boardId);
}

function flowList(ctx: PlanContext): string {
  const fl = flowsOf(ctx);
  return fl.length
    ? `flows on this page: ${fl.map((f) => `"${String(f['name'])}" → ${ctx.describe(f['startingFrame'] as Uuid)} ${String(f['startingFrame'])}`).join(', ')}`
    : 'this page has no flows';
}

function needBoard(ctx: PlanContext, id: Uuid, what: string): ShapeRecord {
  const s = ctx.need(id);
  if (s.type !== 'frame')
    ctx.fail(`${ctx.describe(id)} is a ${String(s.type)}: ${what} must be a board`);
  return s;
}

function checkFlowName(ctx: PlanContext, name: unknown, except?: unknown): string {
  if (typeof name !== 'string' || !name.trim()) ctx.fail('name: expected a non-empty flow name');
  const n = (name as string).trim();
  if (flowsOf(ctx).some((f) => f['name'] === n && f['id'] !== except))
    ctx.warn(`another flow on this page is already called "${n}"`);
  return n;
}

/** `add-flow`: a flow starting at each board (`valid-flow-starting-frame?`: one flow per board). */
export function addFlow(ctx: PlanContext, ids: Uuid[], name?: string): void {
  if (name !== undefined && ids.length > 1)
    ctx.fail('name: give one board per add-flow when naming it (the default names are Flow 1, 2…)');
  for (const id of ids) {
    const s = needBoard(ctx, id, 'a flow start');
    const at = flowAt(ctx, id);
    if (at)
      ctx.fail(
        `${ctx.describe(id)} already starts flow "${String(at['name'])}" (one flow per board, as Penpot)`,
      );
    if (s['hideInViewer'] === true)
      ctx.warn(
        `${ctx.describe(id)} is hidden in view mode (hideInViewer): the flow would open on the first board; set {hideInViewer:false}`,
      );
    newFlow(ctx, id, name === undefined ? undefined : checkFlowName(ctx, name));
  }
}

export function renameFlow(ctx: PlanContext, ids: Uuid[], name: string): void {
  if (ids.length !== 1) ctx.fail('rename-flow takes the one board the flow starts at');
  const id = ids[0]!;
  const f = flowAt(ctx, id);
  if (!f) ctx.fail(`no flow starts at ${ctx.describe(id)}; ${flowList(ctx)}`);
  const n = checkFlowName(ctx, name, f!['id']);
  if (n === f!['name']) return;
  ctx.emit({
    type: 'set-flow',
    pageId: ctx.pageId,
    id: f!['id'] as Uuid,
    params: { ...f!, name: n },
  } as Change);
}

export function removeFlow(ctx: PlanContext, ids: Uuid[]): void {
  for (const id of ids) {
    const f = flowAt(ctx, id);
    if (!f) ctx.fail(`no flow starts at ${ctx.describe(id)}; ${flowList(ctx)}`);
    ctx.emit({
      type: 'set-flow',
      pageId: ctx.pageId,
      id: f!['id'] as Uuid,
      params: null,
    } as Change);
  }
}

/** What deleting some layers takes with it (Penpot `generate-delete-shapes`). */
export interface DeleteCleanup {
  /** Layers left with fewer interactions: those leading to a deleted layer are gone. */
  interactions: Array<{ id: Uuid; interactions: Rec[]; removed: number }>;
  /** Flows starting at a deleted board. */
  flows: Rec[];
  /** Guides on a deleted board. */
  guides: Rec[];
}

/**
 * The cleanup a delete needs, from the page as it is before the delete:
 * `deleted` is every layer that goes (descendants included). As the
 * editor's `generate-delete-shapes`: interactions whose action has a
 * destination (`has-destination`) leading to a deleted layer go (a stale
 * destination on an open-url stays), flows starting at a deleted board go,
 * guides on one go. Shared by every delete path (edit, markup prune).
 */
export function deleteCleanupOf(page: unknown, deleted: ReadonlySet<string>): DeleteCleanup {
  const p = (page ?? {}) as Rec;
  const objects = (p['objects'] ?? {}) as Record<string, Rec>;
  const interactions: DeleteCleanup['interactions'] = [];
  for (const [id, o] of Object.entries(objects)) {
    if (deleted.has(id)) continue;
    const list = o['interactions'];
    if (!Array.isArray(list)) continue;
    const keep = (list as Rec[]).filter(
      (i) => !(hasDestination(i) && deleted.has(String(i['destination']))),
    );
    if (keep.length !== list.length)
      interactions.push({ id: id as Uuid, interactions: keep, removed: list.length - keep.length });
  }
  const flows = Object.values((p['flows'] ?? {}) as Record<string, Rec>).filter((f) =>
    deleted.has(String(f['startingFrame'])),
  );
  const guides = Object.values((p['guides'] ?? {}) as Record<string, Rec>).filter(
    (g) => g['frameId'] != null && deleted.has(String(g['frameId'])),
  );
  return { interactions, flows, guides };
}

/**
 * The page-level changes of a cleanup (`set-flow` / `set-guide` to nil) and
 * its warnings; `describe` names a layer. Interactions are left to the
 * caller (a mod-obj on each layer).
 */
export function deleteCleanupPageChanges(
  pageId: Uuid,
  c: DeleteCleanup,
  describe: (id: Uuid) => string,
): { changes: Change[]; warnings: string[] } {
  const changes: Change[] = [];
  const warnings: string[] = [];
  for (const x of c.interactions)
    warnings.push(
      `removed ${x.removed} interaction(s) of ${describe(x.id)} that led to a deleted board (as Penpot)`,
    );
  for (const f of c.flows) {
    changes.push({ type: 'set-flow', pageId, id: f['id'] as Uuid, params: null } as Change);
    warnings.push(`flow "${String(f['name'])}" started at a deleted board: removed (as Penpot)`);
  }
  for (const g of c.guides)
    changes.push({ type: 'set-guide', pageId, id: g['id'] as Uuid, params: null } as Change);
  if (c.guides.length)
    warnings.push(`${c.guides.length} guide(s) of a deleted board removed (as Penpot)`);
  return { changes, warnings };
}

/** {@link deleteCleanupOf} applied in a plan: `deleted` is every layer that goes. */
export function applyDeleteCleanup(ctx: PlanContext, deleted: ReadonlySet<Uuid>): void {
  const c = deleteCleanupOf(ctx.work.data.pagesIndex[ctx.pageId], deleted);
  for (const x of c.interactions) ctx.mod(x.id, { interactions: x.interactions });
  const { changes, warnings } = deleteCleanupPageChanges(ctx.pageId, c, (id) => ctx.describe(id));
  for (const ch of changes) ctx.emit(ch);
  for (const w of warnings) ctx.warn(w);
}

/**
 * Duplicating a board that starts a flow starts a new one at the copy, and
 * its guides are copied, offset with it (`generate-duplicate-flows`,
 * `generate-duplicate-guides`).
 */
export function duplicatePageEntries(
  ctx: PlanContext,
  source: Uuid,
  copy: Uuid,
  dx: number,
  dy: number,
): void {
  if (ctx.shape(source)?.type !== 'frame') return;
  const f = flowAt(ctx, source);
  if (f) {
    const nf = newFlow(ctx, copy);
    ctx.warn(
      `flow "${String(nf['name'])}" starts at the copy of ${ctx.describe(source)} (as Penpot)`,
    );
  }
  const page = ctx.work.data.pagesIndex[ctx.pageId] as unknown as Rec;
  for (const g of Object.values((page['guides'] ?? {}) as Record<string, Rec>)) {
    if (g['frameId'] !== source) continue;
    const id = ctx.newId();
    const position = (g['position'] as number) + (g['axis'] === 'x' ? dx : dy);
    ctx.emit({
      type: 'set-guide',
      pageId: ctx.pageId,
      id,
      params: { id, axis: g['axis'], position, frameId: copy },
    } as Change);
  }
}

// ---------------------------------------------------------------------------
// exports
// ---------------------------------------------------------------------------

export interface ExportInput {
  /** Default `png`. */
  type?: (typeof EXPORT_FORMATS)[number];
  /** Default 1. */
  scale?: number;
  /** File name suffix (default ""). */
  suffix?: string;
}

/** One export preset, with the editor's defaults (`{:type :png :scale 1 :suffix ""}`). */
export function buildExport(ctx: PlanContext, e: ExportInput, what = 'export'): Rec {
  if (!e || typeof e !== 'object' || Array.isArray(e))
    ctx.fail(`${what}: expected {type, scale, suffix}`);
  const extra = Object.keys(e).filter((k) => !['type', 'scale', 'suffix'].includes(k));
  if (extra.length) ctx.fail(`${what}: unknown field(s) ${extra.join(', ')} (type, scale, suffix)`);
  const type = oneOf(ctx, e.type ?? 'png', EXPORT_FORMATS, `${what}.type`);
  const scale = e.scale ?? 1;
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0)
    ctx.fail(`${what}.scale: expected a number > 0`);
  const suffix = e.suffix ?? '';
  if (typeof suffix !== 'string') ctx.fail(`${what}.suffix: expected a string`);
  if ((type === 'svg' || type === 'pdf') && scale !== 1)
    ctx.warn(`${what}: ${type} exports are vectors; Penpot ignores their scale`);
  return { type, scale, suffix };
}

const exportsOf = (s: ShapeRecord | undefined): Rec[] =>
  Array.isArray(s?.['exports']) ? (s!['exports'] as unknown as Rec[]) : [];

/** `add-export`: put first in the list, as the editor's "+" does. */
export function addExport(ctx: PlanContext, ids: Uuid[], e: ExportInput): void {
  const preset = buildExport(ctx, e);
  for (const id of ids) ctx.mod(id, { exports: [preset, ...exportsOf(ctx.need(id))] });
}

/** `remove-export`: one by index, else all of them (the editor's remove-all leaves `[]`). */
export function removeExport(ctx: PlanContext, ids: Uuid[], index?: number): void {
  for (const id of ids) {
    const list = exportsOf(ctx.need(id));
    if (index === undefined) {
      if (list.length) ctx.mod(id, { exports: [] });
      continue;
    }
    if (typeof index !== 'number' || !Number.isInteger(index))
      ctx.fail('index: expected a whole number (0 = first export)');
    const i = index < 0 ? list.length + index : index;
    if (i < 0 || i >= list.length)
      ctx.fail(`${ctx.describe(id)} has ${list.length} export(s); index ${index} is out of range`);
    ctx.mod(id, { exports: list.filter((_, k) => k !== i) });
  }
}
