/**
 * CLI script: fetch a Penpot page and output its HTML.
 *
 * Usage:
 *   npx tsx src/penpot-to-html.ts --file-id <uuid> [--page-id <uuid>] [--shape-id <uuid>] [--output <path>] [--base-url <url>]
 *   npx tsx src/penpot-to-html.ts --url "https://design.penpot.app/#/workspace?file-id=...&page-id=..." [--shape-id <uuid>] [--output <path>]
 *
 * Authentication:
 *   PENPOT_TOKEN=<access-token>
 *
 * Optional env vars:
 *   PENPOT_BASE_URL   Penpot instance (default: https://design.penpot.app).
 *                     The instance root or its `/api/main` URL both work.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { convertPage, convertShape, buildPenpotFontsCss } from './converter/index.js';
import { extractTokens, tokensToCss } from './converter/tokens.js';
import type { Page, Uuid } from './penpot.types.js';
import type { ConverterContext, FontInfo } from './converter/types.js';

// ---------------------------------------------------------------------------
// CLI arg parsing
// ---------------------------------------------------------------------------

interface Args {
  fileId: string;
  pageId?: string;
  shapeId?: string;
  output?: string;
  baseUrl?: string;
  cache: boolean;
}

function parsePenpotUrl(raw: string): { fileId: string; pageId?: string } {
  // Penpot workspace URLs use a hash fragment:
  // https://design.penpot.app/#/workspace?team-id=...&file-id=...&page-id=...
  // URLSearchParams can't parse fragment query strings directly, so we extract
  // the query portion from the hash manually.
  const hashIndex = raw.indexOf('#');
  const queryString = hashIndex !== -1 ? raw.slice(hashIndex + 1) : raw;
  const questionIndex = queryString.indexOf('?');
  const params = new URLSearchParams(
    questionIndex !== -1 ? queryString.slice(questionIndex + 1) : queryString,
  );

  const fileId = params.get('file-id');
  if (!fileId) {
    console.error('Error: could not extract file-id from the provided URL');
    process.exit(1);
  }

  const pageId = params.get('page-id') ?? undefined;
  return { fileId, pageId };
}

function parseArgs(argv: string[]): Args {
  const args = argv.slice(2);
  const get = (flag: string): string | undefined => {
    const idx = args.indexOf(flag);
    return idx !== -1 ? args[idx + 1] : undefined;
  };

  const rawUrl = get('--url');
  const { fileId, pageId } = rawUrl
    ? parsePenpotUrl(rawUrl)
    : { fileId: get('--file-id'), pageId: get('--page-id') };
  if (!fileId) {
    console.error('Error: --file-id is required (or use --url <penpot-workspace-url>)');
    process.exit(1);
  }

  return {
    fileId,
    pageId,
    shapeId: get('--shape-id'),
    output: get('--output'),
    baseUrl: get('--base-url'),
    cache: args.includes('--cache'),
  };
}

// ---------------------------------------------------------------------------
// Penpot API client
// ---------------------------------------------------------------------------

class PenpotClient {
  private headers: Record<string, string>;

  constructor(
    private readonly apiBase: string,
    token: string,
  ) {
    this.headers = {
      Authorization: `Token ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  async getPage(fileId: string, pageId?: string): Promise<Page> {
    const params: Record<string, string> = { 'file-id': fileId };
    if (pageId) params['page-id'] = pageId;

    const url = `${this.apiBase}/methods/get-page?${new URLSearchParams(params).toString()}`;

    const res = await fetch(url, { method: 'GET', headers: this.headers });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`get-page failed (${res.status}): ${text}`);
    }
    return (await res.json()) as Page;
  }
}

// ---------------------------------------------------------------------------
// Image URL resolver
// ---------------------------------------------------------------------------

function makeImageResolver(apiBase: string): (id: Uuid) => string {
  const origin = new URL(apiBase).origin;
  return (id: Uuid) => `${origin}/assets/by-file-media-id/${id}`;
}

// ---------------------------------------------------------------------------
// HTML wrapper
// ---------------------------------------------------------------------------

function wrapHtml(
  body: string,
  fontsCss: string,
  tokens: Map<string, string>,
  baseUrl: string,
): string {
  const fontsBlock = fontsCss ? `  <style>${fontsCss}</style>` : '';
  const preconnect = fontsCss ? `  <link rel="preconnect" href="${baseUrl}" />` : '';
  const styleBlock = `  <style>
    body {
      background-color: #e8e9ea;
    }
  ${tokensToCss(tokens)}
  </style>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Penpot Export</title>
  <script src="https://cdn.tailwindcss.com"></script>
${styleBlock}
${preconnect}
${fontsBlock}
</head>
<body>
${body}
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Cache helpers
// ---------------------------------------------------------------------------

function cachePath(fileId: string, pageId: string): string {
  return path.join('cache', `${fileId}-${pageId}.json`);
}

async function loadCache(fileId: string, pageId: string): Promise<Page | null> {
  try {
    const raw = await fs.readFile(cachePath(fileId, pageId), 'utf8');
    return JSON.parse(raw) as Page;
  } catch {
    return null;
  }
}

async function saveCache(fileId: string, page: Page): Promise<void> {
  await fs.mkdir('cache', { recursive: true });
  await fs.writeFile(cachePath(fileId, page.id), JSON.stringify(page), 'utf8');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/**
 * `https://penpot.example.com` and `https://penpot.example.com/api/main` both
 * become the latter, so `PENPOT_BASE_URL` takes the same value as for the
 * viewer and the MCP (instance root) while old `/api/main` values keep working.
 */
function toApiBase(url: string): string {
  const root = url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api(\/main)?$/, '');
  return `${root}/api/main`;
}

async function main(): Promise<void> {
  const { fileId, pageId, shapeId, output, baseUrl: cliBaseUrl, cache } = parseArgs(process.argv);

  const apiBase = toApiBase(
    cliBaseUrl ?? process.env['PENPOT_BASE_URL'] ?? 'https://design.penpot.app',
  );

  let page: Page | null = null;

  if (cache && pageId) {
    page = await loadCache(fileId, pageId);
    if (page) {
      console.error(`Using cached file: ${cachePath(fileId, pageId)}`);
    }
  }

  if (!page) {
    const token = process.env['PENPOT_TOKEN'];
    if (!token) {
      console.error('Error: set PENPOT_TOKEN to a Penpot access token.');
      process.exit(1);
    }
    const client = new PenpotClient(apiBase, token);
    page = await client.getPage(fileId, pageId);
    await saveCache(fileId, page);
  }

  const tokens = extractTokens(page.objects);

  const ctx: ConverterContext = {
    resolveImageUrl: makeImageResolver(apiBase),
    tokens,
    inferWrapFromPositions: true,
  };

  let body: string;
  let fonts: FontInfo[];

  if (shapeId) {
    const shape = page.objects[shapeId];
    if (!shape) {
      console.error(`Error: shape "${shapeId}" not found in page.`);
      process.exit(1);
    }
    ({ html: body, fonts } = await convertShape(shape, page.objects, ctx));
  } else {
    ({ html: body, fonts } = await convertPage(page, ctx));
  }

  const penpotOrigin = new URL(apiBase).origin;
  const fontsCss = await buildPenpotFontsCss(fonts, { baseUrl: penpotOrigin });
  const html = wrapHtml(body, fontsCss, tokens, penpotOrigin);

  if (output) {
    await fs.writeFile(output, html, 'utf8');
    console.error(`Saved to ${output}`);
  } else {
    process.stdout.write(html);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
