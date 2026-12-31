/**
 * Tool tests: the real server (`createServer`) over an in-memory MCP client,
 * files in `TestPenpotClient` (the engine's local applier). See
 * `test-server.ts`.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_FOREIGN_ENTRIES,
  ReplicaStore,
  type Change,
  type ReplicaFile,
} from '@penpot-tools/penpot-edit';
import { makeFile, objectsOf } from '@penpot-tools/penpot-edit/testing';
import { READ_TOOLS, WRITE_TOOLS } from '../server.ts';
import { recipeFile, type RecipeFixture } from './fixture.ts';
import { createTestServer, spawnStdioServer, type TestServer } from './test-server.ts';

let h: TestServer | undefined;
let fx: RecipeFixture;

afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function setup(opts: Parameters<typeof createTestServer>[0] = {}): Promise<TestServer> {
  fx = recipeFile();
  h = await createTestServer({ files: [fx.file], ...opts });
  return h;
}

const server = () => h!.penpotClient.server(fx.file.id);
const shape = (id: string) => objectsOf(server(), fx.file.pageId)[id]!;
const updates = () => h!.penpotClient.calls.filter((c) => c.method === 'updateFile');
const sentChanges = (): Change[] =>
  updates().flatMap((c) => (c.args as { changes: Change[] }).changes);
const markupOf = (text: string) => text.slice(text.indexOf('<!-- penpot'));
const writeIdOf = (text: string) => /writeId ([0-9a-f-]{36})/.exec(text)?.[1];

async function readEditable(shapeId?: string): Promise<string> {
  const res = await h!.callTool('get_html', { editable: true, ...(shapeId ? { shapeId } : {}) });
  expect(res.isError, res.text).toBe(false);
  return markupOf(res.text);
}

/** get_page_overview's header: `# Page "name" <pageId> · file <fileId> · revn N`, then `note: …`. */
function overviewHead(text: string): {
  pageId: string;
  fileId: string;
  revn?: number;
  note?: string;
} {
  const m = /^# Page ".*" (\S+) · file (\S+)(?: · revn (\d+))?/m.exec(text)!;
  const note = /^note: (.*)$/m.exec(text)?.[1];
  return {
    pageId: m[1]!,
    fileId: m[2]!,
    ...(m[3] ? { revn: Number(m[3]) } : {}),
    ...(note ? { note } : {}),
  };
}

describe('server modes', () => {
  it('read-only registers zero write tools; read-write registers all of them', async () => {
    await setup({ mode: 'read-only' });
    expect(await h!.listToolNames()).toEqual([...READ_TOOLS].sort());
    await h!.close();
    h = await createTestServer({ files: [recipeFile().file] });
    expect(await h.listToolNames()).toEqual([...READ_TOOLS, ...WRITE_TOOLS].sort());
  });

  it('no old write tools and no names of the official Penpot MCP', async () => {
    await setup();
    const names = await h!.listToolNames();
    for (const old of [
      'create_design_from_html',
      'update_selection_from_html',
      'modify_shape',
      'apply_token',
      'create_token_set',
      'get_page',
      'execute_code',
    ]) {
      expect(names).not.toContain(old);
    }
  });

  it('the stdio entry point honours PENPOT_MCP_MODE=read-only', async () => {
    const stdio = await spawnStdioServer({ PENPOT_MCP_MODE: 'read-only' });
    try {
      const names = await stdio.listToolNames();
      expect(names).toEqual([...READ_TOOLS].sort());
      for (const w of WRITE_TOOLS) expect(names).not.toContain(w);
    } finally {
      await stdio.close();
    }
  }, 30_000);

  it('read and write tools carry the right annotations', async () => {
    await setup();
    const tools = (await h!.client.listTools()).tools;
    // reads that can save a local file (outputPath / dir) are not read-only, nor destructive
    const saving = ['download_asset', 'get_page_tokens', 'get_screenshot'];
    for (const t of tools) {
      const isWrite = (WRITE_TOOLS as readonly string[]).includes(t.name);
      expect(t.annotations?.readOnlyHint, t.name).toBe(!isWrite && !saving.includes(t.name));
      if (saving.includes(t.name)) expect(t.annotations?.destructiveHint, t.name).toBe(false);
    }
    const destructive = tools.filter((t) => t.annotations?.destructiveHint).map((t) => t.name);
    expect(destructive).toEqual(
      expect.arrayContaining(['write_markup', 'edit', 'components', 'tokens', 'undo']),
    );
  });
});

describe('get_html editable → write_markup patch', () => {
  it('unchanged markup writes nothing', async () => {
    await setup();
    const markup = await readEditable(fx.ids.card);
    expect(markup).toContain(`data-id="${fx.ids.title}"`);
    const res = await h!.callTool('write_markup', { markup });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/nothing to write/);
    expect(updates()).toHaveLength(0);
  }, 60_000);

  it('the whole get_html text goes back as is: header first, prose above it ignored', async () => {
    await setup();
    const read = await h!.callTool('get_html', { editable: true, shapeId: fx.ids.card });
    expect(read.text.startsWith('<!-- penpot file=')).toBe(true);
    const whole = await h!.callTool('write_markup', { markup: read.text });
    expect(whole.isError, whole.text).toBe(false);
    expect(whole.text).toMatch(/nothing to write/);
    // an agent's own lines above the header are not markup either
    const prose = `Here is the card with a new title:\n${read.text.replace('Lemon risotto', 'Pea risotto')}`;
    const res = await h!.callTool('write_markup', { markup: prose });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).not.toMatch(/ignored \d+ chars/);
    expect(sentChanges().map((c) => c.type)).toEqual(['mod-obj']);
    // elements above it are dropped too, but said
    const again = await readEditable(fx.ids.card);
    const el = await h!.callTool('write_markup', {
      markup: `<div>stray</div>\n${again}`,
      dryRun: true,
    });
    expect(el.text).toMatch(/ignored 16 chars before the <!-- penpot … --> header/);
  }, 60_000);

  it('editing one text is exactly one mod-obj, ids kept', async () => {
    await setup();
    const markup = await readEditable(fx.ids.card);
    const res = await h!.callTool('write_markup', {
      markup: markup.replace('Lemon risotto', 'Pea risotto'),
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/write_markup patch: written · writeId/);
    expect(res.text).toMatch(/~ Recipe card \/ Title \[content/);
    const changes = sentChanges();
    expect(changes.map((c) => c.type)).toEqual(['mod-obj']);
    expect((changes[0] as { id: string }).id).toBe(fx.ids.title);
    expect(JSON.stringify(shape(fx.ids.title)['content'])).toContain('Pea risotto');
  }, 60_000);

  it('dryRun plans but writes nothing', async () => {
    await setup();
    const markup = await readEditable(fx.ids.card);
    const res = await h!.callTool('write_markup', {
      markup: markup.replace('#e4572e', '#2e86e4'),
      dryRun: true,
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/dry run \(nothing written\)/);
    expect(res.text).toMatch(/~ Recipe card \/ Cook button \[fills\]/);
    expect(res.text).not.toMatch(/provisional/);
    expect(updates()).toHaveLength(0);
    // created layers: their dry-run ids are not the write's, and the answer says so
    const imp = await h!.callTool('write_markup', {
      mode: 'import',
      markup: '<div data-name="New box" style="width:40px;height:40px;background:#123456"></div>',
      dryRun: true,
    });
    expect(imp.isError, imp.text).toBe(false);
    expect(imp.text).toMatch(/Ids of created layers are provisional/);
    expect((shape(fx.ids.button)['fills'] as Array<{ fillColor: string }>)[0]!.fillColor).toBe(
      '#e4572e',
    );
  }, 60_000);

  it('refuses a layer someone else changed after the read, listing why', async () => {
    await setup();
    const markup = await readEditable(fx.ids.card);
    h!.penpotClient.externalEdit(fx.file.id, [
      {
        type: 'mod-obj',
        pageId: fx.file.pageId,
        id: fx.ids.button,
        operations: [
          { type: 'set', attr: 'fills', val: [{ fillColor: '#000000', fillOpacity: 1 }] },
        ],
      } as unknown as Change,
    ]);
    const res = await h!.callTool('write_markup', {
      markup: markup.replace('#e4572e', '#2e86e4'),
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/REFUSED/);
    expect(res.text).toMatch(/failed preconditions \(1\)/);
    expect(res.text).toMatch(/Cook button|fills/);
    expect(updates()).toHaveLength(0);
    // the other editor's value is still there
    expect((shape(fx.ids.button)['fills'] as Array<{ fillColor: string }>)[0]!.fillColor).toBe(
      '#000000',
    );
  }, 60_000);

  it("does not revert another session's edit of a layer the patch does not touch", async () => {
    await setup();
    const markup = await readEditable(fx.ids.card);
    h!.penpotClient.externalEdit(fx.file.id, [
      {
        type: 'mod-obj',
        pageId: fx.file.pageId,
        id: fx.ids.button,
        operations: [
          { type: 'set', attr: 'fills', val: [{ fillColor: '#000000', fillOpacity: 1 }] },
        ],
      } as unknown as Change,
    ]);
    const res = await h!.callTool('write_markup', {
      markup: markup.replace('Lemon risotto', 'Pea risotto'),
    });
    expect(res.isError, res.text).toBe(false);
    expect(sentChanges().map((c) => (c as { id?: string }).id)).toEqual([fx.ids.title]);
    expect((shape(fx.ids.button)['fills'] as Array<{ fillColor: string }>)[0]!.fillColor).toBe(
      '#000000',
    );
  }, 60_000);

  it('invalid markup is refused with every issue and nothing written', async () => {
    await setup();
    const markup = await readEditable(fx.ids.card);
    const bad = markup.replace(
      `data-id="${fx.ids.title}"`,
      `data-id="${fx.ids.title}" style="background-color:#ff0"`,
    );
    const res = await h!.callTool('write_markup', { markup: bad });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/cannot be applied|refused/);
    // the refusal names the resources that explain it
    expect(res.text).toMatch(/\nsee: penpot:\/\/guide\/markup/);
    expect(updates()).toHaveLength(0);
  }, 60_000);

  it('a property with no Penpot equivalent is skipped and warned; the rest is written', async () => {
    await setup();
    const markup = await readEditable(fx.ids.card);
    const tag = new RegExp(`<[a-z]+ data-id="${fx.ids.card}"[^>]*>`).exec(markup)![0];
    const style = /style="([^"]*)"/.exec(tag)![1]!;
    const edited = markup.replace(
      tag,
      tag.replace(`style="${style}"`, `style="${style};opacity:0.5;transition:all 1s"`),
    );
    const res = await h!.callTool('write_markup', { markup: edited });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/transition: all 1s skipped \(no Penpot equivalent\)/);
    expect(updates()).toHaveLength(1);
  }, 60_000);

  it('import creates a new board from plain HTML', async () => {
    await setup();
    const res = await h!.callTool('write_markup', {
      markup:
        '<div data-name="Timer" style="display:flex;gap:8px;padding:12px;width:200px;background:#222"><div data-name="Bar" style="width:40px;height:8px;background:#0f0"></div></div>',
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/write_markup import: written/);
    const names = Object.values(objectsOf(server(), fx.file.pageId)).map((s) => s['name']);
    expect(names).toEqual(expect.arrayContaining(['Timer', 'Bar']));
  }, 60_000);

  it('import with tokenize links the new layers to the file tokens in the same write', async () => {
    await setup();
    const t = await h!.callTool('tokens', {
      ops: [
        {
          op: 'create-set',
          name: 'Core',
          tokens: [
            { name: 'color.ink', type: 'color', value: '#222222' },
            { name: 'space.s', type: 'spacing', value: '8' },
          ],
        },
      ],
    });
    expect(t.isError, t.text).toBe(false);
    const before = updates().length;
    const res = await h!.callTool('write_markup', {
      tokenize: true,
      markup:
        '<div data-name="Timer" style="display:flex;gap:8px;padding:12px;width:200px;background:#222"><div data-name="Bar" style="width:40px;height:8px;background:#0f0"></div></div>',
    });
    expect(res.isError, res.text).toBe(false);
    expect(updates().length).toBe(before + 1);
    expect(res.text).toContain('tokenize: linked 2 values: {color.ink} ×1, {space.s} ×1');
    const timer = Object.values(objectsOf(server(), fx.file.pageId)).find(
      (s) => s['name'] === 'Timer',
    )!;
    expect(timer['appliedTokens']).toEqual({ fill: 'color.ink', columnGap: 'space.s' });
    // The button (#e4572e) outside the import is left alone.
    expect(shape(fx.ids.button)['appliedTokens']).toBeUndefined();
  }, 60_000);

  it('an import with an inline <svg><path> reads back in the same session (editable and not)', async () => {
    await setup();
    const res = await h!.callTool('write_markup', {
      mode: 'import',
      markup:
        '<div data-name="Bell card" style="display:flex;padding:8px;width:120px;background:#fff">' +
        '<svg data-name="Bell" width="24" height="24" viewBox="0 0 24 24"><path d="M2 2 L22 2 L12 20 Z" fill="#e4572e"/></svg>' +
        '</div>',
    });
    expect(res.isError, res.text).toBe(false);
    const objs = Object.values(objectsOf(server(), fx.file.pageId));
    const board = objs.find((s) => s['name'] === 'Bell card')!;
    expect(objs.some((s) => s['type'] === 'path')).toBe(true);
    const editable = await readEditable(board['id'] as string);
    expect(editable).toMatch(/<path[^>]* d="M/);
    const page = await h!.callTool('get_html', { editable: true });
    expect(page.isError, page.text).toBe(false);
    const code = await h!.callTool('get_html', { shapeId: board['id'] as string });
    expect(code.isError, code.text).toBe(false);
    // and the unchanged markup is still a no-op patch
    const again = await h!.callTool('write_markup', { markup: editable });
    expect(again.isError, again.text).toBe(false);
    expect(again.text).toMatch(/nothing to write/);
  }, 60_000);

  it('import → editable read-back keeps a rotated board and a gradient angle exact', async () => {
    await setup();
    const res = await h!.callTool('write_markup', {
      mode: 'import',
      markup:
        '<div data-name="Probe" style="position:relative;width:360px;height:300px;background:#20304a">' +
        '<div data-name="Stamp" style="position:absolute;left:200px;top:40px;width:96px;height:34px;border:2px solid #fff;display:flex;align-items:center;justify-content:center;transform:rotate(-12deg)"><div data-name="Seal" style="width:8px;height:8px;background:#fff"></div></div>' +
        '<div data-name="Grad" style="position:absolute;left:20px;top:120px;width:300px;height:100px;background:linear-gradient(160deg,#ff0000,#0000ff)"></div>' +
        '</div>',
    });
    expect(res.isError, res.text).toBe(false);
    const objs = Object.values(objectsOf(server(), fx.file.pageId));
    const id = (name: string) => objs.find((s) => s['name'] === name)!['id'] as string;
    const markup = await readEditable(id('Probe'));
    const tagOf = (name: string) =>
      new RegExp(`<div[^>]*data-id="${id(name)}"[^>]*>`).exec(markup)![0];
    expect(tagOf('Grad')).toContain('linear-gradient(160deg, #ff0000 0%, #0000ff 100%)');
    // The board carries the rotation (as Penpot draws it); its child, rotated
    // with it in the stored data, does not repeat it.
    expect(tagOf('Stamp')).toMatch(/transform:matrix\(0\.9781, -0\.2079, 0\.2079, 0\.9781, 0, 0\)/);
    expect(tagOf('Seal')).not.toContain('transform');
    const again = await h!.callTool('write_markup', { markup });
    expect(again.text).toMatch(/nothing to write/);
  }, 60_000);
});

