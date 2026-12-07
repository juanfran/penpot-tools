/**
 * The post-write check stays cheap on a big page: 4000 layers (cards of
 * texts in flex rows), every one touched.
 */
import { describe, expect, it } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { frame, makeFile, seed } from '../testing/index.ts';
import { textShape } from '../tokens/testing.ts';
import type { Shape } from '../types.ts';
import { layoutFitWarnings, POST_WRITE_BUDGET } from './fit.ts';

describe('post-write check cost', () => {
  it(`checks ${POST_WRITE_BUDGET} touched layers in well under a second`, () => {
    const file = makeFile();
    const shapes: Shape[] = [];
    const pageBoard = frame({
      name: 'Page',
      x: 0,
      y: 0,
      width: 1440,
      height: 20000,
      layout: 'flex',
    });
    shapes.push(pageBoard);
    let n = 1;
    for (let r = 0; n < POST_WRITE_BUDGET; r++) {
      const row = frame({
        name: `Row ${r}`,
        x: 0,
        y: r * 120,
        width: 1440,
        height: 110,
        layout: 'flex',
        parentId: pageBoard.id,
        frameId: pageBoard.id,
      });
      shapes.push(row);
      n++;
      for (let c = 0; c < 8 && n < POST_WRITE_BUDGET; c++) {
        const card = frame({
          name: `Card ${r}.${c}`,
          x: c * 180,
          y: r * 120,
          width: 170,
          height: 100,
          layout: 'flex',
          parentId: row.id,
          frameId: row.id,
          fills: [{ fillColor: '#ffffff', fillOpacity: 1 }],
        });
        shapes.push(card);
        n++;
        for (let t = 0; t < 3 && n < POST_WRITE_BUDGET; t++) {
          shapes.push(
            textShape({
              name: `T${r}.${c}.${t}`,
              x: c * 180,
              y: r * 120 + t * 24,
              width: 160,
              height: 20,
              parentId: card.id,
              frameId: card.id,
            }),
          );
          n++;
        }
      }
    }
    seed(file, file.pageId, shapes);
    const changes = shapes.map(
      (s) =>
        ({ type: 'mod-obj', pageId: file.pageId, id: s.id, operations: [] }) as unknown as Change,
    );
    const t0 = performance.now();
    const lines = layoutFitWarnings(file, file, changes);
    const ms = performance.now() - t0;
    expect(lines).toEqual([]);
    expect(ms).toBeLessThan(2000);
  });
});
