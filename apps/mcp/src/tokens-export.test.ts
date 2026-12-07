/**
 * get_page_tokens: the page's `:root` holds every applied token at its
 * resolved value (not only fill / stroke colours), and `format` exports the
 * active theme's tokens with the library colours and typographies.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { recipeFile, type RecipeFixture } from './testing/fixture.ts';
import { createTestServer, type TestServer } from './testing/test-server.ts';
import { tokenCss } from './tokens-export.ts';

let h: TestServer | undefined;
let dir: string | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

async function setup(): Promise<RecipeFixture> {
  const fx = recipeFile();
  h = await createTestServer({ files: [fx.file] });
  const res = await h.callTool('tokens', {
    ops: [
      {
        op: 'create-set',
        name: 'Core',
        tokens: [
          { name: 'color.brand', type: 'color', value: '#1d6f42' },
          { name: 'radius.card', type: 'border-radius', value: '{space.md} + 8' },
          { name: 'space.md', type: 'spacing', value: '16' },
          { name: 'size.$huge', type: 'sizing', value: '480' },
          {
            name: 'shadow.md',
            type: 'shadow',
            value: [{ offsetX: '0', offsetY: '4', blur: '8', spread: '0', color: '#00000033' }],
          },
          {
            name: 'type.title',
            type: 'typography',
            value: {
              fontFamily: ['Work Sans'],
              fontSize: '24',
              fontWeight: '700',
              lineHeight: '1.2',
            },
          },
        ],
      },
      { op: 'apply', ids: [fx.ids.button], token: 'color.brand' },
      { op: 'apply', ids: [fx.ids.card], token: 'radius.card' },
      { op: 'apply', ids: [fx.ids.card], token: 'space.md' },
    ],
  });
  expect(res.isError, res.text).toBe(false);
  const lib = await h.callTool('library', {
    ops: [
      { op: 'add-color', name: 'Ink', path: 'Text', color: '#222222' },
      {
        op: 'add-typography',
        name: 'Body',
        fontFamily: 'Inter',
        fontSize: 16,
        fontWeight: 400,
        lineHeight: 1.5,
      },
    ],
  });
  expect(lib.isError, lib.text).toBe(false);
  return fx;
}

describe('tokenCss', () => {
  it('writes each type as CSS', () => {
    expect(tokenCss({ type: 'spacing', resolved: 16 })).toBe('16px');
    expect(tokenCss({ type: 'rotation', resolved: 45 })).toBe('45deg');
    expect(tokenCss({ type: 'opacity', resolved: 0.8 })).toBe('0.8');
    expect(tokenCss({ type: 'font-weight', resolved: '700 italic' })).toBe('700');
    expect(tokenCss({ type: 'font-family', resolved: ['Work Sans', 'serif'] })).toBe(
      '"Work Sans", serif',
    );
    expect(
      tokenCss({
        type: 'shadow',
        resolved: [{ offsetX: 0, offsetY: 4, blur: 8, spread: 0, color: '#000', inset: false }],
      }),
    ).toBe('0px 4px 8px 0px #000');
    expect(tokenCss({ type: 'boolean', resolved: 'true' })).toBeUndefined();
    expect(tokenCss({ type: 'typography', resolved: { fontSize: 1 } as never })).toBeUndefined();
  });
});

describe('get_page_tokens', () => {
  it(':root holds every applied token at its resolved value', async () => {
    await setup();
    const res = await h!.callTool('get_page_tokens');
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain('## Applied on the page (CSS, resolved values)');
    expect(res.text).toContain('  --color-brand: #1d6f42;');
    // radius and spacing too, resolved through references
    expect(res.text).toContain('  --radius-card: 24px;');
    expect(res.text).toContain('  --space-md: 16px;');
  });

  it('format css / tailwind / dtcg: the active tokens, library colours and typographies', async () => {
    await setup();
    const css = await h!.callTool('get_page_tokens', { format: 'css' });
    expect(css.isError, css.text).toBe(false);
    expect(css.text).toContain('CSS: 5 token(s), 1 library colour(s), 2 typographies');
    expect(css.text).toContain('  --space-md: 16px;');
    expect(css.text).toContain('  --size-\\$huge: 480px;');
    expect(css.text).toContain('  --shadow-md: 0px 4px 8px 0px rgba(0, 0, 0, 0.2);');
    expect(css.text).toContain('  --color-text-ink: #222222;');
    expect(css.text).toMatch(
      /\.typo-type-title \{\n {2}font-family: "Work Sans";\n {2}font-size: 24px;\n {2}font-weight: 700;\n {2}line-height: 1\.2;\n\}/,
    );
    expect(css.text).toMatch(/\.typo-body \{\n {2}font-family: Inter;\n {2}font-size: 16px;/);
    const tw = await h!.callTool('get_page_tokens', { format: 'tailwind' });
    expect(tw.text).toContain('@theme {');
    expect(tw.text).toContain('  --color-brand: #1d6f42;');
    expect(tw.text).toContain('  --spacing-space-md: 16px;');
    expect(tw.text).toContain('  --radius-card: 24px;');
    expect(tw.text).toContain('  --text-type-title: 24px;');
    expect(tw.text).toContain('  --text-type-title--line-height: 1.2;');
    // get_html's var names resolve through aliases
    expect(tw.text).toContain('  --space-md: var(--spacing-space-md);');
    expect(tw.text).toContain('@utility typo-body {');
    const dtcg = await h!.callTool('get_page_tokens', { format: 'dtcg' });
    const json = JSON.parse(/```json\n([\s\S]*)```/.exec(dtcg.text)![1]!);
    expect(json.Core.space.md).toMatchObject({ $value: '16', $type: 'spacing' });
    expect(json.$metadata.activeSets).toEqual(['Core']);
  });

  it('tailwind: a token and a library colour that want one theme name never override each other', async () => {
    await setup();
    const res = await h!.callTool('tokens', {
      ops: [
        { op: 'create-token', set: 'Core', name: 'brand.primary', type: 'color', value: '#ff0000' },
      ],
    });
    expect(res.isError, res.text).toBe(false);
    const lib = await h!.callTool('library', {
      ops: [{ op: 'add-color', name: 'Primary', path: 'Brand', color: '#0000ff' }],
    });
    expect(lib.isError, lib.text).toBe(false);
    const tw = await h!.callTool('get_page_tokens', { format: 'tailwind' });
    // the library colour keeps the name get_html's code uses; the token takes a free one
    expect(tw.text).toContain('  --color-brand-primary: #0000ff;');
    expect(tw.text).toContain('  --color-brand-primary-2: #ff0000;');
    expect(tw.text).toContain('  --brand-primary: var(--color-brand-primary-2);');
    expect(tw.text.match(/--color-brand-primary:/g)).toHaveLength(1);
  });

  it('outputPath saves the export (type from the extension); an existing file needs overwrite', async () => {
    await setup();
    dir = await mkdtemp(join(tmpdir(), 'tokens-export-'));
    const cssPath = join(dir, 'tokens.css');
    const saved = await h!.callTool('get_page_tokens', { outputPath: cssPath });
    expect(saved.isError, saved.text).toBe(false);
    expect(saved.text).toContain(`saved to ${cssPath}`);
    expect(await readFile(cssPath, 'utf8')).toContain('--color-brand: #1d6f42;');
    const again = await h!.callTool('get_page_tokens', { outputPath: cssPath });
    expect(again.isError).toBe(true);
    expect(again.text).toContain('already exists; pass overwrite:true');
    const jsonPath = join(dir, 'tokens.json');
    await writeFile(jsonPath, 'old');
    const json = await h!.callTool('get_page_tokens', { outputPath: jsonPath, overwrite: true });
    expect(json.isError, json.text).toBe(false);
    expect(JSON.parse(await readFile(jsonPath, 'utf8'))).toHaveProperty('Core');
    const wrong = await h!.callTool('get_page_tokens', {
      format: 'tailwind',
      outputPath: join(dir, 'x.json'),
    });
    expect(wrong.text).toContain('must end in .css');
    const rel = await h!.callTool('get_page_tokens', { outputPath: 'tokens.css' });
    expect(rel.text).toContain('must be an absolute path');
  });
});
