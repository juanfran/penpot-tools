/**
 * A file made on one Penpot, used after its instance is upgraded: Penpot
 * migrates files, and that is where their format changes. Run by the
 * /new-penpot-version skill.
 *
 *   npx tsx scripts/upgrade-check.mts make     on the old version
 *   npx tsx scripts/upgrade-check.mts check    on the same instance, upgraded
 *
 * Needs PENPOT_BASE_URL, PENPOT_TOKEN and PENPOT_TEST_PROJECT_ID (what
 * `pnpm penpot:docker exec --` sets). The file, its markup and the undo
 * journal are kept in tmp/verify/upgrade between the two. `check` compares the
 * markup, edits a main whose copies have overrides, undoes that and then a
 * write made before the upgrade, lints, and exits 1 when something differs.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../tmp/verify/upgrade');
const KEPT = join(DIR, 'file.json');
const step = process.argv[2];
const { PENPOT_BASE_URL, PENPOT_TOKEN, PENPOT_TEST_PROJECT_ID: projectId } = process.env;
if ((step !== 'make' && step !== 'check') || !PENPOT_BASE_URL || !PENPOT_TOKEN || !projectId) {
  console.error('usage: pnpm penpot:docker exec -- … upgrade-check.mts make|check');
  process.exit(2);
}
if (step === 'make') rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
process.env['PENPOT_RANDOM_STATE_FILE'] = join(DIR, 'state.json');
process.env['PENPOT_JOURNAL_DIR'] = join(DIR, 'journal');
process.env['PENPOT_LOCK_DIR'] = join(DIR, 'locks');

const DESIGN = `
<div data-main="Icon / Dot" style="width:12px;height:12px;border-radius:6px;background:#16a34a"></div>
<div data-main="Icon / Square" style="width:12px;height:12px;background:#f59e0b"></div>
<div data-variants="Button" style="display:flex;gap:16px;padding:16px">
  <div data-main="Button" data-variant="Kind=Primary" style="display:flex;gap:8px;align-items:center;padding:12px 20px;border-radius:8px;background:#2563eb"><div data-component="Icon / Dot" data-name="Icon"></div><span data-name="Label" style="color:#fff;font:600 14px Inter">Button</span></div>
  <div data-main="Button" data-variant="Kind=Quiet" style="display:flex;gap:8px;align-items:center;padding:12px 20px;border-radius:8px;border:1px solid #2563eb"><div data-component="Icon / Dot" data-name="Icon"></div><span data-name="Label" style="color:#2563eb;font:600 14px Inter">Button</span></div>
</div>
<div data-name="Home" style="width:600px;display:flex;flex-direction:column;gap:12px;padding:20px;background:#fff">
  <h1 data-name="Title" style="font:700 24px Inter;margin:0">Hello <span style="color:#dc2626">you</span></h1>
  <div data-component="Button" data-variant="Kind=Primary" data-name="Own words"><span data-name="Label">Mine</span></div>
  <div data-component="Button" data-variant="Kind=Quiet" data-name="Swapped"><div data-component="Icon / Square" data-name="Icon"></div></div>
  <div data-name="Grid" style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><p data-name="A" style="font:400 14px Inter;margin:0">A</p><p data-name="B" style="font:400 14px Inter;margin:0">B</p></div>
</div>`;

const { createServer } = await import('../src/server.ts');
const [ours, theirs] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: 'upgrade', version: '0' });
await Promise.all([createServer({ mode: 'read-write' }).connect(ours), client.connect(theirs)]);

let failed = 0;
const check = (what: string, ok: boolean, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${ok || !detail ? '' : `\n${detail}`}`);
};
async function call(name: string, args: Record<string, unknown>): Promise<string> {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as Array<{ text?: string }>).map((c) => c.text ?? '').join('\n');
  if (r.isError) check(name, false, text.slice(0, 1500));
  return text;
}
const markup = async (fileId: string) =>
  // without the header, which says the revision
  (await call('get_html', { fileId, editable: true })).replace(/^<!-- .* -->\n/gm, '');
const writeId = (text: string) => /writeId (\S+)/.exec(text)?.[1] ?? '';
if (step === 'make') {
  const made = await call('pages', {
    ops: [{ op: 'create-file', name: 'zz upgrade', projectId }],
  });
  const fileId = /[0-9a-f]{8}-[0-9a-f-]{27}/.exec(made)?.[0] ?? '';
  await call('write_markup', { fileId, mode: 'import', markup: DESIGN });
  await call('tokens', {
    fileId,
    ops: [
      {
        op: 'create-set',
        name: 'base',
        tokens: [{ name: 'brand', type: 'color', value: '#2563eb' }],
      },
    ],
  });
  const before = await markup(fileId);
  const last = await call('edit', {
    fileId,
    ops: [{ op: 'set', selector: { name: 'Title' }, props: { text: 'Changed before' } }],
  });
  writeFileSync(
    KEPT,
    JSON.stringify({ fileId, before, html: await markup(fileId), writeId: writeId(last) }),
  );
  check(`made ${fileId}`, true);
} else {
  const was = JSON.parse(readFileSync(KEPT, 'utf8')) as Record<string, string>;
  const fileId = was['fileId']!;
  const same = async (what: string, want: string) => {
    const now = (await markup(fileId)).split('\n');
    const old = want.split('\n');
    const lines = [...now, ...old].filter((l) => !(now.includes(l) && old.includes(l)));
    check(what, !lines.length, lines.slice(0, 12).join('\n').slice(0, 3000));
  };
  await same('reads as before the upgrade', was['html']!);
  const edit = await call('edit', {
    fileId,
    ops: [
      {
        op: 'set',
        selector: { name: 'Label', within: { name: 'Button', component: 'main' } },
        props: { text: 'Changed after' },
      },
    ],
  });
  const now = await markup(fileId);
  check('a main can be edited', now.includes('Changed after'));
  check('a copy keeps its own words', now.includes('Mine'));
  await call('undo', { writeId: writeId(edit) });
  await same('undo of a new write', was['html']!);
  await call('undo', { writeId: was['writeId'] });
  await same('undo of a write made before the upgrade', was['before']!);
  const lint = await call('lint', { fileId, checks: ['integrity'] });
  check('the file is sound', /lint: 0 issue/.test(lint), lint.slice(0, 1500));
}
process.exit(failed ? 1 : 0);
