import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  decode,
  encode,
  JSON_COMPAT,
  Keyword,
  kw,
  OBJECTS_MAP_TAG,
  orderedEntries,
  parse,
  stringify,
  TaggedValue,
  tagged,
  tagOf,
  toCamel,
  toKebab,
  TransitUuid,
  uuid,
  withTag,
} from './transit.ts';
import { encodePathData } from './path-data.ts';

const fixture = (name: string) =>
  readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8');

const LOSSLESS = { keywords: 'object', uuids: 'object', maps: 'map' } as const;

describe('transit decode: scalars', () => {
  it('decodes tagged scalars', () => {
    const v = decode([
      '~:frame',
      '~u08e7d139-a774-812a-8009-01b8a3df1943',
      '~m1795731723821',
      '~t2026-11-26T22:22:03.821Z',
      '~i42',
      '~i9007199254740993',
      '~n12345678901234567890',
      '~d1.5',
      '~zNaN',
      '~zINF',
      '~z-INF',
      '~bAQID',
      '~cx',
      '~~tilde',
      '~^caret',
      '~`tick',
      'plain',
    ]) as unknown[];
    expect(v[0]).toBe('frame');
    expect(v[1]).toBe('08e7d139-a774-812a-8009-01b8a3df1943');
    expect(v[2]).toEqual(new Date(1795731723821));
    expect((v[3] as Date).toISOString()).toBe('2026-11-26T22:22:03.821Z');
    expect(v[4]).toBe(42);
    expect(v[5]).toBe(9007199254740993n);
    expect(v[6]).toBe(12345678901234567890n);
    expect(v[7]).toBe(1.5);
    expect(v[8]).toBeNaN();
    expect(v[9]).toBe(Infinity);
    expect(v[10]).toBe(-Infinity);
    expect(v[11]).toEqual(new Uint8Array([1, 2, 3]));
    expect(v.slice(12)).toEqual(['x', '~tilde', '^caret', '`tick', 'plain']);
  });

  it('keeps unknown scalar tags and symbols', () => {
    const [f, sym] = decode(['~f1.50', '~$my-sym']) as TaggedValue[];
    expect(f).toEqual(new TaggedValue('f', '1.50'));
    expect(sym).toEqual(new TaggedValue('$', 'my-sym'));
    expect(stringify([f, sym])).toBe('["~f1.50","~$my-sym"]');
  });

  it('reads boolean and null map keys', () => {
    const m = decode(['^ ', '~?t', 1, '~?f', 2, '~_', 3], { maps: 'map' }) as Map<unknown, number>;
    expect([...m]).toEqual([
      [true, 1],
      [false, 2],
      [null, 3],
    ]);
  });

  it('honours keyword / uuid / instant options', () => {
    const v = decode(['~:a-b', '~uabc', '~m0'], {
      keywords: 'object',
      uuids: 'object',
      instants: 'ms',
    });
    expect(v).toEqual([new Keyword('a-b'), new TransitUuid('abc'), 0]);
    expect(decode('~m0', { instants: 'iso' })).toBe('1970-01-01T00:00:00.000Z');
  });
});

