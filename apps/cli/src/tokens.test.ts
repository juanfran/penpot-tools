import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getTokensStatus, planTokens, simulate } from '@penpot-tools/penpot-edit';
import { makeFile } from '@penpot-tools/penpot-edit/testing';
import { isMultiSet, prefixMultiSet } from './commands/tokens.ts';
import { FIXTURES, harness, SECRET } from './test-helpers.ts';

const DOC = join(FIXTURES, 'tokens.json');

function setup() {
  const file = makeFile();
  const h = harness([file]);
  return { file, h };
}

describe('tokens sync', () => {
  it('imports sets, tokens and themes, then a second run writes nothing', async () => {
    const { file, h } = setup();
    const first = await h.run('tokens', 'sync', DOC, '--file', file.id);
    expect(first.code, first.err).toBe(0);
    expect(first.out).toMatch(/^tokens sync: written \d+ change\(s\)/);
    expect(first.out).toContain('+ token set core');
    expect(first.out).toContain('+ token color.brand (set core)');
    expect(first.out).toContain('+ theme Mode/Dark');
    const lib = h.client.server(file.id).tokens!;
    expect(lib.sets.map((s) => s.name)).toEqual(['core', 'dark']);
    expect(lib.sets[0]!.tokens.map((t) => t.name).sort()).toEqual([
      'color.brand',
      'color.ink',
      'color.paper',
      'radius.m',
      'space.m',
      'space.s',
    ]);

    const writes = h.writes();
    const second = await h.run('tokens', 'sync', DOC, '--file', file.id, '--json');
    expect(second.code).toBe(0);
    expect(second.json).toMatchObject({ status: 'noop', changes: 0, writeId: null });
    expect(h.writes()).toBe(writes);
  });

  it('updates changed values in place and never deletes without --prune', async () => {
    const { file, h } = setup();
    await h.run('tokens', 'sync', DOC, '--file', file.id);
    const doc = JSON.parse(
      JSON.stringify(await import(DOC, { with: { type: 'json' } }).then((m) => m.default)),
    );
    doc.core.color.brand.$value = '#0044cc';
    delete doc.core.space;
    delete doc.dark;
    doc.$themes = doc.$themes.slice(0, 1);
    doc.$metadata.tokenSetOrder = ['core'];
    const edited = join(h.dir, 'edited.json');
    writeFileSync(edited, JSON.stringify(doc));
    const ids = h.client.server(file.id).tokens!.sets[0]!.tokens.map((t) => t.id);

    const r = await h.run('tokens', 'sync', edited, '--file', file.id, '--json');
    expect(r.code).toBe(0);
    expect(r.json.library).toEqual([
      expect.objectContaining({ kind: 'modified', what: 'token', name: 'color.brand' }),
    ]);
    const lib = h.client.server(file.id).tokens!;
    expect(lib.sets.map((s) => s.name)).toEqual(['core', 'dark']);
    const brand = lib.sets[0]!.tokens.find((t) => t.name === 'color.brand')!;
    expect(brand.value).toBe('#0044cc');
    expect(ids).toContain(brand.id); // same token, updated

    const dry = await h.run(
      'tokens',
      'sync',
      edited,
      '--file',
      file.id,
      '--prune',
      '--dry-run',
      '--json',
    );
    expect(dry.json.status).toBe('dry-run');
    expect([...dry.json.pruned].sort()).toEqual([
      'set dark',
      'token space.m (set core)',
      'token space.s (set core)',
    ]);
    expect(h.client.server(file.id).tokens!.sets).toHaveLength(2);

    const pruned = await h.run('tokens', 'sync', edited, '--file', file.id, '--prune');
    expect(pruned.code, pruned.err).toBe(0);
    expect(pruned.out).toContain('- token set dark');
    expect(pruned.out).toContain('- token space.m (set core)');
    const after = h.client.server(file.id).tokens!;
    expect(after.sets.map((s) => s.name)).toEqual(['core']);
    expect(after.sets[0]!.tokens.map((t) => t.name).sort()).toEqual([
      'color.brand',
      'color.ink',
      'color.paper',
      'radius.m',
    ]);
  });

  it('--set-prefix namespaces the sets and limits --prune to them', async () => {
    const { file, h } = setup();
    const own = join(h.dir, 'own.json');
    writeFileSync(own, JSON.stringify({ local: { $type: 'color', mine: { $value: '#ff0000' } } }));
    await h.run('tokens', 'sync', own, '--file', file.id, '--set-name', 'designers');
    const r = await h.run(
      'tokens',
      'sync',
      DOC,
      '--file',
      file.id,
      '--set-prefix',
      'repo',
      '--prune',
    );
    expect(r.code, r.err).toBe(0);
    const lib = h.client.server(file.id).tokens!;
    expect(lib.sets.map((s) => s.name)).toEqual(['designers', 'repo/core', 'repo/dark']);
    expect(lib.themes.find((t) => t.name === 'Dark')?.sets.sort()).toEqual([
      'repo/core',
      'repo/dark',
    ]);
  });

  it('prefixes every reference to a set in a multi-set document', () => {
    const doc = {
      a: {},
      $themes: [{ name: 'T', group: '', selectedTokenSets: { a: 'enabled' } }],
      $metadata: { tokenSetOrder: ['a'], activeSets: ['a'] },
    };
    expect(isMultiSet(doc, 'auto')).toBe(true);
    expect(isMultiSet({ a: {} }, 'auto')).toBe(false);
    expect(prefixMultiSet(doc, 'ci/')).toEqual({
      'ci/a': {},
      $themes: [{ name: 'T', group: '', selectedTokenSets: { 'ci/a': 'enabled' } }],
      $metadata: { tokenSetOrder: ['ci/a'], activeSets: ['ci/a'] },
    });
  });

  it('exits 1 when Penpot rejects the write, and never prints the token', async () => {
    const { file, h } = setup();
    h.client.rejectNextWrite({
      error: { type: 'validation', code: 'nope', hint: `bad ${SECRET}` },
    });
    const r = await h.run('tokens', 'sync', DOC, '--file', file.id);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/REJECTED/);
    expect(r.out + r.err).not.toContain(SECRET);
    expect(r.out).toContain('***');
  });

  it('usage errors exit 2', async () => {
    const { h } = setup();
    expect((await h.run('tokens', 'sync', DOC)).code).toBe(2);
    expect((await h.run('tokens', 'sync', '--file', 'x')).code).toBe(2);
    expect((await h.run('tokens', 'sync', DOC, '--file', 'x', '--bogus')).code).toBe(2);
    const noToken = harness([], { env: {} });
    const r = await noToken.run('tokens', 'sync', DOC, '--file', 'x');
    expect(r.code).toBe(2);
    expect(r.err).toContain('PENPOT_TOKEN');
  });

  it('reads the token from --token-file', async () => {
    const { file, h } = setup();
    const tf = join(h.dir, 'token');
    writeFileSync(tf, `${SECRET}\n`);
    let seen = '';
    h.rt.env = {};
    const prev = h.rt.createClient!;
    h.rt.createClient = (cfg) => {
      seen = cfg.token;
      return prev(cfg);
    };
    const r = await h.run(
      'tokens',
      'sync',
      DOC,
      '--file',
      file.id,
      '--token-file',
      tf,
      '--dry-run',
    );
    expect(r.code, r.err).toBe(0);
    expect(seen).toBe(SECRET);
  });
});

