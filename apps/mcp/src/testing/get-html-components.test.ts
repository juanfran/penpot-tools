/**
 * get_html `components`: copies inline (default when it fits maxChars) or
 * each repeated component defined once, copies as uses with props
 * (`reference`, automatic when only it fits).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { dashboardFile } from './fixture.ts';
import { createTestServer, type TestServer } from './test-server.ts';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function setup() {
  const file = dashboardFile();
  h = await createTestServer({ files: [file] });
  return { h, page: { fileId: file.id, pageId: file.pageId } };
}

describe('get_html components', () => {
  it('reference: the Card is defined once and every copy uses it', async () => {
    const { h, page } = await setup();
    const inline = await h.callTool('get_html', { ...page, maxChars: 0 });
    const ref = await h.callTool('get_html', { ...page, maxChars: 0, components: 'reference' });
    expect(ref.isError, ref.text).toBe(false);
    expect(inline.text).not.toMatch(/data-define/);
    expect(ref.text).toMatch(/<template data-define="Card">/);
    expect(ref.text.match(/data-use="Card"/g)!.length).toBeGreaterThan(20);
    // the summary says how each copy kind is written
    expect(ref.text).toMatch(/- Card\*? ×\d+ .*· defined once as `Card` \(from a copy\), props /);
    expect(ref.text).toMatch(/_Defined once: `<template data-define="Name">`/);
    expect(ref.text.length).toBeLessThan(inline.text.length * 0.8);

    const jsx = await h.callTool('get_html', {
      ...page,
      maxChars: 0,
      format: 'jsx',
      components: 'reference',
    });
    expect(jsx.text).toMatch(/function Card\(\{/);
    expect(jsx.text).toMatch(/<Card /);
    expect(jsx.text).not.toMatch(/data-use=/);
    expect(jsx.text).toMatch(/_Defined once: a function component per component/);
  });

  it('unset: inline when it fits maxChars, else the references when they fit (and says so)', async () => {
    const { h, page } = await setup();
    const inline = await h.callTool('get_html', { ...page, maxChars: 0 });
    const ref = await h.callTool('get_html', { ...page, maxChars: 0, components: 'reference' });
    // a budget between the two
    const maxChars = Math.round((inline.text.length + ref.text.length) / 2);
    expect(ref.text.length).toBeLessThan(maxChars);
    const auto = await h.callTool('get_html', { ...page, maxChars });
    expect(auto.text).toMatch(
      /^note: components: "reference" \(each repeated component defined once\): the inline code is ~\d+k chars, over maxChars/,
    );
    expect(auto.text).toMatch(/<template data-define="Card">/);
    // the note counts toward maxChars
    expect(auto.text.length).toBeLessThanOrEqual(maxChars);
    // asked inline: the outline, not the references
    const asked = await h.callTool('get_html', { ...page, maxChars, components: 'inline' });
    expect(asked.text).toMatch(/## Outline/);
    expect(asked.text).not.toMatch(/data-define/);
    expect(asked.text).toContain('"components":"inline"');
  });

  it('an outline built from the references lists parts that come back as code', async () => {
    const { h, page } = await setup();
    const res = await h.callTool('get_html', { ...page, maxChars: 8000, components: 'reference' });
    expect(res.text).toMatch(/## Outline/);
    const example = JSON.parse(/^`get_html\((\{.*?\})\)` = /m.exec(res.text)![1]!) as Record<
      string,
      unknown
    >;
    expect(example['components']).toBe('reference');
    const ids = [...res.text.matchAll(/^ *- .* · id (\S+)$/gm)].map((m) => m[1]!);
    expect(ids.length).toBeGreaterThan(0);
    for (const shapeId of ids) {
      const part = await h.callTool('get_html', { ...example, shapeId });
      expect(part.text, shapeId).not.toMatch(/## Outline/);
      expect(part.text.length).toBeLessThanOrEqual(8000);
    }
  });

  it('an outline from the references: the everything-at-once call asks for them, sized as they come back', async () => {
    const { h, page } = await setup();
    const inline = await h.callTool('get_html', { ...page, maxChars: 0 });
    const ref = await h.callTool('get_html', { ...page, maxChars: 0, components: 'reference' });
    // both over: an outline, built from the references (auto's last try)
    const maxChars = Math.round(Math.min(inline.text.length, ref.text.length) / 3);
    const res = await h.callTool('get_html', { ...page, maxChars });
    expect(res.text).toMatch(/## Outline/);
    const whole = /Everything at once: `get_html\((\{.*?\})\)`/.exec(res.text);
    expect(whole, res.text.slice(-800)).not.toBeNull();
    const args = JSON.parse(whole![1]!) as Record<string, unknown>;
    expect(args['components']).toBe('reference');
    expect(args['maxChars']).toBe(0);
    const again = await h.callTool('get_html', args);
    expect(again.text.length).toBe(ref.text.length);
  });

  it("a layer's outline sizes the whole answer as it comes back (formatted), not the unformatted lower bound", async () => {
    const file = dashboardFile();
    h = await createTestServer({ files: [file] });
    const objects = file.data.pagesIndex[file.pageId]!.objects as Record<string, { name?: string }>;
    const mainId = Object.keys(objects).find((id) => objects[id]!.name === 'Main')!;
    const shape = { fileId: file.id, pageId: file.pageId, shapeId: mainId };
    const ref = await h.callTool('get_html', { ...shape, maxChars: 0, components: 'reference' });
    const res = await h.callTool('get_html', {
      ...shape,
      maxChars: Math.round(ref.text.length / 3),
      components: 'reference',
    });
    const m = /## Outline \(the code is (over |~)([\d.]+)k chars/.exec(res.text);
    expect(m, res.text.slice(0, 600)).not.toBeNull();
    expect(m![1]).toBe('~');
    const estimate = Number(m![2]) * 1000;
    expect(estimate / ref.text.length).toBeGreaterThan(0.85);
    expect(estimate / ref.text.length).toBeLessThan(1.15);
  });
});
