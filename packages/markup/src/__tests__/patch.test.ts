import { describe, expect, it } from 'vitest';
import {
  applyChanges,
  executeWrite,
  planTokens,
  ReplicaStore,
  simulate,
  type Change,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import { FakePenpotClient, objectsOf } from '@penpot-tools/penpot-edit/testing';
import { MarkupError, planMarkupPatch, type MarkupPatchInput } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { previewMarkup } from '../preview.ts';
import { pageObjects } from '../shapes.ts';
import { cardFile, charWidthText, modsOf, sameSizeText, types } from './helpers.ts';

async function setup() {
  const { file, ids } = cardFile();
  const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
  const plan = (m: string, extra: Partial<MarkupPatchInput> = {}) =>
    planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: m,
      measureText: sameSizeText,
      ...extra,
    });
  return { file, ids, markup, plan };
}

/** The opening tag of the element with `id` in `markup`. */
function tagOf(markup: string, id: string): string {
  const m = new RegExp(`<[a-z]+ data-id="${id}"[^>]*>`).exec(markup);
  if (!m) throw new Error(`no element ${id}`);
  return m[0];
}

function withStyle(markup: string, id: string, edit: (style: string) => string): string {
  const tag = tagOf(markup, id);
  const style = /style="([^"]*)"/.exec(tag)?.[1] ?? '';
  const next = tag.includes('style="')
    ? tag.replace(`style="${style}"`, `style="${edit(style)}"`)
    : tag.replace(/>$/, ` style="${edit('')}">`);
  return markup.replace(tag, next);
}

function withAttr(markup: string, id: string, attr: string, value: string | null): string {
  const tag = tagOf(markup, id);
  let next = tag.replace(new RegExp(` ${attr}(="[^"]*")?`), '');
  if (value !== null)
    next = next.replace(
      ` data-id="${id}"`,
      ` data-id="${id}" ${value === '' ? attr : `${attr}="${value}"`}`,
    );
  return markup.replace(tag, next);
}

/** Lines of the element subtree starting at the line holding `id`. */
function block(markup: string, id: string): string {
  const lines = markup.split('\n');
  const i = lines.findIndex((l) => l.includes(`data-id="${id}"`));
  const indent = /^\s*/.exec(lines[i]!)![0];
  if (lines[i]!.trimEnd().endsWith('</div>')) return lines[i]!;
  let j = i + 1;
  while (!lines[j]!.startsWith(`${indent}</div>`)) j++;
  return lines.slice(i, j + 1).join('\n');
}

describe('zero-change round trip', () => {
  it('unchanged markup plans nothing', async () => {
    const { markup, plan } = await setup();
    expect((await plan(markup)).changes).toEqual([]);
  });

  it('formatting, attribute order and quoting do not matter', async () => {
    const { file, ids, markup, plan } = await setup();
    const compact = await toEditableMarkup(file, [], {
      pageId: file.pageId,
      indent: false,
      legend: false,
    });
    expect((await plan(compact)).changes).toEqual([]);
    // reorder attributes, single quotes, spaces in styles, uppercase hex
    const tag = tagOf(markup, ids.dot);
    const style = /style="([^"]*)"/.exec(tag)![1]!;
    const messy = `<div style='${style.replace(/;/g, '; ').replace(/:/g, ': ').replace('#ff0000', '#FF0000')}' data-name="Dot" data-type="rect" data-id="${ids.dot}">`;
    expect((await plan(markup.replace(tag, messy))).changes).toEqual([]);
  });
});

