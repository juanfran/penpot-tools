/**
 * A library copy with `align-self:stretch` inside a `data-variants` variant
 * fills the variant's width (penpot://guide/components: `align-self:stretch`
 * = fill), as the same copy does in a plain column board.
 */
import { describe, expect, it } from 'vitest';
import {
  applyChanges,
  planCreateComponent,
  simulate,
  withLayout,
  type ReplicaFile,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import { frame, makeFile, seed } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { pageObjects, type Rec } from '../shapes.ts';

const pageOf = (f: ReplicaFile) => (f as ReplicaFile & { pageId: Uuid }).pageId;

function library(): ReplicaFile {
  const lib = makeFile();
  lib.name = 'Kit';
  const field = frame({ name: 'Field', width: 100, height: 40 });
  seed(lib, pageOf(lib), [field]);
  const p = planCreateComponent(lib, { pageId: pageOf(lib), shapeIds: [field.id], name: 'Field' });
  applyChanges(lib, p.changes);
  return lib;
}

async function importInto(file: ReplicaFile, lib: ReplicaFile, markup: string) {
  const plan = await planMarkupImport({
    file,
    pageId: pageOf(file),
    markup,
    position: { x: 0, y: 0 },
    libraries: [lib],
    build: { autoLoadFonts: false },
  });
  const opts = plan.intents ? { intents: plan.intents as never } : {};
  const lay = await withLayout(file, plan.changes as never, opts as never);
  return { plan, file: simulate(file, lay.changes, opts).post };
}

const copyOf = (f: ReplicaFile) =>
  Object.values(pageObjects(f, pageOf(f))).find(
    (o: Rec) => o['componentId'] && !o['mainInstance'] && o['name'] === 'Field',
  ) as Rec;

const COLUMN = (inner: string) =>
  `<div data-name="Form" style="display:flex;flex-direction:column;width:300px;padding:10px;gap:8px">${inner}</div>`;
const COPY = '<div data-component="Field" style="align-self:stretch"></div>';

describe('align-self:stretch on a library copy', () => {
  it('in a plain column board: fill, the column content width (300: content-box) (control)', async () => {
    const { file } = await importInto(makeFile(), library(), COLUMN(COPY));
    const c = copyOf(file);
    expect(c['layoutItemHSizing']).toBe('fill');
    expect(Number(c['width'])).toBe(300);
  });

  it('in a data-variants variant: fill too', async () => {
    const markup = `<div data-variants="Form" style="display:flex;gap:16px;padding:16px">
      <div data-main data-variant="State=Default" style="display:flex;flex-direction:column;width:300px;padding:10px;gap:8px">${COPY}</div>
      <div data-main data-variant="State=Error" style="display:flex;flex-direction:column;width:300px;padding:10px;gap:8px;background:#fee">${COPY}</div>
    </div>`;
    const { file, plan } = await importInto(makeFile(), library(), markup);
    const copies = Object.values(pageObjects(file, pageOf(file))).filter(
      (o: Rec) => o['componentId'] && !o['mainInstance'] && o['name'] === 'Field',
    ) as Rec[];
    expect(copies, plan.warnings.join('\n')).toHaveLength(2);
    for (const c of copies) {
      expect(c['layoutItemHSizing'], plan.warnings.join('\n')).toBe('fill');
      expect(Number(c['width'])).toBe(300);
    }
  });

  for (const where of ['plain', 'variant'] as const)
    it(`a hugging column (${where}): the copy stretches to its widest sibling`, async () => {
      const inner = `<div data-name="Wide" style="width:240px;height:10px;background:#000"></div>${COPY}`;
      const markup =
        where === 'plain'
          ? `<div data-name="Form" style="display:flex;flex-direction:column;align-items:flex-start;padding:10px;gap:8px;width:fit-content"><div data-name="Box" style="display:flex;flex-direction:column;gap:8px">${inner}</div></div>`
          : `<div data-variants="Form" style="display:flex;gap:16px;padding:16px"><div data-main data-variant="State=Default" style="display:flex;flex-direction:column;padding:10px;gap:8px">${inner}</div></div>`;
      const { file, plan } = await importInto(makeFile(), library(), markup);
      const c = copyOf(file);
      expect(Number(c['width']), plan.warnings.join('\n')).toBe(240);
    });
});
