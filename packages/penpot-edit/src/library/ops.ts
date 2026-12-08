/**
 * `planLibrary`: the file's local library colours and typographies —
 * create, edit, rename, delete, and apply them to shapes the way the
 * editor does.
 *
 * Spec (read only): `apply-color-from-palette` / `change-fill` /
 * `change-stroke-color` in `workspace/colors.cljs` (a library colour lands
 * in fill / stroke N with `fillColorRefId` + `fillColorRefFile`),
 * `apply-typography` in `workspace/texts.cljs` (every paragraph and leaf gets
 * the typography's attributes plus `typographyRefId` / `typographyRefFile`),
 * `generate-unapply-tokens` in `common/logic/shapes.cljc` (setting a value by
 * hand unapplies the token on that attribute; a typography asset unapplies
 * every typography token), and the library sync that rewrites shapes using
 * an asset after it is edited.
 */
import type { Change } from '@penpot-tools/penpot-model';
import { penpotFontCatalog, resolveFont, type FontCatalog } from '@penpot-tools/penpot-text';
import type { LibraryColor, Typography } from '@penpot-tools/converter/types';
import type { ReplicaFile, Uuid } from '../types.ts';
import { TYPOGRAPHY_KEYS } from '../tokens/attributes.ts';
import { resolveTargets, type TokenTarget } from '../tokens/apply.ts';
import { parseTokenColor } from '../tokens/color.ts';
import { runLabelled } from '../ops/context.ts';
import { PlanBuilder, type TokenWritePlan } from '../tokens/plan.ts';
import { mapTextNodes } from '../tokens/text.ts';
import { withStrokeColor } from '../tokens/write.ts';
import { didYouMeanNames } from '../suggest.ts';

type Rec = Record<string, unknown>;

/** A library asset by id, by name or by `path / name`. */
export type AssetRef = string;

export interface ColorInput {
  name: string;
  /** Group path (`Brand / Primary`). */
  path?: string;
  /** Any CSS colour (`#3366ff`, `rgb(…)`, `hsl(…)`); its alpha becomes the opacity. */
  color: string;
  /** 0..1, overrides the alpha of `color`. */
  opacity?: number;
}

export interface TypographyInput {
  name: string;
  path?: string;
  /** CSS family or list (`Inter`, `"Open Sans", sans-serif`), resolved through the font catalog. */
  fontFamily?: string;
  fontWeight?: number | string;
  fontStyle?: 'normal' | 'italic';
  /** px. */
  fontSize?: number | string;
  /** Ratio of the font size (`1.2`). */
  lineHeight?: number | string;
  /** px. */
  letterSpacing?: number | string;
  textTransform?: 'none' | 'uppercase' | 'lowercase' | 'capitalize';
}

export type LibraryOp =
  | ({ op: 'add-color' } & ColorInput)
  | {
      op: 'update-color';
      color: AssetRef;
      name?: string;
      path?: string;
      value?: string;
      opacity?: number;
      /** Rewrite the shapes that use it (the library sync). Default true. */
      sync?: boolean;
    }
  | { op: 'rename-color'; color: AssetRef; name: string; path?: string }
  | { op: 'delete-color'; color: AssetRef }
  | ({
      op: 'apply-color';
      color: AssetRef;
      /** `fill` (default) or `stroke`. */
      to?: 'fill' | 'stroke';
      /** Fill / stroke position. Default 0. */
      index?: number;
    } & TokenTarget)
  | ({ op: 'add-typography' } & TypographyInput)
  | ({ op: 'update-typography'; typography: AssetRef; sync?: boolean } & Partial<TypographyInput>)
  | { op: 'rename-typography'; typography: AssetRef; name: string; path?: string }
  | { op: 'delete-typography'; typography: AssetRef }
  | ({ op: 'apply-typography'; typography: AssetRef } & TokenTarget);

export interface PlanLibraryOptions {
  catalog?: FontCatalog;
}

