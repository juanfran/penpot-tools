/**
 * The server as one file: `dist/mcp.mjs`, bundled from the TypeScript sources
 * when they changed (~0.2 s) and reused otherwise, so a start does not
 * transpile and resolve hundreds of modules. There is no build step to
 * remember: after a `git pull`, a branch switch or an edit, the next start
 * bundles again.
 */
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..', '..');
const mcp = join(root, 'apps', 'mcp');
/** Read at run time next to the module that asks for them (`fonts/catalog.ts`). */
const fontData = join(root, 'packages', 'penpot-text', 'src', 'fonts', 'data');

/** Changes when the file does; `null` if it is gone. */
function stampOf(file) {
  const s = statSync(file, { throwIfNoEntry: false });
  return s ? `${s.mtimeMs}:${s.size}` : null;
}

function isFresh(out, manifest) {
  if (!stampOf(out)) return false;
  let inputs;
  try {
    ({ inputs } = JSON.parse(readFileSync(manifest, 'utf8')));
  } catch {
    return false;
  }
  return Object.entries(inputs).every(([file, stamp]) => stampOf(join(root, file)) === stamp);
}

/** Whole files only: another client may be starting the server right now. */
function replaceFile(file, write) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    write(tmp);
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** The bundle and the font data it reads, written to `dist`. Also what npm gets (`scripts/build-package.mjs`). */
export async function writeBundle(dist, out = join(dist, 'mcp.mjs')) {
  const { buildSync } = await import('esbuild');
  const { metafile, outputFiles } = buildSync({
    absWorkingDir: root,
    entryPoints: [join(mcp, 'src', 'index.ts')],
    outfile: out,
    bundle: true,
    write: false,
    metafile: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    // they load files of their own (browsers, a native binding)
    external: ['playwright', 'oxfmt'],
    // CommonJS dependencies call `require`
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
    logLevel: 'silent',
  });
  const data = readdirSync(fontData);
  mkdirSync(join(dist, 'data'), { recursive: true });
  for (const name of data) {
    replaceFile(join(dist, 'data', name), (tmp) => copyFileSync(join(fontData, name), tmp));
  }
  replaceFile(out, (tmp) => writeFileSync(tmp, outputFiles[0].contents));
  return { inputs: Object.keys(metafile.inputs), data };
}

async function build(out, manifest, dist) {
  const started = Date.now();
  const { inputs: sources, data } = await writeBundle(dist, out);
  const files = [
    ...sources,
    ...data.map((name) => relative(root, join(fontData, name))),
    'pnpm-lock.yaml',
    'apps/mcp/package.json',
    'apps/mcp/bin/bundle.mjs',
  ];
  const inputs = {};
  for (const file of files) {
    const stat = statSync(join(root, file), { throwIfNoEntry: false });
    // edited while bundling: the bundle may have the old text, so never fresh
    inputs[file] = stat && stat.mtimeMs < started ? stampOf(join(root, file)) : 'changed';
  }
  replaceFile(manifest, (tmp) => writeFileSync(tmp, JSON.stringify({ inputs })));
}

/** Path of an up-to-date bundle, and whether it was just built. */
export async function bundledServer({ dist = join(mcp, 'dist') } = {}) {
  const out = join(dist, 'mcp.mjs');
  const manifest = join(dist, 'inputs.json');
  if (isFresh(out, manifest)) return { file: out, built: false };
  await build(out, manifest, dist);
  return { file: out, built: true };
}
