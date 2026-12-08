import { afterEach, describe, expect, it, vi } from 'vitest';
import { markupTextOptions, type EngineContext } from './runtime.ts';

const ctx = (editorRenderer?: () => Promise<{ renderer: 'wasm' | 'svg'; reason: string }>) =>
  ({
    baseUrl: 'http://penpot.test',
    token: 't',
    client: editorRenderer ? { editorRenderer } : {},
  }) as unknown as EngineContext;

describe('markupTextOptions', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("carries the renderer the user's editor runs to the markup measurers", async () => {
    const teams: unknown[] = [];
    const svg = ctx(async (...a: unknown[]) => {
      teams.push(a[0]);
      return { renderer: 'svg', reason: 'profile' };
    });
    expect(await markupTextOptions(svg, 'team-1')).toEqual({
      baseUrl: 'http://penpot.test',
      token: 't',
      renderer: 'svg',
    });
    expect(teams).toEqual(['team-1']);
    // a client that cannot tell: wasm, as writeRenderer
    expect((await markupTextOptions(ctx(), 'team-1'))?.renderer).toBe('wasm');
  });

  it('PENPOT_EDITOR_RENDERER overrides it', async () => {
    vi.stubEnv('PENPOT_EDITOR_RENDERER', 'svg');
    expect((await markupTextOptions(ctx(), undefined))?.renderer).toBe('svg');
  });
});
