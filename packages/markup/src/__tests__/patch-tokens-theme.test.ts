/**
 * `var()` in a patch resolves through the ACTIVE sets and themes (as the
 * tokens tool applies a token), not whichever set happens to come last.
 */
import { describe, expect, it } from 'vitest';
import { applyChanges, planTokens, type ReplicaFile, type Uuid } from '@penpot-tools/penpot-edit';
import { frame, makeFile, rect, seed, uuid } from '@penpot-tools/penpot-edit/testing';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { sameSizeText } from './helpers.ts';

function themed(active: 'Light' | 'Dark') {
  const file = makeFile();
  const board = frame({
    id: uuid(),
    name: 'Board',
    x: 0,
    y: 0,
    width: 300,
    height: 200,
    layout: 'flex',
    layoutFlexDir: 'column',
    layoutGap: { rowGap: 8, columnGap: 8 },
    layoutPadding: { p1: 0, p2: 0, p3: 0, p4: 0 },
    layoutAlignItems: 'start',
    layoutJustifyContent: 'start',
  });
  const box = rect({
    id: uuid(),
    name: 'Box',
    x: 0,
    y: 0,
    width: 100,
    height: 40,
    parentId: board.id,
    frameId: board.id,
    layoutItemHSizing: 'fix',
    layoutItemVSizing: 'fix',
    fills: [{ fillColor: '#cccccc', fillOpacity: 1 }],
  });
  seed(file, file.pageId, [board, box]);
  const plan = planTokens(file, [
    {
      op: 'create-set',
      name: 'mode/light',
      tokens: [
        { name: 'color.surface', type: 'color', value: '#ffffff' },
        { name: 'color.muted', type: 'color', value: '#5b6b7a' },
      ],
    },
    {
      op: 'create-set',
      name: 'mode/dark',
      tokens: [
        { name: 'color.surface', type: 'color', value: '#14212c' },
        { name: 'color.muted', type: 'color', value: '#93a4b3' },
      ],
    },
    {
      op: 'create-set',
      name: 'extra',
      tokens: [{ name: 'color.only-off', type: 'color', value: '#00ff00' }],
    },
    { op: 'create-theme', group: 'Mode', name: 'Light', sets: ['mode/light'] },
    { op: 'create-theme', group: 'Mode', name: 'Dark', sets: ['mode/dark'] },
    { op: 'activate-theme', theme: `Mode/${active}` },
  ]);
  applyChanges(file, plan.changes);
  return { file, board: board.id as Uuid, box: box.id as Uuid };
}

async function patch(file: ReplicaFile & { pageId: Uuid }, edit: (m: string) => string) {
  const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
  const next = edit(markup);
  expect(next).not.toBe(markup);
  const plan = await planMarkupPatch({
    file,
    pageId: file.pageId,
    target: 'page',
    markup: next,
    measureText: sameSizeText,
  });
  applyChanges(file, plan.changes);
  return { plan, objects: pageObjects(file, file.pageId) as Record<string, any> };
}

describe('token values in a patch follow the active theme', () => {
  for (const [theme, surface, muted] of [
    ['Light', '#ffffff', '#5b6b7a'],
    ['Dark', '#14212c', '#93a4b3'],
  ] as const) {
    it(`theme ${theme}: an edited and a new layer take the ${theme} values`, async () => {
      const { file, board, box } = themed(theme);
      const { plan, objects } = await patch(file, (m) =>
        m
          .replace('background-color:#cccccc', 'background-color:var(--color-surface, #ffffff)')
          .replace(
            /(<div data-id="[^"]+" data-type="rect" data-name="Box"[^>]*><\/div>)/,
            '$1<div data-name="Note" style="width:50px;height:20px;flex-shrink:0;background-color:var(--color-muted, #5b6b7a)"></div>',
          ),
      );
      expect(objects[box].fills).toEqual([{ fillColor: surface, fillOpacity: 1 }]);
      expect(objects[box].appliedTokens).toEqual({ fill: 'color.surface' });
      const note = Object.values(objects).find((o) => o.name === 'Note')!;
      expect(note.parentId).toBe(board);
      expect(note.fills).toEqual([{ fillColor: muted, fillOpacity: 1 }]);
      expect(plan.warnings.join('\n')).not.toMatch(/fallback/);
    });
  }

  it('a token only in an inactive set: the written fallback, applied by name, with a warning', async () => {
    const { file, box } = themed('Light');
    const { plan, objects } = await patch(file, (m) =>
      m.replace('background-color:#cccccc', 'background-color:var(--color-only-off, #123456)'),
    );
    expect(objects[box].fills).toEqual([{ fillColor: '#123456', fillOpacity: 1 }]);
    expect(objects[box].appliedTokens).toEqual({ fill: 'color.only-off' });
    expect(plan.warnings.join('\n')).toMatch(
      /token "color.only-off" is not in an active set or theme: the fallback .* was used/,
    );
  });
});
