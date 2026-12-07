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
    const calls = [...res.text.matchAll(/^get_html\((\{.*\})\)  \/\//gm)].map(
      (m) => JSON.parse(m[1]!) as Record<string, unknown>,
    );
    expect(calls.length).toBeGreaterThan(0);
    for (const args of calls) {
      expect(args['components']).toBe('reference');
      const part = await h.callTool('get_html', args);
      expect(part.text, String(args['shapeId'])).not.toMatch(/## Outline/);
      expect(part.text.length).toBeLessThanOrEqual(8000);
    }
  });
});