describe('a patch from markup read before other writes of this session', () => {
  const fill = (id: string) =>
    (shape(id)['fills'] as Array<{ fillColor: string }>)[0]!.fillColor.toLowerCase();
  const titleLeaf = () =>
    (shape(fx.ids.title)['content'] as any).children[0].children[0].children[0] as Record<
      string,
      unknown
    >;
  const patchTitle = async (markup: string) =>
    h!.callTool('write_markup', { markup: markup.replace('Lemon risotto', 'Pea risotto') });

  it('a layer another tool changed since the read is refused, never reverted (edit set → patch)', async () => {
    await setup();
    const markup = await readEditable(fx.ids.card);
    expect(markup).toMatch(/rev=\d+ read=[0-9a-f]+ -->/);
    const ed = await h!.callTool('edit', {
      ops: [{ op: 'set', ids: fx.ids.title, props: { fontSize: 30 } }],
    });
    expect(ed.isError, ed.text).toBe(false);
    const before = updates().length;
    const res = await patchTitle(markup);
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/REFUSED/);
    expect(res.text).toMatch(/Title\) changed since it was read/);
    expect(res.text).toMatch(/Re-read with get_html\(\{editable:true\}\)/);
    expect(updates()).toHaveLength(before);
    expect(titleLeaf()['fontSize']).toBe('30');
    expect(JSON.stringify(shape(fx.ids.title)['content'])).toContain('Lemon risotto');
  }, 60_000);

  const others: Array<[string, () => Promise<void>, () => void]> = [
    [
      'edit',
      async () => {
        const r = await h!.callTool('edit', {
          ops: [
            {
              op: 'set',
              ids: fx.ids.button,
              props: { fills: [{ fillColor: '#000000', fillOpacity: 1 }] },
            },
          ],
        });
        expect(r.isError, r.text).toBe(false);
      },
      () => expect(fill(fx.ids.button)).toBe('#000000'),
    ],
    [
      'tokens',
      async () => {
        const r = await h!.callTool('tokens', {
          ops: [
            {
              op: 'create-set',
              name: 'Kitchen',
              tokens: [{ name: 'color.brand', type: 'color', value: '#1d6f42' }],
            },
            { op: 'apply', ids: [fx.ids.button], token: 'color.brand' },
          ],
        });
        expect(r.isError, r.text).toBe(false);
      },
      () => {
        expect(fill(fx.ids.button)).toBe('#1d6f42');
        expect(shape(fx.ids.button)['appliedTokens']).toMatchObject({ fill: 'color.brand' });
      },
    ],
    [
      'library',
      async () => {
        const r = await h!.callTool('library', {
          ops: [
            { op: 'add-color', name: 'Saffron', color: '#f4c430' },
            { op: 'apply-color', color: 'Saffron', ids: [fx.ids.button] },
          ],
        });
        expect(r.isError, r.text).toBe(false);
      },
      () => expect(fill(fx.ids.button)).toBe('#f4c430'),
    ],
    [
      'components',
      async () => {
        const r = await h!.callTool('components', {
          ops: [{ op: 'create', ids: fx.ids.button, name: 'Buttons / Cook' }],
        });
        expect(r.isError, r.text).toBe(false);
      },
      () => {
        expect(shape(fx.ids.button)['mainInstance']).toBe(true);
        expect(shape(fx.ids.button)['componentId']).toBeTruthy();
      },
    ],
    [
      'write_markup from another read',
      async () => {
        const fresh = await readEditable(fx.ids.card);
        const r = await h!.callTool('write_markup', {
          markup: fresh.replace('#e4572e', '#2e86e4'),
        });
        expect(r.isError, r.text).toBe(false);
      },
      () => expect(fill(fx.ids.button)).toBe('#2e86e4'),
    ],
  ];
  for (const [tool, write, kept] of others) {
    it(`${tool}, then a patch of other layers from the older markup: written, the ${tool} change kept`, async () => {
      await setup();
      const markup = await readEditable(fx.ids.card);
      await write();
      kept();
      const res = await patchTitle(markup);
      expect(res.isError, res.text).toBe(false);
      expect(res.text).toMatch(/written/);
      expect(JSON.stringify(shape(fx.ids.title)['content'])).toContain('Pea risotto');
      kept();
    }, 60_000);
  }

  it('the same markup can be edited further and sent again', async () => {
    await setup();
    const markup = await readEditable(fx.ids.card);
    const once = markup.replace('Lemon risotto', 'Pea risotto');
    expect((await h!.callTool('write_markup', { markup: once })).isError).toBe(false);
    const twice = await h!.callTool('write_markup', { markup: once.replace('#e4572e', '#2e86e4') });
    expect(twice.isError, twice.text).toBe(false);
    expect(JSON.stringify(shape(fx.ids.title)['content'])).toContain('Pea risotto');
    expect(fill(fx.ids.button)).toBe('#2e86e4');
  }, 60_000);

  it('older markup this server did not keep is refused as stale', async () => {
    await setup();
    const markup = await readEditable(fx.ids.card);
    for (const c of ['#000000', '#111111'])
      await h!.callTool('edit', {
        ops: [{ op: 'set', ids: fx.ids.dot, props: { fills: [{ fillColor: c, fillOpacity: 1 }] } }],
      });
    const rev = Number(/rev=(\d+)/.exec(markup)![1]);
    const unknown = markup.replace(/rev=\d+ read=[0-9a-f]+/, `rev=${rev + 1}`);
    const before = updates().length;
    const res = await patchTitle(unknown);
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/markup is stale/);
    expect(updates()).toHaveLength(before);
  }, 60_000);
});

