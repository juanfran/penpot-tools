/**
 * Preview an integration test fixture in the browser.
 * Usage: pnpm preview <name> [shape-id]
 * Example: pnpm preview card
 */

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { convertPage, convertShape } from '../converter/index';
import { extractTokens, tokensToCss } from '../converter/tokens';
import type { Page } from '../penpot.types.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

const [name, shapeId] = process.argv.slice(2);
if (!name) {
  const available = readdirSync(__dirname)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace('.json', ''))
    .sort();
  console.log('Usage: pnpm preview <name> [shape-id]\n');
  console.log('Available fixtures:');
  for (const f of available) console.log(`  ${f}`);
  process.exit(0);
}

const page = JSON.parse(readFileSync(join(__dirname, `${name}.json`), 'utf-8')) as Page;
const tokens = extractTokens(page.objects);
const ctx = {
  resolveImageUrl: (id: string) => `https://assets.example.com/${id}`,
  tokens,
  inferWrapFromPositions: true,
};
const shape = shapeId ? page.objects[shapeId] : undefined;
if (shapeId && !shape) {
  console.error(`Shape "${shapeId}" not found in ${name}.json`);
  process.exit(1);
}
const { html: fragment } = shape
  ? await convertShape(shape, page.objects, ctx)
  : await convertPage(page, ctx);

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Preview: ${name}</title>
<script src="https://cdn.tailwindcss.com"></script>
  <style>
${tokensToCss(tokens)}
  </style>
</head>
<body class="bg-gray-100 p-8">
  <p class="mb-4 font-sans text-sm text-gray-500">Preview: <strong>${name}</strong></p>
  ${fragment.trim()}
</body>
</html>
`;

const outPath = `/tmp/penpot-preview-${name}.html`;
writeFileSync(outPath, html);
console.log(`Wrote ${outPath}`);

try {
  execSync(`xdg-open ${outPath}`);
} catch {
  console.log(`Open it manually: ${outPath}`);
}
