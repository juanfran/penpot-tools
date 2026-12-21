/**
 * Every change type of `changes.ts`, sent over Transit (the client's
 * default wire) to a real Penpot and read back with `getFile`. Skipped
 * unless PENPOT_CONFORMANCE=1.
 *
 *   PENPOT_CONFORMANCE=1 npx vitest run src/client/wire.conformance.test.ts --reporter=verbose
 *
 * Same environment as conformance.test.ts. Creates one throwaway file in
 * the test project and deletes it at the end. Tests run in order and build
 * on each other.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conformanceEnv } from '../testing/conformance-env.ts';
import {
  encodePathData,
  pathDataToString,
  ROOT_ID,
  type Change,
  type PathSegment,
} from '@penpot-tools/penpot-model';
import type { Uuid } from '@penpot-tools/converter/types';
import { applyChanges } from '../apply/index.ts';
import type { ReplicaFile } from '../types.ts';
import { PenpotClient, type CreatedFile, type UploadedMedia } from './client.ts';

const CONF = conformanceEnv();
const enabled = CONF.enabled;
const BASE = CONF.baseUrl;
const PROJECT = CONF.projectId as Uuid;

function readToken(): string {
  return CONF.token();
}

const id = () => randomUUID() as Uuid;
const ident = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
type Obj = Record<string, any>;

function geom(x: number, y: number, w: number, h: number) {
  return {
    x,
    y,
    width: w,
    height: h,
    rotation: 0,
    selrect: { x, y, width: w, height: h, x1: x, y1: y, x2: x + w, y2: y + h },
    points: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
    transform: ident,
    transformInverse: ident,
  };
}

function shape(
  type: string,
  sid: Uuid,
  name: string,
  g: ReturnType<typeof geom>,
  extra: Obj = {},
  parentId: Uuid = ROOT_ID,
  frameId: Uuid = ROOT_ID,
): Obj {
  return { id: sid, type, name, ...g, parentId, frameId, ...extra };
}

const addObj = (pageId: Uuid, obj: Obj, extra: Obj = {}) =>
  ({
    type: 'add-obj',
    id: obj['id'],
    pageId,
    frameId: obj['frameId'],
    parentId: obj['parentId'],
    obj,
    ...extra,
  }) as unknown as Change;

const set = (attr: string, val: unknown, extra: Obj = {}) => ({ type: 'set', attr, val, ...extra });

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** What getFile gives back for path content we sent as segments. */
const pathString = (segs: PathSegment[]) => pathDataToString(encodePathData(segs));

