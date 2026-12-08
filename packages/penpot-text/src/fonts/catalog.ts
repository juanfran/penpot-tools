import { readFileSync } from 'node:fs';
import type {
  FontCatalog,
  FontEntry,
  FontStyle,
  FontVariant,
  TeamFontVariantRow,
} from './types.ts';

// ---------------------------------------------------------------------------
// Id conventions (Penpot spec: common/src/app/common/fonts.clj[s],
// frontend/src/app/main/data/fonts.cljs)
// ---------------------------------------------------------------------------

/**
 * Penpot's Google font id: `gfont-` + slug of the family. The slug lowercases,
 * drops everything that is not a word char or whitespace and turns whitespace
 * runs into `-` (`Open Sans` → `gfont-open-sans`, `M PLUS 1p` → `gfont-m-plus-1p`).
 */
export function googleFontId(family: string): string {
  const slug = family
    .toLowerCase()
    .replace(/[^\w\s]+/g, '')
    .replace(/\s+/g, '-');
  return `gfont-${slug}`;
}

/** Custom (team-uploaded) font id: `custom-<font uuid>`. */
export function customFontId(fontUuid: string): string {
  return `custom-${fontUuid}`;
}

/**
 * Google variant ids are the API's own (`regular`, `italic`, `700`, `700italic`);
 * the display name is `400`, `400 Italic`, `700`, `700 Italic`.
 */
function googleVariant(id: string, ttfPath: string | undefined): FontVariant | null {
  const files = ttfPath ? { ttf: ttfPath } : {};
  if (id === 'regular') return { id, name: '400', weight: '400', style: 'normal', files };
  if (id === 'italic') return { id, name: '400 Italic', weight: '400', style: 'italic', files };
  const m = /^(\d+)(.*)$/.exec(id);
  if (!m) return null;
  const style: FontStyle = m[2] === 'italic' ? 'italic' : 'normal';
  const name = style === 'italic' ? `${m[1]} Italic` : m[1]!;
  return { id, name, weight: m[1]!, style, files };
}

// ---------------------------------------------------------------------------
// Data files
// ---------------------------------------------------------------------------

interface BuiltinData {
  fonts: {
    id: string;
    name: string;
    family: string;
    variants: {
      id: string;
      name: string;
      weight: string;
      style: string;
      suffix?: string;
      ttfUrl?: string;
    }[];
  }[];
}

type GoogleRow = [
  family: string,
  category: string,
  version: string,
  ids: string[],
  hashes: string[],
];

interface GoogleData {
  version: string;
  families: GoogleRow[];
}

function readData<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(`./data/${name}`, import.meta.url), 'utf8')) as T;
}

let builtinCache: FontEntry[] | null = null;
let googleCache: FontEntry[] | null = null;

/** Fonts bundled with the Penpot frontend (today only Source Sans Pro, id `sourcesanspro`). */
export function builtinFonts(): FontEntry[] {
  if (!builtinCache) {
    builtinCache = readData<BuiltinData>('builtin-fonts.json').fonts.map((f) => ({
      id: f.id,
      family: f.family,
      name: f.name,
      backend: 'builtin',
      category: 'sans-serif',
      variants: f.variants.map((v) => ({
        id: v.id,
        name: v.name,
        weight: v.weight,
        style: v.style === 'italic' ? 'italic' : 'normal',
        files: {
          ...(v.ttfUrl ? { ttf: `fonts/${v.ttfUrl}` } : {}),
          // SVG renderer: `fonts/<family>-<suffix or variant id>.woff`.
          woff: `fonts/${f.family}-${v.suffix ?? v.id}.woff`,
        },
      })),
    }));
  }
  return builtinCache;
}

/** The Google Fonts catalog Penpot offers (when its `google-fonts-provider` flag is on, the default). */
export function googleFonts(): FontEntry[] {
  if (!googleCache) {
    googleCache = readData<GoogleData>('google-fonts.json').families.map(
      ([family, category, version, ids, hashes]) => {
        const dir = family.toLowerCase().replace(/ /g, '');
        const variants: FontVariant[] = [];
        ids.forEach((id, i) => {
          const h = hashes[i];
          const file = h ? (h.includes('.') ? h : `${h}.ttf`) : undefined;
          const v = googleVariant(id, file && `internal/gfonts/font/${dir}/${version}/${file}`);
          if (v) variants.push(v);
        });
        return {
          id: googleFontId(family),
          family,
          name: family,
          backend: 'google' as const,
          ...(category ? { category } : {}),
          variants,
        };
      },
    );
  }
  return googleCache;
}

/** Version of the Google Fonts dump the catalog was generated from (e.g. `2025.11.28`). */
export function googleFontsVersion(): string {
  return readData<GoogleData>('google-fonts.json').version;
}

