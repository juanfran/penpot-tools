/**
 * The npm package `penpot-tools-mcp`, built in `apps/mcp/dist-npm`: the
 * server as one file, so installing it takes neither git, pnpm nor the rest
 * of this repo. `next-version.mjs` gives each release its
 * version; the one in `package.json` is where a new series starts.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { writeBundle } from '../bin/bundle.mjs';

const mcp = resolve(import.meta.dirname, '..');
const root = resolve(mcp, '..', '..');
const out = join(mcp, 'dist-npm');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'bin'), { recursive: true });
const { inputs } = await writeBundle(join(out, 'dist'));
copyFileSync(join(mcp, 'npm', 'penpot-tools-mcp.mjs'), join(out, 'bin', 'penpot-tools-mcp.mjs'));
copyFileSync(join(mcp, 'npm', 'README.md'), join(out, 'README.md'));
copyFileSync(join(root, 'LICENSE'), join(out, 'LICENSE'));
writeFileSync(join(out, 'THIRD_PARTY_LICENSES.txt'), thirdPartyLicenses(inputs));

/** The versions the lockfile has: what was tested is what gets installed. */
const require = createRequire(join(mcp, 'package.json'));
const installed = (name) => readJson(require.resolve(`${name}/package.json`)).version;
const { version, license } = readJson(join(mcp, 'package.json'));
writeFileSync(
  join(out, 'package.json'),
  `${JSON.stringify(
    {
      name: 'penpot-tools-mcp',
      version,
      description:
        'MCP server that lets AI agents read, build and edit Penpot designs. No plugin, no open tab.',
      keywords: ['penpot', 'mcp', 'mcp-server', 'model-context-protocol', 'design', 'ai', 'claude'],
      homepage: 'https://juanfran.github.io/penpot-tools/',
      bugs: 'https://github.com/juanfran/penpot-tools/issues',
      // npm checks it against the repository that publishes
      repository: {
        type: 'git',
        url: 'git+https://github.com/juanfran/penpot-tools.git',
        directory: 'apps/mcp',
      },
      license,
      type: 'module',
      bin: { 'penpot-tools-mcp': 'bin/penpot-tools-mcp.mjs' },
      dependencies: { oxfmt: installed('oxfmt'), playwright: installed('playwright') },
      engines: { node: '>=22.12' },
    },
    null,
    2,
  )}\n`,
);
console.log(out);

/** The license text of every npm package in the bundle. */
function thirdPartyLicenses(files) {
  const folders = new Set(
    files
      .map((f) => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(f)?.[1])
      .filter((f) => f !== undefined),
  );
  const texts = new Map();
  for (const folder of folders) {
    const dir = join(root, folder);
    const pkg = readJson(join(dir, 'package.json'));
    const file = readdirSync(dir).find((f) => /^(licen[sc]e|copying)/i.test(f));
    const text = file && existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8') : '';
    texts.set(`${pkg.name} ${pkg.version} (${pkg.license ?? 'see below'})`, text.trim());
  }
  return [...texts]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([title, text]) => `${title}\n${'-'.repeat(title.length)}\n${text}\n`)
    .join('\n\n');
}