describe('CSS-space diff → minimal changes', () => {
  it('a colour change is one mod-obj on fills', async () => {
    const { ids, markup, plan } = await setup();
    const p = await plan(withStyle(markup, ids.b, (s) => s.replace('#00ff00', '#123456')));
    expect(types(p.changes)).toEqual(['mod-obj']);
    expect(modsOf(p.changes, ids.b)).toEqual(['fills']);
    expect(p.preconditions).toEqual([
      expect.objectContaining({ shapeId: ids.b, attrs: ['fills'] }),
    ]);
    expect(p.diff).toEqual([expect.objectContaining({ kind: 'modified', id: ids.b, name: 'B' })]);
  });

  it('editing the text of a button is exactly one mod-obj', async () => {
    const { ids, markup, plan } = await setup();
    const p = await plan(markup.replace('>Start<', '>Go!<'));
    expect(types(p.changes)).toEqual(['mod-obj']);
    expect(modsOf(p.changes, ids.label).sort()).toEqual(['content', 'positionData']);
    const content = JSON.stringify(
      (p.changes[0] as { operations: Array<{ val: unknown }> }).operations[0]!.val,
    );
    expect(content).toContain('"text":"Go!"');
    // untouched leaf attributes survive (font id, fills)
    expect(content).toContain('"fontId":"gfont-inter"');
    expect(content).toContain('"fillColor":"#ffffff"');
  });

  it('a text that grows moves what depends on it (auto layout)', async () => {
    const { file, ids, markup, plan } = await setup();
    const p = await plan(markup.replace('>Hello card<', '>Hello card, now longer<'), {
      measureText: charWidthText,
    });
    expect(modsOf(p.changes, ids.title)).toEqual(
      expect.arrayContaining(['content', 'width', 'height']),
    );
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    // 22 characters × 10px; one 20px line instead of 24px: everything below moves up 4px
    expect(post[ids.title]!['width']).toBe(220);
    expect(post[ids.list]!['y']).toBe(156);
    expect(post[ids.list]!['x']).toBe(120);
    expect(post[ids.card]!['height']).toBe(272);
  });

  it('a gap change rewrites the gap and moves the children', async () => {
    const { file, ids, markup, plan } = await setup();
    const p = await plan(withStyle(markup, ids.list, (s) => s.replace('gap:8px', 'gap:20px')));
    expect(modsOf(p.changes, ids.list)).toEqual(expect.arrayContaining(['layoutGap']));
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    expect(post[ids.a]!['y']).toBe(160);
    expect(post[ids.b]!['y']).toBe(220);
    expect(post[ids.c]!['y']).toBe(280);
    // the list hugs: it grows by 24, the card (auto height) too, the button moves down
    expect(post[ids.list]!['height']).toBe(160);
    expect(post[ids.button]!['y']).toBe(336);
    expect(post[ids.card]!['height']).toBe(300);
    // the label moved with its button
    expect(post[ids.label]!['y']).toBe(348);
    // A rect is not touched beyond geometry
    expect(modsOf(p.changes, ids.a)).toEqual([]);
    expect(modsOf(p.changes, ids.c)).toEqual(expect.arrayContaining(['y', 'selrect', 'points']));
  });

  it('reordering two flex children is one mov-objects plus their new positions', async () => {
    const { file, ids, markup, plan } = await setup();
    const a = block(markup, ids.a);
    const b = block(markup, ids.b);
    const p = await plan(markup.replace(a, '\u0000').replace(b, a).replace('\u0000', b));
    expect(types(p.changes).filter((t) => t === 'mov-objects')).toHaveLength(1);
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    // Penpot order is back to front: visual B, A, C → stored C, A, B
    expect(post[ids.list]!['shapes']).toEqual([ids.c, ids.a, ids.b]);
    expect(post[ids.b]!['y']).toBe(160);
    expect(post[ids.a]!['y']).toBe(208);
    expect(modsOf(p.changes, ids.c)).toEqual([]);
  });

  it('a new element is an add-obj at the right index with its measured box', async () => {
    const { file, ids, markup, plan } = await setup();
    const b = block(markup, ids.b);
    const p = await plan(
      markup.replace(
        b,
        `${b}\n<div data-name="New" style="width:260px;height:30px;background-color:#00ffff"></div>`,
      ),
    );
    const add = p.changes.find((c) => c.type === 'add-obj') as Change & {
      id: string;
      obj: Record<string, unknown>;
      index: number;
      parentId: string;
    };
    expect(add.parentId).toBe(ids.list);
    expect(add.obj).toMatchObject({
      type: 'rect',
      name: 'New',
      x: 120,
      y: 256,
      width: 260,
      height: 30,
      fills: [{ fillColor: '#00ffff', fillOpacity: 1 }],
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
    });
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    expect(post[ids.list]!['shapes']).toEqual([ids.c, add.id, ids.b, ids.a]);
    expect(post[ids.c]!['y']).toBe(294);
  });

  it('a new text is built with penpot-text and sized by the measurer', async () => {
    const { ids, markup, plan } = await setup();
    const b = block(markup, ids.b);
    const p = await plan(
      markup.replace(
        b,
        `${b}\n<p data-name="Note" style="font-family:Inter;font-size:14px;color:#333333">Hi <b>there</b></p>`,
      ),
      { measureText: charWidthText },
    );
    const add = p.changes.find((c) => c.type === 'add-obj') as Change & {
      obj: Record<string, unknown>;
    };
    expect(add.obj).toMatchObject({
      type: 'text',
      name: 'Note',
      growType: 'auto-width',
      width: 80,
      height: 20,
    });
    const json = JSON.stringify(add.obj['content']);
    expect(json).toContain('"text":"Hi "');
    expect(json).toContain('"text":"there"');
    expect(json).toContain('"fontWeight":"700"');
    expect(json).toContain('"fontId":"gfont-inter"');
  });

  it('a removed element is kept (warning) unless prune is set', async () => {
    const { file, ids, markup, plan } = await setup();
    const next = markup.replace(`${block(markup, ids.b)}\n`, '');
    const keep = await plan(next);
    expect(keep.changes).toEqual([]);
    expect(keep.warnings.join('\n')).toMatch(/not in markup, kept: "B"/);
    const del = await plan(next, { prune: true });
    expect(types(del.changes)).toContain('del-obj');
    expect(del.changes.filter((c) => c.type === 'del-obj')).toEqual([
      expect.objectContaining({ id: ids.b }),
    ]);
    const post = pageObjects(simulate(file, del.changes).post, file.pageId);
    expect(post[ids.c]!['y']).toBe(208);
    expect(del.preconditions.find((p) => p.shapeId === ids.b)?.attrs).toEqual(['*']);
  });

  it('prune deletes only the topmost missing layer', async () => {
    const { ids, markup, plan } = await setup();
    const p = await plan(markup.replace(`${block(markup, ids.list)}\n`, ''), { prune: true });
    expect(p.changes.filter((c) => c.type === 'del-obj')).toEqual([
      expect.objectContaining({ id: ids.list }),
    ]);
  });

  it('prune cleans up like edit delete: links into the board, its flow and guides', async () => {
    const { file, ids } = cardFile();
    const page = file.data.pagesIndex[file.pageId] as unknown as Record<string, any>;
    const objects = page['objects'] as Record<string, Record<string, unknown>>;
    const navigate = { eventType: 'click', actionType: 'navigate', destination: ids.list };
    // an open-url keeps a stale destination (Penpot keeps it on an action change): not a link
    const url = {
      eventType: 'mouse-enter',
      actionType: 'open-url',
      url: 'http://example.com',
      destination: ids.list,
    };
    objects[ids.button]!['interactions'] = [navigate, url];
    const flowId = '0b0b0b0b-0000-4000-8000-000000000001' as Uuid;
    const guideId = '0b0b0b0b-0000-4000-8000-000000000002' as Uuid;
    page['flows'] = { [flowId]: { id: flowId, name: 'Flow 1', startingFrame: ids.list } };
    page['guides'] = { [guideId]: { id: guideId, axis: 'x', position: 130, frameId: ids.list } };
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    const p = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: markup.replace(`${block(markup, ids.list)}\n`, ''),
      measureText: sameSizeText,
      prune: true,
    });
    const post = simulate(file, p.changes).post;
    const after = post.data.pagesIndex[file.pageId] as unknown as Record<string, any>;
    expect(after['objects'][ids.button]['interactions']).toEqual([url]);
    expect(Object.keys(after['flows'] ?? {})).toEqual([]);
    expect(Object.keys(after['guides'] ?? {})).toEqual([]);
    expect(p.warnings.join('\n')).toMatch(/flow "Flow 1" started at a deleted board: removed/);
    expect(p.warnings.join('\n')).toMatch(/removed 1 interaction\(s\) of "Button"/);
    expect(p.preconditions.find((c) => c.kind === 'page')?.attrs.sort()).toEqual([
      'flows',
      'guides',
    ]);
    expect(p.preconditions.find((c) => c.shapeId === ids.button)?.attrs).toContain('interactions');
    // the diff keeps the flow on the deleted board's line
    expect(p.diff.find((d) => d.id === ids.list)).toMatchObject({
      kind: 'deleted',
      attrs: ['flow "Flow 1" removed'],
    });
    // undone exactly
    const back = simulate(post, p.inverse).post;
    expect(back.data.pagesIndex[file.pageId]).toEqual(file.data.pagesIndex[file.pageId]);
  });

  it('moving a layer to another parent is a mov-objects', async () => {
    const { file, ids, markup, plan } = await setup();
    const dot = block(markup, ids.dot);
    const moved = markup
      .replace(`${dot}\n`, '')
      .replace(
        block(markup, ids.b),
        `${block(markup, ids.b)}\n${dot.replace(/position:absolute;left:\d+px;top:\d+px;/, '')}`,
      );
    const p = await plan(moved);
    expect(p.changes.find((c) => c.type === 'mov-objects')).toMatchObject({
      parentId: ids.list,
      shapes: [ids.dot],
    });
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    expect(post[ids.dot]!['parentId']).toBe(ids.list);
    expect(post[ids.dot]!['frameId']).toBe(ids.list);
  });

  it('data-* edits: rename, hide, lock, sizing', async () => {
    const { ids, markup, plan } = await setup();
    let m = withAttr(markup, ids.a, 'data-name', 'Alpha');
    m = withAttr(m, ids.dot, 'data-hidden', '');
    m = withAttr(m, ids.free, 'data-locked', '');
    const p = await plan(m);
    expect(modsOf(p.changes, ids.a)).toEqual(['name']);
    expect(modsOf(p.changes, ids.dot)).toEqual(['hidden']);
    expect(modsOf(p.changes, ids.free)).toEqual(['blocked']);
    const s = await plan(withAttr(markup, ids.a, 'data-sizing', 'fill fix'));
    expect(modsOf(s.changes, ids.a)).toContain('layoutItemHSizing');
  });

  it('a rotation through transform: rotate()', async () => {
    const { file, ids, markup, plan } = await setup();
    // clockwise, like the matrix get_html writes for Penpot's rotation
    const p = await plan(withStyle(markup, ids.dot, (s) => `${s};transform:rotate(30deg)`));
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    expect(post[ids.dot]!['rotation']).toBeCloseTo(30);
    expect(post[ids.dot]!['transform']).toMatchObject({ b: expect.closeTo(0.5, 6) });
    expect(post[ids.dot]!['selrect']).toMatchObject({ x: 520, y: 120, width: 20, height: 20 });
  });

  it('padding, radius, border, shadow, opacity, blur map to their attributes', async () => {
    const { ids, markup, plan } = await setup();
    const p = await plan(
      withStyle(
        markup,
        ids.free,
        (s) =>
          `${s};border-radius:4px 8px;border:2px dashed rgba(0,0,0,0.5);box-shadow:0 4px 12px 0 rgba(0,0,0,0.25);opacity:0.8;filter:blur(3px)`,
      ),
    );
    const ops = Object.fromEntries(
      (p.changes[0] as { operations: Array<{ attr: string; val: unknown }> }).operations.map(
        (o) => [o.attr, o.val],
      ),
    );
    expect(ops['r1']).toBe(4);
    expect(ops['r2']).toBe(8);
    expect(ops['strokes']).toEqual([
      {
        strokeAlignment: 'inner',
        strokeWidth: 2,
        strokeStyle: 'dashed',
        strokeColor: '#000000',
        strokeOpacity: 0.5,
      },
    ]);
    expect(ops['shadow']).toEqual([
      expect.objectContaining({
        style: 'drop-shadow',
        offsetX: 0,
        offsetY: 4,
        blur: 12,
        spread: 0,
        color: { color: '#000000', opacity: 0.25 },
      }),
    ]);
    expect(ops['opacity']).toBe(0.8);
    expect(ops['blur']).toMatchObject({ type: 'layer-blur', value: 3 });
  });

  it('backdrop-filter is the background blur, beside a layer blur', async () => {
    const { file, ids, markup, plan } = await setup();
    const p = await plan(
      withStyle(markup, ids.free, (s) => `${s};filter:blur(3px);backdrop-filter:blur(12px)`),
    );
    const post = simulate(file, p.changes).post;
    const free = pageObjects(post, file.pageId)[ids.free]!;
    expect(free['blur']).toMatchObject({ type: 'layer-blur', value: 3 });
    expect(free['backgroundBlur']).toMatchObject({ type: 'background-blur', value: 12 });
    // read back: the same markup plans nothing, and each goes on its own
    const again = await toEditableMarkup(post, [], { pageId: file.pageId });
    expect(tagOf(again, ids.free)).toMatch(/;filter:blur\(3px\);backdrop-filter:blur\(12px\)/);
    const replan = (m: string) =>
      planMarkupPatch({
        file: post,
        pageId: file.pageId,
        target: 'page',
        markup: m,
        measureText: sameSizeText,
      });
    expect((await replan(again)).changes).toEqual([]);
    const off = await replan(again.replace(';filter:blur(3px)', ''));
    expect(modsOf(off.changes, ids.free)).toEqual(['blur']);
  });

  it("a background blur stored in Penpot's old form moves to its own attribute", async () => {
    const { file, ids, plan } = await setup();
    const old = { id: ids.free, type: 'background-blur', value: 5, hidden: false };
    pageObjects(file, file.pageId)[ids.free]!['blur'] = old;
    const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
    expect(tagOf(markup, ids.free)).toContain('backdrop-filter:blur(5px)');
    expect((await plan(markup)).changes).toEqual([]);
    const p = await plan(markup.replace('backdrop-filter:blur(5px)', 'backdrop-filter:blur(9px)'));
    const free = pageObjects(simulate(file, p.changes).post, file.pageId)[ids.free]!;
    expect(free['blur'] ?? null).toBeNull();
    expect(free['backgroundBlur']).toMatchObject({ type: 'background-blur', value: 9 });
  });

  it('direction: rtl is the paragraph direction, aligned right as CSS does', async () => {
    const { file, ids, markup, plan } = await setup();
    const p = await plan(withStyle(markup, ids.title, (s) => `${s};direction:rtl`));
    const post = simulate(file, p.changes).post;
    const content = pageObjects(post, file.pageId)[ids.title]!['content'];
    expect(JSON.stringify(content)).toMatch(/"textDirection":"rtl"/);
    expect(JSON.stringify(content)).toMatch(/"textAlign":"right"/);
    const again = await toEditableMarkup(post, [], { pageId: file.pageId });
    expect(again).toMatch(/direction:rtl/);
    const same = await planMarkupPatch({
      file: post,
      pageId: file.pageId,
      target: 'page',
      markup: again,
      measureText: sameSizeText,
    });
    expect(same.changes).toEqual([]);
  });

  it('margin on a flex child is the layout item margin', async () => {
    const { ids, markup, plan } = await setup();
    const p = await plan(withStyle(markup, ids.b, (s) => `${s};margin:4px 0px`));
    expect(modsOf(p.changes, ids.b)).toEqual(
      expect.arrayContaining(['layoutItemMargin', 'layoutItemMarginType']),
    );
  });
});

