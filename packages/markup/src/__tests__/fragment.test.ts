/** A patch with only the changed layers: put back in the target they were read from. */
import { describe, expect, it } from 'vitest';
import { simulate, type Uuid } from '@penpot-tools/penpot-edit';
import { MarkupError, planMarkupPatch, type MarkupPatchInput } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { cardFile, sameSizeText, types } from './helpers.ts';

async function setup() {
  const { file, ids } = cardFile();
  const read = (target?: Uuid) =>
    toEditableMarkup(file, target ? [target] : [], { pageId: file.pageId });
  const plan = (target: Uuid | 'page', markup: string, extra: Partial<MarkupPatchInput> = {}) =>
    planMarkupPatch({
      file,
      pageId: file.pageId,
      target,
      markup,
      measureText: sameSizeText,
      ...extra,
    });
  return { file, ids, read, plan };
}

/** The whole element of layer `id`. */
function part(markup: string, id: string): string {
  const lines = markup.split('\n');
  const i = lines.findIndex((l) => l.includes(`data-id="${id}"`));
  const indent = /^\s*/.exec(lines[i]!)![0];
  if (/<\/[a-z]+>\s*$/.test(lines[i]!)) return lines[i]!;
  const j = lines.findIndex((l, k) => k > i && l.startsWith(`${indent}</`));
  return lines.slice(i, j + 1).join('\n');
}

/** What was planned, without the ids and keys each plan makes. */
const planned = (p: Awaited<ReturnType<typeof planMarkupPatch>>) =>
  JSON.stringify(p.changes).replace(/"key":"[^"]*"/g, '"key":""');

describe('a layer read alone, sent for its parent or the page', () => {
  const item = {
    layoutItemMargin: { m1: 8, m2: 0, m3: 4, m4: 0 },
    layoutItemMarginType: 'multiple',
    layoutItemHSizing: 'fill',
    layoutItemMaxW: 90,
    layoutItemAlignSelf: 'center',
  };
  const scene = async () => {
    const s = await setup();
    const button = pageObjects(s.file, s.file.pageId)[s.ids.button!]!;
    Object.assign(button, item);
    const after = (p: Awaited<ReturnType<typeof s.plan>>) =>
      pageObjects(simulate(s.file, p.changes).post, s.file.pageId)[s.ids.button!]!;
    return { ...s, after };
  };

  it('keeps what only its parent’s markup shows (margin, fill, align-self, max-width)', async () => {
    const s = await scene();
    const own = await s.read(s.ids.button);
    expect(own).not.toContain('margin');
    for (const target of ['page', s.ids.card!] as const) {
      expect((await s.plan(target, own)).changes).toEqual([]);
      const edited = own.replace('background-color:#2b2118', 'background-color:#123456');
      const post = s.after(await s.plan(target, edited));
      expect(post).toMatchObject({ ...item, fills: [{ fillColor: '#123456' }] });
      // what it does say is applied
      const placed = own.replace('position:relative', 'position:relative;margin:2px');
      expect(s.after(await s.plan(target, placed))).toMatchObject({
        layoutItemMargin: { m1: 2, m2: 2, m3: 2, m4: 2 },
        layoutItemMaxW: 90,
      });
    }
  });

  it('cut out of its parent’s markup, a margin taken out goes', async () => {
    const s = await scene();
    const cut = part(await s.read(s.ids.card), s.ids.button!);
    expect(cut).toContain('margin:8px 0px 4px;');
    const post = s.after(await s.plan(s.ids.card!, cut.replace('margin:8px 0px 4px;', '')));
    expect(post).toMatchObject({ layoutItemMargin: { m1: 0, m3: 0 }, layoutItemMaxW: 90 });
  });
});