describe('transit decode: cache', () => {
  it('resolves cached map keys and keyword values', () => {
    const v = decode([
      ['^ ', '~:name', 'a', '~:type', '~:rect'],
      ['^ ', '^0', 'b', '^1', '^2'],
    ]);
    expect(v).toEqual([
      { name: 'a', type: 'rect' },
      { name: 'b', type: 'rect' },
    ]);
  });

  it('does not cache short strings or plain string values', () => {
    // "~:x" (3 chars) and "long-value" (not a key) are not cached; "~:abcd" is ^0.
    const v = decode([
      ['^ ', '~:x', 'long-value', '~:abcd', 1],
      ['^ ', '^0', 2],
    ]);
    expect(v).toEqual([{ x: 'long-value', abcd: 1 }, { abcd: 2 }]);
  });

  it('caches tags too', () => {
    const v = decode([
      ['~#set', ['~:aaaa']],
      ['^0', ['^1']],
    ]);
    expect(v).toEqual([new Set(['aaaa']), new Set(['aaaa'])]);
  });

  it('rewinds the cache after probing a 2-element array that is not tagged', () => {
    // The probe reads "~:abcd" as a possible tag; it must not shift indexes.
    expect(decode([['~:abcd', '~:efgh'], '^1'])).toEqual([['abcd', 'efgh'], 'efgh']);
  });

  it('uses two-char cache codes past index 43', () => {
    const obj = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`key-${i}`, i]));
    const wire = encode([obj, obj], { keywordKeys: false }) as unknown[][];
    expect(wire[1]![1]).toBe('^0');
    expect(wire[1]![1 + 2 * 44]).toBe('^10');
    expect(decode(wire)).toEqual([obj, obj]);
  });

  it('wraps the cache at 44*44 entries exactly like the writer', () => {
    const obj = Object.fromEntries(Array.from({ length: 2100 }, (_, i) => [`key-${i}`, i]));
    const wire = encode([obj, obj, obj], { keywordKeys: false }) as unknown[][];
    // The cache was reset during the first map, so the second one starts raw.
    expect(wire[1]![1]).toBe('key-0');
    expect(decode(wire)).toEqual([obj, obj, obj]);
  });

  it('camelCases cached keyword keys only where they are keys', () => {
    // "~:fill-color" first appears as a key, then as a keyword value via ^0.
    const v = decode(['^ ', '~:fill-color', '^0'], { camelCaseKeys: true });
    expect(v).toEqual({ fillColor: 'fill-color' });
  });

  it('keeps plugin-data namespaces as written (data, not attribute names), cached or not', () => {
    const doc = [
      '^ ',
      '~:plugin-data',
      ['^ ', '~:my-plugin', ['^ ', 'some-key', 'v'], '~:camelNs', ['^ ', 'k', 'v']],
      '~:other-attr',
      ['^ ', '~:my-plugin', 1],
      '~:shapes',
      [['^ ', '~:plugin-data', ['^ ', '^1', ['^ ', 'x', 'y']]]],
    ];
    expect(decode(doc, { camelCaseKeys: true })).toEqual({
      pluginData: { 'my-plugin': { 'some-key': 'v' }, camelNs: { k: 'v' } },
      otherAttr: { myPlugin: 1 },
      shapes: [{ pluginData: { 'my-plugin': { x: 'y' } } }],
    });
    // verbose (object) maps too
    expect(
      decode({ '~:plugin-data': { '~:my-plugin': { a: 'b' } } }, { camelCaseKeys: true }),
    ).toEqual({ pluginData: { 'my-plugin': { a: 'b' } } });
  });
});

