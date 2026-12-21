import { describe, expect, it } from 'vitest';
import { checkOps, OP_SPECS, opNames, opsHelp, signature, type OpsTool } from './op-specs.ts';

describe('op specs', () => {
  it('a wrong type names the op index, the field and the expected shape', () => {
    const errs = checkOps('tokens', [
      { op: 'create-set', name: 'Core' },
      { op: 'create-set', name: 'Appearance/Light' },
      {
        op: 'create-theme',
        name: 'Light',
        sets: { Core: 'enabled', 'Appearance/Light': 'enabled' },
      },
    ]);
    expect(errs[0]).toBe('op #2 create-theme: sets must be an array of set names, got object');
    // the op's fields follow, once per op with a problem
    expect(errs[1]).toMatch(/^create-theme takes \{name: str, group\?: str, sets\?: \[set names\]/);
    expect(errs).toHaveLength(2);
  });

  it('unknown fields, missing required fields, bad enums, primitives quoted', () => {
    const errs = checkOps('edit', [
      { op: 'rename', ids: 'a', nmae: 'x' },
      { op: 'reorder', ids: 'a', to: 'top' },
      { op: 'move', ids: 'a', dx: '10' },
    ]);
    expect(errs).toContain('op #0 rename: unknown field nmae');
    expect(errs).toContain('op #0 rename: missing name (a string)');
    expect(errs).toContain(
      'op #1 reorder: to must be one of "front", "back", "forward", "backward", got string "top"',
    );
    expect(errs).toContain('op #2 move: dx must be a number, got string "10"');
  });

  it('targets: required, exclusive; one-of groups', () => {
    expect(checkOps('edit', [{ op: 'hide' }])).toContain(
      'op #0 hide: needs ids or selector (the layers it acts on)',
    );
    expect(checkOps('edit', [{ op: 'hide', ids: 'a', selector: { name: 'A' } }])).toContain(
      'op #0 hide: give only one of ids, selector (got ids, selector)',
    );
    expect(checkOps('components', [{ op: 'switch-variant', id: 'a', value: 'On' }])[0]).toBe(
      'op #0 switch-variant: needs property or pos',
    );
    // link-matching works on the whole page without a target
    expect(checkOps('tokens', [{ op: 'link-matching' }])).toEqual([]);
    // apply takes ids and a selector together (their union)
    expect(
      checkOps('tokens', [{ op: 'apply', ids: ['a'], selector: { name: 'B' }, token: 't' }]),
    ).toEqual([]);
  });

  it('checks nested token inputs and selectors', () => {
    const errs = checkOps('tokens', [
      { op: 'create-set', name: 'S', tokens: [{ name: 'a', type: 'color' }, 'b'] },
      { op: 'apply', selector: { nam: 'x' }, token: 't' },
    ]);
    expect(errs).toContain('op #0 create-set: missing tokens[0].value (a value)');
    expect(errs).toContain('op #0 create-set: tokens[1] must be an object, got string "b"');
    expect(errs.some((e) => e.startsWith('op #1 apply: selector: unknown key "nam"'))).toBe(true);
  });

  it('an op that is not an object or not known lists the valid ops', () => {
    expect(checkOps('pages', [{ op: 'rename-page', pageId: 'p' }, 3])).toEqual([
      'op #0: unknown op string "rename-page"; pages ops: create rename duplicate delete move set-background add-guide update-guide remove-guide set-plugin-data create-file rename-file duplicate-file move-file delete-file restore-file save-version restore-version rename-version delete-version lock-version unlock-version create-project rename-project restore-project pin-project unpin-project delete-project create-team rename-team delete-team delete-font',
      'op #1: must be an object {op, …}, got number 3',
    ]);
  });

  it('valid calls of every tool pass', () => {
    const ok: Array<[OpsTool, unknown[]]> = [
      [
        'edit',
        [
          { op: 'set', selector: { type: 'text' }, props: { opacity: 0.5 } },
          { op: 'reparent', ids: ['a', '$0'], parent: 'root', index: -1 },
          { op: 'resize', ids: 'a', width: 10, anchor: 'center', scale: true },
          { op: 'flip', ids: 'a', axis: 'vertical' },
        ],
      ],
      [
        'components',
        [
          { op: 'create', selector: { name: 'Card' }, name: 'Card' },
          { op: 'instantiate', component: '$0', x: 0, y: 0, below: 'b' },
          { op: 'override', id: '$1', layer: 'Title', props: { text: 'Hi' } },
          { op: 'combine-as-variants', ids: ['a', 'b'], properties: ['State'] },
          { op: 'set-variant-property', component: 'Nav', property: 'State', value: 'On' },
        ],
      ],
      [
        'tokens',
        [
          {
            op: 'create-set',
            name: 'Core',
            tokens: [{ name: 'space.4', type: 'spacing', value: 16 }],
          },
          { op: 'create-theme', name: 'Light', group: 'Mode', sets: ['Core'], active: true },
          { op: 'move-set', set: 'Core', before: null },
          { op: 'import-dtcg', json: '{}', format: 'multi' },
          { op: 'unapply', ids: 'a', attributes: ['fill'] },
        ],
      ],
      [
        'library',
        [
          {
            op: 'add-typography',
            name: 'Body',
            fontFamily: 'Inter',
            fontSize: 16,
            fontWeight: '400',
          },
          { op: 'apply-color', color: 'Brand / Fern', selector: { type: 'rect' }, to: 'stroke' },
        ],
      ],
      [
        'pages',
        [
          { op: 'set-background', color: null },
          { op: 'duplicate', pageId: '$0' },
          { op: 'add-guide', axis: 'x', position: 24, board: 'b', color: null },
          { op: 'update-guide', id: 'g', board: null },
          { op: 'remove-guide', all: true },
          { op: 'set-plugin-data', scope: 'file', pluginData: { 'my-plugin': { k: 'v' } } },
        ],
      ],
    ];
    for (const [tool, ops] of ok) expect(checkOps(tool, ops), tool).toEqual([]);
  });

  it('help lists every op with its fields', () => {
    for (const tool of Object.keys(OP_SPECS) as OpsTool[]) {
      const help = opsHelp(tool);
      for (const op of opNames(tool)) expect(help, `${tool} ${op}`).toContain(`- ${op} {`);
    }
    expect(signature('edit', 'rename')).toBe(
      '{ids?: id|[ids], selector?: selector, name: str} (one of ids/selector)',
    );
    // expect / confirm are said once for edit and components; other tools' own confirm stays
    expect(opsHelp('edit')).toContain('also takes `expect?: num`');
    expect(signature('pages', 'delete-file')).toContain('confirm?: str');
  });
});
