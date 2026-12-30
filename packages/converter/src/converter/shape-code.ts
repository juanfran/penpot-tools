/**
 * High-level helpers that turn a Penpot shape into framework-ready code:
 *
 *   - `shapeToCode(shape, allObjects, ctx, options)` — the orchestrator
 *     consumers normally call. Composes `convertShape` with class extraction
 *     (CSS or Tailwind), data-attr stripping, and oxfmt formatting.
 *
 *   - The pure transformations underneath (`slugifyName`,
 *     `stylesToCssClasses`, `stylesToTailwind`, `declToTailwind`,
 *     `stripDataAttrs`, `resolveTagOverrides`) are exported individually so
 *     callers with bespoke pipelines (the viewer's live preview, future
 *     codegen tools) can swap pieces.
 *
 * No node imports here — this file stays browser-friendly. The on-disk store
 * for semantic rules lives in `./semantics-store` and is opt-in via subpath.
 */
import type { Page, Shape } from '../penpot.types';
import type { ConverterContext, FontInfo } from './types';
import { convertPage, convertShape } from './index';
import { cssVarIdent, cssVarKey } from './tokens';
import { isKeptDataAttr, partSizes, rootVarLine } from './code-sizes';
import {
  componentsToJsx,
  referenceComponents,
  styleObject,
  type ComponentDef,
} from './component-refs';
import {
  applyExportPasses,
  dedupeIcons,
  slug,
  type CodeLibrary,
  type ComponentUse,
  type IconSize,
} from './code-export';
import {
  compact4,
  decodeEntities,
  parseFragment,
  serializeNodes,
  splitTopLevel,
} from './utils/html-tree';
import { unkebab } from './utils/case';

export type { CodeLibrary, ComponentUse } from './code-export';
export { joinPath, slug } from './code-export';
export type { ComponentDef } from './component-refs';
export { expandComponentRefs } from './component-refs';

// Note on what this module deliberately does NOT do: structural cleanup
// (collapsing `<frame><text>…</text></frame>` into `<frame>…</frame>`,
// dropping single-child wrappers, etc.). Regex-based HTML manipulation is
// brittle in the presence of injected attributes (`data-name`,
// `data-penpot-locked`), and a partial transformation is worse than none —
// callers can't tell whether the output has been simplified. The MCP's
// `## Notes` section asks the agent to do that cleanup with full context;
// modern LLMs do it well and decide per-case whether merging styles is
// safe.

/** Curated whitelist of semantic HTML tags the converter can emit as overrides. */
export const SEMANTIC_TAGS = [
  'div',
  'button',
  'a',
  'nav',
  'header',
  'footer',
  'main',
  'section',
  'article',
  'aside',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'label',
  'span',
] as const;

export type SemanticTag = (typeof SEMANTIC_TAGS)[number];

/** Per-file rule — the user teaches "this layer is a button / link / list / …". */
export interface SemanticRule {
  id: string;
  /**
   * `shape-id`     — `value` is a Penpot UUID, matches that exact shape.
   * `name-equals`  — `value` matches the layer name verbatim (case-insensitive).
   * `name-contains`— `value` appears anywhere in the layer name (case-insensitive).
   */
  type: 'shape-id' | 'name-equals' | 'name-contains';
  value: string;
  tag: SemanticTag;
  enabled: boolean;
}

export type ShapeCodeFormat = 'html' | 'jsx';
export type ShapeCodeStyling = 'css' | 'tailwind';

export interface ShapeCodeOptions {
  format: ShapeCodeFormat;
  styling: ShapeCodeStyling;
  /** Keep `data-id` / `data-type` / `data-name` / `data-penpot-*`. Default false. */
  includeDataAttrs?: boolean;
  /** Per-file rules driving semantic-tag overrides. Empty / undefined = all `<div>`. */
  rules?: SemanticRule[];
  /**
   * Library colours / typographies / components (the file's and its linked
   * libraries'): library colours become CSS variables, typographies classes,
   * component copies are named. Without it copies are named after their layer.
   */
  library?: CodeLibrary;
  /**
   * `inline` (default): every copy drawn in full. `reference`: a component
   * drawn twice or more is defined once (HTML `<template data-define>`, JSX
   * a function component) and each copy is a reference with props
   * (`component-refs.ts`).
   */
  components?: 'inline' | 'reference';
  /**
   * Leave the code unformatted when, unformatted, it is already longer than
   * this (formatting only adds line breaks and indentation: 1.03–1.35× on
   * real pages): for a caller that answers with something else past a
   * budget and only needs the sizes. `formatted` says which.
   */
  formatWithin?: number;
}

export interface ShapeCodeResult {
  /** Formatted HTML or JSX with `class` / `className` references (no inline styles). */
  code: string;
  /** False when `formatWithin` left `code`, `css` and `designCss` unformatted. */
  formatted: boolean;
  /** Class definitions when `styling === 'css'`. Empty string for tailwind. */
  css: string;
  /** Fonts referenced by the rendered shape — pass to `buildPenpotFontsCss` if you need the CSS. */
  fonts: FontInfo[];
  /**
   * Class each rendered Penpot shape ended up with, keyed by shape id. Only
   * populated for `styling: 'css'` (tailwind output has no per-shape class).
   * Lets callers point at "the element with `.card-header`" when they need to
   * reference a shape inside the generated code (e.g. design comments).
   */
  classByShapeId: Record<string, string>;
  /**
   * The design system the code uses, as CSS: a `:root` block with every
   * `var(--…)` the code references (tokens, library colours; value = its
   * fallback) and the `typo-…` typography classes.
   */
  designCss: string;
  /** Component copies in the code, by component (and variant). */
  components: ComponentUse[];
  /** `components: 'reference'`: the definitions, innermost first. */
  componentDefs: ComponentDef[];
  /** Repeated icons defined once (`<symbol>`s / JSX components). */
  iconDefs: number;
  /**
   * Shape id → characters of that layer's own export (its code, the CSS
   * rules, design-block entries and icon definitions it uses), read off
   * this build (`partSizes`).
   */
  sizeByShapeId: Record<string, number>;
}

/**
 * Run the full pipeline on a single shape: convert → extract classes →
 * strip data-* → format.
 *
 * Caller supplies `ctx` exactly as it would for `convertShape` (image url
 * resolver, tokens, etc.) — `tagOverride` and `format: false` are injected
 * by this orchestrator and any caller-supplied values for them are ignored.
 */
