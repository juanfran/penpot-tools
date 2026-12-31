#!/usr/bin/env node
// A development (shadow-cljs `compile`) build of Penpot's frontend JS for a
// release tag, to lay over a release Docker image. The editor oracle of the
// `components` and `layout` conformance suites dispatches the editor's own
// events through the namespaces a development build publishes on
// `globalThis`; release builds (advanced compilation) do not have them.
//
//   node scripts/penpot-dev-frontend.mjs build <frontend version> [--out <dir>]
//   node scripts/penpot-dev-frontend.mjs version <base url>   print an instance's frontend version
//
// <frontend version> is the image's `?version=` of index.html (e.g.
// 2.19.5-1795510585): its tag (2.19.5) picks the sources, and the whole
// string is baked in as `app.config/compiled-version-tag`, or the app sees
// "stale JS" and reloads forever. `build` downloads the tag's sources
// (frontend/, common/, render-wasm/src/), writes the `api/shared.js` enums
// the render-wasm build would emit, and compiles the `main` build in
// development mode with devtools off. The output (`<out>/js/`: module entry
// files + `cljs-runtime/`) replaces only the app's own modules; libs.js, the
// worker, render-wasm, translations and CSS stay those of the image.
// Default out: tmp/penpot-dev-frontend/<frontend version>. Already built
// (cljs-runtime/cljs.core.js present) = nothing to do.
//
// The compile runs in Penpot's devenv image (it has Java and Clojure), so the
// machine needs only Docker; PENPOT_DEV_FRONTEND_CLOJURE=<path> compiles with
// a local Clojure CLI (JDK ≥ 23) instead. Dependencies are kept in
// tmp/penpot-dev-frontend/.cache. A build takes about a minute; the output is
// ~65 MB.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { frontendInfo } from '../packages/penpot-edit/src/testing/conformance-env.ts';
import { REPO } from './lib/penpot-instance.mjs';

const SOURCES = 'https://codeload.github.com/penpot/penpot/tar.gz/refs/tags';

function die(msg) {
  console.error(`penpot-dev-frontend: ${msg}`);
  process.exit(2);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.error) die(`${cmd}: ${r.error.message}`);
  if (r.status !== 0) die(`${cmd} ${args.join(' ')} exited with ${r.status}`);
}

/** `2.19.5-1795510585` (the index.html `?version=`) → `2.19.5`. */
function tagOf(frontendVersion) {
  const m = /^(\d+\.\d+\.\d+(?:-RC\d+)?)(?:-\d+)?$/.exec(frontendVersion ?? '');
  if (!m) throw new Error(`not a release frontend version: ${frontendVersion}`);
  return m[1];
}

function defaultOut(version) {
  return path.join(REPO, 'tmp/penpot-dev-frontend', version);
}

function isBuilt(out) {
  return fs.existsSync(path.join(out, 'js/cljs-runtime/cljs.core.js'));
}

/** `FooBar` → `foo-bar`, as heck's ToKebabCase does for Rust identifiers. */
function kebab(id) {
  return id
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .toLowerCase();
}

/**
 * `render-wasm/macros` (`#[derive(ToJs)]`) writes every such enum as
 * `export const Name = { "variant-name": discriminant, … };` into
 * `render_wasm_shared.js`, which `render-wasm/build frontend` copies to
 * `frontend/src/app/render_wasm/api/shared.js`. Building the wasm needs Rust
 * + emscripten + Skia; the frontend only needs these numbers, so read them
 * from the Rust sources the same way the macro does.
 */
function renderWasmEnums(srcDir) {
  const out = [];
  const files = fs.readdirSync(srcDir, { recursive: true }).filter((f) => f.endsWith('.rs'));
  for (const f of files.sort()) {
    const text = fs.readFileSync(path.join(srcDir, f), 'utf8');
    const re =
      /#\[derive\(([^)]*)\)\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?enum\s+(\w+)\s*\{/g;
    for (let m; (m = re.exec(text)); ) {
      if (!/\bToJs\b/.test(m[1])) continue;
      // The enum body: up to the brace that closes it.
      let depth = 1;
      let i = re.lastIndex;
      for (; i < text.length && depth; i++) {
        if (text[i] === '{') depth++;
        else if (text[i] === '}') depth--;
      }
      const body = text
        .slice(re.lastIndex, i - 1)
        .replace(/\/\/[^\n]*/g, '')
        .replace(/#\[[^\]]*\]/g, '');
      const variants = [];
      for (const v of body.matchAll(
        /(\w+)\s*(?:\([^)]*\)|\{[^}]*\})?\s*=\s*(0x[0-9a-fA-F]+|\d+)/g,
      )) {
        variants.push([kebab(v[1]), Number(v[2])]);
      }
      if (!variants.length) throw new Error(`${f}: enum ${m[2]} has no discriminants`);
      variants.sort((a, b) => a[1] - b[1]);
      out.push(
        `export const ${m[2]} = {\n${variants.map(([k, n]) => `  "${k}": ${n},`).join('\n')}\n};\n`,
      );
    }
  }
  if (!out.length) throw new Error(`no #[derive(ToJs)] enum under ${srcDir}`);
  return out.join('\n');
}