describe('tokens sync under an active theme', () => {
  /** A file whose theme "mode/Light" is on, and a document without $metadata. */
  function themed() {
    const base = makeFile();
    const plan = planTokens(base, [
      { op: 'create-set', name: 'core', tokens: [{ name: 'space.m', type: 'spacing', value: 8 }] },
      { op: 'create-theme', group: 'mode', name: 'Light', sets: ['core'], active: true },
    ]);
    const file = simulate(base, plan.changes).post;
    const h = harness([file]);
    const doc = join(h.dir, 'brand.json');
    writeFileSync(doc, JSON.stringify({ color: { $type: 'color', brand: { $value: '#ff0066' } } }));
    return { file, h, doc };
  }

  it('says how the CLI switches the set on, with no MCP op fields as if they were flags', async () => {
    const { file, h, doc } = themed();
    const r = await h.run('tokens', 'sync', doc, '--file', file.id, '--set-name', 'brand');
    expect(r.code, r.err).toBe(0);
    const w = r.out.split('\n').find((l) => /left inactive/.test(l))!;
    expect(w).toContain('--activate switches them on by hand');
    expect(w).toContain('the CLI has no theme command');
    expect(w).not.toMatch(/activate: true/);
  });

  it('--activate switches the synced set on (the theme goes off, warned); with --no-activate it is a usage error', async () => {
    const { file, h, doc } = themed();
    const r = await h.run(
      'tokens',
      'sync',
      doc,
      '--file',
      file.id,
      '--set-name',
      'brand',
      '--activate',
    );
    expect(r.code, r.err).toBe(0);
    const server = h.client.server(file.id);
    const brand = server.tokens!.sets.find((s) => s.name === 'brand')!;
    const st = getTokensStatus(server)!;
    expect(st.activeThemeIds).toEqual([]);
    expect(st.activeSetIds).toContain(brand.id);
    expect(r.out).toMatch(/turned off the active theme\(s\) "mode\/Light"/);
    expect(r.out).toMatch(/Penpot's Themes panel/);
    expect(r.out).not.toMatch(/\(update-theme \{theme, addSets\}\) and activate-theme/);
    const both = await h.run(
      'tokens',
      'sync',
      doc,
      '--file',
      file.id,
      '--activate',
      '--no-activate',
    );
    expect(both.code).toBe(2);
  });
});