export async function shapeToCode(
  shape: Shape,
  allObjects: Record<string, Shape>,
  ctx: ConverterContext,
  options: ShapeCodeOptions,
): Promise<ShapeCodeResult> {
  const innerCtx = withTagOverrides(ctx, options.rules ?? [], allObjects);
  const { html, fonts } = await convertShape(shape, allObjects, innerCtx);
  const code = await finishCode(html, allObjects, options);
  return { ...code, fonts };
}

/**
 * Same pipeline as `shapeToCode` but for a whole page — every top-level
 * board on the canvas is converted under shared class state, so two boards
 * with identical declarations share a single CSS rule. Used by the MCP
 * `get_html` page mode so callers without a shapeId still get clean output.
 */
export async function pageToCode(
  page: Page,
  ctx: ConverterContext,
  options: ShapeCodeOptions,
): Promise<ShapeCodeResult> {
  const innerCtx = withTagOverrides(ctx, options.rules ?? [], page.objects);
  const { html, fonts } = await convertPage(page, innerCtx);
  const code = await finishCode(html, page.objects, options);
  return { ...code, fonts };
}

function withTagOverrides(
  ctx: ConverterContext,
  rules: SemanticRule[],
  allObjects: Record<string, Shape>,
): ConverterContext {
  const tagOverrides = resolveTagOverrides(rules, allObjects);
  return {
    ...ctx,
    tagOverride: tagOverrides.size > 0 ? (s) => tagOverrides.get(s.id) : undefined,
    // Read-mode code reproduces what Penpot draws (see `frameWillWrap`).
    inferWrapFromPositions: ctx.inferWrapFromPositions ?? true,
    // Box-relative rounded SVG, one <svg> per icon, no paint-less layers.
    compact: ctx.compact ?? true,
    // We format below with oxfmt using the right extension.
    format: false,
  };
}

/**
 * The code-export passes (`code-export.ts`) on the converter's HTML, and
 * the HTML back with inline styles. The icon definitions (HTML sprite / JSX
 * components) are returned apart: they are placed before the code.
 */
export function exportPasses(
  html: string,
  allObjects: Record<string, Shape>,
  options: Pick<ShapeCodeOptions, 'format' | 'library' | 'components'> & {
    styling?: ShapeCodeStyling;
  },
): {
  html: string;
  iconDefs: string;
  iconCount: number;
  typographyClasses: Map<string, string>;
  components: ComponentUse[];
  componentDefs: ComponentDef[];
  /** A referenced copy's layer id → the definition layer drawn for it. */
  aliases: Map<string, string>;
  /** Repeated icon definition name → its characters. */
  iconSizes: Map<string, IconSize>;
  /** CSS var → the value the design block gives it (see `settleVars`). */
  vars: Map<string, string>;
  /** Vars whose layers store different values and no resolved value said which is right. */
  mixed: Set<string>;
} {
  const nodes = parseFragment(html);
  if (!nodes) {
    const settled = settleVars(html, options.library);
    return {
      html: settled.html,
      iconDefs: '',
      iconCount: 0,
      typographyClasses: new Map(),
      components: [],
      componentDefs: [],
      aliases: new Map(),
      iconSizes: new Map(),
      vars: settled.vars,
      mixed: settled.mixed,
    };
  }
  const { typographyClasses, components } = applyExportPasses(nodes, allObjects, {
    library: options.library,
    format: options.format,
    styling: options.styling,
  });
  const names = components.flatMap((c) => [c.name, c.name.split('/').pop()!]);
  // icons first: a copy that swaps an icon then differs by a `<use>` (or an
  // icon component), not by the icon's whole drawing
  const icons = dedupeIcons(nodes, options.format, names);
  const refs =
    options.components === 'reference'
      ? referenceComponents(nodes, allObjects, {
          styling: options.styling,
          prune: pruneDeclarations,
          taken: icons.sizes.keys(),
        })
      : { defs: [], aliases: new Map<string, string>() };
  const settled = settleVars(serializeNodes(nodes), options.library);
  return {
    html: settled.html,
    iconDefs: icons.defs,
    iconCount: icons.count,
    typographyClasses,
    components: indexDefs(components, refs.defs, allObjects),
    componentDefs: refs.defs,
    aliases: refs.aliases,
    iconSizes: icons.sizes,
    vars: settled.vars,
    mixed: settled.mixed,
  };
}

/**
 * The code export with inline styles (what `shapeToCode` turns into classes),
 * for the screenshot suite: `html` (icon sprite first) and the `css` its
 * typography classes need.
 */
export async function codeExportInline(
  shape: Shape,
  allObjects: Record<string, Shape>,
  ctx: ConverterContext,
  library?: CodeLibrary,
  components: 'inline' | 'reference' = 'inline',
): Promise<{ html: string; css: string; fonts: FontInfo[] }> {
  const innerCtx = withTagOverrides(ctx, [], allObjects);
  const { html, fonts } = await convertShape(shape, allObjects, innerCtx);
  // as for utilities, every text of one paragraph is joined: the most the passes change
  const styling = components === 'inline' ? 'tailwind' : 'css';
  const out = exportPasses(html, allObjects, { format: 'html', library, components, styling });
  return {
    html: compactStyleAttrs(mergeDesignClasses(out.iconDefs + out.html, 'class')),
    css: typographyCss(out.typographyClasses),
    fonts,
  };
}

/**
 * The components summary with the definitions: a copy kind defined once
 * says so (name in the code, props); one the summary did not list (a
 * nested copy of a library not loaded) is added under its layer name.
 */
function indexDefs(
  components: ComponentUse[],
  defs: ComponentDef[],
  objects: Record<string, Shape>,
): ComponentUse[] {
  if (!defs.length) return components;
  const out = components.map((c) => ({ ...c }));
  for (const d of defs) {
    const use = out.find(
      (c) => c.componentId === d.componentId && (c.variant ?? '') === (d.variant ?? ''),
    );
    const defined = {
      definedAs: d.name,
      props: d.props,
      ...(d.fromMain ? { fromMain: true } : {}),
    };
    if (use) Object.assign(use, defined);
    else
      out.push({
        name: objects[d.ids[0]!]?.name ?? d.name,
        ...(d.variant ? { variant: d.variant } : {}),
        componentId: d.componentId,
        nameFromLayer: true,
        count: d.uses,
        ids: d.ids,
        ...defined,
      });
  }
  return out;
}

function typographyCss(classes: Map<string, string>): string {
  return [...classes].map(([cls, decls]) => `.${cls} { ${decls} }`).join('\n');
}

/**
 * What the code relies on from a reset (Tailwind's preflight sets both): the
 * design's sizes include padding and border, and a text's `<p>` has no
 * browser margin.
 */