describe('transit decode: maps and tags', () => {
  it('reads verbose maps and tagged objects', () => {
    // A tag-looking key in a multi-key map is not a tag: it keeps its wire text.
    expect(decode({ '~:a-b': 1, '~#set': 2 })).toEqual({ 'a-b': 1, '~#set': 2 });
    expect(decode({ '~#set': ['~:a', '~:b'] })).toEqual(new Set(['a', 'b']));
    expect(decode({ '~:a-b': 1 }, { camelCaseKeys: true })).toEqual({ aB: 1 });
  });

  it('decodes collections', () => {
    expect(decode(['~#list', [1, 2]])).toEqual([1, 2]);
    expect(decode(['~#set', [1, 2]], { sets: 'array' })).toEqual([1, 2]);
    expect(decode(["~#'", 'x'])).toBe('x');
    const os = decode({ '~#ordered-set': ['b', 'a'] }) as Set<string>;
    expect([...os]).toEqual(['b', 'a']);
    expect(tagOf(os)).toBe('ordered-set');
    const om = decode({
      '~#ordered-map': [
        ['z', 1],
        ['a', 2],
      ],
    });
    expect(Object.keys(om as object)).toEqual(['z', 'a']);
    // Integer-like keys keep wire order through orderedEntries.
    const nums = decode({
      '~#ordered-map': [
        ['b', 1],
        ['10', 2],
        ['2', 3],
      ],
    }) as object;
    expect(orderedEntries(nums)).toEqual([
      ['b', 1],
      ['10', 2],
      ['2', 3],
    ]);
    expect(tagOf(om)).toBe('ordered-map');
    const cm = decode(['~#cmap', [['^ ', '~:a', 1], 'v']]) as Map<unknown, unknown>;
    expect([...cm]).toEqual([[{ a: 1 }, 'v']]);
  });

  it('keeps unknown tags as TaggedValue and writes them back', () => {
    const v = decode({ '~#penpot/future-encoding': ['^ ', '~:x', 1] });
    expect(v).toBeInstanceOf(TaggedValue);
    expect((v as TaggedValue).tag).toBe('penpot/future-encoding');
    expect(encode(v, { verbose: true })).toEqual({ '~#penpot/future-encoding': { '~:x': 1 } });
  });

  it('accepts extra handlers', () => {
    const v = decode(
      { '~#point': { '~:x': 1, '~:y': 2 } },
      { handlers: { point: (p) => `P${JSON.stringify(p)}` } },
    );
    expect(v).toBe('P{"x":1,"y":2}');
  });
});

describe('transit decode: real get-file response', () => {
  const raw = fixture('get-file.transit.json');

  it('decodes records, tokens lib and tokens status', () => {
    const file = parse(raw) as Record<string, any>;
    expect(file['features']).toBeInstanceOf(Set);
    expect(file['revn']).toBe(1);
    const page = Object.values<any>(file['data']['pages-index'])[0];
    const root = page.objects['00000000-0000-0000-0000-000000000000'];
    expect(tagOf(root)).toBe('shape');
    expect(root.type).toBe('frame');
    expect(tagOf(root.transform)).toBe('matrix');
    expect(tagOf(root.selrect)).toBe('rect');
    expect(tagOf(root.points[0])).toBe('point');

    const lib = file['data']['tokens-lib'];
    expect(tagOf(lib)).toBe('penpot/tokens-lib');
    expect(Object.keys(lib.sets)).toEqual(['G-Brand', 'S-Core']);
    const light = lib.sets['G-Brand']['S-Light'];
    expect(tagOf(light)).toBe('penpot/token-set');
    expect(light.name).toBe('Brand/Light');
    const token = light.tokens['color.primary'];
    expect(tagOf(token)).toBe('penpot/token');
    expect(token).toMatchObject({ type: 'color', value: '#ff0000' });
    expect(token.id).toMatch(/^aaaaaaaa-/);
    expect(lib.themes['Mode']['Light']['sets']).toEqual(new Set(['Brand/Light', 'Core']));
    const status = file['data']['tokens-status'];
    expect(tagOf(status)).toBe('penpot/tokens-status');
    expect(status['active-theme-ids']).toEqual(new Set([lib.themes['Mode']['Light'].id]));
  });

  it('JSON_COMPAT gives the JSON API shape', () => {
    const file = parse(raw, JSON_COMPAT) as Record<string, any>;
    expect(Array.isArray(file['features'])).toBe(true);
    expect(file['modifiedAt']).toMatch(/Z$/);
    const page = Object.values<any>(file['data']['pagesIndex'])[0];
    const root = page.objects['00000000-0000-0000-0000-000000000000'];
    expect(root).toMatchObject({
      hideFillOnExport: false,
      parentId: root.id,
      fills: [{ fillColor: '#FFFFFF' }],
    });
    expect(file['data']['tokensStatus']['activeSetIds']).toHaveLength(2);
  });

  it('round-trips losslessly (decode → encode verbose = original tree)', () => {
    const original = JSON.parse(raw);
    expect(encode(decode(original, LOSSLESS), { verbose: true })).toEqual(original);
  });
});

