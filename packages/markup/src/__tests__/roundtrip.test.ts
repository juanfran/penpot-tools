/**
 * Every converter fixture (real Penpot pages): serialize → patch unchanged
 * must plan zero changes; then one text edit and one colour edit, where the
 * fixture has such a layer, must plan exactly one mod-obj on it.
 */
import { describe, expect, it } from 'vitest';
import { simulate, type Change } from '@penpot-tools/penpot-edit';
import { fileFromPage } from '../fixture.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { fixtureNames, fixturePage, modsOf, sameSizeText } from './helpers.ts';

const names = fixtureNames();

async function load(name: string) {
  const file = fileFromPage(fixturePage(name));
  const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
  const plan = (m: string, prune = false) =>
    planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: m,
      prune,
      measureText: sameSizeText,
    });
  return { file, markup, plan };
}

describe('zero-change round trip on every converter fixture', () => {
  it('has fixtures', () => expect(names.length).toBeGreaterThan(20));
  for (const name of names) {
    it(name, async () => {
      const { markup, plan } = await load(name);
      const p = await plan(markup);
      expect(p.changes).toEqual([]);
      // and the compact form of the same tree
      const { file } = await load(name);
      const compact = await toEditableMarkup(file, [], {
        pageId: file.pageId,
        indent: false,
        legend: false,
      });
      expect((await plan(compact)).changes).toEqual([]);
    });
  }
});

/** The first text layer whose paragraph holds plain text. */
const TEXT_LAYER = /<div data-id="([^"]+)" data-type="text"[^>]*><p[^>]*>([^<]{2,})</;
const COLOUR_LAYER =
  /<div data-id="([^"]+)" data-type="(?:rect|frame|circle)"[^>]*style="[^"]*background-color:(#[0-9a-f]{6})[;"]/;

describe('targeted edits on fixtures', () => {
  it('nav-sidebar has a layer for both edits', async () => {
    const { markup } = await load('nav-sidebar');
    expect(markup).toMatch(TEXT_LAYER);
    expect(markup).toMatch(COLOUR_LAYER);
  });

  for (const name of names) {
    it(`${name}: one text edit = one mod-obj`, async (ctx) => {
      const { markup, plan } = await load(name);
      const m = TEXT_LAYER.exec(markup);
      if (!m) return ctx.skip();
      const [whole, id, txt] = m;
      const p = await plan(markup.replace(whole!, whole!.replace(`>${txt}<`, `>${txt}!edited<`)));
      expect(p.changes.map((c) => c.type)).toEqual(['mod-obj']);
      expect(modsOf(p.changes, id!)).toContain('content');
      expect(JSON.stringify(p.changes)).toContain('!edited');
    });

    it(`${name}: one colour edit = one mod-obj`, async (ctx) => {
      const { file, markup, plan } = await load(name);
      const m = COLOUR_LAYER.exec(markup);
      if (!m) return ctx.skip();
      const [whole, id, color] = m;
      const p = await plan(
        markup.replace(
          whole!,
          whole!.replace(`background-color:${color}`, 'background-color:#a1b2c3'),
        ),
      );
      expect(p.changes).toHaveLength(1);
      expect(modsOf(p.changes, id!)).toEqual(['fills']);
      const post = pageObjects(simulate(file, p.changes).post, file.pageId);
      expect(JSON.stringify(post[id!]!['fills'])).toContain('#a1b2c3');
    });
  }
});

describe('structure edits on a real flex fixture', () => {
  it('reorder, add, prune', async () => {
    const { file, markup, plan } = await load('flex-column-order');
    const lines = markup.split('\n');
    const ia = lines.findIndex((l) => l.includes('"item-a"'));
    const ib = lines.findIndex((l) => l.includes('"item-b"'));
    const swapped = [...lines];
    [swapped[ia], swapped[ib]] = [swapped[ib]!, swapped[ia]!];
    const r = await plan(swapped.join('\n'));
    expect(r.changes.filter((c) => c.type === 'mov-objects')).toEqual([
      expect.objectContaining({ parentId: 'col-container', shapes: ['item-a'] }),
    ]);
    const post = pageObjects(simulate(file, r.changes).post, file.pageId);
    expect(post['col-container']!['shapes']).toEqual(['item-c', 'item-a', 'item-b']);

    const added = [...lines];
    added.splice(
      ib + 1,
      0,
      '<div data-name="New" style="width:200px;height:30px;background-color:#00ffff"></div>',
    );
    const a = await plan(added.join('\n'));
    const add = a.changes.find((c) => c.type === 'add-obj') as Change & {
      index: number;
      obj: { y: number };
    };
    expect(add).toMatchObject({ parentId: 'col-container', index: 1 });
    expect(add.obj.y).toBe(146);

    const pruned = lines.filter((_, i) => i !== ia).join('\n');
    expect((await plan(pruned)).changes).toEqual([]);
    const d = await plan(pruned, true);
    expect(d.changes.filter((c) => c.type === 'del-obj')).toEqual([
      expect.objectContaining({ id: 'item-a' }),
    ]);
  });

  it('a hidden layer stays hidden and keeps its display', async () => {
    const { markup } = await load('svg-group');
    expect(markup).toContain('data-hidden');
    expect(markup).not.toContain('display:none');
  });
});
