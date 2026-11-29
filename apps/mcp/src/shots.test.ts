import { describe, expect, it } from 'vitest';
import type { ReplicaFile } from '@penpot-tools/penpot-edit';
import { PENPOT_CANVAS, shotBackground } from './shots.ts';

const fileWith = (page: Record<string, unknown>) =>
  ({ data: { pagesIndex: { p: { id: 'p', objects: {}, ...page } } } }) as unknown as ReplicaFile;

describe('shotBackground', () => {
  it("a page render sits on the page's background, else Penpot's canvas (never transparent)", () => {
    expect(shotBackground(fileWith({ background: '#112233' }), 'p', [])).toBe('#112233');
    expect(shotBackground(fileWith({ options: { background: '#abcdef' } }), 'p', [])).toBe(
      '#abcdef',
    );
    expect(shotBackground(fileWith({}), 'p', [])).toBe(PENPOT_CANVAS);
    expect(shotBackground(fileWith({}), 'p', ['a', 'b'])).toBe(PENPOT_CANVAS);
  });

  it('one layer stays transparent, like a Penpot export', () => {
    expect(shotBackground(fileWith({ background: '#112233' }), 'p', ['a'])).toBeUndefined();
  });
});