describe('more edits', () => {
  it('moving a top-level board through its translate()', async () => {
    const { file, ids, markup, plan } = await setup();
    const p = await plan(
      withStyle(markup, ids.free, (s) =>
        s.replace('translate(500px, 100px)', 'translate(540px, 90px)'),
      ),
    );
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    expect(post[ids.free]).toMatchObject({ x: 540, y: 90 });
    // its child follows (Penpot positions are absolute)
    expect(post[ids.dot]).toMatchObject({ x: 560, y: 110 });
    expect(types(p.changes)).toEqual(['mod-obj', 'mod-obj']);
  });

  it('a nested new flex row with a rect and a text', async () => {
    const { file, ids, markup, plan } = await setup();
    const c = block(markup, ids.c);
    const row = `<div data-name="Row" style="display:flex;align-items:center;gap:10px;padding:5px;background-color:#eeeeee">
      <div data-name="Swatch" style="width:16px;height:16px;border-radius:8px;background-color:#ff8800"></div>
      <p data-name="Caption" style="font-family:Inter;font-size:12px;color:#222222">Orange</p>
    </div>`;
    const p = await plan(markup.replace(c, `${c}\n${row}`), { measureText: charWidthText });
    const adds = p.changes.filter((x) => x.type === 'add-obj') as Array<
      Change & { id: string; obj: Record<string, unknown>; parentId: string }
    >;
    // a row stores its children back to front: Caption (visually last) first
    expect(adds.map((a) => a.obj['name'])).toEqual(['Row', 'Caption', 'Swatch']);
    const [rowAdd, cap, sw] = adds;
    expect(rowAdd!.parentId).toBe(ids.list);
    expect(rowAdd!.obj).toMatchObject({
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutAlignItems: 'center',
      layoutGap: { rowGap: 10, columnGap: 10 },
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'auto',
      x: 120,
      y: 304,
    });
    expect(sw!.parentId).toBe(rowAdd!.id);
    expect(sw!.obj).toMatchObject({ x: 125, y: 311, width: 16, height: 16, r1: 8 });
    expect(cap!.obj).toMatchObject({ type: 'text', x: 151, width: 60, height: 20 });
    // hug: row = 5 + 16 + 10 + 60 + 5 wide, 30 high
    expect(rowAdd!.obj).toMatchObject({ width: 96, height: 30 });
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    expect(post[ids.list]!['height']).toBe(174);
  });

  it('a new inline svg becomes a clipping board of paths, as in import', async () => {
    const { ids, markup, plan } = await setup();
    const c = block(markup, ids.c);
    const svg =
      '<svg data-name="Check" viewBox="0 0 24 24" style="width:24px;height:24px"><path data-name="Tick" d="M4 12l5 5L20 6" stroke="#00aa00" stroke-width="2" fill="none"/></svg>';
    const p = await plan(markup.replace(c, `${c}\n${svg}`));
    const adds = p.changes.filter((x) => x.type === 'add-obj') as Array<
      Change & { obj: Record<string, unknown> }
    >;
    expect(adds[0]!.obj).toMatchObject({
      type: 'frame',
      name: 'Check',
      width: 24,
      height: 24,
      showContent: false,
      fills: [],
      layoutItemHSizing: 'fix',
      layoutItemVSizing: 'fix',
    });
    expect(adds[1]!.obj).toMatchObject({
      name: 'Tick',
      type: 'path',
      parentId: adds[0]!.obj['id'],
      strokes: [expect.objectContaining({ strokeColor: '#00aa00', strokeWidth: 2 })],
    });
  });

  it('text style edits touch only the edited attributes', async () => {
    const { ids, markup, plan } = await setup();
    const tag = tagOf(markup, ids.title);
    const i = markup.indexOf(tag) + tag.length;
    const end = markup.indexOf('</div>', i);
    const inner = markup.slice(i, end);
    const p = await plan(
      markup.slice(0, i) +
        inner
          // weight 400 is the CSS default: the markup omits it
          .replace('color:#111111', 'color:#cc0000;font-weight:700') +
        markup.slice(end),
    );
    const content = (
      p.changes[0] as { operations: Array<{ attr: string; val: unknown }> }
    ).operations.find((o) => o.attr === 'content')!.val;
    const leaf = (
      content as {
        children: Array<{ children: Array<{ children: Array<Record<string, unknown>> }> }>;
      }
    ).children[0]!.children[0]!.children[0]!;
    expect(leaf).toMatchObject({
      text: 'Hello card',
      fontWeight: '700',
      fontVariantId: '700',
      fontId: 'gfont-inter',
      fills: [{ fillColor: '#cc0000', fillOpacity: 1 }],
      fontSize: '20',
    });
  });

  it('a new element with text and a box becomes a board with a text', async () => {
    const { ids, markup, plan } = await setup();
    const c = block(markup, ids.c);
    const p = await plan(
      markup.replace(
        c,
        `${c}\n<button data-name="Chip" style="padding:4px 8px;background:#222222;border-radius:6px;color:#ffffff;font-family:Inter;font-size:12px">New</button>`,
      ),
      { measureText: charWidthText },
    );
    const adds = p.changes.filter((x) => x.type === 'add-obj') as Array<
      Change & { obj: Record<string, unknown> }
    >;
    expect(adds.map((a) => [a.obj['type'], a.obj['name']])).toEqual([
      ['frame', 'Chip'],
      ['text', 'Chip text'],
    ]);
    expect(adds[0]!.obj).toMatchObject({
      layout: 'flex',
      layoutPadding: { p1: 4, p2: 8, p3: 4, p4: 8 },
      fills: [{ fillColor: '#222222', fillOpacity: 1 }],
      width: 46,
      height: 28,
    });
    expect(JSON.stringify(adds[1]!.obj['content'])).toContain('"fillColor":"#ffffff"');
    expect(p.warnings.join('\n')).toMatch(/created as a board with a text inside/);
  });

  it('a copied element that keeps its data-id is refused with a hint', async () => {
    const { ids, markup, plan } = await setup();
    const c = block(markup, ids.c);
    await expect(plan(markup.replace(c, `${c}\n${c}`))).rejects.toThrow(/remove data-id/);
  });

  it('data-tokens is edited key by key', async () => {
    const { file, ids, markup, plan } = await setup();
    applyChanges(
      file,
      planTokens(file, {
        op: 'create-set',
        name: 'core',
        tokens: [
          { name: 'op-half', type: 'opacity', value: '0.5' },
          { name: 'op-full', type: 'opacity', value: '1' },
          { name: 'sw-1', type: 'stroke-width', value: '1' },
          { name: 'radius-s', type: 'border-radius', value: '4' },
        ],
      }).changes,
    );
    objectsOf(file, file.pageId)[ids.dot]!['appliedTokens'] = {
      opacity: 'op-half',
      strokeWidth: 'sw-1',
    };
    const m = await toEditableMarkup(file, [], { pageId: file.pageId });
    expect(tagOf(m, ids.dot)).toContain('data-tokens="opacity:op-half, strokeWidth:sw-1"');
    const p = await plan(
      withAttr(m, ids.dot, 'data-tokens', 'opacity:op-full, strokeWidth:sw-1, r1:radius-s'),
    );
    const ops = (p.changes[0] as { operations: Array<{ attr: string; val: unknown }> }).operations;
    expect(ops).toEqual([
      {
        type: 'set',
        attr: 'appliedTokens',
        val: { opacity: 'op-full', strokeWidth: 'sw-1', r1: 'radius-s' },
      },
    ]);
  });
});

