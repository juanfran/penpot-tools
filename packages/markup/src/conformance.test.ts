/**
 * Live conformance against a real Penpot. Skipped unless PENPOT_CONFORMANCE=1.
 *
 *   PENPOT_CONFORMANCE=1 npx vitest run src/conformance.test.ts
 *
 * Creates a throwaway file in the test project, imports an original design,
 * reads it back as editable markup, patches it step by step (text, colour,
 * new card, reorder, prune) and after every step re-reads the file from
 * Penpot, checks the stored attributes and that the new state round-trips
 * with zero changes. Renders each step with Penpot's own renderer into
 * tmp/verify/markup/ and deletes the file at the end.
 *
 * Env: PENPOT_BASE_URL (default http://localhost:3450), PENPOT_TOKEN (default:
 * `token` of ~/.config/penpot-tools/state.json), PENPOT_TEST_PROJECT_ID.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conformanceEnv } from '@penpot-tools/penpot-edit/testing';
import {
  executeWrite,
  PenpotClient,
  planTokens,
  ReplicaStore,
  type ReplicaFile,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import { closeTextMeasurer } from '@penpot-tools/penpot-text';
import { planMarkupImport } from './import.ts';
import { planMarkupPatch } from './patch.ts';
import { toEditableMarkup } from './serialize.ts';
import { pageObjects, type ShapeRec } from './shapes.ts';
import {
  renderWithPenpot,
  closePenpotRenderer,
} from '../../../apps/mcp/src/render/penpot-render.ts';

const CONF = conformanceEnv();
const enabled = CONF.enabled;
const BASE = CONF.baseUrl;
const PROJECT = CONF.projectId as Uuid;
const OUT = new URL('../../../tmp/verify/markup/', import.meta.url);

function readToken(): string {
  return CONF.token();
}

// An original design: a habit tracker card.
const DESIGN = `
<div data-name="Habit card" style="display:flex;flex-direction:column;gap:16px;padding:24px;width:360px;background:#fdf6ec;border-radius:20px">
  <p data-name="Title" style="font-family:Inter;font-size:22px;font-weight:700;color:#2b2118">Morning routine</p>
  <div data-name="List" style="display:flex;flex-direction:column;gap:8px">
    <div data-name="Row water" style="display:flex;align-items:center;gap:12px;padding:12px;background:#ffffff;border-radius:12px">
      <div data-name="Dot water" style="width:12px;height:12px;border-radius:6px;background:#3fa37a"></div>
      <p data-name="Label water" style="font-family:Inter;font-size:15px;color:#2b2118">Drink water</p>
    </div>
    <div data-name="Row stretch" style="display:flex;align-items:center;gap:12px;padding:12px;background:#ffffff;border-radius:12px">
      <div data-name="Dot stretch" style="width:12px;height:12px;border-radius:6px;background:#e0a03a"></div>
      <p data-name="Label stretch" style="font-family:Inter;font-size:15px;color:#2b2118">Stretch 10 min</p>
    </div>
    <div data-name="Row read" style="display:flex;align-items:center;gap:12px;padding:12px;background:#ffffff;border-radius:12px">
      <div data-name="Dot read" style="width:12px;height:12px;border-radius:6px;background:#6a7bd8"></div>
      <p data-name="Label read" style="font-family:Inter;font-size:15px;color:#2b2118">Read 5 pages</p>
    </div>
  </div>
  <div data-name="CTA" style="display:flex;justify-content:center;padding:12px 16px;background:#2b2118;border-radius:999px">
    <p data-name="CTA label" style="font-family:Inter;font-size:15px;font-weight:600;color:#fdf6ec">Start day</p>
  </div>
</div>`;

describe.skipIf(!enabled)('write_markup conformance (real Penpot)', () => {
  let client: PenpotClient;
  let store: ReplicaStore;
  let fileId: Uuid;
  let pageId: Uuid;
  let boardId: Uuid;
  const token = enabled ? readToken() : '';
  const penpot = { baseUrl: BASE, token };
  const log: string[] = [];

  beforeAll(async () => {
    mkdirSync(OUT, { recursive: true });
    client = new PenpotClient({ baseUrl: BASE, token });
    const f = await client.createFile(PROJECT, `pt-markup-conformance-${Date.now()}`);
    fileId = f.id;
    store = new ReplicaStore(client);
    const file = await store.get(fileId);
    pageId = file.data.pages[0] as Uuid;
  }, 60_000);

  afterAll(async () => {
    writeFileSync(new URL('log.txt', OUT), log.join('\n\n'));
    if (fileId && process.env['KEEP'] !== '1') await client.deleteFile(fileId);
    await closeTextMeasurer().catch(() => undefined);
    await closePenpotRenderer().catch(() => undefined);
  }, 60_000);

  const write = async (plan: WritePlan, label: string) => {
    const res = await executeWrite({
      client,
      store,
      fileId,
      plan,
      journal: null,
      lock: false,
      label,
    });
    log.push(
      `## ${label}\nstatus ${res.status}\nchanges ${plan.changes.map((c) => c.type).join(', ')}\nwarnings:\n${[...plan.warnings, ...(res.warnings ?? [])].join('\n')}`,
    );
    expect(res.status, JSON.stringify(res.warnings)).toBe('written');
    return res;
  };
  const fresh = async (): Promise<ReplicaFile> => client.getFile(fileId);
  const objectsOf = (f: ReplicaFile) => pageObjects(f, pageId);
  const byName = (f: ReplicaFile, name: string): ShapeRec => {
    const s = Object.values(objectsOf(f)).find((x) => x.name === name);
    if (!s) throw new Error(`no layer named ${name}`);
    return s;
  };
  const read = async (f: ReplicaFile) => toEditableMarkup(f, [boardId], { pageId, legend: false });
  const render = async (name: string) => {
    try {
      const r = await renderWithPenpot({
        baseUrl: BASE,
        token,
        fileId,
        pageId,
        objectId: boardId,
        scale: 2,
      });
      writeFileSync(new URL(`${name}.png`, OUT), r.png);
      log.push(`render ${name}: ${r.renderer} ${r.width}x${r.height} ${r.warnings.join('; ')}`);
    } catch (e) {
      log.push(`render ${name} failed: ${(e as Error).message}`);
    }
  };
  const zeroChange = async () => {
    const f = await store.get(fileId, { force: true });
    const markup = await read(f);
    const plan = await planMarkupPatch({ file: f, pageId, target: boardId, markup, penpot });
    expect(plan.changes).toEqual([]);
    return { f, markup };
  };

  it('imports an original design', async () => {
    const file = await store.get(fileId);
    const plan = await planMarkupImport({
      file,
      pageId,
      markup: DESIGN,
      penpot,
    });
    boardId = plan.rootIds[0]!;
    await write(plan, 'import');
    const f = await fresh();
    expect(objectsOf(f)[boardId]).toMatchObject({ type: 'frame', name: 'Habit card' });
    log.push(`imported markup:\n${await read(f)}`);
    await render('0-import');
  }, 120_000);

  it('reads it back and round-trips with zero changes', async () => {
    await zeroChange();
  }, 60_000);

  it('edits a text: one mod-obj', async () => {
    const { f, markup } = await zeroChange();
    const plan = await planMarkupPatch({
      file: f,
      pageId,
      target: boardId,
      markup: markup.replace('>Start day<', '>Begin the day<'),
      penpot,
    });
    const label = byName(f, 'CTA label');
    log.push(
      `text plan: ${JSON.stringify(plan.changes.map((c) => [c.type, (c as { id?: string }).id]))}`,
    );
    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0]).toMatchObject({ type: 'mod-obj', id: label.id });
    await write(plan, 'edit text');
    const g = await fresh();
    expect(JSON.stringify(byName(g, 'CTA label')['content'])).toContain('Begin the day');
    expect(byName(g, 'CTA label')['positionData']).toBeTruthy();
    await zeroChange();
    await render('1-text');
  }, 120_000);

  it('changes a colour: one mod-obj with fills', async () => {
    const { f, markup } = await zeroChange();
    const dot = byName(f, 'Dot water');
    const color = String(
      (dot['fills'] as Array<{ fillColor: string }>)[0]!.fillColor,
    ).toLowerCase();
    const plan = await planMarkupPatch({
      file: f,
      pageId,
      target: boardId,
      markup: markup.split(color).join('#d94f4f'),
      penpot,
    });
    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0]).toMatchObject({
      type: 'mod-obj',
      id: dot.id,
      operations: [{ attr: 'fills' }],
    });
    await write(plan, 'colour');
    const g = await fresh();
    expect(
      (byName(g, 'Dot water')['fills'] as Array<{ fillColor: string }>)[0]!.fillColor.toLowerCase(),
    ).toBe('#d94f4f');
    await zeroChange();
    await render('2-colour');
  }, 120_000);

  it('writes every stroke (data-strokes) and a transparent gradient stop; reads back unchanged', async () => {
    const { f, markup } = await zeroChange();
    const row = byName(f, 'Row read');
    const ring =
      'outer 4px dashed #2b2118, center 2px solid linear-gradient(90deg, #6a7bd8 0%, rgba(105, 17, 212, 0) 100%)';
    const edited = markup.replace(
      /(<div [^>]*data-name="Row read"[^>]*?) style="([^"]*)"/,
      `$1 data-strokes="${ring}" style="$2;border:2px solid #fdf6ec;background-image:linear-gradient(90deg, rgba(105, 17, 212, 0) 0%, #6911d4 100%)"`,
    );
    expect(edited).not.toBe(markup);
    const plan = await planMarkupPatch({
      file: f,
      pageId,
      target: boardId,
      markup: edited,
      penpot,
    });
    expect(plan.changes).toHaveLength(1);
    await write(plan, 'strokes + gradient');
    const g = await fresh();
    const stored = byName(g, 'Row read');
    expect(stored.id).toBe(row.id);
    expect(stored['strokes']).toMatchObject([
      { strokeAlignment: 'inner', strokeWidth: 2, strokeColor: '#fdf6ec' },
      { strokeAlignment: 'outer', strokeWidth: 4, strokeStyle: 'dashed', strokeColor: '#2b2118' },
      {
        strokeAlignment: 'center',
        strokeWidth: 2,
        strokeColorGradient: {
          stops: [
            { color: '#6a7bd8', opacity: 1, offset: 0 },
            { color: '#6911d4', opacity: 0, offset: 1 },
          ],
        },
      },
    ]);
    const fills = stored['fills'] as Array<Record<string, unknown>>;
    expect(fills[0]).toMatchObject({
      fillOpacity: 1,
      fillColorGradient: {
        stops: [
          { color: '#6911d4', opacity: 0 },
          { color: '#6911d4', opacity: 1 },
        ],
      },
    });
    const { markup: back } = await zeroChange();
    expect(back).toContain(`data-strokes="${ring}"`);
    await render('2b-strokes');
  }, 120_000);

  it('toggles the card between hugging and a fixed height (data-sizing)', async () => {
    const { f, markup } = await zeroChange();
    // The import may already make the card hug its content: flip whichever it is.
    const hugs = markup.includes(
      `data-id="${boardId}" data-name="Habit card" data-sizing="fix auto"`,
    );
    const next = hugs
      ? markup.replace(
          `data-id="${boardId}" data-name="Habit card" data-sizing="fix auto"`,
          `data-id="${boardId}" data-name="Habit card"`,
        )
      : markup.replace(
          `data-id="${boardId}" data-name="Habit card"`,
          `data-id="${boardId}" data-name="Habit card" data-sizing="fix auto"`,
        );
    expect(next).not.toBe(markup);
    const plan = await planMarkupPatch({ file: f, pageId, target: boardId, markup: next, penpot });
    log.push(`hug plan: ${JSON.stringify(plan.changes)}`);
    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0]).toMatchObject({ type: 'mod-obj', id: boardId });
    if (hugs) {
      // planned only: the next cases need the card to keep hugging
      expect(JSON.stringify(plan.changes[0])).toContain('"layoutItemVSizing"');
      return;
    }
    await write(plan, 'hug');
    const g = await fresh();
    expect(objectsOf(g)[boardId]).toMatchObject({ layoutItemVSizing: 'auto' });
    await zeroChange();
  }, 120_000);

  it('applies a file token through var(): value + appliedTokens key by key', async () => {
    const base = await store.get(fileId);
    // an ACTIVE set: the patch resolves var() through the active sets/themes
    const tokenPlan = planTokens(base, {
      op: 'create-set',
      name: 'Brand',
      active: true,
      tokens: [{ name: 'color.accent', type: 'color', value: '#c2410c' }],
    });
    await write(tokenPlan, 'token set');
    const { f, markup } = await zeroChange();
    void base;
    const cta = byName(f, 'CTA');
    const tag = new RegExp(`<div data-id="${cta.id}"[^>]*>`).exec(markup)![0];
    const next = markup.replace(
      tag,
      tag.replace(/background-color:#[0-9a-f]{6}/, 'background-color:var(--color-accent, #000000)'),
    );
    const plan = await planMarkupPatch({ file: f, pageId, target: boardId, markup: next, penpot });
    log.push(`token plan: ${JSON.stringify(plan.changes)}`);
    expect(plan.changes).toHaveLength(1);
    await write(plan, 'apply token');
    const g = await fresh();
    const stored = byName(g, 'CTA');
    expect((stored['fills'] as Array<{ fillColor: string }>)[0]!.fillColor.toLowerCase()).toBe(
      '#c2410c',
    );
    expect(stored['appliedTokens']).toEqual({ fill: 'color.accent' });
    const { markup: after } = await zeroChange();
    expect(after).toContain('var(--color-accent, #c2410c)');
    await render('3b-token');
  }, 120_000);

  it('adds a card row', async () => {
    const { f, markup } = await zeroChange();
    const rowRead = byName(f, 'Row read');
    const lines = markup.split('\n');
    const i = lines.findIndex((l) => l.includes(rowRead.id));
    // find the closing line of that row (same indent)
    const indent = /^\s*/.exec(lines[i]!)![0];
    let j = i + 1;
    while (j < lines.length && !lines[j]!.startsWith(`${indent}</div>`)) j++;
    const row = lines.slice(i, j + 1).join('\n');
    const copy = row
      .replace(/ data-id="[^"]+"/g, '')
      .replace(/data-name="Row read"/, 'data-name="Row journal"')
      .replace(/data-name="Dot read"/, 'data-name="Dot journal"')
      .replace(/data-name="Label read"/, 'data-name="Label journal"')
      .replace('>Read 5 pages<', '>Write a journal line<')
      .replace(/#6a7bd8/i, '#b0559a');
    const next = [...lines.slice(0, j + 1), copy, ...lines.slice(j + 1)].join('\n');
    const plan = await planMarkupPatch({ file: f, pageId, target: boardId, markup: next, penpot });
    log.push(`add plan: ${plan.changes.map((c) => c.type).join(', ')}`);
    expect(plan.changes.filter((c) => c.type === 'add-obj')).toHaveLength(3);
    await write(plan, 'add row');
    const g = await fresh();
    const added = byName(g, 'Row journal');
    const rr = byName(g, 'Row read');
    expect(added['parentId']).toBe(rr['parentId']);
    expect(added['y'] as number).toBeGreaterThan(rr['y'] as number);
    // the hugging card grew by one row + gap (8px), the CTA moved down with it
    const grow = (rr['height'] as number) + 8;
    expect(
      (objectsOf(g)[boardId]!['height'] as number) - (objectsOf(f)[boardId]!['height'] as number),
    ).toBeCloseTo(grow, 0);
    expect((byName(g, 'CTA')['y'] as number) - (byName(f, 'CTA')['y'] as number)).toBeCloseTo(
      grow,
      0,
    );
    expect(byName(g, 'Title')['height']).toBe(byName(f, 'Title')['height']);
    await zeroChange();
    await render('3-add');
  }, 120_000);

  it('reorders two rows', async () => {
    const { f, markup } = await zeroChange();
    const water = byName(f, 'Row water');
    const stretch = byName(f, 'Row stretch');
    const extract = (id: string) => {
      const lines = markup.split('\n');
      const i = lines.findIndex((l) => l.includes(`data-id="${id}"`));
      const indent = /^\s*/.exec(lines[i]!)![0];
      let j = i + 1;
      while (!lines[j]!.startsWith(`${indent}</div>`)) j++;
      return lines.slice(i, j + 1).join('\n');
    };
    const a = extract(water.id);
    const b = extract(stretch.id);
    const next = markup.replace(a, '\u0000').replace(b, a).replace('\u0000', b);
    const plan = await planMarkupPatch({ file: f, pageId, target: boardId, markup: next, penpot });
    log.push(`reorder plan: ${plan.changes.map((c) => c.type).join(', ')}`);
    expect(plan.changes.filter((c) => c.type === 'mov-objects')).toHaveLength(1);
    await write(plan, 'reorder');
    const g = await fresh();
    expect(byName(g, 'Row stretch')['y'] as number).toBeLessThan(
      byName(g, 'Row water')['y'] as number,
    );
    await zeroChange();
    await render('4-reorder');
  }, 120_000);

  it('deletes a row with prune only', async () => {
    const { f, markup } = await zeroChange();
    const row = byName(f, 'Row stretch');
    const lines = markup.split('\n');
    const i = lines.findIndex((l) => l.includes(`data-id="${row.id}"`));
    const indent = /^\s*/.exec(lines[i]!)![0];
    let j = i + 1;
    while (!lines[j]!.startsWith(`${indent}</div>`)) j++;
    const next = [...lines.slice(0, i), ...lines.slice(j + 1)].join('\n');
    const keep = await planMarkupPatch({ file: f, pageId, target: boardId, markup: next, penpot });
    expect(keep.changes).toEqual([]);
    expect(keep.warnings.join('\n')).toMatch(/not in markup, kept/);
    const plan = await planMarkupPatch({
      file: f,
      pageId,
      target: boardId,
      markup: next,
      prune: true,
      penpot,
    });
    log.push(`prune plan: ${plan.changes.map((c) => c.type).join(', ')}`);
    expect(plan.changes.filter((c) => c.type === 'del-obj')).toHaveLength(1);
    await write(plan, 'prune');
    const g = await fresh();
    expect(objectsOf(g)[row.id]).toBeUndefined();
    await zeroChange();
    await render('5-prune');
    log.push(`final markup:\n${await read(g)}`);
  }, 120_000);

  it('page mode: moves the board through its translate() and adds a sticker board', async () => {
    const f = await store.get(fileId, { force: true });
    const page = await toEditableMarkup(f, [], { pageId, legend: false });
    expect(
      (await planMarkupPatch({ file: f, pageId, target: 'page', markup: page, penpot })).changes,
    ).toEqual([]);
    const board = objectsOf(f)[boardId]!;
    const x = board['x'] as number;
    const y = board['y'] as number;
    const moved = page.replace(`translate(${x}px, ${y}px)`, `translate(${x + 40}px, ${y + 30}px)`);
    expect(moved).not.toBe(page);
    const sticker = `<div data-name="Sticker" style="position:absolute;left:0px;top:0px;width:120px;height:120px;transform:translate(${x + 460}px, ${y}px);display:flex;align-items:center;justify-content:center;background-color:#ffd84d;border-radius:60px"><p data-name="Sticker label" style="font-family:Inter;font-size:16px;font-weight:700;color:#2b2118">Day 12</p></div>`;
    const plan = await planMarkupPatch({
      file: f,
      pageId,
      target: 'page',
      markup: `${moved}\n${sticker}`,
      penpot,
    });
    log.push(`page plan: ${plan.changes.map((c) => c.type).join(', ')}`);
    await write(plan, 'page mode');
    const g = await fresh();
    expect(objectsOf(g)[boardId]).toMatchObject({ x: x + 40, y: y + 30 });
    const st = byName(g, 'Sticker');
    expect(st).toMatchObject({ x: x + 460, y, width: 120, height: 120, layout: 'flex' });
    const lbl = byName(g, 'Sticker label');
    expect((lbl['x'] as number) + (lbl['width'] as number) / 2).toBeCloseTo(x + 520, 0);
    const again = await toEditableMarkup(g, [], { pageId, legend: false });
    expect(
      (await planMarkupPatch({ file: g, pageId, target: 'page', markup: again, penpot })).changes,
    ).toEqual([]);
    try {
      const r = await renderWithPenpot({ baseUrl: BASE, token, fileId, pageId, scale: 1 });
      writeFileSync(new URL('6-page.png', OUT), r.png);
    } catch (e) {
      log.push(`render page failed: ${(e as Error).message}`);
    }
  }, 120_000);
});
