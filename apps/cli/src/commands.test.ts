import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  frame,
  makeFile,
  objectsOf,
  rect,
  seed,
  textShape,
} from '@penpot-tools/penpot-edit/testing';
import { HELP } from './main.ts';
import { harness, noLayout, SECRET } from './test-helpers.ts';

type Rec = Record<string, any>;

function design() {
  const file = makeFile();
  const card = frame({ name: 'Card', x: 0, y: 0, width: 200, height: 120 });
  const bg = rect({
    name: 'Swatch',
    x: 20,
    y: 20,
    width: 60,
    height: 40,
    parentId: card.id,
    frameId: card.id,
  });
  const hidden = rect({
    name: 'Rectangle',
    x: 30,
    y: 30,
    width: 20,
    height: 20,
    parentId: card.id,
    frameId: card.id,
  });
  const cover = rect({
    name: 'Cover',
    x: 0,
    y: 0,
    width: 200,
    height: 120,
    parentId: card.id,
    frameId: card.id,
    fills: [{ fillColor: '#ffffff', fillOpacity: 1 }],
  });
  seed(file, file.pageId, [card, bg, hidden, cover]);
  return { file, card, bg, hidden, cover };
}

describe('markup', () => {
  it('get prints the editable markup; apply (patch) writes only what changed', async () => {
    const { file, card, bg } = design();
    const h = harness([file], noLayout);
    const got = await h.run('markup', 'get', '--file', file.id, '--shape', card.id);
    expect(got.code, got.err).toBe(0);
    expect(got.out).toContain(`data-id="${bg.id}"`);
    expect(got.out).toContain('data-name="Swatch"');

    const same = join(h.dir, 'same.html');
    writeFileSync(same, got.out);
    const noop = await h.run(
      'markup',
      'apply',
      same,
      '--file',
      file.id,
      '--page',
      file.pageId,
      '--target',
      card.id,
      '--json',
    );
    expect(noop.code, noop.out).toBe(0);
    expect(noop.json).toMatchObject({ status: 'noop', changes: 0 });

    const edited = join(h.dir, 'edited.html');
    writeFileSync(edited, got.out.replace('data-name="Swatch"', 'data-name="Brand swatch"'));
    const r = await h.run(
      'markup',
      'apply',
      edited,
      '--file',
      file.id,
      '--target',
      card.id,
      '--json',
    );
    expect(r.code, r.out).toBe(0);
    expect(r.json).toMatchObject({ status: 'written', changes: 1, pageId: file.pageId });
    expect(r.json.layers).toEqual([
      expect.objectContaining({ kind: 'modified', name: 'Brand swatch', attrs: ['name'] }),
    ]);
    expect(objectsOf(h.client.server(file.id), file.pageId)[bg.id]!['name']).toBe('Brand swatch');
  });

  it('refuses invalid markup with every issue and exit 1', async () => {
    const { file, card } = design();
    const h = harness([file], noLayout);
    const bad = join(h.dir, 'bad.html');
    writeFileSync(
      bad,
      `<div data-id="${card.id}" data-type="frame" data-name="Card" style="display:inline-block"></div>`,
    );
    const r = await h.run('markup', 'apply', bad, '--file', file.id, '--target', card.id);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/REFUSED[\s\S]*display "inline-block"/);
    expect(h.writes()).toBe(0);
  });

  it('a concurrent edit of the same layer refuses the write (exit 1)', async () => {
    const { file, card, bg } = design();
    const h = harness([file], noLayout);
    const got = await h.run('markup', 'get', '--file', file.id, '--shape', card.id);
    const edited = join(h.dir, 'e.html');
    writeFileSync(edited, got.out.replace('data-name="Swatch"', 'data-name="Mine"'));
    // Someone renames it between our read and our write.
    const realGet = h.client.getFile.bind(h.client);
    let first = true;
    h.client.getFile = async (id) => {
      const f = await realGet(id);
      if (first) {
        first = false;
        h.client.externalEdit(file.id, [
          {
            type: 'mod-obj',
            pageId: file.pageId,
            id: bg.id,
            operations: [{ type: 'set', attr: 'name', val: 'Theirs' }],
          } as never,
        ]);
      }
      return f;
    };
    const r = await h.run('markup', 'apply', edited, '--file', file.id, '--target', card.id);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/REFUSED/);
    expect(objectsOf(h.client.server(file.id), file.pageId)[bg.id]!['name']).toBe('Theirs');
  });
});

describe('lint', () => {
  it('reports issues as text and json and sets the exit code from --fail-on', async () => {
    const { file, hidden } = design();
    const h = harness([file]);
    const text = await h.run('lint', '--file', file.id);
    expect(text.code).toBe(0); // only warnings / info, default --fail-on error
    expect(text.out).toContain('Page 1: ');
    expect(text.out).toMatch(/warning +unintended-overlap +Card \/ Rectangle/);
    expect(text.out).toContain('hidden under "Cover"');
    expect(text.out).toMatch(/info +unnamed-layer +Card \/ Rectangle/);

    const fail = await h.run('lint', '--file', file.id, '--fail-on', 'warning', '--format', 'json');
    expect(fail.code).toBe(1);
    expect(fail.json.counts).toEqual({ error: 0, warning: 2, info: 1 });
    expect(fail.json.pages[0].issues[0]).toMatchObject({
      check: 'unintended-overlap',
      shapeId: expect.any(String),
    });
    expect(fail.json.pages[0].issues.map((i: Rec) => i.shapeId)).toContain(hidden.id);

    const only = await h.run(
      'lint',
      '--file',
      file.id,
      '--page',
      'Page 1',
      '--checks',
      'unnamed-layer',
      '--json',
    );
    expect(only.json.pages[0].issues).toHaveLength(1);
    expect((await h.run('lint', '--file', file.id, '--checks', 'bogus')).code).toBe(2);
    expect((await h.run('lint', '--file', file.id, '--fail-on', 'info')).code).toBe(1);
  });

  it('--measure measures texts without position data', async () => {
    const { file, card } = design();
    const text = textShape({ parentId: card.id, frameId: card.id });
    seed(file, file.pageId, [{ ...text, positionData: undefined } as typeof text]);
    let called = 0;
    const h = harness([file], {
      lintMeasure: async (inputs) => {
        called += inputs.length;
        return [];
      },
    });
    expect((await h.run('lint', '--file', file.id)).code).toBe(0);
    expect(called).toBe(0);
    expect((await h.run('lint', '--file', file.id, '--measure')).code).toBe(0);
    expect(called).toBe(1);
  });
});

