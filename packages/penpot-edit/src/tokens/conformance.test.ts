/**
 * Tokens + library against a real Penpot. Skipped unless PENPOT_CONFORMANCE=1.
 *
 *   PENPOT_CONFORMANCE=1 npx vitest run src/tokens/conformance.test.ts
 *
 * PENPOT_BASE_URL (default http://localhost:3450), PENPOT_TOKEN or the
 * `token` of ~/.config/penpot-tools/state.json, PENPOT_TEST_PROJECT_ID
 * (default: the devenv test team's Drafts). Creates one throwaway file and
 * deletes it at the end.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conformanceEnv } from '../testing/conformance-env.ts';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { getTokensStatus } from '../apply/tokens.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { ROOT_ID } from '../apply/util.ts';
import { PenpotClient, type CreatedFile } from '../client/index.ts';
import { executeUndo, executeWrite } from '../execute.ts';
import { Journal } from '../journal.ts';
import { ReplicaStore } from '../replica.ts';
import { frame, rect, uuid } from '../testing/index.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';
import { planLibrary } from '../library/index.ts';
import { planApplyToken } from './apply.ts';
import { planTokens } from './ops.ts';
import { resolveTokens } from './resolve.ts';
import { measureTextChanges } from './text-layout.ts';
import { textShape } from './testing.ts';

const CONF = conformanceEnv();
const enabled = CONF.enabled;
const BASE = CONF.baseUrl;
const PROJECT = CONF.projectId as Uuid;

function readToken(): string {
  return CONF.token();
}

type Rec = Record<string, any>;

describe.skipIf(!enabled)('tokens + library conformance (real Penpot)', () => {
  let client: PenpotClient;
  let store: ReplicaStore;
  let created: CreatedFile;
  let pageId: Uuid;
  const board = frame({ name: 'Board', x: 0, y: 0, width: 400, height: 300 });
  const card = rect({
    name: 'Card',
    x: 20,
    y: 20,
    width: 120,
    height: 80,
    parentId: board.id,
    frameId: board.id,
  });
  const title = textShape({
    name: 'Title',
    x: 20,
    y: 140,
    width: 120,
    height: 20,
    parentId: board.id,
    frameId: board.id,
    text: 'Tokens',
  });

  const read = () => store.refetch(created.id);
  const objects = (f: ReplicaFile) =>
    f.data.pagesIndex[pageId]!.objects as unknown as Record<string, Rec>;
  async function write(plan: WritePlan, label: string) {
    const res = await executeWrite({
      client,
      store,
      fileId: created.id,
      plan,
      journal: null,
      lock: false,
      label,
    });
    expect(res.status, `${label}: ${JSON.stringify(res.warnings ?? res.rejected ?? '')}`).toBe(
      'written',
    );
    return res;
  }

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: BASE, token: readToken() });
    store = new ReplicaStore(client);
    created = await client.createFile(PROJECT, `pt-tokens-conformance-${Date.now()}`);
    const f = await read();
    pageId = f.data.pages[0] as Uuid;
    const add = (s: Rec): Change =>
      ({
        type: 'add-obj',
        id: s['id'],
        pageId,
        frameId: s['frameId'],
        parentId: s['parentId'],
        obj: s,
      }) as unknown as Change;
    await write(
      {
        changes: [add(board), add(card), add(title)],
        inverse: [],
        preconditions: [],
        diff: [],
        warnings: [],
        rootIds: [],
      },
      'shapes',
    );
  });

  afterAll(async () => {
    if (created) await client.deleteFile(created.id);
  });

  it('builds a library with sets and themes from scratch (granular changes)', async () => {
    const plan = planTokens(await read(), [
      {
        op: 'create-set',
        name: 'core',
        tokens: [
          { name: 'space.base', type: 'spacing', value: '4' },
          { name: 'radius.md', type: 'border-radius', value: '{space.base} * 2' },
          { name: 'font.size.lg', type: 'font-size', value: '20' },
        ],
      },
      {
        op: 'create-set',
        name: 'mode/light',
        tokens: [
          { name: 'color.bg', type: 'color', value: '#ffffff' },
          { name: 'color.fg', type: 'color', value: '{color.bg}' },
        ],
      },
      {
        op: 'create-set',
        name: 'mode/dark',
        tokens: [{ name: 'color.bg', type: 'color', value: '#101010' }],
      },
      { op: 'create-theme', group: 'mode', name: 'Light', sets: ['core', 'mode/light'] },
      { op: 'create-theme', group: 'mode', name: 'Dark', sets: ['core', 'mode/dark'] },
      { op: 'activate-theme', theme: 'mode/Light' },
    ]);
    expect(plan.changes.some((c) => (c.type as string) === 'set-tokens-lib')).toBe(false);
    await write(plan, 'library');
    const f = await read();
    expect(f.tokens!.sets.map((s) => s.name)).toEqual(['core', 'mode/light', 'mode/dark']);
    expect(f.tokens!.themes.filter((t) => t.group === 'mode').map((t) => t.name)).toEqual([
      'Light',
      'Dark',
    ]);
    const light = f.tokens!.themes.find((t) => t.name === 'Light')!;
    expect(getTokensStatus(f)!.activeThemeIds).toEqual([light.id]);
    expect(resolveTokens(f).get('color.fg')!.resolved).toBe('#ffffff');
    expect(resolveTokens(f).get('radius.md')!.resolved).toBe(8);
  });

  it('creating a new set keeps the other sets, themes and status (old bug)', async () => {
    const before = await read();
    await write(
      planTokens(before, {
        op: 'create-set',
        name: 'brand',
        tokens: [{ name: 'color.brand', type: 'color', value: '#ff6600' }],
      }),
      'new set',
    );
    const f = await read();
    expect(f.tokens!.sets.map((s) => s.name)).toEqual(['core', 'mode/light', 'mode/dark', 'brand']);
    expect(f.tokens!.sets.slice(0, 3)).toEqual(before.tokens!.sets);
    expect(f.tokens!.themes).toEqual(before.tokens!.themes);
    expect(getTokensStatus(f)).toEqual(getTokensStatus(before));
  });

  it('applies two tokens to one shape: both kept, resolved values written', async () => {
    const plan = planApplyToken(await read(), [
      { pageId, shapeIds: [card.id], token: 'color.bg' },
      { pageId, shapeIds: [card.id], token: 'radius.md' },
      { pageId, shapeIds: [title.id], token: 'font.size.lg' },
    ]);
    await write(plan, 'apply');
    const s = objects(await read())[card.id]!;
    expect(s['appliedTokens']).toEqual({
      fill: 'color.bg',
      r1: 'radius.md',
      r2: 'radius.md',
      r3: 'radius.md',
      r4: 'radius.md',
    });
    expect(s['fills'][0]).toMatchObject({ fillColor: '#ffffff', fillOpacity: 1 });
    expect([s['r1'], s['r2'], s['r3'], s['r4']]).toEqual([8, 8, 8, 8]);
    const t = objects(await read())[title.id]!;
    expect(t['appliedTokens']).toEqual({ fontSize: 'font.size.lg' });
    expect(t['content'].children[0].children[0].children[0]['fontSize']).toBe('20');
  });

  it('every appliable type round-trips through the backend', async () => {
    await write(
      planTokens(await read(), [
        {
          op: 'create-token',
          set: 'core',
          name: 'size.w',
          type: 'sizing',
          value: '{space.base} * 40',
        },
        { op: 'create-token', set: 'core', name: 'op.soft', type: 'opacity', value: '80%' },
        { op: 'create-token', set: 'core', name: 'rot.tilt', type: 'rotation', value: '15' },
        { op: 'create-token', set: 'core', name: 'stroke.md', type: 'stroke-width', value: '2' },
        {
          op: 'create-token',
          set: 'core',
          name: 'shadow.md',
          type: 'shadow',
          value: [{ offsetX: '0', offsetY: '4', blur: '8', spread: '0', color: 'rgba(0,0,0,0.2)' }],
        },
        {
          op: 'create-token',
          set: 'core',
          name: 'type.body',
          type: 'typography',
          value: {
            fontFamily: ['Inter'],
            fontSize: '16',
            fontWeight: '600',
            lineHeight: '150%',
            letterSpacing: '0.5',
            textCase: 'uppercase',
            textDecoration: 'underline',
          },
        },
        { op: 'create-token', set: 'core', name: 'pad.md', type: 'spacing', value: '12' },
      ]),
      'more tokens',
    );
    const f0 = await read();
    const extra = frame({
      name: 'Stack',
      x: 200,
      y: 20,
      width: 100,
      height: 100,
      parentId: board.id,
      frameId: board.id,
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutGap: { rowGap: 0, columnGap: 0 },
      layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    });
    await write(
      {
        changes: [
          {
            type: 'add-obj',
            id: extra.id,
            pageId,
            frameId: board.id,
            parentId: board.id,
            obj: extra,
          } as unknown as Change,
        ],
        inverse: [],
        preconditions: [],
        diff: [],
        warnings: [],
        rootIds: [],
      },
      'stack',
    );
    const plan = planApplyToken(await read(), [
      { pageId, shapeIds: [extra.id], token: 'size.w', attributes: ['width', 'height'] },
      { pageId, shapeIds: [extra.id], token: 'op.soft' },
      { pageId, shapeIds: [extra.id], token: 'stroke.md' },
      { pageId, shapeIds: [extra.id], token: 'shadow.md' },
      { pageId, shapeIds: [extra.id], token: 'pad.md', attributes: ['padding', 'gap'] },
      { pageId, shapeIds: [extra.id], token: 'rot.tilt' },
    ]);
    void f0;
    await write(plan, 'many types');
    const s = objects(await read())[extra.id]!;
    expect(s['width']).toBeCloseTo(160);
    expect(s['opacity']).toBe(0.8);
    expect(s['rotation']).toBe(15);
    expect(s['strokes'][0]).toMatchObject({
      strokeWidth: 2,
      strokeWidthTop: 2,
      strokeWidthLeft: 2,
    });
    expect(s['shadow'][0]).toMatchObject({
      style: 'drop-shadow',
      offsetY: 4,
      blur: 8,
      color: { color: '#000000', opacity: 0.2 },
    });
    expect(s['layoutPadding']).toEqual({ p1: 12, p2: 12, p3: 12, p4: 12 });
    expect(s['layoutGap']).toEqual({ rowGap: 12, columnGap: 12 });
    expect(Object.keys(s['appliedTokens']).sort()).toEqual(
      [
        'columnGap',
        'height',
        'opacity',
        'p1',
        'p2',
        'p3',
        'p4',
        'rotation',
        'rowGap',
        'shadow',
        'strokeWidthBottom',
        'strokeWidthLeft',
        'strokeWidthRight',
        'strokeWidthTop',
        'width',
      ].sort(),
    );
    // typography composite on a fresh text
    const t2 = textShape({
      name: 'Body',
      x: 20,
      y: 200,
      width: 120,
      height: 20,
      parentId: board.id,
      frameId: board.id,
      text: 'Body',
    });
    await write(
      {
        changes: [
          {
            type: 'add-obj',
            id: t2.id,
            pageId,
            frameId: board.id,
            parentId: board.id,
            obj: t2,
          } as unknown as Change,
        ],
        inverse: [],
        preconditions: [],
        diff: [],
        warnings: [],
        rootIds: [],
      },
      'body',
    );
    await write(
      planApplyToken(await read(), { pageId, shapeIds: [t2.id], token: 'type.body' }),
      'typography token',
    );
    const tb = objects(await read())[t2.id]!;
    expect(tb['appliedTokens']).toEqual({ typography: 'type.body' });
    expect(tb['content'].children[0].children[0].children[0]).toMatchObject({
      fontId: 'gfont-inter',
      fontVariantId: '600',
      fontSize: '16',
      lineHeight: '1.5',
      letterSpacing: '0.5',
      textTransform: 'uppercase',
      textDecoration: 'underline',
    });
  });

  it('renames a token and remaps its applications and references', async () => {
    await write(
      planTokens(await read(), {
        op: 'rename-token',
        set: 'mode/light',
        name: 'color.bg',
        newName: 'color.surface',
      }),
      'rename',
    );
    const f = await read();
    const light = f.tokens!.sets.find((s) => s.name === 'mode/light')!;
    expect(light.tokens.map((t) => t.name).sort()).toEqual(['color.fg', 'color.surface']);
    expect(light.tokens.find((t) => t.name === 'color.fg')!.value).toBe('{color.surface}');
    expect(objects(f)[card.id]!['appliedTokens']['fill']).toBe('color.surface');
  });

  it('activates a theme (tokensStatus) and propagates the new values', async () => {
    // dark has no color.surface: make the theme meaningful first
    await write(
      planTokens(await read(), {
        op: 'create-token',
        set: 'mode/dark',
        name: 'color.surface',
        type: 'color',
        value: '#101010',
      }),
      'dark token',
    );
    await write(planTokens(await read(), { op: 'activate-theme', theme: 'mode/Dark' }), 'activate');
    const f = await read();
    const dark = f.tokens!.themes.find((t) => t.name === 'Dark')!;
    const ids = (n: string) => f.tokens!.sets.find((s) => s.name === n)!.id;
    expect(getTokensStatus(f)!.activeThemeIds).toEqual([dark.id]);
    expect([...getTokensStatus(f)!.activeSetIds].sort()).toEqual(
      [ids('core'), ids('mode/dark')].sort(),
    );
    expect(objects(f)[card.id]!['fills'][0].fillColor).toBe('#101010');
  });

  it('sends the inverse of a token plan back (undo is accepted by the backend)', async () => {
    const before = await read();
    const plan = planTokens(before, [
      { op: 'update-token', set: 'core', name: 'space.base', value: '6' },
      { op: 'create-theme', name: 'Temp', sets: ['brand'] },
    ]);
    await write(plan, 'edit');
    expect(objects(await read())[card.id]!['r1']).toBe(12);
    await write(
      { ...plan, changes: plan.inverse, inverse: plan.changes, preconditions: [] },
      'undo',
    );
    const f = await read();
    expect(f.tokens!.sets).toEqual(before.tokens!.sets);
    expect(f.tokens!.themes.map((t) => t.name)).toEqual(before.tokens!.themes.map((t) => t.name));
    expect(objects(f)[card.id]!['r1']).toBe(8);
  });

  it('library colour + typography applied to a text', async () => {
    const f0 = await read();
    const add = planLibrary(f0, [
      { op: 'add-color', name: 'Accent', path: 'Brand', color: '#3366ff' },
      {
        op: 'add-typography',
        name: 'Heading',
        fontFamily: 'Inter',
        fontWeight: 700,
        fontSize: 28,
        lineHeight: 1.2,
      },
    ]);
    await write(add, 'library assets');
    const f1 = await read();
    const color = Object.values(f1.data.colors!).find((c) => c.name === 'Accent')!;
    const typo = Object.values(f1.data.typographies!).find((t) => t.name === 'Heading')!;
    expect(color).toMatchObject({ path: 'Brand', color: '#3366ff', opacity: 1 });
    expect(typo).toMatchObject({ fontId: 'gfont-inter', fontVariantId: '700', fontSize: '28' });

    let plan = planLibrary(f1, [
      { op: 'apply-typography', typography: 'Heading', pageId, shapeIds: [title.id] },
      { op: 'apply-color', color: 'Brand / Accent', pageId, shapeIds: [title.id] },
    ]);
    try {
      plan = await measureTextChanges(f1, plan, { baseUrl: BASE, token: readToken() });
    } catch (e) {
      console.warn(
        `text measurement unavailable (${String(e)}); position data left for Penpot to rebuild`,
      );
    }
    await write(plan, 'apply assets');
    const t = objects(await read())[title.id]!;
    const leaf = t['content'].children[0].children[0].children[0];
    expect(leaf).toMatchObject({
      fontId: 'gfont-inter',
      fontVariantId: '700',
      fontSize: '28',
      typographyRefId: typo.id,
      typographyRefFile: created.id,
    });
    expect(leaf['fills'][0]).toMatchObject({
      fillColor: '#3366ff',
      fillColorRefId: color.id,
      fillColorRefFile: created.id,
    });
    // typography asset unapplied the font-size token
    expect(t['appliedTokens']).toBeUndefined();
    if (plan.textsToMeasure.length === 0) expect(Array.isArray(t['positionData'])).toBe(true);
  });

  it('imports a DTCG document into the existing library without replacing it', async () => {
    const before = await read();
    const json = {
      'import/base': { size: { $type: 'sizing', card: { $value: '{space.base} * 40' } } },
      $themes: [
        {
          name: 'Imported',
          group: 'extra',
          selectedTokenSets: { core: 'source', 'import/base': 'enabled' },
        },
      ],
      $metadata: { tokenSetOrder: ['import/base'] },
    };
    await write(planTokens(before, { op: 'import-dtcg', json }), 'import');
    const f = await read();
    expect(f.tokens!.sets.map((s) => s.name)).toEqual([
      ...before.tokens!.sets.map((s) => s.name),
      'import/base',
    ]);
    expect(f.tokens!.themes.some((t) => t.group === 'extra' && t.name === 'Imported')).toBe(true);
    expect(f.tokens!.themes.filter((t) => t.group === 'mode')).toEqual(
      before.tokens!.themes.filter((t) => t.group === 'mode'),
    );
    void ROOT_ID;
  });
  it('import-dtcg activate: true switches the imported set on as the set toggle does (themes off, their sets kept)', async () => {
    const before = await read();
    const st0 = getTokensStatus(before)!;
    expect(st0.activeThemeIds.length).toBeGreaterThan(0);
    const plan = planTokens(before, {
      op: 'import-dtcg',
      setName: 'import/plain',
      activate: true,
      json: { accent: { $type: 'color', $value: '#ff0066' } },
    });
    expect(plan.warnings.join('\n')).toMatch(/turned off the active theme/);
    await write(plan, 'import activate');
    const f = await read();
    const st = getTokensStatus(f)!;
    const set = f.tokens!.sets.find((s) => s.name === 'import/plain')!;
    expect(st.activeThemeIds).toEqual([]);
    expect([...st.activeSetIds].sort()).toEqual([...st0.activeSetIds, set.id].sort());
    // the stored status resolves the imported token, and applying it writes its value
    expect(resolveTokens(f).get('accent')!.resolved).toBe('#ff0066');
    await write(
      planApplyToken(f, [{ pageId, shapeIds: [card.id], token: 'accent' }]),
      'apply imported',
    );
    expect(objects(await read())[card.id]!['fills'][0]).toMatchObject({ fillColor: '#ff0066' });
    // put the theme back for the cases after this one
    const back = planTokens(await read(), [
      { op: 'delete-set', set: 'import/plain' },
      ...st0.activeThemeIds.map((id) => ({ op: 'activate-theme' as const, theme: id })),
    ]);
    await write(back, 'restore theme');
    expect(getTokensStatus(await read())!.activeThemeIds).toEqual(st0.activeThemeIds);
  });

  it('set tree edits: group rename / move and set-order restores match the backend, and undo', async () => {
    const ids = { a: uuid(), gx: uuid(), gy: uuid(), b: uuid(), th: uuid(), tok: uuid() };
    const raw = (changes: unknown[]): WritePlan => ({
      changes: changes as Change[],
      inverse: [],
      preconditions: [],
      diff: [],
      warnings: [],
      rootIds: [],
    });
    await write(
      raw([
        { type: 'set-token-set', id: ids.a, attrs: { id: ids.a, name: 'OrdA', description: '' } },
        {
          type: 'set-token-set',
          id: ids.gx,
          attrs: { id: ids.gx, name: 'OrdG/x', description: '' },
        },
        {
          type: 'set-token-set',
          id: ids.gy,
          attrs: { id: ids.gy, name: 'OrdG/y', description: '' },
        },
        { type: 'set-token-set', id: ids.b, attrs: { id: ids.b, name: 'OrdB', description: '' } },
        {
          type: 'set-token',
          setId: ids.gx,
          tokenId: ids.tok,
          attrs: { id: ids.tok, name: 'ord.bg', type: 'color', value: '#ffffff', description: '' },
        },
        {
          type: 'set-token-theme',
          id: ids.th,
          attrs: {
            id: ids.th,
            name: 'Ord',
            group: 'ord',
            sets: ['OrdA', 'OrdG/x'],
            description: '',
            isSource: false,
          },
        },
      ]),
      'tree seed',
    );
    const steps: Array<[string, unknown[]]> = [
      [
        'rename group',
        [{ type: 'rename-token-set-group', setGroupPath: ['OrdG'], setGroupFname: 'OrdH' }],
      ],
      [
        'reorder group',
        [
          {
            type: 'move-token-set-group',
            fromPath: ['OrdG'],
            toPath: ['OrdG'],
            beforePath: ['OrdA'],
            beforeGroup: false,
          },
        ],
      ],
      [
        'move group',
        [
          {
            type: 'move-token-set-group',
            fromPath: ['OrdG'],
            toPath: ['OrdZ', 'OrdG'],
            beforePath: null,
            beforeGroup: null,
          },
        ],
      ],
      [
        'delete a root set that sits before a group',
        [{ type: 'set-token-set', id: ids.a, attrs: null }],
      ],
    ];
    for (const [label, changes] of steps) {
      const before = await read();
      const res = await write(raw(changes), label);
      const local = structuredClone(before);
      applyChanges(local, changes as Change[]);
      const after = await read();
      expect(compareReplicas(local, after), label).toEqual([]);
      expect(res.warnings ?? [], label).not.toContainEqual(expect.stringMatching(/cannot restore/));
      await write(raw(res.plan.inverse), `undo ${label}`);
      expect(compareReplicas(before, await read()), `undo ${label}`).toEqual([]);
    }
  }, 120_000);
  // The undo reads the file from the server (a fresh store, as a new MCP
  // process does): the journal's postconditions must describe what Penpot
  // stored, theme fields it fills itself included (`externalId`).
  it('undo of a write that created a theme (create-theme, import-dtcg $themes) removes it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pt-tokens-undo-'));
    const journal = new Journal({ dir: join(dir, 'journal') });
    const lock = { dir: join(dir, 'locks') };
    const journaled = async (plan: WritePlan, label: string) => {
      const res = await executeWrite({
        client,
        store,
        fileId: created.id,
        plan,
        journal,
        lock,
        label,
      });
      expect(res.status, `${label}: ${JSON.stringify(res.warnings)}`).toBe('written');
      return res;
    };
    const undo = async (writeId: string) => {
      const res = await executeUndo({
        client,
        store: new ReplicaStore(client),
        fileId: created.id,
        journal,
        lock,
        writeId,
      });
      expect(res.refused, JSON.stringify(res.warnings)).toEqual([]);
      expect(res.status, JSON.stringify(res.warnings)).toBe('written');
      await read();
    };

    await journaled(
      planTokens(await read(), [
        { op: 'create-set', name: 'undo/a' },
        { op: 'create-set', name: 'undo/b' },
      ]),
      'sets',
    );
    const theme = await journaled(
      planTokens(await read(), {
        op: 'create-theme',
        group: 'Undo',
        name: 'T',
        sets: ['undo/a', 'undo/b'],
      }),
      'create-theme',
    );
    const stored = (await read()).tokens!.themes.find((t) => t.group === 'Undo');
    // the id the engine sent is the one Penpot keeps
    expect(stored?.externalId).toBeTruthy();
    await undo(theme.writeId);
    expect((await read()).tokens!.themes.some((t) => t.group === 'Undo')).toBe(false);

    const before = await read();
    const imported = await journaled(
      planTokens(before, {
        op: 'import-dtcg',
        activate: true,
        json: {
          'undo-ts/base': { size: { $type: 'sizing', s: { $value: '4' } } },
          'undo-ts/brand': { color: { $type: 'color', brand: { $value: '#e11d48' } } },
          $themes: [
            {
              name: 'Brand',
              group: 'UndoTS',
              selectedTokenSets: { 'undo-ts/base': 'source', 'undo-ts/brand': 'enabled' },
            },
          ],
        },
      }),
      'import-dtcg',
    );
    expect((await read()).tokens!.themes.some((t) => t.group === 'UndoTS')).toBe(true);
    await undo(imported.writeId);
    const after = await read();
    expect(after.tokens!.themes.some((t) => t.group === 'UndoTS')).toBe(false);
    expect(after.tokens!.sets.map((s) => s.name)).toEqual(before.tokens!.sets.map((s) => s.name));
    expect(getTokensStatus(after)).toEqual(getTokensStatus(before));
  }, 120_000);
});
