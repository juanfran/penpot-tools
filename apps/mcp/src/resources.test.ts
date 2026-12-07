import { describe, expect, it } from 'vitest';
import { SET_KEYS } from '@penpot-tools/penpot-edit';
import { _guides, GUIDE_TOPICS } from './resources.ts';
import { OP_SPECS, opNames, type OpsTool } from './tools/write/op-specs.ts';

const { CONVERT_GUIDE: _convert, WRITE_GUIDE, ...topics } = _guides;

describe('write guide', () => {
  it('the edit set row lists exactly the keys `set` accepts', () => {
    const row = _guides.edit.split('\n').find((l) => l.startsWith('| set |'))!;
    const listed = row
      .replace(/^\| set \| `props` \(exact keys\): /, '')
      .replace(/ \|$/, '')
      .split(' ')
      .flatMap((k) => (k === 'r1..r4' ? ['r1', 'r2', 'r3', 'r4'] : [k]));
    for (const k of listed) expect(SET_KEYS, k).toContain(k);
    // `shadows` is an alias of `shadow`
    for (const k of SET_KEYS.filter((x) => x !== 'shadows')) expect(listed, k).toContain(k);
  });

  it('the core indexes every topic resource and stays short', () => {
    for (const t of Object.keys(GUIDE_TOPICS)) {
      expect(WRITE_GUIDE, t).toContain(`\`penpot://guide/${t}\`: `);
      expect(topics, t).toHaveProperty(t);
    }
    expect(Object.keys(topics).sort()).toEqual(Object.keys(GUIDE_TOPICS).sort());
    // read once per writing session: detail goes to a topic
    expect(WRITE_GUIDE.length).toBeLessThanOrEqual(8000);
  });

  it('every penpot:// uri the guides name exists', () => {
    const known = new Set([
      'penpot://write-guide',
      'penpot://supported-css',
      'penpot://convert-guide',
      ...Object.keys(GUIDE_TOPICS).map((t) => `penpot://guide/${t}`),
      ...Object.keys(OP_SPECS).map((t) => `penpot://ops/${t}`),
      'penpot://ops/<tool>',
    ]);
    const named = Object.values(_guides).flatMap((g) => g.match(/penpot:\/\/[\w/<>-]+/g) ?? []);
    expect(named.filter((u) => !known.has(u))).toEqual([]);
  });
});

describe('write guide vs op specs', () => {
  it('every op of every ops tool is named in its guide section', () => {
    const missing: string[] = [];
    for (const tool of Object.keys(OP_SPECS) as OpsTool[]) {
      const g = Object.values(topics).find((x) => x.includes(`\n## ${tool}\n`));
      expect(g, tool).toBeDefined();
      const at = g!.indexOf(`\n## ${tool}\n`);
      const end = g!.indexOf('\n## ', at + 3);
      const section = g!.slice(at, end < 0 ? undefined : end);
      for (const op of opNames(tool)) if (!section.includes(op)) missing.push(`${tool} ${op}`);
    }
    expect(missing).toEqual([]);
  });
});

describe('guide tool', () => {
  it('serves the resources by URI or name; none lists them; read-only serves its two', async () => {
    const { createTestServer } = await import('./testing/test-server.ts');
    const h = await createTestServer();
    try {
      const byUri = await h.callTool('guide', { topic: 'penpot://guide/layout' });
      expect(byUri.text).toBe(_guides.layout);
      expect((await h.callTool('guide', { topic: 'layout' })).text).toBe(_guides.layout);
      expect((await h.callTool('guide', { topic: 'write' })).text).toBe(_guides.WRITE_GUIDE);
      expect((await h.callTool('guide', { topic: 'ops/edit' })).text).toContain('- set {');
      const list = await h.callTool('guide', {});
      expect(list.text).toContain('guide/selectors, write-guide');
      const bad = await h.callTool('guide', { topic: 'nope' });
      expect(bad.isError).toBe(true);
      expect(bad.text).toContain('Topics: convert-guide');
      // refusals name the tool form too
      const refused = await h.callTool('edit', { ops: [{ op: 'move', ids: 'x', bogus: 1 }] });
      expect(refused.text).toContain('see: penpot://ops/edit (or guide({topic:"ops/edit"}))');
    } finally {
      await h.close();
    }
    const ro = await createTestServer({ mode: 'read-only' });
    try {
      expect((await ro.callTool('guide', {})).text).toBe('Topics: convert-guide, guide/selectors.');
    } finally {
      await ro.close();
    }
  });
});