const CSS_PREAMBLE =
  '*,\n*::before,\n*::after {\n  box-sizing: border-box;\n}\np {\n  margin: 0;\n}\n';

const VAR_RE = /var\(--((?:[\w-]|\\.)+),\s*((?:[^()]|\([^()]*\))*)\)/g;
const BARE_VAR_RE = /var\(--((?:[\w-]|\\.)+)\)/g;

const unescapeAttr = (v: string) =>
  v
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();

/** A colour as [r, g, b, a] (hex 3/4/6/8, rgb(), rgba()), else undefined. */
function rgbaOf(v: string): number[] | undefined {
  const x = v.trim().toLowerCase();
  let m = /^#([0-9a-f]{3,8})$/.exec(x);
  if (m) {
    let h = m[1]!;
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return undefined;
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), h.length === 8 ? Math.round((n(6) / 255) * 100) / 100 : 1];
  }
  m = /^rgba?\(([^)]*)\)$/.exec(x);
  if (!m) return undefined;
  const p = m[1]!
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map(Number);
  if (p.length < 3 || p.some((n) => Number.isNaN(n))) return undefined;
  return [p[0]!, p[1]!, p[2]!, Math.round((p[3] ?? 1) * 100) / 100];
}

/** The stored value `fallback` (as the code writes it) is what the token resolves to. */
export function sameTokenValue(fallback: string, resolved: unknown): boolean {
  const fb = unescapeAttr(fallback);
  if (typeof resolved === 'number') {
    const m = /^(-?[\d.]+)(px)?$/.exec(fb);
    return !!m && Math.abs(Number(m[1]) - resolved) < 1e-3;
  }
  if (Array.isArray(resolved)) return sameTokenValue(fallback, resolved[0]);
  if (typeof resolved !== 'string') return false;
  const r = resolved.trim();
  if (fb.toLowerCase().replace(/\s+/g, '') === r.toLowerCase().replace(/\s+/g, '')) return true;
  const a = rgbaOf(fb);
  const b = rgbaOf(r);
  if (a && b) return a.every((n, i) => Math.abs(n - b[i]!) < 0.006);
  const n = Number(r.replace(/px$/, ''));
  return r !== '' && Number.isFinite(n) && sameTokenValue(fallback, n);
}

/** Resolved value per CSS var name: tokens, and library colours (their own value). */
function knownVarValues(library: CodeLibrary | undefined): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [name, t] of Object.entries(library?.tokens ?? {}))
    if (t.resolved !== undefined) out.set(cssVarIdent(name), t.resolved);
  return out;
}

/**
 * Every `var(--name, stored)` in `html` gets one design-block value: what
 * the token resolves to (when known), else the value most layers store. A
 * layer whose stored value differs (a stale token, an override, two library
 * colours of one name) keeps its literal, so the code draws what each layer
 * stores and the block never says a wrong token value.
 */
export function settleVars(
  html: string,
  library: CodeLibrary | undefined,
): { html: string; vars: Map<string, string>; mixed: Set<string> } {
  const seen = new Map<string, Map<string, number>>();
  for (const m of html.matchAll(VAR_RE)) {
    const fb = m[2]!.trim();
    const counts = seen.get(m[1]!) ?? new Map<string, number>();
    counts.set(fb, (counts.get(fb) ?? 0) + 1);
    seen.set(m[1]!, counts);
  }
  const known = knownVarValues(library);
  const canonical = new Map<string, string | null>();
  const mixed = new Set<string>();
  for (const [name, counts] of seen) {
    const fbs = [...counts.keys()];
    if (known.has(name)) {
      canonical.set(name, fbs.find((fb) => sameTokenValue(fb, known.get(name))) ?? null);
    } else {
      canonical.set(name, [...counts].sort((a, b) => b[1] - a[1])[0]![0]);
      if (counts.size > 1) mixed.add(name);
    }
  }
  const out = html.replace(VAR_RE, (whole, name: string, fb: string) =>
    canonical.get(name) === fb.trim() ? whole : fb.trim(),
  );
  const vars = new Map<string, string>();
  for (const [name, value] of canonical) if (value !== null) vars.set(name, unescapeAttr(value));
  for (const m of out.matchAll(BARE_VAR_RE)) {
    const v = known.get(m[1]!);
    if (!vars.has(m[1]!) && (typeof v === 'string' || typeof v === 'number'))
      vars.set(m[1]!, String(v));
  }
  return { html: out, vars, mixed };
}

/**
 * `:root` with the vars `text` uses, at their design-block values; a var the
 * code names without a value anywhere (a colour token the page holds no
 * value for) is listed as a comment.
 */
export function rootVarsCss(
  text: string,
  vars: Map<string, string> = new Map(),
  mixed: Set<string> = new Set(),
  theme: ReadonlySet<string> = new Set(),
): string {
  const lines: string[] = [];
  const themeLines: string[] = [];
  const used = new Set<string>(theme);
  // Tailwind writes `space_md` as `space\_md`: one key per var however written
  for (const m of text.matchAll(/var\(--((?:[\w-]|\\.)+)/g)) used.add(cssVarKey(m[1]!));
  for (const name of [...used].sort()) {
    (theme.has(name) ? themeLines : lines).push(rootVarLine(name, vars.get(name), mixed.has(name)));
  }
  // Tailwind v4: the theme vars make the utilities the code uses (`bg-accent`)
  return [
    themeLines.length ? `@theme {\n${themeLines.join('\n')}\n}` : '',
    lines.length ? `:root {\n${lines.join('\n')}\n}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** `data-ds-class` (design-system classes) merged in front of the element's class. */
function mergeDesignClasses(html: string, classAttr: 'class' | 'className'): string {
  return html.replace(/<[a-zA-Z][^>]*\sdata-ds-class="[^"]*"[^>]*>/g, (tagText) => {
    const ds = /\sdata-ds-class="([^"]*)"/.exec(tagText)![1]!;
    let t = tagText.replace(/\sdata-ds-class="[^"]*"/, '');
    const re = new RegExp(`\\s${classAttr}="([^"]*)"`);
    if (re.test(t)) t = t.replace(re, (_m, c: string) => ` ${classAttr}="${ds} ${c}"`);
    else t = t.replace(/^<([a-zA-Z][\w-]*)/, `<$1 ${classAttr}="${ds}"`);
    return t;
  });
}

