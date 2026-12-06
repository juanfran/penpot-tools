/**
 * Which renderer — and so which layout code — the Penpot editor runs for a
 * user. It matters to writes: the editor lays flex / grid boards out
 * client side after every edit and saves the result, and its two layouts
 * do not agree (the WASM one, `render-wasm/src/shapes/modifiers`, and the
 * older CLJS one, `common/geom/shapes/{flex,grid}_layout`), nor do its two
 * text renderers. Positions saved with the other one make the board jump the
 * next time the designer touches it.
 *
 * How the editor decides (frontend `app/main/features.cljs`
 * `setup-wasm-features`, Penpot 2.18 – 2.20 at least), first match wins:
 *
 * 1. the URL: `?wasm=true` / `?wasm=false` (per tab; not knowable here);
 * 2. with the instance flag `render-switch` (on by default: `flags.cljc`
 *    `default`), the profile's renderer setting (Settings › WebGL renderer:
 *    `props.renderer`), `svg` unless set to `wasm`; the team's features are
 *    not consulted;
 * 3. otherwise the feature `render-wasm/v1`: on for everyone with the
 *    instance flag `feature-render-wasm` (on by default), else when the team
 *    has it (a frontend-only feature: never stored on files).
 *
 * The flags are the instance's `penpotFlags` (`/js/config.js`), applied over
 * the defaults (`enable-x` / `disable-x`, last one wins).
 */

/** `wasm`: render-wasm and its layout. `svg`: the SVG/DOM renderer and the CLJS layout. */
export type EditorRenderer = 'wasm' | 'svg';

export interface RendererFacts {
  /** The instance's `penpotFlags` string; undefined = defaults. */
  flags?: string | undefined;
  /** `props.renderer` of the profile (`wasm` / `svg` / unset). */
  profileRenderer?: unknown;
  /** The team's `features`. */
  teamFeatures?: readonly string[] | undefined;
}

export interface ResolvedRenderer {
  renderer: EditorRenderer;
  /** One line: why. */
  reason: string;
}

/** Flags Penpot enables by default that decide the renderer (`flags.cljc` `default`). */
const DEFAULT_ON = new Set(['render-switch', 'feature-render-wasm']);

/** Whether `flag` ends up on: the defaults, then `enable-…` / `disable-…` in order. */
export function flagOn(flags: string | undefined, flag: string): boolean {
  let on = DEFAULT_ON.has(flag);
  for (const w of (flags ?? '').split(/\s+/)) {
    if (w === `enable-${flag}`) on = true;
    else if (w === `disable-${flag}`) on = false;
  }
  return on;
}

export function resolveEditorRenderer(f: RendererFacts): ResolvedRenderer {
  if (flagOn(f.flags, 'render-switch')) {
    return f.profileRenderer === 'wasm'
      ? { renderer: 'wasm', reason: 'the profile chose the WebGL (wasm) renderer' }
      : {
          renderer: 'svg',
          reason: `the profile's renderer setting is ${typeof f.profileRenderer === 'string' ? f.profileRenderer : 'unset (svg)'}`,
        };
  }
  if (flagOn(f.flags, 'feature-render-wasm'))
    return { renderer: 'wasm', reason: 'the instance enables render-wasm/v1 for everyone' };
  if (f.teamFeatures?.includes('render-wasm/v1'))
    return { renderer: 'wasm', reason: 'the team has render-wasm/v1' };
  return { renderer: 'svg', reason: 'render-wasm/v1 is off for the team' };
}

/** `var penpotFlags = "…";` of a Penpot `config.js`. */
export function parsePenpotFlags(configJs: string): string | undefined {
  return /penpotFlags\s*=\s*(["'])(.*?)\1/.exec(configJs)?.[2];
}

/** A `?wasm=` override or `PENPOT_EDITOR_RENDERER`: `wasm`, `svg`, else undefined (auto). */
export function parseRendererOverride(v: string | undefined): EditorRenderer | undefined {
  const s = v?.trim().toLowerCase();
  if (s === 'wasm' || s === 'svg') return s;
  if (s === 'cljs') return 'svg';
  return undefined;
}