describe('edit', () => {
  it('renames by selector in one call (bulk) and reports per-op results', async () => {
    await setup();
    const res = await h!.callTool('edit', {
      ops: [{ op: 'rename', selector: { childOf: fx.ids.chips }, name: 'Chip {index}' }],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/0 created · 3 modified/);
    expect(res.text).toMatch(/op #0 rename/);
    const names = [fx.ids.chipA, fx.ids.chipB, fx.ids.chipC].map((id) => shape(id)['name']);
    expect(names.sort()).toEqual(['Chip 1', 'Chip 2', 'Chip 3']);
  });

  it('duplicate then move the copy with $0', async () => {
    await setup();
    const res = await h!.callTool('edit', {
      ops: [
        { op: 'duplicate', ids: fx.ids.note },
        { op: 'move', ids: '$0', dx: 0, dy: 200 },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/created/);
    const notes = Object.values(objectsOf(server(), fx.file.pageId)).filter(
      (s) => s['name'] === 'Note',
    );
    expect(notes).toHaveLength(2);
  });

  it('boolean / mask: created in one call, shown by the reads, undone exactly', async () => {
    await setup();
    const res = await h!.callTool('edit', {
      ops: [
        { op: 'boolean', ids: [fx.ids.chipA, fx.ids.chipB], type: 'union' },
        { op: 'duplicate', ids: fx.ids.dot, dx: 8 },
        { op: 'mask', ids: [fx.ids.dot, '$1'] },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).not.toMatch(/approximate/);
    const objs = Object.values(objectsOf(server(), fx.file.pageId));
    const bool = objs.find((s) => s['type'] === 'bool')!;
    expect(bool).toMatchObject({ boolType: 'union', shapes: [fx.ids.chipB, fx.ids.chipA] });
    const mask = objs.find((s) => s['maskedGroup'] === true)!;
    expect(mask).toMatchObject({ name: 'Mask', shapes: [fx.ids.dot, expect.any(String)] });
    const overview = await h!.callTool('get_page_overview', {});
    expect(overview.text).toMatch(/bool:union/);
    expect(overview.text).toMatch(/masked/);
    const m = await readEditable();
    expect(m).toMatch(/data-bool="union"/);
    expect(m).toMatch(/data-mask/);
    const undo = await h!.callTool('undo', { writeId: writeIdOf(res.text)! });
    expect(undo.isError, undo.text).toBe(false);
    const after = Object.values(objectsOf(server(), fx.file.pageId));
    expect(after.some((s) => s['type'] === 'bool' || s['maskedGroup'])).toBe(false);
    expect(shape(fx.ids.chipA)['parentId']).toBe(fx.ids.chips);
  });

  it('prototype: interactions, flows and export presets written, read back, undone', async () => {
    await setup();
    const dry = await h!.callTool('edit', {
      ops: [{ op: 'add-interaction', ids: fx.ids.button, destination: fx.ids.note }],
      dryRun: true,
    });
    expect(dry.text).toMatch(
      /dry run \(nothing written\)[\s\S]*~ Recipe card \[flow "Flow 1" starts here\]/,
    );
    expect(updates()).toHaveLength(0);
    const res = await h!.callTool('edit', {
      ops: [
        {
          op: 'add-interaction',
          ids: fx.ids.button,
          destination: fx.ids.note,
          animation: { type: 'slide', direction: 'left' },
        },
        {
          op: 'add-interaction',
          ids: fx.ids.title,
          event: 'mouse-enter',
          action: 'open-overlay',
          destination: fx.ids.note,
          closeOnClickOutside: true,
        },
        { op: 'add-flow', ids: fx.ids.note, name: 'Onboarding' },
        { op: 'add-export', ids: fx.ids.card, scale: 2, suffix: '@2x' },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/flow "Flow 1" now starts at "Recipe card"/);
    expect(res.text).toMatch(/flow "Onboarding" starts here/);
    expect(shape(fx.ids.button)['interactions']).toEqual([
      {
        eventType: 'click',
        actionType: 'navigate',
        destination: fx.ids.note,
        preserveScroll: false,
        animation: {
          animationType: 'slide',
          duration: 300,
          easing: 'linear',
          direction: 'left',
          way: 'in',
          offsetEffect: false,
        },
      },
    ]);
    expect(shape(fx.ids.card)['exports']).toEqual([{ type: 'png', scale: 2, suffix: '@2x' }]);
    const flows = Object.values((server().data.pagesIndex[fx.file.pageId] as any).flows);
    expect(flows.map((f: any) => f.name).sort()).toEqual(['Flow 1', 'Onboarding']);

    const text = (await h!.callTool('get_page_overview', {})).text;
    expect(text).toContain(`"Onboarding" starts at "Note" ${fx.ids.note}`);
    expect(text).toMatch(/click → navigate "Note" · slide left 300ms/);
    expect(text).toMatch(/flow-start:Onboarding/);
    expect(text).toMatch(/exports:png@2x "@2x"/);

    const html = await h!.callTool('get_html', {});
    expect(html.text).toMatch(/## Prototype/);
    expect(html.text).toMatch(/Flows: "Flow 1" starts at "Recipe card"/);
    expect(html.text).toMatch(
      new RegExp(
        `\`\\.[\\w-]+\` "Cook button" \\(board\\) ${fx.ids.button} #0: click → navigate "Note" \\(${fx.ids.note}\\)`,
      ),
    );
    expect(html.text).toMatch(
      /mouse-enter → open-overlay "Note" .* center, closes on click outside/,
    );
    expect(html.text).toMatch(/Export presets:\n- .*"Recipe card" \(board\) .*: png@2x "@2x"/);
    // a board's own read lists the links into it
    const note = await h!.callTool('get_html', { shapeId: fx.ids.note });
    expect(note.text).toMatch(/Links into it from elsewhere:\n- .*"Cook button"/);

    const undo = await h!.callTool('undo', { writeId: writeIdOf(res.text)! });
    expect(undo.isError, undo.text).toBe(false);
    expect(shape(fx.ids.button)['interactions'] ?? []).toEqual([]);
    expect(shape(fx.ids.card)['exports'] ?? []).toEqual([]);
    expect((server().data.pagesIndex[fx.file.pageId] as any).flows ?? {}).toEqual({});
  });

  it('prototype refusals name the rule; unknown interaction fields are caught before planning', async () => {
    await setup();
    const own = await h!.callTool('edit', {
      ops: [{ op: 'add-interaction', ids: fx.ids.button, destination: fx.ids.card }],
    });
    expect(own.isError).toBe(true);
    expect(own.text).toMatch(/its own board/);
    const typo = await h!.callTool('edit', {
      ops: [{ op: 'add-interaction', ids: fx.ids.button, destiny: fx.ids.note }],
    });
    expect(typo.isError).toBe(true);
    expect(typo.text).toMatch(/op #0 add-interaction: unknown field destiny/);
    expect(updates()).toHaveLength(0);
  });

  it('rejects an unknown id and writes nothing', async () => {
    await setup();
    const res = await h!.callTool('edit', {
      ops: [{ op: 'hide', ids: '99999999-9999-4999-8999-999999999999' }],
    });
    expect(res.isError).toBe(true);
    expect(updates()).toHaveLength(0);
  });

  it('two concurrent writes to the same file are serialised', async () => {
    await setup();
    h!.penpotClient.writeDelayMs = 40;
    const [a, b] = await Promise.all([
      h!.callTool('edit', { ops: [{ op: 'rename', ids: fx.ids.note, name: 'Note A' }] }),
      h!.callTool('edit', { ops: [{ op: 'rename', ids: fx.ids.dot, name: 'Dot B' }] }),
    ]);
    expect(a!.isError, a!.text).toBe(false);
    expect(b!.isError, b!.text).toBe(false);
    expect(h!.penpotClient.maxInflight).toBe(1);
    expect(updates()).toHaveLength(2);
    expect(shape(fx.ids.note)['name']).toBe('Note A');
    expect(shape(fx.ids.dot)['name']).toBe('Dot B');
  });
});

/** Another session (a designer in Penpot) recolours the Cook button. */
function designerRecolours(color = '#000000') {
  h!.penpotClient.externalEdit(fx.file.id, [
    {
      type: 'mod-obj',
      pageId: fx.file.pageId,
      id: fx.ids.button,
      operations: [{ type: 'set', attr: 'fills', val: [{ fillColor: color, fillOpacity: 1 }] }],
    } as unknown as Change,
  ]);
}
const fillOf = (id: string) => (shape(id)['fills'] as Array<{ fillColor: string }>)[0]!.fillColor;

describe('concurrent edits since the last read (every write tool)', () => {
  it('edit: an attribute someone changed since the read is refused; other attributes go on top', async () => {
    await setup();
    const read = await h!.callTool('find', { selector: { name: 'Cook button' } });
    expect(read.text).toMatch(/revn 0/);
    designerRecolours();
    const res = await h!.callTool('edit', {
      ops: [{ op: 'set', ids: fx.ids.button, props: { fills: [{ fillColor: '#2e86e4' }] } }],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/REFUSED/);
    expect(res.text).toMatch(
      /Cook button\) was changed by someone else since your read at revn 0: fills: #e4572e → #000000/,
    );
    expect(res.text).toMatch(/next: someone else changed .* resend with basedOn: 1/);
    expect(updates()).toHaveLength(0);
    expect(fillOf(fx.ids.button)).toBe('#000000');
    // another attribute of the same layer: written over their change, said so
    const ok = await h!.callTool('edit', {
      ops: [{ op: 'rename', ids: fx.ids.button, name: 'Cook now' }],
    });
    expect(ok.isError, ok.text).toBe(false);
    expect(ok.text).toMatch(
      /others saved revn 1 since your last read of those layers \(revn 0\); none of it touches/,
    );
    expect(shape(fx.ids.button)['name']).toBe('Cook now');
    expect(fillOf(fx.ids.button)).toBe('#000000');
    // to write over their change knowingly: basedOn the revision the refusal gave
    const over = await h!.callTool('edit', {
      ops: [{ op: 'set', ids: fx.ids.button, props: { fills: [{ fillColor: '#2e86e4' }] } }],
      basedOn: 1,
    });
    expect(over.isError, over.text).toBe(false);
    expect(fillOf(fx.ids.button)).toBe('#2e86e4');
  });

  it('a fresh read that shows the layer moves its base; an overview (no fills) does not', async () => {
    await setup();
    await h!.callTool('get_html', { editable: true, shapeId: fx.ids.card });
    designerRecolours();
    const op = { op: 'set', ids: fx.ids.button, props: { fills: [{ fillColor: '#2e86e4' }] } };
    expect((await h!.callTool('edit', { ops: [op] })).isError).toBe(true);
    // the overview lists the button but never shows its fill
    const overview = await h!.callTool('get_page_overview');
    expect(overviewHead(overview.text).revn).toBe(1);
    const still = await h!.callTool('edit', { ops: [op] });
    expect(still.isError).toBe(true);
    expect(still.text).toMatch(/since your read at revn 0: fills: #e4572e → #000000/);
    expect(fillOf(fx.ids.button)).toBe('#000000');
    await h!.callTool('get_screenshot', { shapeId: fx.ids.button });
    const res = await h!.callTool('edit', { ops: [op] });
    expect(res.isError, res.text).toBe(false);
    expect(fillOf(fx.ids.button)).toBe('#2e86e4');
  });

  it('a get_html outline (over maxChars) starts the reads, as get_page_overview does', async () => {
    await setup();
    const outline = await h!.callTool('get_html', { maxChars: 1000 });
    expect(outline.text).toMatch(/## Outline/);
    designerRecolours();
    const res = await h!.callTool('edit', {
      ops: [{ op: 'set', ids: fx.ids.button, props: { fills: [{ fillColor: '#2e86e4' }] } }],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/since your read at revn 0: fills: #e4572e → #000000/);
    expect(fillOf(fx.ids.button)).toBe('#000000');
  });

  it('without any read in the session, only changes after planning are checked', async () => {
    await setup();
    designerRecolours();
    const res = await h!.callTool('edit', {
      ops: [{ op: 'set', ids: fx.ids.button, props: { fills: [{ fillColor: '#2e86e4' }] } }],
    });
    expect(res.isError, res.text).toBe(false);
  });

  it('edit with several ops is all or nothing; atomic:false writes what nobody touched', async () => {
    await setup();
    await h!.callTool('get_html', { editable: true, shapeId: fx.ids.card });
    designerRecolours();
    const ops = [
      { op: 'rename', ids: fx.ids.note, name: 'Note!' },
      { op: 'set', ids: fx.ids.button, props: { fills: [{ fillColor: '#2e86e4' }] } },
      { op: 'hide', ids: fx.ids.dot },
    ];
    const res = await h!.callTool('edit', { ops });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/plan is atomic: nothing was written/);
    expect(updates()).toHaveLength(0);
    expect(shape(fx.ids.note)['name']).toBe('Note');
    const part = await h!.callTool('edit', { ops, atomic: false });
    expect(part.isError, part.text).toBe(false);
    expect(part.text).toMatch(/failed preconditions \(1\)/);
    expect(shape(fx.ids.note)['name']).toBe('Note!');
    expect(shape(fx.ids.dot)['hidden']).toBe(true);
    expect(fillOf(fx.ids.button)).toBe('#000000');
  });

  it('tokens, library and components are checked the same way', async () => {
    await setup();
    await h!.callTool('tokens', {
      ops: [
        {
          op: 'create-set',
          name: 'Kitchen',
          tokens: [{ name: 'brand', type: 'color', value: '#1d6f42' }],
        },
      ],
    });
    await h!.callTool('get_page_tokens');
    designerRecolours();
    const tok = await h!.callTool('tokens', {
      ops: [{ op: 'apply', ids: [fx.ids.button], token: 'brand' }],
    });
    expect(tok.isError).toBe(true);
    expect(tok.text).toMatch(/changed by someone else since your read at revn 1: fills/);
    const lib = await h!.callTool('library', {
      ops: [
        { op: 'add-color', name: 'Sky', color: '#2e86e4' },
        { op: 'apply-color', color: 'Sky', ids: [fx.ids.button] },
      ],
    });
    expect(lib.isError).toBe(true);
    expect(lib.text).toMatch(/changed by someone else since your read/);
    expect(server().data.colors ?? {}).toEqual({});
    const comp = await h!.callTool('components', {
      ops: [{ op: 'create', ids: [fx.ids.button], name: 'Button' }],
    });
    // creating a component from a layer does not rewrite its fills: no conflict
    expect(comp.isError, comp.text).toBe(false);
    expect(fillOf(fx.ids.button)).toBe('#000000');
  });

  it('a basedOn this server cannot account for is refused with how to go on', async () => {
    await setup();
    const res = await h!.callTool('edit', {
      ops: [{ op: 'rename', ids: fx.ids.note, name: 'x' }],
      basedOn: 9,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/cannot check what others changed since revn 9 \(shape .* \(Note\)\)/);
    // names what to read again, and how
    expect(res.text).toMatch(
      /next: .*cannot be checked .*Read it again \(get_html \(or get_screenshot\) of shape .* \(Note\)/,
    );
    expect(updates()).toHaveLength(0);
  });

  it('a layer never read whose base the server cannot check is named, and one read of it fixes it', async () => {
    await setup();
    await h!.callTool('find', { selector: { name: 'Note' } }); // first read: revn 0
    // a long session: the change log since revn 0 overflows (one entry per refetch)
    for (let i = 0; i < MAX_FOREIGN_ENTRIES + 3; i++) {
      h!.penpotClient.externalEdit(fx.file.id, [
        {
          type: 'mod-obj',
          pageId: fx.file.pageId,
          id: fx.ids.dot,
          operations: [{ type: 'set', attr: 'name', val: `Dot ${i}` }],
        } as unknown as Change,
      ]);
      await h!.callTool('find', { selector: { name: `Dot ${i}` } });
    }
    await h!.callTool('get_html', { editable: true, shapeId: fx.ids.button });
    // duplicating the button relies on the button; its parent only on its
    // children list, which merges: no read of the parent needed
    const dup = await h!.callTool('edit', { ops: [{ op: 'duplicate', ids: fx.ids.button }] });
    expect(dup.isError, dup.text).toBe(false);
    const imp = await h!.callTool('write_markup', {
      mode: 'import',
      markup: '<div style="width:10px;height:10px;background:#f00"></div>',
    });
    expect(imp.isError, imp.text).toBe(false);
    const res = await h!.callTool('edit', {
      ops: [{ op: 'set', ids: fx.ids.note, props: { opacity: 0.5 } }],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/next: .*get_html \(or get_screenshot\) of shape .* \(Note\)/);
    await h!.callTool('get_html', { shapeId: fx.ids.note });
    const ok = await h!.callTool('edit', {
      ops: [{ op: 'set', ids: fx.ids.note, props: { opacity: 0.5 } }],
    });
    expect(ok.isError, ok.text).toBe(false);
  });

  it('deleting a layer others moved or added layers into since the read is refused', async () => {
    await setup();
    await h!.callTool('get_html', { editable: true, shapeId: fx.ids.note });
    h!.penpotClient.externalEdit(fx.file.id, [
      {
        type: 'mov-objects',
        pageId: fx.file.pageId,
        parentId: fx.ids.note,
        shapes: [fx.ids.chipA],
      } as unknown as Change,
    ]);
    const res = await h!.callTool('edit', { ops: [{ op: 'delete', ids: fx.ids.note }] });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toMatch(
      /\(Note\) was changed by someone else since your read at revn 0: 1 layer added by someone else, deleted with it: "Rice"/,
    );
    expect(shape(fx.ids.chipA)).toBeDefined();
    // after a read that shows what is in it now, the delete is the agent's decision
    await h!.callTool('get_html', { shapeId: fx.ids.note });
    const again = await h!.callTool('edit', { ops: [{ op: 'delete', ids: fx.ids.note }] });
    expect(again.isError, again.text).toBe(false);
  });

  it('deleting a layer others only removed or reordered children of is not refused', async () => {
    await setup();
    await h!.callTool('get_html', { editable: true, shapeId: fx.ids.chips });
    h!.penpotClient.externalEdit(fx.file.id, [
      { type: 'del-obj', pageId: fx.file.pageId, id: fx.ids.chipB } as unknown as Change,
      {
        type: 'mov-objects',
        pageId: fx.file.pageId,
        parentId: fx.ids.chips,
        shapes: [fx.ids.chipC],
        index: 0,
      } as unknown as Change,
    ]);
    const res = await h!.callTool('edit', { ops: [{ op: 'delete', ids: fx.ids.chips }] });
    expect(res.isError, res.text).toBe(false);
  });

  it('own moves within what the agent read keep that read: reorder, group, reparent inside, undo', async () => {
    const moves: Array<[string, (ids: RecipeFixture['ids']) => unknown[]]> = [
      ['reorder', (ids) => [{ op: 'reorder', ids: ids.chipA, to: 'back' }]],
      ['group', (ids) => [{ op: 'group', ids: [ids.chipA, ids.chipB] }]],
      ['reparent inside', (ids) => [{ op: 'reparent', ids: ids.chipA, parent: ids.card }]],
    ];
    for (const [what, ops] of moves) {
      await setup();
      await h!.callTool('find', { selector: { name: 'Rice' } }); // first read: revn 0
      h!.penpotClient.externalEdit(fx.file.id, [
        {
          type: 'mod-obj',
          pageId: fx.file.pageId,
          id: fx.ids.chipA,
          operations: [
            { type: 'set', attr: 'fills', val: [{ fillColor: '#000000', fillOpacity: 1 }] },
          ],
        } as unknown as Change,
      ]);
      await h!.callTool('get_html', { shapeId: fx.ids.card }); // sees chip A black
      const m = await h!.callTool('edit', { ops: ops(fx.ids) });
      expect(m.isError, `${what}: ${m.text}`).toBe(false);
      if (what === 'reparent inside') {
        const u = await h!.callTool('undo', { writeId: writeIdOf(m.text) });
        expect(u.isError, u.text).toBe(false);
      }
      const res = await h!.callTool('edit', {
        ops: [{ op: 'set', ids: fx.ids.chipA, props: { fills: [{ fillColor: '#2e86e4' }] } }],
      });
      expect(res.isError, `${what}: ${res.text}`).toBe(false);
      await h!.close();
      h = undefined;
    }
  });

  it('a read vouches only for the layers it showed: moved in later by anyone, no credit', async () => {
    await setup();
    await h!.callTool('find', { selector: { name: 'Dot' } }); // first read: revn 0
    h!.penpotClient.externalEdit(fx.file.id, [
      {
        type: 'mod-obj',
        pageId: fx.file.pageId,
        id: fx.ids.dot,
        operations: [
          { type: 'set', attr: 'fills', val: [{ fillColor: '#000000', fillOpacity: 1 }] },
        ],
      } as unknown as Change,
    ]);
    await h!.callTool('get_html', { shapeId: fx.ids.card }); // the dot is not in the card
    // the designer drags the note (holding the dot) into the card…
    h!.penpotClient.externalEdit(fx.file.id, [
      {
        type: 'mov-objects',
        pageId: fx.file.pageId,
        parentId: fx.ids.card,
        shapes: [fx.ids.note],
      } as unknown as Change,
    ]);
    // …and the agent moves the dot out of the note, still inside the card
    const moved = await h!.callTool('edit', {
      ops: [{ op: 'reparent', ids: fx.ids.dot, parent: fx.ids.card }],
    });
    expect(moved.isError, moved.text).toBe(false);
    const res = await h!.callTool('edit', {
      ops: [{ op: 'set', ids: fx.ids.dot, props: { fills: [{ fillColor: '#2e86e4' }] } }],
    });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toMatch(
      /\(Dot\) was changed by someone else since your read at revn 0: fills/,
    );
  });

  it('a delete names only the layers others added from outside: not ours, not moves within', async () => {
    await setup();
    await h!.callTool('get_html', { editable: true, shapeId: fx.ids.card });
    // ours: a duplicate of the button, inside the card
    const dup = await h!.callTool('edit', { ops: [{ op: 'duplicate', ids: fx.ids.button }] });
    expect(dup.isError, dup.text).toBe(false);
    // theirs: chip A moved from the chips row up to the card's top level
    h!.penpotClient.externalEdit(fx.file.id, [
      {
        type: 'mov-objects',
        pageId: fx.file.pageId,
        parentId: fx.ids.card,
        shapes: [fx.ids.chipA],
      } as unknown as Change,
    ]);
    const within = await h!.callTool('edit', { ops: [{ op: 'delete', ids: fx.ids.card }] });
    expect(within.isError, within.text).toBe(false);
  });

  it('our own reorder of a layer others moved in does not make it ours: the delete is refused', async () => {
    await setup();
    await h!.callTool('get_html', { shapeId: fx.ids.card });
    const revn = h!.penpotClient.externalEdit(fx.file.id, [
      {
        type: 'mov-objects',
        pageId: fx.file.pageId,
        parentId: fx.ids.card,
        shapes: [fx.ids.note],
      } as unknown as Change,
    ]);
    const reorder = await h!.callTool('edit', {
      basedOn: revn,
      ops: [{ op: 'reorder', ids: fx.ids.note, to: 'back' }],
    });
    expect(reorder.isError, reorder.text).toBe(false);
    const res = await h!.callTool('edit', { ops: [{ op: 'delete', ids: fx.ids.card }] });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toMatch(/1 layer added by someone else, deleted with it: "Note"/);
    expect(shape(fx.ids.note)).toBeDefined();
  });

  it('a delete refused for a layer someone else added does not list ours', async () => {
    await setup();
    await h!.callTool('get_html', { editable: true, shapeId: fx.ids.card });
    const dup = await h!.callTool('edit', { ops: [{ op: 'duplicate', ids: fx.ids.button }] });
    expect(dup.isError, dup.text).toBe(false);
    h!.penpotClient.externalEdit(fx.file.id, [
      {
        type: 'mov-objects',
        pageId: fx.file.pageId,
        parentId: fx.ids.card,
        shapes: [fx.ids.note],
      } as unknown as Change,
    ]);
    const res = await h!.callTool('edit', { ops: [{ op: 'delete', ids: fx.ids.card }] });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/: 1 layer added by someone else, deleted with it: "Note"/);
    expect(shape(fx.ids.note)).toBeDefined();
  });

  it('a layer the agent itself moved into a subtree read earlier keeps its own base', async () => {
    await setup();
    await h!.callTool('find', { selector: { name: 'Rice' } }); // first read: revn 0
    h!.penpotClient.externalEdit(fx.file.id, [
      {
        type: 'mod-obj',
        pageId: fx.file.pageId,
        id: fx.ids.chipA,
        operations: [
          { type: 'set', attr: 'fills', val: [{ fillColor: '#000000', fillOpacity: 1 }] },
        ],
      } as unknown as Change,
    ]);
    await h!.callTool('get_html', { shapeId: fx.ids.note }); // chip A is not in it
    const moved = await h!.callTool('edit', {
      ops: [{ op: 'reparent', ids: fx.ids.chipA, parent: fx.ids.note }],
    });
    expect(moved.isError, moved.text).toBe(false);
    const res = await h!.callTool('edit', {
      ops: [{ op: 'set', ids: fx.ids.chipA, props: { fills: [{ fillColor: '#2e86e4' }] } }],
    });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toMatch(/→ #000000/);
    expect(fillOf(fx.ids.chipA)).toBe('#000000');
  });

  it('a layer someone else moved into a subtree read earlier keeps its own (older) base', async () => {
    await setup();
    await h!.callTool('get_html', { editable: true, shapeId: fx.ids.card }); // revn 0
    designerRecolours(); // revn 1: the button's fill
    // the chips row, read after that (the button is not in it)
    await h!.callTool('get_html', { shapeId: fx.ids.chips });
    // revn 2: the designer moves the button into the chips row
    h!.penpotClient.externalEdit(fx.file.id, [
      {
        type: 'mov-objects',
        pageId: fx.file.pageId,
        parentId: fx.ids.chips,
        shapes: [fx.ids.button],
        index: 0,
      } as unknown as Change,
    ]);
    // the chips read did not show the button: it keeps the card's read (0)
    const res = await h!.callTool('edit', {
      ops: [{ op: 'set', ids: fx.ids.button, props: { fills: [{ fillColor: '#2e86e4' }] } }],
    });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toMatch(/fills: #e4572e → #000000/);
  });

  it('reading other layers (or tokens, lint, find) does not move the base of the one written', async () => {
    await setup();
    await h!.callTool('get_html', { editable: true, shapeId: fx.ids.card });
    designerRecolours();
    await h!.callTool('get_html', { editable: true, shapeId: fx.ids.note });
    await h!.callTool('get_html', { shapeId: fx.ids.chips });
    await h!.callTool('find', { selector: { name: 'Note' } });
    await h!.callTool('find', { selector: { name: 'Cook button' }, allPages: true });
    await h!.callTool('get_page_tokens');
    await h!.callTool('lint');
    await h!.callTool('get_screenshot', { shapeId: fx.ids.note });
    const op = { op: 'set', ids: fx.ids.button, props: { fills: [{ fillColor: '#2e86e4' }] } };
    const res = await h!.callTool('edit', { ops: [op] });
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toMatch(/since your read at revn 0: fills: #e4572e → #000000/);
    expect(fillOf(fx.ids.button)).toBe('#000000');
    // a read that shows the button (its subtree, here the card's) moves its base
    await h!.callTool('get_html', { shapeId: fx.ids.card });
    const again = await h!.callTool('edit', { ops: [op] });
    expect(again.isError, again.text).toBe(false);
    expect(fillOf(fx.ids.button)).toBe('#2e86e4');
  });

  it('after writing over a change knowingly (basedOn), later writes of it are not refused', async () => {
    await setup();
    await h!.callTool('find', { selector: { name: 'Cook button' } });
    designerRecolours();
    const set = (c: string) => [
      { op: 'set', ids: fx.ids.button, props: { fills: [{ fillColor: c }] } },
    ];
    expect((await h!.callTool('edit', { ops: set('#2e86e4') })).isError).toBe(true);
    const over = await h!.callTool('edit', { ops: set('#2e86e4'), basedOn: 1 });
    expect(over.isError, over.text).toBe(false);
    const next = await h!.callTool('edit', { ops: set('#ff0000') });
    expect(next.isError, next.text).toBe(false);
    expect(fillOf(fx.ids.button)).toBe('#ff0000');
    // a new change of theirs is caught again
    designerRecolours('#111111');
    const caught = await h!.callTool('edit', { ops: set('#00ff00') });
    expect(caught.isError).toBe(true);
    expect(caught.text).toMatch(/→ #111111/);
  });

  it('a flow child the layout moved (a sibling changed) can still be resized', async () => {
    await setup();
    await h!.callTool('get_page_overview');
    // the designer widens chip A: the flex row moves chip B along
    const a = shape(fx.ids.chipA) as { width: number; selrect: Record<string, number> };
    const b = shape(fx.ids.chipB) as {
      x: number;
      selrect: Record<string, number>;
      points: Array<{ x: number; y: number }>;
    };
    const dx = 30;
    h!.penpotClient.externalEdit(fx.file.id, [
      {
        type: 'mod-obj',
        pageId: fx.file.pageId,
        id: fx.ids.chipA,
        operations: [
          { type: 'set', attr: 'width', val: a.width + dx },
          {
            type: 'set',
            attr: 'selrect',
            val: { ...a.selrect, width: a.width + dx, x2: a.selrect['x2']! + dx },
          },
        ],
      },
      {
        type: 'mod-obj',
        pageId: fx.file.pageId,
        id: fx.ids.chipB,
        operations: [
          { type: 'set', attr: 'x', val: b.x + dx },
          {
            type: 'set',
            attr: 'selrect',
            val: {
              ...b.selrect,
              x: b.selrect['x']! + dx,
              x1: b.selrect['x1']! + dx,
              x2: b.selrect['x2']! + dx,
            },
          },
          { type: 'set', attr: 'points', val: b.points.map((p) => ({ ...p, x: p.x + dx })) },
        ],
      },
    ] as unknown as Change[]);
    const res = await h!.callTool('edit', {
      ops: [{ op: 'resize', ids: fx.ids.chipB, height: 40 }],
    });
    expect(res.isError, res.text).toBe(false);
    // chip A's own size is the designer's: resizing it is a conflict
    const onA = await h!.callTool('edit', {
      ops: [{ op: 'resize', ids: fx.ids.chipA, width: 50 }],
    });
    expect(onA.isError).toBe(true);
    expect(onA.text).toMatch(/changed by someone else since your read at revn 0: .*width/);
  });
});

describe('undo', () => {
  it('restores what a write changed', async () => {
    await setup();
    const res = await h!.callTool('edit', {
      ops: [{ op: 'set', ids: fx.ids.dot, props: { opacity: 0.5, name: 'Faded dot' } }],
    });
    const writeId = writeIdOf(res.text)!;
    expect(shape(fx.ids.dot)['name']).toBe('Faded dot');
    const undo = await h!.callTool('undo', { writeId });
    expect(undo.isError, undo.text).toBe(false);
    expect(undo.text).toMatch(/undone/);
    expect(shape(fx.ids.dot)['name']).toBe('Dot');
    expect(shape(fx.ids.dot)['opacity'] ?? 1).toBe(1);
  });

  it('says "partly undone" when parts were refused, and "not undone" when all were', async () => {
    await setup();
    const res = await h!.callTool('edit', {
      ops: [{ op: 'rename', ids: [fx.ids.dot, fx.ids.button], name: 'Renamed' }],
    });
    expect(res.isError, res.text).toBe(false);
    const rename = (id: string, name: string) =>
      ({
        type: 'mod-obj',
        pageId: fx.file.pageId,
        id,
        operations: [{ type: 'set', attr: 'name', val: name }],
      }) as unknown as Change;
    h!.penpotClient.externalEdit(fx.file.id, [rename(fx.ids.dot, 'Theirs')]);
    const partly = await h!.callTool('undo', { writeId: writeIdOf(res.text)! });
    expect(partly.isError, partly.text).toBe(false);
    expect(partly.text).toMatch(/partly undone \(\d+ part\(s\) not undone, see warnings\)/);
    expect(shape(fx.ids.dot)['name']).toBe('Theirs');

    const again = await h!.callTool('edit', {
      ops: [{ op: 'rename', ids: fx.ids.dot, name: 'Mine' }],
    });
    h!.penpotClient.externalEdit(fx.file.id, [rename(fx.ids.dot, 'Theirs again')]);
    const none = await h!.callTool('undo', { writeId: writeIdOf(again.text)! });
    expect(none.isError).toBe(true);
    expect(none.text).toMatch(/not undone \(refused, nothing written/);
    expect(none.text).not.toMatch(/: undone/);
  });

  it('undo of a move: the layer is labelled `moved a → b`, what it carried is folded', async () => {
    await setup();
    const res = await h!.callTool('edit', {
      ops: [{ op: 'move', ids: fx.ids.note, x: 600, y: 40 }],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/moved 420,0 → 600,40/);
    const undo = await h!.callTool('undo', { writeId: writeIdOf(res.text)! });
    expect(undo.isError, undo.text).toBe(false);
    expect(undo.text).toMatch(/^diff: .*\(1 repositioned\)$/m);
    expect(undo.text).toMatch(/moved 600,40 → 420,0 with \d+ inside/);
    expect(undo.text).not.toMatch(/selrect|points/);
  });

  it('an unknown writeId is an error', async () => {
    await setup();
    const res = await h!.callTool('undo', { writeId: 'nope' });
    expect(res.isError).toBe(true);
  });
  it('undo of a duplicate: counts, folded subtrees, "deleted" (not replaced), screenshot accepted', async () => {
    await setup();
    const res = await h!.callTool('edit', { ops: [{ op: 'duplicate', ids: fx.ids.card }] });
    expect(res.isError, res.text).toBe(false);
    const undo = await h!.callTool('undo', { writeId: writeIdOf(res.text)!, screenshot: true });
    expect(undo.isError, undo.text).toBe(false);
    expect(undo.text).toMatch(/^diff: 0 created · 0 modified · \d+ deleted · 0 moved$/m);
    // the copy's subtree is one line, labelled as deleted
    const deleted = undo.text.split('\n').filter((l) => l.startsWith('- '));
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toMatch(/\(\+\d+ inside\)$/);
    expect(undo.text).not.toMatch(/\[replaced\]/);
    // the screenshot was attempted (the fallback render answers in tests)
    expect(undo.content.some((c) => c.type === 'image') || /screenshot/i.test(undo.text)).toBe(
      true,
    );
  }, 60_000);
});

describe('components', () => {
  it('create from a board, instantiate twice, override a text in a copy', async () => {
    await setup();
    const res = await h!.callTool('components', {
      ops: [
        { op: 'create', ids: fx.ids.button, name: 'Buttons / Cook' },
        { op: 'instantiate', component: '$0', x: 0, y: 400 },
        { op: 'instantiate', component: 'Buttons / Cook', x: 200, y: 400 },
        { op: 'override', id: '$2', layer: 'Cook label', props: { text: 'Serve' } },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    const file = server();
    expect(Object.keys(file.data.components ?? {})).toHaveLength(1);
    const objs = Object.values(objectsOf(file, fx.file.pageId));
    const copies = objs.filter((s) => s['componentRoot'] && !s['mainInstance']);
    expect(copies).toHaveLength(2);
    const texts = objs.filter((s) => s['type'] === 'text').map((s) => JSON.stringify(s['content']));
    expect(texts.some((t) => t.includes('Serve'))).toBe(true);
  });

  it('a forced delete of a main can be undone (restore-component)', async () => {
    await setup();
    const made = await h!.callTool('components', {
      ops: [{ op: 'create', ids: fx.ids.button, name: 'Cook' }],
    });
    expect(made.isError, made.text).toBe(false);
    const refused = await h!.callTool('edit', { ops: [{ op: 'delete', ids: fx.ids.button }] });
    expect(refused.isError).toBe(true);
    const del = await h!.callTool('edit', {
      ops: [{ op: 'delete', ids: fx.ids.button, force: true }],
    });
    expect(del.isError, del.text).toBe(false);
    expect(objectsOf(server(), fx.file.pageId)[fx.ids.button]).toBeUndefined();
    const undo = await h!.callTool('undo', { writeId: writeIdOf(del.text) });
    expect(undo.isError, undo.text).toBe(false);
    expect(shape(fx.ids.button)['mainInstance']).toBe(true);
    const comps = Object.values(server().data.components ?? {}) as Array<{ deleted?: boolean }>;
    expect(comps.filter((c) => !c.deleted)).toHaveLength(1);
  });

  it('refuses an unknown component', async () => {
    await setup();
    const res = await h!.callTool('components', {
      ops: [{ op: 'instantiate', component: 'Nope' }],
    });
    expect(res.isError).toBe(true);
    expect(updates()).toHaveLength(0);
  });
});

describe('tokens', () => {
  it('creates a set with tokens and applies one (value written too)', async () => {
    await setup();
    const res = await h!.callTool('tokens', {
      ops: [
        {
          op: 'create-set',
          name: 'Kitchen',
          tokens: [
            { name: 'color.brand', type: 'color', value: '#1d6f42' },
            { name: 'radius.card', type: 'border-radius', value: '24' },
          ],
        },
        { op: 'apply', ids: [fx.ids.button], token: 'color.brand' },
        { op: 'apply', ids: [fx.ids.card], token: 'radius.card' },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    const file = server();
    expect(file.tokens?.sets.map((s) => s.name)).toEqual(['Kitchen']);
    expect(shape(fx.ids.button)['appliedTokens']).toMatchObject({ fill: 'color.brand' });
    expect((shape(fx.ids.button)['fills'] as Array<{ fillColor: string }>)[0]!.fillColor).toBe(
      '#1d6f42',
    );
    expect(shape(fx.ids.card)['r1']).toBe(24);
    const tokens = await h!.callTool('get_page_tokens');
    expect(tokens.text).toMatch(/set "Kitchen" \(active\)/);
    expect(tokens.text).toMatch(/color\.brand var\(--color-brand\) color #1d6f42/);
    // a batch names the ops that changed nothing
    const again = await h!.callTool('tokens', {
      ops: [
        { op: 'apply', ids: [fx.ids.button], token: 'color.brand' },
        { op: 'update-token', name: 'radius.card', value: '24' },
        { op: 'update-token', name: 'radius.card', value: '32' },
      ],
    });
    expect(again.isError, again.text).toBe(false);
    expect(again.text).toMatch(
      /nothing to change in 2 of 3 ops: #0 apply color\.brand; #1 update-token radius\.card/,
    );
    // an unchanged update writes no revision
    const sent = updates().length;
    const same = await h!.callTool('tokens', {
      ops: [{ op: 'update-token', name: 'radius.card', value: '32' }],
    });
    expect(same.isError, same.text).toBe(false);
    expect(same.text).toMatch(/nothing to write/);
    expect(same.text).toMatch(/nothing to change/);
    expect(updates()).toHaveLength(sent);
  });

  it('a theme switch in a batch is a change, not "nothing to change"', async () => {
    await setup();
    await h!.callTool('tokens', {
      ops: [
        { op: 'create-set', name: 'light', tokens: [{ name: 'c', type: 'color', value: '#fff' }] },
        { op: 'create-set', name: 'dark', tokens: [{ name: 'c', type: 'color', value: '#000' }] },
        { op: 'create-theme', group: 'Mode', name: 'Light', sets: ['light'] },
        { op: 'create-theme', group: 'Mode', name: 'Dark', sets: ['dark'] },
        { op: 'activate-theme', theme: 'Mode/Light' },
        { op: 'apply', ids: [fx.ids.button], token: 'c' },
      ],
    });
    const res = await h!.callTool('tokens', {
      ops: [
        { op: 'deactivate-theme', theme: 'Mode/Light' },
        { op: 'activate-theme', theme: 'Mode/Dark' },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/tokens: written/);
    expect(res.text).not.toMatch(/nothing to change/);
    expect((shape(fx.ids.button)['fills'] as Array<{ fillColor: string }>)[0]!.fillColor).toBe(
      '#000000',
    );
  });

  it('undo of a token update after later edits of its layers: token level, says so', async () => {
    await setup();
    const fillOf = () => (shape(fx.ids.button)['fills'] as Array<{ fillColor: string }>)[0]!;
    await h!.callTool('tokens', {
      ops: [
        {
          op: 'create-set',
          name: 'Kitchen',
          tokens: [{ name: 'c', type: 'color', value: '#1d6f42' }],
        },
        { op: 'apply', ids: [fx.ids.button], token: 'c' },
      ],
    });
    const upd = await h!.callTool('tokens', {
      ops: [{ op: 'update-token', name: 'c', value: '#aa0000' }],
    });
    expect(fillOf().fillColor).toBe('#aa0000');
    // a later write sets the layer's fill by hand (which unbinds the token)
    await h!.callTool('edit', {
      ops: [
        {
          op: 'set',
          ids: [fx.ids.button],
          props: { fills: [{ fillColor: '#aa0000', fillOpacity: 0.5 }] },
        },
      ],
    });
    const u = await h!.callTool('undo', { writeId: writeIdOf(upd.text)! });
    expect(u.isError, u.text).toBe(false);
    expect(u.text).toMatch(
      /undone at the token level: 1 token library change\(s\) reverted \([^)]+\), then 0 layer\(s\) re-resolved .*; 1 layer\(s\) changed since the write \(fills\) are not reverted/,
    );
    expect(u.text).not.toMatch(/changed after write/);
    expect(server().tokens!.sets[0]!.tokens[0]!.value).toBe('#1d6f42');
    // the later hand-set fill is kept, not reverted
    expect(fillOf()).toMatchObject({ fillColor: '#aa0000', fillOpacity: 0.5 });
  });

  it('link-matching links the values equal to one token and lists ambiguous ones', async () => {
    await setup();
    const res = await h!.callTool('tokens', {
      ops: [
        {
          op: 'create-set',
          name: 'Kitchen',
          tokens: [
            { name: 'color.action', type: 'color', value: '#e4572e' },
            { name: 'color.leaf', type: 'color', value: '#3a7d44' },
            { name: 'color.herb', type: 'color', value: '#3a7d44' },
          ],
        },
        { op: 'link-matching' },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    expect(shape(fx.ids.button)['appliedTokens']).toEqual({ fill: 'color.action' });
    expect(shape(fx.ids.dot)['appliedTokens']).toBeUndefined();
    expect(res.text).toContain('op #1 link-matching: linked 1 value: {color.action} ×1');
    expect(res.text).toContain('"Dot" fill #3a7d44 ({color.herb}, {color.leaf})');
  });

  it('refuses to apply a token that does not exist', async () => {
    await setup();
    const res = await h!.callTool('tokens', {
      ops: [{ op: 'apply', ids: [fx.ids.button], token: 'color.missing' }],
    });
    expect(res.isError).toBe(true);
    expect(updates()).toHaveLength(0);
  });
});

describe('library', () => {
  it('adds a colour and applies it', async () => {
    await setup();
    const res = await h!.callTool('library', {
      ops: [
        { op: 'add-color', name: 'Saffron', color: '#f4c430' },
        { op: 'apply-color', color: 'Saffron', ids: [fx.ids.dot] },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    const fill = (shape(fx.ids.dot)['fills'] as Array<Record<string, unknown>>)[0]!;
    expect(fill['fillColor']).toBe('#f4c430');
    expect(fill['fillColorRefId']).toBeTruthy();
  });

  it('refuses an unknown colour', async () => {
    await setup();
    const res = await h!.callTool('library', {
      ops: [{ op: 'apply-color', color: 'Nope', ids: [fx.ids.dot] }],
    });
    expect(res.isError).toBe(true);
  });
});

describe('pages', () => {
  it('creates and renames pages; creates a file in the project', async () => {
    await setup();
    const res = await h!.callTool('pages', { ops: [{ op: 'create', name: 'Checkout' }] });
    expect(res.isError, res.text).toBe(false);
    const file = server();
    expect(file.data.pages).toHaveLength(2);
    const created = await h!.callTool('pages', {
      ops: [
        {
          op: 'create-file',
          name: 'Recipes v2',
          projectId: '11111111-1111-4111-8111-111111111111',
        },
      ],
    });
    expect(created.isError, created.text).toBe(false);
    expect(created.text).toMatch(/created file "Recipes v2"/);
  });

  it('refuses a delete without an explicit pageId', async () => {
    await setup();
    const res = await h!.callTool('pages', { ops: [{ op: 'delete' }] });
    expect(res.isError).toBe(true);
  });
  it("duplicate is one line; $N names an earlier op's page; renames print the new name", async () => {
    await setup();
    const p0 = fx.file.pageId;
    const res = await h!.callTool('pages', {
      ops: [
        { op: 'duplicate', pageId: p0, name: 'Recipes copy' },
        { op: 'move', pageId: '$0', index: 0 },
        { op: 'rename', pageId: p0, name: 'Recipes' },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    const dup = server().data.pages[0]!;
    expect(res.text).toContain(
      `op #0 duplicated page "Page 1" as "Recipes copy" ${dup} (10 layer(s); layer ids are kept, as in Penpot: pass pageId with them)`,
    );
    expect(res.text).toContain(`op #2 renamed page "Page 1" to "Recipes" ${p0}`);
    expect(res.text).not.toMatch(/\[replaced\]|^diff:/m);
    expect(res.text.split('\n').length).toBeLessThan(10);

    // the same layer id is now on two pages: no silent pick
    const sel = { fileId: fx.file.id, pageId: p0 };
    await h!.writeState({ baseUrl: h!.penpot.url, selection: sel } as never);
    const viaViewer = await h!.callTool('get_html', { shapeId: fx.ids.card, editable: true });
    expect(viaViewer.isError, viaViewer.text).toBe(false);
    expect(viaViewer.text).toMatch(
      /note: layer .* is on 2 pages .* read on the viewer's page "Recipes"/,
    );
    await h!.writeState({
      baseUrl: h!.penpot.url,
      selection: { fileId: 'other-file', pageId: 'other-page' },
    } as never);
    const ambiguous = await h!.callTool('get_html', { fileId: fx.file.id, shapeId: fx.ids.card });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.text).toMatch(/is on 2 pages .*Pass pageId/);
    const explicit = await h!.callTool('lint', {
      fileId: fx.file.id,
      pageId: dup,
      shapeId: fx.ids.card,
    });
    expect(explicit.isError, explicit.text).toBe(false);
    expect(explicit.text).toMatch(/page "Recipes copy"/);
  });

  it('a bad $N says which ops it may name', async () => {
    await setup();
    const res = await h!.callTool('pages', { ops: [{ op: 'rename', pageId: '$3', name: 'x' }] });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/\$N refers to the page of an earlier op/);
  });
});

describe('op input validation and selector scope', () => {
  it('a wrongly shaped op is refused before planning: op index, field, expected shape', async () => {
    await setup();
    const res = await h!.callTool('tokens', {
      ops: [
        { op: 'create-set', name: 'Core' },
        { op: 'create-set', name: 'Appearance/Light' },
        {
          op: 'create-theme',
          name: 'Light',
          sets: { Core: 'enabled', 'Appearance/Light': 'enabled' },
        },
      ],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain(
      'op #2 create-theme: sets must be an array of set names, got object',
    );
    expect(res.text).toMatch(/create-theme takes \{name: str/);
    expect(res.text).toContain('see: penpot://ops/tokens');
    expect(res.text).not.toMatch(/is not a function/);
    expect(updates()).toHaveLength(0);
    for (const [tool, op, msg] of [
      ['edit', { op: 'rename', ids: fx.ids.note, label: 'x' }, 'op #0 rename: unknown field label'],
      ['components', { op: 'swap', id: fx.ids.note }, 'op #0 swap: missing component (a string)'],
      [
        'library',
        { op: 'apply-color', color: 'Fern' },
        'op #0 apply-color: needs ids or shapeIds or selector',
      ],
      [
        'pages',
        { op: 'move', pageId: fx.file.pageId, index: '1' },
        'op #0 move: index must be a number, got string "1"',
      ],
    ] as const) {
      const r = await h!.callTool(tool, { ops: [op] });
      expect(r.isError, `${tool}: ${r.text}`).toBe(true);
      expect(r.text).toContain(msg);
    }
    // an unknown op lists the valid ones
    const bad = await h!.callTool('library', { ops: [{ op: 'add-colour', name: 'x' }] });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/unknown op \\"add-colour\\"; valid ops: add-color update-color/);
    expect(updates()).toHaveLength(0);
  });

  it('a bad selector points at penpot://guide/selectors, in read-only mode too', async () => {
    await setup({ mode: 'read-only' });
    const res = await h!.callTool('find', { selector: { nam: 'Title' } });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('see: penpot://guide/selectors');
    const r = await h!.client.readResource({ uri: 'penpot://guide/selectors' });
    expect((r.contents[0] as { text: string }).text).toContain('Keys are ANDed');
  });

  it('penpot://ops/<tool> lists every op with its fields', async () => {
    await setup();
    const r = await h!.client.readResource({ uri: 'penpot://ops/tokens' });
    const text = (r.contents[0] as { text: string }).text;
    expect(text).toContain('- create-theme {name: str, group?: str, sets?: [set names]');
    expect(text).toContain('- link-matching {');
  });

  it('a selector reaching several boards or a component copy says so in one line', async () => {
    await setup();
    const made = await h!.callTool('components', {
      ops: [
        { op: 'create', ids: fx.ids.note, name: 'Notes / Note' },
        { op: 'instantiate', component: '$0', x: 700, y: 0 },
      ],
    });
    expect(made.isError, made.text).toBe(false);
    const res = await h!.callTool('edit', {
      ops: [
        { op: 'rename', ids: fx.ids.title, name: 'Heading' },
        { op: 'hide', selector: { name: 'Dot' } },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    const scope = res.text.split('\n').filter((l) => l.includes('scope:'));
    expect(scope).toEqual([
      'op #1 scope: 2 layers in 2 top-level boards ("Notes / Note" ×2) · 1 in 1 component copy ("Notes / Note")',
    ]);
    // one board, no copy: nothing extra
    const one = await h!.callTool('edit', {
      ops: [{ op: 'show', selector: { name: 'Dot', component: false, within: fx.ids.note } }],
    });
    expect(one.isError, one.text).toBe(false);
    expect(one.text).not.toMatch(/scope:/);
    // tokens apply by selector: same line
    const tok = await h!.callTool('tokens', {
      ops: [
        {
          op: 'create-set',
          name: 'S',
          tokens: [{ name: 'c.dot', type: 'color', value: '#ff0000' }],
        },
        { op: 'apply', selector: { name: 'Dot' }, token: 'c.dot' },
      ],
    });
    expect(tok.isError, tok.text).toBe(false);
    expect(tok.text).toMatch(
      /op #1 scope: 2 layers in 2 top-level boards .* 1 in 1 component copy/,
    );
  });
});

describe('upload_media', () => {
  it('uploads by real type, refuses relative paths and non-images', async () => {
    await setup();
    const dir = await mkdtemp(join(tmpdir(), 'mcp-media-'));
    try {
      const png = join(dir, 'leaf.png');
      await writeFile(
        png,
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
      );
      const fake = join(dir, 'fake.png');
      await writeFile(fake, 'not an image');
      const res = await h!.callTool('upload_media', { paths: [png, fake, 'relative.png'] });
      expect(res.isError, res.text).toBe(false);
      expect(res.text).toMatch(/1\/3 uploaded/);
      expect(res.text).toMatch(/penpot-media:/);
      expect(res.text).toMatch(/fake\.png: ERROR neither an image .* nor a font/);
      expect(res.text).toMatch(/relative\.png: ERROR not an absolute path/);
      expect(h!.penpotClient.uploads).toHaveLength(1);
      // an id the file has no media for (here: the file's own id) draws nothing: refused
      const bad = await h!.callTool('write_markup', {
        mode: 'import',
        markup: `<img src="penpot-media:${fx.file.id}" style="width:48px;height:48px">`,
        dryRun: true,
      });
      expect(bad.isError, bad.text).toBe(true);
      expect(bad.text).toContain(`penpot-media:${fx.file.id} is not an image of this file`);
      const id = /penpot-media:([0-9a-f-]{36})/.exec(res.text)![1]!;
      const ok = await h!.callTool('write_markup', {
        mode: 'import',
        markup: `<img data-name="Leaf" src="penpot-media:${id}" style="width:48px;height:48px">`,
        dryRun: true,
      });
      expect(ok.isError, ok.text).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('font given with an image: uploaded as an image, with a warning that font was ignored', async () => {
    await setup();
    const dir = await mkdtemp(join(tmpdir(), 'mcp-media-'));
    try {
      const png = join(dir, 'pic.png');
      await writeFile(
        png,
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
      );
      const dry = await h!.callTool('upload_media', {
        paths: [png],
        font: { family: 'Evil' },
        dryRun: true,
      });
      expect(dry.text).toMatch(
        /warning: font applies to font files only and was ignored for it: .*pic\.png is an image\. To upload a font/,
      );
      const res = await h!.callTool('upload_media', { paths: [png], font: { family: 'Evil' } });
      expect(res.isError, res.text).toBe(false);
      expect(res.text).toMatch(/penpot-media:/);
      expect(res.text).toMatch(/warning: font .*pic\.png is an image, uploaded as an image\./);
      // no font: no warning
      const plain = await h!.callTool('upload_media', { paths: [png] });
      expect(plain.text).not.toMatch(/warning/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('uploads fonts to the file team: names from the font, a known family gets a variant, a known variant is skipped', async () => {
    await setup();
    const team = '7e7e7e7e-0000-4000-8000-000000000001';
    server().teamId = team as never;
    h!.penpotClient.fontVariants.push({
      teamId: team,
      fontId: 'f0f0f0f0-0000-4000-8000-000000000001',
      fontFamily: 'Brand Sans',
      fontWeight: 400,
      fontStyle: 'normal',
    });
    const dir = await mkdtemp(join(tmpdir(), 'mcp-font-'));
    try {
      const be16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
      const be32 = (n: number) => [...be16(n >>> 16), ...be16(n & 0xffff)];
      // a TTF holding only a name table: "Brand Sans" / "Bold Italic"
      const names = { 16: 'Brand Sans', 17: 'Bold Italic' };
      const strs = Object.entries(names).map(([id, t]) => ({
        id: Number(id),
        b: [...t].flatMap((c) => be16(c.charCodeAt(0))),
      }));
      let off = 0;
      const table = [
        ...be16(0),
        ...be16(strs.length),
        ...be16(6 + strs.length * 12),
        ...strs.flatMap((x) => {
          const r = [
            ...be16(3),
            ...be16(1),
            ...be16(0x409),
            ...be16(x.id),
            ...be16(x.b.length),
            ...be16(off),
          ];
          off += x.b.length;
          return r;
        }),
        ...strs.flatMap((x) => x.b),
      ];
      const ttf = [
        0,
        1,
        0,
        0,
        ...be16(1),
        0,
        0,
        0,
        0,
        0,
        0,
        0x6e,
        0x61,
        0x6d,
        0x65,
        ...be32(0),
        ...be32(28),
        ...be32(table.length),
        ...table,
      ];
      const bold = join(dir, 'whatever.ttf');
      await writeFile(bold, Buffer.from(ttf));
      // a dry run reads the font and says what it would add: nothing uploaded
      const dry = await h!.callTool('upload_media', { paths: [bold], dryRun: true });
      expect(dry.isError, dry.text).toBe(false);
      expect(dry.text).toMatch(/dry run, nothing uploaded/);
      expect(dry.text).toMatch(
        /would upload font "Brand Sans" 700 italic \(font\/ttf\) to team .*: a new variant of the team's family; every member of the team sees it/,
      );
      expect(h!.penpotClient.fontUploads).toEqual([]);
      const res = await h!.callTool('upload_media', { paths: [bold] });
      expect(res.isError, res.text).toBe(false);
      expect(res.text).toMatch(
        /font "Brand Sans" 700 italic \(font\/ttf, a new variant of the team's family\)/,
      );
      expect(res.text).toMatch(/font-family:"Brand Sans"; font-weight:700; font-style:italic/);
      expect(res.text).toMatch(/pages\(\{ops:\[\{op:"delete-font"/);
      expect(h!.penpotClient.fontUploads).toEqual([
        {
          teamId: team,
          fontId: 'f0f0f0f0-0000-4000-8000-000000000001',
          fontFamily: 'Brand Sans',
          fontWeight: 700,
          fontStyle: 'italic',
          files: { 'font/ttf': ttf.length },
        },
      ]);
      const again = await h!.callTool('upload_media', { paths: [bold] });
      expect(again.text).toMatch(/the team has this variant already, not uploaded again/);
      const dryAgain = await h!.callTool('upload_media', { paths: [bold], dryRun: true });
      expect(dryAgain.text).toMatch(/the team has this variant already, not uploaded \(/);
      expect(h!.penpotClient.fontUploads).toHaveLength(1);
      // overrides: a new family gets a new font id
      const other = await h!.callTool('upload_media', {
        paths: [bold],
        font: { family: 'Display', weight: 900 },
      });
      expect(other.text).toMatch(
        /font "Display" 900 italic \(font\/ttf\) .*the file names it "Brand Sans" 700 italic/,
      );
      expect(h!.penpotClient.fontUploads[1]!['fontId']).not.toBe(
        'f0f0f0f0-0000-4000-8000-000000000001',
      );
      const badWeight = await h!.callTool('upload_media', { paths: [bold], font: { weight: 450 } });
      expect(badWeight.isError).toBe(true);
      expect(badWeight.text).toMatch(/Penpot takes 100, 200/);
      const two = await h!.callTool('upload_media', {
        paths: [bold, bold],
        font: { style: 'normal' },
      });
      expect(two.isError).toBe(true);
      expect(two.text).toMatch(/one font per call/);
      // URLs: public addresses only
      const local = await h!.callTool('upload_media', { paths: ['http://127.0.0.1:9/font.woff2'] });
      expect(local.isError).toBe(true);
      expect(local.text).toMatch(/127\.0\.0\.1 is a local or private address/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('pages delete-font: a family or one variant, with the family name as confirm; counts the file texts using it', async () => {
    await setup();
    const team = '7e7e7e7e-0000-4000-8000-000000000002';
    const fontId = 'f0f0f0f0-0000-4000-8000-000000000002';
    server().teamId = team as never;
    const row = (fontWeight: number, fontStyle: string) => ({
      teamId: team,
      fontId,
      fontFamily: 'Brand Sans',
      fontWeight,
      fontStyle,
    });
    h!.penpotClient.fontVariants.push(row(400, 'normal'), row(700, 'italic'));
    // one text of the file set in it
    const objects = server().data.pagesIndex[fx.file.pageId]!.objects as unknown as Record<
      string,
      Record<string, unknown>
    >;
    const text = Object.values(objects).find((o) => o['type'] === 'text')!;
    const setFont = (n: Record<string, unknown>): void => {
      if ('text' in n) n['fontId'] = `custom-${fontId}`;
      for (const c of (n['children'] as Record<string, unknown>[] | undefined) ?? []) setFont(c);
    };
    setFont(text['content'] as Record<string, unknown>);

    const dry = await h!.callTool('pages', {
      ops: [{ op: 'delete-font', family: 'Brand Sans' }],
      dryRun: true,
    });
    expect(dry.isError, dry.text).toBe(false);
    expect(dry.text).toMatch(/font family "Brand Sans" \(400, 700 italic\)/);
    expect(dry.text).toMatch(/1 text\(s\) use the family/);
    expect(dry.text).toMatch(/Needs confirm: "Brand Sans"/);
    expect(h!.penpotClient.fontVariants).toHaveLength(2);

    const unknown = await h!.callTool('pages', {
      ops: [{ op: 'delete-font', family: 'Brand', confirm: 'Brand' }],
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toMatch(/no font family "Brand" \(its fonts: "Brand Sans"\)/);
    const unconfirmed = await h!.callTool('pages', {
      ops: [{ op: 'delete-font', family: 'Brand Sans', weight: 700 }],
    });
    expect(unconfirmed.isError).toBe(true);
    expect(unconfirmed.text).toMatch(/To confirm, send confirm: "Brand Sans"/);

    const variant = await h!.callTool('pages', {
      ops: [
        {
          op: 'delete-font',
          family: 'Brand Sans',
          weight: 700,
          style: 'italic',
          confirm: 'Brand Sans',
        },
      ],
    });
    expect(variant.isError, variant.text).toBe(false);
    expect(variant.text).toMatch(/deleted the "Brand Sans" 700 italic \(the family keeps 400\)/);
    expect(h!.penpotClient.fontVariants.map((v) => v.fontWeight)).toEqual([400]);

    const all = await h!.callTool('pages', {
      ops: [{ op: 'delete-font', family: 'Brand Sans', confirm: 'Brand Sans' }],
    });
    expect(all.isError, all.text).toBe(false);
    expect(all.text).toMatch(/No undo: upload_media the font file again/);
    expect(h!.penpotClient.fontVariants).toEqual([]);
  });

  it('import takes an image a layer of the file already uses (not in its media library)', async () => {
    fx = recipeFile();
    const MEDIA = '6106c63f-e2a3-8118-8009-0e0010b59ca2';
    const objects = fx.file.data.pagesIndex[fx.file.pageId]!.objects as unknown as Record<
      string,
      Record<string, unknown>
    >;
    objects[fx.ids.button]!['fills'] = [
      {
        fillOpacity: 1,
        fillImage: { id: MEDIA, width: 64, height: 48, mtype: 'image/jpeg', keepAspectRatio: true },
      },
    ];
    h = await createTestServer({ files: [fx.file] });
    const res = await h.callTool('write_markup', {
      mode: 'import',
      markup: `<img data-name="Again" src="penpot-media:${MEDIA}" style="width:64px;height:48px">`,
      dryRun: true,
    });
    expect(res.isError, res.text).toBe(false);
  });
});

describe('read tools', () => {
  it('find returns ids and layer paths; a bad selector is an error', async () => {
    await setup();
    const res = await h!.callTool('find', { selector: { type: 'text' } });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/find: 2 match/);
    expect(res.text).toContain(`${fx.ids.title} text Recipe card / Title "Lemon risotto"`);
    const bad = await h!.callTool('find', { selector: { colour: 'red' } });
    expect(bad.isError).toBe(true);
    const none = await h!.callTool('find', { selector: { path: 'Card / title' } });
    expect(none.isError, none.text).toBe(false);
    expect(none.text).toMatch(/find: 0 match/);
    expect(none.text).toContain(`did you mean: ${fx.ids.title} "Recipe card / Title"`);
  });

  it('get_html takes a selector: the one matching layer, else the matches listed', async () => {
    await setup();
    const one = await h!.callTool('get_html', {
      editable: true,
      fullPaths: true,
      selector: { name: 'Title', type: 'text' },
    });
    expect(one.isError, one.text).toBe(false);
    expect(one.text).toMatch(/Editable markup of "Title" \(text\)/);
    expect(one.text).toContain(`target=${fx.ids.title}`);
    const many = await h!.callTool('get_html', { selector: { type: 'text' } });
    expect(many.isError).toBe(true);
    expect(many.text).toMatch(/selector matched 2 layers on any page; pass one shapeId/);
    expect(many.text).toContain(`${fx.ids.title} text Recipe card / Title`);
    const first = await h!.callTool('get_html', { selector: { type: 'text', limit: 1 } });
    expect(first.isError, first.text).toBe(false);
    const none = await h!.callTool('get_html', { selector: { name: 'Nope' } });
    expect(none.text).toMatch(/selector matched no layer/);
    const both = await h!.callTool('get_html', { shapeId: fx.ids.title, selector: { name: 'x' } });
    expect(both.text).toMatch(/not both/);
  });

  it('get_page_tokens with only fileId (tokens are file-level)', async () => {
    await setup({ selection: null });
    const res = await h!.callTool('get_page_tokens', { fileId: fx.file.id });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/^# Tokens — file "[^"]+" · page "/);
  });

  it('find pages with offset and says where the next page starts', async () => {
    await setup();
    const first = await h!.callTool('find', { selector: { type: 'text' }, limit: 1 });
    expect(first.text).toMatch(/find: 2 match\(es\), showing 1 /);
    expect(first.text).toContain('next: offset 1');
    const second = await h!.callTool('find', { selector: { type: 'text' }, limit: 1, offset: 1 });
    expect(second.text).toMatch(/find: 2 match\(es\), showing 2–2 /);
    expect(second.text).not.toContain('next:');
    expect(second.text.split('\n')[1]).not.toBe(first.text.split('\n')[1]);
    // selector.limit is honoured like the tool's limit; offset in it is refused
    const inSel = await h!.callTool('find', { selector: { type: 'text', limit: 1 } });
    expect(inSel.text).toMatch(/find: 2 match\(es\), showing 1 /);
    const off = await h!.callTool('find', { selector: { type: 'text', offset: 1 } });
    expect(off.isError).toBe(true);
    expect(off.text).toMatch(/pass offset next to the selector/);
  });

  it('selector id / ids work inside any', async () => {
    await setup();
    const res = await h!.callTool('find', {
      selector: { any: [{ id: fx.ids.title }, { ids: [fx.ids.button] }] },
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/find: 2 match/);
    expect(res.text).toContain(fx.ids.title);
    expect(res.text).toContain(fx.ids.button);
  });

  it('selector.name takes a list', async () => {
    await setup();
    const res = await h!.callTool('find', { selector: { name: ['Title', 'Note'] } });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/find: 2 match/);
  });

  it('lint answers with the issues contract', async () => {
    await setup();
    const res = await h!.callTool('lint', {});
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/^lint: \d+ issue\(s\) in \d+ layer\(s\)/);
  });

  it('lint takes shapeId like every other tool (and shapeIds)', async () => {
    await setup();
    const one = await h!.callTool('lint', { fileId: fx.file.id, shapeId: fx.ids.button });
    expect(one.isError, one.text).toBe(false);
    expect(one.text).toMatch(/in 2 layer\(s\) .* 1 subtree\(s\)/);
    const many = await h!.callTool('lint', { fileId: fx.file.id, shapeIds: [fx.ids.button] });
    expect(many.text.split('\n')[0]).toBe(one.text.split('\n')[0]);
  });

  it('refuses arguments a tool does not take, naming the accepted ones', async () => {
    await setup();
    const res = await h!.callTool('find', { selector: { type: 'text' }, shapeIds: ['x'] });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/unknown argument\(s\) shapeIds; this tool takes: selector, allPages/);
    const w = await h!.callTool('edit', { ops: [], bogus: 1 });
    expect(w.isError).toBe(true);
    expect(w.text).toMatch(/unknown argument\(s\) bogus;/);
    const pg = await h!.callTool('pages', { pageId: 'x', ops: [] });
    expect(pg.text).toMatch(/unknown argument\(s\) pageId; .*\(put pageId on each op\)/);
  });

  it('reads reuse the replica: no refetch while the revision does not move', async () => {
    await setup();
    await h!.callTool('get_page_overview', {});
    await h!.callTool('get_html', { shapeId: fx.ids.card });
    await h!.callTool('find', { selector: { type: 'rect' } });
    await readEditable(fx.ids.card);
    const gets = h!.penpotClient.calls.filter((c) => c.method === 'getFile');
    expect(gets).toHaveLength(1);
    expect(h!.penpotClient.calls.filter((c) => c.method === 'getRevision').length).toBeGreaterThan(
      0,
    );
  }, 60_000);

  it('a copy a write leaves stale is read again right away, not by the next call', async () => {
    await setup();
    const gets = () => h!.penpotClient.calls.filter((c) => c.method === 'getFile').length;
    const write = (opacity: number) =>
      h!.callTool('edit', { ops: [{ op: 'set', ids: fx.ids.card, props: { opacity } }] });
    await write(0.5);
    const before = gets();
    await write(0.6);
    expect(gets()).toBe(before);
    const stale = vi.spyOn(ReplicaStore.prototype, 'isStale').mockReturnValueOnce(true);
    await write(0.7);
    stale.mockRestore();
    expect(gets()).toBe(before + 1);
    await h!.callTool('find', { selector: { type: 'rect' } });
    expect(gets()).toBe(before + 1);
  });

  it('a call checks the revision once; a write checks it again under its lock', async () => {
    await setup();
    const checks = () => h!.penpotClient.calls.filter((c) => c.method === 'getRevision').length;
    const during = async (tool: string, args: Record<string, unknown>) => {
      const before = checks();
      const res = await h!.callTool(tool, args);
      expect(res.isError, res.text).toBe(false);
      return checks() - before;
    };
    await h!.callTool('get_page_overview', {});
    // an outline that measures its parts: many builds, one check
    expect(await during('get_html', { maxChars: 1500 })).toBe(1);
    expect(await during('get_html', { shapeId: fx.ids.card })).toBe(1);
    expect(await during('find', { selector: { type: 'rect' } })).toBe(1);
    expect(
      await during('edit', { ops: [{ op: 'rename', ids: [fx.ids.card], name: 'Card A' }] }),
    ).toBe(2);
  }, 60_000);

  it('a change made between the plan and the lock is still seen by the write', async () => {
    await setup();
    await h!.callTool('get_html', { shapeId: fx.ids.card });
    const client = h!.penpotClient;
    const real = client.getRevision.bind(client);
    let n = 0;
    client.getRevision = async (fileId) => {
      // someone else writes after the call planned, before the check under the lock
      if (++n === 2)
        client.externalEdit(fx.file.id, [
          {
            type: 'mod-obj',
            pageId: fx.file.pageId,
            id: fx.ids.card,
            operations: [{ type: 'set', attr: 'name', val: 'Theirs' }],
          } as unknown as Change,
        ]);
      return real(fileId);
    };
    const res = await h!.callTool('edit', {
      ops: [{ op: 'rename', ids: [fx.ids.card], name: 'Ours' }],
    });
    expect(n).toBe(2);
    expect(res.isError, res.text).toBe(true);
    expect(res.text).toMatch(/changed by someone else/);
    expect(shape(fx.ids.card).name).toBe('Theirs');
  }, 60_000);

  it('get_html reuses a build only while nothing changed', async () => {
    await setup();
    const code = async () => (await h!.callTool('get_html', { shapeId: fx.ids.card })).text;
    await code(); // the first answer also carries the session's notes
    const before = await code();
    expect(await code()).toBe(before);
    await h!.callTool('edit', {
      ops: [{ op: 'set', ids: [fx.ids.card], props: { fills: [{ fillColor: '#123456' }] } }],
    });
    expect(updates()).toHaveLength(1);
    const ours = await code();
    expect(ours).toMatch(/#123456/i);
    h!.penpotClient.externalEdit(fx.file.id, [
      {
        type: 'mod-obj',
        pageId: fx.file.pageId,
        id: fx.ids.card,
        operations: [
          { type: 'set', attr: 'fills', val: [{ fillColor: '#654321', fillOpacity: 1 }] },
        ],
      } as unknown as Change,
    ]);
    expect(await code()).toMatch(/#654321/i);
  }, 60_000);

  it('get_html default output is the class-based code with comments', async () => {
    await setup();
    const res = await h!.callTool('get_html', { shapeId: fx.ids.card });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/recipe-card/);
    expect(res.text).toMatch(/## Design comments/);
    expect(res.text).not.toMatch(/data-id=/);
  });

  it('get_current_selection, list_assets and get_comments answer', async () => {
    await setup();
    const sel = await h!.callTool('get_current_selection');
    expect(JSON.parse(sel.text)).toMatchObject({ fileId: fx.file.id });
    const assets = await h!.callTool('list_assets');
    expect(assets.text).toMatch(/0 unique/);
    const comments = await h!.callTool('get_comments', {});
    expect(comments.isError, comments.text).toBe(false);
  });

  it("fileId without pageId never reads the viewer's page of another file", async () => {
    const other = makeFile();
    other.name = 'Other file';
    fx = recipeFile();
    h = await createTestServer({
      files: [fx.file, other],
      selection: { fileId: other.id, pageId: other.data.pages[0]! },
    });
    const p0 = fx.file.pageId;
    const overviewOf = async (args: Record<string, unknown>) => {
      const res = await h!.callTool('get_page_overview', { includeTree: false, ...args });
      expect(res.isError, res.text).toBe(false);
      return overviewHead(res.text);
    };

    // one page: that page, no note
    expect(await overviewOf({ fileId: fx.file.id })).toMatchObject({
      fileId: fx.file.id,
      pageId: p0,
    });
    for (const tool of ['get_html', 'get_comments', 'list_assets'] as const) {
      const res = await h!.callTool(tool, { fileId: fx.file.id });
      expect(res.isError, `${tool}: ${res.text}`).toBe(false);
    }

    // several pages: the first one (an empty page put before the card's),
    // and a note naming the others, in every read tool
    const created = await h!.callTool('pages', {
      fileId: fx.file.id,
      ops: [
        { op: 'create', name: 'Blank' },
        { op: 'move', pageId: '$0', index: 0 },
      ],
    });
    expect(created.isError, created.text).toBe(false);
    const blank = server().data.pages[0]!;
    expect(server().data.pages[1]).toBe(p0);
    const first = await overviewOf({ fileId: fx.file.id });
    expect(first.pageId).toBe(blank);
    expect(first.note).toBe(
      `no pageId: read the first page "Blank" of file "Recipe app" (the viewer shows another file). Other pages: "Page 1" ${p0}. Said once per file.`,
    );
    // told once per session and file: every read tool reads that page, quietly
    for (const [tool, extra] of [
      ['get_html', {}],
      ['get_html', { editable: true }],
      ['get_comments', {}],
      ['list_assets', {}],
    ] as const) {
      const res = await h!.callTool(tool, { fileId: fx.file.id, ...extra });
      expect(res.isError, `${tool}: ${res.text}`).toBe(false);
      expect(res.text, tool).not.toContain('note: no pageId');
      if (tool === 'get_html' && 'editable' in extra) expect(res.text).toContain(`page=${blank}`);
    }

    // a layer id: the page that holds it (not the first), whatever the viewer shows
    const onPage = (text: string) => /— page "([^"]+)"/.exec(text)?.[1];
    const card = await h!.callTool('get_comments', { fileId: fx.file.id, shapeId: fx.ids.card });
    expect(card.isError, card.text).toBe(false);
    expect(onPage(card.text)).toBe('Page 1');
    const shot = await h!.callTool('get_screenshot', { fileId: fx.file.id, shapeId: fx.ids.card });
    expect(shot.isError, shot.text).toBe(false);
    expect(shot.content.some((c) => c.type === 'image')).toBe(true);
    await h!.writeState({
      baseUrl: h!.penpot.url,
      selection: { fileId: fx.file.id, pageId: blank },
    } as never);
    for (const args of [{ fileId: fx.file.id, shapeId: fx.ids.card }, { shapeId: fx.ids.card }]) {
      const res = await h!.callTool('get_comments', args);
      expect(onPage(res.text), JSON.stringify(args)).toBe('Page 1');
    }

    // the viewer shows this file: its page, no note
    await h!.writeState({
      baseUrl: h!.penpot.url,
      selection: { fileId: fx.file.id, pageId: p0 },
    } as never);
    const viewer = await overviewOf({ fileId: fx.file.id });
    expect(viewer.pageId).toBe(p0);
    expect(viewer.note).toBeUndefined();
    const editable = await h!.callTool('get_html', { fileId: fx.file.id, editable: true });
    expect(editable.text).not.toContain('note:');

    // no viewer selection at all: fileId alone is enough
    await h!.writeState({ baseUrl: h!.penpot.url } as never);
    const none = await overviewOf({ fileId: fx.file.id });
    expect(none.pageId).toBe(blank);
    expect(none.note).toBeUndefined();

    // the note names at most 10 other pages
    await h!.callTool('pages', {
      fileId: fx.file.id,
      ops: Array.from({ length: 11 }, (_, i) => ({ op: 'create', name: `P${i}` })),
    });
    const many = await overviewOf({ fileId: fx.file.id });
    // other pages now: told again
    expect(many.note).toMatch(/viewer shows no file.*"P8" [0-9a-f-]{36} … \+2 more\. Said once/);
  }, 60_000);

  it('get_screenshot falls back to an APPROXIMATE preview when Penpot cannot render', async () => {
    await setup();
    const res = await h!.callTool('get_screenshot', { shapeId: fx.ids.card });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/APPROXIMATE/);
    expect(res.content.some((c) => c.type === 'image')).toBe(true);
  }, 60_000);

  it('get_screenshot format jpeg / webp: inline with its type, saved by outputPath extension', async () => {
    await setup();
    const jpeg = await h!.callTool('get_screenshot', { shapeId: fx.ids.card, format: 'jpeg' });
    expect(jpeg.isError, jpeg.text).toBe(false);
    const img = jpeg.content.find((c) => c.type === 'image') as { data: string; mimeType: string };
    expect(img.mimeType).toBe('image/jpeg');
    expect([...Buffer.from(img.data, 'base64').subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    const dir = await mkdtemp(join(tmpdir(), 'shot-'));
    try {
      const saved = await h!.callTool('get_screenshot', {
        shapeId: fx.ids.card,
        outputPath: join(dir, 'card.webp'),
      });
      expect(saved.isError, saved.text).toBe(false);
      expect(saved.text).toContain(' px webp, ');
      expect((await readFile(join(dir, 'card.webp'))).subarray(8, 12).toString()).toBe('WEBP');
      const wrong = await h!.callTool('get_screenshot', {
        shapeId: fx.ids.card,
        format: 'jpeg',
        outputPath: join(dir, 'card.png'),
      });
      expect(wrong.text).toContain('must end in .jpg or .jpeg');
      const unknown = await h!.callTool('get_screenshot', {
        shapeId: fx.ids.card,
        outputPath: join(dir, 'card.gif'),
      });
      expect(unknown.text).toContain('must end in .png or .jpg or .jpeg or .webp');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('file discovery', () => {
  const TEAM = '22222222-2222-4222-8222-222222222222';
  const DRAFTS = '33333333-3333-4333-8333-333333333333';
  const DESIGN = '44444444-4444-4444-8444-444444444444';
  const GONE = '55555555-5555-4555-8555-555555555555';

  async function withListing(opts: Parameters<typeof createTestServer>[0] = {}) {
    fx = recipeFile();
    fx.file.projectId = DESIGN as never;
    fx.file.name = 'Recipes';
    h = await createTestServer({ files: [fx.file], ...opts });
    h.penpotClient.teams = [{ id: TEAM, name: 'Kitchen' }];
    h.penpotClient.projects = [
      { id: DESIGN, name: 'Design', teamId: TEAM },
      { id: DRAFTS, name: 'Drafts', teamId: TEAM, isDefault: true },
    ];
    return h;
  }

  it('list_files: teams → projects (Drafts first) → files, selection marked', async () => {
    await withListing({ mode: 'read-only' });
    const res = await h!.callTool('list_files');
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toBe(
      [
        `team "Kitchen" ${TEAM}`,
        `  project "Drafts" ${DRAFTS} · drafts · 0 file(s)`,
        `  project "Design" ${DESIGN} · 1 file(s)`,
        `    "Recipes" ${fx.file.id} · 2026-11-20 10:30 · viewer selection`,
      ].join('\n'),
    );
    const one = await h!.callTool('list_files', { projectId: DESIGN });
    expect(one.text).toMatch(
      new RegExp(`^project "Design" ${DESIGN} · 1 file\\(s\\)\n {4}"Recipes"`),
    );
    const bad = await h!.callTool('list_files', { teamId: GONE });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/not one of the token's teams/);
  });

  it('a selection on a deleted file: warned, 404s point at list_files, create-file names Drafts', async () => {
    await withListing({ selection: { fileId: GONE, pageId: GONE, teamId: TEAM } });
    const sel = await h!.callTool('get_current_selection');
    expect(sel.isError).toBe(false);
    expect(sel.text).toMatch(new RegExp(`warning: file ${GONE} no longer exists .*list_files`));
    const html = await h!.callTool('get_html', { editable: true });
    expect(html.isError).toBe(true);
    expect(html.text).toMatch(
      new RegExp(`viewer selection points to file ${GONE}, which no longer exists.*list_files`),
    );
    // a fileId given wins, and a 404 still points at list_files
    const gone = await h!.callTool('get_html', { fileId: GONE, editable: true });
    expect(gone.text).toMatch(/HTTP 404 object-not-found.*list_files lists the files/);
    expect(gone.text).toMatch(
      /it may belong to another account or team, be deleted, or the id is wrong\. .*Connected as ".+" <.+@.+> on http:\S+\. To use another account call connect/,
    );
    expect(gone.text).not.toMatch(/not exist/);
    const created = await h!.callTool('pages', { ops: [{ op: 'create-file', name: 'New' }] });
    expect(created.isError).toBe(true);
    expect(created.text).toBe(
      `pages: create-file: file ${GONE} no longer exists, so its project is unknown. Pass projectId (the selected team's Drafts: "${DRAFTS}"); list_files lists the projects.`,
    );
  });

  it('get_current_selection says nothing more while the file exists', async () => {
    await withListing();
    const sel = await h!.callTool('get_current_selection');
    expect(sel.text).not.toMatch(/warning/);
  });
});

describe('tokens and permissions', () => {
  it('a token declared read-only cannot write', async () => {
    await setup({ env: { PENPOT_TOKEN_KIND: 'read-only' } });
    const res = await h!.callTool('edit', { ops: [{ op: 'hide', ids: fx.ids.dot }] });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/read-only/);
    expect(updates()).toHaveLength(0);
  });

  it('a Viewer profile is refused before anything is sent', async () => {
    await setup({ penpot: { canEdit: false } });
    const res = await h!.callTool('edit', { ops: [{ op: 'hide', ids: fx.ids.dot }] });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/cannot edit/);
    expect(updates()).toHaveLength(0);
  });
});

export type { ReplicaFile };

describe('the write diff outside layers', () => {
  it('lists plugin data and free ruler guides', async () => {
    await setup();
    const layer = await h!.callTool('edit', {
      ops: [{ op: 'set', ids: fx.ids.button, props: { pluginData: { 'my-plugin': { k: 'v' } } } }],
    });
    expect(layer.isError, layer.text).toBe(false);
    expect(layer.text).toMatch(/^~ .*\[pluginData\]/m);
    const page = await h!.callTool('pages', {
      ops: [
        { op: 'add-guide', axis: 'x', position: 10 },
        { op: 'set-plugin-data', pluginData: { 'my-plugin': { k: 'v' } } },
        { op: 'set-plugin-data', scope: 'file', pluginData: { 'my-plugin': { k: 'v' } } },
      ],
    });
    expect(page.isError, page.text).toBe(false);
    expect(page.text).toMatch(/^diff: no layers; 2 other change\(s\)$/m);
    expect(page.text).toMatch(/^~ page ".*" \[guide added, pluginData my-plugin\]$/m);
    expect(page.text).toMatch(/^~ file \[pluginData my-plugin\]$/m);
    // stored where Penpot plugins read it (getSharedPluginData)
    expect((server().data as unknown as Record<string, unknown>)['pluginData']).toEqual({
      'shared/my-plugin': { k: 'v' },
    });
  });
});
