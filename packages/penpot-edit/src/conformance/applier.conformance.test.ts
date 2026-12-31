/**
 * Conformance of the local applier (and of the inverses) against a real
 * Penpot backend. Skipped unless PENPOT_CONFORMANCE=1.
 *
 *   PENPOT_CONFORMANCE=1 npx vitest run src/conformance
 *
 * Creates a throwaway file in PENPOT_TEST_PROJECT_ID (default: the devenv test
 * team's Drafts), then for each step: reads the file, applies the step's
 * changes locally, sends them, reads the file again and compares the stored
 * objects with the local result attribute by attribute. Some steps also send
 * the computed inverse and check the file is back where it was. The file is
 * deleted at the end.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { isPenpot221File } from '../client/index.ts';
import { invertChanges } from '../inverse.ts';
import { frame, group, rect, ROOT_ID, uuid } from '../testing/fixtures.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import { compareReplicas } from './compare.ts';
import {
  createFile,
  deleteFile,
  readFile,
  readRawTransit,
  sendChanges,
  updateFile,
} from './raw-rpc.ts';

const enabled = process.env['PENPOT_CONFORMANCE'] === '1';
const ch = (c: unknown) => c as Change;

describe.skipIf(!enabled)('applier conformance (real backend)', () => {
  let fileId: Uuid;
  let features: string[];
  let pageId: Uuid;
  const ids: Record<string, Uuid> = {};

  beforeAll(async () => {
    const f = await createFile(`conformance-applier-${new Date().toISOString()}`);
    fileId = f.id;
    features = f.features;
    const file = await readFile(fileId, features);
    pageId = file.data.pages[0]!;
  }, 30_000);

  afterAll(async () => {
    if (fileId) await deleteFile(fileId);
  }, 30_000);

  /** Send `changes`, compare server vs local. Optionally undo and compare with the original. */
  async function step(build: (f: ReplicaFile) => Change[], opts: { undo?: boolean } = {}) {
    const before = await readFile(fileId, features);
    const changes = build(before);
    const local = structuredClone(before);
    applyChanges(local, changes);
    const inverse = invertChanges(before, changes);
    for (const res of await sendChanges(before, changes))
      expect(res.rejected, JSON.stringify(res.rejected)).toBeUndefined();
    const after = await readFile(fileId, features);
    expect(compareReplicas(local, after)).toEqual([]);
    if (opts.undo) {
      for (const r of await sendChanges(after, inverse))
        expect(r.rejected, JSON.stringify(r.rejected)).toBeUndefined();
      const undone = await readFile(fileId, features);
      expect(compareReplicas(before, undone)).toEqual([]);
      // and redo, so later steps build on it
      for (const r of await sendChanges(undone, changes)) expect(r.rejected).toBeUndefined();
      expect(compareReplicas(local, await readFile(fileId, features))).toEqual([]);
    }
    return { before, after };
  }

  it('add-obj: nested shapes, indexes, reg-objects', async () => {
    ids['board'] = uuid();
    ids['inner'] = uuid();
    ids['group'] = uuid();
    ids['r1'] = uuid();
    ids['r2'] = uuid();
    ids['r3'] = uuid();
    ids['top'] = uuid();
    ids['r4'] = uuid();
    await step(
      () => {
        const board = frame({
          id: ids['board'],
          name: 'Board',
          x: 0,
          y: 0,
          width: 400,
          height: 300,
        });
        const inner = frame({
          id: ids['inner'],
          name: 'Inner',
          parentId: ids['board'],
          frameId: ids['board'],
          x: 200,
          y: 20,
          width: 150,
          height: 150,
        });
        const g = group({
          id: ids['group'],
          name: 'Group',
          parentId: ids['board'],
          frameId: ids['board'],
          x: 0,
          y: 0,
          width: 1,
          height: 1,
        });
        const r1 = rect({
          id: ids['r1'],
          name: 'r1',
          parentId: ids['group'],
          frameId: ids['board'],
          x: 10,
          y: 10,
          width: 30,
          height: 30,
        });
        const r2 = rect({
          id: ids['r2'],
          name: 'r2',
          parentId: ids['group'],
          frameId: ids['board'],
          x: 60,
          y: 40,
          width: 20,
          height: 50,
        });
        const r3 = rect({
          id: ids['r3'],
          name: 'r3',
          parentId: ids['board'],
          frameId: ids['board'],
          x: 100,
          y: 200,
          width: 40,
          height: 40,
        });
        const r4 = rect({
          id: ids['r4'],
          name: 'r4',
          parentId: ids['inner'],
          frameId: ids['inner'],
          x: 210,
          y: 30,
          width: 20,
          height: 20,
        });
        const top = rect({ id: ids['top'], name: 'top', x: 500, y: 0 });
        return [
          ch({
            type: 'add-obj',
            pageId,
            id: board.id,
            obj: board,
            parentId: ROOT_ID,
            frameId: ROOT_ID,
          }),
          ch({ type: 'add-obj', pageId, id: g.id, obj: g, parentId: board.id, frameId: board.id }),
          ch({ type: 'add-obj', pageId, id: r1.id, obj: r1, parentId: g.id, frameId: board.id }),
          ch({
            type: 'add-obj',
            pageId,
            id: r2.id,
            obj: r2,
            parentId: g.id,
            frameId: board.id,
            index: 0,
          }),
          ch({
            type: 'add-obj',
            pageId,
            id: inner.id,
            obj: inner,
            parentId: board.id,
            frameId: board.id,
            index: 0,
          }),
          ch({
            type: 'add-obj',
            pageId,
            id: r3.id,
            obj: r3,
            parentId: board.id,
            frameId: board.id,
            index: 1,
          }),
          ch({
            type: 'add-obj',
            pageId,
            id: r4.id,
            obj: r4,
            parentId: inner.id,
            frameId: inner.id,
          }),
          ch({
            type: 'add-obj',
            pageId,
            id: top.id,
            obj: top,
            parentId: ROOT_ID,
            frameId: ROOT_ID,
            index: 0,
          }),
          ch({ type: 'reg-objects', pageId, shapes: [r1.id, r2.id] }),
        ];
      },
      { undo: true },
    );
  }, 60_000);

  it('mod-obj: set, set null, geometry + reg-objects', async () => {
    await step(
      () => [
        ch({
          type: 'mod-obj',
          pageId,
          id: ids['r1'],
          operations: [
            { type: 'set', attr: 'name', val: 'r1-renamed' },
            { type: 'set', attr: 'fills', val: [{ fillColor: '#ff0000', fillOpacity: 0.5 }] },
            { type: 'set', attr: 'opacity', val: 0.8 },
            { type: 'set', attr: 'r1', val: 6 },
            { type: 'set', attr: 'blocked', val: true },
            { type: 'set', attr: 'hidden', val: true },
          ],
        }),
        ch({
          type: 'mod-obj',
          pageId,
          id: ids['r1'],
          operations: [{ type: 'set', attr: 'hidden', val: null }],
        }),
        ch({
          type: 'mod-obj',
          pageId,
          id: ids['r2'],
          operations: [
            { type: 'set', attr: 'x', val: 120 },
            { type: 'set', attr: 'width', val: 25 },
          ],
        }),
        ch({ type: 'reg-objects', pageId, shapes: [ids['r2']] }),
      ],
      { undo: true },
    );
  }, 60_000);

  it('backend quirk: mod-obj cannot set record-typed attrs (selrect/points) over the JSON API', async () => {
    const before = await readFile(fileId, features);
    await expect(
      updateFile(before, [
        ch({
          type: 'mod-obj',
          pageId,
          id: ids['r2'],
          operations: [
            {
              type: 'set',
              attr: 'selrect',
              val: { x: 1, y: 1, width: 2, height: 2, x1: 1, y1: 1, x2: 3, y2: 3 },
            },
          ],
        }),
      ]),
    ).rejects.toThrow(/invalid shape/);
  }, 60_000);

  it('mov-objects: same-parent index quirk, between parents, afterShape, frameId recomputation', async () => {
    await step(
      () => [
        // board.shapes = [inner, r3, group]; moving inner to index 2 lands it at 1
        ch({
          type: 'mov-objects',
          pageId,
          parentId: ids['board'],
          shapes: [ids['inner']],
          index: 2,
        }),
        // without index, a shape already in the parent keeps its position
        ch({ type: 'mov-objects', pageId, parentId: ids['board'], shapes: [ids['r3']] }),
        // into another frame: frameId of the subtree follows
        ch({
          type: 'mov-objects',
          pageId,
          parentId: ids['inner'],
          shapes: [ids['group']],
          index: 0,
        }),
        ch({
          type: 'mov-objects',
          pageId,
          parentId: ids['inner'],
          shapes: [ids['top']],
          afterShape: ids['group'],
        }),
        // a board moved into the root keeps its children's frameId
        ch({ type: 'mov-objects', pageId, parentId: ROOT_ID, shapes: [ids['inner']] }),
      ],
      { undo: true },
    );
  }, 60_000);

  it('mov-objects into itself is a no-op on the backend too', async () => {
    await step(() => [
      ch({
        type: 'mov-objects',
        pageId,
        parentId: ids['group'],
        shapes: [ids['inner']],
      }),
    ]);
  }, 60_000);

  it('reorder-children', async () => {
    await step(
      (f) => {
        const inner = (f.data.pagesIndex[pageId]!.objects as Record<string, { shapes: Uuid[] }>)[
          ids['inner']!
        ]!;
        return [
          ch({
            type: 'reorder-children',
            pageId,
            parentId: ids['inner'],
            shapes: [...inner.shapes].reverse(),
          }),
        ];
      },
      { undo: true },
    );
  }, 60_000);

  it('del-obj removes the subtree', async () => {
    await step(() => [ch({ type: 'del-obj', pageId, id: ids['group'] })], { undo: true });
  }, 60_000);

  it('pages: add, mod, mov, del', async () => {
    ids['page2'] = uuid();
    ids['page3'] = uuid();
    await step(
      () => [
        ch({ type: 'add-page', id: ids['page2'], name: 'Second' }),
        ch({ type: 'add-page', id: ids['page3'], name: 'Third' }),
        ch({ type: 'mod-page', id: ids['page2'], name: 'Second (renamed)', background: '#123456' }),
        ch({ type: 'mov-page', id: ids['page3'], index: 0 }),
        ch({ type: 'mov-page', id: pageId, index: 3 }),
        ch({ type: 'mod-page', id: ids['page2'], background: null }),
      ],
      { undo: true },
    );
    await step(() => [ch({ type: 'del-page', id: ids['page3'] })]);
  }, 60_000);

  // Penpot ≥ 2.20 validates every shape of a page sent whole and rejects it over
  // JSON; 2.19.x accepts it. Either outcome is fine: the engine sends Transit.
  it('backend quirk: add-page with a whole page (undo of del-page) over JSON is version-dependent', async () => {
    const before = await readFile(fileId, features);
    const page = structuredClone(before.data.pagesIndex[pageId]!) as unknown as Record<
      string,
      unknown
    >;
    page['id'] = uuid();
    const outcome = await updateFile(before, [ch({ type: 'add-page', page })]).then(
      () => 'accepted' as const,
      (e: unknown) => e,
    );
    if (outcome !== 'accepted') expect(String(outcome)).toMatch(/invalid shape/);
  }, 60_000);

  it('backend quirk: mov-objects / reorder-children over JSON move nothing (refused from 2.21 on)', async () => {
    const before = await readFile(fileId, features);
    const board = (before.data.pagesIndex[pageId]!.objects as Record<string, { shapes: Uuid[] }>)[
      ids['board']!
    ]!;
    const v221 = isPenpot221File(before);
    for (const [change, refused] of [
      [{ type: 'reorder-children', parentId: ids['board'], shapes: [...board.shapes].reverse() }],
      [{ type: 'mov-objects', parentId: ROOT_ID, shapes: [board.shapes[0]] }, v221],
    ] as Array<[Record<string, unknown>, boolean?]>) {
      const now = await readFile(fileId, features);
      const save = updateFile(now, [ch({ ...change, pageId })]);
      if (refused) await expect(save).rejects.toThrow(/invalid-move/);
      else expect((await save).rejected).toBeUndefined();
    }
    const after = await readFile(fileId, features);
    expect(
      (after.data.pagesIndex[pageId]!.objects as Record<string, { shapes: Uuid[] }>)[ids['board']!]!
        .shapes,
    ).toEqual(board.shapes);
  }, 60_000);

  it('library colors and typographies', async () => {
    ids['color'] = uuid();
    ids['color2'] = uuid();
    ids['typo'] = uuid();
    const typo = {
      id: ids['typo'],
      name: 'Heading',
      path: 'Brand',
      fontId: 'sourcesanspro',
      fontFamily: 'sourcesanspro',
      fontVariantId: 'bold',
      fontSize: '24',
      fontWeight: '700',
      fontStyle: 'normal',
      lineHeight: '1.2',
      letterSpacing: '0',
      textTransform: 'none',
    };
    await step(
      () => [
        ch({
          type: 'add-color',
          color: { id: ids['color'], name: 'Primary', path: 'Brand', color: '#ff0000', opacity: 1 },
        }),
        ch({
          type: 'add-color',
          color: { id: ids['color2'], name: 'Secondary', color: '#00ff00', opacity: 1 },
        }),
        ch({
          type: 'mod-color',
          color: { id: ids['color'], name: 'Primary', color: '#ee1111', opacity: 0.9 },
        }),
        ch({ type: 'del-color', id: ids['color2'] }),
        ch({ type: 'add-typography', typography: typo }),
        ch({ type: 'mod-typography', typography: { ...typo, fontSize: '32', name: 'Heading XL' } }),
      ],
      { undo: true },
    );
  }, 60_000);

  it('tokens: sets, tokens, themes, status (granular, ids kept)', async () => {
    ids['setLight'] = uuid();
    ids['setDark'] = uuid();
    ids['setCore'] = uuid();
    ids['tok1'] = uuid();
    ids['tok2'] = uuid();
    ids['theme'] = uuid();
    ids['theme2'] = uuid();
    await step(() => [
      ch({
        type: 'set-token-set',
        id: ids['setLight'],
        attrs: { id: ids['setLight'], name: 'Brand/Light' },
      }),
      ch({
        type: 'set-token-set',
        id: ids['setCore'],
        attrs: { id: ids['setCore'], name: 'Core' },
      }),
      ch({
        type: 'set-token-set',
        id: ids['setDark'],
        attrs: { id: ids['setDark'], name: 'Brand/Dark' },
      }),
      ch({
        type: 'set-token',
        setId: ids['setCore'],
        tokenId: ids['tok1'],
        attrs: { id: ids['tok1'], name: 'color.primary', type: 'color', value: '#ff0000' },
      }),
      ch({
        type: 'set-token',
        setId: ids['setCore'],
        tokenId: ids['tok2'],
        attrs: {
          id: ids['tok2'],
          name: 'space.m',
          type: 'spacing',
          value: '8',
          description: 'medium',
        },
      }),
      ch({
        type: 'set-token-theme',
        id: ids['theme'],
        attrs: { id: ids['theme'], name: 'Light', group: 'Mode', sets: ['Brand/Light', 'Core'] },
      }),
      ch({
        type: 'set-token-theme',
        id: ids['theme2'],
        attrs: { id: ids['theme2'], name: 'Dark', group: 'Mode', sets: ['Brand/Dark', 'Core'] },
      }),
      ch({
        type: 'set-tokens-status',
        themeIds: [ids['theme']],
        setIds: [ids['setLight'], ids['setCore']],
      }),
    ]);
    await step(
      (f) => {
        const core = f.tokens!.sets.find((s) => s.id === ids['setCore'])!;
        return [
          // the backend requires full token attrs (id, name, type, value) even for an update
          ch({
            type: 'set-token',
            setId: ids['setCore'],
            tokenId: ids['tok1'],
            attrs: { id: ids['tok1'], name: 'color.brand', type: 'color', value: '#00ff00' },
          }),
          // rename an (empty) set: themes follow
          ch({
            type: 'set-token-set',
            id: ids['setLight'],
            attrs: { id: ids['setLight'], name: 'Brand/Day' },
          }),
          // change a non-empty set's description: set-token-set empties it, set-token puts the tokens back
          ch({
            type: 'set-token-set',
            id: ids['setCore'],
            attrs: { id: ids['setCore'], name: 'Core', description: 'core set' },
          }),
          ...core.tokens.map((t) =>
            ch({
              type: 'set-token',
              setId: ids['setCore'],
              tokenId: t.id,
              attrs: t.id === ids['tok1'] ? { ...t, name: 'color.brand', value: '#00ff00' } : t,
            }),
          ),
          ch({
            type: 'set-token-theme',
            id: ids['theme'],
            attrs: { id: ids['theme'], name: 'Day', group: 'Mode', sets: ['Brand/Day', 'Core'] },
          }),
          ch({ type: 'set-token', setId: ids['setCore'], tokenId: ids['tok2'], attrs: null }),
          // rename a set keeping its tokens and position
          ch({
            type: 'move-token-set',
            fromPath: ['Brand', 'Dark'],
            toPath: ['Brand', 'Night'],
            beforePath: null,
            beforeGroup: null,
          }),
          ch({
            type: 'move-token-set',
            fromPath: ['Brand', 'Night'],
            toPath: ['Brand', 'Night'],
            beforePath: ['Brand', 'Day'],
            beforeGroup: false,
          }),
        ];
      },
      { undo: true },
    );
    await step(() => [ch({ type: 'set-token-set', id: ids['setDark'], attrs: null })], {
      undo: true,
    });
  }, 90_000);

  it('quirk: set-token-set on an existing set without tokens empties it', async () => {
    await step(() => [
      ch({
        type: 'set-token-set',
        id: ids['setCore'],
        attrs: { id: ids['setCore'], name: 'Core' },
      }),
    ]);
    const f = await readFile(fileId, features);
    expect(f.tokens!.sets.find((s) => s.id === ids['setCore'])!.tokens).toEqual([]);
  }, 60_000);

  it('components and touched groups on a copy', async () => {
    ids['comp'] = uuid();
    ids['main'] = uuid();
    ids['mainKid'] = uuid();
    ids['copy'] = uuid();
    ids['copyKid'] = uuid();
    await step(() => {
      // non-variant main instances must be named `path / name`
      const main = frame({
        id: ids['main'],
        name: 'UI / Button',
        x: 0,
        y: 400,
        width: 120,
        height: 40,
        componentId: ids['comp'],
        componentFile: fileId,
        componentRoot: true,
        mainInstance: true,
      });
      const mainKid = rect({
        id: ids['mainKid'],
        name: 'Bg',
        parentId: ids['main'],
        frameId: ids['main'],
        x: 0,
        y: 400,
        width: 120,
        height: 40,
      });
      const copy = frame({
        id: ids['copy'],
        name: 'Button',
        x: 200,
        y: 400,
        width: 120,
        height: 40,
        componentId: ids['comp'],
        componentFile: fileId,
        componentRoot: true,
        shapeRef: ids['main'],
      });
      const copyKid = rect({
        id: ids['copyKid'],
        name: 'Bg',
        parentId: ids['copy'],
        frameId: ids['copy'],
        x: 200,
        y: 400,
        width: 120,
        height: 40,
        shapeRef: ids['mainKid'],
      });
      return [
        ch({
          type: 'add-obj',
          pageId,
          id: main.id,
          obj: main,
          parentId: ROOT_ID,
          frameId: ROOT_ID,
        }),
        ch({
          type: 'add-obj',
          pageId,
          id: mainKid.id,
          obj: mainKid,
          parentId: main.id,
          frameId: main.id,
        }),
        ch({
          type: 'add-component',
          id: ids['comp'],
          name: 'Button',
          path: 'UI',
          mainInstanceId: main.id,
          mainInstancePage: pageId,
        }),
        ch({
          type: 'add-obj',
          pageId,
          id: copy.id,
          obj: copy,
          parentId: ROOT_ID,
          frameId: ROOT_ID,
        }),
        ch({
          type: 'add-obj',
          pageId,
          id: copyKid.id,
          obj: copyKid,
          parentId: copy.id,
          frameId: copy.id,
        }),
      ];
    });
    await step(
      () => [
        ch({
          type: 'mod-obj',
          pageId,
          id: ids['copyKid'],
          operations: [
            { type: 'set', attr: 'fills', val: [{ fillColor: '#0000ff', fillOpacity: 1 }] },
            { type: 'set', attr: 'r1', val: 8 },
            { type: 'set', attr: 'x', val: 200.4 },
            { type: 'set', attr: 'opacity', val: 0.5, ignoreTouched: true },
            { type: 'set', attr: 'appliedTokens', val: { r2: 'radius.m', p1: 'space.m' } },
          ],
        }),
        ch({
          type: 'mod-obj',
          pageId,
          id: ids['copy'],
          operations: [{ type: 'set', attr: 'name', val: 'Button copy' }],
        }),
        ch({
          type: 'mod-obj',
          pageId,
          id: ids['mainKid'],
          operations: [{ type: 'set', attr: 'name', val: 'Background' }],
        }),
      ],
      { undo: true },
    );
    await step(
      () => [
        ch({
          type: 'mod-obj',
          pageId,
          id: ids['copyKid'],
          operations: [
            { type: 'set-touched', touched: ['stroke-group'] },
            { type: 'set-remote-synced', remoteSynced: true },
          ],
        }),
      ],
      { undo: true },
    );
    await step(
      () => [
        ch({
          type: 'mod-obj',
          pageId,
          id: ids['copyKid'],
          operations: [
            { type: 'set', attr: 'appliedTokens', val: { width: 'size.l', strokeColor: 'c.line' } },
            { type: 'set', attr: 'hidden', val: true },
            { type: 'set', attr: 'height', val: 40.5 },
            { type: 'set', attr: 'y', val: 400.5, ignoreGeometry: true },
          ],
        }),
      ],
      { undo: true },
    );
    await step(
      () => [
        ch({ type: 'mod-component', id: ids['comp'], name: 'Primary', path: 'UI / Buttons' }),
        ch({
          type: 'mod-obj',
          pageId,
          id: ids['main'],
          operations: [{ type: 'set', attr: 'name', val: 'UI / Buttons / Primary' }],
        }),
      ],
      { undo: true },
    );
  }, 120_000);

  it('text copies: content diffs give content-group + text-content-* groups', async () => {
    const content = (text: string, fontSize = '14') => ({
      type: 'root',
      children: [
        {
          type: 'paragraph-set',
          children: [
            {
              type: 'paragraph',
              children: [
                {
                  text,
                  fontId: 'sourcesanspro',
                  fontFamily: 'sourcesanspro',
                  fontVariantId: 'regular',
                  fontSize,
                  fontWeight: '400',
                  fontStyle: 'normal',
                  fills: [{ fillColor: '#000000', fillOpacity: 1 }],
                },
              ],
            },
          ],
        },
      ],
    });
    ids['mainText'] = uuid();
    ids['copyText'] = uuid();
    await step(() => {
      const mainText = {
        ...rect({
          id: ids['mainText'],
          name: 'Label',
          parentId: ids['main'],
          frameId: ids['main'],
          x: 10,
          y: 410,
          width: 60,
          height: 20,
        }),
        type: 'text',
        growType: 'fixed',
        content: content('Click'),
      };
      const copyText = {
        ...rect({
          id: ids['copyText'],
          name: 'Label',
          parentId: ids['copy'],
          frameId: ids['copy'],
          x: 210,
          y: 410,
          width: 60,
          height: 20,
          shapeRef: ids['mainText'],
        }),
        type: 'text',
        growType: 'fixed',
        content: content('Click'),
      };
      for (const t of [mainText, copyText] as Record<string, unknown>[])
        for (const k of ['r1', 'r2', 'r3', 'r4', 'proportion', 'proportionLock']) delete t[k];
      return [
        ch({
          type: 'add-obj',
          pageId,
          id: mainText.id,
          obj: mainText,
          parentId: ids['main'],
          frameId: ids['main'],
        }),
        ch({
          type: 'add-obj',
          pageId,
          id: copyText.id,
          obj: copyText,
          parentId: ids['copy'],
          frameId: ids['copy'],
        }),
      ];
    });
    await step(
      () => [
        ch({
          type: 'mod-obj',
          pageId,
          id: ids['copyText'],
          operations: [{ type: 'set', attr: 'content', val: content('Buy now') }],
        }),
      ],
      { undo: true },
    );
    await step(
      () => [
        ch({
          type: 'mod-obj',
          pageId,
          id: ids['copyText'],
          operations: [{ type: 'set', attr: 'content', val: content('Click', '20') }],
        }),
      ],
      { undo: true },
    );
    // Keyword-valued attrs (grow-type, blend-mode, constraints, layout enums,
    // stroke styles…) cannot be set with mod-obj over JSON: `val` is not
    // decoded, so the string fails the shape schema. Needs Transit.
    const before = await readFile(fileId, features);
    await expect(
      updateFile(before, [
        ch({
          type: 'mod-obj',
          pageId,
          id: ids['copyText'],
          operations: [{ type: 'set', attr: 'growType', val: 'auto-width' }],
        }),
      ]),
    ).rejects.toThrow(/grow-type|invalid shape/);
  }, 120_000);

  // last: Penpot ≥ 2.21 refuses new layers in the copies of a deleted component
  it('del-component', async () => {
    await step(() => [ch({ type: 'del-component', id: ids['comp'] })], { undo: true });
  }, 60_000);

  it('camelCase attrs land on the real (kebab) attribute, not a bogus one', async () => {
    const raw = await readRawTransit(fileId, features);
    expect(raw).toContain('~:applied-tokens');
    expect(raw).not.toContain('~:appliedTokens');
    expect(raw).not.toContain('~:growType');
  }, 30_000);
});