// ---------------------------------------------------------------------------
// Team fonts
// ---------------------------------------------------------------------------

/**
 * Map `get-font-variants` rows to catalog entries the way Penpot's frontend
 * does: group by font uuid, id `custom-<uuid>`, family = `fontFamily`,
 * variant id `<style>-<weight>` (`normal-400`, `italic-700`), variants sorted
 * by weight then normal before italic.
 */
export function teamFontsFromVariants(rows: readonly TeamFontVariantRow[]): FontEntry[] {
  const groups = new Map<string, TeamFontVariantRow[]>();
  for (const row of rows) {
    const list = groups.get(row.fontId) ?? [];
    list.push(row);
    groups.set(row.fontId, list);
  }
  const out: FontEntry[] = [];
  for (const [fontUuid, items] of groups) {
    const variants = items
      .map((row): FontVariant => {
        const style: FontStyle = row.fontStyle === 'italic' ? 'italic' : 'normal';
        const weight = String(row.fontWeight);
        const asset = (id?: string | null) => (id ? `assets/by-id/${id}` : undefined);
        const files: FontVariant['files'] = {};
        const ttf = asset(row.ttfFileId);
        const woff = asset(row.woff1FileId);
        const woff2 = asset(row.woff2FileId);
        if (ttf) files.ttf = ttf;
        if (woff) files.woff = woff;
        if (woff2) files.woff2 = woff2;
        return {
          id: `${style}-${weight}`,
          name: row.variantName || (style === 'italic' ? `${weight} Italic` : weight),
          weight,
          style,
          files,
        };
      })
      .sort(
        (a, b) =>
          Number(a.weight) - Number(b.weight) ||
          (a.style === 'normal' ? 0 : 1) - (b.style === 'normal' ? 0 : 1),
      );
    out.push({
      id: customFontId(fontUuid),
      family: items[0]!.fontFamily,
      name: items[0]!.fontFamily,
      backend: 'custom',
      variants,
      requiresAuth: true,
    });
  }
  return out;
}

export interface FetchTeamFontsOptions {
  baseUrl: string;
  token: string;
  teamId: string;
  fetch?: typeof globalThis.fetch;
  /** `x-client` header. Default `penpot-tools/penpot-text`. */
  clientName?: string;
}

/** Call `get-font-variants` for a team and map the rows (see {@link teamFontsFromVariants}). */
export async function fetchTeamFonts(opts: FetchTeamFontsOptions): Promise<FontEntry[]> {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const base = opts.baseUrl.replace(/\/$/, '');
  const res = await fetchFn(`${base}/api/rpc/command/get-font-variants`, {
    method: 'POST',
    headers: {
      authorization: `Token ${opts.token}`,
      'content-type': 'application/json',
      accept: 'application/json',
      'x-client': opts.clientName ?? 'penpot-tools/penpot-text',
    },
    body: JSON.stringify({ teamId: opts.teamId }),
  });
  if (!res.ok) throw new Error(`get-font-variants failed: ${res.status} ${await res.text()}`);
  return teamFontsFromVariants((await res.json()) as TeamFontVariantRow[]);
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

const BACKEND_RANK: Record<string, number> = { custom: 0, builtin: 1, google: 2 };

/** Lookup key: lowercase, quotes stripped, whitespace collapsed. */
export function familyKey(family: string): string {
  return family
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/** Build a catalog from entries. Later entries with an existing id replace earlier ones. */
export function createFontCatalog(fonts: readonly FontEntry[]): FontCatalog {
  const byId = new Map<string, FontEntry>();
  for (const f of fonts) byId.set(f.id, f);
  const all = [...byId.values()];
  const byKey = new Map<string, FontEntry[]>();
  const add = (key: string, f: FontEntry) => {
    const list = byKey.get(key) ?? [];
    if (!list.includes(f)) list.push(f);
    byKey.set(key, list);
  };
  for (const f of all) {
    add(familyKey(f.family), f);
    add(familyKey(f.name), f);
    add(f.id.toLowerCase(), f);
  }
  for (const list of byKey.values()) {
    list.sort((a, b) => BACKEND_RANK[a.backend]! - BACKEND_RANK[b.backend]!);
  }
  return { fonts: all, byId, byKey };
}

let defaultCatalog: FontCatalog | null = null;

/** Builtin + Google fonts (no team fonts). Cached. */
export function penpotFontCatalog(): FontCatalog {
  defaultCatalog ??= createFontCatalog([...builtinFonts(), ...googleFonts()]);
  return defaultCatalog;
}

/** Builtin + Google + the given team fonts (team fonts win family-name lookups). */
export function catalogWithTeamFonts(teamFonts: readonly FontEntry[]): FontCatalog {
  return createFontCatalog([...builtinFonts(), ...googleFonts(), ...teamFonts]);
}
