import { describe, expect, it } from 'vitest';
import type { Change, Uuid } from './changes.ts';
import { ROOT_ID } from './changes.ts';
import { decodePathData, pathDataToString } from './path-data.ts';
import { parse } from './transit.ts';
import { encodeUpdateFileBody, parseSvgPath, WireEncodeError } from './wire.ts';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` as Uuid;
const FILE = U(90);
const PAGE = U(91);
const ident = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

function base(id: string, type: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    type,
    name: type,
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    rotation: 0,
    selrect: { x: 0, y: 0, width: 10, height: 10, x1: 0, y1: 0, x2: 10, y2: 10 },
    points: [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ],
    transform: ident,
    transformInverse: ident,
    parentId: ROOT_ID,
    frameId: ROOT_ID,
    ...extra,
  };
}

/** Verbose Transit tree of a body with these changes. */
function tree(changes: Change[], opts: Parameters<typeof encodeUpdateFileBody>[1] = {}) {
  return JSON.parse(
    encodeUpdateFileBody(
      { id: FILE, sessionId: U(92), revn: 3, vern: 0, features: ['components/v2'], changes },
      {
        ...opts,
        verbose: true,
      },
    ),
  ) as Record<string, any>;
}
const first = (changes: Change[], opts?: Parameters<typeof encodeUpdateFileBody>[1]) =>
  tree(changes, opts)['~:changes'][0];
const ops = (c: Record<string, any>) => c['~:operations'] as Array<Record<string, any>>;
const modObj = (id: string, operations: unknown[]) =>
  ({ type: 'mod-obj', id, pageId: PAGE, operations }) as unknown as Change;

describe('encodeUpdateFileBody: envelope', () => {
  it('types the params', () => {
    const t = tree([]);
    expect(t).toEqual({
      '~:id': `~u${FILE}`,
      '~:session-id': `~u${U(92)}`,
      '~:revn': 3,
      '~:vern': 0,
      '~:features': { '~#set': ['components/v2'] },
      '~:changes': [],
    });
  });

  it('sends commits as changes-with-metadata', () => {
    const t = JSON.parse(
      encodeUpdateFileBody(
        {
          id: FILE,
          sessionId: U(92),
          revn: 0,
          vern: 0,
          changesWithMetadata: [
            {
              changes: [{ type: 'del-page', id: PAGE }],
              commitId: U(93),
              hintOrigin: 'penpot-tools',
            },
          ],
        },
        { verbose: true },
      ),
    );
    expect(t['~:changes-with-metadata']).toEqual([
      {
        '~:changes': [{ '~:type': '~:del-page', '~:id': `~u${PAGE}` }],
        '~:commit-id': `~u${U(93)}`,
        '~:hint-origin': '~:penpot-tools',
      },
    ]);
  });

  it('writes compact Transit (cache codes) that reads back like the verbose form', () => {
    const body = {
      id: FILE,
      sessionId: U(92),
      revn: 0,
      vern: 0,
      changes: [
        { type: 'mov-page', id: PAGE, index: 1 },
        { type: 'mov-page', id: PAGE, index: 2 },
      ] as Change[],
    };
    const compact = encodeUpdateFileBody(body);
    expect(compact.startsWith('["^ ","~:id"')).toBe(true);
    expect(compact).toContain('"^');
    const lossless = { keywords: 'object', uuids: 'object', maps: 'map' } as const;
    expect(parse(compact, lossless)).toEqual(
      parse(encodeUpdateFileBody(body, { verbose: true }), lossless),
    );
  });
});

describe('add-obj', () => {
  it('sends a shape record with typed geometry, enums, ids and maps', () => {
    const cellId = U(5);
    const obj = base(U(1), 'frame', {
      shapes: [U(2)],
      fills: [
        { fillColor: '#ff0000', fillOpacity: 1, fillColorRefId: U(3), fillColorRefFile: FILE },
      ],
      strokes: [
        { strokeColor: '#000000', strokeStyle: 'dashed', strokeAlignment: 'inner', strokeWidth: 2 },
      ],
      blendMode: 'multiply',
      layout: 'grid',
      layoutGridDir: 'row',
      layoutGridRows: [{ type: 'flex', value: 1 }],
      layoutGridCells: {
        [cellId]: {
          id: cellId,
          row: 1,
          rowSpan: 1,
          column: 1,
          columnSpan: 1,
          position: 'area',
          areaName: 'hero',
          shapes: [U(2)],
        },
      },
      layoutPadding: { p1: 1, p2: 2, p3: 3, p4: 4 },
      appliedTokens: { strokeWidth: 'w.s', r1: 'radius.m' },
      shadow: [
        {
          style: 'drop-shadow',
          offsetX: 1,
          offsetY: 2,
          blur: 3,
          spread: 0,
          hidden: false,
          color: { color: '#000000', opacity: 0.2 },
        },
      ],
      pluginData: { 'my-plugin': { someKey: 'v' }, camelNs: { k: 'v' } },
    });
    const c = first([
      {
        type: 'add-obj',
        id: U(1),
        pageId: PAGE,
        frameId: ROOT_ID,
        parentId: ROOT_ID,
        obj,
      } as unknown as Change,
    ]);
    expect(c['~:type']).toBe('~:add-obj');
    expect(c['~:frame-id']).toBe(`~u${ROOT_ID}`);
    const s = c['~:obj']['~#shape'];
    expect(s['~:type']).toBe('~:frame');
    expect(s['~:selrect']).toEqual({
      '~#rect': {
        '~:x': 0,
        '~:y': 0,
        '~:width': 10,
        '~:height': 10,
        '~:x1': 0,
        '~:y1': 0,
        '~:x2': 10,
        '~:y2': 10,
      },
    });
    expect(s['~:points'][1]).toEqual({ '~#point': { '~:x': 10, '~:y': 0 } });
    expect(s['~:transform-inverse']).toEqual({
      '~#matrix': { '~:a': 1, '~:b': 0, '~:c': 0, '~:d': 1, '~:e': 0, '~:f': 0 },
    });
    expect(s['~:shapes']).toEqual([`~u${U(2)}`]);
    expect(s['~:fills'][0]).toEqual({
      '~:fill-color': '#ff0000',
      '~:fill-opacity': 1,
      '~:fill-color-ref-id': `~u${U(3)}`,
      '~:fill-color-ref-file': `~u${FILE}`,
    });
    expect(s['~:strokes'][0]).toMatchObject({
      '~:stroke-style': '~:dashed',
      '~:stroke-alignment': '~:inner',
    });
    expect(s['~:blend-mode']).toBe('~:multiply');
    expect(s['~:layout']).toBe('~:grid');
    expect(s['~:layout-grid-rows']).toEqual([{ '~:type': '~:flex', '~:value': 1 }]);
    expect(s['~:layout-grid-cells']).toEqual({
      [`~u${cellId}`]: {
        '~:id': `~u${cellId}`,
        '~:row': 1,
        '~:row-span': 1,
        '~:column': 1,
        '~:column-span': 1,
        '~:position': '~:area',
        '~:area-name': 'hero',
        '~:shapes': [`~u${U(2)}`],
      },
    });
    expect(s['~:applied-tokens']).toEqual({ '~:stroke-width': 'w.s', '~:r1': 'radius.m' });
    // shadow :id is required-but-nullable in Penpot: sent as nil when absent.
    expect(s['~:shadow'][0]).toMatchObject({
      '~:id': null,
      '~:style': '~:drop-shadow',
      '~:offset-x': 1,
    });
    // plugin data: keyword namespace kept as written (it is data), string keys inside.
    expect(s['~:plugin-data']).toEqual({
      '~:my-plugin': { someKey: 'v' },
      '~:camelNs': { k: 'v' },
    });
  });

  it('keeps text content strings and types typography refs', () => {
    const content = {
      type: 'root',
      children: [
        {
          type: 'paragraph-set',
          children: [
            {
              type: 'paragraph',
              textAlign: 'center',
              children: [
                {
                  text: 'Hi',
                  fontFamily: 'Inter',
                  fontSize: '14',
                  typographyRefId: U(7),
                  fills: [{ fillColor: '#111111' }],
                },
              ],
            },
          ],
        },
      ],
    };
    const c = first([
      {
        type: 'add-obj',
        id: U(1),
        pageId: PAGE,
        frameId: ROOT_ID,
        obj: base(U(1), 'text', { content, growType: 'auto-width' }),
      } as unknown as Change,
    ]);
    const s = c['~:obj']['~#shape'];
    expect(s['~:grow-type']).toBe('~:auto-width');
    const leaf = s['~:content']['~:children'][0]['~:children'][0]['~:children'][0];
    expect(s['~:content']['~:type']).toBe('root');
    expect(s['~:content']['~:children'][0]['~:children'][0]['~:text-align']).toBe('center');
    expect(leaf).toEqual({
      '~:text': 'Hi',
      '~:font-family': 'Inter',
      '~:font-size': '14',
      '~:typography-ref-id': `~u${U(7)}`,
      '~:fills': [{ '~:fill-color': '#111111' }],
    });
  });

  it('sends path segments as path-data bytes; an SVG string may stay (Penpot decodes add-obj)', () => {
    const segs = [
      { command: 'move-to', params: { x: 0, y: 0 } },
      { command: 'curve-to', params: { x: 10, y: 10, c1x: 1, c1y: 2, c2x: 3, c2y: 4 } },
      { command: 'close-path', params: {} },
    ];
    const obj = (content: unknown) => base(U(1), 'path', { content });
    const add = (content: unknown) =>
      first([
        {
          type: 'add-obj',
          id: U(1),
          pageId: PAGE,
          frameId: ROOT_ID,
          obj: obj(content),
        } as unknown as Change,
      ])['~:obj']['~#shape']['~:content'];
    const bytes = add(segs)['~#penpot/path-data'] as string;
    expect(bytes.startsWith('~b')).toBe(true);
    expect(pathDataToString(Buffer.from(bytes.slice(2), 'base64'))).toBe(
      'M0.0,0.0C1.0,2.0,3.0,4.0,10.0,10.0Z',
    );
    expect(add('M0,0 L10,0 Z')['~#penpot/path-data']).toBeDefined();
    expect(add('M0 0 A 5 5 0 0 1 10 10')).toBe('M0 0 A 5 5 0 0 1 10 10');
  });

  it('rejects unknown shape types', () => {
    expect(() =>
      encodeUpdateFileBody({
        id: FILE,
        sessionId: U(92),
        revn: 0,
        vern: 0,
        changes: [
          {
            type: 'add-obj',
            id: U(1),
            pageId: PAGE,
            frameId: ROOT_ID,
            obj: { type: 'blob' },
          } as unknown as Change,
        ],
      }),
    ).toThrow(WireEncodeError);
  });
});

describe('undeclared attributes old files carry', () => {
  it('go back with the types Penpot stored them with', () => {
    const NS = 'app.main.data.workspace.selection/index';
    const obj = base(U(1), 'frame', {
      shapes: [],
      fillColor: '#FFFFFF',
      fillOpacity: 1,
      fillColorRefId: U(3),
      fillColorRefFile: FILE,
      strokeColorRefId: 'not-a-uuid',
      fillColorGradient: {
        type: 'linear',
        startX: 0,
        startY: 0,
        endX: 1,
        endY: 1,
        width: 1,
        stops: [{ color: '#000000', offset: 0 }],
      },
      strokeStyle: 'none',
      strokeAlignment: 'center',
      rx: 4,
      segments: [
        { x: 1, y: 2 },
        { x: 3, y: 4 },
      ],
      [NS]: 2,
    });
    const s = first([
      {
        type: 'add-obj',
        id: U(1),
        pageId: PAGE,
        frameId: ROOT_ID,
        parentId: ROOT_ID,
        obj,
      } as unknown as Change,
    ])['~:obj']['~#shape'];
    expect(s['~:fill-color']).toBe('#FFFFFF');
    expect(s['~:fill-opacity']).toBe(1);
    expect(s['~:fill-color-ref-id']).toBe(`~u${U(3)}`);
    expect(s['~:fill-color-ref-file']).toBe(`~u${FILE}`);
    // a value that does not fit the old type goes as it was read
    expect(s['~:stroke-color-ref-id']).toBe('not-a-uuid');
    expect(s['~:fill-color-gradient']['~:type']).toBe('~:linear');
    expect(s['~:stroke-style']).toBe('~:none');
    expect(s['~:stroke-alignment']).toBe('~:center');
    expect(s['~:rx']).toBe(4);
    expect(s['~:segments']).toEqual([
      { '~#point': { '~:x': 1, '~:y': 2 } },
      { '~#point': { '~:x': 3, '~:y': 4 } },
    ]);
    expect(s[`~:${NS}`]).toBe(2);
  });

  it('mod-obj sends them typed too', () => {
    const c = first([
      modObj(U(1), [
        { type: 'set', attr: 'strokeStyle', val: 'none' },
        { type: 'set', attr: 'fillColorRefId', val: U(3) },
      ]),
    ]);
    expect(ops(c).map((o) => o['~:val'])).toEqual(['~:none', `~u${U(3)}`]);
  });
});

describe('mod-obj', () => {
  const rectAdd = {
    type: 'add-obj',
    id: U(1),
    pageId: PAGE,
    frameId: ROOT_ID,
    obj: base(U(1), 'rect'),
  } as unknown as Change;

  it('kebab-cases attr as a keyword and types each value from the attr schema', () => {
    const c = first([
      modObj(U(1), [
        { type: 'set', attr: 'growType', val: 'auto-height' },
        { type: 'set', attr: 'layoutFlexDir', val: 'row-reverse' },
        { type: 'set', attr: 'layoutItemHSizing', val: 'fill' },
        { type: 'set', attr: 'blendMode', val: 'screen' },
        { type: 'set', attr: 'constraintsH', val: 'leftright' },
        {
          type: 'set',
          attr: 'strokes',
          val: [
            {
              strokeColor: '#000000',
              strokeStyle: 'dotted',
              strokeAlignment: 'outer',
              strokeCapEnd: 'round',
            },
          ],
        },
        { type: 'set', attr: 'transform', val: ident },
        { type: 'set', attr: 'points', val: [{ x: 1, y: 2 }] },
        { type: 'set', attr: 'appliedTokens', val: { fill: 'color.primary' } },
        { type: 'set', attr: 'touched', val: ['fill-group'] },
        {
          type: 'set',
          attr: 'blur',
          val: { id: U(4), type: 'layer-blur', value: 4, hidden: false },
        },
        { type: 'set', attr: 'exports', val: [{ type: 'png', scale: 2, suffix: '@2x' }] },
        { type: 'set', attr: 'r1', val: null, ignoreTouched: true },
      ]),
    ]);
    const o = ops(c);
    expect(o.map((x) => x['~:attr'])).toEqual([
      '~:grow-type',
      '~:layout-flex-dir',
      '~:layout-item-h-sizing',
      '~:blend-mode',
      '~:constraints-h',
      '~:strokes',
      '~:transform',
      '~:points',
      '~:applied-tokens',
      '~:touched',
      '~:blur',
      '~:exports',
      '~:r1',
    ]);
    expect(o.every((x) => x['~:type'] === '~:set')).toBe(true);
    expect(o.slice(0, 5).map((x) => x['~:val'])).toEqual([
      '~:auto-height',
      '~:row-reverse',
      '~:fill',
      '~:screen',
      '~:leftright',
    ]);
    expect(o[5]!['~:val']).toEqual([
      {
        '~:stroke-color': '#000000',
        '~:stroke-style': '~:dotted',
        '~:stroke-alignment': '~:outer',
        '~:stroke-cap-end': '~:round',
      },
    ]);
    expect(o[6]!['~:val']).toHaveProperty('~#matrix');
    expect(o[7]!['~:val']).toEqual([{ '~#point': { '~:x': 1, '~:y': 2 } }]);
    expect(o[8]!['~:val']).toEqual({ '~:fill': 'color.primary' });
    expect(o[9]!['~:val']).toEqual({ '~#set': ['~:fill-group'] });
    expect(o[10]!['~:val']).toEqual({
      '~:id': `~u${U(4)}`,
      '~:type': '~:layer-blur',
      '~:value': 4,
      '~:hidden': false,
    });
    expect(o[11]!['~:val']).toEqual([{ '~:type': '~:png', '~:scale': 2, '~:suffix': '@2x' }]);
    expect(o[12]).toEqual({
      '~:type': '~:set',
      '~:attr': '~:r1',
      '~:val': null,
      '~:ignore-touched': true,
    });
  });

  it('types content by the shape type (known, added in the batch, or inferred)', () => {
    const pathStr = 'M0.0,0.0L10.5,0.0L10.5,10.0Z';
    // inferred: no type known
    const inferred = ops(
      first([modObj(U(1), [{ type: 'set', attr: 'content', val: pathStr }])]),
    )[0]!;
    expect(inferred['~:val']).toHaveProperty('~#penpot/path-data');
    // known through the lookup
    const known = ops(
      first([modObj(U(1), [{ type: 'set', attr: 'content', val: pathStr }])], {
        shapeType: () => 'path',
      }),
    )[0]!;
    const b64 = known['~:val']['~#penpot/path-data'].slice(2);
    expect(pathDataToString(Buffer.from(b64, 'base64'))).toBe(pathStr);
    // a rect has no content: left untyped (validateChanges reports it)
    const rect = tree([rectAdd, modObj(U(1), [{ type: 'set', attr: 'content', val: pathStr }])])[
      '~:changes'
    ][1];
    expect(ops(rect)[0]!['~:val']).toBe(pathStr);
  });

  it('a type change (rect → path) types the values after it as the new type', () => {
    const pathStr = 'M0.0,0.0L10.5,0.0L10.5,10.0Z';
    const change = tree([
      rectAdd,
      modObj(U(1), [
        { type: 'set', attr: 'type', val: 'path' },
        { type: 'set', attr: 'content', val: pathStr },
      ]),
    ])['~:changes'][1];
    expect(ops(change)[0]!['~:val']).toBe('~:path');
    expect(ops(change)[1]!['~:val']).toHaveProperty('~#penpot/path-data');
  });

  it('falls back to assign for SVG paths it cannot parse (Penpot decodes assign values)', () => {
    const arc = 'M0 0 A 5 5 0 0 1 10 10';
    const o = ops(
      first([modObj(U(1), [{ type: 'set', attr: 'content', val: arc, ignoreTouched: true }])], {
        shapeType: () => 'path',
      }),
    );
    expect(o).toEqual([
      { '~:type': '~:assign', '~:value': { '~:content': arc }, '~:ignore-touched': true },
    ]);
  });

  it('encodes assign, set-touched and set-remote-synced', () => {
    const o = ops(
      first([
        modObj(U(1), [
          {
            type: 'assign',
            value: { growType: 'fixed', selrect: base(U(1), 'rect').selrect, hidden: null },
          },
          { type: 'set-touched', touched: ['geometry-group', 'fill-group'] },
          { type: 'set-touched', touched: null },
          { type: 'set-remote-synced', remoteSynced: true },
        ]),
      ]),
    );
    expect(o[0]).toEqual({
      '~:type': '~:assign',
      '~:value': {
        '~:grow-type': '~:fixed',
        '~:selrect': { '~#rect': expect.objectContaining({ '~:x2': 10 }) },
        '~:hidden': null,
      },
    });
    expect(o[1]).toEqual({
      '~:type': '~:set-touched',
      '~:touched': { '~#set': ['~:geometry-group', '~:fill-group'] },
    });
    expect(o[2]).toEqual({ '~:type': '~:set-touched', '~:touched': null });
    expect(o[3]).toEqual({ '~:type': '~:set-remote-synced', '~:remote-synced': true });
  });

  it('accepts kebab attrs coming back from Penpot (lagged changes)', () => {
    const o = ops(
      first([modObj(U(1), [{ type: 'set', attr: 'applied-tokens', val: { r1: 'r.m' } }])]),
    );
    expect(o[0]).toEqual({
      '~:type': '~:set',
      '~:attr': '~:applied-tokens',
      '~:val': { '~:r1': 'r.m' },
    });
  });
});

describe('other changes', () => {
  it('types shape ids of mov-objects and reorder-children', () => {
    const t = tree([
      {
        type: 'mov-objects',
        pageId: PAGE,
        parentId: ROOT_ID,
        shapes: [U(1), U(2)],
        index: 0,
        afterShape: U(3),
      },
      { type: 'reorder-children', pageId: PAGE, parentId: ROOT_ID, shapes: [U(2), U(1)] },
    ]);
    expect(t['~:changes'][0]).toEqual({
      '~:type': '~:mov-objects',
      '~:page-id': `~u${PAGE}`,
      '~:parent-id': `~u${ROOT_ID}`,
      '~:shapes': [`~u${U(1)}`, `~u${U(2)}`],
      '~:index': 0,
      '~:after-shape': `~u${U(3)}`,
    });
    expect(t['~:changes'][1]['~:shapes']).toEqual([`~u${U(2)}`, `~u${U(1)}`]);
  });

  it('sends add-page with a fully typed page', () => {
    const root = base(ROOT_ID, 'frame', { name: 'Root Frame', shapes: [U(1)] });
    const r = base(U(1), 'path', { content: 'M0.0,0.0L1.0,1.0' });
    const guideId = U(8);
    const c = first([
      {
        type: 'add-page',
        page: {
          id: PAGE,
          name: 'P',
          objects: { [ROOT_ID]: root, [U(1)]: r },
          guides: { [guideId]: { id: guideId, axis: 'x', position: 10 } },
        },
      } as unknown as Change,
    ]);
    const p = c['~:page'];
    expect(p['~:id']).toBe(`~u${PAGE}`);
    expect(Object.keys(p['~:objects'])).toEqual([`~u${ROOT_ID}`, `~u${U(1)}`]);
    expect(p['~:objects'][`~u${U(1)}`]['~#shape']['~:content']).toHaveProperty(
      '~#penpot/path-data',
    );
    expect(p['~:guides'][`~u${guideId}`]).toEqual({
      '~:id': `~u${guideId}`,
      '~:axis': '~:x',
      '~:position': 10,
    });
  });

  it('types tokens: keywords, sets, ordered token maps with full token records', () => {
    const t = tree([
      {
        type: 'set-token',
        setId: U(1),
        tokenId: U(2),
        attrs: { id: U(2), name: 'c.p', type: 'border-radius', value: '4' },
      },
      {
        type: 'set-token-set',
        id: U(1),
        attrs: {
          id: U(1),
          name: 'Brand/Light',
          tokens: {
            'c.p': {
              id: U(2),
              name: 'c.p',
              type: 'color',
              value: '#fff',
              description: 'd',
              modifiedAt: '2026-01-01T00:00:00.000Z',
            },
            'c.a': { id: U(3), name: 'c.a', type: 'color', value: '#000' },
          },
        },
      },
      {
        type: 'set-token-theme',
        id: U(4),
        attrs: { id: U(4), name: 'Light', group: 'Mode', sets: ['Brand/Light'] },
      },
      { type: 'set-tokens-status', themeIds: [U(4)], setIds: [U(1)] },
      { type: 'set-own-tokens-status', themeIds: null, setIds: [U(1)] },
      {
        type: 'move-token-set',
        fromPath: ['Brand', 'Light'],
        toPath: ['Light'],
      } as unknown as Change,
    ]);
    const [token, set, theme, status, own, move] = t['~:changes'];
    expect(token['~:attrs']['~:type']).toBe('~:border-radius');
    const tokens = set['~:attrs']['~:tokens']['~#ordered-map'];
    expect(tokens.map((e: unknown[]) => e[0])).toEqual(['c.p', 'c.a']);
    expect(tokens[0][1]).toEqual({
      '~#penpot/token': {
        '~:description': 'd',
        '~:modified-at': `~m${Date.parse('2026-01-01T00:00:00.000Z')}`,
        '~:id': `~u${U(2)}`,
        '~:name': 'c.p',
        '~:type': '~:color',
        '~:value': '#fff',
      },
    });
    // defaults Penpot requires on a record inside a set
    expect(tokens[1][1]['~#penpot/token']).toMatchObject({
      '~:description': '',
      '~:modified-at': expect.stringMatching(/^~m\d+$/),
    });
    expect(theme['~:attrs']['~:sets']).toEqual({ '~#set': ['Brand/Light'] });
    expect(status).toEqual({
      '~:type': '~:set-tokens-status',
      '~:theme-ids': { '~#set': [`~u${U(4)}`] },
      '~:set-ids': { '~#set': [`~u${U(1)}`] },
    });
    expect(own['~:theme-ids']).toBeNull();
    expect(move).toEqual({
      '~:type': '~:move-token-set',
      '~:from-path': ['Brand', 'Light'],
      '~:to-path': ['Light'],
      '~:before-path': null,
      '~:before-group': null,
    });
  });

  it('writes Penpot keys that kebab-casing cannot produce', () => {
    const c = first([
      { type: 'del-component', id: U(1), skipUndelete: true, delta: { x: 1, y: 2 } },
    ]);
    expect(c).toEqual({
      '~:type': '~:del-component',
      '~:id': `~u${U(1)}`,
      '~:delta': { '~#point': { '~:x': 1, '~:y': 2 } },
      '~:skip-undelete?': true,
    });
  });

  it('types library items, plugin data and misc changes', () => {
    const t = tree([
      {
        type: 'add-color',
        color: { id: U(1), name: 'Red', color: '#ff0000', opacity: 1, modifiedAt: 0 },
      },
      {
        type: 'add-typography',
        typography: {
          id: U(2),
          name: 'Body',
          fontId: 'sourcesanspro',
          fontFamily: 'sourcesanspro',
          fontVariantId: 'regular',
          fontSize: '14',
          fontWeight: '400',
          fontStyle: 'normal',
          lineHeight: '1.2',
          letterSpacing: '0',
          textTransform: 'none',
        },
      },
      {
        type: 'set-plugin-data',
        objectType: 'shape',
        objectId: U(3),
        pageId: PAGE,
        namespace: 'my-plugin',
        key: 'k',
        value: 'v',
      },
      { type: 'fix-obj', id: U(3), pageId: PAGE, fix: 'broken-children' },
      {
        type: 'set-default-grid',
        pageId: PAGE,
        gridType: 'column',
        params: { color: { color: '#000000', opacity: 0.1 }, type: 'stretch' },
      },
    ] as Change[]);
    const [color, typo, plugin, fix, grid] = t['~:changes'];
    expect(color['~:color']).toEqual({
      '~:id': `~u${U(1)}`,
      '~:name': 'Red',
      '~:color': '#ff0000',
      '~:opacity': 1,
      '~:modified-at': '~m0',
    });
    expect(typo['~:typography']).toMatchObject({
      '~:id': `~u${U(2)}`,
      '~:font-id': 'sourcesanspro',
      '~:font-variant-id': 'regular',
    });
    expect(plugin).toMatchObject({
      '~:object-type': '~:shape',
      '~:namespace': '~:my-plugin',
      '~:object-id': `~u${U(3)}`,
    });
    expect(fix['~:fix']).toBe('~:broken-children');
    expect(grid).toMatchObject({
      '~:grid-type': '~:column',
      '~:params': { '~:type': '~:stretch' },
    });
  });
});

describe('parseSvgPath', () => {
  it('parses Penpot JSON-API paths and relative / H / V commands', () => {
    expect(parseSvgPath('M0.0,0.0L10.5,0.0C1,2,3,4,5,6Z')).toEqual([
      { command: 'move-to', params: { x: 0, y: 0 } },
      { command: 'line-to', params: { x: 10.5, y: 0 } },
      { command: 'curve-to', params: { c1x: 1, c1y: 2, c2x: 3, c2y: 4, x: 5, y: 6 } },
      { command: 'close-path', params: {} },
    ]);
    expect(parseSvgPath('m10 10 h5 v5 l-5 0 z M1.5e1 0')).toEqual([
      { command: 'move-to', params: { x: 10, y: 10 } },
      { command: 'line-to', params: { x: 15, y: 10 } },
      { command: 'line-to', params: { x: 15, y: 15 } },
      { command: 'line-to', params: { x: 10, y: 15 } },
      { command: 'close-path', params: {} },
      { command: 'move-to', params: { x: 15, y: 0 } },
    ]);
    expect(parseSvgPath('M0 0 10 10')).toEqual([
      { command: 'move-to', params: { x: 0, y: 0 } },
      { command: 'line-to', params: { x: 10, y: 10 } },
    ]);
  });

  it('returns undefined for commands it does not support', () => {
    expect(parseSvgPath('M0 0 Q 1 1 2 2')).toBeUndefined();
    expect(parseSvgPath('M0 0 A 5 5 0 0 1 10 10')).toBeUndefined();
    expect(parseSvgPath('M0 0 L1')).toBeUndefined();
    expect(parseSvgPath('hello')).toBeUndefined();
  });

  it('round-trips through path-data bytes', () => {
    const segs = parseSvgPath('M1.5,2.25L3.0,4.0Z')!;
    const t = first([modObj(U(1), [{ type: 'set', attr: 'content', val: segs }])], {
      shapeType: () => 'path',
    });
    const b64 = ops(t)[0]!['~:val']['~#penpot/path-data'].slice(2);
    expect(decodePathData(Buffer.from(b64, 'base64'))).toEqual(segs);
  });
});
