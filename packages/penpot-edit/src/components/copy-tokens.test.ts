/**
 * A new copy of a library component takes the tokens of the file it lands
 * in, as the editor does right after instantiating or swapping it
 * (`propagate-workspace-tokens` with `:root-ids`): the library had theme
 * Light active, the file Dark, so the copy must come out dark. Only the new
 * copy changes; a token the file does not have keeps the library's value.
 */
import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { frame, makeFile, objectsOf as rawObjects, rect, seed } from '../testing/index.ts';
import { textShape, withTokens } from '../tokens/testing.ts';
import type { ReplicaFile, Uuid } from '../types.ts';
import { planCreateComponent, planInstantiate, planSwap, planSwitchVariant } from './index.ts';
import { planCombineAsVariants } from './variants.ts';

type Rec = Record<string, any>;
const objectsOf = (f: ReplicaFile, pageId: Uuid) => rawObjects(f, pageId) as Record<string, Rec>;

const LIGHT = '#ffffff';
const DARK = '#111111';
const INK_LIGHT = '#222222';
const INK_DARK = '#eeeeee';

function step(file: ReplicaFile, plan: { changes: Change[] }): ReplicaFile {
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  return post;
}

const themes = (f: ReplicaFile, active: string) =>
  withTokens(
    f,
    {
      light: { bg: ['color', LIGHT], ink: ['color', INK_LIGHT] },
      dark: { bg: ['color', DARK], ink: ['color', INK_DARK] },
    },
    { themes: { 'Mode/Light': ['light'], 'Mode/Dark': ['dark'] }, activeThemes: [active] },
  );

/**
 * Library (theme Light active): Card main = board filled with {bg} holding a
 * text in {ink} and a nested Badge copy (Badge main: rect with {bg}); Chip
 * main filled with {accent}, a token only the library has.
 */
function kit() {
  let lib: ReplicaFile = makeFile();
  const lp = lib.data.pages[0]!;
  themes(lib, 'Mode/Light');
  lib.tokens!.sets[0]!.tokens.push({
    id: 'acc' as Uuid,
    name: 'accent',
    type: 'color',
    value: '#ff0000',
  });
  const badge = rect({
    name: 'Dot',
    x: 400,
    width: 20,
    height: 20,
    fills: [{ fillColor: LIGHT, fillOpacity: 1 }],
  });
  (badge as Rec)['appliedTokens'] = { fill: 'bg' };
  const card = frame({
    name: 'Card',
    width: 200,
    height: 100,
    fills: [{ fillColor: LIGHT, fillOpacity: 1 }],
  });
  (card as Rec)['appliedTokens'] = { fill: 'bg' };
  const label = textShape({
    name: 'Label',
    parentId: card.id,
    frameId: card.id,
    leaf: { fills: [{ fillColor: INK_LIGHT, fillOpacity: 1 }] },
  });
  (label as Rec)['appliedTokens'] = { fill: 'ink' };
  const chip = rect({
    name: 'ChipBody',
    x: 600,
    width: 30,
    height: 10,
    fills: [{ fillColor: '#ff0000', fillOpacity: 1 }],
  });
  (chip as Rec)['appliedTokens'] = { fill: 'accent' };
  seed(lib, lp, [badge, card, label, chip]);
  const b = planCreateComponent(lib, { pageId: lp, shapeIds: [badge.id], name: 'Badge' });
  lib = step(lib, b);
  const nested = planInstantiate(lib, null, b.componentId, {
    pageId: lp,
    parentId: card.id,
    x: 150,
    y: 10,
  });
  lib = step(lib, nested);
  const c = planCreateComponent(lib, { pageId: lp, shapeIds: [card.id], name: 'Card' });
  lib = step(lib, c);
  const ch = planCreateComponent(lib, { pageId: lp, shapeIds: [chip.id], name: 'Chip' });
  lib = step(lib, ch);
  // consumer: theme Dark active, an unrelated layer that must stay as it is
  const file = makeFile();
  themes(file, 'Mode/Dark');
  const other = rect({ name: 'Other', x: 900, fills: [{ fillColor: LIGHT, fillOpacity: 1 }] });
  (other as Rec)['appliedTokens'] = { fill: 'bg' };
  seed(file, file.pageId, [other]);
  return {
    lib,
    file,
    card: c.componentId,
    badge: b.componentId,
    chip: ch.componentId,
    otherId: other.id,
  };
}

