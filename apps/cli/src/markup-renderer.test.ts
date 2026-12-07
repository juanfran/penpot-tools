import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { frame, makeFile, rect, seed } from '@penpot-tools/penpot-edit/testing';
import { harness } from './test-helpers.ts';

const seen = vi.hoisted(() => [] as unknown[]);

vi.mock('@penpot-tools/markup', async (orig) => {
  const mod = await orig<typeof import('@penpot-tools/markup')>();
  return {
    ...mod,
    planMarkupPatch: (input: { penpot?: { renderer?: string } }) => {
      seen.push(input.penpot?.renderer);
      return mod.planMarkupPatch(input as never);
    },
    planMarkupImport: (input: { penpot?: { renderer?: string } }) => {
      seen.push(input.penpot?.renderer);
      throw new Error('captured');
    },
  };
});

describe('markup apply', () => {
  it("measures texts for the renderer the user's editor runs", async () => {
    const file = makeFile();
    const card = frame({ name: 'Card', x: 0, y: 0, width: 200, height: 120 });
    const sw = rect({
      name: 'Swatch',
      x: 20,
      y: 20,
      width: 60,
      height: 40,
      parentId: card.id,
      frameId: card.id,
    });
    seed(file, file.pageId, [card, sw]);
    const h = harness([file], {
      markup: {
        measure: async () => {
          throw new Error('layout measurement not expected');
        },
        measureText: async () => {
          throw new Error('text measurement not expected');
        },
      },
    });
    Object.assign(h.client, {
      editorRenderer: async () => ({ renderer: 'svg', reason: 'profile' }),
    });
    const got = await h.run('markup', 'get', '--file', file.id, '--shape', card.id);
    expect(got.code, got.err).toBe(0);
    const patch = join(h.dir, 'patch.html');
    writeFileSync(patch, got.out.replace('data-name="Swatch"', 'data-name="Brand"'));
    const r = await h.run('markup', 'apply', patch, '--file', file.id, '--target', card.id);
    expect(r.code, r.err).toBe(0);
    const imp = join(h.dir, 'import.html');
    writeFileSync(imp, '<p>Hi</p>');
    await h.run(
      'markup',
      'apply',
      imp,
      '--file',
      file.id,
      '--page',
      file.pageId,
      '--mode',
      'import',
    );
    expect(seen).toEqual(['svg', 'svg']);
  });
});
