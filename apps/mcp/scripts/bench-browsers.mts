/**
 * Headless Chromium cost of an MCP session: browser processes, memory and
 * the time of an import and of the first and warm screenshots.
 *
 *   PENPOT_BASE_URL=… PENPOT_TEST_PROJECT_ID=… npx tsx scripts/bench-browsers.mts
 *
 * Session A: `write_markup` import into a throwaway file (created in the
 * test project, deleted at the end), a pause (an agent reading the result;
 * BENCH_GAP_MS, default 3000), then two `get_screenshot`s of a page (the
 * first and a warm one). Session B: a fresh server whose first call is a
 * `get_screenshot`. After each step: Chromium browsers and processes under
 * the server, their RSS / PSS, and the RSS / PSS of the whole server process
 * tree (/proc, Linux only; PSS splits shared pages, so it adds up).
 *
 * The screenshot target is BENCH_FILE_ID / BENCH_PAGE_ID (read only),
 * default the page of the file the import writes. Token: PENPOT_TOKEN
 * (never printed).
 */
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { PenpotClient } from '@penpot-tools/penpot-edit';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../../..');
const BASE = process.env['PENPOT_BASE_URL'] ?? 'http://localhost:3450';
const PROJECT = process.env['PENPOT_TEST_PROJECT_ID'];
const TOKEN = process.env['PENPOT_TOKEN'];
const GAP_MS = Number(process.env['BENCH_GAP_MS'] ?? 3000);
if (!PROJECT || !TOKEN) throw new Error('PENPOT_TEST_PROJECT_ID and PENPOT_TOKEN are required');

const DESIGN = `
<div data-name="Bench card" style="width:390px;display:flex;flex-direction:column;gap:12px;padding:24px;background:#f4f1ea;font-family:Inter">
  <p style="font-size:20px;font-weight:700;color:#1f2a1f">Good morning, Maya</p>
  <p style="font-size:14px;color:#6b6f66">Three things changed since yesterday: your balance, the rent reminder and a new message.</p>
  <div style="display:flex;gap:8px">
    <div style="display:flex;padding:10px 16px;border-radius:12px;background:#2f5d3a"><p style="font-size:14px;font-weight:600;color:#fff">Send</p></div>
    <div style="display:flex;padding:10px 16px;border-radius:12px;background:#fff"><p style="font-size:14px;font-weight:600;color:#1f2a1f">Request</p></div>
  </div>
</div>`;

interface Usage {
  /** Chromium browser (main) processes. */
  browsers: number;
  chromium: number;
  processes: number;
  rssMb: number;
  pssMb: number;
  /** RSS / PSS of the Chromium processes only. */
  chromiumRssMb: number;
  chromiumPssMb: number;
}

function children(pid: number): number[] {
  const out: number[] = [];
  for (const task of readdirSync(`/proc/${pid}/task`, { withFileTypes: false }) as string[]) {
    try {
      const list = readFileSync(`/proc/${pid}/task/${task}/children`, 'utf8').trim();
      if (list) out.push(...list.split(/\s+/).map(Number));
    } catch {
      /* gone */
    }
  }
  return out;
}

function usage(root: number): Usage {
  const seen: number[] = [];
  const stack = [root];
  while (stack.length) {
    const pid = stack.pop()!;
    seen.push(pid);
    try {
      stack.push(...children(pid));
    } catch {
      /* gone */
    }
  }
  let browsers = 0;
  let chromium = 0;
  let rss = 0;
  let pss = 0;
  let cRss = 0;
  let cPss = 0;
  for (const pid of seen) {
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      const rollup = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
      const r = Number(/^Rss:\s+(\d+)/m.exec(rollup)?.[1] ?? 0);
      const p = Number(/^Pss:\s+(\d+)/m.exec(rollup)?.[1] ?? 0);
      rss += r;
      pss += p;
      if (/chrom|headless_shell/i.test(cmd.split('\0')[0] ?? '')) {
        chromium++;
        cRss += r;
        cPss += p;
        // Children rewrite their command line into one string: match the whole.
        if (!cmd.includes('--type=')) browsers++;
      }
    } catch {
      /* gone */
    }
  }
  return {
    browsers,
    chromium,
    processes: seen.length,
    rssMb: Math.round(rss / 1024),
    pssMb: Math.round(pss / 1024),
    chromiumRssMb: Math.round(cRss / 1024),
    chromiumPssMb: Math.round(cPss / 1024),
  };
}

