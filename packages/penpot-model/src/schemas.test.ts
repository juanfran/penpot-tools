import { describe, expect, it } from 'vitest';
import {
  assertValidChanges,
  InvalidChangesError,
  isStoredShapeAttr,
  noteStoredShapeAttrs,
  noteStoredChanges,
  forgetStoredShapeAttrs,
  undeclaredShapeAttrs,
  validateChanges,
  validateShape,
} from './schemas.ts';
import { ROOT_ID } from './changes.ts';
import { encodeUpdateFileBody } from './wire.ts';

const PAGE = '11111111-1111-4111-8111-111111111111';
const ID = '22222222-2222-4222-8222-222222222222';
const ident = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

function rect(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    type: 'rect',
    name: 'Card',
    x: 10,
    y: 20,
    width: 100,
    height: 50,
    selrect: { x: 10, y: 20, width: 100, height: 50, x1: 10, y1: 20, x2: 110, y2: 70 },
    points: [
      { x: 10, y: 20 },
      { x: 110, y: 20 },
      { x: 110, y: 70 },
      { x: 10, y: 70 },
    ],
    transform: ident,
    transformInverse: ident,
    parentId: ROOT_ID,
    frameId: ROOT_ID,
    fills: [{ fillColor: '#FF0000', fillOpacity: 1 }],
    ...overrides,
  };
}

const addRect = (obj = rect()) => ({
  type: 'add-obj',
  id: ID,
  pageId: PAGE,
  frameId: ROOT_ID,
  parentId: ROOT_ID,
  obj,
});

function errorsOf(changes: unknown[], opts?: Parameters<typeof validateChanges>[1]): string[] {
  const r = validateChanges(changes, opts);
  return r.ok ? [] : r.errors;
}

