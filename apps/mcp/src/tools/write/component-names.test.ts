/** A component by the last part of its name: found, and the answer prints the whole name. */
import { afterEach, expect, it } from 'vitest';
import { frame, makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { createTestServer, type TestServer } from '../../testing/test-server.ts';

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

it('instantiate by the last part of the name; the answer has the whole one', async () => {
  const f = makeFile();
  const small = frame({ name: 'Card / Small', x: 0, y: 0, width: 100, height: 50 });
  seed(f, f.pageId, [small]);
  h = await createTestServer({ files: [f] });
  const made = await h.callTool('components', { ops: [{ op: 'create', ids: small.id }] });
  expect(made.isError, made.text).toBe(false);
  const r = await h.callTool('components', {
    ops: [{ op: 'instantiate', component: 'Small', x: 0, y: 200 }],
  });
  expect(r.isError, r.text).toBe(false);
  expect(r.text).toMatch(/op #0 instantiate: component "Card \/ Small" [0-9a-f-]{36} shapes/);
});