describe('undo', () => {
  it('finds the write in the journal and restores the file', async () => {
    const { file, card, bg } = design();
    const h = harness([file], noLayout);
    const got = await h.run('markup', 'get', '--file', file.id, '--shape', card.id);
    const edited = join(h.dir, 'e.html');
    writeFileSync(edited, got.out.replace('data-name="Swatch"', 'data-name="Renamed"'));
    const w = await h.run(
      'markup',
      'apply',
      edited,
      '--file',
      file.id,
      '--target',
      card.id,
      '--json',
    );
    expect(w.json.writeId).toBeTruthy();
    const jl = readFileSync(join(h.dir, 'journal', `${file.id}.jsonl`), 'utf8');
    expect(jl).toContain(w.json.writeId);
    expect(jl).not.toContain(SECRET);

    const dry = await h.run('undo', w.json.writeId, '--dry-run', '--json');
    expect(dry.json.status).toBe('dry-run');
    const u = await h.run('undo', w.json.writeId);
    expect(u.code, u.out).toBe(0);
    expect(u.out).toMatch(/^undo: written 1 change/);
    expect(objectsOf(h.client.server(file.id), file.pageId)[bg.id]!['name']).toBe('Swatch');
  });

  it('refuses to undo over a later edit, and reports unknown ids', async () => {
    const { file, card, bg } = design();
    const h = harness([file], noLayout);
    const got = await h.run('markup', 'get', '--file', file.id, '--shape', card.id);
    const edited = join(h.dir, 'e.html');
    writeFileSync(edited, got.out.replace('data-name="Swatch"', 'data-name="Renamed"'));
    const w = await h.run(
      'markup',
      'apply',
      edited,
      '--file',
      file.id,
      '--target',
      card.id,
      '--json',
    );
    h.client.externalEdit(file.id, [
      {
        type: 'mod-obj',
        pageId: file.pageId,
        id: bg.id,
        operations: [{ type: 'set', attr: 'name', val: 'Later' }],
      } as never,
    ]);
    const u = await h.run('undo', w.json.writeId, '--json');
    expect(u.code).toBe(1);
    expect(u.json.refused.join('\n')).toMatch(/changed after write/);
    expect(objectsOf(h.client.server(file.id), file.pageId)[bg.id]!['name']).toBe('Later');

    const missing = await h.run('undo', '00000000-dead-beef-0000-000000000000');
    expect(missing.code).toBe(1);
    expect(missing.err).toMatch(/not found in the journal/);
  });
});

describe('render', () => {
  it('writes the PNG the renderer returns', async () => {
    const { file, card } = design();
    const seen: Rec[] = [];
    const h = harness([file], {
      render: async (o) => {
        seen.push(o);
        return { png: Buffer.from('PNG!'), width: 200, height: 120, renderer: 'svg', warnings: [] };
      },
    });
    const r = await h.run(
      'render',
      '--file',
      file.id,
      '--shape',
      card.id,
      '-o',
      'out.png',
      '--scale',
      '2',
    );
    expect(r.code, r.err).toBe(0);
    expect(readFileSync(join(h.dir, 'out.png'), 'utf8')).toBe('PNG!');
    expect(seen[0]).toMatchObject({
      fileId: file.id,
      pageId: file.pageId,
      objectId: card.id,
      scale: 2,
      token: SECRET,
    });
    expect(r.out).toContain('200×120');
    expect(r.out).not.toContain(SECRET);
  });
});

describe('cli', () => {
  it('prints help and rejects unknown commands', async () => {
    const h = harness([]);
    const help = await h.run('--help');
    expect(help.code).toBe(0);
    expect(help.out).toBe(HELP);
    expect((await h.run()).code).toBe(2);
    const bad = await h.run('frobnicate');
    expect(bad.code).toBe(2);
    expect(bad.err).toContain('unknown command');
  });

  it('prints the Penpot client warnings to stderr, token redacted', async () => {
    const file = makeFile();
    const h = harness([file]);
    const fake = h.rt.createClient!;
    h.rt.createClient = (cfg) => {
      cfg.onWarning(`team uses feature "shapes/v9" (token ${SECRET})`);
      return fake(cfg);
    };
    const r = await h.run('lint', '--file', file.id, '--format', 'json');
    expect(r.code).toBe(0);
    expect(r.err).toContain('warning: team uses feature "shapes/v9" (token ***)');
    expect(r.err).not.toContain(SECRET);
    expect(r.json).toBeDefined();
  });

  it('reports engine errors as exit 1 without leaking the token', async () => {
    const h = harness([], {
      createClient: () => {
        throw new Error(`401 for token ${SECRET}`);
      },
    });
    const r = await h.run('lint', '--file', 'nope');
    expect(r.code).toBe(1);
    expect(r.err).toContain('401 for token ***');
    expect(r.err).not.toContain(SECRET);
  });
});