describe('tokens', () => {
  it('var() applies the token key by key and the shape takes the value', async () => {
    const { file, ids, markup, plan } = await setup();
    expect(tagOf(markup, ids.card)).toContain('border-radius:var(--radius-m, 12px)');
    const p = await plan(
      withStyle(markup, ids.card, (s) =>
        s.replace('background-color:#ffffff', 'background-color:var(--surface, #fafafa)'),
      ),
    );
    const ops = Object.fromEntries(
      (p.changes[0] as { operations: Array<{ attr: string; val: unknown }> }).operations.map(
        (o) => [o.attr, o.val],
      ),
    );
    expect(ops['fills']).toEqual([{ fillColor: '#fafafa', fillOpacity: 1 }]);
    // the radius tokens already applied are kept
    expect(ops['appliedTokens']).toEqual({
      r1: 'radius-m',
      r2: 'radius-m',
      r3: 'radius-m',
      r4: 'radius-m',
      fill: 'surface',
    });
    expect(p.warnings.join('\n')).toMatch(/--surface is not defined/);
    void file;
  });

  it('a token defined in an active set wins over the fallback', async () => {
    const { file, ids, markup } = await setup();
    applyChanges(
      file,
      planTokens(file, {
        op: 'create-set',
        name: 'Base',
        active: true,
        tokens: [{ name: 'color.surface', type: 'color', value: '#f0f0f0' }],
      }).changes,
    );
    const p = await planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: withStyle(markup, ids.card, (s) =>
        s.replace('background-color:#ffffff', 'background-color:var(--color-surface, #fafafa)'),
      ),
    });
    const ops = Object.fromEntries(
      (p.changes[0] as { operations: Array<{ attr: string; val: unknown }> }).operations.map(
        (o) => [o.attr, o.val],
      ),
    );
    expect(ops['fills']).toEqual([{ fillColor: '#f0f0f0', fillOpacity: 1 }]);
    expect((ops['appliedTokens'] as Record<string, string>)['fill']).toBe('color.surface');
  });

  it('replacing a tokenised value with a literal detaches only that token', async () => {
    const { ids, markup, plan } = await setup();
    const p = await plan(
      withStyle(markup, ids.card, (s) =>
        s.replace('border-radius:var(--radius-m, 12px)', 'border-radius:16px'),
      ),
    );
    const ops = Object.fromEntries(
      (p.changes[0] as { operations: Array<{ attr: string; val: unknown }> }).operations.map(
        (o) => [o.attr, o.val],
      ),
    );
    expect(ops['r1']).toBe(16);
    expect(ops['appliedTokens']).toEqual({});
  });
});