describe('transit decode: penpot/objects-map/v2 (fdata/objects-map)', () => {
  // Captured from Penpot 2.20 (develop): a file stored with
  // `fdata/objects-map`, read with get-file in Transit and in JSON. Since
  // backend commit a474de4abf the objects-map is sent whatever features the
  // client declares; ids, names and dates sanitized.
  const raw = fixture('get-file.objects-map.transit.json');
  const json = JSON.parse(fixture('get-file.objects-map.json')) as Record<string, any>;

  it('the fixture really carries an objects-map', () => {
    expect(raw).toContain(`"~#${OBJECTS_MAP_TAG}"`);
  });

  it('JSON_COMPAT decodes it to exactly the JSON API data', () => {
    const file = parse(raw, JSON_COMPAT) as Record<string, any>;
    expect(file['data']).toEqual(json['data']);
    const page = Object.values<any>(file['data']['pagesIndex'])[0];
    const shapes = Object.values<any>(page.objects);
    expect(shapes.map((s) => s.name).sort()).toEqual(['Bg', 'Card', 'Line', 'Root Frame', 'Title']);
    // Escaped strings inside the nested documents come back unescaped.
    const title = shapes.find((s) => s.name === 'Title');
    expect(title.content.children[0].children[0].children[0].text).toBe('~escaped ^text');
    // Path content inside the nested document goes through the path-data handler.
    expect(typeof shapes.find((s) => s.name === 'Line').content).toBe('string');
  });

  it('default options: plain id → shape object, records tagged', () => {
    const file = parse(raw) as Record<string, any>;
    const page = Object.values<any>(file['data']['pages-index'])[0];
    expect(page.objects).not.toBeInstanceOf(TaggedValue);
    const root = page.objects['00000000-0000-0000-0000-000000000000'];
    expect(tagOf(root)).toBe('shape');
    expect(tagOf(root.selrect)).toBe('rect');
    expect(root['parent-id']).toBe('00000000-0000-0000-0000-000000000000');
  });

  it('maps: map gives a Map keyed like the payload', () => {
    const file = parse(raw, LOSSLESS) as Map<unknown, any>;
    const data = file.get(kw('data')) ?? [...file].find(([k]) => String(k) === ':data')![1];
    const pages = [...data].find(([k]: [unknown]) => String(k) === ':pages-index')[1];
    const page = [...pages.values()][0];
    const objects = [...page].find(([k]: [unknown]) => String(k) === ':objects')[1];
    expect(objects).toBeInstanceOf(Map);
    expect(objects.size).toBe(5);
    const root = [...objects].find(
      ([k]) => String(k) === '00000000-0000-0000-0000-000000000000',
    )![1];
    expect(tagOf(root)).toBe('shape');
  });

  it('each nested document has its own cache and leaves the outer one intact', () => {
    // Inside, `^1` is the nested `~:name` key. Outside, after the map, `^0`
    // must still be the outer `~:objects` and `^1` the objects-map tag.
    const inner = JSON.stringify(['~#shape', ['^ ', '~:name', 'A', '~:type', '~:rect', '^1', 'B']]);
    const tree = [
      '^ ',
      '~:objects',
      ['~#penpot/objects-map/v2', ['^ ', '~u1', inner, '~u2', null]],
      '~:other',
      '^0',
      '~:again',
      ['^1', ['^ ']],
    ];
    const out = decode(tree) as Record<string, any>;
    expect(out['objects']['1']).toMatchObject({ name: 'B', type: 'rect' });
    expect(out['objects']['2']).toBeNull();
    expect(out['other']).toBe('objects');
    expect(out['again']).toEqual({});
  });
});