describe('patch with only the changed layers', () => {
  it('one layer inside the target plans what the whole markup plans', async () => {
    const { ids, read, plan } = await setup();
    const m = await read(ids.card);
    const edit = (s: string) => s.replace('Start', 'Begin');
    const whole = await plan(ids.card!, edit(m));
    const alone = await plan(ids.card!, edit(part(m, ids.label!)));
    expect(whole.changes.length).toBeGreaterThan(0);
    expect(planned(alone)).toBe(planned(whole));
    expect(alone.warnings).toEqual(whole.warnings);
  });

  it('several, of different parents and in any order: nothing moves, nothing is missing', async () => {
    const { ids, read, plan } = await setup();
    const m = await read(ids.card);
    const recolor = (s: string) => s.replace(/#ff0000/i, '#123456');
    const alone = await plan(
      ids.card!,
      [
        part(m, ids.label!).replace('Start', 'Begin'),
        part(m, ids.c!),
        recolor(part(m, ids.a!)),
      ].join('\n'),
    );
    expect(planned(alone)).toBe(
      planned(await plan(ids.card!, recolor(m).replace('Start', 'Begin'))),
    );
    expect(types(alone.changes)).not.toContain('mov-objects');
    expect(alone.warnings).toEqual([]);
  });

  it('unchanged parts write nothing, also of the page', async () => {
    const { ids, read, plan } = await setup();
    const m = await read();
    for (const target of ['page', ids.card!] as const) {
      const p = await plan(target, [part(m, ids.b!), part(m, ids.label!)].join('\n'));
      expect(p.changes).toEqual([]);
      expect(p.warnings).toEqual([]);
    }
  });

  it('children added, reordered and pruned inside a part', async () => {
    const { ids, read, plan } = await setup();
    const m = await read(ids.card);
    const edit = (s: string) =>
      s.replace(part(m, ids.b!), '<div data-name="New" style="width:260px;height:40px"></div>');
    const p = await plan(ids.card!, edit(part(m, ids.list!)), { prune: true });
    expect(types(p.changes)).toContain('add-obj');
    const deleted = p.changes
      .filter((c) => c.type === 'del-obj')
      .map((c) => (c as { id: Uuid }).id);
    expect(deleted).toEqual([ids.b]);
  });

  it('a layer straight under the target, its parent left out: patched in place and told', async () => {
    const { ids, read, plan } = await setup();
    const m = await read(ids.card);
    const open = m.split('\n').find((l) => l.includes(`data-id="${ids.card}"`))!;
    const p = await plan(
      ids.card!,
      `${open}\n${part(m, ids.title!)}\n${part(m, ids.label!).replace('Start', 'Begin')}\n</div>`,
    );
    expect(types(p.changes)).not.toContain('mov-objects');
    expect(p.warnings.join('\n')).toMatch(/"Label" .*patched where it is, not moved/);
    expect(p.warnings.join('\n')).toMatch(/not in markup, kept: .*List/);
  });

  it('a real move stays a move: old parent in the markup, or a new wrapper', async () => {
    const { ids, read, plan } = await setup();
    const m = await read(ids.card);
    const item = part(m, ids.a!);
    const out = m.replace(`${item}\n`, '').replace(part(m, ids.title!), (t) => `${t}\n${item}`);
    expect(types((await plan(ids.card!, out)).changes)).toContain('mov-objects');
    const open = m.split('\n').find((l) => l.includes(`data-id="${ids.card}"`))!;
    const wrapped = `${open}\n<div data-name="Wrap" style="display:flex">${item}</div>\n</div>`;
    expect(types((await plan(ids.card!, wrapped)).changes)).toContain('mov-objects');
  });

  it('a layer moved into a part leaves its old place', async () => {
    const { ids, read, plan } = await setup();
    const m = await read(ids.card);
    const button = part(m, ids.button!);
    const label = part(m, ids.label!);
    const p = await plan(ids.card!, button.replace(label, `${label}\n${part(m, ids.a!)}`));
    const moves = p.changes.filter((c) => c.type === 'mov-objects') as unknown as Array<{
      parentId: Uuid;
      shapes: Uuid[];
    }>;
    expect(moves.map((c) => [c.parentId, c.shapes])).toEqual([[ids.button, [ids.a]]]);
  });

  it('says what may be sent when the top is neither the target nor layers of it', async () => {
    const { ids, read, plan } = await setup();
    const m = await read(ids.card);
    await expect(
      plan(ids.card!, `${part(m, ids.label!)}\n<div data-name="New"></div>`),
    ).rejects.toThrow(/or only layers inside it.*A new element goes inside its parent/);
    await expect(plan(ids.card!, `${part(m, ids.label!)}\n${part(m, ids.label!)}`)).rejects.toThrow(
      MarkupError,
    );
  });
});