const rows: string[] = [];
function report(step: string, ms: number | null, u: Usage) {
  const row = `${step.padEnd(34)} ${ms === null ? '      ' : `${String(ms).padStart(5)}ms`}  browsers ${u.browsers}  chromium procs ${String(u.chromium).padStart(2)} RSS ${String(u.chromiumRssMb).padStart(4)} MB PSS ${String(u.chromiumPssMb).padStart(4)} MB  tree RSS ${String(u.rssMb).padStart(4)} MB PSS ${String(u.pssMb).padStart(4)} MB`;
  rows.push(row);
  console.error(`[bench] ${row}`);
}

async function session(stateFile: string, tmp: string) {
  const transport = new StdioClientTransport({
    command: 'node',
    args: [join(ROOT, 'apps/mcp/bin/mcp.mjs')],
    cwd: join(ROOT, 'apps/mcp'),
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: process.env['HOME'] ?? '',
      PENPOT_BASE_URL: BASE,
      PENPOT_TOKEN: TOKEN!,
      PENPOT_RANDOM_STATE_FILE: stateFile,
      PENPOT_JOURNAL_DIR: join(tmp, 'journal'),
      PENPOT_LOCK_DIR: join(tmp, 'locks'),
    },
    stderr: 'inherit',
  });
  const client = new Client({ name: 'bench', version: '0' });
  await client.connect(transport);
  const pid = transport.pid!;
  const call = async (tool: string, args: Record<string, unknown>) => {
    const t0 = performance.now();
    const r = (await client.callTool({ name: tool, arguments: args }, undefined, {
      timeout: 300_000,
    })) as { content: Array<{ type: string; text?: string }>; isError?: boolean };
    const ms = Math.round(performance.now() - t0);
    const text = r.content.map((c) => c.text ?? '').join('\n');
    if (r.isError) throw new Error(`${tool} failed: ${text.slice(0, 500)}`);
    if (tool === 'get_screenshot' && /APPROXIMATE/.test(text)) {
      throw new Error(`get_screenshot fell back to the converter preview: ${text.slice(0, 300)}`);
    }
    return { ms, text };
  };
  return { client, pid, call, close: () => client.close() };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const api = new PenpotClient({ baseUrl: BASE, token: TOKEN! });
  const file = await api.createFile(PROJECT!, `pt-bench-browsers-${Date.now()}`);
  const pageId = (await api.getFile(file.id)).data.pages[0]!;
  const shotTarget = {
    fileId: process.env['BENCH_FILE_ID'] ?? file.id,
    pageId: process.env['BENCH_PAGE_ID'] ?? pageId,
  };
  const tmp = mkdtempSync(join(tmpdir(), 'pt-mcp-bench-'));
  const stateFile = join(tmp, 'state.json');
  writeFileSync(
    stateFile,
    JSON.stringify({ baseUrl: BASE, selection: { fileId: file.id, pageId } }),
    { mode: 0o600 },
  );
  try {
    const a = await session(stateFile, tmp);
    try {
      report('A: started', null, usage(a.pid));
      const imp = await a.call('write_markup', { markup: DESIGN });
      report('A: write_markup import', imp.ms, usage(a.pid));
      await sleep(GAP_MS);
      report(`A: after ${GAP_MS} ms pause`, null, usage(a.pid));
      const s1 = await a.call('get_screenshot', { ...shotTarget, target: 'page' });
      report('A: get_screenshot (first)', s1.ms, usage(a.pid));
      const s2 = await a.call('get_screenshot', { ...shotTarget, target: 'page' });
      report('A: get_screenshot (warm)', s2.ms, usage(a.pid));
    } finally {
      await a.close();
    }
    const b = await session(stateFile, tmp);
    try {
      const s = await b.call('get_screenshot', { ...shotTarget, target: 'page' });
      report('B: get_screenshot (first call)', s.ms, usage(b.pid));
      const s2 = await b.call('get_screenshot', { ...shotTarget, target: 'page' });
      report('B: get_screenshot (warm)', s2.ms, usage(b.pid));
    } finally {
      await b.close();
    }
  } finally {
    await api.deleteFile(file.id);
  }
  console.log(rows.join('\n'));
}

await main();