export function planLibrary(
  file: ReplicaFile,
  ops: LibraryOp | LibraryOp[],
  opts: PlanLibraryOptions = {},
): TokenWritePlan {
  const b = new PlanBuilder(file);
  const list = Array.isArray(ops) ? ops : [ops];
  const catalog = opts.catalog ?? penpotFontCatalog();
  list.forEach((op, i) => {
    b.label = list.length > 1 ? `op #${i} (${op.op})` : '';
    runLabelled(b.label || `op #${i} (${String(op?.op)})`, () => runOp(b, op, catalog), !!b.label);
  });
  b.label = '';
  const plan = b.finish();
  // A colour / typography and the layers re-synced to it go together (as
  // tokens): writing the asset without one of its layers would leave that
  // layer showing the old value. Refuse it whole.
  if (
    plan.changes.some((c) => /-(color|typography)$/.test(c.type)) &&
    plan.changes.some((c) => c.type === 'mod-obj')
  )
    plan.atomic = true;
  return plan;
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

const normPath = (p: string | null | undefined) =>
  String(p ?? '')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' / ');

function find<T extends { id: Uuid; name: string; path?: string | null }>(
  items: Record<string, T> | undefined,
  ref: AssetRef,
): T | undefined {
  const all = Object.values(items ?? {});
  const byId = all.find((x) => x.id === ref);
  if (byId) return byId;
  const full = normPath(ref);
  return (
    all.find((x) => normPath([x.path, x.name].filter(Boolean).join('/')) === full) ??
    all.find((x) => x.name === ref)
  );
}

/** `; did you mean "Brand / Primary"?` among the library's assets ('' when none is close). */
function assetHint(items: unknown, ref: AssetRef): string {
  const all = Object.values(
    (items ?? {}) as Record<string, { name: string; path?: string | null }>,
  );
  const names = all.map((x) => [normPath(x.path), x.name].filter(Boolean).join(' / '));
  return didYouMeanNames(String(ref), names);
}

function needColor(b: PlanBuilder, ref: AssetRef): LibraryColor {
  const c = find(b.work.data.colors as Record<string, LibraryColor> | undefined, ref);
  if (!c) b.fail(`library colour "${ref}" not found${assetHint(b.work.data.colors, ref)}`);
  return c;
}

function needTypography(b: PlanBuilder, ref: AssetRef): Typography {
  const t = find(b.work.data.typographies as Record<string, Typography> | undefined, ref);
  if (!t)
    b.fail(`library typography "${ref}" not found${assetHint(b.work.data.typographies, ref)}`);
  return t;
}

function parseColor(
  b: PlanBuilder,
  value: string,
  opacity?: number,
): { color: string; opacity: number } {
  const c = parseTokenColor(value);
  if (!c) b.fail(`"${value}" is not a colour`);
  const o = opacity ?? c.opacity;
  if (o < 0 || o > 1) b.fail(`opacity ${o} is outside 0..1`);
  return { color: c.hex, opacity: o };
}

// ---------------------------------------------------------------------------
// Ops
// ---------------------------------------------------------------------------

/** One library op on `b` (planners that compose library ops with others: `link-matching`). */
export function runLibraryOp(b: PlanBuilder, op: LibraryOp, catalog?: FontCatalog): void {
  runOp(b, op, catalog ?? penpotFontCatalog());
}

