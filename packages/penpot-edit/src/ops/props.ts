/**
 * `set`, `rename`, `hide/show`, `lock/unlock`. One `mod-obj` per shape with
 * only the attributes that change. Values are checked with penpot-model's
 * shape attribute schemas before anything is emitted.
 */
import { formatIssues, shapeAttrSchemas } from '@penpot-tools/penpot-model';
import type { ShapeRecord } from '../apply/util.ts';
import { PageQuery, shapeText } from '../find/find.ts';
import type { Uuid } from '../types.ts';
import type { PlanContext } from './context.ts';
import { hasLayout, layoutItemCleanup } from './tree.ts';
import type { SetProps } from './types.ts';

type Rec = Record<string, unknown>;

const CONTAINER_KEYS = [
  'layout',
  'layoutFlexDir',
  'layoutGap',
  'layoutGapType',
  'layoutWrapType',
  'layoutPadding',
  'layoutPaddingType',
  'layoutJustifyContent',
  'layoutJustifyItems',
  'layoutAlignContent',
  'layoutAlignItems',
  'layoutGridDir',
  'layoutGridRows',
  'layoutGridColumns',
] as const;

const ITEM_KEYS = [
  'layoutItemHSizing',
  'layoutItemVSizing',
  'layoutItemMinW',
  'layoutItemMaxW',
  'layoutItemMinH',
  'layoutItemMaxH',
  'layoutItemAlignSelf',
  'layoutItemAbsolute',
  'layoutItemZIndex',
  'layoutItemMargin',
  'layoutItemMarginType',
] as const;

const PLAIN_KEYS = [
  'name',
  'hidden',
  'blocked',
  'fills',
  'strokes',
  'shadow',
  'blur',
  'opacity',
  'blendMode',
  'r1',
  'r2',
  'r3',
  'r4',
  'constraintsH',
  'constraintsV',
  'proportionLock',
] as const;

/** Every key `set` accepts, documented in README.md. */
export const SET_KEYS: readonly string[] = [
  ...PLAIN_KEYS,
  'shadows',
  'radius',
  'text',
  'appliedTokens',
  ...CONTAINER_KEYS,
  ...ITEM_KEYS,
];

const RADIUS_TYPES = new Set(['rect', 'frame', 'image']);

/** Applied-token keys whose value an attribute overrides (Penpot unapplies them on a manual change). */
const TOKEN_KEYS_OF: Record<string, string[]> = {
  fills: ['fill'],
  strokes: ['strokeColor', 'strokeWidth'],
  r1: ['r1'],
  r2: ['r2'],
  r3: ['r3'],
  r4: ['r4'],
  opacity: ['opacity'],
  shadow: ['shadow'],
  layoutGap: ['rowGap', 'columnGap'],
  layoutPadding: ['p1', 'p2', 'p3', 'p4'],
  layoutItemMargin: ['m1', 'm2', 'm3', 'm4'],
  layoutItemMinW: ['layoutItemMinW'],
  layoutItemMaxW: ['layoutItemMaxW'],
  layoutItemMinH: ['layoutItemMinH'],
  layoutItemMaxH: ['layoutItemMaxH'],
};

/** Penpot's `initial-flex-layout` / `initial-grid-layout` (data/workspace/shape_layout.cljs). */
const LAYOUT_DEFAULTS: Record<'flex' | 'grid', Rec> = {
  flex: {
    layoutFlexDir: 'row',
    layoutGapType: 'multiple',
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
    layoutAlignContent: 'stretch',
    layoutWrapType: 'nowrap',
    layoutPaddingType: 'simple',
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
  },
  grid: {
    layoutGridDir: 'row',
    layoutGapType: 'multiple',
    layoutGap: { rowGap: 0, columnGap: 0 },
    layoutAlignItems: 'start',
    layoutJustifyItems: 'start',
    layoutAlignContent: 'stretch',
    layoutJustifyContent: 'stretch',
    layoutPaddingType: 'simple',
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutGridCells: {},
    layoutGridRows: [],
    layoutGridColumns: [],
  },
};