async function finishCode(
  html: string,
  allObjects: Record<string, Shape>,
  options: ShapeCodeOptions,
): Promise<{
  code: string;
  formatted: boolean;
  css: string;
  classByShapeId: Record<string, string>;
  designCss: string;
  components: ComponentUse[];
  componentDefs: ComponentDef[];
  iconDefs: number;
  sizeByShapeId: Record<string, number>;
}> {
  const classAttr = options.format === 'jsx' ? 'className' : 'class';
  const names = new Map<string, string>();
  for (const [id, s] of Object.entries(allObjects)) {
    if (s.name) names.set(id, s.name);
  }
  const passed = exportPasses(html, allObjects, options);
  // design vars the Tailwind code writes as theme utilities (`bg-accent`)
  const themeVars = new Set<string>();
  const {
    html: classed,
    css,
    classByShapeId,
  } = options.styling === 'tailwind'
    ? {
        // theme utilities only with the design system loaded (the MCP), whose
        // answer carries the design block that defines them
        html: stylesToTailwind(
          passed.html,
          classAttr,
          options.library ? { has: (name) => passed.vars.has(name), used: themeVars } : undefined,
        ),
        css: '',
        classByShapeId: {},
      }
    : stylesToCssClasses(passed.html, classAttr, names);
  const merged = mergeDesignClasses(classed, classAttr);
  // a referenced copy's layers are drawn by the definition's
  for (const [copy, def] of passed.aliases)
    if (!classByShapeId[copy] && classByShapeId[def]) classByShapeId[copy] = classByShapeId[def];
  const withRefs =
    passed.componentDefs.length && options.format === 'jsx'
      ? (componentsToJsx(merged, classAttr) ?? merged)
      : merged;

  // Class extraction depends on `data-id`; only strip after.
  const kept = options.includeDataAttrs ? withRefs : stripDataAttrs(withRefs);
  const body = passed.iconDefs
    ? options.format === 'jsx'
      ? `${passed.iconDefs}\n\n${kept}`
      : `${passed.iconDefs}\n${kept}`
    : kept;
  // JSX: an inline style left (an icon definition's path) as an object, as React takes it
  const stripped =
    options.format === 'jsx'
      ? jsxSvgAttrs(body).replace(
          /\sstyle="([^"]*)"/g,
          (_m, v: string) => ` style=${styleObject(decodeEntities(v))}`,
        )
      : body;
  // each layer's own export, read off this build (the unformatted markup)
  const sizeByShapeId = partSizes({
    html: merged,
    format: options.format,
    css,
    preamble: css ? CSS_PREAMBLE : '',
    typographyClasses: passed.typographyClasses,
    vars: passed.vars,
    mixed: passed.mixed,
    iconDefs: passed.iconSizes,
  });
  const rest = {
    classByShapeId,
    components: passed.components,
    componentDefs: passed.componentDefs,
    iconDefs: passed.iconCount,
    sizeByShapeId,
  };
  // over the caller's budget even unformatted: formatting (most of the
  // build's time on a large page) only makes it longer
  // the `:root` vars the code and its CSS use, then the typography classes
  const designBlock = (code: string, cssOut: string) => {
    const typo = typographyCss(passed.typographyClasses);
    return [rootVarsCss(`${code}\n${cssOut}\n${typo}`, passed.vars, passed.mixed, themeVars), typo]
      .filter(Boolean)
      .join('\n');
  };
  if (options.formatWithin !== undefined && stripped.length + css.length > options.formatWithin) {
    const cssOut = css ? `${CSS_PREAMBLE}\n${css}` : '';
    const designCss = designBlock(stripped, cssOut);
    return { code: stripped, formatted: false, css: cssOut, designCss, ...rest };
  }
  const fileName = options.format === 'jsx' ? 'shape.jsx' : 'shape.html';
  const oxfmt = await import('oxfmt');
  // `htmlWhitespaceSensitivity: 'css'` (oxfmt's default, matching Prettier)
  // treats inline elements like <button>/<p>/<span> as whitespace-sensitive
  // and refuses to add line breaks that would change the rendered output —
  // producing awkward fragments like `</button\n  >`. For exported code we
  // want clean indentation; the agent (or runtime) handles whitespace.
  const { code: formatted } = await oxfmt.format(fileName, stripped, {
    htmlWhitespaceSensitivity: 'ignore',
  });
  // oxfmt treats a bare JSX fragment as an expression statement and emits a
  // trailing `;` — undesirable for a snippet meant to be pasted into a JSX
  // context.
  const code = options.format === 'jsx' ? formatted.replace(/;\s*$/, '\n') : formatted;
  // the reset the code relies on (Tailwind's preflight already sets it)
  const cssOut = css ? `${CSS_PREAMBLE}\n${(await oxfmt.format('shape.css', css)).code}` : '';
  const designRaw = designBlock(code, cssOut);
  const designCss = designRaw ? (await oxfmt.format('design.css', designRaw)).code : '';
  return { code, formatted: true, css: cssOut, designCss, ...rest };
}

/**
 * Walks every shape in the page and decides which HTML tag should wrap it
 * based on the user-supplied semantic rules. Precedence (most specific first):
 *   1. `shape-id` — the rule's value matches `shape.id` exactly.
 *   2. `name-equals` — `shape.name` equals the rule's value (case-insensitive).
 *   3. `name-contains` — `shape.name` contains the rule's value (case-insensitive).
 * Within the same tier, earlier rules win.
 */
export function resolveTagOverrides(
  rules: SemanticRule[],
  objects: Record<string, Shape>,
): Map<string, string> {
  const out = new Map<string, string>();
  if (rules.length === 0) return out;
  const enabled = rules.filter((r) => r.enabled);
  if (enabled.length === 0) return out;

  const byId = enabled.filter((r) => r.type === 'shape-id');
  const byEq = enabled.filter((r) => r.type === 'name-equals');
  const byContains = enabled.filter((r) => r.type === 'name-contains');

  for (const shape of Object.values(objects)) {
    const idMatch = byId.find((r) => r.value === shape.id);
    if (idMatch) {
      out.set(shape.id, idMatch.tag);
      continue;
    }
    const name = (shape.name ?? '').toLowerCase();
    const eqMatch = byEq.find((r) => r.value.toLowerCase() === name);
    if (eqMatch) {
      out.set(shape.id, eqMatch.tag);
      continue;
    }
    const containsMatch = byContains.find((r) => name.includes(r.value.toLowerCase()));
    if (containsMatch) out.set(shape.id, containsMatch.tag);
  }
  return out;
}

/**
 * Capture the converter's `data-id="..."` and the matching `style="..."` on
 * the same element so we can derive class names from the layer's name. The
 * converter consistently emits `data-id` before `style`, with `data-type` and
 * any other attrs in between (see converter `tag()` helper).
 */