function runOp(b: PlanBuilder, op: LibraryOp, catalog: FontCatalog): void {
  switch (op.op) {
    case 'add-color': {
      if (!op.name.trim()) b.fail('a colour needs a name');
      const id = b.newId();
      const { color: hex, opacity } = parseColor(b, op.color, op.opacity);
      const color: LibraryColor = {
        id,
        name: op.name,
        color: hex as LibraryColor['color'],
        opacity,
        ...(op.path !== undefined ? { path: normPath(op.path) } : {}),
      };
      b.emit({ type: 'add-color', color } as unknown as Change);
      b.rootIds.push(id);
      return;
    }
    case 'update-color':
    case 'rename-color': {
      const cur = needColor(b, op.color);
      b.guard('color', '' as Uuid, cur.id);
      const next: LibraryColor = { ...cur };
      if (op.name !== undefined) next.name = op.name;
      if (op.path !== undefined) next.path = normPath(op.path);
      if (op.op === 'update-color' && (op.value !== undefined || op.opacity !== undefined)) {
        if (op.value !== undefined) {
          const p = parseColor(b, op.value, op.opacity);
          next.color = p.color as LibraryColor['color'];
          next.opacity = p.opacity;
          delete next.gradient;
          delete next.image;
        } else next.opacity = op.opacity!;
      }
      delete (next as unknown as Rec)['modifiedAt'];
      b.emit({ type: 'mod-color', color: next } as unknown as Change);
      if (op.op === 'update-color' && op.sync !== false) syncColor(b, next);
      return;
    }
    case 'delete-color': {
      const cur = needColor(b, op.color);
      b.guard('color', '' as Uuid, cur.id);
      b.emit({ type: 'del-color', id: cur.id } as unknown as Change);
      const users = countColorUsers(b, cur.id);
      if (users)
        b.warn(
          `${users} shape(s) still reference the deleted colour "${cur.name}" (they keep its value)`,
        );
      return;
    }
    case 'apply-color':
      applyColor(b, op);
      return;
    case 'add-typography': {
      if (!op.name.trim()) b.fail('a typography needs a name');
      const t = buildTypography(
        b,
        { id: b.newId(), ...defaultTypography() } as Typography,
        op,
        catalog,
      );
      b.emit({ type: 'add-typography', typography: t } as unknown as Change);
      b.rootIds.push(t.id);
      return;
    }
    case 'update-typography':
    case 'rename-typography': {
      const cur = needTypography(b, op.typography);
      b.guard('typography', '' as Uuid, cur.id);
      const next = buildTypography(b, cur, op, catalog);
      delete (next as unknown as Rec)['modifiedAt'];
      b.emit({ type: 'mod-typography', typography: next } as unknown as Change);
      if (op.op === 'update-typography' && op.sync !== false) syncTypography(b, next);
      return;
    }
    case 'delete-typography': {
      const cur = needTypography(b, op.typography);
      b.guard('typography', '' as Uuid, cur.id);
      b.emit({ type: 'del-typography', id: cur.id } as unknown as Change);
      return;
    }
    case 'apply-typography':
      applyTypography(b, op);
      return;
  }
}

// ---------------------------------------------------------------------------
// Colours on shapes
// ---------------------------------------------------------------------------

function fillOf(c: LibraryColor, fileId: Uuid): Rec {
  const f: Rec = { fillOpacity: c.opacity ?? 1, fillColorRefId: c.id, fillColorRefFile: fileId };
  if (c.color) f['fillColor'] = c.color;
  if (c.gradient) f['fillColorGradient'] = c.gradient;
  if (c.image) f['fillImage'] = c.image;
  return f;
}

function strokeColorOf(c: LibraryColor, fileId: Uuid): Rec {
  const s: Rec = {
    strokeOpacity: c.opacity ?? 1,
    strokeColorRefId: c.id,
    strokeColorRefFile: fileId,
  };
  if (c.color) s['strokeColor'] = c.color;
  if (c.gradient) s['strokeColorGradient'] = c.gradient;
  if (c.image) s['strokeImage'] = c.image;
  return s;
}

/** Setting a value by hand unapplies the token on that attribute (`generate-unapply-tokens`). */
function unapply(b: PlanBuilder, pageId: Uuid, id: Uuid, attrs: readonly string[]): void {
  const cur = b.shape(pageId, id)?.['appliedTokens'] as Rec | undefined;
  if (!cur || !attrs.some((a) => a in cur)) return;
  const next = Object.fromEntries(Object.entries(cur).filter(([k]) => !attrs.includes(k)));
  b.warn(
    `"${String(b.shape(pageId, id)!.name)}": unapplied token(s) ${attrs
      .filter((a) => a in cur)
      .map((a) => `${a}=${String(cur[a])}`)
      .join(', ')}`,
  );
  b.mod(pageId, id, { appliedTokens: Object.keys(next).length ? next : null });
}