describe.skipIf(!enabled)('Transit wire conformance (real Penpot)', () => {
  let client: PenpotClient;
  let file: CreatedFile;
  let pageId: Uuid;
  let media: UploadedMedia;
  const ids: Record<string, Uuid> = {};

  async function send(changes: Change[], extra: Obj = {}) {
    const { revn, vern } = await client.getRevision(file.id);
    const r = await client.updateFile({
      fileId: file.id,
      revn,
      vern,
      features: [],
      changes,
      ...extra,
    });
    expect(r.rejected, JSON.stringify(r.rejected)).toBeUndefined();
    return r;
  }
  const read = (): Promise<ReplicaFile> => client.getFile(file.id);
  const objOf = (f: ReplicaFile, sid: Uuid, page: Uuid = pageId): Obj =>
    f.data.pagesIndex[page]!.objects[sid] as unknown as Obj;
  const data = (f: ReplicaFile) => f.data as unknown as Obj;

  beforeAll(async () => {
    client = new PenpotClient({ baseUrl: BASE, token: readToken() });
    file = await client.createFile(PROJECT, `pt-wire-conformance-${Date.now()}`);
    pageId = (await read()).data.pages[0] as Uuid;
    media = await client.uploadMedia(file.id, PNG_1X1, 'pixel.png');
  }, 30_000);

  afterAll(async () => {
    if (file) await client.deleteFile(file.id);
  }, 30_000);

  // -------------------------------------------------------------------------
  // add-obj, one per shape type
  // -------------------------------------------------------------------------

  it('add-obj rect (fills, strokes, shadow, blur, exports, tokens, plugin data)', async () => {
    ids['rect'] = id();
    const obj = shape('rect', ids['rect'], 'Rect', geom(10, 10, 100, 60), {
      fills: [{ fillColor: '#3366ff', fillOpacity: 0.5 }],
      strokes: [
        {
          strokeColor: '#000000',
          strokeStyle: 'dashed',
          strokeAlignment: 'inner',
          strokeWidth: 2,
          strokeOpacity: 1,
        },
      ],
      r1: 4,
      r2: 4,
      r3: 4,
      r4: 4,
      opacity: 0.9,
      blendMode: 'multiply',
      constraintsH: 'leftright',
      constraintsV: 'scale',
      shadow: [
        {
          id: id(),
          style: 'drop-shadow',
          offsetX: 1,
          offsetY: 2,
          blur: 3,
          spread: 0,
          hidden: false,
          color: { color: '#000000', opacity: 0.2 },
        },
      ],
      blur: { id: id(), type: 'layer-blur', value: 4, hidden: false },
      exports: [{ type: 'png', scale: 2, suffix: '@2x' }],
      appliedTokens: { r1: 'radius.m', strokeWidth: 'width.s' },
      pluginData: { 'my-plugin': { someKey: 'v' } },
    });
    await send([addObj(pageId, obj)]);
    // The namespace is a keyword (`:my-plugin`): read back as written (the JSON API camelCases it).
    expect(objOf(await read(), ids['rect'])).toMatchObject(obj);
  });

  it('add-obj circle', async () => {
    ids['circle'] = id();
    const obj = shape('circle', ids['circle'], 'Circle', geom(200, 10, 50, 50), {
      fills: [
        {
          fillColorGradient: {
            type: 'radial',
            startX: 0.5,
            startY: 0.5,
            endX: 1,
            endY: 1,
            width: 1,
            stops: [
              { color: '#ff0000', offset: 0 },
              { color: '#0000ff', offset: 1, opacity: 1 },
            ],
          },
        },
      ],
    });
    await send([addObj(pageId, obj)]);
    expect(objOf(await read(), ids['circle'])).toMatchObject(obj);
  });

  it('add-obj frame with flex layout and a layout child', async () => {
    ids['flex'] = id();
    ids['flexChild'] = id();
    const frame = shape('frame', ids['flex'], 'Flex', geom(0, 200, 300, 200), {
      shapes: [ids['flexChild']],
      fills: [{ fillColor: '#ffffff', fillOpacity: 1 }],
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutGap: { rowGap: 8, columnGap: 4 },
      layoutGapType: 'multiple',
      layoutWrapType: 'wrap',
      layoutPaddingType: 'multiple',
      layoutPadding: { p1: 10, p2: 20, p3: 10, p4: 20 },
      layoutJustifyContent: 'space-between',
      layoutAlignItems: 'center',
      layoutAlignContent: 'stretch',
      hideFillOnExport: false,
      showContent: true,
    });
    const child = shape(
      'rect',
      ids['flexChild'],
      'Flex child',
      geom(20, 210, 50, 50),
      {
        layoutItemHSizing: 'fill',
        layoutItemVSizing: 'fix',
        layoutItemAlignSelf: 'start',
        layoutItemMarginType: 'multiple',
        layoutItemMargin: { m1: 1, m2: 2, m3: 3, m4: 4 },
        layoutItemMinW: 10,
        layoutItemAbsolute: false,
      },
      ids['flex'],
      ids['flex'],
    );
    await send([addObj(pageId, { ...frame, shapes: [] }), addObj(pageId, child)]);
    const f = await read();
    expect(objOf(f, ids['flex'])).toMatchObject(frame);
    expect(objOf(f, ids['flexChild'])).toMatchObject(child);
  });

  it('add-obj frame with grid layout, tracks, area and manual cells', async () => {
    ids['grid'] = id();
    ids['gridChild'] = id();
    const area = id();
    const manual = id();
    const frame = shape('frame', ids['grid'], 'Grid', geom(400, 200, 300, 200), {
      shapes: [ids['gridChild']],
      layout: 'grid',
      layoutGridDir: 'row',
      layoutGridRows: [
        { type: 'flex', value: 1 },
        { type: 'fixed', value: 40 },
      ],
      layoutGridColumns: [{ type: 'percent', value: 50 }, { type: 'auto' }],
      layoutGridCells: {
        [area]: {
          id: area,
          row: 1,
          rowSpan: 1,
          column: 1,
          columnSpan: 2,
          position: 'area',
          areaName: 'hero',
          alignSelf: 'center',
          justifySelf: 'stretch',
          shapes: [ids['gridChild']],
        },
        [manual]: {
          id: manual,
          row: 2,
          rowSpan: 1,
          column: 1,
          columnSpan: 1,
          position: 'manual',
          alignSelf: 'auto',
          justifySelf: 'auto',
          shapes: [],
        },
      },
      layoutJustifyItems: 'stretch',
    });
    const child = shape(
      'rect',
      ids['gridChild'],
      'Grid child',
      geom(400, 200, 300, 100),
      {},
      ids['grid'],
      ids['grid'],
    );
    await send([addObj(pageId, { ...frame, shapes: [] }), addObj(pageId, child)]);
    const stored = objOf(await read(), ids['grid']);
    expect(stored).toMatchObject(frame);
    expect(Object.keys(stored['layoutGridCells']).sort()).toEqual([area, manual].sort());
  });

  it('add-obj text with content and position data', async () => {
    ids['text'] = id();
    const fills = [{ fillColor: '#111111', fillOpacity: 1 }];
    const content = {
      type: 'root',
      verticalAlign: 'top',
      children: [
        {
          type: 'paragraph-set',
          children: [
            {
              type: 'paragraph',
              textAlign: 'center',
              fontFamily: 'sourcesanspro',
              fontSize: '14',
              children: [
                {
                  text: 'Hello ',
                  fontFamily: 'sourcesanspro',
                  fontId: 'sourcesanspro',
                  fontSize: '14',
                  fontWeight: '400',
                  fontStyle: 'normal',
                  fills,
                },
                {
                  text: 'world',
                  fontFamily: 'sourcesanspro',
                  fontId: 'sourcesanspro',
                  fontSize: '14',
                  fontWeight: '700',
                  fontStyle: 'normal',
                  textDecoration: 'underline',
                  fills,
                },
              ],
            },
          ],
        },
      ],
    };
    const positionData = [
      {
        x: 0,
        y: 300,
        width: 40,
        height: 17,
        fills,
        fontFamily: 'sourcesanspro',
        fontSize: '14',
        fontWeight: '400',
        fontStyle: 'normal',
        text: 'Hello ',
        textDecoration: 'none',
        textTransform: 'none',
      },
    ];
    const obj = shape('text', ids['text'], 'Text', geom(0, 450, 80, 17), {
      content,
      positionData,
      growType: 'auto-width',
    });
    await send([addObj(pageId, obj)]);
    const stored = objOf(await read(), ids['text']);
    const { content: _c, ...rest } = obj;
    expect(stored).toMatchObject(rest);
    expect(stored['content']).toEqual(content);
  });

  it('add-obj path (segments) and bool with children', async () => {
    ids['path'] = id();
    ids['bool'] = id();
    ids['boolA'] = id();
    ids['boolB'] = id();
    const segs: PathSegment[] = [
      { command: 'move-to', params: { x: 0, y: 500 } },
      { command: 'line-to', params: { x: 50.5, y: 500 } },
      { command: 'curve-to', params: { x: 50, y: 550, c1x: 60, c1y: 510, c2x: 60, c2y: 540 } },
      { command: 'close-path', params: {} },
    ];
    const path = shape('path', ids['path'], 'Path', geom(0, 500, 60, 50), {
      content: segs,
      strokes: [
        {
          strokeColor: '#000000',
          strokeWidth: 1,
          strokeCapStart: 'round',
          strokeCapEnd: 'triangle-arrow',
        },
      ],
    });
    const square = (x: number): PathSegment[] => [
      { command: 'move-to', params: { x, y: 600 } },
      { command: 'line-to', params: { x: x + 20, y: 600 } },
      { command: 'line-to', params: { x: x + 20, y: 620 } },
      { command: 'close-path', params: {} },
    ];
    const bool = shape('bool', ids['bool'], 'Bool', geom(0, 600, 30, 20), {
      boolType: 'union',
      shapes: [ids['boolA'], ids['boolB']],
      content: square(0),
      fills: [{ fillColor: '#00aa00', fillOpacity: 1 }],
    });
    const a = shape(
      'path',
      ids['boolA'],
      'A',
      geom(0, 600, 20, 20),
      { content: square(0) },
      ids['bool'],
    );
    const b = shape(
      'path',
      ids['boolB'],
      'B',
      geom(10, 600, 20, 20),
      { content: square(10) },
      ids['bool'],
    );
    await send([
      addObj(pageId, path),
      addObj(pageId, { ...bool, shapes: [] }),
      addObj(pageId, a),
      addObj(pageId, b),
    ]);
    const f = await read();
    expect(objOf(f, ids['path'])).toMatchObject({ ...path, content: pathString(segs) });
    expect(objOf(f, ids['bool'])).toMatchObject({ ...bool, content: pathString(square(0)) });
    expect(objOf(f, ids['boolB'])['content']).toBe(pathString(square(10)));
  });

  it('add-obj group with children', async () => {
    ids['group'] = id();
    ids['g1'] = id();
    ids['g2'] = id();
    const group = shape('group', ids['group'], 'Group', geom(500, 0, 100, 100), {
      shapes: [ids['g1'], ids['g2']],
    });
    const g1 = shape('rect', ids['g1'], 'g1', geom(500, 0, 40, 40), {}, ids['group']);
    const g2 = shape('rect', ids['g2'], 'g2', geom(560, 60, 40, 40), {}, ids['group']);
    await send([addObj(pageId, { ...group, shapes: [] }), addObj(pageId, g1), addObj(pageId, g2)]);
    const f = await read();
    expect(objOf(f, ids['group'])).toMatchObject(group);
    expect(objOf(f, ids['g2'])['parentId']).toBe(ids['group']);
  });

  it('add-obj image with uploaded media', async () => {
    ids['image'] = id();
    const obj = shape('image', ids['image'], 'Image', geom(700, 0, 64, 64), {
      metadata: { id: media.id, width: media.width, height: media.height, mtype: media.mtype },
      proportionLock: true,
    });
    await send([addObj(pageId, obj)]);
    expect(objOf(await read(), ids['image'])).toMatchObject(obj);
  });

  it('add-obj svg-raw', async () => {
    ids['svg'] = id();
    const obj = shape('svg-raw', ids['svg'], 'Svg', geom(800, 0, 10, 10), {
      content: { tag: 'rect', attrs: { x: '0', y: '0', width: '10', height: '10' } },
    });
    await send([addObj(pageId, obj)]);
    expect(objOf(await read(), ids['svg'])).toMatchObject(obj);
  });

  // -------------------------------------------------------------------------
  // mod-obj
  // -------------------------------------------------------------------------

  it('mod-obj set with typed values (enums, strokes, shadow, geometry, tokens, removal)', async () => {
    const g = geom(20, 30, 120, 70);
    const strokes = [
      {
        strokeColor: '#ff0000',
        strokeStyle: 'dotted',
        strokeAlignment: 'outer',
        strokeWidth: 3,
        strokeOpacity: 1,
      },
    ];
    const shadow = [
      {
        id: id(),
        style: 'inner-shadow',
        offsetX: 0,
        offsetY: 4,
        blur: 8,
        spread: 1,
        hidden: false,
        color: { color: '#222222', opacity: 0.5 },
      },
    ];
    await send([
      {
        type: 'mod-obj',
        id: ids['rect']!,
        pageId,
        operations: [
          set('blendMode', 'screen'),
          set('strokes', strokes),
          set('shadow', shadow),
          set('x', g.x),
          set('y', g.y),
          set('width', g.width),
          set('height', g.height),
          set('selrect', g.selrect),
          set('points', g.points),
          set('transform', { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
          set('constraintsV', 'topbottom'),
          set('appliedTokens', { fill: 'color.primary', r1: 'radius.l' }),
          set('blur', null),
          set('exports', [{ type: 'svg', scale: 1, suffix: '' }]),
        ],
      } as unknown as Change,
      {
        type: 'mod-obj',
        id: ids['text']!,
        pageId,
        operations: [set('growType', 'auto-height')],
      } as unknown as Change,
      {
        type: 'mod-obj',
        id: ids['flex']!,
        pageId,
        operations: [
          set('layoutFlexDir', 'row-reverse'),
          set('layoutWrapType', 'nowrap'),
          set('layoutJustifyContent', 'space-evenly'),
          set('layoutPadding', { p1: 1, p2: 2, p3: 3, p4: 4 }),
        ],
      } as unknown as Change,
      {
        type: 'mod-obj',
        id: ids['flexChild']!,
        pageId,
        operations: [set('layoutItemHSizing', 'auto'), set('layoutItemVSizing', 'fill')],
      } as unknown as Change,
    ]);
    const f = await read();
    const r = objOf(f, ids['rect']);
    expect(r).toMatchObject({
      blendMode: 'screen',
      strokes,
      shadow,
      ...g,
      constraintsV: 'topbottom',
      appliedTokens: { fill: 'color.primary', r1: 'radius.l' },
      exports: [{ type: 'svg', scale: 1, suffix: '' }],
    });
    expect(r).not.toHaveProperty('blur');
    // no bogus camelCase keyword next to the kebab one
    expect(Object.keys(r).filter((k) => /[A-Z]/.test(k) && k.includes('-'))).toEqual([]);
    expect(objOf(f, ids['text'])['growType']).toBe('auto-height');
    expect(objOf(f, ids['flex'])).toMatchObject({
      layoutFlexDir: 'row-reverse',
      layoutWrapType: 'nowrap',
      layoutJustifyContent: 'space-evenly',
      layoutPadding: { p1: 1, p2: 2, p3: 3, p4: 4 },
    });
    expect(objOf(f, ids['flexChild'])).toMatchObject({
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'fill',
    });
  });

  it('mod-obj set content: path from a string and from segments, text tree', async () => {
    const str = 'M0.0,500.0L80.0,500.0L80.0,560.0Z';
    const segs: PathSegment[] = [
      { command: 'move-to', params: { x: 0, y: 600 } },
      { command: 'line-to', params: { x: 25, y: 610 } },
      { command: 'close-path', params: {} },
    ];
    const text = (objOf(await read(), ids['text'])['content'] as Obj) ?? {};
    const newText = structuredClone(text);
    newText['children'][0]['children'][0]['children'][0]['text'] = 'Bye ';
    await send([
      {
        type: 'mod-obj',
        id: ids['path']!,
        pageId,
        operations: [set('content', str)],
      } as unknown as Change,
      {
        type: 'mod-obj',
        id: ids['boolA']!,
        pageId,
        operations: [set('content', segs)],
      } as unknown as Change,
      {
        type: 'mod-obj',
        id: ids['text']!,
        pageId,
        operations: [set('content', newText)],
      } as unknown as Change,
    ]);
    const f = await read();
    expect(objOf(f, ids['path'])['content']).toBe(str);
    expect(objOf(f, ids['boolA'])['content']).toBe(pathString(segs));
    expect(objOf(f, ids['text'])['content']).toEqual(newText);
  });

  it('mod-obj on a component copy: touched groups, set vs assign, ignoreTouched', async () => {
    ids['main'] = id();
    ids['mainChild'] = id();
    ids['component'] = id();
    ids['copy'] = id();
    const copyChildren = {
      set: id(),
      assign: id(),
      setIgnore: id(),
      assignIgnore: id(),
      same: id(),
    };
    ids['copyChildSet'] = copyChildren.set;
    const main = shape('frame', ids['main'], 'Button', geom(0, 800, 100, 40), {
      shapes: [],
      componentId: ids['component'],
      componentFile: file.id,
      componentRoot: true,
      mainInstance: true,
      fills: [{ fillColor: '#ffffff', fillOpacity: 1 }],
    });
    const mainChild = shape(
      'rect',
      ids['mainChild'],
      'Bg',
      geom(0, 800, 100, 40),
      { fills: [{ fillColor: '#3366ff', fillOpacity: 1 }] },
      ids['main'],
      ids['main'],
    );
    const copy = shape('frame', ids['copy'], 'Button', geom(200, 800, 100, 40), {
      shapes: [],
      componentId: ids['component'],
      componentFile: file.id,
      componentRoot: true,
      shapeRef: ids['main'],
      fills: [{ fillColor: '#ffffff', fillOpacity: 1 }],
    });
    const children = Object.entries(copyChildren).map(([k, cid], i) =>
      shape(
        'rect',
        cid,
        `Bg ${k}`,
        geom(200, 800 + i, 100, 40),
        { shapeRef: ids['mainChild'], fills: [{ fillColor: '#3366ff', fillOpacity: 1 }] },
        ids['copy'],
        ids['copy'],
      ),
    );
    await send([
      addObj(pageId, main),
      addObj(pageId, mainChild),
      {
        type: 'add-component',
        id: ids['component'],
        name: 'Button',
        path: '',
        mainInstanceId: ids['main'],
        mainInstancePage: pageId,
      },
      addObj(pageId, copy),
      ...children.map((c) => addObj(pageId, c)),
    ]);
    let f = await read();
    expect(data(f)['components'][ids['component']]).toMatchObject({
      id: ids['component'],
      name: 'Button',
      mainInstanceId: ids['main'],
      mainInstancePage: pageId,
    });
    for (const c of children) expect(objOf(f, c['id'])).not.toHaveProperty('touched');

    const red = [{ fillColor: '#ff0000', fillOpacity: 1 }];
    const mod = (cid: Uuid, op: Obj) =>
      ({ type: 'mod-obj', id: cid, pageId, operations: [op] }) as unknown as Change;
    await send([
      mod(copyChildren.set, set('fills', red)),
      mod(copyChildren.assign, { type: 'assign', value: { fills: red } }),
      mod(copyChildren.setIgnore, set('fills', red, { ignoreTouched: true })),
      mod(copyChildren.assignIgnore, {
        type: 'assign',
        value: { fills: red },
        ignoreTouched: true,
      }),
      // same value as stored: neither set nor assign marks it
      mod(copyChildren.same, set('fills', [{ fillColor: '#3366ff', fillOpacity: 1 }])),
    ]);
    f = await read();
    const touched = (cid: Uuid) => objOf(f, cid)['touched'] as string[] | undefined;
    for (const cid of Object.values(copyChildren).slice(0, 4))
      expect(objOf(f, cid)['fills']).toEqual(red);
    expect(touched(copyChildren.set)).toEqual(['fill-group']);
    expect(touched(copyChildren.assign)).toEqual(['fill-group']);
    expect(touched(copyChildren.setIgnore)).toBeUndefined();
    expect(touched(copyChildren.assignIgnore)).toBeUndefined();
    expect(touched(copyChildren.same)).toBeUndefined();

    // geometry marks geometry-group unless ignoreGeometry (or a < 1px change);
    // set-touched writes the set as given
    await send([
      mod(copyChildren.same, set('x', 210)),
      mod(copyChildren.assign, set('x', 210, { ignoreGeometry: true })),
      mod(copyChildren.set, set('x', 200.5)),
      mod(copyChildren.setIgnore, {
        type: 'set-touched',
        touched: ['geometry-group', 'stroke-group'],
      }),
      mod(copyChildren.assignIgnore, { type: 'set-remote-synced', remoteSynced: true }),
    ]);
    f = await read();
    expect(touched(copyChildren.same)).toEqual(['geometry-group']);
    expect(touched(copyChildren.assign)).toEqual(['fill-group']);
    expect(touched(copyChildren.set)).toEqual(['fill-group']);
    expect([...(touched(copyChildren.setIgnore) ?? [])].sort()).toEqual([
      'geometry-group',
      'stroke-group',
    ]);
    expect(objOf(f, copyChildren.assignIgnore)['remoteSynced']).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Tree changes
  // -------------------------------------------------------------------------

  it('mov-objects to another parent at an index', async () => {
    await send([
      { type: 'mov-objects', pageId, parentId: ids['flex']!, shapes: [ids['circle']!], index: 0 },
    ]);
    const f = await read();
    expect(objOf(f, ids['flex'])['shapes']).toEqual([ids['circle'], ids['flexChild']]);
    expect(objOf(f, ids['circle'])).toMatchObject({ parentId: ids['flex'], frameId: ids['flex'] });
    expect(objOf(f, ROOT_ID)['shapes']).not.toContain(ids['circle']);
  });

  it('mov-objects within the same parent (index counts the list before the move)', async () => {
    const before = objOf(await read(), ROOT_ID)['shapes'] as Uuid[];
    expect(before.indexOf(ids['rect']!)).toBe(0);
    // Penpot splits the current list (moved shape included) at `index`:
    // index = length - 1 lands just below the top, index = length on top.
    await send([
      {
        type: 'mov-objects',
        pageId,
        parentId: ROOT_ID,
        shapes: [ids['rect']!],
        index: before.length - 1,
      },
    ]);
    let after = objOf(await read(), ROOT_ID)['shapes'] as Uuid[];
    expect(after.at(-2)).toBe(ids['rect']);
    await send([
      {
        type: 'mov-objects',
        pageId,
        parentId: ROOT_ID,
        shapes: [ids['rect']!],
        index: before.length,
      },
    ]);
    after = objOf(await read(), ROOT_ID)['shapes'] as Uuid[];
    expect(after.at(-1)).toBe(ids['rect']);
    expect([...after].sort()).toEqual([...before].sort());
  });

  it('reorder-children', async () => {
    await send([
      {
        type: 'reorder-children',
        pageId,
        parentId: ids['group']!,
        shapes: [ids['g2']!, ids['g1']!],
      },
    ]);
    expect(objOf(await read(), ids['group'])['shapes']).toEqual([ids['g2'], ids['g1']]);
  });

  it('reg-objects recomputes a group selrect', async () => {
    await send([
      {
        type: 'mod-obj',
        id: ids['g2']!,
        pageId,
        operations: Object.entries(geom(560, 60, 140, 40)).map(([k, v]) => set(k, v)),
      } as unknown as Change,
      { type: 'reg-objects', pageId, shapes: [ids['group']!] },
    ]);
    expect(objOf(await read(), ids['group'])['selrect']).toMatchObject({
      x: 500,
      y: 0,
      x2: 700,
      y2: 100,
    });
  });

  it('fix-obj', async () => {
    await send([{ type: 'fix-obj', id: ROOT_ID, pageId, fix: 'broken-children' }]);
    expect(objOf(await read(), ROOT_ID)['shapes']).toContain(ids['rect']);
  });

  it('del-obj (with its children)', async () => {
    await send([{ type: 'del-obj', id: ids['group']!, pageId }]);
    const f = await read();
    for (const k of ['group', 'g1', 'g2']) expect(objOf(f, ids[k]!)).toBeUndefined();
    expect(objOf(f, ROOT_ID)['shapes']).not.toContain(ids['group']);
  });

  // -------------------------------------------------------------------------
  // Pages
  // -------------------------------------------------------------------------

  it('add-page with id + name', async () => {
    ids['page2'] = id();
    await send([{ type: 'add-page', id: ids['page2'], name: 'Second' }]);
    const f = await read();
    expect(f.data.pages).toContain(ids['page2']);
    expect(f.data.pagesIndex[ids['page2']]).toMatchObject({ id: ids['page2'], name: 'Second' });
  });

  it('add-page with a full page (objects, guides, flows)', async () => {
    ids['page3'] = id();
    const r = id();
    const p = id();
    const guide = id();
    const flow = id();
    const segs: PathSegment[] = [
      { command: 'move-to', params: { x: 0, y: 0 } },
      { command: 'line-to', params: { x: 10, y: 10 } },
    ];
    const root = shape('frame', ROOT_ID, 'Root Frame', geom(0, 0, 0.01, 0.01), {
      shapes: [r, p],
      fills: [{ fillColor: '#FFFFFF', fillOpacity: 1 }],
      strokes: [],
    });
    const rectObj = shape('frame', r, 'Board', geom(0, 0, 100, 100), {
      shapes: [],
      layout: 'flex',
      layoutFlexDir: 'row',
      blendMode: 'darken',
      fills: [{ fillColor: '#ff00ff', fillOpacity: 1 }],
      strokes: [],
    });
    const pathObj = shape('path', p, 'Line', geom(0, 0, 10, 10), {
      content: segs,
      strokes: [
        { strokeColor: '#000000', strokeWidth: 1, strokeStyle: 'solid', strokeAlignment: 'center' },
      ],
    });
    const page = {
      id: ids['page3'],
      name: 'Full page',
      objects: { [ROOT_ID]: root, [r]: rectObj, [p]: pathObj },
      guides: { [guide]: { id: guide, axis: 'y', position: 42, frameId: null } },
      flows: { [flow]: { id: flow, name: 'Flow 1', startingFrame: r } },
      background: '#eeeeee',
    };
    await send([{ type: 'add-page', page } as unknown as Change]);
    const f = await read();
    const stored = f.data.pagesIndex[ids['page3']] as unknown as Obj;
    expect(f.data.pages).toContain(ids['page3']);
    expect(stored['objects'][r]).toMatchObject(rectObj);
    expect(stored['objects'][p]).toMatchObject({ ...pathObj, content: pathString(segs) });
    expect(stored['objects'][ROOT_ID]['shapes']).toEqual([r, p]);
    expect(stored['guides'][guide]).toMatchObject({ id: guide, axis: 'y', position: 42 });
    expect(stored['flows'][flow]).toMatchObject({ id: flow, name: 'Flow 1', startingFrame: r });
    expect(stored['background']).toBe('#eeeeee');
  });

  it('mod-page', async () => {
    await send([
      {
        type: 'mod-page',
        id: ids['page2']!,
        name: 'Renamed',
        background: '#123456',
        pixelGridColor: '#ff0000',
        pixelGridOpacity: 0.5,
      },
    ]);
    expect((await read()).data.pagesIndex[ids['page2']!]).toMatchObject({
      name: 'Renamed',
      background: '#123456',
      pixelGridColor: '#ff0000',
      pixelGridOpacity: 0.5,
    });
  });

  it('mov-page', async () => {
    await send([{ type: 'mov-page', id: ids['page3']!, index: 0 }]);
    expect((await read()).data.pages[0]).toBe(ids['page3']);
  });

  it('del-page', async () => {
    await send([{ type: 'del-page', id: ids['page2']! }]);
    const f = await read();
    expect(f.data.pages).not.toContain(ids['page2']);
    expect(f.data.pagesIndex[ids['page2']!]).toBeUndefined();
  });

  it('set-guide, set-flow, set-default-grid', async () => {
    const guide = id();
    const flow = id();
    await send([
      {
        type: 'set-guide',
        pageId,
        id: guide,
        params: { id: guide, axis: 'x', position: 100, frameId: ids['flex']!, color: '#ff0000' },
      },
      {
        type: 'set-flow',
        pageId,
        id: flow,
        params: { id: flow, name: 'Main flow', startingFrame: ids['flex']! },
      },
      {
        type: 'set-default-grid',
        pageId,
        gridType: 'column',
        params: {
          color: { color: '#000000', opacity: 0.1 },
          type: 'stretch',
          size: 12,
          gutter: 8,
          margin: 0,
        },
      },
    ] as Change[]);
    const page = (await read()).data.pagesIndex[pageId] as unknown as Obj;
    expect(page['guides'][guide]).toEqual({
      id: guide,
      axis: 'x',
      position: 100,
      frameId: ids['flex'],
      color: '#ff0000',
    });
    expect(page['flows'][flow]).toEqual({
      id: flow,
      name: 'Main flow',
      startingFrame: ids['flex'],
    });
    expect(page['defaultGrids']['column']).toMatchObject({
      type: 'stretch',
      size: 12,
      gutter: 8,
      color: { color: '#000000', opacity: 0.1 },
    });
  });

  it('set-plugin-data on the file, a page and a shape', async () => {
    await send([
      {
        type: 'set-plugin-data',
        objectType: 'file',
        namespace: 'pt-test',
        key: 'k',
        value: 'file-v',
      },
      {
        type: 'set-plugin-data',
        objectType: 'page',
        objectId: pageId,
        namespace: 'pt-test',
        key: 'k',
        value: 'page-v',
      },
      {
        type: 'set-plugin-data',
        objectType: 'shape',
        objectId: ids['rect']!,
        pageId,
        namespace: 'pt-test',
        key: 'k',
        value: 'shape-v',
      },
    ] as Change[]);
    const f = await read();
    expect(data(f)['pluginData']).toEqual({ 'pt-test': { k: 'file-v' } });
    expect((f.data.pagesIndex[pageId] as unknown as Obj)['pluginData']).toEqual({
      'pt-test': { k: 'page-v' },
    });
    expect(objOf(f, ids['rect'])['pluginData']).toMatchObject({ 'pt-test': { k: 'shape-v' } });
  });

  // -------------------------------------------------------------------------
  // Library: colors, typographies, media, components
  // -------------------------------------------------------------------------

  it('add-color / mod-color / del-color', async () => {
    const solid = id();
    const grad = id();
    const gradient = {
      type: 'linear',
      startX: 0,
      startY: 0,
      endX: 1,
      endY: 1,
      width: 1,
      stops: [
        { color: '#000000', offset: 0, opacity: 1 },
        { color: '#ffffff', offset: 1, opacity: 1 },
      ],
    };
    await send([
      {
        type: 'add-color',
        color: { id: solid, name: 'Brand', path: 'Base', color: '#ff3366', opacity: 1 },
      },
      { type: 'add-color', color: { id: grad, name: 'Fade', gradient, opacity: 1 } },
    ] as Change[]);
    let colors = data(await read())['colors'];
    expect(colors[solid]).toMatchObject({
      id: solid,
      name: 'Brand',
      path: 'Base',
      color: '#ff3366',
      opacity: 1,
    });
    expect(colors[grad]).toMatchObject({ id: grad, name: 'Fade', gradient });
    // plugin data on a library colour, under the namespaced keyword plugins read
    await send([
      {
        type: 'set-plugin-data',
        objectType: 'color',
        objectId: solid,
        namespace: 'shared/pt-test',
        key: 'k',
        value: 'color-v',
      },
    ] as Change[]);
    expect(data(await read())['colors'][solid]['pluginData']).toEqual({
      'shared/pt-test': { k: 'color-v' },
    });
    await send([
      {
        type: 'mod-color',
        color: { id: solid, name: 'Brand 2', path: 'Base', color: '#00ff00', opacity: 0.5 },
      },
      { type: 'del-color', id: grad },
    ] as Change[]);
    colors = data(await read())['colors'];
    expect(colors[solid]).toMatchObject({ name: 'Brand 2', color: '#00ff00', opacity: 0.5 });
    expect(colors[grad]).toBeUndefined();
  });

  it('add-typography / mod-typography / del-typography', async () => {
    const t = id();
    const typo = {
      id: t,
      name: 'Body',
      path: 'Text',
      fontId: 'sourcesanspro',
      fontFamily: 'sourcesanspro',
      fontVariantId: 'regular',
      fontSize: '14',
      fontWeight: '400',
      fontStyle: 'normal',
      lineHeight: '1.2',
      letterSpacing: '0',
      textTransform: 'none',
    };
    await send([{ type: 'add-typography', typography: typo }] as Change[]);
    expect(data(await read())['typographies'][t]).toMatchObject(typo);
    await send([
      { type: 'mod-typography', typography: { ...typo, fontSize: '16', name: 'Body L' } },
    ] as Change[]);
    expect(data(await read())['typographies'][t]).toMatchObject({ fontSize: '16', name: 'Body L' });
    await send([{ type: 'del-typography', id: t }]);
    expect(data(await read())['typographies']?.[t]).toBeUndefined();
  });

  it('add-media / mod-media / del-media', async () => {
    const object = {
      id: media.id,
      name: 'pixel',
      width: 1,
      height: 1,
      mtype: 'image/png',
      mediaId: media['mediaId'] as Uuid,
    };
    await send([{ type: 'add-media', object }] as Change[]);
    expect(data(await read())['media'][media.id]).toMatchObject(object);
    await send([{ type: 'mod-media', object: { ...object, name: 'dot' } }] as Change[]);
    expect(data(await read())['media'][media.id]).toMatchObject({ name: 'dot' });
    await send([{ type: 'del-media', id: media.id }]);
    expect(data(await read())['media']?.[media.id]).toBeUndefined();
  });

  it('mod-component / del-component (delta) / restore-component / purge-component', async () => {
    const cid = ids['component']!;
    await send([{ type: 'mod-component', id: cid, name: 'Primary', path: 'Buttons' }]);
    let comp = data(await read())['components'][cid];
    expect(comp).toMatchObject({ name: 'Primary', path: 'Buttons' });

    await send([{ type: 'del-component', id: cid, delta: { x: 5, y: 7 } }]);
    comp = data(await read())['components'][cid];
    expect(comp['deleted']).toBe(true);
    // main instance shapes kept inside the component, moved by delta
    expect(comp['objects'][ids['main']!]).toMatchObject({ x: 5, y: 807 });

    await send([{ type: 'restore-component', id: cid, pageId }]);
    comp = data(await read())['components'][cid];
    expect(comp['deleted']).toBeFalsy();
    expect(comp['objects']).toBeUndefined();
    expect(comp['mainInstancePage']).toBe(pageId);

    // a second component, deleted for good with skip-undelete? and purged
    const other = id();
    const mainId = id();
    await send([
      addObj(
        pageId,
        shape('frame', mainId, 'Tmp', geom(0, 900, 10, 10), {
          shapes: [],
          componentId: other,
          componentFile: file.id,
          componentRoot: true,
          mainInstance: true,
        }),
      ),
      {
        type: 'add-component',
        id: other,
        name: 'Tmp',
        path: '',
        mainInstanceId: mainId,
        mainInstancePage: pageId,
      },
    ]);
    await send([{ type: 'del-component', id: other, skipUndelete: true }]);
    expect(data(await read())['components'][other]).toBeUndefined();
    await send([
      {
        type: 'add-component',
        id: other,
        name: 'Tmp',
        path: '',
        mainInstanceId: mainId,
        mainInstancePage: pageId,
      },
    ]);
    await send([{ type: 'purge-component', id: other }]);
    expect(data(await read())['components'][other]).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // Tokens
  // -------------------------------------------------------------------------

  it('set-token-set with tokens, set-token add + update', async () => {
    ids['setLight'] = id();
    ids['setDark'] = id();
    ids['tokPrimary'] = id();
    ids['tokRadius'] = id();
    ids['tokSpace'] = id();
    await send([
      {
        type: 'set-token-set',
        id: ids['setLight'],
        attrs: {
          id: ids['setLight'],
          name: 'Brand/Light',
          description: 'light',
          tokens: {
            'color.primary': {
              id: ids['tokPrimary'],
              name: 'color.primary',
              type: 'color',
              value: '#ff3366',
              description: 'main',
            },
            'radius.m': {
              id: ids['tokRadius'],
              name: 'radius.m',
              type: 'border-radius',
              value: '8',
            },
          },
        },
      },
      {
        type: 'set-token-set',
        id: ids['setDark'],
        attrs: { id: ids['setDark'], name: 'Brand/Dark' },
      },
      {
        type: 'set-token',
        setId: ids['setDark'],
        tokenId: ids['tokSpace'],
        attrs: { id: ids['tokSpace'], name: 'space.s', type: 'spacing', value: '4' },
      },
    ] as Change[]);
    let f = await read();
    const light = f.tokens!.sets.find((s) => s.id === ids['setLight'])!;
    expect(light).toMatchObject({ name: 'Brand/Light', description: 'light' });
    expect(light.tokens).toEqual([
      expect.objectContaining({
        id: ids['tokPrimary'],
        name: 'color.primary',
        type: 'color',
        value: '#ff3366',
        description: 'main',
      }),
      expect.objectContaining({
        id: ids['tokRadius'],
        name: 'radius.m',
        type: 'border-radius',
        value: '8',
        description: '',
      }),
    ]);
    expect(f.tokens!.sets.find((s) => s.id === ids['setDark'])!.tokens).toEqual([
      expect.objectContaining({
        id: ids['tokSpace'],
        name: 'space.s',
        type: 'spacing',
        value: '4',
      }),
    ]);

    await send([
      {
        type: 'set-token',
        setId: ids['setLight'],
        tokenId: ids['tokPrimary'],
        attrs: {
          id: ids['tokPrimary'],
          name: 'color.primary',
          type: 'color',
          value: '{color.base}',
        },
      },
      { type: 'set-token', setId: ids['setLight'], tokenId: ids['tokRadius'], attrs: null },
    ] as Change[]);
    f = await read();
    expect(f.tokens!.sets.find((s) => s.id === ids['setLight'])!.tokens).toEqual([
      expect.objectContaining({ id: ids['tokPrimary'], value: '{color.base}' }),
    ]);
  });

  it('set-token-theme / set-tokens-status / set-own-tokens-status', async () => {
    ids['theme'] = id();
    await send([
      {
        type: 'set-token-theme',
        id: ids['theme'],
        attrs: {
          id: ids['theme'],
          name: 'Light',
          group: 'Mode',
          description: 'd',
          isSource: false,
          externalId: 'ext-light',
          sets: ['Brand/Light'],
        },
      },
      {
        type: 'set-tokens-status',
        themeIds: [ids['theme']],
        setIds: [ids['setLight'], ids['setDark']],
      },
      { type: 'set-own-tokens-status', themeIds: [ids['theme']], setIds: [ids['setLight']] },
    ] as Change[]);
    const f = await read();
    expect(f.tokens!.themes.find((t) => t.id === ids['theme'])).toMatchObject({
      name: 'Light',
      group: 'Mode',
      description: 'd',
      isSource: false,
      externalId: 'ext-light',
      sets: ['Brand/Light'],
    });
    const status = data(f)['tokensStatus'];
    expect(status['activeThemeIds']).toEqual([ids['theme']]);
    expect([...status['activeSetIds']].sort()).toEqual([ids['setLight'], ids['setDark']].sort());
    expect(data(f)['ownTokensStatus']).toEqual({
      activeThemeIds: [ids['theme']],
      activeSetIds: [ids['setLight']],
    });
    await send([{ type: 'set-own-tokens-status', themeIds: null, setIds: null }] as Change[]);
    expect(data(await read())['ownTokensStatus']).toBeUndefined();
  });

  it('move-token-set (without beforePath/beforeGroup) and move-token-set-group', async () => {
    const order = (f: ReplicaFile) => f.tokens!.sets.map((s) => s.name);
    expect(order(await read())).toEqual(['Brand/Light', 'Brand/Dark']);
    // beforePath/beforeGroup left out: the encoder sends nil (Penpot requires the keys)
    await send([
      {
        type: 'move-token-set',
        fromPath: ['Brand', 'Dark'],
        toPath: ['Brand', 'Dark'],
        beforePath: ['Brand', 'Light'],
      } as unknown as Change,
    ]);
    expect(order(await read())).toEqual(['Brand/Dark', 'Brand/Light']);
    await send([
      {
        type: 'move-token-set',
        fromPath: ['Brand', 'Dark'],
        toPath: ['Dark'],
      } as unknown as Change,
    ]);
    expect(order(await read())).toEqual(['Brand/Light', 'Dark']);
    await send([
      {
        type: 'move-token-set-group',
        fromPath: ['Brand'],
        toPath: ['Brand'],
        beforePath: ['Dark'],
        beforeGroup: false,
      },
    ]);
    expect(order(await read())).toEqual(['Brand/Light', 'Dark']);
  });

  it('rename-token-set-group', async () => {
    await send([
      { type: 'rename-token-set-group', setGroupPath: ['Brand'], setGroupFname: 'Core' },
    ]);
    const f = await read();
    expect(f.tokens!.sets.map((s) => s.name)).toContain('Core/Light');
    // the theme follows the renamed set
    expect(f.tokens!.themes.find((t) => t.id === ids['theme'])!.sets).toEqual(['Core/Light']);
  });

  it('set-base-font-size and set-tokens-source', async () => {
    await send([
      { type: 'set-base-font-size', baseFontSize: '18px' },
      { type: 'set-tokens-source', fileId: file.id, libraryId: null },
    ] as Change[]);
    const f = await read();
    expect(data(f)['options']['baseFontSize']).toBe('18px');
    expect(data(f)['tokensSource']).toBeUndefined();
  });

  it('set-tokens-source to a library, then to the file itself (the editor sends its own id)', async () => {
    const lib = await client.createFile(PROJECT, `pt-wire-conformance-lib-${Date.now()}`);
    try {
      const before = await read();
      await send([{ type: 'set-tokens-source', fileId: file.id, libraryId: lib.id }] as Change[]);
      const f = await read();
      expect(data(f)['tokensSource']).toBe(lib.id);
      // the own library stays, unused
      expect(f.tokens).toEqual(before.tokens);
      // the local applier stores the same
      const local = structuredClone(before);
      applyChanges(local, [{ type: 'set-tokens-source', fileId: file.id, libraryId: lib.id }]);
      expect(data(local)['tokensSource']).toBe(lib.id);
      await send([{ type: 'set-tokens-source', fileId: file.id, libraryId: file.id }] as Change[]);
      expect(data(await read())['tokensSource']).toBeUndefined();
    } finally {
      await client.deleteFile(lib.id);
    }
  });

  // -------------------------------------------------------------------------
  // The read side
  // -------------------------------------------------------------------------

  it('getFile data is exactly the JSON API data (what the converter reads)', async () => {
    const viaTransit = await read();
    const json = await client.rpc<{ data: Obj }>('get-file', {
      id: file.id,
      features: client.featuresFor(file.id),
    });
    const { tokensLib: _ignored, ...jsonData } = json.data;
    // One known difference: plugin-data namespaces are keywords the JSON API camelCases
    // (`:pt-test` → `ptTest`, lossy); getFile keeps them as written, so writes round-trip.
    expect(camelPluginData(viaTransit.data)).toEqual(jsonData);
  });
});

/** The JSON API's view of plugin data: namespaces camelCased, anywhere in the tree. */
function camelPluginData(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(camelPluginData);
  if (!v || typeof v !== 'object') return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    out[k] =
      k === 'pluginData' && x && typeof x === 'object'
        ? Object.fromEntries(
            Object.entries(x).map(([ns, kv]) => [
              ns.replace(/-(\w)/g, (_m, c: string) => c.toUpperCase()),
              kv,
            ]),
          )
        : camelPluginData(x);
  }
  return out;
}