/** Normalize and validate `props` once (shape-independent). Throws through `ctx.fail`. */
export function checkSetProps(ctx: PlanContext, props: unknown): Rec {
  if (!props || typeof props !== 'object' || Array.isArray(props))
    ctx.fail('props: expected an object');
  const p = { ...(props as Rec) };
  const unknown = Object.keys(p).filter((k) => !SET_KEYS.includes(k));
  if (unknown.length) {
    ctx.fail(
      `props: unknown key${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')} (accepted: ${SET_KEYS.join(', ')})`,
    );
  }
  if (p['shadows'] !== undefined) {
    if (p['shadow'] !== undefined) ctx.fail('props: give either shadow or shadows, not both');
    p['shadow'] = p['shadows'];
    delete p['shadows'];
  }
  if (p['radius'] !== undefined) {
    const r = p['radius'];
    const four = typeof r === 'number' ? [r, r, r, r] : r;
    if (
      !Array.isArray(four) ||
      four.length !== 4 ||
      four.some((x) => typeof x !== 'number' || x < 0)
    ) {
      ctx.fail('props.radius: expected a number >= 0 or [r1, r2, r3, r4]');
    }
    (four as number[]).forEach((x, i) => (p[`r${i + 1}`] ??= x));
    delete p['radius'];
  }
  if (p['text'] !== undefined && typeof p['text'] !== 'string')
    ctx.fail('props.text: expected a string');
  if (p['name'] !== undefined && (typeof p['name'] !== 'string' || !(p['name'] as string).trim())) {
    ctx.fail('props.name: expected a non-empty string');
  }
  if (p['appliedTokens'] !== undefined) {
    const t = p['appliedTokens'];
    if (!t || typeof t !== 'object' || Array.isArray(t))
      ctx.fail('props.appliedTokens: expected { attr: tokenName | null }');
    for (const [k, v] of Object.entries(t as Rec)) {
      if (v !== null && typeof v !== 'string')
        ctx.fail(`props.appliedTokens.${k}: expected a token name or null`);
    }
  }
  const errors: string[] = [];
  for (const [k, v] of Object.entries(p)) {
    if (k === 'text' || k === 'appliedTokens' || v === null) continue;
    const schema = shapeAttrSchemas[k];
    if (!schema) continue;
    const r = schema.safeParse(v, { reportInput: true });
    if (!r.success) for (const m of formatIssues(r.error)) errors.push(`props.${k}: ${m}`);
  }
  if (errors.length) ctx.fail(errors.join('; '));
  return p;
}

/** Apply already-checked props to one shape. */
export function applySetProps(ctx: PlanContext, id: Uuid, props: Rec): void {
  const s = ctx.need(id);
  const attrs: Rec = {};
  const skip = (key: string, why: string) =>
    ctx.warn(`${key} not set on ${ctx.describe(id)}: ${why}`);
  for (const k of PLAIN_KEYS) {
    if (!(k in props)) continue;
    if (/^r[1-4]$/.test(k) && !RADIUS_TYPES.has(String(s.type))) {
      skip(k, `a ${String(s.type)} has no corner radius`);
      continue;
    }
    attrs[k] = props[k];
  }
  // layout container
  const containerKeys = CONTAINER_KEYS.filter((k) => k in props);
  if (containerKeys.length) {
    if (s.type !== 'frame') skip(containerKeys.join(', '), 'only boards have a layout');
    else {
      const layout = 'layout' in props ? props['layout'] : s['layout'];
      if (layout === null || layout === undefined) {
        if ('layout' in props && hasLayout(s)) {
          // remove-layout: container attrs go, children lose their item data
          for (const k of [...CONTAINER_KEYS, 'layoutGridCells'])
            if (s[k] !== undefined) attrs[k] = null;
          for (const kid of ctx.children(id)) ctx.mod(kid, layoutItemCleanup(ctx.need(kid)));
        } else if (containerKeys.some((k) => k !== 'layout')) {
          skip(
            containerKeys.join(', '),
            'the board has no layout (set layout: "flex" or "grid" too)',
          );
        }
      } else {
        if (layout !== s['layout']) {
          for (const [k, v] of Object.entries(LAYOUT_DEFAULTS[layout as 'flex' | 'grid'])) {
            if (s[k] === undefined) attrs[k] = structuredClone(v);
          }
          if (layout === 'grid' && ctx.children(id).length) {
            ctx.warn(
              `${ctx.describe(id)} became a grid with no tracks: Penpot creates rows/columns for its children on the next edit (or set layoutGridRows/layoutGridColumns)`,
            );
          }
          if (layout === 'flex' && ctx.children(id).length) {
            ctx.warn(
              `${ctx.describe(id)} became a flex board: Penpot re-lays out its children on the next edit in the editor`,
            );
          }
        }
        for (const k of containerKeys) attrs[k] = props[k];
      }
    }
  }
  // layout item
  const itemKeys = ITEM_KEYS.filter((k) => k in props);
  if (itemKeys.length) {
    if (!hasLayout(ctx.parentOf(id)) && !hasLayout(s)) {
      ctx.warn(
        `${itemKeys.join(', ')} on ${ctx.describe(id)} has no effect: its parent has no flex/grid layout`,
      );
    }
    for (const k of itemKeys) attrs[k] = props[k];
  }
  // text
  if ('text' in props) {
    if (s.type !== 'text') skip('text', `it is a ${String(s.type)}, not a text`);
    else {
      attrs['content'] = replaceText(s, props['text'] as string);
      if (s['positionData'] !== undefined && s['positionData'] !== null)
        attrs['positionData'] = null;
      if (s['growType'] !== 'fixed') {
        ctx.warn(
          `text ${ctx.describe(id)} is ${String(s['growType'] ?? 'auto')}: its box is resized by Penpot when the page is opened`,
        );
      }
    }
  }
  // applied tokens, key by key
  const tokens = { ...((s['appliedTokens'] as Record<string, string> | undefined) ?? {}) };
  let tokensChanged = false;
  const given = (props['appliedTokens'] ?? {}) as Record<string, string | null>;
  for (const [attr, keys] of Object.entries(TOKEN_KEYS_OF)) {
    if (!(attr in attrs)) continue;
    for (const k of keys) {
      if (k in tokens && !(k in given)) {
        delete tokens[k];
        tokensChanged = true;
        ctx.warn(`${ctx.describe(id)}: token on ${k} unapplied because ${attr} was set by value`);
      }
    }
  }
  for (const [k, v] of Object.entries(given)) {
    if (v === null) {
      if (k in tokens) {
        delete tokens[k];
        tokensChanged = true;
      }
    } else if (tokens[k] !== v) {
      tokens[k] = v;
      tokensChanged = true;
    }
  }
  if (Object.keys(given).some((k) => given[k] !== null)) {
    ctx.warn(
      `${ctx.describe(id)}: applied token names recorded; the shape keeps its current values until the tokens are resolved (use the tokens tool to apply with values)`,
    );
  }
  if (tokensChanged) attrs['appliedTokens'] = Object.keys(tokens).length ? tokens : null;
  ctx.mod(id, attrs);
}