describe('errors for CSS without a Penpot equivalent', () => {
  const expectIssue = async (p: Promise<unknown>, re: RegExp) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(MarkupError);
    expect((err as MarkupError).issues.join('\n')).toMatch(re);
  };

  it('margin outside a flex/grid parent', async () => {
    const { ids, markup, plan } = await setup();
    await expectIssue(
      plan(withStyle(markup, ids.dot, (s) => `${s};margin:10px`)),
      /margin has no Penpot equivalent outside a flex\/grid parent/,
    );
  });

  it('document flow in a plain board: placed where the CSS flow puts it, as import', async () => {
    const { file, ids, markup, plan } = await setup();
    const dot = block(markup, ids.dot);
    const p = await plan(
      markup.replace(
        dot,
        `${dot}\n<div data-name="New" style="width:10px;height:10px;background:#000"></div><p data-name="Note" style="margin:0;font-size:12px">Hi</p>`,
      ),
    );
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    const named = (n: string) => Object.values(post).find((o) => o['name'] === n)!;
    // Dot is absolute (out of the flow): New starts the board, Note follows it
    expect(named('New')).toMatchObject({ parentId: ids.free, x: 500, y: 100, width: 10 });
    expect(named('Note')).toMatchObject({ parentId: ids.free, x: 500, y: 110 });
  });

  it('% sizes outside flex/grid', async () => {
    const { ids, markup, plan } = await setup();
    await expectIssue(
      plan(withStyle(markup, ids.dot, (s) => s.replace('width:20px', 'width:50%'))),
      /% sizes only work inside a flex\/grid parent/,
    );
  });

  it('unknown properties are skipped with a warning; the rest is written', async () => {
    const { ids, markup, plan } = await setup();
    const p = await plan(
      withStyle(
        markup,
        ids.dot,
        (s) => `${s.replace('#ff0000', '#123456')};transition:all 1s;float:left`,
      ),
    );
    expect(modsOf(p.changes, ids.dot)).toEqual(['fills']);
    expect(p.warnings.join('\n')).toMatch(
      /: transition: all 1s, float: left skipped \(no Penpot equivalent\)/,
    );
    // a new element: same
    const dot = block(markup, ids.dot);
    const q = await plan(
      markup.replace(
        dot,
        `${dot}\n<div data-name="New" style="position:absolute;left:0;top:0;width:10px;height:10px;background:#000;aspect-ratio:2"></div>`,
      ),
    );
    expect(q.changes.some((c) => c.type === 'add-obj')).toBe(true);
    expect(q.warnings.join('\n')).toMatch(
      /"New" \(rect, new\): aspect-ratio: 2 skipped \(no Penpot equivalent\)/,
    );
  });

  it('a background on a text', async () => {
    const { ids, markup, plan } = await setup();
    await expectIssue(
      plan(withStyle(markup, ids.title, (s) => `${s};background-color:#ff0`)),
      /text layer has no background/,
    );
  });

  it('read-only attributes, unknown ids and a changed data-type', async () => {
    const { ids, markup, plan } = await setup();
    await expectIssue(
      plan(withAttr(markup, ids.dot, 'data-component', 'Button')),
      /data-component is read-only/,
    );
    await expectIssue(
      plan(markup.replace(ids.dot, '11111111-1111-4111-8111-111111111111')),
      /not a layer of this page/,
    );
    await expectIssue(
      plan(withAttr(markup, ids.dot, 'data-type', 'circle')),
      /data-type cannot change/,
    );
  });
});

