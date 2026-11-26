/**
 * Regenerate the versioned font catalogs in `src/fonts/data/` from Penpot's
 * sources. Penpot is read as a SPEC: this script parses its data (the bundled
 * font list and the Google Fonts JSON it ships), it does not import or run
 * Penpot code.
 *
 * Sources (in Penpot's repository):
 *   - `common/src/app/common/fonts.cljs`  → `(def local-fonts [...])`, the
 *     fonts bundled with the frontend (served from `<public-uri>/fonts/`), and
 *     the name of the Google Fonts JSON baked in (`preload-gfonts "fonts/…"`).
 *   - `common/resources/fonts/gfonts.<date>.json` → Google Fonts API dump.
 *
 * Usage:
 *   node scripts/extract-fonts.mts [--penpot <path-to-penpot-repo>] [--ref <git-ref>]
 *                                  [--check <penpot-base-url>]
 *
 *   --penpot  local checkout (default: $PENPOT_SRC, else ../penpot next to this repo)
 *   --ref     read the files from GitHub (penpot/penpot at <ref>) instead of a checkout
 *   --check   after writing, HEAD every builtin font file and a sample of Google
 *             TTFs on that instance to make sure the URL conventions hold.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, '../src/fonts/data');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const ref = arg('ref');
const penpotDir = resolve(
  arg('penpot') ?? process.env['PENPOT_SRC'] ?? join(here, '../../../../penpot'),
);

async function readSource(path: string): Promise<string> {
  if (ref) {
    const url = `https://raw.githubusercontent.com/penpot/penpot/${ref}/${path}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`GET ${url} → ${res.status}`);
    return res.text();
  }
  const p = join(penpotDir, path);
  if (!existsSync(p)) throw new Error(`Missing ${p}. Pass --penpot <dir> or --ref <git-ref>.`);
  return readFileSync(p, 'utf8');
}

function sourceRevision(): string {
  if (ref) return ref;
  try {
    return execFileSync('git', ['-C', penpotDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

// ---------------------------------------------------------------------------
// Builtin fonts: a tolerant EDN reader for the `local-fonts` vector. It only
// understands what that literal uses: maps of `:keyword "string"` pairs and
// nested vectors of such maps.
// ---------------------------------------------------------------------------

interface BuiltinVariant {
  id: string;
  name: string;
  weight: string;
  style: string;
  suffix?: string;
  ttfUrl?: string;
}

interface BuiltinFont {
  id: string;
  name: string;
  family: string;
  variants: BuiltinVariant[];
}

function extractDefBlock(src: string, name: string): string {
  const start = src.indexOf(`(def ${name}`);
  if (start < 0) throw new Error(`(def ${name} …) not found`);
  const open = src.indexOf('[', start);
  let depth = 0;
  let inStr = false;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (ch === '\\') i++;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  throw new Error(`Unbalanced (def ${name} …)`);
}

const camel = (k: string): string => k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

function parseFlatMap(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /:([a-z][\w-]*)\s+"((?:[^"\\]|\\.)*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) out[camel(m[1]!)] = m[2]!;
  return out;
}

function parseLocalFonts(src: string): BuiltinFont[] {
  const block = extractDefBlock(src, 'local-fonts');
  const fonts: BuiltinFont[] = [];
  // Each font: `{:id … :variants [ {…} {…} ]}`.
  const fontRe = /\{([^{}[\]]*):variants\s*\[([\s\S]*?)\]\s*\}/g;
  let m: RegExpExecArray | null;
  while ((m = fontRe.exec(block))) {
    const head = parseFlatMap(m[1]!);
    const variants = [...m[2]!.matchAll(/\{([^{}]*)\}/g)].map((v) => parseFlatMap(v[1]!));
    fonts.push({
      id: head['id']!,
      name: head['name']!,
      family: head['family']!,
      variants: variants.map((v) => ({
        id: v['id']!,
        name: v['name']!,
        weight: v['weight']!,
        style: v['style']!,
        ...(v['suffix'] ? { suffix: v['suffix'] } : {}),
        ...(v['ttfUrl'] ? { ttfUrl: v['ttfUrl'] } : {}),
      })),
    });
  }
  if (fonts.length === 0) throw new Error('local-fonts parsed to an empty list');
  return fonts;
}

// ---------------------------------------------------------------------------
// Google fonts: keep what a writer needs (family, category, variant ids in
// Penpot's order) plus the TTF file hash per variant so the measurer can load
// the exact file Penpot's WASM renderer loads. The full gstatic URL is
// `https://fonts.gstatic.com/s/<lowercase family without spaces>/<version>/<hash>.<ext>`;
// the script asserts that convention and stores only `<hash>[.otf]`.
// ---------------------------------------------------------------------------

interface GFontItem {
  family: string;
  category?: string;
  version: string;
  variants: string[];
  files: Record<string, string>;
}

const GSTATIC = /^https:\/\/fonts\.gstatic\.com\/s\/([^/]+)\/([^/]+)\/([^/]+?)\.(ttf|otf)$/;

function compactGoogle(items: GFontItem[]): unknown[] {
  return items.map((item) => {
    const dir = item.family.toLowerCase().replace(/ /g, '');
    const files = item.variants.map((v) => {
      const url = item.files[v];
      if (!url) return '';
      const m = GSTATIC.exec(url);
      if (!m || m[1] !== dir || m[2] !== item.version) {
        throw new Error(`Unexpected gstatic URL for ${item.family} ${v}: ${url}`);
      }
      return m[4] === 'ttf' ? m[3]! : `${m[3]}.${m[4]}`;
    });
    return [item.family, item.category ?? '', item.version, item.variants, files];
  });
}

// ---------------------------------------------------------------------------

const fontsCljs = await readSource('common/src/app/common/fonts.cljs');
const gfontsPath = /\(preload-gfonts\s+"([^"]+)"\)/.exec(fontsCljs)?.[1];
if (!gfontsPath) throw new Error('preload-gfonts path not found in fonts.cljs');
const gfontsVersion = /gfonts\.([\d.]+)\.json$/.exec(gfontsPath)?.[1] ?? 'unknown';
const gfonts = JSON.parse(await readSource(`common/resources/${gfontsPath}`)) as {
  items: GFontItem[];
};

const revision = sourceRevision();
const builtin = parseLocalFonts(fontsCljs);
mkdirSync(outDir, { recursive: true });

writeFileSync(
  join(outDir, 'builtin-fonts.json'),
  JSON.stringify(
    {
      generatedBy: 'scripts/extract-fonts.mts',
      source: 'penpot common/src/app/common/fonts.cljs (local-fonts)',
      penpotRevision: revision,
      fonts: builtin,
    },
    null,
    2,
  ) + '\n',
);

const families = compactGoogle(gfonts.items);
writeFileSync(
  join(outDir, 'google-fonts.json'),
  '{\n' +
    `"generatedBy":"scripts/extract-fonts.mts",\n` +
    `"source":${JSON.stringify(`penpot common/resources/${gfontsPath}`)},\n` +
    `"version":${JSON.stringify(gfontsVersion)},\n` +
    `"penpotRevision":${JSON.stringify(revision)},\n` +
    `"format":["family","category","version","variantIds","ttfHashes"],\n` +
    '"families":[\n' +
    families.map((f) => JSON.stringify(f)).join(',\n') +
    '\n]}\n',
);

console.log(
  `builtin: ${builtin.length} font(s), ${builtin.reduce((n, f) => n + f.variants.length, 0)} variants`,
);
// Keep the files in the repo's formatting so regenerating gives a clean diff.
try {
  execFileSync(
    'npx',
    ['oxfmt', join(outDir, 'builtin-fonts.json'), join(outDir, 'google-fonts.json')],
    {
      cwd: resolve(here, '../../..'),
      stdio: 'ignore',
    },
  );
} catch {
  console.warn('oxfmt not available; data files left unformatted');
}

console.log(`google: ${families.length} families (gfonts ${gfontsVersion}), penpot ${revision}`);

// ---------------------------------------------------------------------------
// Optional instance check.
// ---------------------------------------------------------------------------

const check = arg('check');
if (check) {
  const base = check.replace(/\/$/, '');
  const urls: string[] = [];
  for (const f of builtin) {
    for (const v of f.variants) {
      if (v.ttfUrl) urls.push(`${base}/fonts/${v.ttfUrl}`);
      urls.push(`${base}/fonts/${f.family}-${v.suffix ?? v.id}.woff`);
    }
  }
  for (const item of gfonts.items.filter((i) =>
    ['Inter', 'Roboto', 'Fira Code'].includes(i.family),
  )) {
    for (const v of item.variants.slice(0, 3)) {
      urls.push(
        item.files[v]!.replace('https://fonts.gstatic.com/s', `${base}/internal/gfonts/font`),
      );
    }
  }
  let bad = 0;
  for (const url of urls) {
    const res = await fetch(url, { method: 'GET' });
    await res.arrayBuffer();
    if (!res.ok) {
      bad++;
      console.error(`  ${res.status} ${url}`);
    }
  }
  console.log(
    `instance check: ${urls.length - bad}/${urls.length} font files reachable on ${base}`,
  );
  if (bad) process.exitCode = 1;
}