function setTextFill(
  b: PlanBuilder,
  pageId: Uuid,
  id: Uuid,
  index: number,
  fill: Rec,
  ignoreTouched: boolean,
): void {
  const s = b.shape(pageId, id)!;
  const content = mapTextNodes(s['content'], (node) => {
    const fills = Array.isArray(node['fills']) ? [...(node['fills'] as Rec[])] : [];
    fills[Math.min(index, fills.length)] = fill;
    return { ...node, fills };
  });
  const attrs: Rec = { content };
  if (s['fills'] !== undefined && s['fills'] !== null) attrs['fills'] = null;
  const pd = s['positionData'];
  if (Array.isArray(pd)) {
    attrs['positionData'] = (pd as unknown as Rec[]).map((e) => {
      const fills = Array.isArray(e['fills']) ? [...(e['fills'] as Rec[])] : [];
      fills[Math.min(index, fills.length)] = fill;
      return { ...e, fills };
    });
  }
  b.mod(pageId, id, attrs, ignoreTouched ? { ignoreTouched: true } : {});
}

function applyColor(b: PlanBuilder, op: Extract<LibraryOp, { op: 'apply-color' }>): void {
  const c = needColor(b, op.color);
  const index = op.index ?? 0;
  const targets = resolveTargets(b, op);
  if (targets.length === 0) b.warn('no shapes matched');
  for (const t of targets) {
    const s = b.shape(t.pageId, t.id)!;
    if (op.to === 'stroke') {
      const strokes = Array.isArray(s['strokes']) ? [...(s['strokes'] as Rec[])] : [];
      const i = Math.min(index, strokes.length);
      const head = withStrokeColor(strokes.slice(i, i + 1), strokeColorOf(c, b.work.id))[0]!;
      strokes[i] = head;
      if (i === 0) unapply(b, t.pageId, t.id, ['strokeColor']);
      b.mod(t.pageId, t.id, { strokes });
    } else {
      if (index === 0) unapply(b, t.pageId, t.id, ['fill']);
      if (s.type === 'text') setTextFill(b, t.pageId, t.id, index, fillOf(c, b.work.id), false);
      else {
        const fills = Array.isArray(s['fills']) ? [...(s['fills'] as Rec[])] : [];
        fills[Math.min(index, fills.length)] = fillOf(c, b.work.id);
        b.mod(t.pageId, t.id, { fills });
      }
    }
  }
}

function countColorUsers(b: PlanBuilder, colorId: Uuid): number {
  let n = 0;
  for (const pageId of b.work.data.pages) {
    for (const s of Object.values(b.objects(pageId))) {
      if (JSON.stringify(s).includes(colorId)) n++;
    }
  }
  return n;
}

