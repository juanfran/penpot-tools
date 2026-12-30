/**
 * Live end-to-end run of the MCP write mode against a real Penpot.
 *
 *   PENPOT_BASE_URL=http://localhost:3450 npx tsx scripts/e2e-live.mts
 *
 * Spawns `bin/mcp.mjs` over stdio with a temporary state file (selection =
 * a throwaway file it creates in the test project), drives every write tool
 * like an agent would, checks the stored file after each step, saves
 * Penpot's renders to tmp/verify/mcp/, logs timings and response sizes to
 * tmp/verify/mcp/log.md, and deletes the file (KEEP=1 keeps it).
 *
 * Token: PENPOT_TOKEN, else `token` of ~/.config/penpot-tools/state.json
 * (read, never printed; the user's selection there is not touched). Exits 1
 * when a step or a check fails.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { PenpotClient, type ReplicaFile } from '@penpot-tools/penpot-edit';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../../..');
const OUT = join(ROOT, 'tmp/verify/mcp');
const BASE = process.env['PENPOT_BASE_URL'] ?? 'http://localhost:3450';
const PROJECT = process.env['PENPOT_TEST_PROJECT_ID'] ?? '08e7d139-a774-812a-8009-01b8a3e029e3';
const TOKEN =
  process.env['PENPOT_TOKEN'] ??
  (
    JSON.parse(readFileSync(join(homedir(), '.config/penpot-tools/state.json'), 'utf8')) as {
      token: string;
    }
  ).token;

mkdirSync(OUT, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'pt-mcp-e2e-'));
const stateFile = join(tmp, 'state.json');
const log: string[] = ['# MCP live E2E', '', `instance ${BASE}`, ''];
const api = new PenpotClient({ baseUrl: BASE, token: TOKEN });

// An original design: "Fernly", a small mobile banking home screen.
const DESIGN = `
<div data-name="Fernly home" style="width:390px;height:844px;background:#f4f1ea;display:flex;flex-direction:column;gap:20px;padding:24px 20px;font-family:Inter">
  <div data-name="Header" style="display:flex;justify-content:space-between;align-items:center">
    <div data-name="Greeting" style="display:flex;flex-direction:column;gap:2px">
      <p data-name="Hello" style="font-size:13px;color:#6b6f66">Good morning</p>
      <p data-name="User name" style="font-size:20px;font-weight:700;color:#1f2a1f">Maya Okafor</p>
    </div>
    <div data-name="Avatar" style="width:44px;height:44px;border-radius:22px;background:#c9d8b6"></div>
  </div>
  <div data-name="Balance card" style="display:flex;flex-direction:column;gap:8px;padding:20px;border-radius:20px;background:linear-gradient(135deg,#2f5d3a,#4f8a5b)">
    <p data-name="Balance label" style="font-size:13px;color:#d9ead3">Total balance</p>
    <p data-name="Balance" style="font-size:34px;font-weight:700;color:#ffffff">€4,218.60</p>
    <p data-name="Balance delta" style="font-size:13px;color:#bfe3b4">+ €312.40 this month</p>
  </div>
  <div data-name="Actions" style="display:flex;gap:12px">
    <div data-name="Send" style="display:flex;flex:1;justify-content:center;padding:12px 0;border-radius:14px;background:#ffffff"><p data-name="Send label" style="font-size:14px;font-weight:600;color:#1f2a1f">Send</p></div>
    <div data-name="Request" style="display:flex;flex:1;justify-content:center;padding:12px 0;border-radius:14px;background:#ffffff"><p data-name="Request label" style="font-size:14px;font-weight:600;color:#1f2a1f">Request</p></div>
    <div data-name="Top up" style="display:flex;flex:1;justify-content:center;padding:12px 0;border-radius:14px;background:#ffffff"><p data-name="Top up label" style="font-size:14px;font-weight:600;color:#1f2a1f">Top up</p></div>
  </div>
  <p data-name="Activity title" style="font-size:16px;font-weight:700;color:#1f2a1f">Recent activity</p>
  <div data-name="Activity" style="display:flex;flex-direction:column;gap:10px">
    <div data-name="Row market" style="display:flex;align-items:center;gap:12px;padding:12px;border-radius:14px;background:#ffffff">
      <div data-name="Icon market" style="width:36px;height:36px;border-radius:18px;background:#f2d6a2"></div>
      <div data-name="Text market" style="display:flex;flex-direction:column;gap:2px;flex:1"><p data-name="Name market" style="font-size:14px;font-weight:600;color:#1f2a1f">Farmers market</p><p data-name="Date market" style="font-size:12px;color:#8a8e84">Today, 09:12</p></div>
      <p data-name="Amount market" style="font-size:14px;font-weight:600;color:#b4472f">− €23.50</p>
    </div>
    <div data-name="Row salary" style="display:flex;align-items:center;gap:12px;padding:12px;border-radius:14px;background:#ffffff">
      <div data-name="Icon salary" style="width:36px;height:36px;border-radius:18px;background:#bfe3b4"></div>
      <div data-name="Text salary" style="display:flex;flex-direction:column;gap:2px;flex:1"><p data-name="Name salary" style="font-size:14px;font-weight:600;color:#1f2a1f">Studio Lark salary</p><p data-name="Date salary" style="font-size:12px;color:#8a8e84">Yesterday</p></div>
      <p data-name="Amount salary" style="font-size:14px;font-weight:600;color:#2f5d3a">+ €2,450.00</p>
    </div>
    <div data-name="Row bike" style="display:flex;align-items:center;gap:12px;padding:12px;border-radius:14px;background:#ffffff">
      <div data-name="Icon bike" style="width:36px;height:36px;border-radius:18px;background:#cfd8f2"></div>
      <div data-name="Text bike" style="display:flex;flex-direction:column;gap:2px;flex:1"><p data-name="Name bike" style="font-size:14px;font-weight:600;color:#1f2a1f">City bike pass</p><p data-name="Date bike" style="font-size:12px;color:#8a8e84">Mon, 18:40</p></div>
      <p data-name="Amount bike" style="font-size:14px;font-weight:600;color:#b4472f">− €9.00</p>
    </div>
  </div>
</div>`;

interface Step {
  name: string;
  ms: number;
  chars: number;
  isError: boolean;
  text: string;
  image?: string;
}
const steps: Step[] = [];
const failedChecks: string[] = [];

async function main() {
  const transport = new StdioClientTransport({
    command: 'node',
    args: [join(ROOT, 'apps/mcp/bin/mcp.mjs')],
    cwd: join(ROOT, 'apps/mcp'),
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: process.env['HOME'] ?? '',
      PENPOT_BASE_URL: BASE,
      PENPOT_TOKEN: TOKEN,
      PENPOT_RANDOM_STATE_FILE: stateFile,
      PENPOT_JOURNAL_DIR: join(tmp, 'journal'),
      PENPOT_LOCK_DIR: join(tmp, 'locks'),
    },
    stderr: 'inherit',
  });
  const client = new Client({ name: 'e2e', version: '0' });
  await client.connect(transport);
  const instr = client.getInstructions() ?? '';
  const tools = (await client.listTools()).tools;
  const toolsChars = JSON.stringify(tools).length;
  log.push(
    `tools: ${tools.map((t) => t.name).join(', ')}`,
    `instructions: ${instr.length} chars (~${Math.round(instr.length / 4)} tokens); tool list: ${toolsChars} chars (~${Math.round(toolsChars / 4)} tokens)`,
    '',
  );

  let n = 0;
  const call = async (name: string, tool: string, args: Record<string, unknown>) => {
    const t0 = performance.now();
    const res = (await client.callTool({ name: tool, arguments: args }, undefined, {
      timeout: 180_000,
    })) as { content: Array<{ type: string; text?: string; data?: string }>; isError?: boolean };
    const ms = Math.round(performance.now() - t0);
    const text = res.content
      .filter((c) => c.type === 'text')
      .map((c) => c.text)
      .join('\n');
    const img = res.content.find((c) => c.type === 'image');
    const step: Step = { name, ms, chars: text.length, isError: !!res.isError, text };
    if (img?.data) {
      const file = `${String(++n).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-')}.png`;
      writeFileSync(join(OUT, file), Buffer.from(img.data, 'base64'));
      step.image = file;
    }
    steps.push(step);
    log.push(
      `## ${name} — \`${tool}\` ${ms} ms, ${text.length} chars (~${Math.round(text.length / 4)} tokens)${step.image ? `, image ${step.image}` : ''}${res.isError ? ' **isError**' : ''}`,
      '```',
      text.length > 4000 ? `${text.slice(0, 4000)}\n… (${text.length} chars)` : text,
      '```',
      '',
    );
    console.error(`[e2e] ${name}: ${ms} ms, ${text.length} chars${res.isError ? ' ERROR' : ''}`);
    return step;
  };
  const expectOk = (s: Step) => {
    if (s.isError) throw new Error(`${s.name} failed:\n${s.text}`);
    return s;
  };
  const fresh = (): Promise<ReplicaFile> => api.getFile(fileId);
  const objects = async () =>
    Object.values(
      (await fresh()).data.pagesIndex[pageId as never]!.objects as unknown as Record<
        string,
        Record<string, unknown>
      >,
    );
  const byName = async (name: string) => {
    const s = (await objects()).find((o) => o['name'] === name);
    if (!s) throw new Error(`no layer "${name}"`);
    return s;
  };
  const check = (cond: boolean, what: string) => {
    log.push(`- check: ${what}: ${cond ? 'OK' : 'FAILED'}`);
    if (!cond) {
      failedChecks.push(what);
      console.error(`[e2e] CHECK FAILED: ${what}`);
    }
  };

  // 0. a new file, through the tool -------------------------------------------
  const created = expectOk(
    await call('create file', 'pages', {
      ops: [{ op: 'create-file', name: `pt-mcp-e2e-${Date.now()}`, projectId: PROJECT }],
    }),
  );
  const fileId = /created file "[^"]+" ([0-9a-f-]{36})/.exec(created.text)![1]!;
  const pageId = /first page "[^"]+" ([0-9a-f-]{36})/.exec(created.text)![1]!;
  writeFileSync(stateFile, JSON.stringify({ baseUrl: BASE, selection: { fileId, pageId } }), {
    mode: 0o600,
  });
  try {
    // 1. import --------------------------------------------------------------
    const imp = expectOk(
      await call('import design', 'write_markup', { markup: DESIGN, screenshot: true }),
    );
    const shortBoardId = /created "Fernly home" ([0-9a-f]{8})/.exec(imp.text)?.[1];
    const board = await byName('Fernly home');
    const boardId = String(board['id']);
    check(
      !!shortBoardId && boardId.endsWith(shortBoardId) && board['type'] === 'frame',
      'board stored',
    );
    const texts = (await objects()).filter((o) => o['type'] === 'text');
    check(
      texts.every(
        (t) => Array.isArray(t['positionData']) && (t['positionData'] as unknown[]).length > 0,
      ),
      `all ${texts.length} texts have position data`,
    );

    // 2. read back ----------------------------------------------------------
    const read = expectOk(
      await call('read editable', 'get_html', { shapeId: boardId, editable: true }),
    );
    let markup = read.text.slice(read.text.indexOf('<!-- penpot'));
    writeFileSync(join(OUT, 'editable.html'), markup);
    const same = expectOk(await call('round trip unchanged', 'write_markup', { markup }));
    check(/nothing to write/.test(same.text), 'unchanged markup = nothing to write');

    // 3. patch: text ----------------------------------------------------------
    const before = await objects();
    expectOk(
      await call('patch text', 'write_markup', {
        markup: markup.replace('Maya Okafor', 'Maya O.'),
        screenshot: true,
      }),
    );
    {
      // The edited text and the boards hugging it may change; nothing else.
      const after = new Map((await objects()).map((o) => [o['id'], o]));
      const byId = new Map(before.map((o) => [o['id'], o]));
      const edited = before.find((o) => o['name'] === 'User name')!;
      const hugging = new Set<unknown>([edited['id']]);
      for (let p = byId.get(edited['parentId']); p && p['layoutItemHSizing'] === 'auto'; ) {
        hugging.add(p['id']);
        p = byId.get(p['parentId']);
      }
      const header = before.find((o) => o['name'] === 'Header')!;
      const inside = (o: Record<string, unknown>): boolean =>
        o['id'] === header['id'] ||
        (!!o['parentId'] && o['parentId'] !== o['id'] && inside(byId.get(o['parentId'])!));
      const box = ['x', 'y', 'width', 'height'] as const;
      const changed = before.filter((o) => {
        const n = after.get(o['id']);
        return !!n && box.some((k) => Math.abs(Number(o[k] ?? 0) - Number(n[k] ?? 0)) > 0.01);
      });
      const names = (l: Record<string, unknown>[]) => l.map((o) => o['name']).join(', ') || 'none';
      check(
        changed.every((o) => hugging.has(o['id'])),
        `text edit changes only the text and its hugging ancestors (${names(changed)})`,
      );
      check(
        !changed.some((o) => !inside(o)),
        `text edit moves nothing outside Header (${names(changed.filter((o) => !inside(o)))})`,
      );
      check(
        changed.every(
          (o) => Math.abs(Number(o['height']) - Number(after.get(o['id'])!['height'])) <= 0.01,
        ),
        'text edit changes no height',
      );
    }
    check(
      JSON.stringify((await byName('User name'))['content']).includes('Maya O.'),
      'text stored',
    );

    // re-read for the next edits
    const reread = async () => {
      const r = expectOk(await call('re-read', 'get_html', { shapeId: boardId, editable: true }));
      return r.text.slice(r.text.indexOf('<!-- penpot'));
    };
    markup = await reread();

    // colour
    const c = expectOk(
      await call('patch colour', 'write_markup', {
        markup: markup.replace('background-color:#f4f1ea', 'background-color:#eef3f8'),
        screenshot: true,
      }),
    );
    check(/1 mod-obj/.test(c.text), `colour edit = 1 mod-obj (${/changes: .*/.exec(c.text)?.[0]})`);
    markup = await reread();

    // reorder (move the bike row first) + add a row + prune the market row
    const rowRe = (n: string) =>
      new RegExp(`<div[^>]*data-name="Row ${n}"[\\s\\S]*?<!--end-->`, '');
    void rowRe;
    const startOf = (name: string) =>
      markup.lastIndexOf('<div', markup.indexOf(`data-name="${name}"`));
    const blockOf = (name: string) => {
      const s = startOf(name);
      // the row ends where the next sibling row (or the activity end) starts
      let depth = 0;
      const re = /<\/?div\b[^>]*>/g;
      re.lastIndex = s;
      let m: RegExpExecArray | null;
      while ((m = re.exec(markup))) {
        if (m[0].startsWith('</')) depth--;
        else depth++;
        if (depth === 0) return markup.slice(s, m.index + m[0].length);
      }
      throw new Error('unbalanced');
    };
    const bike = blockOf('Row bike');
    const salary = blockOf('Row salary');
    let reordered = markup.replace(bike, '').replace(salary, `${bike}${salary}`);
    const r = expectOk(
      await call('patch reorder', 'write_markup', { markup: reordered, screenshot: true }),
    );
    check(/mov-objects/.test(r.text), 'reorder = mov-objects');
    markup = await reread();
    const market = blockOf('Row market');
    const newRow = `<div data-name="Row coffee" style="display:flex;align-items:center;gap:12px;padding:12px;border-radius:14px;background:#ffffff" data-sizing="fill auto"><div data-name="Icon coffee" style="width:36px;height:36px;border-radius:18px;background:#e8c9b5"></div><div data-type="text" data-name="Name coffee" style="flex:1"><p style="font-family:Inter;font-size:14px;font-weight:600;color:#1f2a1f">Corner coffee</p></div><div data-type="text" data-name="Amount coffee"><p style="font-family:Inter;font-size:14px;font-weight:600;color:#b4472f">− €3.20</p></div></div>`;
    reordered = markup.replace(market, newRow);
    const a = await call('patch add + prune', 'write_markup', {
      markup: reordered,
      prune: true,
      screenshot: true,
    });
    if (a.isError) log.push('- note: add+prune refused, see response');
    check(
      !a.isError && /add-obj/.test(a.text) && /del-obj/.test(a.text),
      'add + prune = add-obj + del-obj',
    );

    // 4. edit ops -------------------------------------------------------------
    const e = expectOk(
      await call('edit ops', 'edit', {
        ops: [
          {
            op: 'rename',
            selector: { name: '/^Icon /', within: boardId },
            name: 'Avatar · {index}',
          },
          { op: 'duplicate', ids: boardId },
          { op: 'move', ids: '$1', dx: 40, dy: 0 },
          {
            op: 'group',
            selector: { name: '/^(Hello|User name)$/', within: boardId },
            name: 'Greeting texts',
          },
        ],
        screenshot: true,
      }),
    );
    const copyId = /op #1 duplicate: [^\n]*→ created ([0-9a-f]{8}) /.exec(e.text)?.[1];
    check(!!copyId, 'duplicate created a board');

    // 5. tokens ---------------------------------------------------------------
    const tk = expectOk(
      await call('tokens', 'tokens', {
        ops: [
          {
            op: 'create-set',
            name: 'Fernly',
            tokens: [
              { name: 'color.brand', type: 'color', value: '#2f5d3a' },
              { name: 'color.surface', type: 'color', value: '#ffffff' },
              { name: 'radius.card', type: 'border-radius', value: '16' },
            ],
          },
          { op: 'apply', selector: { name: '/^Row /', within: boardId }, token: 'radius.card' },
          { op: 'apply', selector: { name: 'Avatar', within: boardId }, token: 'color.brand' },
        ],
        screenshot: true,
      }),
    );
    const f5 = await fresh();
    check(f5.tokens?.sets.some((s) => s.name === 'Fernly') === true, 'token set stored');
    const all = await objects();
    const inBoard = (o: Record<string, unknown>) => {
      let p = o;
      for (let i = 0; i < 50 && p; i++) {
        if (p['id'] === boardId) return true;
        p = all.find((x) => x['id'] === p['parentId'])!;
      }
      return false;
    };
    const avatar = all.find((o) => o['name'] === 'Avatar' && inBoard(o));
    check(
      JSON.stringify(avatar?.['appliedTokens']).includes('color.brand') &&
        JSON.stringify(avatar?.['fills']).includes('#2f5d3a'),
      'token applied with its value',
    );
    void tk;

    // 6. components -----------------------------------------------------------
    const cmp = expectOk(
      await call('components', 'components', {
        ops: [
          {
            op: 'create',
            selector: { name: 'Balance card', within: boardId },
            name: 'Cards / Balance',
          },
          { op: 'instantiate', component: '$0', x: 900, y: 0 },
          { op: 'instantiate', component: '$0', x: 900, y: 200 },
          { op: 'override', id: '$2', layer: 'Balance', props: { text: '€9,999.00' } },
        ],
        screenshot: true,
      }),
    );
    const f6 = await fresh();
    check(Object.keys(f6.data.components ?? {}).length === 1, 'one component');
    void cmp;

    // 7. library colour -----------------------------------------------------
    expectOk(
      await call('library colour', 'library', {
        ops: [
          { op: 'add-color', name: 'Fern', path: 'Brand', color: '#4f8a5b' },
          {
            op: 'apply-color',
            color: 'Brand / Fern',
            selector: { name: 'Balance delta', within: boardId },
          },
        ],
      }),
    );
    const inOriginal = async (name: string) => {
      const objs = await objects();
      const ok = (o: Record<string, unknown>) => {
        let p: Record<string, unknown> | undefined = o;
        for (let i = 0; i < 50 && p; i++) {
          if (p['id'] === boardId) return true;
          if (p['parentId'] === p['id']) return false;
          p = objs.find((x) => x['id'] === p!['parentId']);
        }
        return false;
      };
      const s = objs.find((o) => o['name'] === name && ok(o));
      if (!s) throw new Error(`no layer "${name}" in the original board`);
      return s;
    };
    const delta = await inOriginal('Balance delta');
    check(JSON.stringify(delta['content']).includes('#4f8a5b'), 'library colour applied to text');

    // 8. undo the last write --------------------------------------------------
    const lastWrite = [...steps].reverse().find((s) => /writeId/.test(s.text))!;
    const writeId = /writeId ([0-9a-f-]{36})/.exec(lastWrite.text)![1]!;
    expectOk(await call('undo', 'undo', { writeId }));
    const delta2 = await inOriginal('Balance delta');
    check(!JSON.stringify(delta2['content']).includes('#4f8a5b'), 'undo restored the text colour');

    // 9. comments (not file changes) ------------------------------------------
    const me = await api.rpc<{ id: string; fullname: string }>('get-profile', {});
    const made = expectOk(
      await call('comment on a nested layer', 'comments', {
        ops: [
          {
            op: 'create',
            selector: { name: 'Balance delta', within: boardId },
            text: `@${me.fullname} is this delta weekly or monthly?`,
            mentions: [me.fullname],
          },
          { op: 'reply', thread: '$0', text: 'Monthly, per the brief.' },
          { op: 'resolve', thread: '$0' },
        ],
      }),
    );
    const seqn = Number(/thread #(\d+) /.exec(made.text)![1]);
    type LiveThread = {
      id: string;
      seqn: number;
      frameId: string;
      isResolved: boolean;
      content: string;
      mentions: string[];
      countComments: number;
    };
    const threadsNow = () => api.rpc<LiveThread[]>('get-comment-threads', { fileId });
    const t = (await threadsNow()).find((x) => x.seqn === seqn)!;
    check(t.frameId === boardId, 'thread filed under the top-level board');
    check(t.isResolved && t.countComments === 2, 'reply sent and thread resolved');
    check(
      t.content === `@[${me.fullname}](${me.id}) is this delta weekly or monthly?` &&
        t.mentions.includes(me.id),
      'mention stored as Penpot markup (once, in place) + mentions',
    );
    const listed = expectOk(await call('get_comments after', 'get_comments', { fileId, pageId }));
    check(
      listed.text.includes(`- #${seqn} · resolved · thread ${t.id} · on "Balance delta"`),
      'get_comments maps the pin to the layer, with number and id',
    );
    const shortId = new RegExp(`#${seqn}\\.2 \\(id (…[0-9a-f]{8})\\)`).exec(listed.text)?.[1];
    check(!!shortId, 'get_comments prints the comment short id');
    const first = expectOk(
      await call('edit a comment with a mention', 'comments', {
        ops: [{ op: 'edit', comment: `#${seqn}.1`, text: 'weekly or monthly?' }],
      }),
    );
    const takeBack = /to take back: undo\(\{writeId: "([^"]+)"\}\)/.exec(first.text)?.[1];
    expectOk(await call('undo the comment edit', 'undo', { writeId: takeBack }));
    const back = (await threadsNow()).find((x) => x.seqn === seqn)!;
    check(
      back.content === t.content && back.mentions.includes(me.id),
      'undo of a comment edit puts the old text and mentions back',
    );
    const edited = expectOk(
      await call('edit + delete comments', 'comments', {
        ops: [
          { op: 'edit', comment: shortId ?? `#${seqn}.2`, text: 'Monthly (confirmed).' },
          { op: 'delete', comment: `#${seqn}.2` },
          { op: 'reopen', thread: seqn },
          { op: 'delete-thread', thread: seqn },
        ],
      }),
    );
    check(
      /edited \(was "Monthly, per the brief\."\)/.test(edited.text) &&
        /deleted \(was "Monthly \(confirmed\)\."\)/.test(edited.text),
      'edit by short id; results quote the old text',
    );
    check(!(await threadsNow()).some((x) => x.seqn === seqn), 'thread deleted');

    // 10. lint + final render ---------------------------------------------------
    expectOk(await call('lint', 'lint', { shapeIds: [boardId] }));
    expectOk(await call('final page render', 'get_screenshot', { target: 'page' }));
    const fin = expectOk(
      await call('final round trip', 'get_html', { shapeId: boardId, editable: true }),
    );
    const finMarkup = fin.text.slice(fin.text.indexOf('<!-- penpot'));
    const zero = expectOk(await call('final unchanged', 'write_markup', { markup: finMarkup }));
    check(/nothing to write/.test(zero.text), 'final state round-trips with zero changes');
  } finally {
    await client.close().catch(() => undefined);
    if (process.env['KEEP'] !== '1') {
      await api.deleteFile(fileId as never).catch((e) => log.push(`delete failed: ${e}`));
      log.push('', `file ${fileId} deleted`);
    } else log.push('', `file ${fileId} kept`);
    log.push(
      '',
      '| step | ms | chars | ~tokens | image |',
      '| --- | --- | --- | --- | --- |',
      ...steps.map(
        (s) =>
          `| ${s.name}${s.isError ? ' (error)' : ''} | ${s.ms} | ${s.chars} | ${Math.round(s.chars / 4)} | ${s.image ?? ''} |`,
      ),
    );
    writeFileSync(join(OUT, 'log.md'), log.join('\n'));
    rmSync(tmp, { recursive: true, force: true });
  }
}

main().then(
  () => {
    console.error(`[e2e] ${steps.length} steps, ${failedChecks.length} failed check(s)`);
    process.exit(failedChecks.length ? 1 : 0);
  },
  (err) => {
    console.error(err);
    writeFileSync(join(OUT, 'log.md'), [...log, '', `FAILED: ${err?.stack ?? err}`].join('\n'));
    process.exit(1);
  },
);
