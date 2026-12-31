import { describe, expect, it } from 'vitest';
import transit from 'transit-js';
import { extractTokenSetsFromTokensLib } from './token-sets';

const reader = transit.reader('json');

describe('extractTokenSetsFromTokensLib', () => {
  it('reads Penpot tagged Transit token libraries', () => {
    const tokensLib = reader.read(
      JSON.stringify([
        '~#penpot/tokens-lib',
        [
          '^ ',
          '~:sets',
          [
            '^ ',
            'light',
            [
              '^ ',
              '~:name',
              'Light',
              '~:tokens',
              ['^ ', 'colors', ['^ ', 'background', ['^ ', '$type', 'color', '$value', '#ffffff']]],
            ],
          ],
        ],
      ]),
    );

    expect(extractTokenSetsFromTokensLib(tokensLib)).toEqual([
      {
        id: 'set:Light',
        name: 'Light',
        css: ':root {\n    --colors-background: #ffffff;\n  }',
      },
    ]);
  });

  it('flattens Penpot ordered-map groups and builds theme CSS from selected sets', () => {
    const tokensLib = reader.read(
      JSON.stringify([
        '~#penpot/tokens-lib',
        [
          '^ ',
          '~:sets',
          [
            '~#ordered-map',
            [
              [
                'G-Tier 1 - Primitive',
                [
                  '~#ordered-map',
                  [
                    [
                      'S-Colors',
                      [
                        '~#penpot/token-set',
                        [
                          '^ ',
                          '~:name',
                          'Tier 1 - Primitive/Colors',
                          '~:tokens',
                          [
                            '~#ordered-map',
                            [['teal.600', ['^ ', '~:type', '~:color', '~:value', '#008080']]],
                          ],
                        ],
                      ],
                    ],
                  ],
                ],
              ],
              [
                'G-Tier 2 - Semantic',
                [
                  '~#ordered-map',
                  [
                    [
                      'S-Light',
                      [
                        '~#penpot/token-set',
                        [
                          '^ ',
                          '~:name',
                          'Tier 2 - Semantic/Light',
                          '~:tokens',
                          [
                            '~#ordered-map',
                            [
                              [
                                'background.surface',
                                ['^ ', '~:type', '~:color', '~:value', '{teal.600}'],
                              ],
                            ],
                          ],
                        ],
                      ],
                    ],
                  ],
                ],
              ],
            ],
          ],
          '~:themes',
          [
            '~#ordered-map',
            [
              [
                '',
                [
                  '~#ordered-map',
                  [
                    [
                      'Light',
                      [
                        '~#penpot/token-theme',
                        [
                          '^ ',
                          '~:name',
                          'Light',
                          '~:sets',
                          [
                            '^ ',
                            'Tier 1 - Primitive/Colors',
                            'Tier 1 - Primitive/Colors',
                            'Tier 2 - Semantic/Light',
                            'Tier 2 - Semantic/Light',
                          ],
                        ],
                      ],
                    ],
                  ],
                ],
              ],
            ],
          ],
          '~:active-themes',
          ['^ ', '/Light', '/Light'],
        ],
      ]),
    );

    expect(extractTokenSetsFromTokensLib(tokensLib)).toEqual([
      {
        id: 'theme:/Light',
        name: 'Light',
        css:
          ':root {\n' +
          '    --background-surface: var(--teal-600);\n' +
          '    --teal-600: #008080;\n' +
          '  }',
        active: true,
      },
    ]);
  });

  it('a later set of the library wins over an earlier one, whatever the values or the theme order', () => {
    const set = (name: string, value: string) => [
      `S-${name}`,
      [
        '~#penpot/token-set',
        [
          '^ ',
          '~:name',
          name,
          '~:tokens',
          ['~#ordered-map', [['bg', ['^ ', '~:type', '~:color', '~:value', value]]]],
        ],
      ],
    ];
    const themes = [
      'Light',
      ['~#penpot/token-theme', ['^ ', '~:name', 'Light', '~:sets', ['~#set', ['over', 'base']]]],
    ];
    const tokensLib = reader.read(
      JSON.stringify([
        '~#penpot/tokens-lib',
        [
          '^ ',
          '~:sets',
          ['~#ordered-map', [set('base', '#ffffff'), set('over', '#000000')]],
          '~:themes',
          ['~#ordered-map', [['', ['~#ordered-map', [themes]]]]],
        ],
      ]),
    );
    expect(extractTokenSetsFromTokensLib(tokensLib).map((s) => s.css)).toEqual([
      ':root {\n    --bg: #000000;\n  }',
    ]);
  });
});
