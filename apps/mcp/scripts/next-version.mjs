/**
 * The version `dist-npm` is to be published as, written into its
 * `package.json` and to `$GITHUB_OUTPUT` (`version=`). Nothing is written when
 * there is nothing to publish: npm has the same files already (and
 * `package.json` starts no later series), or no version at all (the first one
 * is published by hand: docs/development.md).
 *
 * The last published version decides, so releasing needs no commit: its patch
 * number goes up by one, unless `package.json` starts a later series.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export function nextVersion(published, own) {
  const parts = (v) => v.split('.').map(Number);
  const [a, b] = [parts(published), parts(own)];
  const at = [0, 1, 2].find((i) => a[i] !== b[i]);
  return at !== undefined && b[at] > a[at] ? own : `${a[0]}.${a[1]}.${a[2] + 1}`;
}

/** Path → hash of every file of a package; its version does not count. */
export function contentsOf(dir) {
  const out = {};
  for (const name of readdirSync(dir, { recursive: true })) {
    const file = join(dir, name);
    if (!statSync(file).isFile()) continue;
    const path = relative(dir, file).split(sep).join('/');
    let bytes = readFileSync(file);
    if (path === 'package.json') bytes = JSON.stringify({ ...JSON.parse(bytes), version: '' });
    out[path] = createHash('sha256').update(bytes).digest('hex');
  }
  return JSON.stringify(Object.entries(out).sort(([x], [y]) => (x < y ? -1 : 1)));
}

async function main() {
  const dist = resolve(import.meta.dirname, '..', 'dist-npm');
  const file = join(dist, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  const res = await fetch(`https://registry.npmjs.org/${pkg.name}/latest`);
  if (res.status === 404) return console.log(`${pkg.name} is not on npm yet: publish it by hand.`);
  if (!res.ok) throw new Error(`npm answered HTTP ${res.status}`);
  const latest = await res.json();
  const version = nextVersion(latest.version, pkg.version);

  const tmp = mkdtempSync(join(tmpdir(), 'published-'));
  try {
    const tarball = await fetch(latest.dist.tarball);
    if (!tarball.ok) throw new Error(`npm answered HTTP ${tarball.status} for the tarball`);
    writeFileSync(join(tmp, 'p.tgz'), Buffer.from(await tarball.arrayBuffer()));
    mkdirSync(join(tmp, 'out'));
    execFileSync('tar', ['-xzf', join(tmp, 'p.tgz'), '-C', join(tmp, 'out')]);
    const same = contentsOf(join(tmp, 'out', 'package')) === contentsOf(dist);
    if (same && version !== pkg.version)
      return console.log(`${pkg.name} ${latest.version} is up to date.`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  writeFileSync(file, `${JSON.stringify({ ...pkg, version }, null, 2)}\n`);
  console.log(`${pkg.name} ${latest.version} → ${version}`);
  if (process.env['GITHUB_OUTPUT'])
    appendFileSync(process.env['GITHUB_OUTPUT'], `version=${version}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