describe('validateChanges', () => {
  it('accepts a well-formed add-obj and mod-obj', () => {
    expect(
      validateChanges([
        addRect(),
        {
          type: 'mod-obj',
          id: ID,
          pageId: PAGE,
          operations: [{ type: 'set', attr: 'r1', val: 4 }],
        },
      ]),
    ).toEqual({ ok: true });
  });

  it("allows the editor's type conversions only (group ↔ bool, bool / rect / circle → path)", () => {
    const mod = (val: string) => ({
      type: 'mod-obj',
      id: ID,
      pageId: PAGE,
      operations: [
        { type: 'set', attr: 'type', val },
        { type: 'set', attr: 'content', val: 'M0,0L1,1' },
      ],
    });
    expect(errorsOf([addRect(), mod('path')])).toEqual([]);
    expect(errorsOf([addRect(), mod('text')]).join('\n')).toMatch(
      /attr type cannot be changed from rect to "text"/,
    );
    // after the type change, `content` is the bool's
    expect(errorsOf([mod('bool')], { shapeType: () => 'group' })).toEqual([]);
    expect(errorsOf([mod('bool')], { shapeType: () => 'text' }).join('\n')).toMatch(/from text/);
    // a shape of unknown type: refused
    expect(errorsOf([mod('bool')]).join('\n')).toMatch(/attr type cannot be changed to "bool"/);
  });

  it('names the change, the shape and the allowed values', () => {
    const frame = rect({ type: 'frame', shapes: [] });
    expect(
      errorsOf([
        addRect(frame as never),
        {
          type: 'mod-obj',
          id: ID,
          pageId: PAGE,
          operations: [{ type: 'set', attr: 'layoutFlexDir', val: 'rows' }],
        },
      ]),
    ).toEqual([
      'change #1 (mod-obj \'Card\'): attr layoutFlexDir: expected one of row|row-reverse|column|column-reverse, got "rows"',
    ]);
  });

  it('uses shapeName/shapeType for existing shapes', () => {
    const errs = errorsOf(
      [
        {
          type: 'mod-obj',
          id: ID,
          pageId: PAGE,
          operations: [{ type: 'set', attr: 'content', val: 'M0,0' }],
        },
      ],
      { shapeType: () => 'text', shapeName: () => 'Title' },
    );
    expect(errs[0]).toMatch(/^change #0 \(mod-obj 'Title'\): attr content: /);
    // Same value is fine for a path.
    expect(
      errorsOf(
        [
          {
            type: 'mod-obj',
            id: ID,
            pageId: PAGE,
            operations: [{ type: 'set', attr: 'content', val: 'M0,0' }],
          },
        ],
        {
          shapeType: () => 'path',
        },
      ),
    ).toEqual([]);
  });

  it('reports nested shape errors with paths', () => {
    const errs = errorsOf([
      addRect(rect({ fills: [{ fillColor: 'red' }, { fillOpacity: 1 }], points: [] })),
    ]);
    expect(errs).toContain("change #0 (add-obj 'Card'): obj.points: expected exactly 4 points");
    expect(errs).toContain(
      "change #0 (add-obj 'Card'): obj.fills[0].fillColor: expected a hex color like #RRGGBB",
    );
    expect(errs).toContain(
      "change #0 (add-obj 'Card'): obj.fills[1]: a fill needs exactly one of fillColor, fillColorGradient, fillImage",
    );
  });

  it('flags unknown attributes (typos) unless allowed', () => {
    const errs = errorsOf([
      addRect(rect({ fillColour: '#fff' })),
      {
        type: 'mod-obj',
        id: ID,
        pageId: PAGE,
        operations: [{ type: 'set', attr: 'layoutFlexDirection', val: 'row' }],
      },
    ]);
    expect(errs).toEqual([
      "change #0 (add-obj 'Card'): obj.fillColour: unknown attribute for a rect shape",
      "change #1 (mod-obj 'Card'): attr layoutFlexDirection: unknown shape attribute for a rect",
    ]);
    expect(errorsOf([addRect(rect({ fillColour: '#fff' }))], { allowUnknownAttrs: true })).toEqual(
      [],
    );
    // Legacy attributes real files carry are fine.
    expect(errorsOf([addRect(rect({ fillStyleId: null }))])).toEqual([]);
  });

  it('accepts undeclared attributes stored Penpot data carries (old files), not others', () => {
    // A 2020 board: Penpot's shape map is open, the editor's copies keep these.
    const NS = 'app.main.data.workspace.selection/index';
    const legacy = {
      strokeStyle: 'none',
      strokeAlignment: 'center',
      fillOpacity: 1,
      rx: 0,
      segments: [{ x: 0, y: 0 }],
      [NS]: 2,
    };
    const board = rect({ type: 'frame', shapes: [], ...legacy });
    const copy = addRect(board as never);
    const refused = errorsOf([copy]);
    expect(refused).toEqual(
      Object.keys(legacy).map(
        (k) => `change #0 (add-obj 'Card'): obj.${k}: unknown attribute for a frame shape`,
      ),
    );
    expect(undeclaredShapeAttrs(board)).toEqual(Object.keys(legacy));
    // `rx` is declared on rects: not undeclared there
    expect(undeclaredShapeAttrs(rect({ rx: 2 }))).toEqual([]);

    // the file it was read from carried them
    noteStoredShapeAttrs({
      pagesIndex: { [PAGE]: { objects: {} } },
      components: { c: { objects: { [ID]: board } }, gone: { objects: null } },
    });
    for (const k of Object.keys(legacy)) expect(isStoredShapeAttr(k)).toBe(true);
    expect(errorsOf([copy])).toEqual([]);
    // a mod-obj setting one (a layer kept as stored) passes too
    expect(
      errorsOf([
        {
          type: 'mod-obj',
          id: ID,
          pageId: PAGE,
          operations: [{ type: 'set', attr: 'strokeStyle', val: 'none' }],
        },
      ]),
    ).toEqual([]);
    // a typo nothing stored carries is still refused, next to them
    expect(errorsOf([{ ...copy, obj: { ...board, fillColour: '#fff' } }])).toEqual([
      "change #0 (add-obj 'Card'): obj.fillColour: unknown attribute for a frame shape",
    ]);
    expect(isStoredShapeAttr('fillColour')).toBe(false);
  });

  it('allows removing optional attrs but not base ones', () => {
    expect(
      errorsOf([
        {
          type: 'mod-obj',
          id: ID,
          pageId: PAGE,
          operations: [
            { type: 'set', attr: 'blur', val: null },
            { type: 'set', attr: 'selrect', val: null },
          ],
        },
      ]),
    ).toEqual([`change #0 (mod-obj ${ID}): attr selrect: cannot be removed`]);
  });

  it('checks text content nesting', () => {
    const text = rect({
      type: 'text',
      content: {
        type: 'root',
        children: [{ type: 'paragraph-set', children: [{ type: 'paragraph', children: [] }] }],
      },
    });
    expect(errorsOf([addRect(text as never)])).toEqual([
      "change #0 (add-obj 'Card'): obj.content.children[0].children[0].children: a paragraph needs at least one text leaf",
    ]);
  });

  it('checks envelope fields and container refs', () => {
    const errs = errorsOf([
      { type: 'add-obj', id: ID, frameId: ROOT_ID, obj: rect({ id: 'nope' }) },
      { type: 'del-obj', id: ID },
      { type: 'nope' },
      'x',
    ]);
    expect(errs).toEqual([
      "change #0 (add-obj 'Card'): obj.id: expected a uuid",
      "change #0 (add-obj 'Card'): obj.id must equal id",
      "change #0 (add-obj 'Card'): needs pageId (or componentId)",
      `change #1 (del-obj ${ID}): needs pageId (or componentId)`,
      'change #2: unknown change type "nope"',
      'change #3: expected an object, got "x"',
    ]);
  });

  it('refuses destructive or JSON-unsafe changes', () => {
    expect(errorsOf([{ type: 'set-tokens-lib', tokensLib: {} }])[0]).toMatch(
      /replaces the whole token library/,
    );
    const del = [{ type: 'del-component', id: ID, skipUndelete: true }];
    expect(validateChanges(del)).toEqual({ ok: true });
    const r = validateChanges(del, { wire: 'json' });
    expect(r.ok ? [] : r.errors).toEqual([
      expect.stringMatching(/skipUndelete cannot be sent over JSON.*send it over Transit/),
    ]);
  });

  it('validates token changes', () => {
    const setId = '33333333-3333-4333-8333-333333333333';
    expect(
      errorsOf([
        { type: 'set-token-set', id: setId, attrs: { id: setId, name: 'Brand/Light' } },
        {
          type: 'set-token',
          setId,
          tokenId: ID,
          attrs: { id: ID, name: 'color.primary', type: 'color', value: '#f00' },
        },
        {
          type: 'set-token-theme',
          id: ID,
          attrs: { id: ID, name: 'Light', group: 'Mode', sets: ['Brand/Light'] },
        },
        { type: 'set-tokens-status', themeIds: [ID], setIds: [setId] },
        { type: 'set-token', setId, tokenId: ID, attrs: null },
      ]),
    ).toEqual([]);
    expect(
      errorsOf([
        {
          type: 'set-token',
          setId,
          tokenId: ID,
          attrs: { id: setId, name: '.bad', type: 'line-height', value: '1' },
        },
        { type: 'set-token-set', id: setId, attrs: { id: setId, name: 'Brand//Light' } },
      ]),
    ).toEqual([
      "change #0 (set-token '.bad'): attrs.name: expected a token name like color.primary",
      'change #0 (set-token \'.bad\'): attrs.type: expected one of boolean|border-radius|color|dimensions|font-family|font-size|font-weight|letter-spacing|number|opacity|other|rotation|shadow|sizing|spacing|string|stroke-width|text-case|text-decoration|typography, got "line-height"',
      "change #1 (set-token-set 'Brand//Light'): attrs.name: expected a set name like Brand/Light (no empty or padded segments)",
    ]);
  });

  it('assertValidChanges throws a readable error', () => {
    expect(() => assertValidChanges([{ type: 'del-page' }] as never)).toThrow(InvalidChangesError);
    expect(() => assertValidChanges([{ type: 'del-page' }] as never)).toThrow(
      /change #0 \(del-page\): id: expected/,
    );
  });
});

describe('validateShape', () => {
  it('accepts path and bool shapes with nil geometry', () => {
    const path = rect({
      type: 'path',
      x: null,
      y: null,
      width: null,
      height: null,
      content: [{ command: 'move-to', params: { x: 0, y: 0 } }],
    });
    expect(validateShape(path)).toEqual({ ok: true, errors: [] });
    expect(validateShape(rect({ x: null })).errors).toEqual(['x: expected a number, got null']);
  });

  it('checks layout enums and grid cells on frames', () => {
    const frame = rect({
      type: 'frame',
      shapes: [],
      layout: 'grid',
      layoutGap: { rowGap: -1 },
      layoutGridCells: {
        [ID]: {
          id: ID,
          row: 1,
          rowSpan: 1,
          column: 1,
          columnSpan: 1,
          shapes: [],
          position: 'nowhere',
        },
      },
    });
    expect(validateShape(frame).errors).toEqual([
      'layoutGap.rowGap: expected a number >= 0',
      `layoutGridCells.${ID}.position: expected one of auto|manual|area, got "nowhere"`,
    ]);
  });
});

describe('component changes carry the fields Penpot reads', () => {
  const COMP = '33333333-3333-4333-8333-333333333333';
  it('mod-component: annotation, main instance, variant fields, objects (map or null)', () => {
    const mod = {
      type: 'mod-component',
      id: COMP,
      name: 'Button',
      path: 'ui',
      mainInstanceId: ID,
      mainInstancePage: PAGE,
      annotation: 'Primary action',
      variantId: ID,
      variantProperties: [{ name: 'State', value: 'On' }],
      objects: { [ID]: rect() },
    };
    expect(validateChanges([mod])).toEqual({ ok: true });
    expect(validateChanges([{ ...mod, objects: null, annotation: null, variantId: null }])).toEqual(
      { ok: true },
    );
    expect(validateChanges([{ ...mod, annotations: 'typo' }]).ok).toBe(false);
    // untyped over JSON (not in Penpot's schema): stored as strings
    const json = validateChanges([mod], { wire: 'json' });
    expect(json.ok ? [] : json.errors).toHaveLength(3);
    expect(
      validateChanges([
        {
          type: 'add-component',
          id: COMP,
          name: 'B',
          path: '',
          mainInstanceId: ID,
          mainInstancePage: PAGE,
          annotation: 'note',
        },
      ]),
    ).toEqual({ ok: true });
  });

  it('the Transit encoder types the new fields (uuid keys, shape records)', () => {
    const body = JSON.parse(
      encodeUpdateFileBody(
        {
          id: PAGE,
          sessionId: ID,
          revn: 1,
          vern: 0,
          changes: [
            {
              type: 'mod-component',
              id: COMP,
              name: 'Button',
              path: '',
              mainInstanceId: ID,
              mainInstancePage: PAGE,
              annotation: 'note',
              objects: { [ID]: rect() },
            },
            { type: 'mod-component', id: COMP, name: 'Button', path: '', objects: null },
          ] as never,
        },
        { verbose: true },
      ),
    );
    const [withObjects, dropObjects] = body['~:changes'];
    expect(withObjects['~:main-instance-id']).toBe(`~u${ID}`);
    expect(withObjects['~:annotation']).toBe('note');
    const objects = withObjects['~:objects'];
    expect(JSON.stringify(objects)).toContain(`~u${ID}`);
    expect(JSON.stringify(objects)).toContain('~#shape');
    expect(dropObjects['~:objects']).toBeNull();
    // absent stays absent (Penpot keeps the stored shapes)
    expect('~:annotation' in dropObjects).toBe(false);
  });
});

describe('noteStoredChanges (an undo read from the journal by a fresh process)', () => {
  it('notes the attributes of shapes a re-added page carries', () => {
    forgetStoredShapeAttrs();
    expect(isStoredShapeAttr('strokeAlignment')).toBe(false);
    noteStoredChanges([
      {
        type: 'add-page',
        page: {
          id: 'p',
          name: 'Old',
          objects: { r: { type: 'rect', name: 'R', strokeAlignment: 'center' } },
        },
      },
    ]);
    expect(isStoredShapeAttr('strokeAlignment')).toBe(true);
    expect(isStoredShapeAttr('fillColour')).toBe(false);
  });
});
