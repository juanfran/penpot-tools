import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { componentsOf, componentFullName, type ReplicaFile } from '@penpot-tools/penpot-edit';
import { makeFile } from '@penpot-tools/penpot-edit/testing';
import { buildIcon } from './commands/icons.ts';
import { FIXTURES, harness } from './test-helpers.ts';

type Rec = Record<string, any>;

function components(f: ReplicaFile) {
  return Object.values(componentsOf(f))
    .filter((c) => !c.deleted)
    .map((c) => ({
      id: c.id,
      name: componentFullName(c),
      main: c.mainInstanceId,
      page: c.mainInstancePage,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function subtree(f: ReplicaFile, pageId: string, id: string): Rec[] {
  const objects = f.data.pagesIndex[pageId]!.objects as unknown as Record<string, Rec>;
  const out: Rec[] = [];
  const walk = (i: string) => {
    const s = objects[i]!;
    out.push(s);
    for (const c of s['shapes'] ?? []) walk(c);
  };
  walk(id);
  return out;
}

function setup() {
  const file = makeFile();
  const h = harness([file]);
  const dir = join(h.dir, 'icons');
  cpSync(join(FIXTURES, 'icons'), dir, { recursive: true });
  return { file, h, dir };
}

describe('buildIcon', () => {
  it('turns an SVG into a board with its shapes in target coordinates', () => {
    const svg = readFileSync(join(FIXTURES, 'icons/home.svg'), 'utf8');
    const b = buildIcon({ name: 'home', svg }, { x: 100, y: 50 });
    expect(b.board).toMatchObject({
      type: 'frame',
      name: 'home',
      x: 100,
      y: 50,
      width: 24,
      height: 24,
    });
    expect(b.shapes.map((s) => s['type'])).toEqual(['path', 'rect']);
    expect(b.shapes[1]).toMatchObject({
      x: 110,
      y: 64,
      width: 4,
      height: 7.5,
      r1: 0.5,
      parentId: b.board['id'],
    });
    expect(b.shapes[0]!['fills']).toEqual([{ fillColor: '#2f6fde', fillOpacity: 1 }]);
    const scaled = buildIcon({ name: 'home', svg }, { x: 0, y: 0 }, { size: 48 });
    expect(scaled.board).toMatchObject({ width: 48, height: 48 });
    expect(scaled.shapes[1]).toMatchObject({ x: 20, y: 28, width: 8, height: 15 });
  });

  it('resolves currentColor with --color', () => {
    const svg = readFileSync(join(FIXTURES, 'icons/star.svg'), 'utf8');
    const b = buildIcon({ name: 'star', svg }, { x: 0, y: 0 }, { color: '#ff3366' });
    expect(b.shapes[0]!['fills']).toEqual([{ fillColor: '#ff3366', fillOpacity: 1 }]);
  });
});

describe('icons sync', () => {
  it('creates one component per SVG on a new page, then re-runs as a no-op', async () => {
    const { file, h, dir } = setup();
    const r = await h.run('icons', 'sync', dir, '--file', file.id, '--page', 'Icons');
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.out).toContain('icons: 3 new, 0 updated, 0 unchanged');
    expect(r.out).toContain('+ component Icons / circle-check');
    expect(r.out).toContain('+ page Icons');
    const f = h.client.server(file.id);
    const pageId = f.data.pages.find((p) => f.data.pagesIndex[p]!.name === 'Icons')!;
    const comps = components(f);
    expect(comps.map((c) => c.name)).toEqual([
      'Icons / circle-check',
      'Icons / home',
      'Icons / star',
    ]);
    for (const c of comps) {
      expect(c.page).toBe(pageId);
      const [main, ...kids] = subtree(f, pageId, c.main);
      expect(main).toMatchObject({
        type: 'frame',
        name: c.name,
        componentId: c.id,
        mainInstance: true,
        width: 24,
        height: 24,
      });
      expect(kids.length).toBeGreaterThan(0);
    }
    // laid out in a row, not on top of each other
    const xs = comps.map((c) => subtree(f, pageId, c.main)[0]!['x']).sort((a, b) => a - b);
    expect(new Set(xs).size).toBe(3);

    const writes = h.writes();
    const again = await h.run('icons', 'sync', dir, '--file', file.id, '--page', 'Icons', '--json');
    expect(again.code).toBe(0);
    expect(again.json).toMatchObject({
      status: 'noop',
      icons: { unchanged: ['Icons / circle-check', 'Icons / home', 'Icons / star'] },
    });
    expect(h.writes()).toBe(writes);
  });

  it('updates only the changed icon, in place (same component and main ids)', async () => {
    const { file, h, dir } = setup();
    await h.run('icons', 'sync', dir, '--file', file.id, '--page', 'Icons');
    const f0 = structuredClone(h.client.server(file.id));
    const pageId = f0.data.pages.find((p) => f0.data.pagesIndex[p]!.name === 'Icons')!;
    const before = components(f0);
    // wider door, and a chimney
    writeFileSync(
      join(dir, 'home.svg'),
      readFileSync(join(dir, 'home.svg'), 'utf8')
        .replace('x="10" y="14" width="4"', 'x="9" y="14" width="6"')
        .replace('</svg>', '  <rect x="16" y="4" width="2.5" height="5" fill="#2f6fde"/>\n</svg>'),
    );
    const r = await h.run('icons', 'sync', dir, '--file', file.id, '--page', 'Icons', '--json');
    expect(r.code, r.out).toBe(0);
    expect(r.json.icons).toMatchObject({
      updated: ['Icons / home'],
      unchanged: ['Icons / circle-check', 'Icons / star'],
    });
    const f1 = h.client.server(file.id);
    expect(components(f1)).toEqual(before);
    for (const c of before) {
      const old = subtree(f0, pageId, c.main);
      const now = subtree(f1, pageId, c.main);
      if (c.name === 'Icons / home') {
        expect(now[0]!['id']).toBe(old[0]!['id']);
        expect(now.map((s) => s['type'])).toEqual(['frame', 'path', 'rect', 'rect']);
        expect(now[2]).toMatchObject({ width: 6 });
      } else {
        expect(now).toEqual(old); // untouched
      }
    }
    // every change is about the home icon
    const changed = new Set(
      r.json.layers.map((d: Rec) => d.path.split(' / ').slice(0, 2).join(' / ')),
    );
    expect([...changed]).toEqual(['Icons / home']);
  });

  it('--prune soft-deletes components whose SVG is gone; without it they stay', async () => {
    const { file, h, dir } = setup();
    await h.run('icons', 'sync', dir, '--file', file.id, '--page', 'Icons');
    rmSync(join(dir, 'star.svg'));
    const keep = await h.run('icons', 'sync', dir, '--file', file.id, '--page', 'Icons', '--json');
    expect(keep.json.status).toBe('noop');
    expect(components(h.client.server(file.id))).toHaveLength(3);
    const r = await h.run('icons', 'sync', dir, '--file', file.id, '--page', 'Icons', '--prune');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('- component Icons / star');
    expect(components(h.client.server(file.id)).map((c) => c.name)).toEqual([
      'Icons / circle-check',
      'Icons / home',
    ]);
    const star = Object.values(componentsOf(h.client.server(file.id))).find(
      (c) => c.name === 'star',
    );
    expect(star?.deleted).toBe(true); // restorable
  });

  it('--dry-run sends nothing; the write can be undone', async () => {
    const { file, h, dir } = setup();
    const dry = await h.run(
      'icons',
      'sync',
      dir,
      '--file',
      file.id,
      '--page',
      'Icons',
      '--dry-run',
      '--json',
    );
    expect(dry.json.status).toBe('dry-run');
    expect(h.writes()).toBe(0);
    const r = await h.run('icons', 'sync', dir, '--file', file.id, '--page', 'Icons', '--json');
    const u = await h.run('undo', r.json.writeId, '--json');
    expect(u.code, u.out).toBe(0);
    expect(u.json.status).toBe('written');
    const f = h.client.server(file.id);
    expect(components(f)).toEqual([]);
  });

  it('refuses bad input', async () => {
    const { file, h } = setup();
    const empty = join(h.dir, 'empty');
    cpSync(join(FIXTURES, 'tokens.json'), join(empty, 'x.json'));
    expect((await h.run('icons', 'sync', empty, '--file', file.id, '--page', 'Icons')).code).toBe(
      1,
    );
    expect((await h.run('icons', 'sync', empty, '--file', file.id)).code).toBe(2);
    expect(
      (await h.run('icons', 'sync', empty, '--file', file.id, '--page', 'I', '--size', '-3')).code,
    ).toBe(2);
  });
});
