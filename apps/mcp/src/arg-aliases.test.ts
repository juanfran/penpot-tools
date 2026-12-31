import { afterEach, describe, expect, it } from 'vitest';
import { frame, makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { normalizeArgs } from './arg-aliases.ts';
import { createTestServer, type TestServer } from './testing/test-server.ts';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function scene() {
  const f = makeFile();
  const card = frame({ name: 'Card', x: 0, y: 0, width: 200, height: 100 });
  const inner = frame({ name: 'Inner', parentId: card.id, frameId: card.id });
  const box = frame({ name: 'Box', x: 300, y: 0, width: 50, height: 50 });
  seed(f, f.pageId, [card, inner, box]);
  h = await createTestServer({ files: [f] });
  const call = async (tool: string, args: Record<string, unknown>) => {
    const r = await h!.callTool(tool, args);
    return { ...r, ok: !r.isError };
  };
  return { f, card: card.id, inner: inner.id, box: box.id, call };
}

describe('obvious names for an argument', () => {
  it('html, page, parentId and a string selector do what they say', async () => {
    const s = await scene();
    const find = await s.call('find', { selector: 'Inner', page: s.f.pageId });
    expect(find.text).toContain(`${s.inner} frame Card / Inner`);
    const move = await s.call('edit', {
      dryRun: true,
      page: s.f.pageId,
      ops: [{ op: 'reparent', selector: 'Box', parentId: s.card }],
    });
    expect(move.ok, move.text).toBe(true);
    const html = await s.call('write_markup', { dryRun: true, html: '<!-- penpot x --><p>' });
    expect(html.text).not.toMatch(/unknown argument|Required|expected string/i);
  });

  it('only where the name is not an argument itself, and the real one was not given', async () => {
    const s = await scene();
    expect(
      normalizeArgs('comments', { ops: [{ op: 'create', shapeId: 'x', content: 'Hi' }] }),
    ).toEqual({ ops: [{ op: 'create', shapeId: 'x', text: 'Hi' }] });
    // `page` is a field of its own here
    const copy = { ops: [{ op: 'copy-to-page', ids: 'x', page: 'Two' }] };
    expect(normalizeArgs('edit', copy)).toEqual(copy);
    const both = { page: 'a', pageId: 'b', selector: {} };
    expect(normalizeArgs('find', both)).toEqual(both);
    const ref = await s.call('find', { page: 'a', pageId: s.f.pageId, selector: {} });
    expect(ref.text).toContain('unknown argument(s) page');
  });

  it('strings inside a selector: names, ids and $N', () => {
    const sel = (selector: unknown) =>
      (normalizeArgs('edit', { ops: [{ op: 'hide', selector }] }) as any).ops[0].selector;
    const id = '11111111-1111-4111-8111-111111111111';
    expect(sel('$0')).toEqual({ ids: ['$0'] });
    expect(sel(id)).toEqual({ ids: [id] });
    expect(sel({ within: 'Card', childOf: id, any: ['A', { has: 'B' }] })).toEqual({
      within: { name: 'Card' },
      childOf: id,
      any: [{ name: 'A' }, { has: { name: 'B' } }],
    });
  });
});

describe('short ids, the ones the answers print', () => {
  it('within, childOf and a string selector take them, in find, edit and get_html', async () => {
    const s = await scene();
    const short = (id: string) => id.slice(-8);
    for (const selector of [
      { name: 'Inner', within: short(s.card) },
      { childOf: short(s.card) },
      short(s.inner),
      { any: [short(s.inner)] },
    ]) {
      const find = await s.call('find', { selector });
      expect(find.text).toContain(`${s.inner} frame Card / Inner`);
      const edit = await s.call('edit', { dryRun: true, ops: [{ op: 'hide', selector }] });
      expect(edit.ok, edit.text).toBe(true);
      expect(edit.text).toContain(`op #0 hide: ${s.inner}`);
      const html = await s.call('get_html', { selector, editable: true });
      expect(html.ok, html.text).toBe(true);
      expect(html.text).toContain(`data-id="${s.inner}"`);
    }
  });
});

describe('refusals that say where it goes', () => {
  it('an op of another tool names that tool', async () => {
    const s = await scene();
    const r = await s.call('tokens', { ops: [{ op: 'add-color', name: 'Red', color: '#f00' }] });
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/another tool has it: library\(\{ops:\[\{op:.{1,2}add-color/);
    const none = await s.call('tokens', { ops: [{ op: 'nope' }] });
    expect(none.text).toContain('valid ops: create-token');
  });

  it('dryRun inside an op goes at the top level', async () => {
    const s = await scene();
    const r = await s.call('edit', { ops: [{ op: 'hide', ids: s.box, dryRun: true }] });
    expect(r.ok).toBe(false);
    expect(r.text).toContain(
      'unknown field dryRun (dryRun goes at the top level of the call, next to ops: {dryRun: …, ops:[…]})',
    );
  });

  it('components: $N inside a selector', async () => {
    const s = await scene();
    const r = await s.call('components', {
      dryRun: true,
      ops: [
        { op: 'create', ids: s.card },
        { op: 'instantiate', component: '$0', x: 0, y: 300 },
        { op: 'override', selector: { name: 'Inner', within: '$1' }, props: { opacity: 0.5 } },
      ],
    });
    expect(r.ok, r.text).toBe(true);
    expect(r.text).toMatch(/op #2 override: .*shapes [0-9a-f-]{36}/);
    const bad = await s.call('components', {
      ops: [{ op: 'create', selector: { within: '$4' } }],
    });
    expect(bad.text).toContain('$4: op #4 has not run yet');
  });
});
