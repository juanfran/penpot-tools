/**
 * A designer's import: a variant set and a screen using it, side by side,
 * then the edits that follow (a child added to the card, a label changed).
 * The card keeps hugging (it grows, nothing overflows) and every copy keeps
 * its main's size and sizing, as when a designer builds it in Penpot.
 */
import { describe, expect, it } from 'vitest';
import { simulate, withLayout, type ReplicaFile, type Uuid } from '@penpot-tools/penpot-edit';
import { makeFile } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects, type Rec } from '../shapes.ts';
import { charWidthText } from './helpers.ts';

/** 10px per character, the height the text already has (no font-metrics noise). */
const widthOnly: typeof charWidthText = async (inputs) =>
  (await charWidthText(inputs)).map((m, i) => ({
    ...m,
    height: inputs[i]!.height ?? m.height,
    contentHeight: inputs[i]!.height ?? m.contentHeight,
  }));

const BUTTON = (kind: string, paint: string) =>
  `<div data-main data-variant="Kind=${kind}" style="display:flex;align-items:center;justify-content:center;padding:8px 16px;border-radius:8px;${paint};font-family:sans-serif;font-size:14px"><span data-name="Label">Button</span></div>`;

const MARKUP = `
<div data-variants="Button" style="display:flex;gap:16px;padding:16px">
  ${BUTTON('Primary', 'background:#126f69;color:#ffffff')}
  ${BUTTON('Ghost', 'border:1px solid #126f69;color:#126f69')}
</div>
<div data-name="Login" style="width:390px;height:844px;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#f4f4f0;font-family:sans-serif">
  <div data-name="Card" style="width:320px;display:flex;flex-direction:column;gap:12px;padding:24px;border-radius:16px;background:#ffffff">
    <h1 data-name="Title" style="font-size:22px;font-weight:700">Sign in</h1>
    <div data-name="Email" style="height:40px;border:1px solid #cccccc;border-radius:8px"></div>
    <div data-name="Log in" data-component="Button" data-variant="Kind=Primary" style="align-self:stretch"><span data-name="Label">Log in</span></div>
    <div data-name="Create" data-component="Button" data-variant="Kind=Ghost"><span data-name="Label">Create account</span></div>
    <div data-name="Later" data-component="Button" data-variant="Kind=Ghost"><span data-name="Label">Later</span></div>
  </div>
</div>`;

const pageOf = (f: ReplicaFile) => (f as ReplicaFile & { pageId: Uuid }).pageId;
const named = (f: ReplicaFile, name: string): Rec[] =>
  Object.values(pageObjects(f, pageOf(f))).filter((o) => o['name'] === name);
const one = (f: ReplicaFile, name: string): Rec => named(f, name)[0]!;

/** Write a plan as executeWrite does: the layout pass, then the result. */
async function written(
  file: ReplicaFile,
  plan: { changes: never[] | unknown[]; intents?: unknown },
) {
  const opts = plan.intents ? { intents: plan.intents as never } : {};
  const lay = await withLayout(file, plan.changes as never, {
    measureText: widthOnly as never,
    ...opts,
  });
  return simulate(file, lay.changes, opts).post;
}

async function imported() {
  const file: ReplicaFile = makeFile();
  const plan = await planMarkupImport({
    file,
    pageId: pageOf(file),
    markup: MARKUP,
    build: { autoLoadFonts: false },
  });
  return {
    plan,
    planned: simulate(file, plan.changes).post,
    file: await written(file, plan as never),
  };
}

describe('import: a designer’s set + screen', () => {
  it('lands as two boards side by side, the set hugging its variants', async () => {
    const { plan, planned } = await imported();
    const [set, login] = plan.rootIds.map((id) => pageObjects(planned, pageOf(planned))[id]!);
    expect(set).toMatchObject({ name: 'Button', isVariantContainer: true, x: 0, y: 0 });
    expect(set!['layoutItemHSizing']).toBe('auto');
    expect(Number(set!['width'])).toBeLessThan(400);
    expect(login).toMatchObject({ name: 'Login', y: 0, width: 390 });
    expect(Number(login!['x'])).toBeGreaterThanOrEqual(Number(set!['width']) + 100);
    expect(plan.warnings.filter((w) => /import viewport/.test(w))).toEqual([]);
  });

  it('copies keep their main’s size and sizing; the card hugs its height', async () => {
    const { file } = await imported();
    const mains = named(file, 'Button').filter((s) => s['mainInstance']);
    expect(mains.map((m) => [m['layoutItemHSizing'], m['layoutItemVSizing']])).toEqual([
      ['auto', 'auto'],
      ['auto', 'auto'],
    ]);
    const mainH = Number(mains[0]!['height']);
    for (const n of ['Log in', 'Create', 'Later']) {
      expect(one(file, n)['layoutItemVSizing'], n).toBe('auto');
      expect(one(file, n)['height'], n).toBe(mainH);
    }
    expect(one(file, 'Log in')['layoutItemHSizing']).toBe('fill');
    expect(one(file, 'Create')['layoutItemHSizing']).toBe('auto');
    expect(one(file, 'Card')['layoutItemVSizing']).toBe('auto');
  });

  it('a child added to the card grows it; a longer label grows only its copy', async () => {
    const { plan, file } = await imported();
    const login = plan.rootIds[1]!;
    const card0 = one(file, 'Card');
    const markup = await toEditableMarkup(file, [login], { pageId: pageOf(file) });
    const edited = markup
      .replace(
        /(<div[^>]*data-name="Email"[^>]*><\/div>)/,
        '$1<div data-name="Remember" style="height:24px;background:#eeeeee;align-self:stretch"></div>',
      )
      .replace('>Create account<', '>Create a new account<');
    expect(edited).not.toBe(markup);
    const patch = await planMarkupPatch({
      file,
      pageId: pageOf(file),
      target: login,
      markup: edited,
      measureText: widthOnly,
    });
    const after = await written(file, patch as never);
    const card = one(after, 'Card');
    expect(card['layoutItemVSizing']).toBe('auto');
    expect(Number(card['height'])).toBe(Number(card0['height']) + 24 + 12);
    // nothing overflows the card
    const bottom = Number(card['y']) + Number(card['height']) - 24;
    for (const id of card['shapes'] as Uuid[]) {
      const k = pageObjects(after, pageOf(after))[id]!;
      expect(Number(k['y']) + Number(k['height']), String(k['name'])).toBeLessThanOrEqual(
        bottom + 0.01,
      );
    }
    const create = one(after, 'Create');
    expect(Number(create['width'])).toBeGreaterThan(Number(one(file, 'Create')['width']));
    expect(create['height']).toBe(one(file, 'Create')['height']);
  });
});
