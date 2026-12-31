/**
 * The text overrides of the 2.21 format. The cases are facts of Penpot's
 * `common/test/common_tests/logic/text_override_rule_test.cljc`,
 * `text_override_sync_test.cljc` and `text_touched_test.cljc` (2.21): which
 * groups an edit gives and what a synced copy shows.
 */
import { describe, expect, it } from 'vitest';
import { changedGroups, mergeOverrides, overrideGroups, textOverrides } from './text-overrides.ts';

type Rec = Record<string, any>;
type Run = string | [string, Rec];

const RED = [{ fillColor: '#ff0000', fillOpacity: 1 }];
const BLUE = [{ fillColor: '#0000ff', fillOpacity: 1 }];
const BASE = {
  fontId: 'sourcesanspro',
  fontFamily: 'sourcesanspro',
  fontVariantId: 'regular',
  fontSize: '14',
  fontWeight: '400',
  fontStyle: 'normal',
  letterSpacing: '0',
  textTransform: 'none',
  textDecoration: 'none',
  fills: [{ fillColor: '#000000', fillOpacity: 1 }],
};
const BOLD = { fontWeight: '700', fontVariantId: 'bold' };
const ROBOTO = { fontFamily: 'Roboto', fontId: 'gfont-roboto' };

/** A content of paragraphs of runs; `root` / `par` add attributes to those nodes. */
function text(paragraphs: Run[][], over: { root?: Rec; par?: Rec } = {}): Rec {
  return {
    type: 'root',
    ...over.root,
    children: [
      {
        type: 'paragraph-set',
        children: paragraphs.map((runs) => ({
          type: 'paragraph',
          textAlign: 'left',
          lineHeight: '1.2',
          ...over.par,
          children: runs.map((r) =>
            typeof r === 'string' ? { ...BASE, text: r } : { ...BASE, ...r[1], text: r[0] },
          ),
        })),
      },
    ],
  };
}
const one = (...runs: Run[]) => text([runs]);
const runsOf = (content: Rec): Run[][] =>
  content['children'][0].children.map((p: Rec) =>
    p['children'].map(({ text: t, ...node }: Rec): Run => {
      const own = Object.entries(node).filter(
        ([k, v]) => JSON.stringify(v) !== JSON.stringify((BASE as Rec)[k]),
      );
      return own.length ? [t, Object.fromEntries(own)] : t;
    }),
  );
const groups = (s: Set<string>) => [...s].map((g) => g.replace('text-content-', '')).sort();

const price = one('Price: ', ['$10', BOLD]);
const hello = one('Hello world');
const helloBold = one(['Hello', BOLD], ' world');

describe('overrideGroups', () => {
  it.each<[string, Rec, Rec, string[]]>([
    ['letters typed at the end', hello, one('Hello world!!!'), ['text']],
    ['a two-style text retyped', price, one('Sale'), ['text']],
    [
      'a new line in the style before it',
      one(['Summer ', BOLD], 'sale'),
      text([[['Summer ', BOLD], 'sale'], ['Ends Sunday']]),
      ['text'],
    ],
    ['a word in bold', hello, helloBold, ['weight']],
    ['fills', hello, one(['Hello world', { fills: RED }]), ['fills']],
    ['family', hello, one(['Hello world', ROBOTO]), ['family']],
    ['size', hello, one(['Hello world', { fontSize: '18' }]), ['size']],
    ['spacing', hello, one(['Hello world', { letterSpacing: '2' }]), ['spacing']],
    ['decoration', hello, one(['Hello world', { textDecoration: 'underline' }]), ['decoration']],
    ['case', hello, one(['Hello world', { textTransform: 'uppercase' }]), ['case']],
    ['align', hello, text([['Hello world']], { par: { textAlign: 'center' } }), ['align']],
    ['direction', hello, text([['Hello world']], { par: { textDirection: 'rtl' } }), ['direction']],
    [
      'line height',
      hello,
      text([['Hello world']], { par: { lineHeight: '1.5' } }),
      ['line-height'],
    ],
    ['valign', hello, text([['Hello world']], { root: { verticalAlign: 'bottom' } }), ['valign']],
    [
      'another variant id of the same weight',
      one(['Hello world', BOLD]),
      one(['Hello world', { ...ROBOTO, fontWeight: '700', fontVariantId: '700' }]),
      ['family'],
    ],
    ['defaults written or not', hello, one(['Hello world', { fontSize: 14 }]), []],
    [
      'letters and a style',
      one('Hello ', ['world', { fills: RED }]),
      one(['Hello', BOLD], ' ', ['world!!!', { fills: RED }]),
      ['text', 'weight'],
    ],
    [
      'a style on the wrong letters',
      one(['Price', BOLD], ': ', ['$10', BOLD]),
      one(['Price: ', BOLD], '$20'),
      ['text', 'weight'],
    ],
  ])('%s', (_, main, copy, expected) => {
    expect(groups(overrideGroups(main, copy))).toEqual(expected);
  });
});

describe('changedGroups', () => {
  it.each<[string, Rec, Rec, string[]]>([
    ['a size', hello, one(['Hello world', { fontSize: '32' }]), ['size']],
    ['the letters', hello, one('Bye'), ['text']],
    ['both', hello, one(['Bye', { fontSize: '32' }]), ['size', 'text']],
    ['a new line in the same style', hello, text([['Hello world'], ['Hello world']]), ['text']],
    [
      'a new line in a new style',
      hello,
      text([['Hello world'], [['Hello world', { fontSize: '32' }]]]),
      ['size', 'text'],
    ],
    ['nothing that shows', hello, one('Hello', ' world'), []],
  ])('%s', (_, before, after, expected) => {
    expect(groups(changedGroups(before, after))).toEqual(expected);
  });
});