/** Library sync of a local colour: every fill / stroke / text fill / shadow that references it. */
function syncColor(b: PlanBuilder, c: LibraryColor): void {
  const fileId = b.work.id;
  const isRef = (id: unknown, file: unknown) =>
    id === c.id && (file === fileId || file === undefined || file === null);
  for (const pageId of b.work.data.pages) {
    for (const [id, s] of Object.entries(b.objects(pageId))) {
      const patch: Rec = {};
      const fills = s['fills'] as Rec[] | undefined;
      if (
        Array.isArray(fills) &&
        fills.some((f) => isRef(f['fillColorRefId'], f['fillColorRefFile']))
      ) {
        patch['fills'] = fills.map((f) =>
          isRef(f['fillColorRefId'], f['fillColorRefFile'])
            ? { ...stripFill(f), ...fillOf(c, fileId) }
            : f,
        );
      }
      const strokes = s['strokes'] as Rec[] | undefined;
      if (
        Array.isArray(strokes) &&
        strokes.some((f) => isRef(f['strokeColorRefId'], f['strokeColorRefFile']))
      ) {
        patch['strokes'] = strokes.map((f) =>
          isRef(f['strokeColorRefId'], f['strokeColorRefFile'])
            ? { ...stripStroke(f), ...strokeColorOf(c, fileId) }
            : f,
        );
      }
      const shadow = s['shadow'] as Rec[] | undefined;
      if (Array.isArray(shadow) && c.color) {
        const touched = shadow.some((sh) =>
          isRef(
            (sh['color'] as Rec | undefined)?.['refId'],
            (sh['color'] as Rec | undefined)?.['refFile'],
          ),
        );
        if (touched) {
          patch['shadow'] = shadow.map((sh) => {
            const col = sh['color'] as Rec | undefined;
            return isRef(col?.['refId'], col?.['refFile'])
              ? { ...sh, color: { ...col, color: c.color, opacity: c.opacity ?? 1 } }
              : sh;
          });
        }
      }
      if (s.type === 'text' && JSON.stringify(s['content'] ?? '').includes(c.id)) {
        const swap = (node: Rec) => {
          const fl = node['fills'] as Rec[] | undefined;
          if (
            !Array.isArray(fl) ||
            !fl.some((f) => isRef(f['fillColorRefId'], f['fillColorRefFile']))
          )
            return node;
          return {
            ...node,
            fills: fl.map((f) =>
              isRef(f['fillColorRefId'], f['fillColorRefFile'])
                ? { ...stripFill(f), ...fillOf(c, fileId) }
                : f,
            ),
          };
        };
        patch['content'] = mapTextNodes(s['content'], swap);
        const pd = s['positionData'];
        if (Array.isArray(pd)) patch['positionData'] = (pd as unknown as Rec[]).map(swap);
      }
      if (Object.keys(patch).length) b.mod(pageId, id as Uuid, patch, { ignoreTouched: true });
    }
  }
}

function stripFill(f: Rec): Rec {
  const { fillColor: _c, fillColorGradient: _g, fillImage: _i, ...rest } = f;
  return rest;
}
function stripStroke(f: Rec): Rec {
  const { strokeColor: _c, strokeColorGradient: _g, strokeImage: _i, ...rest } = f;
  return rest;
}

// ---------------------------------------------------------------------------
// Typographies
// ---------------------------------------------------------------------------

/** Penpot `default-typography`. */
function defaultTypography(): Omit<Typography, 'id' | 'name'> {
  return {
    fontId: 'sourcesanspro',
    fontFamily: 'sourcesanspro',
    fontVariantId: 'regular',
    fontSize: '14',
    fontWeight: '400',
    fontStyle: 'normal',
    lineHeight: '1.2',
    letterSpacing: '0',
    textTransform: 'none',
  };
}

const numText = (b: PlanBuilder, what: string, v: number | string): string => {
  const n = typeof v === 'number' ? v : parseFloat(String(v));
  if (!Number.isFinite(n)) b.fail(`${what} "${String(v)}" is not a number`);
  return String(n);
};