describe('plan plumbing', () => {
  it('the inverse restores the file', async () => {
    const { file, ids, markup, plan } = await setup();
    const p = await plan(withStyle(markup, ids.list, (s) => s.replace('gap:8px', 'gap:20px')));
    const post = simulate(file, p.changes).post;
    applyChanges(post, p.inverse);
    expect(pageObjects(post, file.pageId)).toEqual(pageObjects(file, file.pageId));
  });

  it('a concurrent edit of a touched layer refuses the write', async () => {
    const { file, ids, markup, plan } = await setup();
    const client = new FakePenpotClient([file]);
    const store = new ReplicaStore(client);
    const p = await plan(withStyle(markup, ids.b, (s) => s.replace('#00ff00', '#123456')));
    client.externalEdit(file.id, [
      {
        type: 'mod-obj',
        pageId: file.pageId,
        id: ids.b,
        operations: [
          { type: 'set', attr: 'fills', val: [{ fillColor: '#999999', fillOpacity: 1 }] },
        ],
      } as Change,
    ]);
    const res = await executeWrite({
      client,
      store,
      fileId: file.id,
      plan: p,
      journal: null,
      lock: false,
      validate: null,
    });
    expect(res.status).toBe('refused');
    expect(res.failedPreconditions[0]?.reason).toMatch(/changed since it was read: fills/);
  });

  it('dry run + preview of the result', async () => {
    const { file, ids, markup, plan } = await setup();
    const p = await plan(markup.replace('>Start<', '>Preview me<'));
    const client = new FakePenpotClient([file]);
    const res = await executeWrite({
      client,
      store: new ReplicaStore(client),
      fileId: file.id,
      plan: p,
      dryRun: true,
      journal: null,
      validate: null,
    });
    expect(res.status).toBe('dry-run');
    const prev = await previewMarkup(p, file, { pageId: file.pageId });
    expect(prev.html).toContain('Preview me');
    expect(prev.approximate).toBe(true);
    void ids;
  });
});
