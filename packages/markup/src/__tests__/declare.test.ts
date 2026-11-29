import { describe, expect, it } from 'vitest';
import {
  applyChanges,
  simulate,
  type ReplicaFile,
  type Uuid,
  type WritePlan,
} from '@penpot-tools/penpot-edit';
import { compareReplicas, makeFile } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { MarkupError, planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects, type Objects } from '../shapes.ts';
import { sameSizeText } from './helpers.ts';

type Rec = Record<string, any>;

/** Simulate the plan (no hazard, a sound structure), and check its inverse undoes it exactly. */
function applyPlan(file: ReplicaFile, plan: WritePlan): ReplicaFile {
  const sim = simulate(file, plan.changes, plan.intents ? { intents: plan.intents } : {});
  expect(sim.hazards).toEqual([]);
  expect(sim.structure).toEqual([]);
  const back = structuredClone(sim.post);
  applyChanges(back, plan.inverse);
  expect(compareReplicas(back, file)).toEqual([]);
  return sim.post;
}

const ICONS = `
  <div data-name="Icons" style="display:flex;gap:12px">
    <div data-main="Icon / Wave" style="display:flex;width:24px;height:24px">
      <svg width="24" height="24" viewBox="0 0 24 24"><path d="M2 12 L22 12" stroke="#111111" stroke-width="2" fill="none"/></svg>
    </div>
    <div data-main="Icon/Alert" style="display:flex;width:24px;height:24px">
      <svg width="24" height="24" viewBox="0 0 24 24"><path d="M12 4 L12 14" stroke="#111111" stroke-width="2" fill="none"/><circle cx="12" cy="19" r="2" fill="#111111"/></svg>
    </div>
  </div>`;

const BUTTONS = `
  <div data-variants="Button" style="display:flex;gap:16px;padding:16px">
    <div data-main data-variant="Kind=Primary" style="display:flex;gap:8px;padding:8px 16px;background:#126f69;color:#ffffff">
      <div data-name="Icon" data-component="Icon / Wave" style="color:#ffffff"></div>
      <span data-name="Label">Save</span>
    </div>
    <div data-main data-variant="Kind=Ghost" style="display:flex;gap:8px;padding:8px 16px;border:1px solid #126f69;color:#126f69">
      <div data-name="Icon" data-component="Icon / Wave"></div>
      <span data-name="Label">Cancel</span>
    </div>
  </div>`;

const SYSTEM = `<div data-name="System" style="display:flex;flex-direction:column;gap:24px;padding:24px;width:600px">
  ${ICONS}
  ${BUTTONS}
  <div data-name="Usage" style="display:flex;gap:8px">
    <div data-component="Button" data-variant="Kind=Ghost">
      <span data-name="Label">Later</span>
      <div data-name="Icon" data-component="Icon / Alert"></div>
    </div>
    <div data-component="Icon / Alert" data-name="Lone"></div>
  </div>
</div>`;

async function importSystem() {
  const file: ReplicaFile = makeFile();
  const pageId = (file as ReplicaFile & { pageId: Uuid }).pageId;
  const plan = await planMarkupImport({
    file,
    pageId,
    position: { x: 0, y: 0 },
    markup: SYSTEM,
    build: { autoLoadFonts: false },
  });
  const post = applyPlan(file, plan);
  return { file, pageId, plan, post, objects: pageObjects(post, pageId) as Objects };
}

const byName = (o: Objects, name: string) =>
  Object.values(o).filter((s) => s['name'] === name) as Rec[];
const kids = (o: Objects, id: string) => ((o[id]!['shapes'] as string[]) ?? []).map((k) => o[k]!);

