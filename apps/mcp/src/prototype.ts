/**
 * Prototype and export settings in reads: the `## Prototype` section of
 * `get_html` (which element navigates where, opens which overlay; the page's
 * flows; export presets) and the overview's compact per-layer fields. Printed
 * in the vocabulary the `edit` ops take (`penpot://guide/prototype`).
 */
import {
  hasDestination,
  interactionToInput,
  type InteractionInput,
  ROOT_ID,
} from '@penpot-tools/penpot-edit';

type Rec = Record<string, unknown>;
type Objects = Record<string, Rec | undefined>;

/** Lines of the section past which it is cut (a page can hold hundreds of links). */
const MAX_LINES = 60;

export interface Flow {
  id: string;
  name: string;
  startingFrame: string;
}

export function flowsOf(page: unknown): Flow[] {
  const map = ((page as Rec | undefined)?.['flows'] ?? {}) as Record<string, Flow>;
  return Object.values(map).sort((a, b) => a.name.localeCompare(b.name));
}

const interactionsOf = (s: Rec | undefined): Rec[] =>
  Array.isArray(s?.['interactions']) ? (s!['interactions'] as Rec[]) : [];

const exportsOf = (s: Rec | undefined): Rec[] =>
  Array.isArray(s?.['exports']) ? (s!['exports'] as Rec[]) : [];

const nameOf = (objects: Objects, id: unknown) =>
  `"${String(objects[String(id)]?.['name'] ?? '?')}"`;

/** `png@2x`, `svg`, `png@1x "-dark"`. */
export function exportLabel(e: Rec): string {
  const type = String(e['type'] ?? 'png');
  const scale = Number(e['scale'] ?? 1);
  const vector = type === 'svg' || type === 'pdf';
  const suffix = typeof e['suffix'] === 'string' && e['suffix'] ? ` "${e['suffix']}"` : '';
  return `${type}${vector ? '' : `@${scale}x`}${suffix}`;
}

/**
 * One interaction, compact: `click → navigate "Checkout" (id) · dissolve
 * 300ms`. `ids: false` leaves the destination id out (overview).
 */
export function describeInteraction(
  objects: Objects,
  i: Rec,
  sourceId: string,
  opts: { ids?: boolean } = {},
): string {
  const v: InteractionInput = interactionToInput(i, sourceId);
  const ids = opts.ids !== false;
  const trigger = v.event === 'after-delay' ? `after ${v.delay}ms` : v.event;
  const parts: string[] = [`${trigger} → ${v.action}`];
  if (v.destination) {
    const exists = !!objects[v.destination];
    parts.push(
      exists
        ? `${nameOf(objects, v.destination)}${ids ? ` (${v.destination})` : ''}`
        : `missing board ${v.destination}`,
    );
  } else if (v.action === 'close-overlay') parts.push('(its own overlay)');
  else if (v.action === 'navigate' || v.action === 'open-overlay' || v.action === 'toggle-overlay')
    parts.push('(no destination: does nothing)');
  if (v.url) parts.push(v.url);
  const extra: string[] = [];
  if (v.position) {
    if (v.position === 'manual') extra.push(`at ${v.x},${v.y}`);
    else extra.push(v.position);
    if (v.relativeTo)
      extra.push(`relative to ${v.relativeTo === 'self' ? 'self' : nameOf(objects, v.relativeTo)}`);
  }
  if (v.closeOnClickOutside) extra.push('closes on click outside');
  if (v.backgroundOverlay) extra.push('background overlay');
  if (v.preserveScroll) extra.push('keeps scroll');
  if (v.animation) {
    const a = v.animation;
    extra.push(
      [
        a.type,
        a.direction,
        a.way === 'out' ? 'out' : '',
        `${a.duration}ms`,
        a.easing !== 'linear' ? a.easing : '',
        a.offsetEffect ? 'offset' : '',
      ]
        .filter(Boolean)
        .join(' '),
    );
  }
  return `${parts.join(' ')}${extra.length ? ` · ${extra.join(', ')}` : ''}`;
}

function under(objects: Objects, rootId: string | undefined): Set<string> | undefined {
  if (!rootId) return undefined;
  const out = new Set<string>();
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    for (const c of (objects[id]?.['shapes'] as string[] | undefined) ?? []) stack.push(c);
  }
  return out;
}