describe('transit encode', () => {
  it('reproduces a compact update-file body Penpot accepted, byte for byte', () => {
    // Minified: the fixture file itself may be pretty-printed by the formatter.
    const raw = JSON.stringify(JSON.parse(fixture('update-file-tokens.compact.json')));
    const v = parse(raw, LOSSLESS);
    expect(stringify(v)).toBe(raw);
  });

  it('writes keywords, uuids, sets and kebab keys with the cache', () => {
    const out = encode({
      type: kw('set-token'),
      setId: uuid('u1'),
      ':raw-key': 1,
      tags: new Set([kw('fill-group')]),
      list: [kw('fill-group')],
    });
    expect(out).toEqual([
      '^ ',
      '~:type',
      '~:set-token',
      '~:set-id',
      '~uu1',
      '~:raw-key',
      1,
      '~:tags',
      ['~#set', ['~:fill-group']],
      '~:list',
      // `~#set` (^5) is written before `~:fill-group`, so the keyword is ^6.
      ['^6'],
    ]);
  });

  it('caches a tag before the contents of its value (reader order)', () => {
    // Regression: the tag took its cache code after its value's strings, so
    // Penpot resolved later `^` codes to the wrong keys.
    const point = (x: number) => withTag('point', { x, y: 0 });
    const value = {
      selrect: withTag('rect', { x: 0, width: 10 }),
      points: [point(1), point(2), point(3)],
      transform: withTag('matrix', { a: 1, b: 0 }),
      transformInverse: withTag('matrix', { a: 1, b: 0 }),
      tags: new Set([kw('fill-group')]),
      again: [kw('fill-group'), kw('point')],
    };
    const compact = stringify(value);
    expect(compact).toContain('"^');
    expect(parse(compact, LOSSLESS)).toEqual(parse(stringify(value, { verbose: true }), LOSSLESS));
  });

  it('escapes strings and quotes top-level scalars', () => {
    expect(encode(['~a', '^b', '`c', 'ok'])).toEqual(['~~a', '~^b', '~`c', 'ok']);
    expect(encode('x')).toEqual(["~#'", 'x']);
    expect(encode(kw('a'), { verbose: true })).toEqual({ "~#'": '~:a' });
  });

  it('writes numbers, dates, bytes and bigints', () => {
    expect(encode([1, 1.5, 2 ** 60, 5n, NaN, new Date(5), new Uint8Array([1, 2, 3])])).toEqual([
      1,
      1.5,
      '~i1152921504606846976',
      '~n5',
      '~zNaN',
      '~m5',
      '~bAQID',
    ]);
  });

  it('uses Map for string keys and cmap for composite keys', () => {
    expect(encode(new Map([['S-Core', 1]]))).toEqual(['^ ', 'S-Core', 1]);
    expect(encode(new Map([[[1], 'v']]))).toEqual(['~#cmap', [[1], 'v']]);
    expect(encode({ a: 1 }, { keywordKeys: false, verbose: true })).toEqual({ a: 1 });
  });

  it('writes records with their tag', () => {
    const shape = withTag('shape', { id: uuid('x'), transform: withTag('matrix', { a: 1 }) });
    expect(encode(shape, { verbose: true })).toEqual({
      '~#shape': { '~:id': '~ux', '~:transform': { '~#matrix': { '~:a': 1 } } },
    });
    expect(
      encode(tagged('penpot/path-data', encodePathData([{ command: 'close-path', params: {} }]))),
    ).toEqual(['~#penpot/path-data', '~bBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==']);
  });
});

describe('key conversion', () => {
  it('matches the JSON API rules', () => {
    expect(toCamel('layout-item-h-sizing')).toBe('layoutItemHSizing');
    expect(toCamel('skip-undelete?')).toBe('skipUndelete');
    expect(toCamel('r1')).toBe('r1');
    expect(toKebab('layoutItemHSizing')).toBe('layout-item-h-sizing');
    expect(toKebab('x1')).toBe('x1');
    expect(toKebab('fillColorRefId')).toBe('fill-color-ref-id');
  });
});
