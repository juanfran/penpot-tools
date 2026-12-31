import { describe, expect, it } from 'vitest';
import { SET_KEYS } from '@penpot-tools/penpot-edit';
import { _guides, FULL_TOPICS, GUIDE_TOPICS } from './resources.ts';
import { recipeFile } from './testing/fixture.ts';
import { expectWithinBudget, textBlocks } from './testing/text-budget.ts';
import { OP_SPECS, opNames, type OpsTool } from './tools/write/op-specs.ts';

const { CONVERT_GUIDE: _convert, WRITE_GUIDE, ...topics } = _guides;

describe('write guide', () => {
  it('the edit set row lists exactly the keys `set` accepts', () => {
    const row = _guides['edit-full'].split('\n').find((l) => l.startsWith('| set |'))!;
    const listed = row
      .replace(/^\| set \| `props` \(exact keys\): /, '')
      .replace(/ \|$/, '')
      .split(' ')
      .flatMap((k) => (k === 'r1..r4' ? ['r1', 'r2', 'r3', 'r4'] : [k]));
    for (const k of listed) expect(SET_KEYS, k).toContain(k);
    // `shadows` is an alias of `shadow`
    for (const k of SET_KEYS.filter((x) => x !== 'shadows')) expect(listed, k).toContain(k);
  });

  it('the core indexes every topic; a full one is named by its short page only', () => {
    for (const t of Object.keys(GUIDE_TOPICS)) {
      expect(WRITE_GUIDE, t).toContain(`\`penpot://guide/${t}\`: `);
      expect(topics, t).toHaveProperty(t);
    }
    const full = FULL_TOPICS.map((t) => `${t}-full`);
    expect(Object.keys(topics).sort()).toEqual([...Object.keys(GUIDE_TOPICS), ...full].sort());
    expect(WRITE_GUIDE).not.toMatch(/-full/);
    for (const t of FULL_TOPICS) expect(_guides[t], t).toContain(`penpot://guide/${t}-full`);
  });

  // Agents read the core and the topics it lists before they write, needed or
  // not: detail goes to a `-full` page, or to one read on a refusal.
  it('what agents read first stays short', () => {
    const within = (uri: string, budget: number, text: string) =>
      expectWithinBudget(uri, budget, textBlocks(text), text.length);
    within('penpot://write-guide', 5_300, WRITE_GUIDE);
    for (const t of FULL_TOPICS) within(`penpot://guide/${t}`, 1_900, _guides[t]);
  });

  it('every penpot:// uri the guides name exists', () => {
    const known = new Set([
      'penpot://write-guide',
      'penpot://supported-css',
      'penpot://convert-guide',
      ...Object.keys(topics).map((t) => `penpot://guide/${t}`),
      ...Object.keys(OP_SPECS).map((t) => `penpot://ops/${t}`),
      'penpot://ops/<tool>',
    ]);
    const named = Object.values(_guides).flatMap((g) => g.match(/penpot:\/\/[\w/<>-]+/g) ?? []);
    expect(named.filter((u) => !known.has(u))).toEqual([]);
  });
});

describe('examples', () => {
  /** The code of a guide's ```lang blocks. */
  const blocks = (guide: string, lang: string) =>
    [...guide.matchAll(new RegExp(`\`\`\`${lang}\\n([\\s\\S]*?)\`\`\``, 'g'))].map((m) => m[1]!);

  it('the ops of the core are accepted as written', async () => {
    const { createTestServer } = await import('./testing/test-server.ts');
    const fx = recipeFile();
    const h = await createTestServer({ files: [fx.file] });
    const layers: Record<string, string> = {
      '<text>': fx.ids.title,
      '<board>': fx.ids.card,
      '<layer>': fx.ids.chips,
      '<item>': fx.ids.chipA,
      'Buy button': 'Cook button',
    };
    try {
      const [edit, tokens] = blocks(WRITE_GUIDE, 'js');
      for (const [tool, block] of [
        ['edit', edit!],
        ['tokens', tokens!],
      ] as const) {
        const code = Object.entries(layers).reduce((c, [k, id]) => c.replaceAll(k, id), block);
        const lines = code.split('\n').filter((l) => l.startsWith('{'));
        // eslint-disable-next-line no-new-func -- our own guide, as an agent reads it
        const ops = lines.map((l) => new Function(`return (${l.replace(/ {3}\/\/.*/, '')})`)());
        expect(ops.length).toBeGreaterThan(2);
        const res = await h.callTool(tool, { ops, dryRun: true });
        expect(res.isError, res.text).toBe(false);
        expect(res.text).not.toMatch(/ignored|changed nothing/);
      }
    } finally {
      await h.close();
    }
  });

  it('the markup of the core and of the components page imports', async () => {
    const { createTestServer } = await import('./testing/test-server.ts');
    const h = await createTestServer({ files: [recipeFile().file] });
    try {
      for (const guide of [WRITE_GUIDE, _guides.components]) {
        const [markup] = blocks(guide, 'html');
        const res = await h.callTool('write_markup', { markup, dryRun: true });
        expect(res.isError, res.text).toBe(false);
        expect(res.text).not.toMatch(/content-box/);
        expect(res.text).toMatch(/created variant set .*Type=Primary/);
        expect(res.text).toMatch(/copies: "Button" \(Button \/ Type=Primary/);
      }
    } finally {
      await h.close();
    }
  }, 60_000);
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