type TextNode = Rec & { children?: TextNode[] };

/** Text content with `text`, keeping the first paragraph's and first run's style. */
export function replaceText(s: ShapeRecord, text: string): Rec {
  const root = structuredClone((s['content'] as TextNode | null | undefined) ?? null);
  const set = root?.children?.[0];
  const para = set?.children?.[0];
  const leaf = para?.children?.[0];
  const strip = (n: TextNode | undefined): Rec => {
    if (!n) return {};
    const { children: _c, text: _t, key: _k, ...rest } = n;
    return rest;
  };
  const paraAttrs = { ...strip(para), type: 'paragraph' };
  const leafAttrs = strip(leaf);
  const lines = text.split('\n');
  return {
    ...strip(root ?? undefined),
    type: 'root',
    children: [
      {
        ...strip(set),
        type: 'paragraph-set',
        children: lines.map((line) => ({ ...paraAttrs, children: [{ ...leafAttrs, text: line }] })),
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// rename
// ---------------------------------------------------------------------------

export function renameShapes(ctx: PlanContext, ids: Uuid[], template: string): void {
  if (typeof template !== 'string' || !template.trim())
    ctx.fail('name: expected a non-empty string');
  const q = new PageQuery(ctx.work, ctx.pageId);
  ids.forEach((id, i) => {
    const s = ctx.need(id);
    let name = template;
    if (name.includes('{text}')) {
      let t = shapeText(s);
      if (!t) {
        const first = q
          .order()
          .find((d) => ctx.ancestors(d).includes(id) && ctx.shape(d)?.type === 'text');
        t = first ? shapeText(ctx.shape(first)) : '';
      }
      t = t.replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!t) {
        ctx.warn(`${ctx.describe(id)} has no text: {text} left as its current name`);
        t = String(s.name);
      }
      name = name.replaceAll('{text}', t);
    }
    name = name
      .replaceAll('{name}', String(s.name))
      .replaceAll('{index}', String(i + 1))
      .replaceAll('{type}', String(s.type));
    ctx.mod(id, { name });
  });
}

// ---------------------------------------------------------------------------
// flags
// ---------------------------------------------------------------------------

/** hide/show touch only the shape; lock/unlock also its descendants (Penpot `update-shape-flags`). */
export function setFlag(
  ctx: PlanContext,
  ids: Uuid[],
  op: 'hide' | 'show' | 'lock' | 'unlock',
): void {
  for (const id of ids) {
    if (op === 'hide' || op === 'show') ctx.mod(id, { hidden: op === 'hide' });
    else for (const d of [id, ...ctx.descendants(id)]) ctx.mod(d, { blocked: op === 'lock' });
  }
}
