/**
 * Token budget: the tool listing (descriptions + input schemas) and the
 * server instructions are sent in every session. Detail belongs in the
 * resources (`penpot://write-guide`, `penpot://guide/<topic>`,
 * `penpot://ops/<tool>`). Raise a limit only for a new tool or argument,
 * after moving what can move into a resource.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { recipeFile } from './testing/fixture.ts';
import { createTestServer, type TestServer } from './testing/test-server.ts';
import { expectWithinBudget, textBlocks } from './testing/text-budget.ts';

const TOOLS_BUDGET = 16_360; // 13_500 + the comments tool + the prototype / export edit ops + the library sync and file ops + list_files consumersOf + download_asset batches / saving + get_html / get_page_overview maxChars + list_assets components catalog (kind, query, limit, offset) + download_asset layer export (shapeIds, selector, format, scale) + pages file / version ops (10 op names; fields in penpot://ops/pages) + list_files versionsOf + guide tool, lint maxChars, list_assets fonts, get_page_tokens format / outputPath, get_screenshot format (paid by trimming descriptions; measured 15_459) + write_markup import cell (grid placement) + edit move-to-page / copy-to-page / copy-to-file op names (fields in penpot://ops/edit) + pages project / team op names (6; fields in penpot://ops/pages) + upload_media fonts and URLs (font override) + edit flip and pages add-guide / update-guide / remove-guide / set-plugin-data (5 op names; fields in penpot://ops, semantics in penpot://guide/edit) + upload_media dryRun and the pages delete-font op name (paid in part by trimming the upload_media and pages descriptions) + tokens set-source, components annotate / duplicate / update-main, pages restore-project / pin-project / unpin-project, edit align / distribute (9 op names; fields in penpot://ops, semantics in the guides), list_files trashOf, lint integrity (paid by trimming the descriptions: detail in the guides) + the connect tool
const INSTRUCTIONS_BUDGET = 2_050;

let h: TestServer | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('listing budget', () => {
  it('tool descriptions + schemas and the instructions stay within budget', async () => {
    h = await createTestServer({ files: [recipeFile().file] });
    const { tools } = await h.client.listTools();
    const sizes = tools.map((t) => ({
      name: t.name,
      chars: (t.description ?? '').length + JSON.stringify(t.inputSchema).length,
    }));
    const total = sizes.reduce((n, s) => n + s.chars, 0);
    const instructions = h.client.getInstructions() ?? '';
    const largest = [...sizes].sort((a, b) => b.chars - a.chars).slice(0, 5);
    console.log(
      `tool listing ${total} chars (${tools.length} tools; largest ${largest.map((s) => `${s.name} ${s.chars}`).join(', ')}), instructions ${instructions.length}`,
    );
    expectWithinBudget('tool listing', TOOLS_BUDGET, sizes, total);
    expectWithinBudget(
      'instructions',
      INSTRUCTIONS_BUDGET,
      textBlocks(instructions),
      instructions.length,
    );
  });

  it('schemas drop the $schema URI and ±2^53 int bounds, keep strictness', async () => {
    h = await createTestServer({ files: [recipeFile().file] });
    const { tools } = await h.client.listTools();
    const json = JSON.stringify(tools);
    expect(json).not.toContain('$schema');
    expect(json).not.toContain(String(Number.MAX_SAFE_INTEGER));
    for (const t of tools)
      expect(t.inputSchema, t.name).toHaveProperty('additionalProperties', false);
    const markup = tools.find((t) => t.name === 'write_markup')!.inputSchema as {
      properties: Record<string, unknown>;
    };
    expect(markup.properties['index']).toMatchObject({ type: 'integer' });
  });

  it('every resource a tool description, the instructions or a guide names is registered', async () => {
    h = await createTestServer({ files: [recipeFile().file] });
    const { tools } = await h.client.listTools();
    const { resources } = await h.client.listResources();
    const uris = new Set(resources.map((r) => r.uri));
    const texts = [
      h.client.getInstructions() ?? '',
      ...tools.map((t) => t.description ?? ''),
      ...(await Promise.all(
        resources.map(async (r) => {
          const c = await h!.client.readResource({ uri: r.uri });
          return (c.contents[0] as { text: string }).text;
        }),
      )),
    ];
    const named = texts.flatMap((t) => t.match(/penpot:\/\/[\w/-]+/g) ?? []);
    // `penpot://ops/<tool>` and `penpot://guide/<topic>` are patterns
    const missing = [...new Set(named)].filter(
      (u) => !uris.has(u) && !/^penpot:\/\/(ops|guide)\/$/.test(u),
    );
    expect(missing).toEqual([]);
  });
});
