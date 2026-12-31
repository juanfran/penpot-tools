/**
 * The commands no other live suite sends, through the MCP's own tools against
 * a real Penpot, without its editor: versions, files, projects, teams,
 * comments, library links and team fonts. Everything happens in a team made
 * for the run, deleted with all it holds at the end, also after a failure.
 *
 *   PENPOT_CONFORMANCE=1 npx vitest run src/api.conformance.test.ts
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { isPenpot221File, PenpotClient, type Uuid } from '@penpot-tools/penpot-edit';
import { closeTextMeasurer } from '@penpot-tools/penpot-text';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { conformanceEnv } from '../../../packages/penpot-edit/src/testing/conformance-env.ts';
import { configureRuntime } from './runtime.ts';
import { createServer } from './server.ts';

type Rec = Record<string, unknown>;
type Row = { id: string; name: string } & Rec;

const CONF = conformanceEnv();
const TEAM_PREFIX = 'conformance-api-';
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';

/** Teams a killed run left: this suite's exact name, made over an hour ago. */
const staleTeams = (teams: Row[], now = Date.now()) =>
  teams.filter((t) => {
    const made = new RegExp(`^${TEAM_PREFIX}(\\d{13})$`).exec(t.name)?.[1];
    return made && now - Number(made) > 3_600_000;
  });

it('only teams an earlier run left are stale', () => {
  const now = 1_800_000_000_000;
  const names = [
    `${TEAM_PREFIX}${now - 3_600_001}`,
    `${TEAM_PREFIX}${now - 3_599_000}`,
    `${TEAM_PREFIX}${now - 3_600_001}-mine`,
    `my ${TEAM_PREFIX}${now - 3_600_001}`,
    `${TEAM_PREFIX}1`,
    'Default',
  ];
  const teams = names.map((name) => ({ id: name, name }));
  expect(staleTeams(teams, now).map((t) => t.name)).toEqual([names[0]]);
});