const STYLE_WITH_ID_RE = /(\sdata-id="([^"]+)"[^>]*?)\sstyle="([^"]*)"/g;

/**
 * Replace every `style="..."` attribute with a deduped class reference and
 * return the collected class definitions as a CSS string. Two elements with
 * identical declaration strings share the same class. Class names are derived
 * from the layer name when available — falling back to `s-N` only for shapes
 * with no usable name.
 *
 * Runs in two passes. The first pass walks `<… data-id="…" … style="…">`
 * elements (Penpot shape wrappers) and uses the layer name. The second pass
 * picks up any remaining `style="…"` attributes — text leaves (`<p>`,
 * `<span>`) the converter emits inside `renderParagraph` carry no `data-id`,
 * and would otherwise keep their inline styles after extraction.
 */
export function stylesToCssClasses(
  html: string,
  classAttr: 'class' | 'className',
  names: Map<string, string>,
): { html: string; css: string; classByShapeId: Record<string, string> } {
  const classByDecls = new Map<string, string>();
  const classByShapeId: Record<string, string> = {};
  // every class name taken: emitted rules, and the classes the markup
  // already carries (design-system `typo-*`, …). A suffixed name must not
  // be another layer's slug (the 41st "Rectangle" vs a layer "Rectangle
  // 41"), or both rules would apply to both elements.
  const taken = new Set<string>();
  for (const m of html.matchAll(/\s(?:data-ds-class|class|className)="([^"]*)"/g))
    for (const c of m[1]!.split(/\s+/)) if (c) taken.add(c);
  const rules: string[] = [];
  let fallbackCounter = 0;

  function take(decoded: string, preferredSlug: string | null): string {
    const existing = classByDecls.get(decoded);
    if (existing) return existing;
    let cls = preferredSlug ?? `s-${++fallbackCounter}`;
    if (taken.has(cls)) {
      const base = preferredSlug ?? 's';
      let n = preferredSlug ? 2 : fallbackCounter;
      while (taken.has(`${base}-${n}`)) n++;
      if (!preferredSlug) fallbackCounter = n;
      cls = `${base}-${n}`;
    }
    taken.add(cls);
    classByDecls.set(decoded, cls);
    rules.push(`.${cls} { ${decoded.replace(/;\s*$/, '')}; }`);
    return cls;
  }

  let next = html.replace(
    STYLE_WITH_ID_RE,
    (_match, prefix: string, shapeId: string, declarations: string, offset: number) => {
      const decoded = compactDeclarations(decodeEntities(declarations), tagAt(html, offset));
      if (!decoded) return prefix;
      const cls = take(decoded, slugifyName(names.get(shapeId)));
      classByShapeId[shapeId] = cls;
      return `${prefix} ${classAttr}="${cls}"`;
    },
  );

  // Catch any styles left untouched by the first pass — text-leaf <p> / <span>
  // inside paragraphs, etc. They don't carry a data-id, so we can't look up
  // their layer name. As a softer fallback, derive a name from the nearest
  // preceding `class="…"` (the wrapping shape's class), e.g. `<p>` inside
  // `<div class="cancel">` becomes `class="cancel-text"`. Falls through to
  // `s-N` only when there's no parent class to anchor on.
  const precedingClass = precedingClassFinder(next);
  next = next.replace(STYLE_ATTR_RE, (_match, declarations: string, offset: number) => {
    const decoded = compactDeclarations(decodeEntities(declarations), tagAt(next, offset));
    if (!decoded) return '';
    const parent = precedingClass(offset);
    const cls = take(decoded, parent ? `${parent}-text` : null);
    return ` ${classAttr}="${cls}"`;
  });

  return { html: next, css: rules.join('\n'), classByShapeId };
}

/**
 * Finds the most recent `class="…"` / `className="…"` before an offset of
 * `html`: the orphan-style pass derives a `${parent}-text` class from it for
 * `<p>` / `<span>` leaves. Offsets must not go backwards (they come from one
 * `replace`): the markup is swept once, not once per leaf.
 */
function precedingClassFinder(html: string): (offset: number) => string | null {
  const re = /class(?:Name)?="([^"]+)"/g;
  let last: string | null = null;
  let ahead = re.exec(html);
  return (offset) => {
    while (ahead && ahead.index < offset) {
      last = ahead[1] ?? null;
      ahead = re.exec(html);
    }
    return last;
  };
}

/**
 * Layer names in Penpot are free-form strings ("Icons / token", "Hero photo
 * #2", emoji, etc). Lowercase, replace any non-alphanumeric run with `-`,
 * trim. Returns `null` when the result is empty (caller falls back to s-N).
 *
 * Note: this preserves plurality — "Icons / token" → "icons-token". Linguistic
 * singularisation isn't reliable enough to apply automatically; rename the
 * layer if you want a different class name.
 */
export function slugifyName(name: string | undefined): string | null {
  // a leading digit gets `_`: CSS class identifiers can't start with one
  return slug(name) || null;
}

const STYLE_ATTR_RE = /\sstyle="([^"]*)"/g;

/**
 * Replace every `style="..."` attribute with a Tailwind utility-class string.
 * Each declaration the converter emits maps to either a known utility or a
 * Tailwind v4 arbitrary-value/property fallback (`[prop:value]`), so the
 * round-trip preserves the visual.
 */
export function stylesToTailwind(
  html: string,
  classAttr: 'class' | 'className',
  theme?: TailwindTheme,
): string {
  return html.replace(STYLE_ATTR_RE, (_match, declarations: string, offset: number) => {
    const decls = parseDeclarations(decodeEntities(declarations));
    const utilities: string[] = [];
    for (const [prop, value] of pruneDeclarations(decls, tagAt(html, offset))) {
      const util = (theme && themeUtility(prop, value, theme)) || declToTailwind(prop, value);
      if (util) utilities.push(util);
    }
    if (utilities.length === 0) return '';
    return ` ${classAttr}="${utilities.join(' ')}"`;
  });
}

/**
 * The design vars a Tailwind export may write as theme utilities: `has` says
 * the design block defines the var (with a value); `used` collects the ones
 * written so, which the block then puts in `@theme`.
 */
export interface TailwindTheme {
  has: (name: string) => boolean;
  used: Set<string>;
}

/** Tailwind v4 theme namespaces → the utility prefix per CSS property. */
const THEME_UTILITIES: Record<string, Record<string, string>> = {
  color: {
    color: 'text',
    background: 'bg',
    'background-color': 'bg',
    'border-color': 'border',
    'outline-color': 'outline',
    fill: 'fill',
    stroke: 'stroke',
  },
  radius: { 'border-radius': 'rounded' },
};

