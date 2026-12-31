/**
 * Bullet lists in texts (Penpot ≥ 2.21, `listStyleType` of a paragraph): read
 * as CSS list items, written from them or from `<ul>` / `<li>`; older files
 * have none, and Penpot has no numbered lists.
 */
import { simulate, type ReplicaFile } from '@penpot-tools/penpot-edit';
import { as221 } from '@penpot-tools/penpot-edit/testing';
import { describe, expect, it } from 'vitest';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { cardFile, patchPage, tagOf } from './helpers.ts';

type Card = ReturnType<typeof cardFile>;
type Paragraph = { listStyleType?: string; children: Array<{ text: string }> };

const card = (v221 = true): Card => {
  const c = cardFile();
  return v221 ? { ...c, file: { ...as221(c.file), pageId: c.file.pageId } } : c;
};
const read = (file: Card['file']) => toEditableMarkup(file, [], { pageId: file.pageId });
/** Title with `inner` in place of what it holds. */
const withInner = (markup: string, id: string, inner: string) => {
  const open = tagOf(markup, id);
  const at = markup.indexOf(open) + open.length;
  return markup.slice(0, at) + inner + markup.slice(markup.indexOf('</div>', at));
};
const paragraphs = (file: ReplicaFile, page: Card['file']['pageId'], id: string) =>
  (
    pageObjects(file, page)[id]!['content'] as { children: Array<{ children: Paragraph[] }> }
  ).children
    .flatMap((s) => s.children)
    .map((p) => [p.children.map((l) => l.text).join(''), p.listStyleType ?? 'none']);

async function write(c: Card, inner: string) {
  const plan = await patchPage(c.file, withInner(await read(c.file), c.ids.title, inner));
  const file = { ...simulate(c.file, plan.changes).post, pageId: c.file.pageId };
  return { plan, file, got: paragraphs(file, c.file.pageId, c.ids.title) };
}

describe('bullets in a text', () => {
  it('a <ul> is one bulleted paragraph per <li>, read back as list items and unchanged when sent back', async () => {
    const c = card();
    const { file, got, plan } = await write(
      c,
      '<p>Includes</p><ul><li>One</li><li><b>Two</b><br>more</li></ul>',
    );
    expect(got).toEqual([
      ['Includes', 'none'],
      ['One', 'disc'],
      ['Two', 'disc'],
      ['more', 'none'],
    ]);
    expect(plan.warnings.join('\n')).not.toMatch(/bullet|list-style/);
    const markup = await read(file);
    expect(markup.match(/display:list-item;list-style-type:disc/g)).toHaveLength(2);
    expect((await patchPage(file, markup)).changes).toEqual([]);
    // without them, the bullets go
    const plain = markup.replaceAll(/;?display:list-item;list-style-type:disc/g, '');
    const off = simulate(file, (await patchPage(file, plain)).changes).post;
    expect(paragraphs(off, file.pageId, c.ids.title).map((p) => p[1])).toEqual(
      got.map(() => 'none'),
    );
  });

  it('nested lists are flat; list-style none has no bullet; another marker is drawn as disc, warned', async () => {
    const { got, plan } = await write(
      card(),
      '<ul style="list-style:square"><li>A<ul><li>B</li></ul></li></ul><ul style="list-style:none"><li>C</li></ul>',
    );
    expect(got).toEqual([
      ['A', 'disc'],
      ['B', 'disc'],
      ['C', 'none'],
    ]);
    expect(plan.warnings.join('\n')).toMatch(/"square" drawn as disc/);
  });

  it.each([
    ['two blocks in an item', '<ul><li><p>a</p><p>b</p></li></ul>', ['a*', 'b']],
    ['text loose in a list', '<ul>before<li>a</li>after</ul>', ['before', 'a*', 'after']],
    ['text after a nested list', '<ul><li>a<ul><li>b</li></ul>c</li></ul>', ['a*', 'b*', 'c']],
    [
      'a list in a block of an item',
      '<ul><li><div>a<ul><li>b</li></ul></div></li></ul>',
      ['a*', 'b*'],
    ],
    ['an item that opens with a list', '<ul><li><ul><li>a</li></ul>b</li></ul>', ['a*', 'b']],
    ['blocks in blocks', '<div>a<div>b</div>c</div>', ['a', 'b', 'c']],
    ['a marker of text', `<ul style="list-style-type:'- '"><li>a</li></ul>`, ['a*']],
    ['no marker of its own', '<ul style="list-style:inherit"><li>a</li></ul>', ['a*']],
    ['an empty item', '<ul><li>a</li><li></li></ul>', ['a*', '*']],
  ])('%s: every paragraph in order, the bullet on the first of its item', async (_, html, want) => {
    const { got } = await write(card(), html);
    expect(got.map(([text, list]) => `${text!.trim()}${list === 'disc' ? '*' : ''}`)).toEqual(want);
  });

  it('numbered lists have no numbers, warned', async () => {
    const { got, plan } = await write(card(), '<ol><li>First</li><li>Second</li></ol>');
    expect(got).toEqual([
      ['First', 'none'],
      ['Second', 'none'],
    ]);
    expect(plan.warnings.filter((w) => /no numbered lists/.test(w))).toHaveLength(1);
  });

  it('a file of Penpot 2.19 / 2.20 has no bullets: the paragraphs are written, warned', async () => {
    const { got, plan } = await write(card(false), '<ul><li>One</li><li>Two</li></ul>');
    expect(got).toEqual([
      ['One', 'none'],
      ['Two', 'none'],
    ]);
    expect(plan.warnings.join('\n')).toMatch(/bullets not written.*2\.21/);
  });
});