describe.skipIf(!CONF.enabled)('file, team and library commands (real backend)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'penpot-api-conf-'));
  const started = Date.now();
  const teamName = `${TEAM_PREFIX}${started}`;
  let mcp: Client;
  let penpot: PenpotClient;
  let teamId = '';
  let projectId = '';
  let fileId = '';

  /** Call a tool; its text. An error answer fails the test. */
  async function call(name: string, args: Rec): Promise<string> {
    const res = (await mcp.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: Array<{ text?: string }>;
    };
    const text = res.content.map((c) => c.text ?? '').join('\n');
    expect(res.isError, text).not.toBe(true);
    return text;
  }
  const pages = (op: Rec, file?: string) =>
    call('pages', { ops: [op], ...(file ? { fileId: file } : {}) });
  const library = (op: Rec, file: string) => call('library', { ops: [op], fileId: file });
  const idIn = (text: string, before: string) => {
    const id = new RegExp(`${before} (${UUID})`).exec(text)?.[1];
    expect(id, text).toBeDefined();
    return id!;
  };
  const newFile = async (name: string, project = projectId) =>
    idIn(await pages({ op: 'create-file', name, projectId: project }), `created file "${name}"`);
  const newProject = async (name: string) =>
    idIn(await pages({ op: 'create-project', name, teamId }), `created project "${name}"`);

  const layer = async (name: string, file = fileId) => {
    const { data } = await penpot.getFile(file as Uuid);
    const all = Object.values(data.pagesIndex[data.pages[0]!]!.objects) as unknown as Row[];
    return all.find((o) => o.name === name)!;
  };
  const projects = () =>
    penpot
      .rpc<Row[]>('get-projects', { teamId })
      .then((list) => list.filter((p) => !p['deletedAt']));
  const filesOf = (id: string) => penpot.rpc<Row[]>('get-project-files', { projectId: id });

  beforeAll(async () => {
    vi.stubEnv('PENPOT_BASE_URL', CONF.baseUrl);
    vi.stubEnv('PENPOT_TOKEN', CONF.token());
    vi.stubEnv('PENPOT_RANDOM_STATE_FILE', join(dir, 'state.json'));
    penpot = new PenpotClient({ baseUrl: CONF.baseUrl, token: CONF.token() });
    const server = createServer({
      mode: 'read-write',
      runtime: {
        journalDir: join(dir, 'journal'),
        lockDir: join(dir, 'locks'),
        prewarmRender: false,
        shortIds: false,
      },
    });
    const [ours, theirs] = InMemoryTransport.createLinkedPair();
    mcp = new Client({ name: 'penpot-tools-conformance', version: '0' });
    await server.connect(theirs);
    await mcp.connect(ours);

    for (const { id } of staleTeams(await penpot.rpc<Row[]>('get-teams', {})))
      await penpot.rpc('delete-team', { id });
    teamId = idIn(await pages({ op: 'create-team', name: teamName }), `created team "${teamName}"`);
    projectId = await newProject('Main');
    fileId = await newFile('Design');
    await call('write_markup', {
      fileId,
      markup:
        '<div data-name="Card" style="width:200px;height:100px;background:#ffffff"><p data-name="Title" style="font-family:Inter;font-size:16px">Hello</p></div>',
    });
  }, 60_000);

  afterAll(async () => {
    try {
      if (teamId) await penpot.rpc('delete-team', { id: teamId });
    } finally {
      await mcp?.close();
      await closeTextMeasurer();
      configureRuntime({});
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('versions: save, restore, write again, rename, lock, delete', async () => {
    const card = await layer('Card');
    const opacity = (value: number) =>
      call('edit', { fileId, ops: [{ op: 'set', ids: card.id, props: { opacity: value } }] });
    const saved = async () =>
      (await penpot.rpc<Rec[]>('get-file-snapshots', { fileId })).filter(
        (v) => v['createdBy'] === 'user',
      );

    await pages({ op: 'save-version', label: 'first' }, fileId);
    await opacity(0.5);
    await pages({ op: 'restore-version', id: 'first', confirm: true }, fileId);
    expect((await layer('Card'))['opacity'] ?? 1).toBe(1);
    // Penpot ≥ 2.21 does not keep the state before a restore: the tool saves it
    const backup = (await saved()).find((v) => v['label'] === 'Before restoring first');
    expect(!!backup).toBe(isPenpot221File(await penpot.getFile(fileId as Uuid)));
    if (backup) await pages({ op: 'delete-version', id: 'Before restoring first' }, fileId);
    await opacity(0.3);
    expect((await layer('Card'))['opacity']).toBe(0.3);

    await pages({ op: 'rename-version', id: 'first', label: 'renamed' }, fileId);
    await pages({ op: 'lock-version', id: 'renamed' }, fileId);
    expect(await saved()).toMatchObject([{ label: 'renamed', lockedBy: expect.any(String) }]);
    await pages({ op: 'unlock-version', id: 'renamed' }, fileId);
    expect((await saved())[0]!['lockedBy'] ?? null).toBeNull();
    await pages({ op: 'delete-version', id: 'renamed' }, fileId);
    expect(await saved()).toEqual([]);
  }, 60_000);

  it('files: duplicate, rename, move, delete, restore', async () => {
    const other = await newProject('Other');
    const copy = idIn(await pages({ op: 'duplicate-file', name: 'Copy' }, fileId), '→ "Copy"');
    expect((await layer('Card', copy)).name).toBe('Card');
    await pages({ op: 'rename-file', name: 'Moved' }, copy);
    await pages({ op: 'move-file', projectId: other }, copy);
    expect(await filesOf(other)).toMatchObject([{ id: copy, name: 'Moved' }]);
    expect((await filesOf(projectId)).map((f) => f.id)).not.toContain(copy);

    await pages({ op: 'delete-file', confirm: 'Moved' }, copy);
    expect(await filesOf(other)).toEqual([]);
    await pages({ op: 'restore-file' }, copy);
    expect(await filesOf(other)).toMatchObject([{ id: copy }]);
  }, 60_000);

  it('projects: rename, pin, unpin, delete, restore', async () => {
    const id = await newProject('Draft ideas');
    const project = async () => (await projects()).find((p) => p.id === id);
    const file = await newFile('Idea', id);
    await pages({ op: 'rename-project', projectId: id, name: 'Ideas' });
    await pages({ op: 'pin-project', projectId: id });
    expect(await project()).toMatchObject({ name: 'Ideas', isPinned: true });
    await pages({ op: 'unpin-project', projectId: id });
    expect((await project())!['isPinned']).toBe(false);
    await pages({ op: 'delete-project', projectId: id, confirm: 'Ideas' });
    expect(await project()).toBeUndefined();
    await pages({ op: 'restore-project', projectId: id });
    // Penpot's delete job, about 3 s after the delete, trashes it again
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    expect(await project()).toMatchObject({ name: 'Ideas' });
    expect(await filesOf(id)).toMatchObject([{ id: file }]);
  }, 60_000);

  it('teams: rename', async () => {
    const team = async () =>
      (await penpot.rpc<Row[]>('get-teams', {})).find((t) => t.id === teamId)!.name;
    // a name `staleTeams` knows too, for a run killed here
    const renamed = `${TEAM_PREFIX}${started + 1}`;
    await pages({ op: 'rename-team', teamId, name: renamed });
    expect(await team()).toBe(renamed);
    await pages({ op: 'rename-team', teamId, name: teamName });
    expect(await team()).toBe(teamName);
  });

  it('comments: create, reply, edit, resolve; undo takes each call back', async () => {
    const threads = () => penpot.rpc<Rec[]>('get-comment-threads', { fileId });
    const comments = async (ops: Rec[]) => idIn(await call('comments', { fileId, ops }), 'writeId');
    const made = await comments([
      { op: 'create', shapeId: (await layer('Card')).id, text: 'Is this final?' },
      { op: 'reply', thread: '$0', text: 'Not yet' },
    ]);
    const [thread] = await threads();
    expect(thread).toMatchObject({ content: 'Is this final?', countComments: 2 });
    const edited = await comments([
      { op: 'edit', comment: `#${thread!['seqn']}.1`, text: 'Is it final?' },
      { op: 'resolve', thread: thread!['seqn'] },
    ]);
    expect(await threads()).toMatchObject([{ content: 'Is it final?', isResolved: true }]);
    await call('undo', { writeId: edited });
    expect(await threads()).toMatchObject([{ content: 'Is this final?', isResolved: false }]);
    await call('undo', { writeId: made });
    expect(await threads()).toEqual([]);
  }, 60_000);

  it('libraries: publish, link, consumers, unlink, unpublish', async () => {
    const consumer = await newFile('Consumer');
    const libs = () => penpot.rpc<Row[]>('get-file-libraries', { fileId: consumer });
    const shared = () => penpot.rpc<Row[]>('get-team-shared-files', { teamId });
    await library({ op: 'publish' }, fileId);
    expect(await shared()).toMatchObject([{ id: fileId }]);
    await library({ op: 'link', library: fileId }, consumer);
    expect(await libs()).toMatchObject([{ id: fileId }]);
    expect(await library({ op: 'consumers' }, fileId)).toContain(consumer);
    await library({ op: 'unlink', library: fileId }, consumer);
    expect(await libs()).toEqual([]);
    await library({ op: 'unpublish' }, fileId);
    expect(await shared()).toEqual([]);
  }, 60_000);

  it('team fonts: upload, set a text in it, delete', async () => {
    const family = 'Conformance Sans';
    const fonts = () => penpot.rpc<Rec[]>('get-font-variants', { teamId });
    // a font every Penpot serves
    const res = await fetch(`${CONF.baseUrl}/fonts/sourcesanspro-regular.ttf`);
    expect(res.status).toBe(200);
    const path = join(dir, 'font.ttf');
    writeFileSync(path, new Uint8Array(await res.arrayBuffer()));
    await call('upload_media', { fileId, paths: [path], font: { family } });
    const [variant] = await fonts();
    expect(variant).toMatchObject({ fontFamily: family, fontWeight: 400, fontStyle: 'normal' });
    const title = await layer('Title');
    await call('edit', {
      fileId,
      ops: [{ op: 'set', ids: title.id, props: { fontFamily: family } }],
    });
    expect(JSON.stringify((await layer('Title'))['content'])).toContain(
      `custom-${String(variant!['fontId'])}`,
    );
    await pages({ op: 'delete-font', family, confirm: family }, fileId);
    expect(await fonts()).toEqual([]);
  }, 60_000);

  it('teams: delete', async () => {
    await pages({ op: 'delete-team', teamId, confirm: teamName });
    expect((await penpot.rpc<Row[]>('get-teams', {})).map((t) => t.id)).not.toContain(teamId);
    teamId = '';
  }, 60_000);
});
