import { describe, expect, it, vi } from 'vitest';

vi.mock('@penpot-tools/penpot-text', async (orig) => ({
  ...(await orig<typeof import('@penpot-tools/penpot-text')>()),
  // a "measured" text: wider and taller than stored, one line of position data
  measureTexts: async (inputs: Array<{ x: number; y: number }>) =>
    inputs.map((i) => ({
      width: 180,
      height: 24,
      warnings: [],
      positionData: [
        {
          x: i.x,
          y: i.y + 20,
          width: 180,
          height: 24,
          text: 'Start now',
          fills: [{ fillColor: '#333333', fillOpacity: 1 }],
          fontFamily: 'sourcesanspro',
          fontSize: '14',
          fontWeight: '400',
          fontStyle: 'normal',
          textDecoration: 'none',
          textTransform: 'none',
        },
      ],
    })),
}));

const { planEdit } = await import('../ops/plan.ts');
const { makeFile, obj, seed, text } = await import('../ops/test-helpers.ts');
const { applyChanges } = await import('../apply/index.ts');
const { measureTextChanges } = await import('./text-layout.ts');

describe('measureTextChanges', () => {
  it.each(['auto-width', 'auto-height'] as const)(
    'a %s text edited with set text takes its measured size and keeps its grow type',
    async (growType) => {
      const f = makeFile();
      const p = f.pageId;
      const label = text({ name: 'Label', text: 'Go', x: 10, y: 10, width: 40, height: 20 });
      (label as unknown as Record<string, unknown>)['growType'] = growType;
      seed(f, p, [label]);
      const plan = planEdit(f, {
        pageId: p,
        ops: [{ op: 'set', ids: label.id, props: { text: 'Start now' } }],
      });
      const measured = await measureTextChanges(
        f,
        { ...plan, textsToMeasure: [{ pageId: p, id: label.id }] },
        {} as never,
      );
      const post = structuredClone(f);
      applyChanges(post, measured.changes);
      const t = obj(post, p, label.id);
      expect(t.growType).toBe(growType);
      expect(t.selrect).toMatchObject({
        x: 10,
        y: 10,
        width: growType === 'auto-width' ? 180 : 40,
        height: 24,
      });
      expect(t.positionData).toHaveLength(1);
      expect(t.positionData[0]).toMatchObject({ x: 10, y: 30, text: 'Start now' });
      expect(measured.warnings.join('\n')).not.toMatch(/changed size/);
    },
  );
});