function fetchSources(tag, dir) {
  const root = `penpot-${tag}`;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const curl = spawnSync('curl', ['-fsSL', '--retry', '3', `${SOURCES}/${tag}`], {
    maxBuffer: 1 << 30,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (curl.status !== 0) die(`could not download the sources of Penpot ${tag}`);
  const tar = spawnSync(
    'tar',
    [
      'xzf',
      '-',
      '--strip-components=1',
      // Directory members extract recursively in GNU tar and bsdtar alike (no --wildcards).
      `${root}/frontend`,
      `${root}/common`,
      `${root}/render-wasm/src`,
    ],
    { cwd: dir, input: curl.stdout, stdio: ['pipe', 'inherit', 'inherit'] },
  );
  if (tar.status !== 0) die('could not unpack the sources');
}

const DEVENV_IMAGE = process.env.PENPOT_DEVENV_IMAGE ?? 'penpotapp/devenv:latest';

/** Run the Clojure CLI in `<src>/frontend`: the devenv image's, or a local one. */
function clojure(src, args) {
  // shadow-cljs.edn reads it into :devtools-url, which must be non-empty.
  const url = 'http://localhost';
  const local = process.env.PENPOT_DEV_FRONTEND_CLOJURE;
  if (local) {
    run(local, args, {
      cwd: path.join(src, 'frontend'),
      env: { ...process.env, SHADOW_SERVER_URL: url },
    });
    return;
  }
  const home = path.join(REPO, 'tmp/penpot-dev-frontend/.cache');
  fs.mkdirSync(home, { recursive: true });
  run('docker', [
    'run',
    '--rm',
    '--entrypoint=clojure',
    // Files written as the caller, not as root.
    ...(process.getuid ? [`--user=${process.getuid()}:${process.getgid()}`] : []),
    `--volume=${home}:/cache`,
    `--volume=${src}:/src`,
    '--workdir=/src/frontend',
    '--env=HOME=/cache',
    // Java takes its home from the user database, where the caller is not.
    '--env=JAVA_TOOL_OPTIONS=-Duser.home=/cache',
    `--env=SHADOW_SERVER_URL=${url}`,
    DEVENV_IMAGE,
    ...args,
  ]);
}

export function build(version, out) {
  if (!version) die('usage: penpot-dev-frontend.mjs build <frontend version> [--out <dir>]');
  const tag = tagOf(version);
  out = path.resolve(out ?? defaultOut(version));
  if (isBuilt(out)) {
    console.log(`BUILT ${out} (cached)`);
    return out;
  }
  const src = path.join(path.dirname(out), `src-${tag}`);
  const started = Date.now();
  console.log(`penpot-dev-frontend: sources of Penpot ${tag}`);
  fetchSources(tag, src);
  fs.writeFileSync(
    path.join(src, 'frontend/src/app/render_wasm/api/shared.js'),
    renderWasmEnums(path.join(src, 'render-wasm/src')),
  );
  // From 2.21 the release pages load everything from `js/<version>/`.
  const versioned = fs
    .readFileSync(path.join(src, 'frontend/src/app/config.cljs'), 'utf8')
    .includes('(goog-define versioned-assets');
  console.log('penpot-dev-frontend: shadow-cljs compile main (development)');
  const js = path.join(src, 'frontend/resources/public/js');
  fs.rmSync(js, { recursive: true, force: true });
  clojure(src, [
    '-M:dev:shadow-cljs',
    'compile',
    'main',
    // No devtools client (it would dial a shadow-cljs server that is not there).
    '--config-merge',
    `{:devtools {:enabled false} :closure-defines {app.config/compiled-version-tag ${JSON.stringify(version)}${versioned ? ' app.config/versioned-assets true' : ''}}}`,
  ]);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  fs.cpSync(js, path.join(out, 'js'), { recursive: true });
  fs.writeFileSync(
    path.join(out, 'build.json'),
    JSON.stringify({ version, tag, builtAt: new Date().toISOString() }, null, 2) + '\n',
  );
  fs.rmSync(src, { recursive: true, force: true });
  if (!isBuilt(out)) die(`the build wrote no cljs-runtime under ${out}/js`);
  console.log(`BUILT ${out} in ${((Date.now() - started) / 1000).toFixed(0)}s`);
  return out;
}

const isMain = (() => {
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1] ?? '')).href;
  } catch {
    return false;
  }
})();
if (isMain) {
  const [cmd, arg, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'build') {
      const i = rest.indexOf('--out');
      build(arg, i >= 0 ? rest[i + 1] : undefined);
    } else if (cmd === 'version') {
      const { version } = await frontendInfo(arg);
      if (!version) die(`no Penpot frontend at ${arg}`);
      console.log(version);
    } else
      die(
        'usage: penpot-dev-frontend.mjs <build <frontend version> [--out <dir>] | version <base url>>',
      );
  } catch (e) {
    die(e.stack ?? String(e));
  }
}