function buildTypography(
  b: PlanBuilder,
  base: Typography,
  input: Partial<TypographyInput>,
  catalog: FontCatalog,
): Typography {
  const t: Typography = { ...base };
  if (input.name !== undefined) t.name = input.name;
  if (input.path !== undefined) t.path = normPath(input.path);
  if (
    input.fontFamily !== undefined ||
    input.fontWeight !== undefined ||
    input.fontStyle !== undefined
  ) {
    const font = catalog.byId.get(t.fontId);
    const r = resolveFont(
      {
        family: input.fontFamily ?? (font ? `"${font.family}"` : t.fontFamily),
        weight: input.fontWeight ?? t.fontWeight,
        style: input.fontStyle ?? t.fontStyle,
      },
      catalog,
    );
    if (r.warning) b.warn(`typography "${t.name}": ${r.warning}`);
    t.fontId = r.fontId;
    t.fontFamily = r.fontFamily;
    t.fontVariantId = r.fontVariantId;
    t.fontWeight = r.fontWeight;
    t.fontStyle = r.fontStyle;
  }
  if (input.fontSize !== undefined) t.fontSize = numText(b, 'font size', input.fontSize);
  if (input.lineHeight !== undefined) t.lineHeight = numText(b, 'line height', input.lineHeight);
  if (input.letterSpacing !== undefined)
    t.letterSpacing = numText(b, 'letter spacing', input.letterSpacing);
  if (input.textTransform !== undefined) t.textTransform = input.textTransform;
  return t;
}

const TYPO_ATTRS = [
  'fontId',
  'fontFamily',
  'fontVariantId',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'lineHeight',
  'letterSpacing',
  'textTransform',
] as const;

function typographyAttrs(t: Typography, fileId: Uuid): Rec {
  const a: Rec = {};
  for (const k of TYPO_ATTRS) if (t[k] !== undefined && t[k] !== null) a[k] = t[k];
  a['typographyRefId'] = t.id;
  a['typographyRefFile'] = fileId;
  return a;
}

function writeTypography(
  b: PlanBuilder,
  pageId: Uuid,
  id: Uuid,
  t: Typography,
  only: (node: Rec) => boolean,
  ignoreTouched: boolean,
  /** The text already shows the typography's values (a link): its glyphs do not move. */
  keepLayout = false,
): void {
  const s = b.shape(pageId, id)!;
  const attrs = typographyAttrs(t, b.work.id);
  let changed = false;
  const content = mapTextNodes(s['content'], (node) => {
    if (!only(node)) return node;
    const next = { ...node, ...attrs };
    if (JSON.stringify(next) !== JSON.stringify(node)) changed = true;
    return next;
  });
  if (!changed) return;
  const patch: Rec = { content };
  if (!keepLayout && s['positionData'] !== undefined && s['positionData'] !== null)
    patch['positionData'] = null;
  b.mod(pageId, id, patch, ignoreTouched ? { ignoreTouched: true } : {});
  if (!keepLayout) b.measureLater(pageId, id);
}

/**
 * Link a text whose every run already has the values of library typography
 * `t` to it (`typographyRefId` / `typographyRefFile` on every paragraph and
 * leaf, as `apply-typography`), keeping its layout.
 */
export function linkTypographyInto(b: PlanBuilder, pageId: Uuid, id: Uuid, t: Typography): void {
  unapply(b, pageId, id, TYPOGRAPHY_KEYS);
  writeTypography(b, pageId, id, t, () => true, false, true);
}

function applyTypography(b: PlanBuilder, op: Extract<LibraryOp, { op: 'apply-typography' }>): void {
  const t = needTypography(b, op.typography);
  const targets = resolveTargets(b, op).filter((x) => b.shape(x.pageId, x.id)?.type === 'text');
  if (targets.length === 0) b.warn('no text shapes matched');
  for (const x of targets) {
    unapply(b, x.pageId, x.id, TYPOGRAPHY_KEYS);
    writeTypography(b, x.pageId, x.id, t, () => true, false);
  }
}

/** Library sync of a local typography: the text nodes that reference it. */
function syncTypography(b: PlanBuilder, t: Typography): void {
  const fileId = b.work.id;
  for (const pageId of b.work.data.pages) {
    for (const [id, s] of Object.entries(b.objects(pageId))) {
      if (s.type !== 'text' || !JSON.stringify(s['content'] ?? '').includes(t.id)) continue;
      writeTypography(
        b,
        pageId,
        id as Uuid,
        t,
        (node) =>
          node['typographyRefId'] === t.id && (node['typographyRefFile'] ?? fileId) === fileId,
        true,
      );
    }
  }
}