describe('data-main / data-variants on import', () => {
  it('one import makes the icon mains, the Button set and copies of both', async () => {
    const { plan, post, objects: o } = await importSystem();
    const comps = Object.values(post.data.components ?? {}) as unknown as Rec[];
    expect(comps.map((c) => `${c['path']} / ${c['name']}`).sort()).toEqual([
      ' / Button',
      ' / Button',
      'Icon / Alert',
      'Icon / Wave',
    ]);
    expect(plan.components).toHaveLength(3);
    expect(plan.components!.join('\n')).toMatch(/component "Icon \/ Wave" \S+ \(main \S+\)/);
    expect(plan.components!.join('\n')).toMatch(
      /variant set \S+ · Button: Kind=Primary\|Ghost · Kind=Primary \(component/,
    );
    // the set is the board the HTML laid out: flex row, padding, its variants inside
    const [set] = byName(o, 'Button').filter((s) => s['isVariantContainer']);
    expect(set).toMatchObject({ type: 'frame', layout: 'flex', layoutFlexDir: 'row' });
    const variants = kids(o, set!['id']).reverse();
    expect(variants.map((v) => v['variantName'])).toEqual(['Primary', 'Ghost']);
    for (const v of variants) {
      expect(v).toMatchObject({ mainInstance: true, variantId: set!['id'], name: 'Button' });
      const r = (s: Rec) => s['selrect'];
      expect(r(v).x).toBeGreaterThanOrEqual(r(set!).x);
      expect(r(v).x + r(v).width).toBeLessThanOrEqual(r(set!).x + r(set!).width + 0.01);
    }
    // the Primary main's nested icon is a copy of the new Wave, recoloured white
    const primaryIcon = kids(o, variants[0]!['id']).find((k) => k['name'] === 'Icon')!;
    const wave = comps.find((c) => c['name'] === 'Wave')!;
    expect(primaryIcon['componentId']).toBe(wave['id']);
    // copies later in the same markup
    const usage = byName(o, 'Usage')[0]!;
    const [btn, lone] = kids(o, usage['id']).reverse();
    const ghost = comps.find(
      (c) => (c['variantProperties'] as Rec[] | undefined)?.[0]?.['value'] === 'Ghost',
    )!;
    const alert = comps.find((c) => c['name'] === 'Alert')!;
    expect(btn).toMatchObject({ componentId: ghost['id'], componentRoot: true });
    expect(lone).toMatchObject({ componentId: alert['id'], name: 'Lone' });
    const nested = kids(o, btn!['id']).find((k) => k['componentId'] === alert['id']);
    expect(nested).toBeDefined();
    expect(plan.instances?.lines.join(' ')).toMatch(/"Button" \(Button \/ Kind=Ghost\)/);
  });

  it('reads back with the same attributes; an unchanged round trip writes nothing', async () => {
    const { plan, post, pageId } = await importSystem();
    const markup = await toEditableMarkup(post, plan.rootIds, { pageId, legend: false });
    expect(markup).toContain('data-main="Icon / Wave"');
    expect(markup).toContain('data-main="Icon / Alert"');
    expect(markup).toMatch(/data-variants="Button"/);
    expect(markup).toMatch(/data-main data-variant="Kind=Primary"/);
    expect(markup).not.toMatch(/data-component="Button" data-main/);
    const again = await planMarkupPatch({
      file: post,
      pageId,
      target: plan.rootIds[0]!,
      markup,
      measureText: sameSizeText,
    });
    expect(again.changes).toEqual([]);
  });

  it('a nested icon swap keeps the recolour of the main’s icon, or the explicit one, quietly', async () => {
    const { post, pageId } = await importSystem();
    const plan = await planMarkupImport({
      file: post,
      pageId,
      position: { x: 0, y: 600 },
      markup: `<div data-name="Nav" style="display:flex;gap:8px">
        <div data-component="Button" data-variant="Kind=Primary" data-name="Alerts"><div data-name="Icon" data-component="Icon / Alert"></div></div>
        <div data-component="Button" data-variant="Kind=Primary" data-name="Warn"><div data-name="Icon" data-component="Icon / Alert" style="color:#ff0000"></div></div>
      </div>`,
      build: { autoLoadFonts: false },
    });
    expect(plan.warnings.filter((w) => /not kept/.test(w))).toEqual([]);
    const o = pageObjects(applyPlan(post, plan), pageId) as Objects;
    const paints = (name: string) => {
      const copy = byName(o, name)[0]!;
      const icon = kids(o, copy['id']).find((k) => k['componentId'])!;
      const out: string[] = [];
      const walk = (id: string) => {
        const s = o[id]!;
        if (['path', 'circle', 'rect', 'bool'].includes(s['type'] as string)) {
          for (const st of (s['strokes'] as Rec[]) ?? []) out.push(st['strokeColor']);
          for (const f of (s['fills'] as Rec[]) ?? []) out.push(f['fillColor']);
        }
        for (const k of (s['shapes'] as string[]) ?? []) walk(k);
      };
      walk(icon['id']);
      return out;
    };
    // Alert's stroke and its "!" dot both take the white the Primary main gives its icon
    expect(paints('Alerts')).toEqual(['#ffffff', '#ffffff']);
    expect(paints('Warn')).toEqual(['#ff0000', '#ff0000']);
  });

  it('import into an existing set adds variants to it', async () => {
    const { post, pageId, objects: o } = await importSystem();
    const set = byName(o, 'Button').find((s) => s['isVariantContainer'])!;
    const plan = await planMarkupImport({
      file: post,
      pageId,
      parentId: set['id'],
      markup: `<div data-main data-variant="Kind=Outline" style="display:flex;padding:8px 16px;border:2px solid #111111"><span data-name="Label">More</span></div>`,
      build: { autoLoadFonts: false },
    });
    expect(plan.components?.[0]).toMatch(/Button: Kind=.*Outline/);
    const after = pageObjects(applyPlan(post, plan), pageId) as Objects;
    expect(
      kids(after, set['id'])
        .map((k) => k['variantName'])
        .sort(),
    ).toEqual(['Ghost', 'Outline', 'Primary']);
  });

  it('a new variant duplicating an existing value is the one renamed; the old copies keep theirs', async () => {
    const { post, pageId, objects: o } = await importSystem();
    const set = byName(o, 'Button').find((s) => s['isVariantContainer'])!;
    const primary = kids(o, set['id']).find((k) => k['variantName'] === 'Primary')!;
    const plan = await planMarkupImport({
      file: post,
      pageId,
      parentId: set['id'],
      markup: `<div data-main data-variant="Kind=Primary" style="display:flex;padding:4px"><span data-name="Label">Dup</span></div>`,
      build: { autoLoadFonts: false },
    });
    expect(plan.warnings.join('\n')).toMatch(
      /"Kind=Primary": value of Kind "Primary" stored as "Primary \(1\)"/,
    );
    expect(plan.components?.[0]).toMatch(/Kind=Primary \(1\)/);
    const after = applyPlan(post, plan);
    const comps = after.data.components as Rec;
    expect(comps[primary['componentId'] as string]['variantProperties']).toEqual([
      { name: 'Kind', value: 'Primary' },
    ]);
    const ao = pageObjects(after, pageId) as Objects;
    expect(
      kids(ao, set['id'])
        .map((k) => k['variantName'])
        .sort(),
    ).toEqual(['Ghost', 'Primary', 'Primary (1)']);
  });

  it('two new mains with one value: the second is renamed and copies resolve to what is stored', async () => {
    const file: ReplicaFile = makeFile();
    const pageId = (file as ReplicaFile & { pageId: Uuid }).pageId;
    const plan = await planMarkupImport({
      file,
      pageId,
      position: { x: 0, y: 0 },
      markup: `<div data-name="Root" style="display:flex;flex-direction:column;gap:16px">
        <div data-variants="Tag" style="display:flex;gap:8px;padding:8px">
          <div data-main data-variant="Kind=A" style="display:flex;padding:4px;background:#111111"><span data-name="Label">First</span></div>
          <div data-main data-variant="Kind=A" style="display:flex;padding:4px;background:#222222"><span data-name="Label">Second</span></div>
        </div>
        <div data-component="Tag" data-variant="Kind=A" data-name="Use"></div>
      </div>`,
      build: { autoLoadFonts: false },
    });
    expect(plan.warnings.join('\n')).toMatch(/value of Kind "A" stored as "A \(1\)"/);
    const post = applyPlan(file, plan);
    const o = pageObjects(post, pageId) as Objects;
    const comps = Object.values(post.data.components ?? {}) as unknown as Rec[];
    const stored = (v: string) =>
      comps.find((c) => (c['variantProperties'] as Rec[])[0]!['value'] === v)!;
    const first = o[stored('A')['mainInstanceId']]!;
    expect(first['fills']).toEqual([{ fillColor: '#111111', fillOpacity: 1 }]);
    expect(byName(o, 'Use')[0]!['componentId']).toBe(stored('A')['id']);
  });

  it('a <style>, comments and whitespace are not variants (the style still applies)', async () => {
    const { post, pageId, objects: o } = await importSystem();
    const set = byName(o, 'Button').find((s) => s['isVariantContainer'])!;
    const plan = await planMarkupImport({
      file: post,
      pageId,
      parentId: set['id'],
      markup: `<style>.compact { padding: 4px 8px; background: #ff0000 }</style>
<!-- compact variants -->
<div class="compact" data-main data-variant="Kind=Compact" style="display:flex"><span data-name="Label">Go</span></div>
`,
      build: { autoLoadFonts: false },
    });
    expect(plan.components?.[0]).toMatch(/Kind=.*Compact/);
    const after = pageObjects(applyPlan(post, plan), pageId) as Objects;
    const compact = kids(after, set['id']).find((k) => k['variantName'] === 'Compact')!;
    expect(compact['fills']).toEqual([{ fillColor: '#ff0000', fillOpacity: 1 }]);
    expect(compact['layoutPadding']).toMatchObject({ p1: 4, p2: 8 });
    expect(kids(after, set['id'])).toHaveLength(3);
  });

  it('refuses what Penpot would not open: a label inside a set, a main without a name', async () => {
    const file: ReplicaFile = makeFile();
    const pageId = (file as ReplicaFile & { pageId: Uuid }).pageId;
    const run = (markup: string) =>
      planMarkupImport({ file, pageId, markup, build: { autoLoadFonts: false } });
    await expect(
      run(
        `<div data-variants="Chip" style="display:flex"><p>Chips</p><div data-main data-variant="Tone=A" style="width:20px;height:20px;display:flex"></div></div>`,
      ),
    ).rejects.toThrow(MarkupError);
    await expect(
      run(`<div data-main style="width:20px;height:20px;display:flex"></div>`),
    ).rejects.toThrow(/data-main needs the component name/);
    await expect(
      run(
        `<div data-variants="Chip" style="display:flex"><div data-main data-style="x" style="width:20px;height:20px;display:flex"></div></div>`,
      ),
    ).rejects.toThrow(/needs its values: data-variant/);
  });
});