const fillOf = (s: Rec) => (s['fills'] as Array<{ fillColor: string }>)[0]!.fillColor;
const leafFill = (s: Rec) =>
  s['content'].children[0].children[0].children[0].fills[0].fillColor as string;

function copyLayers(f: ReplicaFile, pageId: Uuid, rootId: Uuid) {
  const o = objectsOf(f, pageId);
  const out: Rec[] = [];
  const walk = (id: string) => {
    out.push(o[id]!);
    for (const c of o[id]!['shapes'] ?? []) walk(c);
  };
  walk(rootId);
  return out;
}

describe('copies take the tokens of the file they land in', () => {
  it('instantiate: the copy, its text and its nested copy get the file values; nothing else changes', () => {
    const k = kit();
    const p = planInstantiate(k.file, k.lib, k.card, { pageId: k.file.pageId, x: 0, y: 0 });
    const post = step(k.file, p);
    const layers = copyLayers(post, k.file.pageId, p.copyId);
    const byName = (n: string) => layers.find((l) => l['name'] === n)!;
    expect(fillOf(byName('Card'))).toBe(DARK);
    expect(leafFill(byName('Label'))).toBe(INK_DARK);
    expect(fillOf(byName('Dot'))).toBe(DARK);
    // the propagation writes values only: the copy is not marked as overridden
    for (const l of layers) expect(l['touched'] ?? []).toEqual([]);
    expect(fillOf(objectsOf(post, k.file.pageId)[k.otherId]!)).toBe(LIGHT);
    expect(p.warnings.join('\n')).toMatch(
      /layer\(s\) of copy "Card" \S+ take this file's token values/,
    );
    expect(p.warnings.join('\n')).not.toMatch(
      /re-resolves them against this file when it is opened/,
    );
  });

  it('a token the file does not have keeps the library value, with a warning', () => {
    const k = kit();
    const p = planInstantiate(k.file, k.lib, k.chip, { pageId: k.file.pageId, x: 0, y: 0 });
    const post = step(k.file, p);
    const body = copyLayers(post, k.file.pageId, p.copyId).find((l) => l['name'] === 'ChipBody')!;
    expect(fillOf(body)).toBe('#ff0000');
    expect(p.warnings.join('\n')).toMatch(
      /token "accent" is not in the token library \(not in this file's tokens: the copy keeps the value its component gave it\): 1 layer/,
    );
  });

  it('swap: the swapped-in copy gets the file values', () => {
    const k = kit();
    const first = planInstantiate(k.file, k.lib, k.chip, { pageId: k.file.pageId, x: 0, y: 0 });
    const f1 = step(k.file, first);
    const p = planSwap(f1, [k.lib], first.copyId, k.card, { libraryFileId: k.lib.id });
    const post = step(f1, p);
    expect(fillOf(objectsOf(post, k.file.pageId)[first.copyId]!)).toBe(DARK);
  });

  it('switch-variant: the switched copy gets the file values', () => {
    const k = kit();
    let lib: ReplicaFile = k.lib;
    const lp = lib.data.pages[0]!;
    // Card and Chip become two variants of one set
    const mains = Object.values(objectsOf(lib, lp)).filter((s) => s['mainInstance']);
    const cardMain = mains.find((s) => s['name'] === 'Card')!;
    const chipMain = mains.find((s) => s['name'] === 'Chip')!;
    lib = step(
      lib,
      planCombineAsVariants(lib, { pageId: lp, mainIds: [cardMain['id'], chipMain['id']] }),
    );
    const variants = Object.values(objectsOf(lib, lp)).filter((s) => s['mainInstance']);
    const chipVariant = variants.find((s) => s['componentId'] === k.chip)!;
    const first = planInstantiate(k.file, lib, chipVariant['componentId'], {
      pageId: k.file.pageId,
      x: 0,
      y: 0,
    });
    const f1 = step(k.file, first);
    const comp = (lib.data as Rec)['components'][k.card];
    const prop = comp.variantProperties[0];
    const p = planSwitchVariant(f1, [lib], first.copyId, {
      property: prop.name,
      value: prop.value,
    });
    const post = step(f1, p);
    expect(fillOf(objectsOf(post, k.file.pageId)[first.copyId]!)).toBe(DARK);
  });
});