describe('mergeOverrides', () => {
  /** The copy after a sync: `main` is edited to `now` after the copy became `copy`. */
  const synced = (main: Rec, copy: Rec, now: Rec) =>
    runsOf(mergeOverrides(copy, now, changedGroups(main, copy)));

  it.each<[string, Rec, Rec, Rec, Run[][]]>([
    [
      'a recoloured copy takes the main’s font and size',
      hello,
      one(['Hello world', { fills: RED }]),
      one(['Hello world', { ...ROBOTO, fontSize: '18' }]),
      [[['Hello world', { ...ROBOTO, fontSize: '18', fills: RED }]]],
    ],
    [
      'a relabelled and recoloured one takes the size',
      hello,
      one(['Buy now', { fills: RED }]),
      one(['Hello world', { fontSize: '18' }]),
      [[['Buy now', { fontSize: '18', fills: RED }]]],
    ],
    [
      'a bold word takes the main’s colour',
      hello,
      helloBold,
      one(['Hello world', { fills: BLUE }]),
      [
        [
          ['Hello', { ...BOLD, fills: BLUE }],
          [' world', { fills: BLUE }],
        ],
      ],
    ],
    ['… and its letters', hello, helloBold, one('Hello there'), [[['Hello', BOLD], ' there']]],
    [
      '… on the word that replaces it',
      hello,
      helloBold,
      one('Goodbye world'),
      [[['Goodbye', BOLD], ' world']],
    ],
    [
      '… and one letter changed',
      hello,
      helloBold,
      one('Hallo world'),
      [[['Hallo', BOLD], ' world']],
    ],
    [
      'letters inserted take the colour before them',
      hello,
      one(['Hello', { fills: BLUE }], ' world'),
      one('Hellooo world'),
      [[['Hellooo', { fills: BLUE }], ' world']],
    ],
    [
      'a short label, letter by letter',
      one('OK'),
      one('O', ['K', BOLD]),
      one('Ok'),
      [['O', ['k', BOLD]]],
    ],
    [
      'letters the main lacks keep their colour',
      one('Hello'),
      one('Replaced'),
      one(['Hel', { fills: RED }], 'lo'),
      [['Replaced']],
    ],
    [
      'added letters, the main colours a word',
      hello,
      one('Hello world!!!'),
      one('Hello ', ['world', { fills: RED }]),
      [['Hello ', ['world', { fills: RED }], '!!!']],
    ],
    [
      'a new price, the main bolds another word',
      price,
      one('Price: ', ['$20', BOLD]),
      one(['Price', BOLD], ': ', ['$10', BOLD]),
      [[['Price', BOLD], ': ', ['$20', BOLD]]],
    ],
    [
      'a new line takes the main’s family',
      one(['Summer ', BOLD], 'sale'),
      text([[['Summer ', BOLD], 'sale'], ['Ends Sunday']]),
      one(['Summer ', { ...ROBOTO, ...BOLD }], ['sale', ROBOTO]),
      [
        [
          ['Summer ', { ...ROBOTO, ...BOLD }],
          ['sale', ROBOTO],
        ],
        [['Ends Sunday', ROBOTO]],
      ],
    ],
    [
      'its own family names the variant of the main’s weight',
      one(['Hello world', BOLD]),
      one(['Hello world', { ...ROBOTO, fontWeight: '700', fontVariantId: '700' }]),
      one(['Hello world', { ...BOLD, fills: BLUE }]),
      [[['Hello world', { ...ROBOTO, fontWeight: '700', fontVariantId: '700', fills: BLUE }]]],
    ],
  ])('%s', (_, main, copy, now, expected) => {
    expect(synced(main, copy, now)).toEqual(expected);
  });

  it('paragraph and root styles', () => {
    const copy = text([['Hello world']], { par: { textAlign: 'center' } });
    const now = text([[['Hello world', { fontSize: '18' }]]], {
      root: { verticalAlign: 'bottom' },
    });
    const merged: Rec = mergeOverrides(copy, now, changedGroups(hello, copy));
    expect(runsOf(merged)).toEqual([[['Hello world', { fontSize: '18' }]]]);
    expect(merged['verticalAlign']).toBe('bottom');
    expect(merged['children'][0].children[0].textAlign).toBe('center');
  });

  it('a typography goes when the copy overrides a style it sets', () => {
    const typo = { typographyRefId: 't', typographyRefFile: 'f' };
    const now = one(['Hello world', { ...typo, fontSize: '24' }]);
    const size = one(['Hello world', { fontSize: '18' }]);
    const red = one(['Hello world', { fills: RED }]);
    expect(synced(hello, size, now)[0]?.[0]).toEqual([
      'Hello world',
      { fontSize: '18', typographyRefId: null, typographyRefFile: null },
    ]);
    expect(synced(hello, red, now)[0]?.[0]).toEqual([
      'Hello world',
      { ...typo, fontSize: '24', fills: RED },
    ]);
  });
});

it('textOverrides: the groups of older files stand for what they may cover', () => {
  expect(groups(textOverrides(['content-group', 'text-content-size']))).toEqual(['size']);
  const styles = groups(textOverrides(['text-content-attribute']));
  expect(styles).toHaveLength(12);
  expect(styles).not.toContain('text');
  expect(groups(textOverrides(['text-content-structure']))).toHaveLength(13);
});
