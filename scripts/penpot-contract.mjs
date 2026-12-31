#!/usr/bin/env node
// What penpot-tools depends on in Penpot, read from Penpot's source (nothing
// runs) and compared with a committed snapshot, or between two versions. Run by
// hand and by the /new-penpot-version skill.
//
//   node scripts/penpot-contract.mjs            develop and the newest tag vs the snapshot
//   node scripts/penpot-contract.mjs <a> <b>    what changed from one ref to another
//   --update        accept what develop and the newest tag have now
//   --repo <dir>    read a local clone (never written to) instead of downloading
//
// Exits 1 when there are differences, except with --update.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import {
  acceptedValues,
  diffContracts,
  newestTag,
  readContract,
  renderReport,
  usedCommands,
} from './lib/penpot-contract.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const SNAPSHOT = path.join(REPO, 'scripts/penpot-contract.snapshot.json');
const PENPOT = 'https://github.com/penpot/penpot';
/** What a contract is read from; of everything else only the hashes are needed. */
const SPARSE = ['common/src/app/common', 'backend/src/app/rpc/commands'];

const { values: args, positionals } = parseArgs({
  options: {
    update: { type: 'boolean' },
    repo: { type: 'string' },
  },
  allowPositionals: true,
});

const git = (dir, ...argv) =>
  execFileSync('git', ['-C', dir, ...argv], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

/** The files of `ref` a contract reads, as `{list, read}`. */
function source(dir, ref) {
  const files = new Map(
    git(dir, 'ls-tree', '-r', ref)
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [meta, file] = line.split('\t');
        return [file, meta.split(' ')[2]];
      }),
  );
  return {
    files,
    read: (file) => (files.has(file) ? git(dir, 'show', `${ref}:${file}`) : ''),
  };
}

/** Download only {@link SPARSE} of `refs`, each kept as a branch of the same name. */
function download(dir, refs) {
  git(dir, 'init', '-q');
  git(dir, 'remote', 'add', 'origin', PENPOT);
  git(dir, 'sparse-checkout', 'set', ...SPARSE);
  for (const ref of refs) {
    git(dir, 'fetch', '-q', '--depth=1', '--filter=blob:none', 'origin', ref);
    git(dir, 'checkout', '-q', '-B', ref, 'FETCH_HEAD');
  }
}

const tmp = args.repo ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'penpot-contract-'));
try {
  const dir = args.repo ?? tmp;
  const tags = git(REPO, 'ls-remote', '--tags', '--refs', args.repo ?? PENPOT);
  const refs = positionals.length ? positionals : ['develop', newestTag(tags)];
  if (refs.length !== 2) throw new Error('give two refs to compare, or none');
  if (tmp) download(tmp, refs);
  const refName = (ref) => (args.repo && ref === 'develop' ? 'origin/develop' : ref);
  const contracts = refs.map((ref) => readContract(source(dir, refName(ref))));

  const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));

  if (args.update) {
    const accepted = {};
    for (const key of [...new Set(contracts.flatMap(Object.keys))].sort()) {
      const values = [...new Set(contracts.map((c) => c[key] ?? null))];
      const last = snapshot.accepted[key];
      const same = last?.why && isDeepStrictEqual(acceptedValues(last), values);
      accepted[key] = same ? last : values;
    }
    const commit = git(dir, 'rev-parse', refName('develop')).trim();
    fs.writeFileSync(
      SNAPSHOT,
      JSON.stringify({ develop: commit, tag: refs[1], accepted }, null, 1) + '\n',
    );
    console.log(`snapshot: develop ${commit.slice(0, 10)} and ${refs[1]}`);
  } else {
    const used = usedCommands(REPO, [...contracts, snapshot.accepted]);
    let report;
    if (positionals.length) {
      const accepted = Object.fromEntries(
        Object.entries(contracts[0]).map(([key, value]) => [key, [value]]),
      );
      report = renderReport([[refs[1], diffContracts(accepted, contracts[1], used)]], {
        since: refs[0],
      });
    } else {
      for (const [key, { why }] of Object.entries(snapshot.accepted))
        if (why) console.log(`known on purpose: ${key}: ${why}`);
      report = renderReport(
        refs.map((ref, i) => [ref, diffContracts(snapshot.accepted, contracts[i], used)]),
        { since: snapshot.develop },
      );
    }
    console.log(report || 'no differences');
    if (report) process.exitCode = 1;
  }
} finally {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
}
