import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Array<Record<string, unknown>> = [];
vi.mock('@penpot-tools/penpot-text', () => ({
  measureTexts: async (inputs: unknown[], opts: Record<string, unknown>) => {
    calls.push(opts);
    return inputs.map(() => ({ width: 1, height: 1, positionData: [], warnings: [] }));
  },
}));

const { penpotTextMeasurer } = await import('./measure.ts');

describe('penpotTextMeasurer', () => {
  beforeEach(() => void calls.splice(0));
  const team = { fonts: [], byId: new Map() } as never;

  it("measures with the team's catalog the layout pass asks for (catalogFor)", async () => {
    const asked: string[] = [];
    const m = penpotTextMeasurer({
      baseUrl: 'http://x',
      catalogFor: async (id) => (asked.push(id), team),
    });
    await m([{} as never], { renderer: 'svg', teamId: 't1' });
    expect(asked).toEqual(['t1']);
    expect(calls[0]).toMatchObject({ baseUrl: 'http://x', renderer: 'svg' });
    expect(calls[0]!['catalog']).toBe(team);
    expect(calls[0]).not.toHaveProperty('catalogFor');
  });

  it('a given catalog wins; no team, no lookup', async () => {
    const other = { fonts: [], byId: new Map() } as never;
    const lookup = vi.fn(async () => team);
    await penpotTextMeasurer({ baseUrl: 'http://x', catalog: other, catalogFor: lookup })(
      [{} as never],
      { teamId: 't1' },
    );
    expect(calls[0]!['catalog']).toBe(other);
    await penpotTextMeasurer({ baseUrl: 'http://x', catalogFor: lookup })([{} as never]);
    expect(lookup).not.toHaveBeenCalled();
    expect(calls[1]).not.toHaveProperty('catalog');
  });
});
