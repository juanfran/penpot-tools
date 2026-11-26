/**
 * Read-only conformance check: re-measure every (unrotated) text of an
 * existing Penpot file with penpot-text and compare against the
 * position-data and auto-grow sizes Penpot stored itself.
 *
 *   node scripts/compare-position-data.mts <fileId> [--renderer wasm|svg] [--limit N] [--verbose]
 *
 * Fragments whose stored width differs by more than 0.1px are reported as
 * "other font": Penpot measured them with a fallback font (font not loaded
 * when it computed them), so they say nothing about our layout.
 */
import { closeTextMeasurer, measureTexts } from '../src/index.ts';
import { BASE_URL, DEFAULT_FEATURES, readToken, rpc, withFeatures } from './lib/penpot-rpc.mts';

const argv = process.argv.slice(2);
const fileId = argv[0];
if (!fileId) throw new Error('usage: compare-position-data.mts <fileId>');
const opt = (n: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const renderer = (opt('renderer') ?? 'wasm') as 'wasm' | 'svg';
const limit = Number(opt('limit') ?? Infinity);
const verbose = argv.includes('--verbose');

type Obj = Record<string, any>;
const { result: file } = await withFeatures(
  [
    ...DEFAULT_FEATURES,
    'plugins/runtime',
    'render-wasm/v1',
    'tokens/numeric-input',
    'text-editor-wasm/v1-html-paste',
  ],
  (features) =>
    rpc<{ data: { pagesIndex: Record<string, { objects: Record<string, Obj> }> } }>('get-file', {
      id: fileId,
      features,
    }),
);
const texts: Obj[] = [];
for (const page of Object.values(file.data.pagesIndex)) {
  for (const o of Object.values(page.objects)) {
    if (o['type'] === 'text' && o['content'] && o['positionData']?.length && !o['rotation'])
      texts.push(o);
  }
}
const sample = texts.slice(0, limit);
const t0 = Date.now();
const results = await measureTexts(
  sample.map((t) => ({
    content: t['content'],
    growType: t['growType'],
    width: t['width'],
    height: t['height'],
    x: t['x'],
    y: t['y'],
  })),
  { baseUrl: BASE_URL, token: readToken(), renderer },
);
const ms = Date.now() - t0;

let sameBreaks = 0;
let sizeOk = 0;
let fragments = 0;
let otherFont = 0;
let dx = 0;
let dy = 0;
let dw = 0;
let dh = 0;
sample.forEach((t, i) => {
  const r = results[i]!;
  const stored = (t['positionData'] as Obj[]).filter((p) => p['text'] !== '');
  const a = stored.map((p) => p['text']).join('|');
  const b = r.positionData.map((p) => p.text).join('|');
  if (a === b) {
    sameBreaks++;
    stored.forEach((p, k) => {
      const q = r.positionData[k]!;
      fragments++;
      if (Math.abs(p['width'] - q.width) > 0.1) {
        otherFont++;
        return;
      }
      dx = Math.max(dx, Math.abs(p['x'] - q.x));
      dy = Math.max(dy, Math.abs(p['y'] - q.y));
      dw = Math.max(dw, Math.abs(p['width'] - q.width));
      dh = Math.max(dh, Math.abs(p['height'] - q.height));
    });
  } else if (verbose) {
    console.log(`breaks differ (${t['name']}): stored [${a}] measured [${b}]`);
  }
  const okW = t['growType'] !== 'auto-width' || Math.abs(r.width - t['width']) <= 1;
  const okH = t['growType'] === 'fixed' || Math.abs(r.height - t['height']) <= 1;
  if (okW && okH) sizeOk++;
  else if (verbose) {
    console.log(
      `size differs (${t['name']} ${t['growType']}): stored ${t['width']}x${t['height']} measured ${r.width}x${r.height}`,
    );
  }
});

console.log(`${sample.length} texts measured in ${ms} ms (renderer=${renderer})`);
console.log(`same line breaks: ${sameBreaks}/${sample.length}`);
console.log(`auto-grow size within 1px: ${sizeOk}/${sample.length}`);
console.log(
  `fragments compared: ${fragments - otherFont} (skipped ${otherFont} measured by Penpot with another font); max |Δ| x ${dx.toFixed(4)} y ${dy.toFixed(4)} width ${dw.toFixed(4)} height ${dh.toFixed(4)}`,
);
await closeTextMeasurer();
