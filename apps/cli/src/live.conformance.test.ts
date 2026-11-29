/**
 * The CLI against a real Penpot (devenv). Runs every command in-process the
 * way CI would run the binary (fresh client, store and journal per call),
 * on a new file in the test project, deleted at the end (KEEP=1 keeps it).
 *
 *   PENPOT_CONFORMANCE=1 npx vitest run src/live.conformance.test.ts
 *
 * Renders land in tmp/verify/cli/ (Penpot's own renderer).
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  componentFullName,
  componentsOf,
  PenpotClient,
  type ReplicaFile,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import { conformanceEnv } from '@penpot-tools/penpot-edit/testing';
import { closeTextMeasurer } from '@penpot-tools/penpot-text';
import { main } from './main.ts';
import type { Runtime } from './runtime.ts';
import { FIXTURES } from './test-helpers.ts';

type Rec = Record<string, any>;
const cfg = conformanceEnv();
const OUT = new URL('../../../tmp/verify/cli/', import.meta.url).pathname;

const DESIGN = `
<div data-name="Run card" style="display:flex;flex-direction:column;gap:12px;padding:20px;width:280px;background:#ffffff;border-radius:16px">
  <p data-name="Title" style="font-family:Inter;font-size:20px;font-weight:700;color:#1d1d1f;margin:0">Morning run</p>
  <p data-name="Distance" style="font-family:Inter;font-size:14px;color:#3a3a3c;margin:0">5.2 km · 28 min</p>
  <p data-name="Hint" style="font-family:Inter;font-size:12px;color:#c7c7cc;margin:0">Synced from watch</p>
</div>`;

describe.skipIf(!cfg.enabled)('penpot-tools CLI (live)', () => {
  let token = '';
  let client: PenpotClient;
  let fileId = '' as Uuid;
  let dir = '';
  const log: string[] = [];

  async function cli(...argv: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const rt: Runtime = {
      io: { out: (s) => void out.push(s), err: (s) => void err.push(s) },
      env: {
        PENPOT_BASE_URL: cfg.baseUrl,
        PENPOT_TOKEN: token,
        PENPOT_TOOLS_JOURNAL_DIR: join(dir, 'journal'),
      },
      cwd: dir,
      lock: { dir: join(dir, 'locks') },
    };
    const t0 = Date.now();
    const code = await main(argv, rt);
    const o = out.join('');
    const e = err.join('');
    expect(o + e).not.toContain(token);
    log.push(`$ penpot-tools ${argv.join(' ')}   [exit ${code}, ${Date.now() - t0} ms]\n${o}${e}`);
    let json: any;
    try {
      json = JSON.parse(o);
    } catch {
      json = undefined;
    }
    return { code, out: o, err: e, json };
  }

  const fresh = (): Promise<ReplicaFile> => client.getFile(fileId);

  beforeAll(async () => {
    token = cfg.token();
    client = new PenpotClient({ baseUrl: cfg.baseUrl, token });
    dir = mkdtempSync(join(tmpdir(), 'penpot-cli-live-'));
    cpSync(join(FIXTURES, 'icons'), join(dir, 'icons'), { recursive: true });
    cpSync(join(FIXTURES, 'tokens.json'), join(dir, 'tokens.json'));
    writeFileSync(join(dir, 'card.html'), DESIGN);
    const f = await client.createFile(
      cfg.projectId as Uuid,
      `cli live ${new Date().toISOString()}`,
    );
    fileId = f.id;
    mkdirSync(OUT, { recursive: true });
  }, 60_000);

  afterAll(async () => {
    writeFileSync(join(OUT, 'log.txt'), log.join('\n'));
    await closeTextMeasurer().catch(() => undefined);
    if (fileId && process.env['KEEP'] !== '1') await client.deleteFile(fileId);
  }, 60_000);

  it('tokens sync: writes once, the second run changes nothing', async () => {
    const r1 = await cli('tokens', 'sync', 'tokens.json', '--file', fileId, '--json');
    expect(r1.code, r1.out + r1.err).toBe(0);
    expect(r1.json.status).toBe('written');
    const f1 = await fresh();
    expect(f1.tokens?.sets.map((s) => s.name)).toEqual(['core', 'dark']);
    expect(
      f1.tokens?.themes
        .filter((t) => t.group === 'Mode')
        .map((t) => t.name)
        .sort(),
    ).toEqual(['Dark', 'Light']);
    const r2 = await cli('tokens', 'sync', 'tokens.json', '--file', fileId, '--json');
    expect(r2.code).toBe(0);
    expect(r2.json).toMatchObject({ status: 'noop', changes: 0 });
    expect((await fresh()).revn).toBe(f1.revn);
  }, 120_000);

  it('icons sync: 3 components; re-sync after editing one changes only that one', async () => {
    const r1 = await cli('icons', 'sync', 'icons', '--file', fileId, '--page', 'Icons', '--json');
    expect(r1.code, r1.out + r1.err).toBe(0);
    expect(r1.json.icons.created).toEqual(['Icons / circle-check', 'Icons / home', 'Icons / star']);
    const f1 = await fresh();
    const comps = (f: ReplicaFile) =>
      Object.values(componentsOf(f))
        .filter((c) => !c.deleted)
        .map((c) => ({
          id: c.id,
          name: componentFullName(c),
          main: c.mainInstanceId,
          page: c.mainInstancePage,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    const before = comps(f1);
    expect(before.map((c) => c.name)).toEqual([
      'Icons / circle-check',
      'Icons / home',
      'Icons / star',
    ]);

    const again = await cli(
      'icons',
      'sync',
      'icons',
      '--file',
      fileId,
      '--page',
      'Icons',
      '--json',
    );
    expect(again.json, again.out).toMatchObject({ status: 'noop' });
    expect((await fresh()).revn).toBe(f1.revn);

    const home = join(dir, 'icons', 'home.svg');
    writeFileSync(
      home,
      readFileSync(home, 'utf8')
        .replace('x="10" y="14" width="4"', 'x="9" y="14" width="6"')
        .replace('</svg>', '  <rect x="16" y="4" width="2.5" height="5" fill="#2f6fde"/>\n</svg>'),
    );
    const r3 = await cli('icons', 'sync', 'icons', '--file', fileId, '--page', 'Icons', '--json');
    expect(r3.code, r3.out).toBe(0);
    expect(r3.json.icons).toMatchObject({
      updated: ['Icons / home'],
      unchanged: ['Icons / circle-check', 'Icons / star'],
    });
    const f3 = await fresh();
    expect(comps(f3)).toEqual(before);
    const pageId = before[0]!.page;
    const objs = (f: ReplicaFile) =>
      f.data.pagesIndex[pageId]!.objects as unknown as Record<string, Rec>;
    const tree = (f: ReplicaFile, id: string): Rec[] => {
      const s = objs(f)[id]!;
      return [s, ...((s['shapes'] as string[]) ?? []).flatMap((c) => tree(f, c))];
    };
    for (const c of before) {
      if (c.name === 'Icons / home') {
        expect(tree(f3, c.main).map((s) => s['type'])).toEqual(['frame', 'path', 'rect', 'rect']);
      } else {
        expect(tree(f3, c.main)).toEqual(tree(f1, c.main));
      }
    }
    // and one more run is a no-op again (what is stored compares equal to the source)
    const r4 = await cli('icons', 'sync', 'icons', '--file', fileId, '--page', 'Icons', '--json');
    expect(r4.json.status).toBe('noop');

    const shot = await cli(
      'render',
      '--file',
      fileId,
      '--page',
      'Icons',
      '--shape',
      before[1]!.main,
      '-o',
      join(OUT, 'icon-home.png'),
      '--scale',
      '8',
    );
    expect(shot.code, shot.out + shot.err).toBe(0);
  }, 240_000);

  let cardId = '';
  let pageId = '';
  let patchWrite = '';

  it('markup apply: import, then a patch of the text', async () => {
    const f0 = await fresh();
    pageId = f0.data.pages.find((p) => f0.data.pagesIndex[p]!.name !== 'Icons')!;
    const imp = await cli(
      'markup',
      'apply',
      'card.html',
      '--file',
      fileId,
      '--page',
      pageId,
      '--mode',
      'import',
      '--json',
    );
    expect(imp.code, imp.out + imp.err).toBe(0);
    expect(imp.json.status).toBe('written');
    cardId = imp.json.rootIds[0];
    const got = await cli('markup', 'get', '--file', fileId, '--shape', cardId);
    expect(got.code).toBe(0);
    expect(got.out).toContain('Morning run');
    writeFileSync(join(dir, 'card.edit.html'), got.out.replace('Morning run', 'Evening run'));
    writeFileSync(join(dir, 'card.same.html'), got.out);
    const same = await cli(
      'markup',
      'apply',
      'card.same.html',
      '--file',
      fileId,
      '--target',
      cardId,
      '--json',
    );
    expect(same.json, same.out).toMatchObject({ status: 'noop', changes: 0 });
    const patch = await cli(
      'markup',
      'apply',
      'card.edit.html',
      '--file',
      fileId,
      '--target',
      cardId,
      '--json',
    );
    expect(patch.code, patch.out + patch.err).toBe(0);
    expect(patch.json.status).toBe('written');
    patchWrite = patch.json.writeId;
    const objects = (await fresh()).data.pagesIndex[pageId]!.objects as unknown as Record<
      string,
      Rec
    >;
    const title = Object.values(objects).find((s) => s['name'] === 'Title')!;
    expect(JSON.stringify(title['content'])).toContain('Evening run');
    const shot = await cli(
      'render',
      '--file',
      fileId,
      '--shape',
      cardId,
      '-o',
      join(OUT, 'card.png'),
      '--scale',
      '2',
    );
    expect(shot.code, shot.err).toBe(0);
  }, 240_000);

  it('lint: flags the low-contrast hint and fails on error', async () => {
    const r = await cli('lint', '--file', fileId, '--page', pageId, '--format', 'json');
    expect(r.code).toBe(1);
    const issues = r.json.pages[0].issues as Rec[];
    expect(issues).toContainEqual(
      expect.objectContaining({ check: 'contrast', severity: 'error', name: 'Hint' }),
    );
    expect(
      issues
        .filter((i) => i.name === 'Title' || i.name === 'Distance')
        .filter((i) => i.check === 'contrast'),
    ).toEqual([]);
    const untok = issues.filter((i) => i.check === 'untokenized-value');
    expect(untok.length).toBeGreaterThan(0); // the file has tokens now, the card uses none
    const text = await cli('lint', '--file', fileId, '--fail-on', 'none');
    expect(text.code).toBe(0);
    const icons = await cli(
      'lint',
      '--file',
      fileId,
      '--page',
      'Icons',
      '--checks',
      'unnamed-layer,unintended-overlap,text-overflow',
      '--json',
    );
    expect(icons.json.counts).toMatchObject({ error: 0, warning: 0 });
  }, 120_000);

  it('undo: restores the text the patch changed', async () => {
    const u = await cli('undo', patchWrite, '--json');
    expect(u.code, u.out + u.err).toBe(0);
    expect(u.json.status).toBe('written');
    const objects = (await fresh()).data.pagesIndex[pageId]!.objects as unknown as Record<
      string,
      Rec
    >;
    const title = Object.values(objects).find((s) => s['name'] === 'Title')!;
    expect(JSON.stringify(title['content'])).toContain('Morning run');
    const again = await cli('undo', patchWrite, '--json');
    expect(again.json.warnings.join('\n')).toMatch(/already undone/);
  }, 120_000);
});