/** Layer order of the page (parents first), for stable output. */
function documentOrder(objects: Objects): string[] {
  const out: string[] = [];
  const walk = (id: string) => {
    for (const c of (objects[id]?.['shapes'] as string[] | undefined) ?? []) {
      out.push(c);
      walk(c);
    }
  };
  walk(ROOT_ID);
  return out;
}

/**
 * `## Prototype` for get_html: flows, each layer's interactions (with its
 * class when the code has one), links into the scoped layer from outside,
 * export presets. Empty string when there is none of it.
 */
export function prototypeSection(
  page: unknown,
  opts: { scopeId?: string; classByShapeId?: Record<string, string> } = {},
): string {
  const objects = ((page as Rec | undefined)?.['objects'] ?? {}) as Objects;
  const scope = under(objects, opts.scopeId);
  const inScope = (id: string) => !scope || scope.has(id);
  const cls = opts.classByShapeId ?? {};
  const who = (id: string) => {
    const s = objects[id];
    const c = cls[id];
    return `${c ? `\`.${c}\` ` : ''}${nameOf(objects, id)}${s?.['type'] === 'frame' ? ' (board)' : ''} ${id}`;
  };
  const lines: string[] = [];
  const flows = flowsOf(page).filter((f) => inScope(f.startingFrame));
  if (flows.length)
    lines.push(
      `Flows: ${flows.map((f) => `"${f.name}" starts at ${nameOf(objects, f.startingFrame)} ${f.startingFrame}`).join('; ')}`,
    );
  const order = documentOrder(objects);
  const links: string[] = [];
  const incoming: string[] = [];
  const exports: string[] = [];
  for (const id of order) {
    const s = objects[id];
    const list = interactionsOf(s);
    if (inScope(id)) {
      list.forEach((i, k) =>
        links.push(`- ${who(id)} #${k}: ${describeInteraction(objects, i, id)}`),
      );
      const ex = exportsOf(s);
      if (ex.length) exports.push(`- ${who(id)}: ${ex.map(exportLabel).join(', ')}`);
    } else if (scope) {
      for (const i of list) {
        const d = i['destination'];
        // a stale destination (open-url, prev-screen) leads nowhere
        if (typeof d === 'string' && scope.has(d) && hasDestination(i))
          incoming.push(`- ${who(id)}: ${describeInteraction(objects, i, id, { ids: false })}`);
      }
    }
  }
  if (links.length)
    lines.push('Interactions (`#k` = index for update/remove-interaction):', ...links);
  if (incoming.length) lines.push('Links into it from elsewhere:', ...incoming);
  if (exports.length) lines.push('Export presets:', ...exports);
  if (!lines.length) return '';
  const cut = lines.length > MAX_LINES ? lines.length - MAX_LINES : 0;
  const shown = cut ? lines.slice(0, MAX_LINES) : lines;
  if (cut) shown.push(`- …${cut} more line(s): get_html of a board shows its own`);
  return `\n## Prototype\n${shown.join('\n')}`;
}

/**
 * Overview fields of one layer: its interactions (compact, no ids) and flags
 * (`flows`: the page's {@link flowsOf}, when the caller has them).
 */
export function overviewPrototype(
  page: unknown,
  shape: Rec,
  flows: readonly Flow[] = flowsOf(page),
): { interactions?: string[]; flags: string[] } {
  const objects = ((page as Rec | undefined)?.['objects'] ?? {}) as Objects;
  const id = String(shape['id']);
  const flags: string[] = [];
  const flow = flows.find((f) => f.startingFrame === id);
  if (flow) flags.push(`flow-start:${flow.name}`);
  const ex = exportsOf(shape);
  if (ex.length) flags.push(`exports:${ex.map(exportLabel).join(',')}`);
  if (shape['type'] === 'frame' && shape['hideInViewer'] === true && shape['frameId'] === ROOT_ID)
    flags.push('hidden-in-view');
  const list = interactionsOf(shape);
  return list.length
    ? {
        flags,
        interactions: list.map((i) => describeInteraction(objects, i, id, { ids: false })),
      }
    : { flags };
}
