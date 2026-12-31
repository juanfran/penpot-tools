/**
 * No false positives on the converter's real Penpot pages. Every issue that
 * fires on them was reviewed; the expected ones are listed with the reason.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ReplicaFile, Uuid } from '../types.ts';
import { lintDesign } from './index.ts';
import { isDefaultName } from './unnamed.ts';

const DIR = new URL('../../../converter/src/intengration/', import.meta.url);
const FIXTURES = readdirSync(DIR).filter((f) => f.endsWith('.json'));

function load(name: string): ReplicaFile & { pageId: Uuid } {
  const page = JSON.parse(readFileSync(new URL(name, DIR), 'utf8')) as {
    id?: string;
    objects: Record<string, unknown>;
    options?: unknown;
  };
  const pageId = (page.id ?? 'page') as Uuid;
  return {
    id: 'file' as Uuid,
    name,
    revn: 0,
    vern: 0,
    features: [],
    tokens: null,
    data: {
      pages: [pageId],
      pagesIndex: {
        [pageId]: { id: pageId, name: 'Page', objects: page.objects, options: page.options },
      },
    } as unknown as ReplicaFile['data'],
    pageId,
  };
}

describe('converter fixtures', () => {
  it('has fixtures', () => expect(FIXTURES.length).toBeGreaterThan(20));

  for (const name of FIXTURES) {
    it(name, () => {
      const file = load(name);
      const { issues, checked } = lintDesign(file, { pageId: file.pageId });
      expect(checked).toBeGreaterThan(0);
      for (const i of issues) {
        switch (i.check) {
          case 'unnamed-layer':
            // Only real tool defaults (`Rectangle`, `Board`, `Text-3`, `Union`…).
            expect(isDefaultName(i.name), i.path).toBe(true);
            break;
          case 'text-overflow':
            // path-image-fill: a dashboard whose last rows of file cards lie
            // below / right of the "Board" that clips them (Penpot hides
            // them): their texts are really invisible.
            expect(name, `${i.path}: ${i.message}`).toBe('path-image-fill.json');
            expect(i.message).toBe('text outside board "Board" that clips it: invisible');
            break;
          case 'outside-parent': {
            // Reviewed, all real: the overflow fixtures overflow on purpose
            // (grid items past a fixed grid that clips them, a fixed
            // grandchild wider than its fill column); flex-absolute-item's
            // Container runs 100px below the 600px Root that clips it;
            // path-image-fill's fixed-height "Menu group" boards hold taller
            // hugging children, and its dashboard rows run below the
            // "Board" that clips them (see text-overflow above).
            const expected: Record<string, RegExp> = {
              'example1.json': /^grid \+ stroke \+ shadow \+ overflow \/ /,
              'grid-stroke-shadow-overflow.json': /^grid \+ stroke \+ shadow \+ overflow \/ /,
              'flex-absolute-item.json': /^Root \/ Container$/,
              'flex-fill-cross-overflow.json': /Fill Child \/ Fixed Grandchild$/,
              'path-image-fill.json': /(Menu group \/ Projects$|^Dashboard \/ Board \/ )/,
            };
            expect(i.path, `${name}: ${i.path}: ${i.message}`).toMatch(expected[name] ?? /^(?!)/);
            break;
          }
          case 'collapsed-layer':
            // path-image-fill: the sidebar's "_Utilities / Divider" board is
            // 0.01px wide and its rectangle (a fill, no stroke) 0.01×1: the
            // divider really does not show.
            expect(`${name}: ${i.path}`).toBe(
              'path-image-fill.json: Dashboard / Dashboard / Sidebar / _Utilities / Divider / Rectangle',
            );
            expect(i.message).toBe('collapsed to 0.01×1 (width): nothing of it shows');
            break;
          default:
            // contrast, overlap: none on these pages; untokenized: no tokens.
            throw new Error(`unexpected ${i.check} on ${name}: ${i.path}: ${i.message}`);
        }
      }
    });
  }
});