const SIZES = [
  'xs',
  'sm',
  'base',
  'md',
  'lg',
  'xl',
  ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${n}xl`),
];
const STYLES = ['solid', 'dashed', 'dotted', 'double', 'hidden', 'none'];
/** Tailwind's own colours: `bg-transparent` is never a theme var's. */
const KEYWORD_COLORS = ['inherit', 'current', 'transparent'];
/**
 * Names Tailwind already reads as another utility after the prefix
 * (`rounded-s` is the start corners, `text-lg` a font size, `border-t` a
 * side's width): a theme var of that name keeps the `var()` form.
 */
const TAKEN: Record<string, ReadonlySet<string>> = {
  rounded: new Set([
    's',
    'e',
    't',
    'r',
    'b',
    'l',
    'ss',
    'se',
    'ee',
    'es',
    'tl',
    'tr',
    'br',
    'bl',
    'full',
    'none',
  ]),
  text: new Set([
    ...SIZES,
    ...KEYWORD_COLORS,
    'left',
    'center',
    'right',
    'justify',
    'start',
    'end',
    'wrap',
    'nowrap',
    'balance',
    'pretty',
    'clip',
    'ellipsis',
    'shadow',
  ]),
  bg: new Set([
    ...KEYWORD_COLORS,
    'fixed',
    'local',
    'scroll',
    'cover',
    'contain',
    'auto',
    'none',
    'repeat',
    'no-repeat',
    'repeat-x',
    'repeat-y',
    'repeat-round',
    'repeat-space',
    'top',
    'bottom',
    'left',
    'right',
    'center',
    'left-top',
    'left-bottom',
    'right-top',
    'right-bottom',
    'clip',
    'origin',
    'blend',
    'linear',
    'radial',
    'conic',
    'size',
    'position',
    'image',
  ]),
  border: new Set([
    ...STYLES,
    ...KEYWORD_COLORS,
    'x',
    'y',
    't',
    'r',
    'b',
    'l',
    's',
    'e',
    'collapse',
    'separate',
    'spacing',
  ]),
  outline: new Set([...STYLES, ...KEYWORD_COLORS, 'offset']),
  fill: new Set([...KEYWORD_COLORS, 'none']),
  stroke: new Set([...KEYWORD_COLORS, 'none']),
};

/**
 * `background-color: var(--color-accent, #4f46e5)` → `bg-accent`: a whole
 * value that is a design var of a Tailwind theme namespace (`--color-*`,
 * `--radius-*`) the design block defines is the theme's utility, as
 * get_page_tokens({format:'tailwind'}) exports the same names. Else null.
 */
function themeUtility(prop: string, value: string, theme: TailwindTheme): string | null {
  const m = /^var\(--((color|radius)-([A-Za-z][A-Za-z0-9-]*))(?:\s*,.*)?\)$/.exec(value.trim());
  if (!m) return null;
  const prefix = THEME_UTILITIES[m[2]!]![prop];
  if (!prefix || !theme.has(m[1]!) || TAKEN[prefix]?.has(m[3]!)) return null;
  theme.used.add(m[1]!);
  return `${prefix}-${m[3]}`;
}

/**
 * Map a single CSS declaration to a Tailwind utility. Falls back to the
 * v4 arbitrary-property form `[prop:value]` for anything not handled
 * explicitly — keeps the output visually identical even for niche props.
 */
/**
 * Utilities whose arbitrary value Tailwind types by its look (`text-[14px]`
 * is a size, `text-[#000]` a colour): a `var()` has no look, so these take
 * the arbitrary-property form (`[font-size:var(--x,14px)]`).
 */
const VAR_AMBIGUOUS = new Set([
  'color',
  'font-size',
  'font-family',
  'font-weight',
  'background',
  'background-color',
  'box-shadow',
  'border-color',
  'outline-color',
  'stroke',
  'fill',
]);

export function declToTailwind(prop: string, value: string): string | null {
  const v = value;
  if (v.includes('var(') && VAR_AMBIGUOUS.has(prop)) return arb(prop, v);
  switch (prop) {
    case 'display':
      if (v === 'flex') return 'flex';
      if (v === 'grid') return 'grid';
      if (v === 'block') return 'block';
      if (v === 'inline-block') return 'inline-block';
      if (v === 'inline') return 'inline';
      if (v === 'inline-flex') return 'inline-flex';
      if (v === 'none') return 'hidden';
      return arb(prop, v);
    case 'position':
      return ['static', 'relative', 'absolute', 'fixed', 'sticky'].includes(v) ? v : arb(prop, v);
    case 'top':
      return len('top', v);
    case 'right':
      return len('right', v);
    case 'bottom':
      return len('bottom', v);
    case 'left':
      return len('left', v);
    case 'z-index':
      return `z-[${tw(v)}]`;
    case 'width':
      if (v === '100%') return 'w-full';
      if (v === 'auto') return 'w-auto';
      if (v === 'fit-content') return 'w-fit';
      return len('w', v);
    case 'height':
      if (v === '100%') return 'h-full';
      if (v === 'auto') return 'h-auto';
      if (v === 'fit-content') return 'h-fit';
      return len('h', v);
    case 'min-width':
      return v === '0' || v === '0px' ? 'min-w-0' : `min-w-[${tw(v)}]`;
    case 'min-height':
      return v === '0' || v === '0px' ? 'min-h-0' : `min-h-[${tw(v)}]`;
    case 'max-width':
      return `max-w-[${tw(v)}]`;
    case 'max-height':
      return `max-h-[${tw(v)}]`;
    case 'margin':
      return len('m', v);
    case 'padding':
      return len('p', v);
    case 'flex-direction':
      if (v === 'row') return 'flex-row';
      if (v === 'column') return 'flex-col';
      if (v === 'row-reverse') return 'flex-row-reverse';
      if (v === 'column-reverse') return 'flex-col-reverse';
      return arb(prop, v);
    case 'flex-wrap':
      if (v === 'wrap') return 'flex-wrap';
      if (v === 'nowrap') return 'flex-nowrap';
      if (v === 'wrap-reverse') return 'flex-wrap-reverse';
      return arb(prop, v);
    case 'justify-content':
      if (v === 'flex-start') return 'justify-start';
      if (v === 'flex-end') return 'justify-end';
      if (v === 'center') return 'justify-center';
      if (v === 'space-between') return 'justify-between';
      if (v === 'space-around') return 'justify-around';
      if (v === 'space-evenly') return 'justify-evenly';
      return arb(prop, v);
    case 'align-items':
      if (v === 'flex-start') return 'items-start';
      if (v === 'flex-end') return 'items-end';
      if (v === 'center') return 'items-center';
      if (v === 'stretch') return 'items-stretch';
      if (v === 'baseline') return 'items-baseline';
      return arb(prop, v);
    case 'align-self':
      if (v === 'auto') return 'self-auto';
      if (v === 'flex-start') return 'self-start';
      if (v === 'flex-end') return 'self-end';
      if (v === 'center') return 'self-center';
      if (v === 'stretch') return 'self-stretch';
      if (v === 'baseline') return 'self-baseline';
      return arb(prop, v);
    case 'justify-self':
      if (v === 'auto') return 'justify-self-auto';
      if (v === 'start') return 'justify-self-start';
      if (v === 'end') return 'justify-self-end';
      if (v === 'center') return 'justify-self-center';
      if (v === 'stretch') return 'justify-self-stretch';
      return arb(prop, v);
    case 'gap':
      return len('gap', v);
    case 'row-gap':
      return len('gap-y', v);
    case 'column-gap':
      return len('gap-x', v);
    case 'flex':
      if (v === '1' || v === '1 1 0%') return 'flex-1';
      if (v === 'auto' || v === '1 1 auto') return 'flex-auto';
      if (v === 'none' || v === '0 0 auto') return 'flex-none';
      return arb(prop, v);
    case 'flex-shrink':
      if (v === '0') return 'shrink-0';
      if (v === '1') return 'shrink';
      return arb(prop, v);
    case 'grid-template-columns':
      return arb(prop, v);
    case 'grid-template-rows':
      return arb(prop, v);
    case 'grid-row-start':
      return `[grid-row-start:${tw(v)}]`;
    case 'grid-row-end':
      return `[grid-row-end:${tw(v)}]`;
    case 'grid-column-start':
      return `[grid-column-start:${tw(v)}]`;
    case 'grid-column-end':
      return `[grid-column-end:${tw(v)}]`;
    case 'background':
    case 'background-color':
      return `bg-[${tw(v)}]`;
    case 'background-image':
      return `bg-[image:${tw(v)}]`;
    case 'background-position':
      return `bg-[position:${tw(v)}]`;
    case 'background-repeat':
      if (v === 'no-repeat') return 'bg-no-repeat';
      if (v === 'repeat') return 'bg-repeat';
      return arb(prop, v);
    case 'background-size':
      if (v === 'cover') return 'bg-cover';
      if (v === 'contain') return 'bg-contain';
      return `bg-[length:${tw(v)}]`;
    case 'color':
      return `text-[${tw(v)}]`;
    case 'border':
      return arb(prop, v);
    case 'border-radius':
      if (v === '50%') return 'rounded-full';
      if (v === '0' || v === '0px') return 'rounded-none';
      return `rounded-[${tw(v)}]`;
    case 'box-shadow':
      return `shadow-[${tw(v)}]`;
    case 'opacity':
      return `opacity-[${tw(v)}]`;
    case 'overflow':
      if (v === 'hidden') return 'overflow-hidden';
      if (v === 'auto') return 'overflow-auto';
      if (v === 'scroll') return 'overflow-scroll';
      if (v === 'visible') return 'overflow-visible';
      return arb(prop, v);
    case 'font-family':
      return `font-[${tw(v)}]`;
    case 'font-size':
      return `text-[${tw(v)}]`;
    case 'font-weight':
      if (v === '100') return 'font-thin';
      if (v === '200') return 'font-extralight';
      if (v === '300') return 'font-light';
      if (v === '400') return 'font-normal';
      if (v === '500') return 'font-medium';
      if (v === '600') return 'font-semibold';
      if (v === '700') return 'font-bold';
      if (v === '800') return 'font-extrabold';
      if (v === '900') return 'font-black';
      return arb(prop, v);
    case 'font-style':
      if (v === 'italic') return 'italic';
      if (v === 'normal') return 'not-italic';
      return arb(prop, v);
    case 'line-height':
      return `leading-[${tw(v)}]`;
    case 'letter-spacing':
      return `tracking-[${tw(v)}]`;
    case 'text-align':
      if (['left', 'center', 'right', 'justify', 'start', 'end'].includes(v)) {
        return `text-${v}`;
      }
      return arb(prop, v);
    case 'text-transform':
      if (v === 'uppercase') return 'uppercase';
      if (v === 'lowercase') return 'lowercase';
      if (v === 'capitalize') return 'capitalize';
      if (v === 'none') return 'normal-case';
      return arb(prop, v);
    case 'text-decoration':
      return arb(prop, v);
    case 'white-space':
      if (v === 'nowrap') return 'whitespace-nowrap';
      if (v === 'pre') return 'whitespace-pre';
      if (v === 'pre-line') return 'whitespace-pre-line';
      if (v === 'pre-wrap') return 'whitespace-pre-wrap';
      if (v === 'normal') return 'whitespace-normal';
      return arb(prop, v);
    case 'transform':
      return arb(prop, v);
    case 'filter':
      return arb(prop, v);
    case 'backdrop-filter':
      return arb(prop, v);
    case 'mix-blend-mode':
      if (v === 'multiply') return 'mix-blend-multiply';
      if (v === 'screen') return 'mix-blend-screen';
      if (v === 'overlay') return 'mix-blend-overlay';
      if (v === 'darken') return 'mix-blend-darken';
      if (v === 'lighten') return 'mix-blend-lighten';
      if (v === 'difference') return 'mix-blend-difference';
      if (v === 'exclusion') return 'mix-blend-exclusion';
      if (v === 'hue') return 'mix-blend-hue';
      if (v === 'saturation') return 'mix-blend-saturation';
      if (v === 'color') return 'mix-blend-color';
      if (v === 'luminosity') return 'mix-blend-luminosity';
      return arb(prop, v);
    default:
      return arb(prop, v);
  }
}

/** `left-0` for a zero length (a built-in utility), else `left-[12px]`. */
function len(prefix: string, v: string): string {
  return v === '0' || v === '0px' ? `${prefix}-0` : `${prefix}-[${tw(v)}]`;
}

/** Tailwind v4 arbitrary-property form. */
function arb(prop: string, value: string): string {
  return `[${prop}:${tw(value)}]`;
}

/**
 * Tailwind arbitrary values cannot contain whitespace; the convention is to
 * use `_` as a space stand-in. Strip wrapping double quotes too — they confuse
 * the class-attribute parser and Tailwind already treats the value verbatim.
 */
function tw(value: string): string {
  // `rgba(71, 97, 142, 0.05)` → `rgba(71,97,142,0.05)`: no CSS value needs
  // a space after a comma, and each one would cost a `_`. A real `_` (a
  // token's `var(--font_size)`) is `\_`, else Tailwind reads a space.
  return value
    .replace(/_/g, '\\_')
    .replace(/\s*,\s*/g, ',')
    .replace(/\s+/g, '_')
    .replace(/"/g, '');
}

/** Name of the element whose attribute starts at `offset`. */
function tagAt(html: string, offset: number): string {
  const lt = html.lastIndexOf('<', offset);
  return /^<([a-zA-Z][\w-]*)/.exec(html.slice(lt, lt + 40))?.[1]?.toLowerCase() ?? '';
}

function parseDeclarations(style: string): [string, string][] {
  const out: [string, string][] = [];
  for (const d of style.split(';')) {
    const idx = d.indexOf(':');
    if (idx < 0) continue;
    const prop = d.slice(0, idx).trim().toLowerCase();
    const value = d.slice(idx + 1).trim();
    if (prop && value) out.push([prop, value]);
  }
  return out;
}

/** Tags the UA stylesheet pads / gives margins, where a `0` is not a no-op. */
const UA_PADDED = new Set(
  'ul ol menu button fieldset legend dialog input select textarea td th'.split(' '),
);
const UA_MARGINED = new Set(
  'p h1 h2 h3 h4 h5 h6 ul ol menu blockquote figure dl dd pre hr fieldset button body dialog input select textarea'.split(
    ' ',
  ),
);

/** A px length (`12.5px`, `-3px`, `3.19e-7px`) at a value boundary. */
const PX_RE = /(^|[\s(,])(-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)px\b/gi;

/** A 4-value box shorthand (`padding`, `margin`, `border-radius`) at its shortest. */
function shortBox(v: string): string {
  const p = splitTopLevel(v, ' ');
  return p.length === 4 ? compact4(p) : v;
}

/**
 * Exported code drops what the browser does anyway and writes lengths
 * short; every change renders identically:
 *   - initial / no-op values: `border-radius: 0`, `gap` / `row-gap` /
 *     `column-gap: 0`, `flex-direction: row`, `flex-wrap: nowrap`,
 *     `opacity: 1`, `justify-content: flex-start` on a flex box (its
 *     `normal`), `padding: 0` / `margin: 0` on tags without UA padding /
 *     margin, `text-transform: none` on a text `<p>` (no ancestor the
 *     converter emits sets it), `text-transform: unset` anywhere (an
 *     inherited property: unset = inherit), the gap across a single-line
 *     flex box (`column-gap` on a non-wrapping column, `row-gap` on a
 *     non-wrapping row: there is no second line to space);
 *   - `0px` → `0`, px lengths to ≤ 2 decimals (`3.19e-7px` → `0`), 4-value
 *     boxes collapsed.
 */
export function pruneDeclarations(decls: [string, string][], tagName: string): [string, string][] {
  const get = (prop: string) => [...decls].reverse().find(([p]) => p === prop)?.[1];
  const isFlex = ['flex', 'inline-flex'].includes(get('display') ?? '');
  const wraps = (get('flex-wrap') ?? 'nowrap') !== 'nowrap';
  const column = (get('flex-direction') ?? 'row').startsWith('column');
  // the gap between lines of a flex box that has one line
  const idleGap = isFlex && !wraps ? (column ? 'column-gap' : 'row-gap') : null;
  const out: [string, string][] = [];
  for (const [prop, raw] of decls) {
    let v = raw;
    // `flex: 1 1 0px` keeps its unit (a bare 0 there can read as a factor)
    if (!v.includes('calc(') && prop !== 'flex') {
      v = v.replace(PX_RE, (_m, pre: string, n: string) => {
        const r = Math.round(Number(n) * 100) / 100;
        return `${pre}${r === 0 ? '0' : `${r}px`}`;
      });
    }
    if (prop === 'padding' || prop === 'margin' || prop === 'border-radius') v = shortBox(v);
    const zero = v === '0';
    if (zero && ['border-radius', 'gap', 'row-gap', 'column-gap'].includes(prop)) continue;
    if (zero && prop === 'padding' && !UA_PADDED.has(tagName)) continue;
    if (zero && prop === 'margin' && !UA_MARGINED.has(tagName)) continue;
    if (prop === 'flex-direction' && v === 'row') continue;
    if (prop === 'flex-wrap' && v === 'nowrap') continue;
    if (prop === 'opacity' && v === '1') continue;
    if (prop === 'justify-content' && v === 'flex-start' && isFlex) continue;
    if (prop === 'text-transform' && v === 'none' && tagName === 'p') continue;
    if (prop === 'text-transform' && v === 'unset') continue;
    if (prop === idleGap) continue;
    out.push([prop, v]);
  }
  return out;
}

/**
 * `pruneDeclarations` applied to every inline `style` in place — the same
 * clean-up the class extraction does, kept inline. The screenshot suite
 * renders this to prove the clean-up changes no pixel.
 */
export function compactStyleAttrs(html: string): string {
  return html.replace(STYLE_ATTR_RE, (_match, declarations: string, offset: number) => {
    const decoded = compactDeclarations(decodeEntities(declarations), tagAt(html, offset));
    return decoded ? ` style="${decoded.replace(/"/g, '&quot;')}"` : '';
  });
}

/** `pruneDeclarations` on a style string, back as `a: 1; b: 2` ('' when nothing is left). */
function compactDeclarations(style: string, tagName: string): string {
  return pruneDeclarations(parseDeclarations(style), tagName)
    .map(([p, v]) => `${p}: ${v}`)
    .join('; ');
}

const SVG_HYPHEN_ATTR_RE =
  /\s(fill-rule|clip-rule|fill-opacity|stroke-width|stroke-linecap|stroke-linejoin|stroke-opacity|stop-color|stop-opacity)=/g;

/** SVG presentation attributes in their React spelling (`stroke-width` → `strokeWidth`). */
function jsxSvgAttrs(html: string): string {
  // inside tags only: text content is left alone
  return html.replace(/<[a-zA-Z][^>]*>/g, (t) =>
    t.replace(SVG_HYPHEN_ATTR_RE, (_m, name: string) => ` ${unkebab(name)}=`),
  );
}

const DATA_ATTR_RE = /\s+data-[a-z][a-z0-9-]*="[^"]*"/gi;

/**
 * Remove the converter's `data-*="..."` attributes from the HTML (`data-id`,
 * `data-type`, `data-name`, `data-penpot-*` power the inspector, not the
 * user's project). `data-component` / `data-variant` / `data-main` stay:
 * they say which component a copy is.
 */
export function stripDataAttrs(html: string): string {
  return html.replace(DATA_ATTR_RE, (m) => (isKeptDataAttr(m.trim().split('=')[0]!) ? m : ''));
}
