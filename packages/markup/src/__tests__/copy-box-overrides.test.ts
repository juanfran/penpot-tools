/**
 * Box CSS on a component copy (padding, gap, flex alignment, overflow):
 * overrides of the copy, as Penpot lets a designer set them (touched
 * layout-padding / layout-gap / … groups, so a sync keeps them), in import
 * and patch. What a copy cannot take is warned, never dropped silently.
 */
import { describe, expect, it } from 'vitest';
import {
  planCreateComponent,
  planInstantiate,
  simulate,
  type ReplicaFile,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import { makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects, type Objects } from '../shapes.ts';
import { frame, sameSizeText, text, uuid } from './helpers.ts';

type Rec = Record<string, any>;

const post = (file: ReplicaFile, plan: WritePlan) =>
  simulate(file, plan.changes, plan.intents ? { intents: plan.intents } : {}).post;

/** `Card`: a flex column (padding 8, gap 4) with a Title text; `Plain`: a board without layout; `Host`: a flex row. */
function kit() {
  let file: ReplicaFile = makeFile();
  const pageId = (file as ReplicaFile & { pageId: Uuid }).pageId;
  const ids: Record<string, Uuid> = {};
  const card = frame({
    id: (ids['card'] = uuid()),
    name: 'Card',
    x: 0,
    y: 0,
    width: 120,
    height: 60,
    layout: 'flex',
    layoutFlexDir: 'column',
    layoutGap: { rowGap: 4, columnGap: 4 },
    layoutPadding: { p1: 8, p2: 8, p3: 8, p4: 8 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
  });
  const title = text({
    id: (ids['title'] = uuid()),
    name: 'Title',
    text: 'Title',
    x: 8,
    y: 8,
    width: 40,
    height: 20,
    parentId: ids['card'],
    frameId: ids['card'],
  });
  const plain = frame({
    id: (ids['plain'] = uuid()),
    name: 'Plain',
    x: 300,
    y: 0,
    width: 40,
    height: 40,
  });
  const host = frame({
    id: (ids['host'] = uuid()),
    name: 'Host',
    x: 0,
    y: 1000,
    width: 800,
    height: 200,
    layout: 'flex',
    layoutFlexDir: 'row',
    layoutGap: { rowGap: 10, columnGap: 10 },
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
  });
  seed(file, pageId, [card, title, plain, host]);
  (pageObjects(file, pageId) as Objects)[ids['title']!]!['name'] = 'Title';
  for (const k of ['card', 'plain']) {
    const p = planCreateComponent(file, { pageId, shapeIds: [ids[k]!] });
    file = post(file, p);
    ids[`${k}Comp`] = p.componentId;
  }
  return { file, pageId, ids };
}

const importInto = (k: ReturnType<typeof kit>, markup: string) =>
  planMarkupImport({
    file: k.file,
    pageId: k.pageId,
    parentId: k.ids['host'],
    markup,
    build: { autoLoadFonts: false },
  });

const copiesIn = (o: Objects, host: Uuid) =>
  [...(o[host]!['shapes'] as Uuid[])].reverse().map((id) => o[id] as Rec);

describe('box CSS on a component copy', () => {
  it('import: padding, gap, align-items, justify-content and overflow are overrides (touched)', async () => {
    const k = kit();
    const plan = await importInto(
      k,
      `<div data-name="Wide" data-component="Card" style="padding:20px 40px;gap:12px;align-items:center;justify-content:flex-end;overflow:hidden"></div>`,
    );
    const [c] = copiesIn(pageObjects(post(k.file, plan), k.pageId) as Objects, k.ids['host']!);
    expect(c).toMatchObject({
      componentId: k.ids['cardComp'],
      layoutPadding: { p1: 20, p2: 40, p3: 20, p4: 40 },
      layoutGap: { rowGap: 12, columnGap: 12 },
      layoutAlignItems: 'center',
      layoutJustifyContent: 'end',
      showContent: false,
    });
    expect(c!['touched']).toEqual(
      expect.arrayContaining([
        'layout-padding',
        'layout-gap',
        'layout-align-items',
        'layout-justify-content',
        'show-content',
      ]),
    );
    expect(plan.warnings.filter((w) => /"Wide"/.test(w))).toEqual([]);
  });

  it('import: a lone padding side or row-gap keeps the copy’s other values', async () => {
    const k = kit();
    const plan = await importInto(
      k,
      `<div data-component="Card" style="padding-left:30px;row-gap:9px"></div>`,
    );
    const [c] = copiesIn(pageObjects(post(k.file, plan), k.pageId) as Objects, k.ids['host']!);
    expect(c!['layoutPadding']).toMatchObject({ p1: 8, p2: 8, p3: 8, p4: 30 });
    expect(c!['layoutGap']).toMatchObject({ rowGap: 9, columnGap: 4 });
  });

  it('import: what a copy cannot keep is warned (no layout, another layout, unknown CSS, stray text styles)', async () => {
    const k = kit();
    const plan = await importInto(
      k,
      `<div data-name="P" data-component="Plain" style="padding:10px;gap:4px"></div>
       <div data-name="G" data-component="Card" style="display:grid"></div>
       <div data-name="U" data-component="Card" style="cursor:pointer;aspect-ratio:2;font-size:20px"></div>
       <div data-name="T" data-component="Card" style="font-size:20px">Big title</div>`,
    );
    const w = plan.warnings.join('\n');
    expect(w).toMatch(/"P": padding, gap ignored: this copy board has no flex\/grid layout/);
    expect(w).toMatch(
      /"G": display:grid ignored on a component copy: it keeps its main's flex layout/,
    );
    expect(w).toMatch(/"U": cursor, aspect-ratio, font-size ignored on a component copy/);
    // a text written on the copy takes the text styles: nothing to warn
    expect(plan.warnings.filter((x) => /"T"/.test(x))).toEqual([]);
  });

  it('import: display:flex gives a copy without layout one (its padding and gap kept); inline-block is warned, not refused', async () => {
    const k = kit();
    const plan = await importInto(
      k,
      `<div data-name="F" data-component="Plain" style="display:flex;padding:6px;gap:3px"></div>
       <div data-name="B" data-component="Card" style="display:inline-block"></div>`,
    );
    const [f, b] = copiesIn(pageObjects(post(k.file, plan), k.pageId) as Objects, k.ids['host']!);
    expect(f).toMatchObject({
      layout: 'flex',
      layoutPadding: { p1: 6, p2: 6, p3: 6, p4: 6 },
      layoutGap: { rowGap: 3, columnGap: 3 },
    });
    expect(f!['touched']).toContain('layout-container');
    expect(b!['layout']).toBe('flex');
    expect(plan.warnings.join('\n')).toMatch(
      /"B": display:inline-block ignored on a component copy: it keeps its main's flex layout/,
    );
    expect(plan.warnings.filter((w) => /"F"/.test(w))).toEqual([]);
  });

  it('patch: a new copy and an existing one take padding as overrides', async () => {
    const k = kit();
    const inst = planInstantiate(k.file, null, k.ids['cardComp']!, {
      pageId: k.pageId,
      parentId: k.ids['host'],
      x: 0,
      y: 1000,
    });
    const file = post(k.file, inst);
    const markup = await toEditableMarkup(file, [k.ids['host']!], {
      pageId: k.pageId,
      legend: false,
    });
    const tag = new RegExp(`<div data-id="${inst.copyId}"[^>]*>`).exec(markup)![0];
    const edited = markup
      .replace(tag, tag.replace('padding:8px', 'padding:16px 24px'))
      .replace(
        /<\/div>\s*$/,
        `<div data-component="Card" data-name="New" style="padding:2px;gap:20px"></div></div>`,
      );
    const plan = await planMarkupPatch({
      file,
      pageId: k.pageId,
      target: k.ids['host']!,
      markup: edited,
      measureText: sameSizeText,
    });
    const o = pageObjects(post(file, plan), k.pageId) as Objects;
    const old = o[inst.copyId] as Rec;
    expect(old['layoutPadding']).toMatchObject({ p1: 16, p2: 24, p3: 16, p4: 24 });
    expect(old['touched']).toContain('layout-padding');
    const made = Object.values(o).find((s) => s['name'] === 'New') as Rec;
    expect(made['componentId']).toBe(k.ids['cardComp']);
    expect(made['layoutPadding']).toMatchObject({ p1: 2, p2: 2, p3: 2, p4: 2 });
    expect(made['layoutGap']).toMatchObject({ rowGap: 20, columnGap: 20 });
    expect(made['touched']).toEqual(expect.arrayContaining(['layout-padding', 'layout-gap']));
  });
});
